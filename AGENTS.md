# AGENTS.md — QuorumZero Architecture & Engineering Guide

**Project:** QuorumZero — Zero-Knowledge Anonymous Governance & Escrowed SEP-41 Grant Execution on **Stellar Soroban Protocol 30**  
**Hackathon:** *Stellar Hacks: Full Orbit* (December 2026)

---

## 1. Repository Map

| Path | Responsibility |
|---|---|
| `circuits/quorum_vote.circom` | Depth-12 (`4,096`-member) `Poseidon(2)` Merkle inclusion + proposal-scoped nullifier + `{0,1,2}` ballot constraint circuit over `BN254` (`7,288` R1CS constraints). |
| `scripts/build-circuit.mjs` | Deterministic Circom v2.2.3 compiler, Phase-2 Groth16 `zKey` setup, EIP-197 Soroban `vk_generated.rs` codegen, and browser artifact sync (`apps/web/public/zk/`). |
| `contracts/quorum-zero/` | `#![no_std]` Soroban Protocol 30 smart contract (`44,074` bytes optimized WASM) using `soroban-sdk` `30.0.0` + official SDF `soroban-poseidon` `30.0.0`. |
| `packages/sdk/` | `@quorum-zero/sdk` — Browser & Node.js TypeScript ESM package for `qz-note-v1` credentials, sparse `Poseidon(2)` Merkle trees, `snarkjs` Groth16 proving, EIP-197 `ScVal` encoding, and zero-link ephemeral Friendbot burner relay. |
| `apps/web/` | Vite + React 19 interactive console featuring the **1-Click Judge Live Testnet Sandbox**, **Adversarial On-Chain Attack Lab**, **Freighter Wallet** integration, and **BN254 Proof Inspector**. |
| `scripts/deploy-testnet.mjs` | End-to-end Stellar Testnet deployment & live verification runner producing `deployments/testnet.json` and `apps/web/src/config/testnetDeployment.json`. |

---

## 2. Critical Cryptographic & Soroban Protocol 30 Invariants

1. **Poseidon Arity & Sponge Reuse (`merkle.rs`):**
   - Always use `PoseidonSponge::<3, Bn254Fr>::new(&env)` (`T = 3`, rate = `2`) from `soroban-poseidon` `30.0.0`. Its MDS matrix and round constants match `circomlib`'s `Poseidon(2)` and `circomlibjs` bit-for-bit.
   - Construct the sponge **once** outside Merkle loops and call `sponge.compute_hash(&pair)` per level so host parameter tables are not re-allocated 12 times per leaf insertion.
2. **EIP-197 `Bn254G2Affine` Coordinate Ordering (`prover.ts` & `build-circuit.mjs`):**
   - `soroban-sdk 30.0.0` encodes `Bn254G1Affine` (`BytesN<64>`) as `be32(X) || be32(Y)`.
   - `soroban-sdk 30.0.0` encodes `Bn254G2Affine` (`BytesN<128>`) in Ethereum EIP-197 order: **`be32(X_c1) || be32(X_c0) || be32(Y_c1) || be32(Y_c0)`** (imaginary `c1` **before** real `c0`). `snarkjs` outputs `[c0, c1]`, so serializers MUST place `[1]` before `[0]`.
3. **Canonical Scalar Enforcement (`groth16.rs`):**
   - `Bn254Fr::from_u256(val)` in `soroban-sdk 30.0.0` silently reduces `val >= r` modulo `r` (`0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001`).
   - `ensure_canonical_fr` MUST run **before** `has_nullifier` or `is_known_root` lookups so an attacker cannot replay a valid proof under `nullifier_hash + r` (`QuorumZeroError::NonCanonicalFieldElement`).
4. **Curve & Base-Field Validation Before Host Calls (`groth16.rs`):**
   - All 32-byte coordinate limbs of `proof.a`, `proof.b`, and `proof.c` MUST be checked `< BN254_FP_MODULUS_BE` in pure Rust before calling `g1_is_on_curve` or `-proof_a`, returning `QuorumZeroError::InvalidProofPoint` cleanly instead of trapping the Soroban VM.
5. **Zero-Link Voter Privacy (`lib.rs::cast_vote`):**
   - `cast_vote` MUST NEVER take a `voter: Address` or call `require_auth()`. Authorization derives strictly from the BN254 Groth16 multi-pairing equation over `[merkle_root, nullifier_hash, external_nullifier, vote_choice]`.

---

## 3. Standard Verification Commands

```bash
# 1. Install workspace dependencies
pnpm install

# 2. (Optional) Recompile Circom circuit, run Groth16 setup & regenerate vk_generated.rs
pnpm circuit:build

# 3. Build & test Soroban Protocol 30 smart contract
stellar contract build
cargo clippy --all-targets -- -D warnings
cargo test

# 4. Build & test @quorum-zero/sdk
pnpm sdk:test

# 5. Typecheck & build production web console
pnpm typecheck
pnpm web:build
```
