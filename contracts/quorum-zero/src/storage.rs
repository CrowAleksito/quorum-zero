use soroban_sdk::{contracttype, Address, Env, Vec, U256};

use crate::{
    errors::QuorumZeroError,
    types::{GovernancePolicy, Proposal, VerificationKey, LEAF_CHUNK_SIZE},
};

// 15-day threshold -> extend to 30 days on every touch (avoids 24-hour no-op TTL cliff
// while remaining safely below Testnet & Mainnet max_entry_ttl limits).
const TTL_THRESHOLD: u32 = 259_200; // ~15 days at 5s/ledger
const TTL_EXTEND_TO: u32 = 518_400; // ~30 days at 5s/ledger

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    // Instance keys
    Initialized,
    Admin,
    Token,
    DomainId,
    OpenRegistration,
    GovernancePolicy,
    VerificationKey,
    ReservedTreasury,
    ClaimableTreasury,
    ProposalCount,
    LeafCount,
    CurrentRoot,
    ZeroHashes,
    FilledSubtrees,
    RootHistory,
    RootHistoryIndex,

    // Persistent keys
    Whitelisted(Address),
    RegisteredMember(Address),
    CommitmentIndex(U256),
    /// Stores up to `LEAF_CHUNK_SIZE` (128) leaves per entry so 256-leaf pagination
    /// touches at most 2-3 ledger entries (well below Soroban's 100-entry footprint limit).
    LeafChunk(u32),
    Proposal(u64),
    Nullifier(u64, U256),
}

pub fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

pub fn bump_persistent(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

pub fn is_initialized(env: &Env) -> bool {
    env.storage().instance().has(&DataKey::Initialized)
}

pub fn set_initialized(env: &Env) {
    env.storage().instance().set(&DataKey::Initialized, &true);
}

pub fn get_admin(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Admin).unwrap()
}

pub fn set_admin(env: &Env, admin: &Address) {
    env.storage().instance().set(&DataKey::Admin, admin);
}

pub fn get_token(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Token).unwrap()
}

pub fn set_token(env: &Env, token: &Address) {
    env.storage().instance().set(&DataKey::Token, token);
}

pub fn get_domain_id(env: &Env) -> u64 {
    env.storage().instance().get(&DataKey::DomainId).unwrap()
}

pub fn set_domain_id(env: &Env, domain_id: u64) {
    env.storage().instance().set(&DataKey::DomainId, &domain_id);
}

pub fn is_open_registration(env: &Env) -> bool {
    env.storage()
        .instance()
        .get(&DataKey::OpenRegistration)
        .unwrap_or(false)
}

pub fn set_open_registration(env: &Env, open: bool) {
    env.storage()
        .instance()
        .set(&DataKey::OpenRegistration, &open);
}

pub fn get_governance_policy(env: &Env) -> GovernancePolicy {
    env.storage()
        .instance()
        .get(&DataKey::GovernancePolicy)
        .unwrap()
}

pub fn set_governance_policy(env: &Env, policy: &GovernancePolicy) {
    env.storage()
        .instance()
        .set(&DataKey::GovernancePolicy, policy);
}

pub fn get_vk(env: &Env) -> VerificationKey {
    env.storage()
        .instance()
        .get(&DataKey::VerificationKey)
        .unwrap()
}

pub fn set_vk(env: &Env, vk: &VerificationKey) {
    env.storage().instance().set(&DataKey::VerificationKey, vk);
}

pub fn get_reserved_treasury(env: &Env) -> i128 {
    env.storage()
        .instance()
        .get(&DataKey::ReservedTreasury)
        .unwrap_or(0)
}

pub fn set_reserved_treasury(env: &Env, reserved: i128) {
    env.storage()
        .instance()
        .set(&DataKey::ReservedTreasury, &reserved);
}

pub fn get_claimable_treasury(env: &Env) -> i128 {
    env.storage()
        .instance()
        .get(&DataKey::ClaimableTreasury)
        .unwrap_or(0)
}

pub fn set_claimable_treasury(env: &Env, claimable: i128) {
    env.storage()
        .instance()
        .set(&DataKey::ClaimableTreasury, &claimable);
}

pub fn get_proposal_count(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get(&DataKey::ProposalCount)
        .unwrap_or(0)
}

pub fn set_proposal_count(env: &Env, count: u64) {
    env.storage()
        .instance()
        .set(&DataKey::ProposalCount, &count);
}

pub fn get_leaf_count(env: &Env) -> u32 {
    env.storage()
        .instance()
        .get(&DataKey::LeafCount)
        .unwrap_or(0)
}

pub fn set_leaf_count(env: &Env, count: u32) {
    env.storage().instance().set(&DataKey::LeafCount, &count);
}

pub fn get_current_root(env: &Env) -> U256 {
    env.storage().instance().get(&DataKey::CurrentRoot).unwrap()
}

pub fn set_current_root(env: &Env, root: &U256) {
    env.storage().instance().set(&DataKey::CurrentRoot, root);
}

pub fn get_zero_hashes(env: &Env) -> Vec<U256> {
    env.storage().instance().get(&DataKey::ZeroHashes).unwrap()
}

pub fn set_zero_hashes(env: &Env, zeroes: &Vec<U256>) {
    env.storage().instance().set(&DataKey::ZeroHashes, zeroes);
}

pub fn get_filled_subtrees(env: &Env) -> Vec<U256> {
    env.storage()
        .instance()
        .get(&DataKey::FilledSubtrees)
        .unwrap()
}

pub fn set_filled_subtrees(env: &Env, subtrees: &Vec<U256>) {
    env.storage()
        .instance()
        .set(&DataKey::FilledSubtrees, subtrees);
}

pub fn get_root_history(env: &Env) -> Vec<U256> {
    env.storage().instance().get(&DataKey::RootHistory).unwrap()
}

pub fn set_root_history(env: &Env, history: &Vec<U256>) {
    env.storage().instance().set(&DataKey::RootHistory, history);
}

pub fn get_root_history_index(env: &Env) -> u32 {
    env.storage()
        .instance()
        .get(&DataKey::RootHistoryIndex)
        .unwrap_or(0)
}

pub fn set_root_history_index(env: &Env, idx: u32) {
    env.storage()
        .instance()
        .set(&DataKey::RootHistoryIndex, &idx);
}

pub fn is_whitelisted(env: &Env, member: &Address) -> bool {
    let key = DataKey::Whitelisted(member.clone());
    if let Some(allowed) = env.storage().persistent().get::<_, bool>(&key) {
        bump_persistent(env, &key);
        allowed
    } else {
        false
    }
}

pub fn set_whitelisted(env: &Env, member: &Address, allowed: bool) {
    let key = DataKey::Whitelisted(member.clone());
    env.storage().persistent().set(&key, &allowed);
    bump_persistent(env, &key);
}

pub fn get_registered_member(env: &Env, member: &Address) -> Option<u32> {
    let key = DataKey::RegisteredMember(member.clone());
    let val = env.storage().persistent().get(&key);
    if val.is_some() {
        bump_persistent(env, &key);
    }
    val
}

pub fn set_registered_member(env: &Env, member: &Address, leaf_index: u32) {
    let key = DataKey::RegisteredMember(member.clone());
    env.storage().persistent().set(&key, &leaf_index);
    bump_persistent(env, &key);
}

pub fn has_commitment(env: &Env, commitment: &U256) -> bool {
    let key = DataKey::CommitmentIndex(commitment.clone());
    let exists = env.storage().persistent().has(&key);
    if exists {
        bump_persistent(env, &key);
    }
    exists
}

pub fn set_commitment_index(env: &Env, commitment: &U256, leaf_index: u32) {
    let key = DataKey::CommitmentIndex(commitment.clone());
    env.storage().persistent().set(&key, &leaf_index);
    bump_persistent(env, &key);
}

pub fn append_leaf_to_chunk(
    env: &Env,
    leaf_index: u32,
    commitment: &U256,
) -> Result<(), QuorumZeroError> {
    let chunk_id = leaf_index / LEAF_CHUNK_SIZE;
    let expected_offset = leaf_index % LEAF_CHUNK_SIZE;
    let key = DataKey::LeafChunk(chunk_id);
    let mut chunk: Vec<U256> = env
        .storage()
        .persistent()
        .get(&key)
        .unwrap_or_else(|| Vec::new(env));
    if chunk.len() != expected_offset {
        return Err(QuorumZeroError::CorruptedMerkleState);
    }
    chunk.push_back(commitment.clone());
    env.storage().persistent().set(&key, &chunk);
    bump_persistent(env, &key);
    Ok(())
}

pub fn get_leaves_range(env: &Env, start: u32, end: u32) -> Result<Vec<U256>, QuorumZeroError> {
    let mut out = Vec::new(env);
    if start >= end {
        return Ok(out);
    }
    let first_chunk = start / LEAF_CHUNK_SIZE;
    let last_chunk = (end - 1) / LEAF_CHUNK_SIZE;

    for chunk_id in first_chunk..=last_chunk {
        let key = DataKey::LeafChunk(chunk_id);
        let chunk: Vec<U256> = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(QuorumZeroError::CorruptedMerkleState)?;
        bump_persistent(env, &key);

        let chunk_base = chunk_id * LEAF_CHUNK_SIZE;
        let local_start = start.saturating_sub(chunk_base);
        let local_end = (end - chunk_base).min(LEAF_CHUNK_SIZE);

        for offset in local_start..local_end {
            let leaf = chunk
                .get(offset)
                .ok_or(QuorumZeroError::CorruptedMerkleState)?;
            out.push_back(leaf);
        }
    }
    Ok(out)
}

pub fn get_proposal(env: &Env, proposal_id: u64) -> Option<Proposal> {
    let key = DataKey::Proposal(proposal_id);
    let val = env.storage().persistent().get(&key);
    if val.is_some() {
        bump_persistent(env, &key);
    }
    val
}

pub fn set_proposal(env: &Env, proposal: &Proposal) {
    let key = DataKey::Proposal(proposal.id);
    env.storage().persistent().set(&key, proposal);
    bump_persistent(env, &key);
}

pub fn has_nullifier(env: &Env, proposal_id: u64, nullifier_hash: &U256) -> bool {
    let key = DataKey::Nullifier(proposal_id, nullifier_hash.clone());
    let exists = env.storage().persistent().has(&key);
    if exists {
        bump_persistent(env, &key);
    }
    exists
}

pub fn set_nullifier_used(env: &Env, proposal_id: u64, nullifier_hash: &U256) {
    let key = DataKey::Nullifier(proposal_id, nullifier_hash.clone());
    env.storage().persistent().set(&key, &true);
    bump_persistent(env, &key);
}
