use soroban_poseidon::PoseidonSponge;
use soroban_sdk::{crypto::bn254::Bn254Fr, vec, Env, Vec, U256};

use crate::{
    errors::QuorumZeroError,
    storage,
    types::{MAX_LEAVES, ROOT_HISTORY_SIZE, TREE_DEPTH},
};

/// Initializes the depth-12 incremental Poseidon(2) Merkle tree (`T = 3` over `BN254Fr`),
/// precomputing the empty-subtree hashes `Z[0..=12]` with `Z[0] = 0`.
/// Reuses a single `PoseidonSponge` instance across all 12 hashes to avoid repeated
/// host MDS/round-constant table allocations.
pub fn init_tree(env: &Env) -> U256 {
    let mut sponge = PoseidonSponge::<3, Bn254Fr>::new(env);

    let mut zeroes = Vec::new(env);
    let mut filled = Vec::new(env);

    let mut current = U256::from_u32(env, 0);
    zeroes.push_back(current.clone());

    for _ in 0..TREE_DEPTH {
        filled.push_back(current.clone());
        let pair = vec![env, current.clone(), current];
        current = sponge.compute_hash(&pair);
        zeroes.push_back(current.clone());
    }

    let mut history = Vec::new(env);
    history.push_back(current.clone());

    storage::set_zero_hashes(env, &zeroes);
    storage::set_filled_subtrees(env, &filled);
    storage::set_leaf_count(env, 0);
    storage::set_current_root(env, &current);
    storage::set_root_history(env, &history);
    storage::set_root_history_index(env, 0);

    current
}

/// Appends a canonical leaf commitment into the on-chain incremental Poseidon(2) Merkle tree,
/// updating `filled_subtrees`, `current_root`, and the 32-root circular history buffer.
pub fn append_commitment(env: &Env, commitment: &U256) -> Result<(u32, U256), QuorumZeroError> {
    let leaf_index = storage::get_leaf_count(env);
    if leaf_index >= MAX_LEAVES {
        return Err(QuorumZeroError::MerkleTreeFull);
    }

    let zeroes = storage::get_zero_hashes(env);
    let mut filled = storage::get_filled_subtrees(env);
    let mut sponge = PoseidonSponge::<3, Bn254Fr>::new(env);

    let mut current_index = leaf_index;
    let mut current_hash = commitment.clone();

    for lvl in 0..TREE_DEPTH {
        let pair = if (current_index & 1) == 0 {
            filled.set(lvl, current_hash.clone());
            let zero_right = zeroes.get(lvl).unwrap();
            vec![env, current_hash, zero_right]
        } else {
            let left_sibling = filled.get(lvl).unwrap();
            vec![env, left_sibling, current_hash]
        };
        current_hash = sponge.compute_hash(&pair);
        current_index >>= 1;
    }

    storage::set_leaf(env, leaf_index, commitment);
    storage::set_commitment_index(env, commitment, leaf_index);
    storage::set_leaf_count(env, leaf_index + 1);
    storage::set_filled_subtrees(env, &filled);
    storage::set_current_root(env, &current_hash);

    // Push into circular 32-root history buffer so concurrent voters are not front-run
    // by new member registrations while generating their proof in the browser.
    let mut history = storage::get_root_history(env);
    let next_pos = (storage::get_root_history_index(env) + 1) % ROOT_HISTORY_SIZE;
    if history.len() < ROOT_HISTORY_SIZE {
        history.push_back(current_hash.clone());
    } else {
        history.set(next_pos, current_hash.clone());
    }
    storage::set_root_history(env, &history);
    storage::set_root_history_index(env, next_pos);

    Ok((leaf_index, current_hash))
}

pub fn is_known_root(env: &Env, root: &U256) -> bool {
    let history = storage::get_root_history(env);
    for r in history.iter() {
        if &r == root {
            return true;
        }
    }
    false
}

/// Computes `externalNullifier = Poseidon(2)([domain_id, proposal_id])` on BN254Fr.
pub fn compute_external_nullifier(env: &Env, domain_id: u64, proposal_id: u64) -> U256 {
    let mut sponge = PoseidonSponge::<3, Bn254Fr>::new(env);
    let inputs = vec![
        env,
        U256::from_u128(env, domain_id as u128),
        U256::from_u128(env, proposal_id as u128),
    ];
    sponge.compute_hash(&inputs)
}
