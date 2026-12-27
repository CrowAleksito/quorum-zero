use soroban_sdk::{
    crypto::bn254::{Bn254Fr, Bn254G1Affine, Bn254G2Affine},
    vec, Bytes, BytesN, Env, U256,
};

use crate::{
    errors::QuorumZeroError,
    types::{Groth16Proof, VerificationKey, EXPECTED_IC_LEN},
};

/// BN254 scalar field prime order `r`:
/// `0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001`
pub const BN254_FR_MODULUS_BE: [u8; 32] = [
    0x30, 0x64, 0x4e, 0x72, 0xe1, 0x31, 0xa0, 0x29, 0xb8, 0x50, 0x45, 0xb6, 0x81, 0x81, 0x58, 0x5d,
    0x28, 0x33, 0xe8, 0x48, 0x79, 0xb9, 0x70, 0x91, 0x43, 0xe1, 0xf5, 0x93, 0xf0, 0x00, 0x00, 0x01,
];

/// BN254 base field prime modulus `p`:
/// `0x30644e72e131a029b85045b68181585d97816a916871ca8d3c208c16d87cfd47`
pub const BN254_FP_MODULUS_BE: [u8; 32] = [
    0x30, 0x64, 0x4e, 0x72, 0xe1, 0x31, 0xa0, 0x29, 0xb8, 0x50, 0x45, 0xb6, 0x81, 0x81, 0x58, 0x5d,
    0x97, 0x81, 0x6a, 0x91, 0x68, 0x71, 0xca, 0x8d, 0x3c, 0x20, 0x8c, 0x16, 0xd8, 0x7c, 0xfd, 0x47,
];

pub fn fr_modulus(env: &Env) -> U256 {
    U256::from_be_bytes(env, &Bytes::from_array(env, &BN254_FR_MODULUS_BE))
}

/// Rejects any non-canonical scalar `>= r`.
///
/// Security invariant: `Bn254Fr::from_u256` silently reduces `>= r` modulo `r`.
/// Enforcing strict `< r` prevents nullifier scalar-aliasing attacks (`nullifier + r`).
pub fn ensure_canonical_fr(env: &Env, scalar: &U256) -> Result<(), QuorumZeroError> {
    if scalar >= &fr_modulus(env) {
        return Err(QuorumZeroError::NonCanonicalFieldElement);
    }
    Ok(())
}

fn check_fp_limb(limb: &[u8]) -> bool {
    limb < BN254_FP_MODULUS_BE.as_slice()
}

pub fn decode_g1(
    env: &Env,
    raw: &BytesN<64>,
    reject_infinity: bool,
) -> Result<Bn254G1Affine, QuorumZeroError> {
    let arr = raw.to_array();
    if reject_infinity && arr == [0u8; 64] {
        return Err(QuorumZeroError::InvalidProofPoint);
    }
    if !check_fp_limb(&arr[0..32]) || !check_fp_limb(&arr[32..64]) {
        return Err(QuorumZeroError::InvalidProofPoint);
    }

    let pt = Bn254G1Affine::from_bytes(raw.clone());
    if !env.crypto().bn254().g1_is_on_curve(&pt) {
        return Err(QuorumZeroError::InvalidProofPoint);
    }
    Ok(pt)
}

pub fn decode_g2(
    raw: &BytesN<128>,
    reject_infinity: bool,
) -> Result<Bn254G2Affine, QuorumZeroError> {
    let arr = raw.to_array();
    if reject_infinity && arr == [0u8; 128] {
        return Err(QuorumZeroError::InvalidProofPoint);
    }
    if !check_fp_limb(&arr[0..32])
        || !check_fp_limb(&arr[32..64])
        || !check_fp_limb(&arr[64..96])
        || !check_fp_limb(&arr[96..128])
    {
        return Err(QuorumZeroError::InvalidProofPoint);
    }
    Ok(Bn254G2Affine::from_bytes(raw.clone()))
}

pub fn validate_verification_key(env: &Env, vk: &VerificationKey) -> Result<(), QuorumZeroError> {
    if vk.ic.len() != EXPECTED_IC_LEN {
        return Err(QuorumZeroError::InvalidVerificationKey);
    }
    let alpha =
        decode_g1(env, &vk.alpha_g1, true).map_err(|_| QuorumZeroError::InvalidVerificationKey)?;
    let beta = decode_g2(&vk.beta_g2, true).map_err(|_| QuorumZeroError::InvalidVerificationKey)?;
    let gamma =
        decode_g2(&vk.gamma_g2, true).map_err(|_| QuorumZeroError::InvalidVerificationKey)?;
    let delta =
        decode_g2(&vk.delta_g2, true).map_err(|_| QuorumZeroError::InvalidVerificationKey)?;

    // Reject point-at-infinity for ALL IC points so no public input can ever be unbound (`0 * O = O`).
    for ic_pt in vk.ic.iter() {
        decode_g1(env, &ic_pt, true).map_err(|_| QuorumZeroError::InvalidVerificationKey)?;
    }

    // Force Soroban host deserialization of (beta_g2, gamma_g2, delta_g2) at deploy time so
    // off-curve or wrong-subgroup G2 keys (e.g., unswapped [c0, c1] limbs) fail immediately
    // in `__constructor` rather than trapping `cast_vote` after treasury funds are deposited.
    let _ = env.crypto().bn254().pairing_check(
        vec![env, alpha.clone(), alpha.clone(), alpha],
        vec![env, beta, gamma, delta],
    );

    Ok(())
}

/// Verifies a Groth16 proof over BN254 using Soroban Protocol 30 native host primitives:
///
/// `vk_x = IC_0 + sum_{i=0..3} public_inputs[i] * IC_{i+1}`
/// `e(-A, B) * e(alpha, beta) * e(vk_x, gamma) * e(C, delta) == 1`
pub fn verify_groth16(
    env: &Env,
    vk: &VerificationKey,
    proof: &Groth16Proof,
    public_inputs: &[U256; 4],
) -> Result<(), QuorumZeroError> {
    if vk.ic.len() != EXPECTED_IC_LEN {
        return Err(QuorumZeroError::InvalidVerificationKey);
    }

    for input in public_inputs.iter() {
        ensure_canonical_fr(env, input)?;
    }

    let proof_a = decode_g1(env, &proof.a, true)?;
    let proof_b = decode_g2(&proof.b, true)?;
    let proof_c = decode_g1(env, &proof.c, true)?;

    let bn254 = env.crypto().bn254();

    let ic0 = Bn254G1Affine::from_bytes(vk.ic.get(0).unwrap());
    let ic_points = vec![
        env,
        Bn254G1Affine::from_bytes(vk.ic.get(1).unwrap()),
        Bn254G1Affine::from_bytes(vk.ic.get(2).unwrap()),
        Bn254G1Affine::from_bytes(vk.ic.get(3).unwrap()),
        Bn254G1Affine::from_bytes(vk.ic.get(4).unwrap()),
    ];
    let scalars = vec![
        env,
        Bn254Fr::from_u256(public_inputs[0].clone()),
        Bn254Fr::from_u256(public_inputs[1].clone()),
        Bn254Fr::from_u256(public_inputs[2].clone()),
        Bn254Fr::from_u256(public_inputs[3].clone()),
    ];

    let msm = bn254.g1_msm(ic_points, scalars);
    let vk_x = bn254.g1_add(&ic0, &msm);
    let neg_a = -proof_a;

    let g1_vec = vec![
        env,
        neg_a,
        Bn254G1Affine::from_bytes(vk.alpha_g1.clone()),
        vk_x,
        proof_c,
    ];
    let g2_vec = vec![
        env,
        proof_b,
        Bn254G2Affine::from_bytes(vk.beta_g2.clone()),
        Bn254G2Affine::from_bytes(vk.gamma_g2.clone()),
        Bn254G2Affine::from_bytes(vk.delta_g2.clone()),
    ];

    if bn254.pairing_check(g1_vec, g2_vec) {
        Ok(())
    } else {
        Err(QuorumZeroError::InvalidZkProof)
    }
}
