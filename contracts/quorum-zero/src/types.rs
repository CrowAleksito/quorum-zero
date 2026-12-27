use soroban_sdk::{contracttype, Address, BytesN, String, Vec, U256};

pub const TREE_DEPTH: u32 = 12;
pub const MAX_LEAVES: u32 = 1 << TREE_DEPTH; // 4,096 anonymous members per census
pub const LEAF_CHUNK_SIZE: u32 = 128; // 128 leaves per Persistent entry -> 32 chunks max (< 100 Soroban footprint limit)
pub const ROOT_HISTORY_SIZE: u32 = 32;
pub const EXPECTED_IC_LEN: u32 = 5; // IC_0 + 4 public inputs

pub const MAX_TITLE_BYTES: u32 = 200;
pub const MAX_DESCRIPTION_BYTES: u32 = 2_048;
pub const MIN_DURATION_ADMIN_SECS: u64 = 600; // 10 min default floor in AdminGated
pub const MIN_DURATION_SANDBOX_SECS: u64 = 60; // 1 min floor in OpenSandbox
pub const DEFAULT_MAX_DURATION_SECS: u64 = 2_592_000; // 30 days max voting window
pub const HARD_MAX_DURATION_SECS: u64 = 7_776_000; // 90 days absolute ceiling
pub const DEFAULT_SANDBOX_MAX_GRANT: i128 = 10_000_000_000; // 1,000 XLM per OpenSandbox proposal

pub const VOTE_AGAINST: u32 = 0;
pub const VOTE_FOR: u32 = 1;
pub const VOTE_ABSTAIN: u32 = 2;

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum ProposalStatus {
    Active = 0,
    Executed = 1,
    Defeated = 2,
    Cancelled = 3,
    Claimable = 4,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GovernancePolicy {
    pub min_quorum: u32,
    pub min_duration_secs: u64,
    pub max_duration_secs: u64,
    /// Maximum SEP-41 token amount per proposal (`0` = no per-proposal cap beyond `available_amount`).
    pub max_grant_amount: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Groth16Proof {
    /// BN254 G1 affine point: uncompressed big-endian `be32(X) || be32(Y)`
    pub a: BytesN<64>,
    /// BN254 G2 affine point: EIP-197 `be32(X_c1) || be32(X_c0) || be32(Y_c1) || be32(Y_c0)`
    pub b: BytesN<128>,
    /// BN254 G1 affine point: uncompressed big-endian `be32(X) || be32(Y)`
    pub c: BytesN<64>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VerificationKey {
    pub alpha_g1: BytesN<64>,
    pub beta_g2: BytesN<128>,
    pub gamma_g2: BytesN<128>,
    pub delta_g2: BytesN<128>,
    /// Length = 5: `[IC_0, IC_merkleRoot, IC_nullifierHash, IC_externalNullifier, IC_voteChoice]`
    pub ic: Vec<BytesN<64>>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Proposal {
    pub id: u64,
    pub proposer: Address,
    pub title: String,
    pub description: String,
    pub recipient: Address,
    pub amount: i128,
    pub external_nullifier: U256,
    pub snapshot_root: U256,
    pub snapshot_member_count: u32,
    pub created_at: u64,
    pub deadline: u64,
    pub quorum: u32,
    pub allow_early_finalize: bool,
    pub for_votes: u32,
    pub against_votes: u32,
    pub abstain_votes: u32,
    pub status: ProposalStatus,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasurySummary {
    pub token: Address,
    pub total_balance: i128,
    pub reserved_amount: i128,
    pub available_amount: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DaoConfig {
    pub admin: Address,
    pub token: Address,
    pub domain_id: u64,
    pub open_registration: bool,
    pub member_count: u32,
    pub current_root: U256,
    pub proposal_count: u64,
}
