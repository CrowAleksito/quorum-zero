import * as snarkjs from "snarkjs";
import type { SnarkJsGroth16Proof, SnarkJsVerificationKey } from "snarkjs";
import type { QuorumIdentity } from "./identity.js";
import { buildMerkleTree, TREE_DEPTH } from "./merkle.js";
import {
  BN254_FP_MODULUS,
  bigintToBytes32,
  bytesToHex,
  computeExternalNullifier,
  computeNullifierHash,
} from "./poseidon.js";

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

function parseFpCoordinate(decOrHex: string, label: string): Uint8Array {
  const val = BigInt(decOrHex);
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

/**
 * Encodes a snarkjs BN254 G1 point `[x, y, "1"]` into Soroban's 64-byte `Bn254G1Affine`.
 */
export function encodeG1ForSoroban(
  point: readonly [string, string, ...string[]]
): Uint8Array {
  const x = parseFpCoordinate(point[0], "G1.x");
  const y = parseFpCoordinate(point[1], "G1.y");
  return concatBytes(x, y);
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
  const xC1 = parseFpCoordinate(point[0][1], "G2.x.c1");
  const xC0 = parseFpCoordinate(point[0][0], "G2.x.c0");
  const yC1 = parseFpCoordinate(point[1][1], "G2.y.c1");
  const yC0 = parseFpCoordinate(point[1][0], "G2.y.c0");
  return concatBytes(xC1, xC0, yC1, yC0);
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

export async function generateVoteProof(
  params: GenerateVoteProofParams
): Promise<GeneratedVoteProof> {
  const tree = await buildMerkleTree(params.leaves, TREE_DEPTH);
  const leafIndex = tree.findLeafIndex(params.identity.commitment);
  if (leafIndex === -1) {
    throw new Error(
      "Identity commitment is not registered in the on-chain Merkle tree"
    );
  }

  const witness = tree.generateWitness(leafIndex);
  const externalNullifier = await computeExternalNullifier(
    params.domainId,
    params.proposalId
  );
  const nullifierHash = await computeNullifierHash(
    params.identity.nullifier,
    externalNullifier
  );

  const circuitInput = {
    merkleRoot: witness.root.toString(),
    nullifierHash: nullifierHash.toString(),
    externalNullifier: externalNullifier.toString(),
    voteChoice: params.voteChoice.toString(),
    identitySecret: params.identity.secret.toString(),
    identityNullifier: params.identity.nullifier.toString(),
    pathElements: witness.pathElements.map((e) => e.toString()),
    pathIndices: witness.pathIndices,
  };

  const start = performance.now();
  const { proof: rawProof, publicSignals } = await snarkjs.groth16.fullProve(
    circuitInput,
    params.wasmSource,
    params.zkeySource
  );
  const proveTimeMs = Math.round(performance.now() - start);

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
  return snarkjs.groth16.verify(
    verificationKey,
    generated.publicSignals,
    generated.rawProof
  );
}
