import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  BN254_FP_MODULUS,
  BN254_FR_MODULUS,
  QUORUM_ZERO_ERROR_MAP,
  type SnarkJsVerificationKey,
  VoteChoice,
  bigintToHex32,
  buildMerkleTree,
  computeExternalNullifier,
  encodeG1ForSoroban,
  encodeG2ForSoroban,
  encodeProofToScVal,
  extractContractErrorCode,
  generateIdentity,
  generateVoteProof,
  hexToBytes,
  identityFromSecrets,
  parseIdentityNote,
  terminateProver,
  verifyVoteProofOffchain,
} from "../src/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// packages/sdk/dist-test/test/sdk.test.js -> ../../../../circuits/artifacts
const ARTIFACTS_DIR = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "circuits",
  "artifacts"
);

const SAMPLE_CONTRACT_ID =
  "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";

describe("@quorum-zero/sdk cryptographic, validation & serialization suite", () => {
  after(async () => {
    await terminateProver();
  });

  it("generates, serializes, and strictly parses portable qz-note-v1 credentials", async () => {
    const id = await generateIdentity();
    assert.ok(id.secret > 0n && id.secret < BN254_FR_MODULUS);
    assert.ok(id.nullifier > 0n && id.nullifier < BN254_FR_MODULUS);
    assert.ok(id.note.startsWith("qz-note-v1:"));

    const restored = await parseIdentityNote(id.note);
    assert.equal(restored.secret, id.secret);
    assert.equal(restored.nullifier, id.nullifier);
    assert.equal(restored.commitment, id.commitment);
    assert.equal(restored.commitmentHex, id.commitmentHex);
  });

  it("rejects malformed hex strings, partial-byte typos, and non-canonical notes", async () => {
    assert.throws(() => hexToBytes("1g"), /non-hexadecimal/i);
    assert.throws(() => hexToBytes("-1"), /non-hexadecimal/i);
    assert.throws(() => hexToBytes("0x123"), /odd-length/i);
    assert.deepEqual(hexToBytes("0X0aFF"), new Uint8Array([0x0a, 0xff]));

    const valid = await identityFromSecrets(123n, 456n);
    const corruptedNote = valid.note.slice(0, -1) + "g";
    await assert.rejects(() => parseIdentityNote(corruptedNote), /64-character hexadecimal/i);

    const zeroSecretNote = `qz-note-v1:${"0".repeat(64)}:${"1".padStart(64, "0")}`;
    await assert.rejects(() => parseIdentityNote(zeroSecretNote), /strictly positive/i);
  });

  it("matches Circom/Soroban Poseidon Merkle & domain-bound externalNullifier fixture bit-for-bit", async () => {
    const fixtureRaw = readFileSync(
      path.join(ARTIFACTS_DIR, "sample_proof_fixture.json"),
      "utf8"
    );
    const fixture = JSON.parse(fixtureRaw) as {
      sampleContractId: string;
      domainId: string;
      proposalId: string;
      zeroHashesHex: string[];
      leavesHex: string[];
      merkleRootHex: string;
      externalNullifierHex: string;
    };

    const emptyTree = await buildMerkleTree([]);
    assert.equal(bigintToHex32(emptyTree.root), fixture.zeroHashesHex[12]);

    const leaves = fixture.leavesHex.map((h) => BigInt("0x" + h));
    const tree = await buildMerkleTree(leaves);
    assert.equal(bigintToHex32(tree.root), fixture.merkleRootHex);

    const derivedExtNullifier = await computeExternalNullifier(
      BigInt(fixture.domainId),
      BigInt(fixture.proposalId),
      {
        contractId: fixture.sampleContractId,
        networkIdBytes: new Uint8Array(32), // Rust Env::default() zero network_id
      }
    );
    assert.equal(
      bigintToHex32(derivedExtNullifier),
      fixture.externalNullifierHex
    );

    // Changing contractId with identical domainId & proposalId MUST produce a distinct externalNullifier
    const otherContractExt = await computeExternalNullifier(
      BigInt(fixture.domainId),
      BigInt(fixture.proposalId),
      {
        contractId: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
        networkIdBytes: new Uint8Array(32),
      }
    );
    assert.notEqual(derivedExtNullifier, otherContractExt);
  });

  it("enforces Merkle tree depth bounds, non-zero commitments, and duplicate-leaf rejection", async () => {
    await assert.rejects(() => buildMerkleTree([], 0), /Invalid Merkle tree depth/i);
    await assert.rejects(() => buildMerkleTree([], 31), /Invalid Merkle tree depth/i);
    await assert.rejects(() => buildMerkleTree([0n]), /Zero commitment/i);
    await assert.rejects(() => buildMerkleTree([42n, 42n]), /Duplicate leaf/i);

    const tree = await buildMerkleTree([101n, 202n]);
    assert.throws(() => tree.generateWitness(1.5), /out of range/i);
    assert.throws(() => tree.generateWitness(-1), /out of range/i);
  });

  it("generates a valid BN254 Groth16 vote proof, detects publicSignals tampering, & encodes ScVal without Node Buffer", async () => {
    const wasmPath = path.join(ARTIFACTS_DIR, "quorum_vote.wasm");
    const zkeyPath = path.join(ARTIFACTS_DIR, "quorum_vote_final.zkey");
    const vk = JSON.parse(
      readFileSync(path.join(ARTIFACTS_DIR, "verification_key.json"), "utf8")
    ) as SnarkJsVerificationKey;

    const m0 = await identityFromSecrets(1111111n, 2222222n);
    const m1 = await identityFromSecrets(3333333n, 4444444n);
    const leaves = [m0.commitment, m1.commitment];

    const generated = await generateVoteProof({
      identity: m1,
      leaves,
      contractId: SAMPLE_CONTRACT_ID,
      domainId: 20261229n,
      proposalId: 42n,
      voteChoice: VoteChoice.For,
      wasmSource: wasmPath,
      zkeySource: zkeyPath,
    });

    assert.equal(generated.leafIndex, 1);
    assert.equal(generated.proof.a.length, 64);
    assert.equal(generated.proof.b.length, 128);
    assert.equal(generated.proof.c.length, 64);

    assert.equal(await verifyVoteProofOffchain(vk, generated), true);

    // Tampering voteChoice on GeneratedVoteProof without updating proof MUST fail verifyVoteProofOffchain
    assert.equal(
      await verifyVoteProofOffchain(vk, {
        ...generated,
        voteChoice: VoteChoice.Against,
      }),
      false
    );

    const savedBuffer: unknown = Reflect.get(globalThis, "Buffer");
    try {
      Reflect.set(globalThis, "Buffer", undefined);
      const scVal = encodeProofToScVal(generated.proof);
      assert.equal(scVal.switch().name, "scvMap");
      assert.equal(scVal.map()?.length, 3);
    } finally {
      Reflect.set(globalThis, "Buffer", savedBuffer);
    }
  });

  it("validates projective Z, infinity points, Fp range, and error code map completeness", () => {
    assert.throws(() => encodeG1ForSoroban(["", "1", "1"]), /Malformed BN254 Fp/i);
    assert.throws(() => encodeG1ForSoroban(["0", "0", "1"]), /infinity/i);
    assert.throws(() => encodeG1ForSoroban(["1", "2", "0"]), /infinity/i);
    assert.throws(() => encodeG1ForSoroban(["1", "2", "2"]), /Unnormalized projective G1/i);
    assert.throws(
      () => encodeG1ForSoroban([BN254_FP_MODULUS.toString(), "2", "1"]),
      /out of range/i
    );
    assert.throws(
      () =>
        encodeG2ForSoroban([
          ["1", "2"],
          ["3", "4"],
          ["2", "0"],
        ]),
      /Unnormalized projective G2/i
    );

    assert.equal(extractContractErrorCode("HostError: Error(Contract, #25)"), 25);
    assert.equal(QUORUM_ZERO_ERROR_MAP[25], "ProposalGrantExceedsCap");
    assert.equal(QUORUM_ZERO_ERROR_MAP[26], "CorruptedMerkleState");
    assert.equal(extractContractErrorCode("unrelated network error"), null);
  });
});
