use soroban_sdk::{contracttype, Address, BytesN, String, Vec, U256};

pub const TREE_DEPTH: u32 = 12;
pub const MAX_LEAVES: u32 = 1 << TREE_DEPTH; // 4,096 anonymous members per census
pub const ROOT_HISTORY_SIZE: u32 = 32;
pub const EXPECTED_IC_LEN: u32 = 5; // IC_0 + 4 public inputs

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
