import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { SnarkJsVerificationKey } from "snarkjs";
import {
  BN254_FR_MODULUS,
  VoteChoice,
  bigintToHex32,
  buildMerkleTree,
  encodeProofToScVal,
  extractContractErrorCode,
  generateIdentity,
  generateVoteProof,
  identityFromSecrets,
  parseIdentityNote,
  verifyVoteProofOffchain,
} from "../src/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// packages/sdk/dist/test/sdk.test.js -> ../../../../circuits/artifacts
const ARTIFACTS_DIR = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "circuits",
  "artifacts"
);

describe("@quorum-zero/sdk cryptographic & serialization suite", () => {
  after(async () => {
    const curve: unknown = Reflect.get(globalThis, "curve_bn128");
    if (
      typeof curve === "object" &&
      curve !== null &&
      "terminate" in curve &&
      typeof curve.terminate === "function"
    ) {
      await curve.terminate();
    }
  });
  it("generates, serializes, and parses portable qz-note-v1 credentials", async () => {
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

  it("matches Circom/Soroban Poseidon Merkle fixture bit-for-bit", async () => {
    const fixtureRaw = readFileSync(
      path.join(ARTIFACTS_DIR, "sample_proof_fixture.json"),
      "utf8"
    );
    const fixture = JSON.parse(fixtureRaw) as {
      zeroHashesHex: string[];
      leavesHex: string[];
      merkleRootHex: string;
    };

    const emptyTree = await buildMerkleTree([]);
    assert.equal(
      bigintToHex32(emptyTree.root),
      fixture.zeroHashesHex[12]
    );

    const leaves = fixture.leavesHex.map((h) => BigInt("0x" + h));
    const tree = await buildMerkleTree(leaves);
    assert.equal(bigintToHex32(tree.root), fixture.merkleRootHex);
  });

  it("generates a valid BN254 Groth16 vote proof & encodes EIP-197 Soroban ScVal", async () => {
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

    const ok = await verifyVoteProofOffchain(vk, generated);
    assert.equal(ok, true);

    const scVal = encodeProofToScVal(generated.proof);
    assert.equal(scVal.switch().name, "scvMap");
    assert.equal(scVal.map()?.length, 3);
  });

  it("parses Soroban contract error codes from RPC diagnostics", () => {
    assert.equal(
      extractContractErrorCode("HostError: Error(Contract, #18)"),
      18
    );
    assert.equal(extractContractErrorCode("unrelated network error"), null);
  });
});
