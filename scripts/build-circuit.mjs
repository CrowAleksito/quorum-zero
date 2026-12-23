import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildPoseidon } from "circomlibjs";
import * as snarkjs from "snarkjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const CIRCUITS_DIR = path.join(ROOT_DIR, "circuits");
const ARTIFACTS_DIR = path.join(CIRCUITS_DIR, "artifacts");
const PTAU_DIR = path.join(CIRCUITS_DIR, "ptau");
const CONTRACT_SRC_DIR = path.join(ROOT_DIR, "contracts", "quorum-zero", "src");
const WEB_ZK_DIR = path.join(ROOT_DIR, "apps", "web", "public", "zk");

const TREE_DEPTH = 12;
const PTAU_POWER = 13; // 2^13 = 8,192 constraints (> ~3,400 R1CS constraints of QuorumVote(12))
const HERMEZ_PTAU_URL =
  "https://storage.googleapis.com/zkevm/ptau/powersOfTau28_hez_final_13.ptau";

function resolveCircomBinary() {
  const exeName = process.platform === "win32" ? "circom.exe" : "circom";
  const cargoBinCandidate = path.join(os.homedir(), ".cargo", "bin", exeName);
  if (existsSync(cargoBinCandidate)) {
    return cargoBinCandidate;
  }
  return exeName;
}

function fieldToBeBytes(value, byteLength = 32) {
  const bi = BigInt(value);
  if (bi < 0n) {
    throw new Error(`Negative field element not allowed: ${value}`);
  }
  const hex = bi.toString(16).padStart(byteLength * 2, "0");
  if (hex.length !== byteLength * 2) {
    throw new Error(`Field element overflows ${byteLength} bytes: ${value}`);
  }
  return Buffer.from(hex, "hex");
}

/**
 * Soroban Protocol 30 `Bn254G1Affine` (`BytesN<64>`):
 * Uncompressed big-endian `be32(X) || be32(Y)`.
 */
function encodeG1Soroban(point) {
  const x = fieldToBeBytes(point[0], 32);
  const y = fieldToBeBytes(point[1], 32);
  return Buffer.concat([x, y]);
}

/**
 * Soroban Protocol 30 `Bn254G2Affine` (`BytesN<128>`):
 * EIP-197 uncompressed big-endian `be32(X_c1) || be32(X_c0) || be32(Y_c1) || be32(Y_c0)`.
 * Note: snarkjs outputs Fp2 coordinates as `[c0, c1]`, so `[1]` MUST precede `[0]`.
 */
function encodeG2Soroban(point) {
  const xC1 = fieldToBeBytes(point[0][1], 32);
  const xC0 = fieldToBeBytes(point[0][0], 32);
  const yC1 = fieldToBeBytes(point[1][1], 32);
  const yC0 = fieldToBeBytes(point[1][0], 32);
  return Buffer.concat([xC1, xC0, yC1, yC0]);
}

function formatRustByteArray(buf) {
  const bytes = Array.from(buf, (b) => `0x${b.toString(16).padStart(2, "0")}`);
  const lines = [];
  for (let i = 0; i < bytes.length; i += 16) {
    lines.push("    " + bytes.slice(i, i + 16).join(", ") + ",");
  }
  return `[\n${lines.join("\n")}\n]`;
}

async function ensurePtau(ptauPath) {
  if (existsSync(ptauPath)) {
    console.log(`[ptau] Using cached Powers of Tau: ${ptauPath}`);
    return;
  }
  mkdirSync(PTAU_DIR, { recursive: true });

  try {
    console.log(`[ptau] Downloading Hermez pot${PTAU_POWER} from ${HERMEZ_PTAU_URL} ...`);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25_000);
    const res = await fetch(HERMEZ_PTAU_URL, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    writeFileSync(ptauPath, bytes);
    console.log(`[ptau] Downloaded ${bytes.length} bytes to ${ptauPath}`);
    return;
  } catch (err) {
    console.warn(
      `[ptau] Remote download unavailable (${err instanceof Error ? err.message : String(err)}); running local deterministic pot${PTAU_POWER} ceremony...`
    );
  }

  const curve = await snarkjs.curves.getCurveFromName("bn128");
  const ptau0 = path.join(PTAU_DIR, `pot${PTAU_POWER}_0000.ptau`);
  const ptau1 = path.join(PTAU_DIR, `pot${PTAU_POWER}_0001.ptau`);
  await snarkjs.powersOfTau.newAccumulator(curve, PTAU_POWER, ptau0);
  await snarkjs.powersOfTau.contribute(
    ptau0,
    ptau1,
    "QuorumZero Full Orbit Local Ceremony",
    "quorum-zero-stellar-full-orbit-entropy-2026-v1"
  );
  await snarkjs.powersOfTau.preparePhase2(ptau1, ptauPath);
  console.log(`[ptau] Generated local Phase-2 ready ptau at ${ptauPath}`);
}

async function main() {
  mkdirSync(ARTIFACTS_DIR, { recursive: true });
  mkdirSync(CONTRACT_SRC_DIR, { recursive: true });
  mkdirSync(WEB_ZK_DIR, { recursive: true });

  const circomBin = resolveCircomBinary();
  const circuitFile = path.join(CIRCUITS_DIR, "quorum_vote.circom");

  console.log(`[1/5] Compiling ${circuitFile} with ${circomBin} ...`);
  execFileSync(
    circomBin,
    [circuitFile, "--r1cs", "--wasm", "--sym", "-o", ARTIFACTS_DIR],
    { cwd: ROOT_DIR, stdio: "inherit" }
  );

  const wasmFromCircom = path.join(ARTIFACTS_DIR, "quorum_vote_js", "quorum_vote.wasm");
  const wasmDest = path.join(ARTIFACTS_DIR, "quorum_vote.wasm");
  copyFileSync(wasmFromCircom, wasmDest);

  const r1csPath = path.join(ARTIFACTS_DIR, "quorum_vote.r1cs");
  const r1csInfo = await snarkjs.r1cs.info(r1csPath);
  console.log(
    `[1/5] R1CS compiled: nConstraints=${r1csInfo.nConstraints}, nPubInputs=${r1csInfo.nPubInputs}, nPrvInputs=${r1csInfo.nPrvInputs}`
  );

  const ptauPath = path.join(PTAU_DIR, `pot${PTAU_POWER}_final.ptau`);
  await ensurePtau(ptauPath);

  const zkey0Path = path.join(ARTIFACTS_DIR, "quorum_vote_0000.zkey");
  const zkeyFinalPath = path.join(ARTIFACTS_DIR, "quorum_vote_final.zkey");
  const vkJsonPath = path.join(ARTIFACTS_DIR, "verification_key.json");

  console.log("[2/5] Running Groth16 Phase-2 zKey setup & deterministic beacon...");
  await snarkjs.zKey.newZKey(r1csPath, ptauPath, zkey0Path);
  await snarkjs.zKey.beacon(
    zkey0Path,
    zkeyFinalPath,
    "QuorumZero Stellar Full Orbit Beacon",
    "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20",
    10
  );

  const vk = await snarkjs.zKey.exportVerificationKey(zkeyFinalPath);
  writeFileSync(vkJsonPath, JSON.stringify(vk, null, 2) + "\n");
  console.log(`[2/5] Exported verification key (IC length = ${vk.IC.length}) -> ${vkJsonPath}`);

  if (vk.IC.length !== 5) {
    throw new Error(`Expected 5 IC points (1 + 4 public inputs), got ${vk.IC.length}`);
  }

  console.log("[3/5] Building cross-language Poseidon Merkle tree & generating real Groth16 proof fixture...");
  const poseidon = await buildPoseidon();
  const F = poseidon.F;
  const hash2 = (a, b) => BigInt(F.toString(poseidon([BigInt(a), BigInt(b)])));

  // Precompute empty-subtree zero hashes Z[0..TREE_DEPTH], with Z[0] = 0n
  const zeroHashes = [0n];
  for (let lvl = 0; lvl < TREE_DEPTH; lvl++) {
    zeroHashes.push(hash2(zeroHashes[lvl], zeroHashes[lvl]));
  }

  // Insert 3 sample member commitments (index 0, 1, 2) and prove as member at index 1 (right child of pair 0-1)
  const members = [
    { secret: 1010101010101010101n, nullifier: 2020202020202020202n },
    { secret: 3030303030303030303n, nullifier: 4040404040404040404n },
    { secret: 5050505050505050505n, nullifier: 6060606060606060606n },
  ];
  const leaves = members.map((m) => hash2(m.secret, m.nullifier));

  // Build full level arrays for leaves [0, 1, 2] padded lazily with zeroHashes
  let currentLevel = new Map();
  leaves.forEach((leaf, idx) => currentLevel.set(idx, leaf));

  const targetIndex = 1;
  const pathElements = [];
  const pathIndices = [];
  let idx = targetIndex;

  for (let lvl = 0; lvl < TREE_DEPTH; lvl++) {
    const isRight = idx & 1;
    const siblingIdx = idx ^ 1;
    const siblingVal = currentLevel.get(siblingIdx) ?? zeroHashes[lvl];
    pathIndices.push(isRight);
    pathElements.push(siblingVal.toString());

    const nextLevel = new Map();
    const parentIndices = new Set();
    for (const k of currentLevel.keys()) {
      parentIndices.add(k >> 1);
    }
    for (const pIdx of parentIndices) {
      const left = currentLevel.get(pIdx * 2) ?? zeroHashes[lvl];
      const right = currentLevel.get(pIdx * 2 + 1) ?? zeroHashes[lvl];
      nextLevel.set(pIdx, hash2(left, right));
    }
    currentLevel = nextLevel;
    idx >>= 1;
  }

  const merkleRoot = currentLevel.get(0) ?? zeroHashes[TREE_DEPTH];
  const domainId = 20261229n;
  const proposalId = 1n;
  const externalNullifier = hash2(domainId, proposalId);
  const voter = members[targetIndex];
  const nullifierHash = hash2(voter.nullifier, externalNullifier);
  const voteChoice = 1n; // 1 = For

  const circuitInput = {
    merkleRoot: merkleRoot.toString(),
    nullifierHash: nullifierHash.toString(),
    externalNullifier: externalNullifier.toString(),
    voteChoice: voteChoice.toString(),
    identitySecret: voter.secret.toString(),
    identityNullifier: voter.nullifier.toString(),
    pathElements,
    pathIndices,
  };

  const t0 = performance.now();
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    circuitInput,
    wasmDest,
    zkeyFinalPath
  );
  const proveMs = Math.round(performance.now() - t0);

  const verifiedOffchain = await snarkjs.groth16.verify(vk, publicSignals, proof);
  if (!verifiedOffchain) {
    throw new Error("Off-chain snarkjs Groth16 verification unexpectedly failed!");
  }
  console.log(`[3/5] Sample Groth16 proof generated in ${proveMs} ms and verified off-chain!`);

  const encodedVk = {
    alphaG1: encodeG1Soroban(vk.vk_alpha_1),
    betaG2: encodeG2Soroban(vk.vk_beta_2),
    gammaG2: encodeG2Soroban(vk.vk_gamma_2),
    deltaG2: encodeG2Soroban(vk.vk_delta_2),
    ic: vk.IC.map((pt) => encodeG1Soroban(pt)),
  };

  const encodedProof = {
    a: encodeG1Soroban(proof.pi_a),
    b: encodeG2Soroban(proof.pi_b),
    c: encodeG1Soroban(proof.pi_c),
  };

  const fixture = {
    treeDepth: TREE_DEPTH,
    proveMs,
    zeroHashesHex: zeroHashes.map((z) => fieldToBeBytes(z, 32).toString("hex")),
    leavesHex: leaves.map((l) => fieldToBeBytes(l, 32).toString("hex")),
    domainId: domainId.toString(),
    proposalId: proposalId.toString(),
    merkleRootHex: fieldToBeBytes(merkleRoot, 32).toString("hex"),
    nullifierHashHex: fieldToBeBytes(nullifierHash, 32).toString("hex"),
    externalNullifierHex: fieldToBeBytes(externalNullifier, 32).toString("hex"),
    voteChoice: Number(voteChoice),
    publicSignals,
    proof,
    sorobanHex: {
      proofA: encodedProof.a.toString("hex"),
      proofB: encodedProof.b.toString("hex"),
      proofC: encodedProof.c.toString("hex"),
    },
  };

  const fixturePath = path.join(ARTIFACTS_DIR, "sample_proof_fixture.json");
  writeFileSync(fixturePath, JSON.stringify(fixture, null, 2) + "\n");

  console.log("[4/5] Generating contracts/quorum-zero/src/vk_generated.rs ...");
  const icRustBlocks = encodedVk.ic
    .map((buf) => `    ${formatRustByteArray(buf).replace(/\n/g, "\n    ")},`)
    .join("\n");

  const rustContent = `// AUTO-GENERATED BY scripts/build-circuit.mjs — DO NOT EDIT MANUALLY.
// Circuit: circuits/quorum_vote.circom (QuorumVote(${TREE_DEPTH}), BN254 Groth16)
// Encoding: Soroban Protocol 30 EIP-197 uncompressed big-endian (G2 Fp2 ordered as c1 || c0).

use soroban_sdk::{BytesN, Env, Vec};

use crate::types::VerificationKey;

pub const VK_ALPHA_G1: [u8; 64] = ${formatRustByteArray(encodedVk.alphaG1)};

pub const VK_BETA_G2: [u8; 128] = ${formatRustByteArray(encodedVk.betaG2)};

pub const VK_GAMMA_G2: [u8; 128] = ${formatRustByteArray(encodedVk.gammaG2)};

pub const VK_DELTA_G2: [u8; 128] = ${formatRustByteArray(encodedVk.deltaG2)};

pub const VK_IC: [[u8; 64]; 5] = [
${icRustBlocks}
];

pub fn default_verification_key(env: &Env) -> VerificationKey {
    let mut ic = Vec::new(env);
    for pt in VK_IC.iter() {
        ic.push_back(BytesN::from_array(env, pt));
    }
    VerificationKey {
        alpha_g1: BytesN::from_array(env, &VK_ALPHA_G1),
        beta_g2: BytesN::from_array(env, &VK_BETA_G2),
        gamma_g2: BytesN::from_array(env, &VK_GAMMA_G2),
        delta_g2: BytesN::from_array(env, &VK_DELTA_G2),
        ic,
    }
}

#[cfg(test)]
pub mod test_fixture {
    pub const SAMPLE_DOMAIN_ID_U64: u64 = ${domainId}u64;
    pub const SAMPLE_PROPOSAL_ID_U64: u64 = ${proposalId}u64;
    pub const SAMPLE_VOTE_CHOICE: u32 = ${voteChoice}u32;

    pub const SAMPLE_EMPTY_ROOT_BE: [u8; 32] = ${formatRustByteArray(
      fieldToBeBytes(zeroHashes[TREE_DEPTH], 32)
    )};

    pub const SAMPLE_LEAF_0_BE: [u8; 32] = ${formatRustByteArray(
      fieldToBeBytes(leaves[0], 32)
    )};
    pub const SAMPLE_LEAF_1_BE: [u8; 32] = ${formatRustByteArray(
      fieldToBeBytes(leaves[1], 32)
    )};
    pub const SAMPLE_LEAF_2_BE: [u8; 32] = ${formatRustByteArray(
      fieldToBeBytes(leaves[2], 32)
    )};

    pub const SAMPLE_MERKLE_ROOT_BE: [u8; 32] = ${formatRustByteArray(
      fieldToBeBytes(merkleRoot, 32)
    )};
    pub const SAMPLE_NULLIFIER_HASH_BE: [u8; 32] = ${formatRustByteArray(
      fieldToBeBytes(nullifierHash, 32)
    )};
    pub const SAMPLE_EXTERNAL_NULLIFIER_BE: [u8; 32] = ${formatRustByteArray(
      fieldToBeBytes(externalNullifier, 32)
    )};

    pub const SAMPLE_PROOF_A: [u8; 64] = ${formatRustByteArray(encodedProof.a)};
    pub const SAMPLE_PROOF_B: [u8; 128] = ${formatRustByteArray(encodedProof.b)};
    pub const SAMPLE_PROOF_C: [u8; 64] = ${formatRustByteArray(encodedProof.c)};
}
`;

  const vkRustPath = path.join(CONTRACT_SRC_DIR, "vk_generated.rs");
  writeFileSync(vkRustPath, rustContent);

  console.log("[5/5] Syncing browser ZK artifacts into apps/web/public/zk/ ...");
  copyFileSync(wasmDest, path.join(WEB_ZK_DIR, "quorum_vote.wasm"));
  copyFileSync(zkeyFinalPath, path.join(WEB_ZK_DIR, "quorum_vote_final.zkey"));
  copyFileSync(vkJsonPath, path.join(WEB_ZK_DIR, "verification_key.json"));

  const zkeySizeKb = Math.round(readFileSync(zkeyFinalPath).length / 1024);
  const wasmSizeKb = Math.round(readFileSync(wasmDest).length / 1024);
  console.log(
    `[done] ZK pipeline complete! wasm=${wasmSizeKb} KB, zkey=${zkeySizeKb} KB, rust_vk=${vkRustPath}`
  );
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error("[build-circuit] Fatal error:", err);
    process.exit(1);
  });
