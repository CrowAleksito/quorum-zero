use soroban_sdk::{contracttype, Address, Env, Vec, U256};

use crate::types::{Proposal, VerificationKey};

const TTL_THRESHOLD: u32 = 17_280; // ~1 day at 5s/ledger
const TTL_EXTEND_TO: u32 = 518_400; // ~30 days at 5s/ledger (safe on Testnet & Mainnet)

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    // Instance keys
    Initialized,
    Admin,
    Token,
    DomainId,
    OpenRegistration,
    VerificationKey,
    ReservedTreasury,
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
    Leaf(u32),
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
    env.storage().persistent().get(&key).unwrap_or(false)
}

pub fn set_whitelisted(env: &Env, member: &Address, allowed: bool) {
    let key = DataKey::Whitelisted(member.clone());
    env.storage().persistent().set(&key, &allowed);
    bump_persistent(env, &key);
}

pub fn get_registered_member(env: &Env, member: &Address) -> Option<u32> {
    let key = DataKey::RegisteredMember(member.clone());
    env.storage().persistent().get(&key)
}

pub fn set_registered_member(env: &Env, member: &Address, leaf_index: u32) {
    let key = DataKey::RegisteredMember(member.clone());
    env.storage().persistent().set(&key, &leaf_index);
    bump_persistent(env, &key);
}

pub fn has_commitment(env: &Env, commitment: &U256) -> bool {
    let key = DataKey::CommitmentIndex(commitment.clone());
    env.storage().persistent().has(&key)
}

pub fn set_commitment_index(env: &Env, commitment: &U256, leaf_index: u32) {
    let key = DataKey::CommitmentIndex(commitment.clone());
    env.storage().persistent().set(&key, &leaf_index);
    bump_persistent(env, &key);
}

pub fn get_leaf(env: &Env, index: u32) -> Option<U256> {
    let key = DataKey::Leaf(index);
    env.storage().persistent().get(&key)
}

pub fn set_leaf(env: &Env, index: u32, commitment: &U256) {
    let key = DataKey::Leaf(index);
    env.storage().persistent().set(&key, commitment);
    bump_persistent(env, &key);
}

pub fn get_proposal(env: &Env, proposal_id: u64) -> Option<Proposal> {
    let key = DataKey::Proposal(proposal_id);
    env.storage().persistent().get(&key)
}

pub fn set_proposal(env: &Env, proposal: &Proposal) {
    let key = DataKey::Proposal(proposal.id);
    env.storage().persistent().set(&key, proposal);
    bump_persistent(env, &key);
}

pub fn has_nullifier(env: &Env, proposal_id: u64, nullifier_hash: &U256) -> bool {
    let key = DataKey::Nullifier(proposal_id, nullifier_hash.clone());
    env.storage().persistent().has(&key)
}

pub fn set_nullifier_used(env: &Env, proposal_id: u64, nullifier_hash: &U256) {
    let key = DataKey::Nullifier(proposal_id, nullifier_hash.clone());
    env.storage().persistent().set(&key, &true);
    bump_persistent(env, &key);
}
