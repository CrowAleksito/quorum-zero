use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum QuorumZeroError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    Unauthorized = 3,
    MemberNotWhitelisted = 4,
    MemberAlreadyRegistered = 5,
    CommitmentAlreadyExists = 6,
    ZeroCommitment = 7,
    NonCanonicalFieldElement = 8,
    MerkleTreeFull = 9,
    UnknownMerkleRoot = 10,
    ProposalNotFound = 11,
    InvalidProposalConfig = 12,
    InsufficientTreasury = 13,
    VotingClosed = 14,
    VotingStillActive = 15,
    ProposalAlreadyFinalized = 16,
    InvalidVoteChoice = 17,
    NullifierAlreadyUsed = 18,
    InvalidVerificationKey = 19,
    InvalidProofPoint = 20,
    InvalidZkProof = 21,
    InvalidAmount = 22,
    ProposalNotCancellable = 23,
    GrantNotClaimable = 24,
    ProposalGrantExceedsCap = 25,
    CorruptedMerkleState = 26,
}
