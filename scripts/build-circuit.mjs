import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Address } from "@stellar/stellar-sdk";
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
const PTAU_POWER = 13; // 2^13 = 8,192 constraints (> 7,288 R1CS constraints of QuorumVote(12))
const HERMEZ_PTAU_URL =
  "https://storage.googleapis.com/zkevm/ptau/powersOfTau28_hez_final_13.ptau";
const HERMEZ_PTAU_SHA256 =
  "f079a9bf2eb6ef6fd147bf5cb0fd0ade3bffb8f4c69b5e4c2e1b8b423bf1fb18";

// Canonical test contract address for Rust unit tests (`Env::default().register_at(...)`)
const SAMPLE_CONTRACT_ID =
  "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";

const args = new Set(process.argv.slice(2));
const FORCE_REBUILD_ZKEY = args.has("--rebuild-zkey");
const DETERMINISTIC_BEACON = args.has("--deterministic");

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

function encodeG1Soroban(point) {
  if (point.length >= 3 && point[2] !== undefined) {
    const z = BigInt(point[2]);
    if (z === 0n) {
      return Buffer.alloc(64, 0);
    }
    if (z !== 1n) {
      throw new Error(`Unnormalized projective G1 point (Z=${point[2]})`);
    }
  }
  const x = fieldToBeBytes(point[0], 32);
  const y = fieldToBeBytes(point[1], 32);
  return Buffer.concat([x, y]);
}

function encodeG2Soroban(point) {
  if (point.length >= 3 && Array.isArray(point[2])) {
    const z0 = BigInt(point[2][0]);
    const z1 = BigInt(point[2][1]);
    if (z0 === 0n && z1 === 0n) {
      return Buffer.alloc(128, 0);
    }
    if (z0 !== 1n || z1 !== 0n) {
      throw new Error("Unnormalized projective G2 point");
    }
  }
  const xC1 = fieldToBeBytes(point[0][1], 32);
  const xC0 = fieldToBeBytes(point[0][0], 32);
  const yC1 = fieldToBeBytes(point[1][1], 32);
  const yC0 = fieldToBeBytes(point[1][0], 32);
  return Buffer.concat([xC1, xC0, yC1, yC0]);
}

function computeContractDomainTag(networkIdBuf32, contractId, domainIdBigInt) {
  const addrXdr = Buffer.from(new Address(contractId).toScVal().toXDR());
  const domainBe8 = Buffer.alloc(8);
  domainBe8.writeBigUInt64BE(BigInt(domainIdBigInt));
  const preimage = Buffer.concat([networkIdBuf32, addrXdr, domainBe8]);
  const digest = createHash("sha256").update(preimage).digest();
  digest[0] = (digest[0] ?? 0) & 0x1f;
  return BigInt("0x" + digest.toString("hex"));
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
    const sha = createHash("sha256").update(bytes).digest("hex");
    if (sha !== HERMEZ_PTAU_SHA256) {
      throw new Error(
        `Hermez ptau SHA-256 mismatch: expected ${HERMEZ_PTAU_SHA256}, got ${sha}`
      );
    }
    writeFileSync(ptauPath, bytes);
    console.log(`[ptau] Verified SHA-256 & saved ${bytes.length} bytes to ${ptauPath}`);
    return;
  } catch (err) {
    console.warn(
      `[ptau] Remote Hermez CDN unavailable (${err instanceof Error ? err.message : String(err)}); running local Testnet Phase-1 ceremony with CSPRNG entropy...`
    );
  }

  const curve = await snarkjs.curves.getCurveFromName("bn128");
  const ptau0 = path.join(PTAU_DIR, `pot${PTAU_POWER}_0000.ptau`);
  const ptau1 = path.join(PTAU_DIR, `pot${PTAU_POWER}_0001.ptau`);
  const ptauEntropy = DETERMINISTIC_BEACON
    ? "quorum-zero-deterministic-ci-ptau-seed"
    : randomBytes(64).toString("hex");
  await snarkjs.powersOfTau.newAccumulator(curve, PTAU_POWER, ptau0);
  await snarkjs.powersOfTau.contribute(
    ptau0,
    ptau1,
    "QuorumZero Testnet Ceremony",
    ptauEntropy
  );
  await snarkjs.powersOfTau.preparePhase2(ptau1, ptauPath);
  console.log(`[ptau] Generated local Testnet Phase-2 ptau at ${ptauPath}`);
}

async function main() {
  mkdirSync(ARTIFACTS_DIR, { recursive: true });
  mkdirSync(CONTRACT_SRC_DIR, { recursive: true });
  mkdirSync(WEB_ZK_DIR, { recursive: true });

  const wasmDest = path.join(ARTIFACTS_DIR, "quorum_vote.wasm");
  const zkeyFinalPath = path.join(ARTIFACTS_DIR, "quorum_vote_final.zkey");
  const vkJsonPath = path.join(ARTIFACTS_DIR, "verification_key.json");

  let vk;
  if (
    !FORCE_REBUILD_ZKEY &&
    existsSync(wasmDest) &&
    existsSync(zkeyFinalPath) &&
    existsSync(vkJsonPath)
  ) {
    console.log(
      "[1-2/5] Reusing existing compiled circuit & Groth16 zKey (pass --rebuild-zkey to force full ceremony)..."
    );
    vk = JSON.parse(readFileSync(vkJsonPath, "utf8"));
  } else {
    const circomBin = resolveCircomBinary();
    const circuitFile = path.join(CIRCUITS_DIR, "quorum_vote.circom");

    console.log(`[1/5] Compiling ${circuitFile} with ${circomBin} ...`);
    execFileSync(
      circomBin,
      [circuitFile, "--r1cs", "--wasm", "--sym", "-o", ARTIFACTS_DIR],
      { cwd: ROOT_DIR, stdio: "inherit" }
    );

    const wasmFromCircom = path.join(
      ARTIFACTS_DIR,
      "quorum_vote_js",
      "quorum_vote.wasm"
    );
    copyFileSync(wasmFromCircom, wasmDest);

    const r1csPath = path.join(ARTIFACTS_DIR, "quorum_vote.r1cs");
    const r1csInfo = await snarkjs.r1cs.info(r1csPath);
    console.log(
      `[1/5] R1CS compiled: nConstraints=${r1csInfo.nConstraints}, nPubInputs=${r1csInfo.nPubInputs}, nPrvInputs=${r1csInfo.nPrvInputs}`
    );

    const ptauPath = path.join(PTAU_DIR, `pot${PTAU_POWER}_final.ptau`);
    await ensurePtau(ptauPath);

    const zkey0Path = path.join(ARTIFACTS_DIR, "quorum_vote_0000.zkey");
    console.log("[2/5] Running Groth16 Phase-2 zKey setup...");
    await snarkjs.zKey.newZKey(r1csPath, ptauPath, zkey0Path);

    if (DETERMINISTIC_BEACON) {
      await snarkjs.zKey.beacon(
        zkey0Path,
        zkeyFinalPath,
        "QuorumZero Deterministic CI Beacon",
        "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20",
        10
      );
    } else {
      await snarkjs.zKey.contribute(
        zkey0Path,
        zkeyFinalPath,
        "QuorumZero Phase-2 CSPRNG Contribution",
        randomBytes(64).toString("hex")
      );
    }

    vk = await snarkjs.zKey.exportVerificationKey(zkeyFinalPath);
    writeFileSync(vkJsonPath, JSON.stringify(vk, null, 2) + "\n");
    console.log(
      `[2/5] Exported verification key (IC length = ${vk.IC.length}) -> ${vkJsonPath}`
    );
  }

  if (vk.IC.length !== 5) {
    throw new Error(`Expected 5 IC points (1 + 4 public inputs), got ${vk.IC.length}`);
  }

  console.log(
    "[3/5] Building domain-bound Poseidon Merkle tree & generating real Groth16 proof fixture..."
  );
  const poseidon = await buildPoseidon();
  const F = poseidon.F;
  const hash2 = (a, b) => BigInt(F.toString(poseidon([BigInt(a), BigInt(b)])));

  const zeroHashes = [0n];
  for (let lvl = 0; lvl < TREE_DEPTH; lvl++) {
    zeroHashes.push(hash2(zeroHashes[lvl], zeroHashes[lvl]));
  }

  const members = [
    { secret: 1010101010101010101n, nullifier: 2020202020202020202n },
    { secret: 3030303030303030303n, nullifier: 4040404040404040404n },
    { secret: 5050505050505050505n, nullifier: 6060606060606060606n },
  ];
  const leaves = members.map((m) => hash2(m.secret, m.nullifier));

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
  const defaultEnvNetworkId = Buffer.alloc(32, 0);
  const contractDomainTag = computeContractDomainTag(
    defaultEnvNetworkId,
    SAMPLE_CONTRACT_ID,
    domainId
  );
  const externalNullifier = hash2(contractDomainTag, proposalId);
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
  console.log(
    `[3/5] Sample Groth16 proof generated in ${proveMs} ms and verified off-chain!`
  );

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
    sampleContractId: SAMPLE_CONTRACT_ID,
    networkIdHex: defaultEnvNetworkId.toString("hex"),
    zeroHashesHex: zeroHashes.map((z) => fieldToBeBytes(z, 32).toString("hex")),
    leavesHex: leaves.map((l) => fieldToBeBytes(l, 32).toString("hex")),
    domainId: domainId.toString(),
    proposalId: proposalId.toString(),
    contractDomainTagHex: fieldToBeBytes(contractDomainTag, 32).toString("hex"),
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
// Circuit: circuits/quorum_vote.circom (QuorumVote(${TREE_DEPTH}), 7,288 R1CS constraints, BN254 Groth16)
// Encoding: Soroban Protocol 30 EIP-197 uncompressed big-endian (G2 Fp2 ordered as c1 || c0).
// Security Note: Compiled default key is for Testnet / Hackathon evaluation; production Mainnet
// deployments SHOULD supply an MPC ceremony key via \`custom_vk: Some(mpc_vk)\` in \`__constructor\`.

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
    pub const SAMPLE_CONTRACT_ID: &str = "${SAMPLE_CONTRACT_ID}";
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
