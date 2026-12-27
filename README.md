# QuorumZero

**Zero-Knowledge Anonymous Governance & Escrowed SEP-41 Grant Execution on Stellar Soroban (Protocol 30)**

Built for **Stellar Hacks: Full Orbit** · Powered natively by Soroban Protocol 30 `env.crypto().bn254()` (`Groth16` Multi-Pairing) + `soroban-poseidon` (`Poseidon(2)` Incremental Merkle Tree) + Zero-Link Ephemeral Burner Relay.

---

## Live Stellar Testnet Verification (Protocol 30)

Every cryptographic and financial primitive in **QuorumZero** is deployed and verified live on **Stellar Testnet (`protocolVersion: 30`)** — zero mocks, zero trusted off-chain tallies:

- **QuorumZero Soroban Contract ID:** [`CBSGVKM7DWK3FYNGAWOKDHU7VVH7KXBCMEUA54YRGNSVLAEANK7OV6EE`](https://stellar.expert/explorer/testnet/contract/CBSGVKM7DWK3FYNGAWOKDHU7VVH7KXBCMEUA54YRGNSVLAEANK7OV6EE)
- **SEP-41 Treasury Token (Native XLM SAC):** [`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC)
- **Compiled Soroban WASM Size:** `50,071` bytes (`48.90 KB` optimized, SHA-256 / WASM Hash: `96674f5f8ca1ad88fda1558704ceba125dbc16a3deef5da77a1a7473799adfdd`)

### End-to-End On-Chain Transaction Proof Table

| # | Lifecycle Action | On-Chain Verification Detail | Stellar Testnet Tx Hash |
|---:|---|---|---|
| 1 | **Upload WASM** | Uploads audited `quorum_zero.wasm` (`50,071` B) to Protocol 30 | [`c623e3d729bf…261ced50`](https://stellar.expert/explorer/testnet/tx/c623e3d729bf2baeefa932741d628d356b37601aa38912e1340b8474261ced50) |
| 2 | **Deploy Contract** | Initializes depth-12 `Poseidon(2)` Merkle tree & validates `BN254` `Groth16` VK via G2 pairing check | [`e57fe61dd407…0505f359`](https://stellar.expert/explorer/testnet/tx/e57fe61dd407da80cbd61712b90304d8bec8642e43d452bbc541dcc10505f359) |
| 3 | **Fund SEP-41 Treasury** | Locks `2,500 XLM` inside `QuorumZeroContract` escrow | [`1d4e2cd43a2f…0db04c68`](https://stellar.expert/explorer/testnet/tx/1d4e2cd43a2f8e17c83f647fdce60476881ab7119091de1e7b88ccc50db04c68) |
| 4 | **Enroll Member A** | Appends `Poseidon(secret, nullifier)` leaf `#0` into 128-leaf chunked storage | [`73b2d5a113ec…037e2b4f`](https://stellar.expert/explorer/testnet/tx/73b2d5a113eceda8be73fe2de2a77cb427cbf92e47bca5a46ff46da4037e2b4f) |
| 5 | **Enroll Member B** | Appends leaf `#1` from [`GBZYYT…SKSM4`](https://stellar.expert/explorer/testnet/account/GBZYYTNMDYATSBHNZXX6RV4QC5AKOND4PAVJKTZVMXBNQ62FKXZSKSM4) | [`7fc0ff0ce4db…2b1c6fa8`](https://stellar.expert/explorer/testnet/tx/7fc0ff0ce4db182350c26bde56357fce63ac4332da3df9edea6b29b02b1c6fa8) |
| 6 | **Enroll Member C** | Appends leaf `#2` (3-member anonymity set, root `0x174397de…c26592be`) | [`ecd973eb3c06…dc155895`](https://stellar.expert/explorer/testnet/tx/ecd973eb3c060bdc50f09a8c69e24af6b42423ebb38b4689d276dcc8dc155895) |
| 7 | **Create Proposal #1** | Reserves `250 XLM` 1:1 in escrow & binds `externalNullifier` to `(network, contract, domainId, #1)` | [`ca55f61b1039…a4324db4`](https://stellar.expert/explorer/testnet/tx/ca55f61b10399e68d44453dc7ebe643beb8c6163e6c857b394d4a0c1a4324db4) |
| 8 | **Cast Zero-Link ZK Vote** | Submitted by disposable burner [`GCGMAT…TNQ3G`](https://stellar.expert/explorer/testnet/account/GCGMATDTFZC5SRNQ4WQNWZZDU6QSDUWK26CXODI4GB4LS2UQSOMTNQ3G) (`≠ Member B`); verified on-chain via `bn254().pairing_check()` | [`63557ae16b4a…6d5d9b71`](https://stellar.expert/explorer/testnet/tx/63557ae16b4a67da896703cea66cb79b1bd043c11bcceb6d52f6cff66d5d9b71) |
| 9 | **Settle & Disburse Grant** | `finalize_proposal(1)` automatically transfers **`+250 XLM`** via SEP-41 to [`GCURV6…YRP4Q`](https://stellar.expert/explorer/testnet/account/GCURV6NREDKBVRWDU76YSC7D35DTNOZJQBZDNWNXT62YMH5CPK5YRP4Q) | [`9254fa6af29e…fa974c2`](https://stellar.expert/explorer/testnet/tx/9254fa6af29e36c0a963499d90531af7631b644d05c403a0dcc26f766fa974c2) |
| 10 | **Seed Active Proposal #2** | `400 XLM` active grant (`quorum = 1`) ready for 1-click judge testing | [`2600b9f7d37f…9961c0c`](https://stellar.expert/explorer/testnet/tx/2600b9f7d37f2510ece32a34b1c87133414bd8156d1c0cb1536519dd09961c0c) |
| 11 | **Seed Active Proposal #3** | `600 XLM` active multi-member grant (`quorum = 2`) | [`f6f93de58727…daa17edb`](https://stellar.expert/explorer/testnet/tx/f6f93de587279f7c2631dc9b81842d8dc372c723514362f6b5f10cb3daa17edb) |

---

## 1. Problem & Stellar Market Fit

Public wallet-based DAO voting breaks down whenever real capital or reputation is at stake:
- **Grant Committees & Ecosystem Funds** (such as Stellar Community Fund review panels, regional hubs, and accelerator boards): public votes expose reviewers to lobbying, bandwagon bias, and social retaliation from rejected applicants.
- **Corporate Boards, Cooperatives & Treasury Councils settling in XLM / USDC (`SEP-41`)**: off-chain polls rely on a trusted administrator who can inspect individual ballots or censor votes, and still require manual multisig payouts afterward.

**QuorumZero** eliminates both problems **100% natively on Stellar Soroban Protocol 30**:
1. **On-Chain `Poseidon(2)` Merkle Census (`depth = 12`, up to `4,096` members in 128-leaf chunked storage):** Maintained directly inside Soroban using SDF's `soroban-poseidon` crate (`PoseidonSponge::<3, Bn254Fr>`), combining permanent proposal `snapshot_root` validity with a **32-root circular history buffer** for concurrent open-sandbox proving.
2. **Client-Side `BN254` `Groth16` Proving (`~320–580 ms`):** Voters prove membership and derive a deterministic, cross-contract replay-safe `nullifierHash` locally in WebAssembly (`snarkjs` + `circomlibjs`) without revealing their leaf index or secret.
3. **Zero-Link Ephemeral Burner Relay:** Because `cast_vote` requires **zero `Address` and zero `require_auth()`**, the transaction is submitted by a fresh disposable burner account (or fee relayer), severing any Horizon/RPC graph link between the member's Stellar wallet and their ballot.
4. **1:1 Escrowed `SEP-41` Grant Execution (`try_transfer` + `Claimable` Pull Fallback):** Every proposal locks 1:1 treasury funds on creation (`available_amount = (total_balance - locked).max(0)`), enforces configurable `GovernancePolicy` bounds, and automatically transfers the grant (XLM SAC or any SEP-41 asset like USDC) to the recipient inside `finalize_proposal` (falling back safely to pull-based `claim_grant` if a non-native recipient adds their trustline later).

---

## 2. System Architecture

```mermaid
sequenceDiagram
    participant W as "Member Wallet (Varial / Sandbox)"
    participant B as "Browser Prover (circomlibjs + snarkjs WASM)"
    participant R as "Zero-Link Disposable Burner"
    participant C as "QuorumZeroContract (Soroban P30)"
    participant T as "SEP-41 Token (XLM / USDC SAC)"

    W->>B: "Generate 254-bit (identitySecret, identityNullifier)"
    B->>B: "commitment = Poseidon(secret, nullifier)"
    W->>C: "register_commitment(member, commitment) [require_auth]"
    C->>C: "Append leaf in chunked Poseidon(2) Merkle tree -> new root R"

    W->>C: "create_proposal(..., recipient, amount, quorum)"
    C->>C: "Validate GovernancePolicy, lock 1:1 escrow & compute domain-bound externalNullifier"

    B->>C: "Simulate get_leaves() via Soroban RPC (128-leaf chunks, no indexer)"
    B->>B: "Compute Merkle witness + Groth16 Proof (A, B, C) in ~350-550 ms"
    B->>R: "Relay (proposal_id, nullifierHash, voteChoice, merkleRoot, proof)"
    R->>C: "cast_vote(...) [NO member signature]"
    C->>C: "Check canonical Fr < r, unused nullifier, snapshot/known root"
    C->>C: "Verify Groth16 via env.crypto().bn254().g1_msm() + pairing_check()"
    C->>C: "Mark nullifier spent & increment tally"

    R->>C: "finalize_proposal(proposal_id)"
    C->>T: "If quorum met & For > Against: try_transfer(contract -> recipient, amount)"
```

---

## 3. Cryptographic Design & Security Defenses

### Circuit (`circuits/quorum_vote.circom` — `7,288` R1CS Constraints)
- **Private Witness:** `identitySecret`, `identityNullifier`, `pathElements[12]`, `pathIndices[12]`.
- **Public Inputs (`4 × Bn254Fr`):**
  1. `merkleRoot` — verified against `proposal.snapshot_root` (immune to 32-root ring eviction) and, in `OpenSandbox` mode, the 32-root circular history ring.
  2. `nullifierHash` — $\text{Poseidon}(2)([\text{identityNullifier}, \text{externalNullifier}])$.
  3. `externalNullifier` — $\text{Poseidon}(2)([\text{contractDomainTag}, \text{proposalId}])$, where $\text{contractDomainTag} = \text{SHA256}(\text{networkId} \parallel \text{contractAddressXdr} \parallel \text{domainId}) \bmod 2^{253}$, preventing cross-contract and cross-network ZK vote replay even when two DAOs share the exact same `domainId` and member commitments.
  4. `voteChoice` — constrained by $\text{voteChoice}(\text{voteChoice}-1)(\text{voteChoice}-2) = 0$ (`0 = Against`, `1 = For`, `2 = Abstain`) and bound to $IC_4$ in $vk_x$ so **not even a malicious relayer can flip a ballot without breaking the `BN254` pairing check**.

### Soroban Protocol 30 Host Verification (`contracts/quorum-zero/src/groth16.rs`)
- Validates custom verification keys at deploy time by checking all `IC` G1 points (non-infinity, `< p`, on-curve) and verifying G2 curve/subgroup membership on $(\beta_2, \gamma_2, \delta_2)$ via `bn254().pairing_check`.
- Computes $vk_x = IC_0 + \sum_{i=1}^{4} x_i \cdot IC_i$ using `env.crypto().bn254().g1_msm` + `g1_add`.
- Checks $e(-A, B) \cdot e(\alpha, \beta) \cdot e(vk_x, \gamma) \cdot e(C, \delta) = 1$ in a single `bn254().pairing_check` host call, encoding `Bn254G2Affine` points in EIP-197 `(c1, c0)` big-endian format.
- **Defense against `BN254` Scalar-Aliasing Double Votes (`U256 >= r`):** Because `Bn254Fr::from_u256` reduces values modulo $r$, `QuorumZero` enforces strict `< r` canonicality **before** checking `Nullifier(proposal_id, nullifier_hash)` in persistent storage, blocking `nullifier + r` replay attacks (`Error #8: NonCanonicalFieldElement`).

---

## 4. Judge Quickstart (Run Locally in 3 Commands)

### Prerequisites
- **Node.js** `>= 20` and **pnpm** `>= 9` (pre-compiled circuit artifacts and the live Stellar Testnet deployment manifest are included so judges can evaluate immediately).
- *(Optional, only if rebuilding Rust/Circom from scratch)*: **Rust** `>= 1.89` with `wasm32v1-none`, **Stellar CLI** `30.0+`, and **Circom** `2.2+`.

### Launch the Live Testnet Web Console & 1-Click Judge Sandbox
```bash
pnpm install
pnpm web:dev
```
Open `http://localhost:5173`:
1. In Tab **1 (`Judge 1-Click Live ZK Sandbox & Attack Lab`)**, click **`⚡ Run 1-Click Live ZK Enrollment + Anonymous Vote`** — no browser wallet required!
2. Once the anonymous vote confirms on Stellar Testnet, click the **3 Adversarial On-Chain Attack Lab buttons** (*3A. Double-Vote Replay*, *3B. Relayer Ballot Flip*, *3C. Scalar Aliasing `≥ r`*) to watch Soroban Protocol 30 reject each attack live.
3. Click **`4. Settle Proposal & Execute Grant`** to trigger the real `SEP-41` XLM transfer on Stellar Testnet and inspect every transaction on `stellar.expert`.

### Full Build & Verification From Source
```bash
# Run TypeScript SDK cryptographic, validation & browser-ScVal tests (6/6)
pnpm sdk:test

# Compile Soroban Protocol 30 WASM, run Clippy, and execute Rust unit + E2E security tests (10/10)
stellar contract build
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked

# Recompile Circom circuit (--rebuild-zkey for fresh Phase-2 ceremony) & regenerate vk_generated.rs
pnpm circuit:build

# Deploy a brand-new QuorumZero DAO instance to Stellar Testnet & run the 11-tx live cycle
pnpm deploy:testnet
```

---

## 5. Scope Transparency & Production Roadmap

- **Trusted Setup:** Repository ships the Phase-2 `zKey` and verification key (`scripts/build-circuit.mjs` pins the Hermez Powers of Tau SHA-256 and uses 512-bit CSPRNG entropy for new ceremonies); production Mainnet deployments should run a multi-party Phase-2 ceremony atop the Hermez Powers of Tau file.
- **Gas Relaying:** On Stellar Testnet, `@quorum-zero/sdk` achieves zero-link transaction submission by spawning a fresh Friendbot-funded disposable burner account per vote. On Stellar Mainnet (where Friendbot does not exist), the same `cast_vote` signature-free entrypoint plugs directly into a sponsored fee-relayer or OpenZeppelin Relayer service.
- **Registration & Governance Policy:** The live Testnet deployment enables `open_registration = true` (`OpenSandbox`, with a default `1,000 XLM` per-proposal cap and `30`-day duration bound) so judges can enroll and vote in 1 click without waiting for admin whitelisting. Production committees deploy with `open_registration = false` (`AdminGated`), restricting enrollment & proposal creation to `whitelist_member`-approved addresses, locking ballots strictly to `proposal.snapshot_root`, and enforcing an irreversible census-majority quorum floor.

---

## License

MIT — see [LICENSE](./LICENSE).
