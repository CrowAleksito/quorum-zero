#![no_std]

pub mod errors;
pub mod groth16;
pub mod merkle;
pub mod storage;
pub mod types;
pub mod vk_generated;

#[cfg(test)]
mod test;

use soroban_sdk::{
    contract, contractevent, contractimpl, panic_with_error, token, Address, Env, String, Vec, U256,
};

use crate::{
    errors::QuorumZeroError,
    types::{
        DaoConfig, GovernancePolicy, Groth16Proof, Proposal, ProposalStatus, TreasurySummary,
        VerificationKey, DEFAULT_MAX_DURATION_SECS, DEFAULT_SANDBOX_MAX_GRANT,
        HARD_MAX_DURATION_SECS, MAX_DESCRIPTION_BYTES, MAX_LEAVES, MAX_TITLE_BYTES,
        MIN_DURATION_ADMIN_SECS, MIN_DURATION_SANDBOX_SECS, VOTE_ABSTAIN, VOTE_AGAINST, VOTE_FOR,
    },
};

const MAX_LEAVES_PAGE: u32 = 256;

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminTransferred {
    #[topic]
    pub previous_admin: Address,
    #[topic]
    pub new_admin: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MemberWhitelisted {
    #[topic]
    pub member: Address,
    pub allowed: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MemberRegistered {
    #[topic]
    pub member: Address,
    pub leaf_index: u32,
    pub commitment: U256,
    pub new_root: U256,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasuryFunded {
    #[topic]
    pub funder: Address,
    pub amount: i128,
    pub available_amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProposalCreated {
    #[topic]
    pub proposal_id: u64,
    pub proposer: Address,
    pub recipient: Address,
    pub amount: i128,
    pub deadline: u64,
    pub quorum: u32,
    pub external_nullifier: U256,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AnonymousVoteCast {
    #[topic]
    pub proposal_id: u64,
    pub nullifier_hash: U256,
    pub vote_choice: u32,
    pub for_votes: u32,
    pub against_votes: u32,
    pub abstain_votes: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProposalFinalized {
    #[topic]
    pub proposal_id: u64,
    pub status: ProposalStatus,
    pub recipient: Address,
    pub amount: i128,
}

fn ensure_initialized(env: &Env) -> Result<(), QuorumZeroError> {
    if !storage::is_initialized(env) {
        return Err(QuorumZeroError::NotInitialized);
    }
    storage::bump_instance(env);
    Ok(())
}

fn default_policy_for_mode(open_registration: bool) -> GovernancePolicy {
    if open_registration {
        GovernancePolicy {
            min_quorum: 1,
            min_duration_secs: MIN_DURATION_SANDBOX_SECS,
            max_duration_secs: DEFAULT_MAX_DURATION_SECS,
            max_grant_amount: DEFAULT_SANDBOX_MAX_GRANT,
        }
    } else {
        GovernancePolicy {
            min_quorum: 1,
            min_duration_secs: MIN_DURATION_ADMIN_SECS,
            max_duration_secs: DEFAULT_MAX_DURATION_SECS,
            max_grant_amount: 0,
        }
    }
}

fn compute_treasury_summary(env: &Env) -> TreasurySummary {
    let token = storage::get_token(env);
    let token_client = token::Client::new(env, &token);
    let total_balance = token_client.balance(&env.current_contract_address()).max(0);
    let locked = storage::get_reserved_treasury(env)
        .saturating_add(storage::get_claimable_treasury(env))
        .max(0);
    // Clamp signed i128 at 0 so an external balance reduction (e.g. regulated SAC clawback)
    // never yields negative `available_amount` or blocks 0-amount signal proposals.
    let available_amount = total_balance.saturating_sub(locked).max(0);
    TreasurySummary {
        token,
        total_balance,
        reserved_amount: locked,
        available_amount,
    }
}

#[contract]
pub struct QuorumZeroContract;

#[contractimpl]
impl QuorumZeroContract {
    /// Initializes QuorumZero with a SEP-41 treasury asset, BN254 Groth16 verification key,
    /// domain separator `domain_id`, governance safety policy, and empty depth-12 Poseidon(2)
    /// Merkle tree.
    pub fn __constructor(
        env: Env,
        admin: Address,
        token: Address,
        domain_id: u64,
        open_registration: bool,
        custom_vk: Option<VerificationKey>,
    ) {
        if storage::is_initialized(&env) {
            panic_with_error!(&env, QuorumZeroError::AlreadyInitialized);
        }

        let vk = match custom_vk {
            Some(user_vk) => user_vk,
            None => vk_generated::default_verification_key(&env),
        };
        if let Err(err) = groth16::validate_verification_key(&env, &vk) {
            panic_with_error!(&env, err);
        }

        storage::set_admin(&env, &admin);
        storage::set_token(&env, &token);
        storage::set_domain_id(&env, domain_id);
        storage::set_open_registration(&env, open_registration);
        storage::set_governance_policy(&env, &default_policy_for_mode(open_registration));
        storage::set_vk(&env, &vk);
        storage::set_reserved_treasury(&env, 0);
        storage::set_claimable_treasury(&env, 0);
        storage::set_proposal_count(&env, 0);
        storage::set_whitelisted(&env, &admin, true);
        merkle::init_tree(&env);
        storage::set_initialized(&env);
        storage::bump_instance(&env);
    }

    /// Rotates the DAO administrator requiring dual authorization from both current and new admin
    /// to prevent accidental transfer to an unowned or mistyped address.
    pub fn transfer_admin(env: Env, new_admin: Address) -> Result<(), QuorumZeroError> {
        ensure_initialized(&env)?;
        let current_admin = storage::get_admin(&env);
        current_admin.require_auth();
        new_admin.require_auth();

        storage::set_admin(&env, &new_admin);
        storage::set_whitelisted(&env, &new_admin, true);
        env.events().publish_event(&AdminTransferred {
            previous_admin: current_admin,
            new_admin,
        });
        Ok(())
    }

    /// Admin-only: configures DAO proposal bounds (`min_quorum`, `min_duration_secs`,
    /// `max_duration_secs`, `max_grant_amount`).
    pub fn set_governance_policy(
        env: Env,
        policy: GovernancePolicy,
    ) -> Result<(), QuorumZeroError> {
        ensure_initialized(&env)?;
        let admin = storage::get_admin(&env);
        admin.require_auth();

        if policy.min_quorum == 0
            || policy.min_quorum > MAX_LEAVES
            || policy.min_duration_secs == 0
            || policy.max_duration_secs < policy.min_duration_secs
            || policy.max_duration_secs > HARD_MAX_DURATION_SECS
            || policy.max_grant_amount < 0
        {
            return Err(QuorumZeroError::InvalidProposalConfig);
        }

        storage::set_governance_policy(&env, &policy);
        Ok(())
    }

    /// Admin-only: adds or removes a member address from the census & proposal whitelist.
    pub fn whitelist_member(
        env: Env,
        member: Address,
        allowed: bool,
    ) -> Result<(), QuorumZeroError> {
        ensure_initialized(&env)?;
        let admin = storage::get_admin(&env);
        admin.require_auth();

        storage::set_whitelisted(&env, &member, allowed);
        env.events()
            .publish_event(&MemberWhitelisted { member, allowed });
        Ok(())
    }

    /// Admin-only: toggles between `AdminGated` (`false`) and `OpenSandbox` (`true`) registration,
    /// updating default governance safety floors accordingly.
    pub fn set_registration_mode(env: Env, open_registration: bool) -> Result<(), QuorumZeroError> {
        ensure_initialized(&env)?;
        let admin = storage::get_admin(&env);
        admin.require_auth();

        storage::set_open_registration(&env, open_registration);
        storage::set_governance_policy(&env, &default_policy_for_mode(open_registration));
        Ok(())
    }

    /// Registers a member's `Poseidon(identitySecret, identityNullifier)` leaf commitment
    /// into the on-chain depth-12 incremental Poseidon Merkle tree.
    pub fn register_commitment(
        env: Env,
        caller: Address,
        commitment: U256,
    ) -> Result<u32, QuorumZeroError> {
        ensure_initialized(&env)?;
        caller.require_auth();

        if !storage::is_open_registration(&env) && !storage::is_whitelisted(&env, &caller) {
            return Err(QuorumZeroError::MemberNotWhitelisted);
        }

        if commitment == U256::from_u32(&env, 0) {
            return Err(QuorumZeroError::ZeroCommitment);
        }
        groth16::ensure_canonical_fr(&env, &commitment)?;

        if storage::get_registered_member(&env, &caller).is_some() {
            return Err(QuorumZeroError::MemberAlreadyRegistered);
        }
        if storage::has_commitment(&env, &commitment) {
            return Err(QuorumZeroError::CommitmentAlreadyExists);
        }

        let (leaf_index, new_root) = merkle::append_commitment(&env, &commitment)?;
        storage::set_registered_member(&env, &caller, leaf_index);

        env.events().publish_event(&MemberRegistered {
            member: caller,
            leaf_index,
            commitment,
            new_root,
        });

        Ok(leaf_index)
    }

    /// Transfers SEP-41 tokens from `funder` into the DAO treasury so grant proposals can
    /// lock 1:1 backed escrow allocations.
    pub fn fund_treasury(
        env: Env,
        funder: Address,
        amount: i128,
    ) -> Result<TreasurySummary, QuorumZeroError> {
        ensure_initialized(&env)?;
        if amount <= 0 {
            return Err(QuorumZeroError::InvalidAmount);
        }
        funder.require_auth();

        let token_addr = storage::get_token(&env);
        let token_client = token::Client::new(&env, &token_addr);
        token_client.transfer(&funder, env.current_contract_address(), &amount);

        let summary = compute_treasury_summary(&env);
        env.events().publish_event(&TreasuryFunded {
            funder,
            amount,
            available_amount: summary.available_amount,
        });
        Ok(summary)
    }

    /// Creates a governance proposal and reserves `amount` of SEP-41 treasury funds in escrow.
    #[allow(clippy::too_many_arguments)]
    pub fn create_proposal(
        env: Env,
        proposer: Address,
        title: String,
        description: String,
        recipient: Address,
        amount: i128,
        duration_secs: u64,
        quorum: u32,
        allow_early_finalize: bool,
    ) -> Result<u64, QuorumZeroError> {
        ensure_initialized(&env)?;
        proposer.require_auth();

        let open_mode = storage::is_open_registration(&env);
        // In AdminGated mode, authorization requires active whitelist or admin status
        // so `whitelist_member(member, false)` immediately revokes proposal privileges.
        let is_authorized = open_mode
            || proposer == storage::get_admin(&env)
            || storage::is_whitelisted(&env, &proposer);
        if !is_authorized {
            return Err(QuorumZeroError::Unauthorized);
        }

        if title.is_empty()
            || title.len() > MAX_TITLE_BYTES
            || description.len() > MAX_DESCRIPTION_BYTES
        {
            return Err(QuorumZeroError::InvalidProposalConfig);
        }
        if amount < 0 {
            return Err(QuorumZeroError::InvalidAmount);
        }

        let policy = storage::get_governance_policy(&env);
        let leaf_count = storage::get_leaf_count(&env);

        if duration_secs < policy.min_duration_secs
            || duration_secs > policy.max_duration_secs
            || quorum < policy.min_quorum
            || quorum > MAX_LEAVES
        {
            return Err(QuorumZeroError::InvalidProposalConfig);
        }

        // In production AdminGated mode, enforce a census-majority quorum floor and forbid
        // unreachable quorums (> leaf_count) so a single member can neither 1-of-N rug-pull
        // nor permanently lock escrow with an impossible quorum.
        if !open_mode {
            let majority_floor = (leaf_count / 2) + 1;
            if leaf_count == 0 || quorum > leaf_count || quorum < majority_floor {
                return Err(QuorumZeroError::InvalidProposalConfig);
            }
        }

        if policy.max_grant_amount > 0 && amount > policy.max_grant_amount {
            return Err(QuorumZeroError::ProposalGrantExceedsCap);
        }

        let created_at = env.ledger().timestamp();
        let deadline = created_at
            .checked_add(duration_secs)
            .ok_or(QuorumZeroError::InvalidProposalConfig)?;

        let summary = compute_treasury_summary(&env);
        if amount > summary.available_amount {
            return Err(QuorumZeroError::InsufficientTreasury);
        }

        if amount > 0 {
            let current_reserved = storage::get_reserved_treasury(&env);
            storage::set_reserved_treasury(&env, current_reserved + amount);
        }

        let proposal_id = storage::get_proposal_count(&env) + 1;
        let domain_id = storage::get_domain_id(&env);
        let external_nullifier = merkle::compute_external_nullifier(&env, domain_id, proposal_id);
        let snapshot_root = storage::get_current_root(&env);

        let proposal = Proposal {
            id: proposal_id,
            proposer: proposer.clone(),
            title,
            description,
            recipient: recipient.clone(),
            amount,
            external_nullifier: external_nullifier.clone(),
            snapshot_root,
            snapshot_member_count: leaf_count,
            created_at,
            deadline,
            quorum,
            allow_early_finalize,
            for_votes: 0,
            against_votes: 0,
            abstain_votes: 0,
            status: ProposalStatus::Active,
        };

        storage::set_proposal(&env, &proposal);
        storage::set_proposal_count(&env, proposal_id);

        env.events().publish_event(&ProposalCreated {
            proposal_id,
            proposer,
            recipient,
            amount,
            deadline,
            quorum,
            external_nullifier,
        });

        Ok(proposal_id)
    }

    /// Cancels an active proposal and immediately unlocks its escrowed SEP-41 funds.
    /// Callable by `admin` at any time prior to settlement, or by `proposal.proposer`
    /// before any ballot has been cast.
    pub fn cancel_proposal(
        env: Env,
        caller: Address,
        proposal_id: u64,
    ) -> Result<ProposalStatus, QuorumZeroError> {
        ensure_initialized(&env)?;
        caller.require_auth();

        let mut proposal =
            storage::get_proposal(&env, proposal_id).ok_or(QuorumZeroError::ProposalNotFound)?;
        if proposal.status != ProposalStatus::Active {
            return Err(QuorumZeroError::ProposalAlreadyFinalized);
        }

        let total_votes = proposal
            .for_votes
            .saturating_add(proposal.against_votes)
            .saturating_add(proposal.abstain_votes);
        let is_admin = caller == storage::get_admin(&env);
        let is_proposer_pre_vote = caller == proposal.proposer && total_votes == 0;
        if !is_admin && !is_proposer_pre_vote {
            return Err(QuorumZeroError::ProposalNotCancellable);
        }

        if proposal.amount > 0 {
            let reserved = storage::get_reserved_treasury(&env);
            storage::set_reserved_treasury(&env, reserved.saturating_sub(proposal.amount).max(0));
        }

        proposal.status = ProposalStatus::Cancelled;
        storage::set_proposal(&env, &proposal);

        env.events().publish_event(&ProposalFinalized {
            proposal_id,
            status: ProposalStatus::Cancelled,
            recipient: proposal.recipient,
            amount: proposal.amount,
        });

        Ok(ProposalStatus::Cancelled)
    }

    /// Casts a zero-knowledge anonymous ballot verified on-chain via BN254 Groth16 multi-pairing.
    ///
    /// Accepts NO `voter: Address` and performs NO `require_auth()`.
    pub fn cast_vote(
        env: Env,
        proposal_id: u64,
        nullifier_hash: U256,
        vote_choice: u32,
        merkle_root: U256,
        proof: Groth16Proof,
    ) -> Result<(), QuorumZeroError> {
        ensure_initialized(&env)?;

        let mut proposal =
            storage::get_proposal(&env, proposal_id).ok_or(QuorumZeroError::ProposalNotFound)?;
        if proposal.status != ProposalStatus::Active {
            return Err(QuorumZeroError::ProposalAlreadyFinalized);
        }
        if env.ledger().timestamp() > proposal.deadline {
            return Err(QuorumZeroError::VotingClosed);
        }
        if vote_choice > VOTE_ABSTAIN {
            return Err(QuorumZeroError::InvalidVoteChoice);
        }

        groth16::ensure_canonical_fr(&env, &merkle_root)?;
        groth16::ensure_canonical_fr(&env, &nullifier_hash)?;

        if storage::has_nullifier(&env, proposal_id, &nullifier_hash) {
            return Err(QuorumZeroError::NullifierAlreadyUsed);
        }

        // Always accept `proposal.snapshot_root` (immune to 32-root ring eviction).
        // In AdminGated mode, strictly enforce `snapshot_root` to prevent post-proposal census
        // stuffing; in OpenSandbox mode, also allow roots from the 32-root ring buffer so newly
        // enrolled hackathon judges can immediately vote on pre-seeded proposals.
        let root_valid = merkle_root == proposal.snapshot_root
            || (storage::is_open_registration(&env) && merkle::is_known_root(&env, &merkle_root));
        if !root_valid {
            return Err(QuorumZeroError::UnknownMerkleRoot);
        }

        let vote_scalar = U256::from_u32(&env, vote_choice);
        let public_inputs = [
            merkle_root,
            nullifier_hash.clone(),
            proposal.external_nullifier.clone(),
            vote_scalar,
        ];

        let vk = storage::get_vk(&env);
        groth16::verify_groth16(&env, &vk, &proof, &public_inputs)?;

        storage::set_nullifier_used(&env, proposal_id, &nullifier_hash);

        match vote_choice {
            VOTE_AGAINST => proposal.against_votes += 1,
            VOTE_FOR => proposal.for_votes += 1,
            VOTE_ABSTAIN => proposal.abstain_votes += 1,
            _ => return Err(QuorumZeroError::InvalidVoteChoice),
        }

        storage::set_proposal(&env, &proposal);

        env.events().publish_event(&AnonymousVoteCast {
            proposal_id,
            nullifier_hash,
            vote_choice,
            for_votes: proposal.for_votes,
            against_votes: proposal.against_votes,
            abstain_votes: proposal.abstain_votes,
        });

        Ok(())
    }

    /// Permissionlessly settles a proposal once its voting window expires, or early once quorum
    /// is met (requiring mathematically irreversible census majority in `AdminGated` mode).
    /// Attempts immediate SEP-41 payout via `try_transfer`; if the recipient lacks a trustline
    /// or cannot receive inline, transitions to `Claimable` so settlement never bricks.
    pub fn finalize_proposal(
        env: Env,
        proposal_id: u64,
    ) -> Result<ProposalStatus, QuorumZeroError> {
        ensure_initialized(&env)?;

        let mut proposal =
            storage::get_proposal(&env, proposal_id).ok_or(QuorumZeroError::ProposalNotFound)?;
        if proposal.status != ProposalStatus::Active {
            return Err(QuorumZeroError::ProposalAlreadyFinalized);
        }

        let now = env.ledger().timestamp();
        let total_votes = proposal
            .for_votes
            .saturating_add(proposal.against_votes)
            .saturating_add(proposal.abstain_votes);
        let quorum_met = total_votes >= proposal.quorum;
        let approved = quorum_met && proposal.for_votes > proposal.against_votes;

        let deadline_passed = now > proposal.deadline;
        let irreversible_majority = storage::is_open_registration(&env)
            || proposal.for_votes > (proposal.snapshot_member_count / 2);
        let early_ready = proposal.allow_early_finalize
            && approved
            && proposal.for_votes >= proposal.quorum
            && irreversible_majority;

        if !deadline_passed && !early_ready {
            return Err(QuorumZeroError::VotingStillActive);
        }

        if proposal.amount > 0 {
            let reserved = storage::get_reserved_treasury(&env);
            storage::set_reserved_treasury(&env, reserved.saturating_sub(proposal.amount).max(0));
        }

        let final_status = if approved {
            if proposal.amount > 0 {
                let token_addr = storage::get_token(&env);
                let token_client = token::Client::new(&env, &token_addr);
                if token_client
                    .try_transfer(
                        &env.current_contract_address(),
                        &proposal.recipient,
                        &proposal.amount,
                    )
                    .is_ok()
                {
                    ProposalStatus::Executed
                } else {
                    let claimable = storage::get_claimable_treasury(&env);
                    storage::set_claimable_treasury(&env, claimable + proposal.amount);
                    ProposalStatus::Claimable
                }
            } else {
                ProposalStatus::Executed
            }
        } else {
            ProposalStatus::Defeated
        };

        proposal.status = final_status;
        storage::set_proposal(&env, &proposal);

        env.events().publish_event(&ProposalFinalized {
            proposal_id,
            status: final_status,
            recipient: proposal.recipient,
            amount: proposal.amount,
        });

        Ok(final_status)
    }

    /// Pull-payout fallback for `Claimable` grants whose initial push transfer failed
    /// (e.g., recipient added their SEP-41 trustline after proposal finalization).
    pub fn claim_grant(env: Env, proposal_id: u64) -> Result<ProposalStatus, QuorumZeroError> {
        ensure_initialized(&env)?;

        let mut proposal =
            storage::get_proposal(&env, proposal_id).ok_or(QuorumZeroError::ProposalNotFound)?;
        if proposal.status != ProposalStatus::Claimable {
            return Err(QuorumZeroError::GrantNotClaimable);
        }

        let claimable = storage::get_claimable_treasury(&env);
        storage::set_claimable_treasury(&env, claimable.saturating_sub(proposal.amount).max(0));

        proposal.status = ProposalStatus::Executed;
        storage::set_proposal(&env, &proposal);

        if proposal.amount > 0 {
            let token_addr = storage::get_token(&env);
            let token_client = token::Client::new(&env, &token_addr);
            token_client.transfer(
                &env.current_contract_address(),
                &proposal.recipient,
                &proposal.amount,
            );
        }

        env.events().publish_event(&ProposalFinalized {
            proposal_id,
            status: ProposalStatus::Executed,
            recipient: proposal.recipient,
            amount: proposal.amount,
        });

        Ok(ProposalStatus::Executed)
    }

    // --- Read-Only Query Endpoints ---

    pub fn get_config(env: Env) -> Result<DaoConfig, QuorumZeroError> {
        ensure_initialized(&env)?;
        Ok(DaoConfig {
            admin: storage::get_admin(&env),
            token: storage::get_token(&env),
            domain_id: storage::get_domain_id(&env),
            open_registration: storage::is_open_registration(&env),
            member_count: storage::get_leaf_count(&env),
            current_root: storage::get_current_root(&env),
            proposal_count: storage::get_proposal_count(&env),
        })
    }

    pub fn get_governance_policy(env: Env) -> Result<GovernancePolicy, QuorumZeroError> {
        ensure_initialized(&env)?;
        Ok(storage::get_governance_policy(&env))
    }

    pub fn get_root(env: Env) -> Result<U256, QuorumZeroError> {
        ensure_initialized(&env)?;
        Ok(storage::get_current_root(&env))
    }

    pub fn get_leaf_count(env: Env) -> Result<u32, QuorumZeroError> {
        ensure_initialized(&env)?;
        Ok(storage::get_leaf_count(&env))
    }

    pub fn get_leaves(env: Env, start: u32, limit: u32) -> Result<Vec<U256>, QuorumZeroError> {
        ensure_initialized(&env)?;
        let total = storage::get_leaf_count(&env);
        let capped = limit.min(MAX_LEAVES_PAGE);
        let end = start.saturating_add(capped).min(total);
        storage::get_leaves_range(&env, start, end)
    }

    pub fn is_known_root(env: Env, root: U256) -> Result<bool, QuorumZeroError> {
        ensure_initialized(&env)?;
        groth16::ensure_canonical_fr(&env, &root)?;
        Ok(merkle::is_known_root(&env, &root))
    }

    pub fn is_member_registered(env: Env, member: Address) -> Result<bool, QuorumZeroError> {
        ensure_initialized(&env)?;
        Ok(storage::get_registered_member(&env, &member).is_some())
    }

    pub fn get_member_leaf_index(
        env: Env,
        member: Address,
    ) -> Result<Option<u32>, QuorumZeroError> {
        ensure_initialized(&env)?;
        Ok(storage::get_registered_member(&env, &member))
    }

    pub fn has_nullifier(
        env: Env,
        proposal_id: u64,
        nullifier_hash: U256,
    ) -> Result<bool, QuorumZeroError> {
        ensure_initialized(&env)?;
        groth16::ensure_canonical_fr(&env, &nullifier_hash)?;
        Ok(storage::has_nullifier(&env, proposal_id, &nullifier_hash))
    }

    pub fn get_proposal(env: Env, proposal_id: u64) -> Result<Proposal, QuorumZeroError> {
        ensure_initialized(&env)?;
        storage::get_proposal(&env, proposal_id).ok_or(QuorumZeroError::ProposalNotFound)
    }

    pub fn proposal_count(env: Env) -> Result<u64, QuorumZeroError> {
        ensure_initialized(&env)?;
        Ok(storage::get_proposal_count(&env))
    }

    pub fn treasury_summary(env: Env) -> Result<TreasurySummary, QuorumZeroError> {
        ensure_initialized(&env)?;
        Ok(compute_treasury_summary(&env))
    }
}
