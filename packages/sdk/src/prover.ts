import type { QuorumIdentity } from "./identity.js";
import { buildMerkleTree, TREE_DEPTH } from "./merkle.js";
import {
  BN254_FP_MODULUS,
  assertCanonicalFr,
  assertU64,
  bigintToBytes32,
  bytesToHex,
  computeExternalNullifier,
  computeNullifierHash,
  poseidonHash2,
} from "./poseidon.js";

export interface SnarkJsGroth16Proof {
  pi_a: [string, string, string];
  pi_b: [[string, string], [string, string], [string, string]];
  pi_c: [string, string, string];
  protocol: string;
  curve: string;
}

export interface SnarkJsVerificationKey {
  protocol: string;
  curve: string;
  nPublic: number;
  vk_alpha_1: [string, string, string];
  vk_beta_2: [[string, string], [string, string], [string, string]];
  vk_gamma_2: [[string, string], [string, string], [string, string]];
  vk_delta_2: [[string, string], [string, string], [string, string]];
  IC: Array<[string, string, string]>;
}

export const VoteChoice = {
  Against: 0,
  For: 1,
  Abstain: 2,
} as const;

export type VoteChoiceValue = (typeof VoteChoice)[keyof typeof VoteChoice];

export interface SorobanGroth16Proof {
  /** 64-byte uncompressed big-endian BN254 G1 point `be32(X) || be32(Y)` */
  a: Uint8Array;
  /** 128-byte EIP-197 BN254 G2 point `be32(X_c1) || be32(X_c0) || be32(Y_c1) || be32(Y_c0)` */
  b: Uint8Array;
  /** 64-byte uncompressed big-endian BN254 G1 point `be32(X) || be32(Y)` */
  c: Uint8Array;
  aHex: string;
  bHex: string;
  cHex: string;
}

export interface GenerateVoteProofParams {
  identity: QuorumIdentity;
  leaves: readonly bigint[];
  domainId: bigint;
  proposalId: bigint;
  voteChoice: VoteChoiceValue;
  wasmSource: string | Uint8Array;
  zkeySource: string | Uint8Array;
  /** Soroban Contract `C...` ID used to derive the cross-contract replay-safe `externalNullifier`. */
  contractId?: string;
  /** Stellar network passphrase (defaults to `Networks.TESTNET` when `contractId` is supplied). */
  networkPassphrase?: string;
  /** Optional raw 32-byte ledger `network_id` override for unit-test fixtures. */
  networkIdBytes?: Uint8Array;
  /**
   * Optional pre-fetched `proposal.externalNullifier` from on-chain state.
   * When both `contractId` and `externalNullifier` are passed, `generateVoteProof`
   * verifies that they match bit-for-bit before proving.
   */
  externalNullifier?: bigint;
}

export interface GeneratedVoteProof {
  proof: SorobanGroth16Proof;
  rawProof: SnarkJsGroth16Proof;
  publicSignals: string[];
  merkleRoot: bigint;
  nullifierHash: bigint;
  externalNullifier: bigint;
  voteChoice: VoteChoiceValue;
  leafIndex: number;
  proveTimeMs: number;
}

const DECIMAL_OR_HEX_INT_RE = /^(?:\d+|0[xX][0-9a-fA-F]+)$/;

function parseFpCoordinate(decOrHex: string, label: string): Uint8Array {
  if (typeof decOrHex !== "string") {
    throw new TypeError(`BN254 Fp coordinate ${label} must be a string`);
  }
  const trimmed = decOrHex.trim();
  if (!DECIMAL_OR_HEX_INT_RE.test(trimmed)) {
    throw new SyntaxError(`Malformed BN254 Fp coordinate ${label}`);
  }
  const val = BigInt(trimmed);
  if (val < 0n || val >= BN254_FP_MODULUS) {
    throw new RangeError(`BN254 Fp coordinate ${label} out of range`);
  }
  return bigintToBytes32(val);
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function isAllZero(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 0) return false;
  }
  return true;
}

/**
 * Encodes a snarkjs BN254 G1 point `[x, y, "1"]` into Soroban's 64-byte `Bn254G1Affine`.
 * Rejects point-at-infinity (`Z == 0` or `(0, 0)`) and unnormalized projective coordinates (`Z != 1`).
 */
export function encodeG1ForSoroban(
  point: readonly [string, string, ...string[]]
): Uint8Array {
  if (!Array.isArray(point) || point.length < 2) {
    throw new TypeError("Invalid snarkjs G1 point structure");
  }
  if (point.length >= 3 && point[2] !== undefined) {
    const zTrimmed = String(point[2]).trim();
    if (!DECIMAL_OR_HEX_INT_RE.test(zTrimmed)) {
      throw new SyntaxError("Malformed projective G1.z coordinate");
    }
    const z = BigInt(zTrimmed);
    if (z === 0n) {
      throw new RangeError("BN254 G1 point at infinity is invalid in a Groth16 proof");
    }
    if (z !== 1n) {
      throw new RangeError("Unnormalized projective G1 point (expected Z = 1)");
    }
  }
  const x = parseFpCoordinate(point[0], "G1.x");
  const y = parseFpCoordinate(point[1], "G1.y");
  const encoded = concatBytes(x, y);
  if (isAllZero(encoded)) {
    throw new RangeError("BN254 G1 point at infinity (0, 0) is invalid in a Groth16 proof");
  }
  return encoded;
}

/**
 * Encodes a snarkjs BN254 G2 point `[[x_c0, x_c1], [y_c0, y_c1], ["1", "0"]]`
 * into Soroban's 128-byte EIP-197 `Bn254G2Affine` (`c1 || c0` per coordinate).
 */
export function encodeG2ForSoroban(
  point: readonly [
    readonly [string, string],
    readonly [string, string],
    ...unknown[],
  ]
): Uint8Array {
  if (
    !Array.isArray(point) ||
    point.length < 2 ||
    !Array.isArray(point[0]) ||
    !Array.isArray(point[1])
  ) {
    throw new TypeError("Invalid snarkjs G2 point structure");
  }
  if (point.length >= 3 && Array.isArray(point[2])) {
    const zPair = point[2] as unknown[];
    const z0Str = String(zPair[0] ?? "").trim();
    const z1Str = String(zPair[1] ?? "").trim();
    if (!DECIMAL_OR_HEX_INT_RE.test(z0Str) || !DECIMAL_OR_HEX_INT_RE.test(z1Str)) {
      throw new SyntaxError("Malformed projective G2.z coordinates");
    }
    const z0 = BigInt(z0Str);
    const z1 = BigInt(z1Str);
    if (z0 === 0n && z1 === 0n) {
      throw new RangeError("BN254 G2 point at infinity is invalid in a Groth16 proof");
    }
    if (z0 !== 1n || z1 !== 0n) {
      throw new RangeError("Unnormalized projective G2 point (expected Z = [1, 0])");
    }
  }
  const xC1 = parseFpCoordinate(point[0][1], "G2.x.c1");
  const xC0 = parseFpCoordinate(point[0][0], "G2.x.c0");
  const yC1 = parseFpCoordinate(point[1][1], "G2.y.c1");
  const yC0 = parseFpCoordinate(point[1][0], "G2.y.c0");
  const encoded = concatBytes(xC1, xC0, yC1, yC0);
  if (isAllZero(encoded)) {
    throw new RangeError("BN254 G2 point at infinity is invalid in a Groth16 proof");
  }
  return encoded;
}

export function serializeProofForSoroban(
  rawProof: SnarkJsGroth16Proof
): SorobanGroth16Proof {
  const a = encodeG1ForSoroban(rawProof.pi_a);
  const b = encodeG2ForSoroban(rawProof.pi_b);
  const c = encodeG1ForSoroban(rawProof.pi_c);
  return {
    a,
    b,
    c,
    aHex: bytesToHex(a),
    bHex: bytesToHex(b),
    cHex: bytesToHex(c),
  };
}

function assertValidVoteChoice(choice: unknown): asserts choice is VoteChoiceValue {
  if (choice !== VoteChoice.Against && choice !== VoteChoice.For && choice !== VoteChoice.Abstain) {
    throw new RangeError(
      `Invalid voteChoice ${String(choice)}: expected 0 (Against), 1 (For), or 2 (Abstain)`
    );
  }
}

export async function generateVoteProof(
  params: GenerateVoteProofParams
): Promise<GeneratedVoteProof> {
  assertValidVoteChoice(params.voteChoice);
  assertU64(params.domainId, "domainId");
  assertU64(params.proposalId, "proposalId");

  if (params.identity.secret <= 0n || params.identity.nullifier <= 0n) {
    throw new RangeError("Identity secret and nullifier must be strictly positive");
  }
  const expectedCommitment = await poseidonHash2(
    params.identity.secret,
    params.identity.nullifier
  );
  if (expectedCommitment !== params.identity.commitment) {
    throw new Error(
      "Corrupted QuorumIdentity: commitment does not match Poseidon(secret, nullifier)"
    );
  }

  let externalNullifier: bigint;
  if (params.contractId) {
    const derived = await computeExternalNullifier(
      params.domainId,
      params.proposalId,
      {
        contractId: params.contractId,
        networkPassphrase: params.networkPassphrase,
        networkIdBytes: params.networkIdBytes,
      }
    );
    if (
      params.externalNullifier !== undefined &&
      params.externalNullifier !== derived
    ) {
      throw new Error(
        "On-chain externalNullifier mismatch against locally derived contract domain tag"
      );
    }
    externalNullifier = derived;
  } else if (params.externalNullifier !== undefined) {
    assertCanonicalFr(params.externalNullifier, "externalNullifier");
    externalNullifier = params.externalNullifier;
  } else {
    throw new Error(
      "generateVoteProof requires either contractId (recommended) or explicit externalNullifier"
    );
  }

  const tree = await buildMerkleTree(params.leaves, TREE_DEPTH);
  const leafIndex = tree.findLeafIndex(params.identity.commitment);
  if (leafIndex === -1) {
    throw new Error(
      "Identity commitment is not registered in the on-chain Merkle tree"
    );
  }

  const witness = tree.generateWitness(leafIndex);
  const nullifierHash = await computeNullifierHash(
    params.identity.nullifier,
    externalNullifier
  );

  const expectedSignals = [
    witness.root.toString(),
    nullifierHash.toString(),
    externalNullifier.toString(),
    params.voteChoice.toString(),
  ];

  const circuitInput = {
    merkleRoot: expectedSignals[0]!,
    nullifierHash: expectedSignals[1]!,
    externalNullifier: expectedSignals[2]!,
    voteChoice: expectedSignals[3]!,
    identitySecret: params.identity.secret.toString(),
    identityNullifier: params.identity.nullifier.toString(),
    pathElements: witness.pathElements.map((e) => e.toString()),
    pathIndices: witness.pathIndices,
  };

  const snarkjs = await import("snarkjs");
  const start = globalThis.performance.now();
  const { proof: rawProof, publicSignals } = await snarkjs.groth16.fullProve(
    circuitInput,
    params.wasmSource,
    params.zkeySource
  );
  const proveTimeMs = Math.round(globalThis.performance.now() - start);

  if (
    !Array.isArray(publicSignals) ||
    publicSignals.length !== 4 ||
    publicSignals.some((sig, idx) => sig !== expectedSignals[idx])
  ) {
    throw new Error(
      "Groth16 prover publicSignals mismatch against expected QuorumVote(12) public inputs"
    );
  }

  const proof = serializeProofForSoroban(rawProof);

  return {
    proof,
    rawProof,
    publicSignals,
    merkleRoot: witness.root,
    nullifierHash,
    externalNullifier,
    voteChoice: params.voteChoice,
    leafIndex,
    proveTimeMs,
  };
}

export async function verifyVoteProofOffchain(
  verificationKey: SnarkJsVerificationKey,
  generated: GeneratedVoteProof
): Promise<boolean> {
  assertValidVoteChoice(generated.voteChoice);
  assertCanonicalFr(generated.merkleRoot, "merkleRoot");
  assertCanonicalFr(generated.nullifierHash, "nullifierHash");
  assertCanonicalFr(generated.externalNullifier, "externalNullifier");

  const expectedSignals = [
    generated.merkleRoot.toString(),
    generated.nullifierHash.toString(),
    generated.externalNullifier.toString(),
    generated.voteChoice.toString(),
  ];

  if (
    !Array.isArray(generated.publicSignals) ||
    generated.publicSignals.length !== 4 ||
    generated.publicSignals.some((sig, idx) => sig !== expectedSignals[idx])
  ) {
    return false;
  }

  const snarkjs = await import("snarkjs");
  return snarkjs.groth16.verify(
    verificationKey,
    expectedSignals,
    generated.rawProof
  );
}

/**
 * Cleanly terminates `snarkjs` / `ffjavascript` global BN128 worker threads in Node.js or WebWorker hosts.
 */
export async function terminateProver(): Promise<void> {
  const curve: unknown = Reflect.get(globalThis, "curve_bn128");
  if (
    typeof curve === "object" &&
    curve !== null &&
    "terminate" in curve &&
    typeof curve.terminate === "function"
  ) {
    await curve.terminate();
  }
}
