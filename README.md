# QuorumZero

**Zero-Knowledge Anonymous Governance & Escrowed SEP-41 Grant Execution on Stellar Soroban (Protocol 30)**

Built for **Stellar Hacks: Full Orbit** · Powered natively by Soroban Protocol 30 `env.crypto().bn254()` (`Groth16` Multi-Pairing) + `soroban-poseidon` (`Poseidon(2)` Incremental Merkle Tree) + Zero-Link Ephemeral Burner Relay.

---

## Live Stellar Testnet Verification (Protocol 30)

Every cryptographic and financial primitive in **QuorumZero** is deployed and verified live on **Stellar Testnet (`protocolVersion: 30`)** — zero mocks, zero trusted off-chain tallies:

- **QuorumZero Soroban Contract ID:** [`CBJSDKIFG67HEBXXSVCT3Z2WOHTATTGYB36WZYYCANRYFEFDQJ6LUQTY`](https://stellar.expert/explorer/testnet/contract/CBJSDKIFG67HEBXXSVCT3Z2WOHTATTGYB36WZYYCANRYFEFDQJ6LUQTY)
- **SEP-41 Treasury Token (Native XLM SAC):** [`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC)
- **Compiled Soroban WASM Size:** `44,074` bytes (`43.04 KB` optimized, SHA-256 / WASM Hash: `2fb90e87c17a86fab1d5e0c4111d055e64b0f332e31a07a0e3aab385fc197cd7`)

### End-to-End On-Chain Transaction Proof Table

| # | Lifecycle Action | On-Chain Verification Detail | Stellar Testnet Tx Hash |
|---:|---|---|---|
| 1 | **Upload WASM** | Uploads `quorum_zero.wasm` (`44,074` B) to Protocol 30 | [`ec4e218249c3…b5ee950b`](https://stellar.expert/explorer/testnet/tx/ec4e218249c326f72440b59e4fe13a0797b5afe171223c683ea6db11b5ee950b) |
| 2 | **Deploy Contract** | Initializes depth-12 `Poseidon(2)` Merkle tree & `BN254` `Groth16` VK | [`546b224109c4…4bed8ca1`](https://stellar.expert/explorer/testnet/tx/546b224109c4f23a0dc423b801a3b712281c0777ed15913de8b034824bed8ca1) |
| 3 | **Fund SEP-41 Treasury** | Locks `2,500 XLM` inside `QuorumZeroContract` escrow | [`cfb2e2fe90ff…7f0b1c4`](https://stellar.expert/explorer/testnet/tx/cfb2e2fe90ffbd7731d5f6d46efd987e249f6d8f26f552d8220ac73267f0b1c4) |
| 4 | **Enroll Member A** | Appends `Poseidon(secret, nullifier)` leaf `#0` on-chain | [`3c910e07efa0…8e7a93e`](https://stellar.expert/explorer/testnet/tx/3c910e07efa0d6d7d517f861514e3c53355682f9b9852b1a1f7c849ef8e7a93e) |
| 5 | **Enroll Member B** | Appends leaf `#1` from [`GAISLJ…3WXN7`](https://stellar.expert/explorer/testnet/account/GAISLJ63HYUVQMNCWDCWC2J62MJGFUUNV3XL3QP3HV7EDTFP46K3WXN7) | [`76162802f19d…848619d`](https://stellar.expert/explorer/testnet/tx/76162802f19d52f79dd61cca865e1073871a2bcf8affad300ef0f3c3a848619d) |
| 6 | **Enroll Member C** | Appends leaf `#2` (3-member anonymity set, root `0x0bdc4e71…0103625`) | [`f4a4086c0963…5f755c8`](https://stellar.expert/explorer/testnet/tx/f4a4086c09637d493c764506ef3380242435b6cdaeed8a034567e891c5f755c8) |
| 7 | **Create Proposal #1** | Reserves `250 XLM` 1:1 in escrow for *SCF ZK Security & Audit Micro-Grant* | [`cb5369441da9…130b62`](https://stellar.expert/explorer/testnet/tx/cb5369441da95b0f3f23cb2b1e3e6eac7ffdbdec50ef6265c9f35bee08130b62) |
| 8 | **Cast Zero-Link ZK Vote** | Submitted by disposable burner [`GA3FEC…JAZAG6`](https://stellar.expert/explorer/testnet/account/GA3FEC6AU3SCTNQM4R6HA4FGZ5MGHFXK6QMSTBGCODZYAVRAKOJAZAG6) (`≠ Member B`); verified on-chain via `bn254().pairing_check()` | [`f2a7e6768fa9…3d3d509`](https://stellar.expert/explorer/testnet/tx/f2a7e6768fa9c98d2a79cdce851f0546cb52cf17581528e99e36d56013d3d509) |
| 9 | **Settle & Disburse Grant** | `finalize_proposal(1)` automatically transfers **`+250 XLM`** via SEP-41 to [`GDFAGB…UC4IP`](https://stellar.expert/explorer/testnet/account/GDFAGBYMCZFUVIIBQNH5NUDULUG6BRW2GRRQLHMF7ZTUKK2R5WJUC4IP) | [`d96ce02b683c…4eb7d5`](https://stellar.expert/explorer/testnet/tx/d96ce02b683c98c7b7f81a369b349e082c85ce8300ae8250c23d5cf2934eb7d5) |
| 10 | **Seed Active Proposal #2** | `400 XLM` active grant (`quorum = 1`) ready for 1-click judge testing | [`b308bf7d9da5…ca3624c`](https://stellar.expert/explorer/testnet/tx/b308bf7d9da5a40f5154cc45832092cd02f5bfb9825274ce344688976ca3624c) |
| 11 | **Seed Active Proposal #3** | `600 XLM` active multi-member grant (`quorum = 2`) | [`fb94c7c0cdd3…b5d6791`](https://stellar.expert/explorer/testnet/tx/fb94c7c0cdd3ec9468e1b329849f4b40ef89184127ec43b8d51ea5e28b5d6791) |

---

## 1. Problem & Stellar Market Fit

Public wallet-based DAO voting breaks down whenever real capital or reputation is at stake:
- **Grant Committees & Ecosystem Funds** (such as Stellar Community Fund review panels, regional hubs, and accelerator boards): public votes expose reviewers to lobbying, bandwagon bias, and social retaliation from rejected applicants.
- **Corporate Boards, Cooperatives & Treasury Councils settling in XLM / USDC (`SEP-41`)**: off-chain polls rely on a trusted administrator who can inspect individual ballots or censor votes, and still require manual multisig payouts afterward.

**QuorumZero** eliminates both problems **100% natively on Stellar Soroban Protocol 30**:
1. **On-Chain `Poseidon(2)` Merkle Census (`depth = 12`, up to `4,096` members):** Maintained directly inside Soroban using SDF's `soroban-poseidon` crate (`PoseidonSponge::<3, Bn254Fr>`), with a **32-root circular history buffer** so concurrent member enrollments never invalidate proofs being generated in a voter's browser.
2. **Client-Side `BN254` `Groth16` Proving (`~320–550 ms`):** Voters prove membership and derive a deterministic proposal-scoped `nullifierHash` locally in WebAssembly (`snarkjs` + `circomlibjs`) without revealing their leaf index or secret.
3. **Zero-Link Ephemeral Burner Relay:** Because `cast_vote` requires **zero `Address` and zero `require_auth()`**, the transaction is submitted by a fresh disposable burner account (or fee relayer), severing any Horizon/RPC graph link between the member's Stellar wallet and their ballot.
4. **1:1 Escrowed `SEP-41` Grant Execution:** Every proposal locks 1:1 treasury funds on creation (`available_amount = total_balance - reserved_amount`) and automatically transfers the grant (XLM SAC or any SEP-41 asset like USDC) to the recipient inside `finalize_proposal`.

---

## 2. System Architecture

```mermaid
sequenceDiagram
    participant W as "Member Wallet (Freighter / Sandbox)"
    participant B as "Browser Prover (circomlibjs + snarkjs WASM)"
    participant R as "Zero-Link Disposable Burner"
    participant C as "QuorumZeroContract (Soroban P30)"
    participant T as "SEP-41 Token (XLM / USDC SAC)"

    W->>B: "Generate (identitySecret, identityNullifier)"
    B->>B: "commitment = Poseidon(secret, nullifier)"
    W->>C: "register_commitment(member, commitment) [require_auth]"
    C->>C: "Append leaf in on-chain Poseidon(2) Merkle tree -> new root R"

    W->>C: "create_proposal(..., recipient, amount, quorum)"
    C->>C: "Lock 1:1 treasury reservation & compute externalNullifier"

    B->>C: "Simulate get_leaves() via Soroban RPC (no external indexer)"
    B->>B: "Compute Merkle witness + Groth16 Proof (A, B, C) in ~350 ms"
    B->>R: "Relay (proposal_id, nullifierHash, voteChoice, merkleRoot, proof)"
    R->>C: "cast_vote(...) [NO member signature]"
    C->>C: "Check canonical Fr < r, unused nullifier, known root"
    C->>C: "Verify Groth16 via env.crypto().bn254().g1_msm() + pairing_check()"
    C->>C: "Mark nullifier spent & increment tally"

    R->>C: "finalize_proposal(proposal_id)"
    C->>T: "If quorum met & For > Against: transfer(contract -> recipient, amount)"
```

---

## 3. Cryptographic Design & Security Defenses

### Circuit (`circuits/quorum_vote.circom` — `7,288` R1CS Constraints)
- **Private Witness:** `identitySecret`, `identityNullifier`, `pathElements[12]`, `pathIndices[12]`.
- **Public Inputs (`4 × Bn254Fr`):**
  1. `merkleRoot` — verified against the on-chain 32-root history ring.
  2. `nullifierHash` — $\text{Poseidon}(2)([\text{identityNullifier}, \text{externalNullifier}])$.
  3. `externalNullifier` — $\text{Poseidon}(2)([\text{domainId}, \text{proposalId}])$, binding every proof to one specific contract deployment and proposal ID.
  4. `voteChoice` — constrained by $\text{voteChoice}(\text{voteChoice}-1)(\text{voteChoice}-2) = 0$ (`0 = Against`, `1 = For`, `2 = Abstain`) and bound to $IC_4$ in $vk_x$ so **not even a malicious relayer can flip a ballot without breaking the `BN254` pairing check**.

### Soroban Protocol 30 Host Verification (`contracts/quorum-zero/src/groth16.rs`)
- Computes $vk_x = IC_0 + \sum_{i=1}^{4} x_i \cdot IC_i$ using `env.crypto().bn254().g1_msm` + `g1_add`.
- Checks $e(-A, B) \cdot e(\alpha, \beta) \cdot e(vk_x, \gamma) \cdot e(C, \delta) = 1$ in a single `bn254().pairing_check` host call, encoding `Bn254G2Affine` points in EIP-197 `(c1, c0)` big-endian format.
- **Defense against `BN254` Scalar-Aliasing Double Votes (`U256 >= r`):** Because `Bn254Fr::from_u256` reduces values modulo $r$, `QuorumZero` enforces strict `< r` canonicality **before** checking `Nullifier(proposal_id, nullifier_hash)` in persistent storage, blocking `nullifier + r` replay attacks (`Error #8: NonCanonicalFieldElement`).

---

## 4. Judge Quickstart (Run Locally in 3 Commands)

### Prerequisites
- **Node.js** `>= 20` and **pnpm** `>= 9` (the pre-compiled circuit artifacts and live Stellar Testnet deployment manifest are already included so judges can test immediately).
- *(Optional, only if rebuilding Rust/Circom from scratch)*: **Rust** `>= 1.89` with `wasm32v1-none`, **Stellar CLI** `30.0+`, and **Circom** `2.2+`.

### Launch the Live Testnet Web Console & 1-Click Judge Sandbox
```bash
pnpm install
pnpm sdk:build
pnpm web:dev
```
Open `http://localhost:5173`:
1. In Tab **1 (`Judge 1-Click Live ZK Sandbox & Attack Lab`)**, click **`⚡ Run 1-Click Live ZK Enrollment + Anonymous Vote`** — no browser wallet required!
2. Once the anonymous vote confirms on Stellar Testnet, click the **3 Adversarial On-Chain Attack Lab buttons** (*Double-Vote Replay*, *Relayer Ballot Flip*, *Scalar Aliasing `≥ r`*) to watch Soroban Protocol 30 reject each attack live.
3. Click **`4. Settle Proposal & Execute Grant`** to trigger the real `SEP-41` XLM transfer on Stellar Testnet and inspect every transaction on `stellar.expert`.

### Full Build & Verification From Source
```bash
# Run TypeScript SDK cryptographic & EIP-197 ScVal tests (4/4)
pnpm sdk:test

# Compile Soroban Protocol 30 WASM, run Clippy, and execute Rust unit + E2E tests (9/9)
stellar contract build
cargo clippy --all-targets -- -D warnings
cargo test

# Recompile Circom circuit, run deterministic Phase-2 Groth16 setup & regenerate vk_generated.rs
pnpm circuit:build

# Deploy a brand-new QuorumZero DAO instance to Stellar Testnet & run the 11-tx live cycle
pnpm deploy:testnet
```

---

## 5. Scope Transparency & Production Roadmap

- **Trusted Setup:** Repository ships a reproducible deterministic Phase-2 `zKey` (`scripts/build-circuit.mjs`) for full hackathon auditability; production Mainnet deployments should run a multi-party Phase-2 ceremony atop the Hermez Powers of Tau file.
- **Gas Relaying:** On Stellar Testnet, `@quorum-zero/sdk` achieves zero-link transaction submission by spawning a fresh Friendbot-funded disposable burner account per vote. On Stellar Mainnet (where Friendbot does not exist), the same `cast_vote` signature-free entrypoint plugs directly into a sponsored fee-relayer or OpenZeppelin Relayer service.
- **Registration Policy:** The live Testnet deployment enables `open_registration = true` (`OpenSandbox`) so judges can enroll and vote in 1 click without waiting for admin whitelisting. Production committees deploy with `open_registration = false` (`AdminGated`), restricting `register_commitment` to `whitelist_member`-approved addresses.

---

## License

MIT — see [LICENSE](./LICENSE).
