pragma circom 2.1.6;

include "../node_modules/circomlib/circuits/poseidon.circom";

/**
 * MerkleInclusionSelector
 * Enforces pathBit in {0, 1} and routes (current, sibling) to (left, right).
 */
template MerkleInclusionSelector() {
    signal input current;
    signal input sibling;
    signal input pathBit;

    signal output left;
    signal output right;

    // Enforce boolean path index: pathBit in {0, 1}
    pathBit * (1 - pathBit) === 0;

    signal diff;
    diff <== sibling - current;
    left <== current + pathBit * diff;
    right <== sibling - pathBit * diff;
}

/**
 * QuorumVote(levels)
 *
 * Zero-Knowledge Anonymous Governance Ballot over BN254 (Groth16) designed for
 * native verification on Stellar Soroban Protocol 30 (`env.crypto().bn254()`
 * + `soroban-poseidon`).
 *
 * Public inputs (4 BN254 Fr elements):
 *   0: merkleRoot        - On-chain Poseidon(2) Merkle root of registered members
 *   1: nullifierHash     - Poseidon(2)([identityNullifier, externalNullifier])
 *   2: externalNullifier - Poseidon(2)([domainId, proposalId]) scoped to 1 proposal
 *   3: voteChoice        - 0 = Against, 1 = For, 2 = Abstain
 */
template QuorumVote(levels) {
    // Public inputs
    signal input merkleRoot;
    signal input nullifierHash;
    signal input externalNullifier;
    signal input voteChoice;

    // Private witness inputs
    signal input identitySecret;
    signal input identityNullifier;
    signal input pathElements[levels];
    signal input pathIndices[levels];

    // 1. Leaf commitment = Poseidon(2)([identitySecret, identityNullifier])
    component leafHasher = Poseidon(2);
    leafHasher.inputs[0] <== identitySecret;
    leafHasher.inputs[1] <== identityNullifier;

    // 2. Incremental Merkle path verification (depth = `levels`)
    component selectors[levels];
    component levelHashers[levels];
    signal levelHashes[levels + 1];
    levelHashes[0] <== leafHasher.out;

    for (var i = 0; i < levels; i++) {
        selectors[i] = MerkleInclusionSelector();
        selectors[i].current <== levelHashes[i];
        selectors[i].sibling <== pathElements[i];
        selectors[i].pathBit <== pathIndices[i];

        levelHashers[i] = Poseidon(2);
        levelHashers[i].inputs[0] <== selectors[i].left;
        levelHashers[i].inputs[1] <== selectors[i].right;

        levelHashes[i + 1] <== levelHashers[i].out;
    }

    merkleRoot === levelHashes[levels];

    // 3. Deterministic proposal-scoped nullifier derivation
    component nullifierHasher = Poseidon(2);
    nullifierHasher.inputs[0] <== identityNullifier;
    nullifierHasher.inputs[1] <== externalNullifier;
    nullifierHash === nullifierHasher.out;

    // 4. Ballot choice constraint: voteChoice in {0, 1, 2}
    //    (voteChoice) * (voteChoice - 1) * (voteChoice - 2) === 0
    signal v01;
    v01 <== voteChoice * (voteChoice - 1);
    v01 * (voteChoice - 2) === 0;
}

component main {public [merkleRoot, nullifierHash, externalNullifier, voteChoice]} = QuorumVote(12);
