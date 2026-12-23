use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    token::{Client as TokenClient, StellarAssetClient},
    Address, Bytes, BytesN, Env, String, U256,
};

use crate::{
    errors::QuorumZeroError,
    groth16::BN254_FR_MODULUS_BE,
    types::{Groth16Proof, ProposalStatus, VerificationKey, VOTE_ABSTAIN, VOTE_AGAINST, VOTE_FOR},
    vk_generated::test_fixture,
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

    let contract_id = env.register(
        QuorumZeroContract,
        (
            &admin,
            &token_addr,
            &test_fixture::SAMPLE_DOMAIN_ID_U64,
            &open_registration,
            &Option::<VerificationKey>::None,
        ),
    );
    let client = QuorumZeroContractClient::new(&env, &contract_id);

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

    // 1. Empty depth-12 Poseidon(2) tree root matches circomlibjs Z[12]
    let expected_empty_root = u256_from_be(&ctx.env, &test_fixture::SAMPLE_EMPTY_ROOT_BE);
    assert_eq!(ctx.client.get_root(), expected_empty_root);

    // 2. After inserting the 3 sample leaves, on-chain root matches circomlibjs root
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

    // Fund DAO treasury with 5,000 XLM (7 decimals = 50_000_000_000 stroops)
    let funder = Address::generate(&ctx.env);
    let initial_treasury: i128 = 50_000_000_000;
    let grant_amount: i128 = 12_500_000_000;
    ctx.sac_admin.mint(&funder, &initial_treasury);
    let summary = ctx.client.fund_treasury(&funder, &initial_treasury);
    assert_eq!(summary.available_amount, initial_treasury);

    // Create Proposal #1 with early finalization enabled and quorum = 1
    let recipient = Address::generate(&ctx.env);
    let proposal_id = ctx.client.create_proposal(
        &members[0],
        &String::from_str(&ctx.env, "SCF Security Audit Grant"),
        &String::from_str(&ctx.env, "Disburse 1,250 XLM upon anonymous ZK approval"),
        &recipient,
        &grant_amount,
        &3600,
        &1,
        &true,
    );
    assert_eq!(proposal_id, test_fixture::SAMPLE_PROPOSAL_ID_U64);

    // Verify externalNullifier computed on-chain equals circomlibjs Poseidon(domain, id)
    let created = ctx.client.get_proposal(&proposal_id);
    assert_eq!(
        created.external_nullifier,
        u256_from_be(&ctx.env, &test_fixture::SAMPLE_EXTERNAL_NULLIFIER_BE)
    );
    assert_eq!(ctx.client.treasury_summary().reserved_amount, grant_amount);

    // Cast anonymous ZK vote (no voter Address, no require_auth)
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
    assert_eq!(updated.against_votes, 0);

    // Finalize and verify automatic SEP-41 payout to grant recipient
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

    let res = ctx.client.try_cast_vote(
        &proposal_id,
        &aliased_nullifier,
        &VOTE_FOR,
        &merkle_root,
        &proof,
    );
    assert_eq!(res, Err(Ok(QuorumZeroError::NonCanonicalFieldElement)));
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

    // 1. Relayer intercepts a valid `VOTE_FOR (1)` proof and submits `VOTE_AGAINST (0)`
    let flipped = ctx.client.try_cast_vote(
        &proposal_id,
        &nullifier_hash,
        &VOTE_AGAINST,
        &merkle_root,
        &proof,
    );
    assert_eq!(flipped, Err(Ok(QuorumZeroError::InvalidZkProof)));

    // 2. Relayer tries `VOTE_ABSTAIN (2)`
    let abstain_flip = ctx.client.try_cast_vote(
        &proposal_id,
        &nullifier_hash,
        &VOTE_ABSTAIN,
        &merkle_root,
        &proof,
    );
    assert_eq!(abstain_flip, Err(Ok(QuorumZeroError::InvalidZkProof)));

    // 3. Invalid vote choice (3) rejected upfront
    let bad_choice =
        ctx.client
            .try_cast_vote(&proposal_id, &nullifier_hash, &3, &merkle_root, &proof);
    assert_eq!(bad_choice, Err(Ok(QuorumZeroError::InvalidVoteChoice)));

    // 4. Swapping G1 points A and C (both valid on-curve points, wrong proof) fails pairing
    let swapped_proof = Groth16Proof {
        a: proof.c.clone(),
        b: proof.b.clone(),
        c: proof.a.clone(),
    };
    let swapped = ctx.client.try_cast_vote(
        &proposal_id,
        &nullifier_hash,
        &VOTE_FOR,
        &merkle_root,
        &swapped_proof,
    );
    assert_eq!(swapped, Err(Ok(QuorumZeroError::InvalidZkProof)));
}

#[test]
fn rejects_off_curve_or_out_of_field_proof_points_cleanly() {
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
    bad_a[31] ^= 0x01; // Perturb X coordinate so (X, Y) is no longer on y^2 = x^3 + 3

    let off_curve_proof = Groth16Proof {
        a: BytesN::from_array(&ctx.env, &bad_a),
        b: BytesN::from_array(&ctx.env, &test_fixture::SAMPLE_PROOF_B),
        c: BytesN::from_array(&ctx.env, &test_fixture::SAMPLE_PROOF_C),
    };
    let res = ctx.client.try_cast_vote(
        &proposal_id,
        &nullifier_hash,
        &VOTE_FOR,
        &merkle_root,
        &off_curve_proof,
    );
    assert_eq!(res, Err(Ok(QuorumZeroError::InvalidProofPoint)));

    // Out-of-field (>= p) coordinate limb in G2 rejected cleanly
    let mut bad_b = test_fixture::SAMPLE_PROOF_B;
    bad_b[0] = 0xff;
    let bad_g2_proof = Groth16Proof {
        a: BytesN::from_array(&ctx.env, &test_fixture::SAMPLE_PROOF_A),
        b: BytesN::from_array(&ctx.env, &bad_b),
        c: BytesN::from_array(&ctx.env, &test_fixture::SAMPLE_PROOF_C),
    };
    let res_g2 = ctx.client.try_cast_vote(
        &proposal_id,
        &nullifier_hash,
        &VOTE_FOR,
        &merkle_root,
        &bad_g2_proof,
    );
    assert_eq!(res_g2, Err(Ok(QuorumZeroError::InvalidProofPoint)));
}

#[test]
fn historical_merkle_root_remains_valid_after_new_member_joins() {
    let ctx = setup(true);
    let members = register_three_fixture_members(&ctx);

    let historical_root = ctx.client.get_root();

    // A 4th member joins AFTER the voter built their browser witness against `historical_root`
    let m3 = Address::generate(&ctx.env);
    ctx.client
        .register_commitment(&m3, &U256::from_u32(&ctx.env, 999_999));
    assert_ne!(ctx.client.get_root(), historical_root);
    assert!(ctx.client.is_known_root(&historical_root));

    let recipient = Address::generate(&ctx.env);
    let proposal_id = ctx.client.create_proposal(
        &members[0],
        &String::from_str(&ctx.env, "Concurrent Join Tolerance"),
        &String::from_str(&ctx.env, "Historical root in 32-slot ring buffer"),
        &recipient,
        &0,
        &3600,
        &1,
        &true,
    );

    let nullifier_hash = u256_from_be(&ctx.env, &test_fixture::SAMPLE_NULLIFIER_HASH_BE);
    let proof = sample_proof(&ctx.env);

    // Proof generated against `historical_root` still succeeds!
    ctx.client.cast_vote(
        &proposal_id,
        &nullifier_hash,
        &VOTE_FOR,
        &historical_root,
        &proof,
    );
    assert_eq!(ctx.client.get_proposal(&proposal_id).for_votes, 1);
}

#[test]
fn defeated_proposal_releases_escrowed_treasury_funds() {
    let ctx = setup(true);
    let members = register_three_fixture_members(&ctx);

    let funder = Address::generate(&ctx.env);
    let treasury_amount: i128 = 20_000_000_000;
    ctx.sac_admin.mint(&funder, &treasury_amount);
    ctx.client.fund_treasury(&funder, &treasury_amount);

    let recipient = Address::generate(&ctx.env);
    let proposal_id = ctx.client.create_proposal(
        &members[0],
        &String::from_str(&ctx.env, "Unpopular Grant"),
        &String::from_str(&ctx.env, "Requires quorum of 3"),
        &recipient,
        &treasury_amount,
        &600,
        &3,
        &false,
    );

    // Treasury is fully reserved while proposal is active; creating a second funded proposal fails
    assert_eq!(ctx.client.treasury_summary().available_amount, 0);
    let over_alloc = ctx.client.try_create_proposal(
        &members[0],
        &String::from_str(&ctx.env, "Second Grant"),
        &String::from_str(&ctx.env, "No unreserved funds yet"),
        &recipient,
        &100,
        &600,
        &1,
        &false,
    );
    assert_eq!(over_alloc, Err(Ok(QuorumZeroError::InsufficientTreasury)));

    // Cannot finalize before deadline when quorum is unmet
    assert_eq!(
        ctx.client.try_finalize_proposal(&proposal_id),
        Err(Ok(QuorumZeroError::VotingStillActive))
    );

    // Advance ledger past deadline -> proposal defeated (0 < quorum 3), funds unlocked!
    ctx.env.ledger().set_timestamp(1_700_000_601);
    let status = ctx.client.finalize_proposal(&proposal_id);
    assert_eq!(status, ProposalStatus::Defeated);
    assert_eq!(ctx.token.balance(&recipient), 0);
    assert_eq!(
        ctx.client.treasury_summary().available_amount,
        treasury_amount
    );

    // Cannot finalize twice
    assert_eq!(
        ctx.client.try_finalize_proposal(&proposal_id),
        Err(Ok(QuorumZeroError::ProposalAlreadyFinalized))
    );
}

#[test]
fn admin_gated_mode_enforces_whitelist_and_prevents_duplicates() {
    let ctx = setup(false); // AdminGated mode

    let outsider = Address::generate(&ctx.env);
    let leaf = u256_from_be(&ctx.env, &test_fixture::SAMPLE_LEAF_0_BE);

    // Unwhitelisted address cannot register
    assert_eq!(
        ctx.client.try_register_commitment(&outsider, &leaf),
        Err(Ok(QuorumZeroError::MemberNotWhitelisted))
    );

    // Zero commitment rejected
    ctx.client.whitelist_member(&outsider, &true);
    assert_eq!(
        ctx.client
            .try_register_commitment(&outsider, &U256::from_u32(&ctx.env, 0)),
        Err(Ok(QuorumZeroError::ZeroCommitment))
    );

    // Whitelisted address succeeds once, then cannot register again or reuse commitment
    assert_eq!(ctx.client.register_commitment(&outsider, &leaf), 0);
    assert!(ctx.client.is_member_registered(&outsider));
    assert_eq!(ctx.client.get_member_leaf_index(&outsider), Some(0));

    let other_leaf = u256_from_be(&ctx.env, &test_fixture::SAMPLE_LEAF_1_BE);
    assert_eq!(
        ctx.client.try_register_commitment(&outsider, &other_leaf),
        Err(Ok(QuorumZeroError::MemberAlreadyRegistered))
    );

    let second_member = Address::generate(&ctx.env);
    ctx.client.whitelist_member(&second_member, &true);
    assert_eq!(
        ctx.client.try_register_commitment(&second_member, &leaf),
        Err(Ok(QuorumZeroError::CommitmentAlreadyExists))
    );
    let _ = &ctx.admin;
    let _ = &ctx.token_addr;
}
