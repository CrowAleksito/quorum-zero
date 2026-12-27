use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    token::{Client as TokenClient, StellarAssetClient},
    Address, Bytes, BytesN, Env, String, U256,
};

use crate::{
    errors::QuorumZeroError,
    groth16::BN254_FR_MODULUS_BE,
    types::{
        GovernancePolicy, Groth16Proof, ProposalStatus, VerificationKey, VOTE_ABSTAIN,
        VOTE_AGAINST, VOTE_FOR,
    },
    vk_generated::{default_verification_key, test_fixture},
    QuorumZeroContract, QuorumZeroContractClient,
};

struct TestContext<'a> {
    env: Env,
    admin: Address,
    token_addr: Address,
    token: TokenClient<'a>,
    sac_admin: StellarAssetClient<'a>,
    client: QuorumZeroContractClient<'a>,
}

fn u256_from_be(env: &Env, bytes: &[u8; 32]) -> U256 {
    U256::from_be_bytes(env, &Bytes::from_array(env, bytes))
}

fn sample_proof(env: &Env) -> Groth16Proof {
    Groth16Proof {
        a: BytesN::from_array(env, &test_fixture::SAMPLE_PROOF_A),
        b: BytesN::from_array(env, &test_fixture::SAMPLE_PROOF_B),
        c: BytesN::from_array(env, &test_fixture::SAMPLE_PROOF_C),
    }
}

fn setup(open_registration: bool) -> TestContext<'static> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_700_000_000);

    let admin = Address::generate(&env);
    let token_issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(token_issuer);
    let token_addr = sac.address();
    let token = TokenClient::new(&env, &token_addr);
    let sac_admin = StellarAssetClient::new(&env, &token_addr);

    let fixed_contract_id = Address::from_str(&env, test_fixture::SAMPLE_CONTRACT_ID);
    env.register_at(
        &fixed_contract_id,
        QuorumZeroContract,
        (
            &admin,
            &token_addr,
            &test_fixture::SAMPLE_DOMAIN_ID_U64,
            &open_registration,
            &Option::<VerificationKey>::None,
        ),
    );
    let client = QuorumZeroContractClient::new(&env, &fixed_contract_id);

    TestContext {
        env,
        admin,
        token_addr,
        token,
        sac_admin,
        client,
    }
}

fn register_three_fixture_members(ctx: &TestContext<'_>) -> [Address; 3] {
    let m0 = Address::generate(&ctx.env);
    let m1 = Address::generate(&ctx.env);
    let m2 = Address::generate(&ctx.env);

    if !ctx.client.get_config().open_registration {
        ctx.client.whitelist_member(&m0, &true);
        ctx.client.whitelist_member(&m1, &true);
        ctx.client.whitelist_member(&m2, &true);
    }

    let l0 = u256_from_be(&ctx.env, &test_fixture::SAMPLE_LEAF_0_BE);
    let l1 = u256_from_be(&ctx.env, &test_fixture::SAMPLE_LEAF_1_BE);
    let l2 = u256_from_be(&ctx.env, &test_fixture::SAMPLE_LEAF_2_BE);

    assert_eq!(ctx.client.register_commitment(&m0, &l0), 0);
    assert_eq!(ctx.client.register_commitment(&m1, &l1), 1);
    assert_eq!(ctx.client.register_commitment(&m2, &l2), 2);

    [m0, m1, m2]
}

#[test]
fn poseidon_merkle_tree_matches_circomlibjs_bit_for_bit() {
    let ctx = setup(true);

    let expected_empty_root = u256_from_be(&ctx.env, &test_fixture::SAMPLE_EMPTY_ROOT_BE);
    assert_eq!(ctx.client.get_root(), expected_empty_root);

    let _members = register_three_fixture_members(&ctx);
    let expected_root = u256_from_be(&ctx.env, &test_fixture::SAMPLE_MERKLE_ROOT_BE);
    assert_eq!(ctx.client.get_root(), expected_root);
    assert_eq!(ctx.client.get_leaf_count(), 3);

    let leaves = ctx.client.get_leaves(&0, &10);
    assert_eq!(leaves.len(), 3);
    assert_eq!(
        leaves.get(1).unwrap(),
        u256_from_be(&ctx.env, &test_fixture::SAMPLE_LEAF_1_BE)
    );
}

#[test]
fn e2e_real_snarkjs_groth16_vote_executes_sep41_grant_payout() {
    let ctx = setup(true);
    let members = register_three_fixture_members(&ctx);

    // Fund DAO treasury with 5,000 XLM (50_000_000_000 stroops)
    let funder = Address::generate(&ctx.env);
    let initial_treasury: i128 = 50_000_000_000;
    let grant_amount: i128 = 7_500_000_000; // 750 XLM (<= 1,000 XLM OpenSandbox cap)
    ctx.sac_admin.mint(&funder, &initial_treasury);
    let summary = ctx.client.fund_treasury(&funder, &initial_treasury);
    assert_eq!(summary.available_amount, initial_treasury);

    let recipient = Address::generate(&ctx.env);
    let proposal_id = ctx.client.create_proposal(
        &members[0],
        &String::from_str(&ctx.env, "SCF Security Audit Grant"),
        &String::from_str(&ctx.env, "Disburse 750 XLM upon anonymous ZK approval"),
        &recipient,
        &grant_amount,
        &3600,
        &1,
        &true,
    );
    assert_eq!(proposal_id, test_fixture::SAMPLE_PROPOSAL_ID_U64);

    let created = ctx.client.get_proposal(&proposal_id);
    assert_eq!(
        created.external_nullifier,
        u256_from_be(&ctx.env, &test_fixture::SAMPLE_EXTERNAL_NULLIFIER_BE)
    );
    assert_eq!(ctx.client.treasury_summary().reserved_amount, grant_amount);

    let merkle_root = u256_from_be(&ctx.env, &test_fixture::SAMPLE_MERKLE_ROOT_BE);
    let nullifier_hash = u256_from_be(&ctx.env, &test_fixture::SAMPLE_NULLIFIER_HASH_BE);
    let proof = sample_proof(&ctx.env);

    ctx.client.cast_vote(
        &proposal_id,
        &nullifier_hash,
        &test_fixture::SAMPLE_VOTE_CHOICE,
        &merkle_root,
        &proof,
    );

    assert!(ctx.client.has_nullifier(&proposal_id, &nullifier_hash));
    let updated = ctx.client.get_proposal(&proposal_id);
    assert_eq!(updated.for_votes, 1);

    let status = ctx.client.finalize_proposal(&proposal_id);
    assert_eq!(status, ProposalStatus::Executed);
    assert_eq!(ctx.token.balance(&recipient), grant_amount);
    assert_eq!(ctx.client.treasury_summary().reserved_amount, 0);
    assert_eq!(
        ctx.client.treasury_summary().available_amount,
        initial_treasury - grant_amount
    );
}

#[test]
fn rejects_cross_contract_vote_replay_with_identical_domain_id_and_census() {
    let ctx = setup(true);
    let members = register_three_fixture_members(&ctx);

    // Deploy a SECOND QuorumZero instance on the same network with the EXACT SAME domain_id
    // and register the EXACT SAME 3 member commitments in identical order.
    let second_contract_id = Address::generate(&ctx.env);
    ctx.env.register_at(
        &second_contract_id,
        QuorumZeroContract,
        (
            &ctx.admin,
            &ctx.token_addr,
            &test_fixture::SAMPLE_DOMAIN_ID_U64,
            &true,
            &Option::<VerificationKey>::None,
        ),
    );
    let second_client = QuorumZeroContractClient::new(&ctx.env, &second_contract_id);
    for (idx, leaf_be) in [
        &test_fixture::SAMPLE_LEAF_0_BE,
        &test_fixture::SAMPLE_LEAF_1_BE,
        &test_fixture::SAMPLE_LEAF_2_BE,
    ]
    .iter()
    .enumerate()
    {
        let m = Address::generate(&ctx.env);
        assert_eq!(
            second_client.register_commitment(&m, &u256_from_be(&ctx.env, leaf_be)),
            idx as u32
        );
    }
    assert_eq!(second_client.get_root(), ctx.client.get_root());

    let recipient = Address::generate(&ctx.env);
    let p1 = ctx.client.create_proposal(
        &members[0],
        &String::from_str(&ctx.env, "DAO A Poll #1"),
        &String::from_str(&ctx.env, "0 XLM"),
        &recipient,
        &0,
        &3600,
        &1,
        &false,
    );
    let p2 = second_client.create_proposal(
        &members[0],
        &String::from_str(&ctx.env, "DAO B Poll #1"),
        &String::from_str(&ctx.env, "0 XLM"),
        &recipient,
        &0,
        &3600,
        &1,
        &false,
    );
    assert_eq!(p1, p2);
    assert_ne!(
        ctx.client.get_proposal(&p1).external_nullifier,
        second_client.get_proposal(&p2).external_nullifier
    );

    let merkle_root = u256_from_be(&ctx.env, &test_fixture::SAMPLE_MERKLE_ROOT_BE);
    let nullifier_hash = u256_from_be(&ctx.env, &test_fixture::SAMPLE_NULLIFIER_HASH_BE);
    let proof = sample_proof(&ctx.env);

    // Valid on Contract A, rejected as InvalidZkProof when replayed onto Contract B!
    ctx.client
        .cast_vote(&p1, &nullifier_hash, &VOTE_FOR, &merkle_root, &proof);
    let replay_res =
        second_client.try_cast_vote(&p2, &nullifier_hash, &VOTE_FOR, &merkle_root, &proof);
    assert_eq!(replay_res, Err(Ok(QuorumZeroError::InvalidZkProof)));
}

#[test]
fn rejects_double_vote_with_same_nullifier() {
    let ctx = setup(true);
    let members = register_three_fixture_members(&ctx);

    let recipient = Address::generate(&ctx.env);
    let proposal_id = ctx.client.create_proposal(
        &members[0],
        &String::from_str(&ctx.env, "Proposal #1"),
        &String::from_str(&ctx.env, "Signal vote"),
        &recipient,
        &0,
        &3600,
        &2,
        &false,
    );

    let merkle_root = u256_from_be(&ctx.env, &test_fixture::SAMPLE_MERKLE_ROOT_BE);
    let nullifier_hash = u256_from_be(&ctx.env, &test_fixture::SAMPLE_NULLIFIER_HASH_BE);
    let proof = sample_proof(&ctx.env);

    ctx.client.cast_vote(
        &proposal_id,
        &nullifier_hash,
        &VOTE_FOR,
        &merkle_root,
        &proof,
    );

    let dup = ctx.client.try_cast_vote(
        &proposal_id,
        &nullifier_hash,
        &VOTE_FOR,
        &merkle_root,
        &proof,
    );
    assert_eq!(dup, Err(Ok(QuorumZeroError::NullifierAlreadyUsed)));
}

#[test]
fn rejects_scalar_aliasing_attack_nullifier_plus_modulus() {
    let ctx = setup(true);
    let members = register_three_fixture_members(&ctx);

    let recipient = Address::generate(&ctx.env);
    let proposal_id = ctx.client.create_proposal(
        &members[0],
        &String::from_str(&ctx.env, "Aliasing Defense Test"),
        &String::from_str(&ctx.env, "Blocks U256 >= BN254 Fr modulus"),
        &recipient,
        &0,
        &3600,
        &2,
        &false,
    );

    let merkle_root = u256_from_be(&ctx.env, &test_fixture::SAMPLE_MERKLE_ROOT_BE);
    let modulus = u256_from_be(&ctx.env, &BN254_FR_MODULUS_BE);
    let aliased_nullifier = modulus.add(&U256::from_u32(&ctx.env, 7));
    let proof = sample_proof(&ctx.env);

    assert_eq!(
        ctx.client.try_cast_vote(
            &proposal_id,
            &aliased_nullifier,
            &VOTE_FOR,
            &merkle_root,
            &proof,
        ),
        Err(Ok(QuorumZeroError::NonCanonicalFieldElement))
    );
    assert_eq!(
        ctx.client
            .try_has_nullifier(&proposal_id, &aliased_nullifier),
        Err(Ok(QuorumZeroError::NonCanonicalFieldElement))
    );
    assert_eq!(
        ctx.client.try_is_known_root(&aliased_nullifier),
        Err(Ok(QuorumZeroError::NonCanonicalFieldElement))
    );
}

#[test]
fn rejects_relayer_vote_tampering_and_corrupted_proof() {
    let ctx = setup(true);
    let members = register_three_fixture_members(&ctx);

    let recipient = Address::generate(&ctx.env);
    let proposal_id = ctx.client.create_proposal(
        &members[0],
        &String::from_str(&ctx.env, "Anti-Malleability Test"),
        &String::from_str(&ctx.env, "Relayer cannot flip YES to NO"),
        &recipient,
        &0,
        &3600,
        &1,
        &false,
    );

    let merkle_root = u256_from_be(&ctx.env, &test_fixture::SAMPLE_MERKLE_ROOT_BE);
    let nullifier_hash = u256_from_be(&ctx.env, &test_fixture::SAMPLE_NULLIFIER_HASH_BE);
    let proof = sample_proof(&ctx.env);

    assert_eq!(
        ctx.client.try_cast_vote(
            &proposal_id,
            &nullifier_hash,
            &VOTE_AGAINST,
            &merkle_root,
            &proof,
        ),
        Err(Ok(QuorumZeroError::InvalidZkProof))
    );

    assert_eq!(
        ctx.client.try_cast_vote(
            &proposal_id,
            &nullifier_hash,
            &VOTE_ABSTAIN,
            &merkle_root,
            &proof,
        ),
        Err(Ok(QuorumZeroError::InvalidZkProof))
    );

    assert_eq!(
        ctx.client
            .try_cast_vote(&proposal_id, &nullifier_hash, &3, &merkle_root, &proof),
        Err(Ok(QuorumZeroError::InvalidVoteChoice))
    );

    let swapped_proof = Groth16Proof {
        a: proof.c.clone(),
        b: proof.b.clone(),
        c: proof.a.clone(),
    };
    assert_eq!(
        ctx.client.try_cast_vote(
            &proposal_id,
            &nullifier_hash,
            &VOTE_FOR,
            &merkle_root,
            &swapped_proof,
        ),
        Err(Ok(QuorumZeroError::InvalidZkProof))
    );
}

#[test]
fn rejects_off_curve_proof_points_and_infinity_ic_verification_key() {
    let ctx = setup(true);
    let members = register_three_fixture_members(&ctx);

    let recipient = Address::generate(&ctx.env);
    let proposal_id = ctx.client.create_proposal(
        &members[0],
        &String::from_str(&ctx.env, "Curve Check Test"),
        &String::from_str(&ctx.env, "Rejects malformed G1/G2 without VM trap"),
        &recipient,
        &0,
        &3600,
        &1,
        &false,
    );

    let merkle_root = u256_from_be(&ctx.env, &test_fixture::SAMPLE_MERKLE_ROOT_BE);
    let nullifier_hash = u256_from_be(&ctx.env, &test_fixture::SAMPLE_NULLIFIER_HASH_BE);
    let mut bad_a = test_fixture::SAMPLE_PROOF_A;
    bad_a[31] ^= 0x01;

    let off_curve_proof = Groth16Proof {
        a: BytesN::from_array(&ctx.env, &bad_a),
        b: BytesN::from_array(&ctx.env, &test_fixture::SAMPLE_PROOF_B),
        c: BytesN::from_array(&ctx.env, &test_fixture::SAMPLE_PROOF_C),
    };
    assert_eq!(
        ctx.client.try_cast_vote(
            &proposal_id,
            &nullifier_hash,
            &VOTE_FOR,
            &merkle_root,
            &off_curve_proof,
        ),
        Err(Ok(QuorumZeroError::InvalidProofPoint))
    );

    let mut bad_b = test_fixture::SAMPLE_PROOF_B;
    bad_b[0] = 0xff;
    let bad_g2_proof = Groth16Proof {
        a: BytesN::from_array(&ctx.env, &test_fixture::SAMPLE_PROOF_A),
        b: BytesN::from_array(&ctx.env, &bad_b),
        c: BytesN::from_array(&ctx.env, &test_fixture::SAMPLE_PROOF_C),
    };
    assert_eq!(
        ctx.client.try_cast_vote(
            &proposal_id,
            &nullifier_hash,
            &VOTE_FOR,
            &merkle_root,
            &bad_g2_proof,
        ),
        Err(Ok(QuorumZeroError::InvalidProofPoint))
    );

    // Custom VK with an infinity IC point must be rejected by validate_verification_key
    let mut bad_vk = default_verification_key(&ctx.env);
    bad_vk.ic.set(4, BytesN::from_array(&ctx.env, &[0u8; 64]));
    assert_eq!(
        crate::groth16::validate_verification_key(&ctx.env, &bad_vk),
        Err(QuorumZeroError::InvalidVerificationKey)
    );
}

#[test]
fn snapshot_root_survives_more_than_32_subsequent_member_registrations() {
    let ctx = setup(true);
    let members = register_three_fixture_members(&ctx);

    let recipient = Address::generate(&ctx.env);
    let proposal_id = ctx.client.create_proposal(
        &members[0],
        &String::from_str(&ctx.env, "32-Root Eviction Immunity"),
        &String::from_str(&ctx.env, "snapshot_root remains valid past 35 joins"),
        &recipient,
        &0,
        &3600,
        &1,
        &true,
    );

    let snapshot_root = ctx.client.get_proposal(&proposal_id).snapshot_root;

    // Register 35 additional members so `snapshot_root` is evicted from the 32-slot ring buffer
    for i in 0..35u32 {
        let joiner = Address::generate(&ctx.env);
        ctx.client
            .register_commitment(&joiner, &U256::from_u32(&ctx.env, 100_000 + i));
    }
    assert!(!ctx.client.is_known_root(&snapshot_root));
    assert_eq!(ctx.client.get_leaf_count(), 38);

    // Chunked get_leaves returns all 38 leaves cleanly
    assert_eq!(ctx.client.get_leaves(&0, &100).len(), 38);

    // Voter's proof built against `snapshot_root` STILL succeeds!
    let nullifier_hash = u256_from_be(&ctx.env, &test_fixture::SAMPLE_NULLIFIER_HASH_BE);
    let proof = sample_proof(&ctx.env);
    ctx.client.cast_vote(
        &proposal_id,
        &nullifier_hash,
        &VOTE_FOR,
        &snapshot_root,
        &proof,
    );
    assert_eq!(ctx.client.get_proposal(&proposal_id).for_votes, 1);
}

#[test]
fn governance_bounds_cancel_proposal_and_defeated_escrow_release() {
    let ctx = setup(true);
    let members = register_three_fixture_members(&ctx);

    let funder = Address::generate(&ctx.env);
    let treasury_amount: i128 = 20_000_000_000; // 2,000 XLM
    ctx.sac_admin.mint(&funder, &treasury_amount);
    ctx.client.fund_treasury(&funder, &treasury_amount);

    let recipient = Address::generate(&ctx.env);

    // 1. OpenSandbox per-proposal cap (1,000 XLM) blocks single-proposal treasury drain
    assert_eq!(
        ctx.client.try_create_proposal(
            &members[0],
            &String::from_str(&ctx.env, "Drain Attempt"),
            &String::from_str(&ctx.env, "Exceeds 1,000 XLM sandbox cap"),
            &recipient,
            &treasury_amount,
            &600,
            &1,
            &true,
        ),
        Err(Ok(QuorumZeroError::ProposalGrantExceedsCap))
    );

    // 2. u64::MAX duration freeze attempt rejected upfront
    assert_eq!(
        ctx.client.try_create_proposal(
            &members[0],
            &String::from_str(&ctx.env, "Infinite Lock"),
            &String::from_str(&ctx.env, "u64::MAX duration"),
            &recipient,
            &1_000_000_000,
            &u64::MAX,
            &1,
            &false,
        ),
        Err(Ok(QuorumZeroError::InvalidProposalConfig))
    );

    // 3. Create valid 1,000 XLM proposal, then cancel it before votes to unlock escrow
    let cancel_id = ctx.client.create_proposal(
        &members[0],
        &String::from_str(&ctx.env, "Cancellable Grant"),
        &String::from_str(&ctx.env, "Will be cancelled"),
        &recipient,
        &10_000_000_000,
        &600,
        &3,
        &false,
    );
    assert_eq!(
        ctx.client.treasury_summary().available_amount,
        10_000_000_000
    );
    assert_eq!(
        ctx.client.cancel_proposal(&members[0], &cancel_id),
        ProposalStatus::Cancelled
    );
    assert_eq!(
        ctx.client.treasury_summary().available_amount,
        treasury_amount
    );

    // 4. Create proposal that expires defeated -> releases escrow after deadline
    let defeated_id = ctx.client.create_proposal(
        &members[0],
        &String::from_str(&ctx.env, "Unpopular Grant"),
        &String::from_str(&ctx.env, "Requires quorum of 3"),
        &recipient,
        &10_000_000_000,
        &600,
        &3,
        &false,
    );
    assert_eq!(
        ctx.client.try_finalize_proposal(&defeated_id),
        Err(Ok(QuorumZeroError::VotingStillActive))
    );

    ctx.env.ledger().set_timestamp(1_700_000_601);
    assert_eq!(
        ctx.client.finalize_proposal(&defeated_id),
        ProposalStatus::Defeated
    );
    assert_eq!(ctx.token.balance(&recipient), 0);
    assert_eq!(
        ctx.client.treasury_summary().available_amount,
        treasury_amount
    );
}

#[test]
fn admin_gated_mode_enforces_majority_quorum_revokes_dewhitelisted_and_rotates_admin() {
    let ctx = setup(false); // Production AdminGated mode

    let outsider = Address::generate(&ctx.env);
    let leaf0 = u256_from_be(&ctx.env, &test_fixture::SAMPLE_LEAF_0_BE);

    assert_eq!(
        ctx.client.try_register_commitment(&outsider, &leaf0),
        Err(Ok(QuorumZeroError::MemberNotWhitelisted))
    );

    // Enroll 3 whitelisted committee members -> majority quorum floor = (3/2) + 1 = 2
    let members = register_three_fixture_members(&ctx);
    let recipient = Address::generate(&ctx.env);

    // 1-of-3 quorum rug-pull attempt rejected in AdminGated mode!
    assert_eq!(
        ctx.client.try_create_proposal(
            &members[0],
            &String::from_str(&ctx.env, "1-of-3 Rug Attempt"),
            &String::from_str(&ctx.env, "Rejected by majority floor"),
            &recipient,
            &0,
            &3600,
            &1,
            &true,
        ),
        Err(Ok(QuorumZeroError::InvalidProposalConfig))
    );

    // Unreachable quorum (4 > 3 registered members) rejected!
    assert_eq!(
        ctx.client.try_create_proposal(
            &members[0],
            &String::from_str(&ctx.env, "Unreachable Quorum"),
            &String::from_str(&ctx.env, "4 > 3 members"),
            &recipient,
            &0,
            &3600,
            &4,
            &false,
        ),
        Err(Ok(QuorumZeroError::InvalidProposalConfig))
    );

    // Revoking whitelist immediately revokes `create_proposal` privileges!
    ctx.client.whitelist_member(&members[0], &false);
    assert_eq!(
        ctx.client.try_create_proposal(
            &members[0],
            &String::from_str(&ctx.env, "Revoked Proposer"),
            &String::from_str(&ctx.env, "Should fail Unauthorized"),
            &recipient,
            &0,
            &3600,
            &2,
            &false,
        ),
        Err(Ok(QuorumZeroError::Unauthorized))
    );

    // Admin rotation & governance policy update work cleanly
    let new_admin = Address::generate(&ctx.env);
    ctx.client.transfer_admin(&new_admin);
    assert_eq!(ctx.client.get_config().admin, new_admin);

    let updated_policy = GovernancePolicy {
        min_quorum: 2,
        min_duration_secs: 1800,
        max_duration_secs: 604_800,
        max_grant_amount: 100_000_000_000,
    };
    ctx.client.set_governance_policy(&updated_policy);
    assert_eq!(ctx.client.get_governance_policy(), updated_policy);
}
