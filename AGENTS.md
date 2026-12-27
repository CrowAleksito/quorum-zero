# AGENTS.md — QuorumZero Architecture & Engineering Guide

**Project:** QuorumZero — Zero-Knowledge Anonymous Governance & Escrowed SEP-41 Grant Execution on **Stellar Soroban Protocol 30**  
**Hackathon:** *Stellar Hacks: Full Orbit* (December 2026)

---

## 1. Repository Map

| Path | Responsibility |
|---|---|
| `circuits/quorum_vote.circom` | Depth-12 (`4,096`-member) `Poseidon(2)` Merkle inclusion + proposal-scoped nullifier + `{0,1,2}` ballot constraint circuit over `BN254` (`7,288` R1CS constraints). |
| `scripts/build-circuit.mjs` | Circom v2.2.3 compiler, SHA-256-verified Hermez Phase-1 + CSPRNG Phase-2 Groth16 `zKey` builder, EIP-197 Soroban `vk_generated.rs` codegen, and browser artifact sync (`apps/web/public/zk/`). |
| `contracts/quorum-zero/` | `#![no_std]` Soroban Protocol 30 smart contract (`50,071` bytes optimized WASM, `10/10` unit & adversarial tests) using `soroban-sdk` `30.0.0` + official SDF `soroban-poseidon` `30.0.0`. |
| `packages/sdk/` | `@quorum-zero/sdk` — Browser & Node.js TypeScript ESM package (`types: []`, zero Node `Buffer` runtime dependency, `6/6` test suites) for `qz-note-v1` credentials, sparse `Poseidon(2)` Merkle trees, `snarkjs` Groth16 proving, EIP-197 `ScVal` encoding, footprint auto-restore, and zero-link ephemeral Friendbot burner relay. |
| `apps/web/` | Vite + React 19 interactive console featuring the **1-Click Judge Live Testnet Sandbox**, **Adversarial On-Chain Attack Lab**, **Varial / Freighter Wallet** integration, and **BN254 Proof Inspector**. |
| `scripts/deploy-testnet.mjs` | End-to-end Stellar Testnet deployment & live verification runner producing `deployments/testnet.json` and `apps/web/src/config/testnetDeployment.json`. |

---

## 2. Critical Cryptographic & Soroban Protocol 30 Invariants

1. **Poseidon Arity, Sponge Reuse & 128-Leaf Chunking (`merkle.rs`, `storage.rs`):**
   - Always use `PoseidonSponge::<3, Bn254Fr>::new(&env)` (`T = 3`, rate = `2`) from `soroban-poseidon` `30.0.0`. Its MDS matrix and round constants match `circomlib`'s `Poseidon(2)` and `circomlibjs` bit-for-bit.
   - Construct the sponge **once** outside Merkle loops and call `sponge.compute_hash(&pair)` per level.
   - Store leaves in `DataKey::LeafChunk(chunk_idx)` (`128` leaves per persistent entry = max `32` keys for `4,096` members) so `get_leaves` never approaches Soroban's 100-key transaction footprint ceiling.
2. **Cross-Contract & Cross-Network Domain Binding (`merkle.rs`, `poseidon.ts`):**
   - `contractDomainTag = SHA256(network_id || current_contract_address.to_xdr() || domain_id_be8) & ((1 << 253) - 1)`.
   - `externalNullifier = Poseidon(2)([contractDomainTag, proposal_id])`, preventing ZK vote replay across separate contract deployments or networks even when `domain_id` and member commitments match.
3. **EIP-197 `Bn254G2Affine` Coordinate Ordering & Deploy-Time Subgroup Check (`groth16.rs`, `prover.ts`):**
   - `soroban-sdk 30.0.0` encodes `Bn254G1Affine` (`BytesN<64>`) as `be32(X) || be32(Y)` and `Bn254G2Affine` (`BytesN<128>`) in Ethereum EIP-197 order: **`be32(X_c1) || be32(X_c0) || be32(Y_c1) || be32(Y_c0)`**.
   - `validate_verification_key` rejects point-at-infinity on all `IC` G1 points and validates G2 curve & subgroup membership on `(beta_g2, gamma_g2, delta_g2)` via `bn254().pairing_check` inside `__constructor`.
4. **Canonical Scalar Enforcement (`groth16.rs`):**
   - `Bn254Fr::from_u256(val)` silently reduces `val >= r` modulo `r`. `ensure_canonical_fr` MUST run **before** `has_nullifier` or `is_known_root` lookups so an attacker cannot replay a valid proof under `nullifier_hash + r` (`QuorumZeroError::NonCanonicalFieldElement`).
5. **Zero-Link Voter Privacy & Resilient SEP-41 Escrow (`lib.rs`):**
   - `cast_vote` MUST NEVER take a `voter: Address` or call `require_auth()`.
   - `finalize_proposal` uses `token_client.try_transfer(...)`, transitioning to `ProposalStatus::Claimable` + `claim_grant` if a recipient lacks a SEP-41 trustline at settlement time.

---

## 3. Standard Verification Commands

```bash
# 1. Install workspace dependencies (applies pnpm security overrides)
pnpm install

# 2. (Optional) Refresh ZK fixture & vk_generated.rs (pass --rebuild-zkey for full Phase-2 setup)
pnpm circuit:build

# 3. Build & test Soroban Protocol 30 smart contract (10/10 tests)
stellar contract build
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked

# 4. Build & test @quorum-zero/sdk (6/6 tests)
pnpm sdk:test

# 5. Typecheck & build warning-free production web console
pnpm typecheck
pnpm web:build
```
