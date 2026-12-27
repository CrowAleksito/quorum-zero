import { useEffect, useState } from "react";
import { Keypair } from "@stellar/stellar-sdk";
import {
  BN254_FR_MODULUS,
  type GeneratedVoteProof,
  type ProposalStatusLabel,
  type ProposalView,
  type QuorumIdentity,
  type QuorumZeroClient,
  QuorumZeroContractError,
  VoteChoice,
  computeExternalNullifier,
  computeNullifierHash,
  createEphemeralBurnerAccount,
  createKeypairSigner,
  generateIdentity,
  generateVoteProof,
} from "@quorum-zero/sdk";
import type { ProofReceiptMeta } from "./ProofInspector";
import {
  STROOPS_PER_XLM,
  formatXlm,
  shortenAddress,
  shortenHex,
  stellarExpertAccountUrl,
  stellarExpertTxUrl,
} from "../utils/format";

interface JudgeSandboxProps {
  client: QuorumZeroClient;
  domainId: bigint;
  proposals: readonly ProposalView[];
  onRefresh: () => Promise<void>;
  onProofGenerated: (meta: ProofReceiptMeta) => void;
}

const ZK_WASM_URL = `${import.meta.env.BASE_URL}zk/quorum_vote.wasm`;
const ZK_ZKEY_URL = `${import.meta.env.BASE_URL}zk/quorum_vote_final.zkey`;
const SANDBOX_GRANT_STROOPS = 50n * STROOPS_PER_XLM;
const AUTO_TOPUP_STROOPS = 500n * STROOPS_PER_XLM;

export function JudgeSandbox({
  client,
  domainId,
  proposals,
  onRefresh,
  onProofGenerated,
}: JudgeSandboxProps) {
  const activeProposals = proposals.filter((p) => p.status === "Active");
  // Prefer an active proposal that a single judge vote can immediately take to early-finalize quorum
  const preferredProposal =
    activeProposals.find(
      (p) =>
        p.allowEarlyFinalize &&
        p.forVotes + 1 >= p.quorum &&
        p.forVotes + 1 > p.againstVotes
    ) ??
    activeProposals[0] ??
    null;

  const [selectedProposalId, setSelectedProposalId] = useState<string>(
    preferredProposal ? preferredProposal.id.toString() : ""
  );

  useEffect(() => {
    if (
      preferredProposal &&
      !activeProposals.some((p) => p.id.toString() === selectedProposalId)
    ) {
      setSelectedProposalId(preferredProposal.id.toString());
    }
  }, [activeProposals, preferredProposal, selectedProposalId]);

  const targetProposal =
    activeProposals.find((p) => p.id.toString() === selectedProposalId) ??
    preferredProposal;

  const [busyStep, setBusyStep] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Step 1 state
  const [sandboxKeypair, setSandboxKeypair] = useState<Keypair | null>(null);
  const [sandboxIdentity, setSandboxIdentity] = useState<QuorumIdentity | null>(
    null
  );
  const [enrolledLeafIdx, setEnrolledLeafIdx] = useState<number | null>(null);
  const [step1Tx, setStep1Tx] = useState<string | null>(null);

  // Step 2 state
  const [voteProof, setVoteProof] = useState<GeneratedVoteProof | null>(null);
  const [votedProposalId, setVotedProposalId] = useState<bigint | null>(null);
  const [burnerPub, setBurnerPub] = useState<string | null>(null);
  const [step2Tx, setStep2Tx] = useState<string | null>(null);

  // Cached unspent FOR(1) proof dedicated to pure single-variable Attack B (ballotFlip)
  const [unspentFlipFixture, setUnspentFlipFixture] = useState<{
    proposalId: bigint;
    proof: GeneratedVoteProof;
  } | null>(null);

  // Step 3 attack lab results
  const [attackResults, setAttackResults] = useState<Record<string, string>>(
    {}
  );

  // Step 4 settlement state
  const [step4Tx, setStep4Tx] = useState<string | null>(null);
  const [settledStatus, setSettledStatus] =
    useState<ProposalStatusLabel | null>(null);

  async function spawnSandboxProposalWithAutoFunding(
    kp: Keypair,
    title: string
  ): Promise<bigint> {
    const signer = createKeypairSigner(kp);
    const summary = await client.getTreasurySummary();
    if (summary.availableAmount < SANDBOX_GRANT_STROOPS) {
      await client.fundTreasury(signer, kp.publicKey(), AUTO_TOPUP_STROOPS);
    }
    const created = await client.createProposal(signer, {
      proposer: kp.publicKey(),
      title,
      description:
        "Autonomous 50 XLM SEP-41 escrow grant created for 1-click judge verification on Stellar Testnet.",
      recipient: kp.publicKey(),
      amountStroops: SANDBOX_GRANT_STROOPS,
      durationSecs: 7n * 24n * 3600n,
      quorum: 1,
      allowEarlyFinalize: true,
    });
    return created.returnValue;
  }

  async function runStep1Enroll(options?: {
    rethrow?: boolean;
  }): Promise<{ kp: Keypair; id: QuorumIdentity } | null> {
    setBusyStep("step1");
    setErrorMsg(null);
    try {
      const kp = await createEphemeralBurnerAccount();
      const id = await generateIdentity();
      const signer = createKeypairSigner(kp);
      const res = await client.registerCommitment(
        signer,
        kp.publicKey(),
        id.commitment
      );
      setSandboxKeypair(kp);
      setSandboxIdentity(id);
      setEnrolledLeafIdx(res.returnValue);
      setStep1Tx(res.txHash);
      // Reset all downstream state tied to previous identity
      setVoteProof(null);
      setVotedProposalId(null);
      setBurnerPub(null);
      setStep2Tx(null);
      setUnspentFlipFixture(null);
      setAttackResults({});
      setStep4Tx(null);
      setSettledStatus(null);
      await onRefresh();
      return { kp, id };
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      if (options?.rethrow) {
        throw err;
      }
      return null;
    } finally {
      setBusyStep(null);
    }
  }

  async function runStep2Vote(override?: {
    kp: Keypair;
    id: QuorumIdentity;
    proposalId?: bigint;
  }) {
    const activeId = override?.id ?? sandboxIdentity;
    const activeKp = override?.kp ?? sandboxKeypair;
    const pId = override?.proposalId ?? targetProposal?.id;
    if (!activeId || !activeKp) {
      setErrorMsg("Complete Step 1 first to enroll a sandbox ZK identity.");
      return;
    }
    if (!pId) {
      setErrorMsg(
        "No active proposal selected — click '+ Spawn Fresh 50 XLM Judge Proposal' first."
      );
      return;
    }

    setBusyStep("step2");
    setErrorMsg(null);
    try {
      const leaves = await client.getAllLeaves();
      const generated = await generateVoteProof({
        identity: activeId,
        leaves,
        contractId: client.contractId,
        networkPassphrase: client.networkPassphrase,
        domainId,
        proposalId: pId,
        voteChoice: VoteChoice.For,
        wasmSource: ZK_WASM_URL,
        zkeySource: ZK_ZKEY_URL,
      });

      const receipt = await client.castVoteViaEphemeralBurner({
        proposalId: pId,
        nullifierHash: generated.nullifierHash,
        voteChoice: VoteChoice.For,
        merkleRoot: generated.merkleRoot,
        proof: generated.proof,
      });

      setVoteProof(generated);
      setVotedProposalId(pId);
      setSelectedProposalId(pId.toString());
      setBurnerPub(receipt.burnerAddress);
      setStep2Tx(receipt.txHash);
      setAttackResults({});
      setSettledStatus(null);
      setStep4Tx(null);

      onProofGenerated({
        generated,
        txHash: receipt.txHash,
        burnerAddress: receipt.burnerAddress,
        memberAddress: activeKp.publicKey(),
        proposalId: pId,
      });
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyStep(null);
    }
  }

  async function handleOneClickAutonomousFlow() {
    setErrorMsg(null);
    try {
      const enrolled = await runStep1Enroll({ rethrow: true });
      if (!enrolled) return;
      const { kp, id } = enrolled;

      // Ensure we vote on an active proposal that reaches quorum in 1 vote
      const singleVoteReady = activeProposals.find(
        (p) =>
          p.allowEarlyFinalize &&
          p.forVotes + 1 >= p.quorum &&
          p.forVotes + 1 > p.againstVotes
      );
      let propId = singleVoteReady?.id;

      if (!propId) {
        setBusyStep("spawnProposal");
        propId = await spawnSandboxProposalWithAutoFunding(
          kp,
          "Live Judge Sandbox Verification Grant"
        );
        setSelectedProposalId(propId.toString());
        await onRefresh();
      }
      await runStep2Vote({ kp, id, proposalId: propId });
    } catch (err) {
      setBusyStep(null);
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleSpawnJudgeProposal() {
    setBusyStep("spawnProposal");
    setErrorMsg(null);
    try {
      const kp = sandboxKeypair ?? (await createEphemeralBurnerAccount());
      if (!sandboxKeypair) setSandboxKeypair(kp);
      const newId = await spawnSandboxProposalWithAutoFunding(
        kp,
        `Judge Live Grant Evaluation #${proposals.length + 1}`
      );
      setSelectedProposalId(newId.toString());
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyStep(null);
    }
  }

  /**
   * Obtains a genuine, unspent `FOR (1)` Groth16 proof on an active proposal where
   * `sandboxIdentity`'s nullifier has NOT been spent yet, so Attack B (`ballotFlip`)
   * modifies ONLY `voteChoice` (1 -> 0) with zero confounding changes to `nullifierHash`.
   */
  async function ensureUnspentBallotFlipFixture(
    kp: Keypair,
    id: QuorumIdentity
  ): Promise<{ proposalId: bigint; proof: GeneratedVoteProof }> {
    if (unspentFlipFixture) {
      const prop = proposals.find((p) => p.id === unspentFlipFixture.proposalId);
      if (prop && prop.status === "Active") {
        const spent = await client.hasNullifier(
          unspentFlipFixture.proposalId,
          unspentFlipFixture.proof.nullifierHash
        );
        if (!spent) {
          return unspentFlipFixture;
        }
      }
    }

    let candidateProposalId: bigint | null = null;
    for (const p of activeProposals) {
      if (p.id === votedProposalId) continue;
      const extNull = await computeExternalNullifier(domainId, p.id, {
        contractId: client.contractId,
        networkPassphrase: client.networkPassphrase,
      });
      const nullHash = await computeNullifierHash(id.nullifier, extNull);
      const spent = await client.hasNullifier(p.id, nullHash);
      if (!spent) {
        candidateProposalId = p.id;
        break;
      }
    }

    if (!candidateProposalId) {
      candidateProposalId = await spawnSandboxProposalWithAutoFunding(
        kp,
        "Adversarial Relayer Ballot-Flip Target Proposal"
      );
      await onRefresh();
    }

    const leaves = await client.getAllLeaves();
    const freshProof = await generateVoteProof({
      identity: id,
      leaves,
      contractId: client.contractId,
      networkPassphrase: client.networkPassphrase,
      domainId,
      proposalId: candidateProposalId,
      voteChoice: VoteChoice.For,
      wasmSource: ZK_WASM_URL,
      zkeySource: ZK_ZKEY_URL,
    });

    const fixture = { proposalId: candidateProposalId, proof: freshProof };
    setUnspentFlipFixture(fixture);
    return fixture;
  }

  async function runAttackSimulation(
    kind: "doubleVote" | "ballotFlip" | "scalarAlias"
  ) {
    if (!voteProof || !votedProposalId || !sandboxKeypair || !sandboxIdentity) {
      return;
    }
    setBusyStep(kind);
    try {
      const signer = createKeypairSigner(sandboxKeypair);
      if (kind === "doubleVote") {
        // If the judge already finalized votedProposalId in Step 4, report clearly or test against active state
        const votedProp = proposals.find((p) => p.id === votedProposalId);
        if (votedProp && votedProp.status !== "Active") {
          setAttackResults((prev) => ({
            ...prev,
            doubleVote: `Proposal #${votedProposalId.toString()} is already ${votedProp.status} (#16 ProposalAlreadyFinalized). Run Step 3 before Step 4 (or click ⚡ Run 1-Click) to test live #18 NullifierAlreadyUsed.`,
          }));
          return;
        }
        await client.castVoteWithSigner(signer, sandboxKeypair.publicKey(), {
          proposalId: votedProposalId,
          nullifierHash: voteProof.nullifierHash,
          voteChoice: VoteChoice.For,
          merkleRoot: voteProof.merkleRoot,
          proof: voteProof.proof,
        });
      } else if (kind === "ballotFlip") {
        // Pure single-variable test: genuine unspent FOR(1) proof + unspent nullifierHash,
        // with ONLY `voteChoice` tampered by the relayer from `1` (FOR) to `0` (AGAINST).
        const unspent = await ensureUnspentBallotFlipFixture(
          sandboxKeypair,
          sandboxIdentity
        );
        await client.castVoteWithSigner(signer, sandboxKeypair.publicKey(), {
          proposalId: unspent.proposalId,
          nullifierHash: unspent.proof.nullifierHash,
          voteChoice: VoteChoice.Against,
          merkleRoot: unspent.proof.merkleRoot,
          proof: unspent.proof.proof,
        });
      } else {
        const votedProp = proposals.find((p) => p.id === votedProposalId);
        if (votedProp && votedProp.status !== "Active") {
          setAttackResults((prev) => ({
            ...prev,
            scalarAlias: `Proposal #${votedProposalId.toString()} is already ${votedProp.status} (#16 ProposalAlreadyFinalized). Run Step 3 before Step 4 (or click ⚡ Run 1-Click) to test live #8 NonCanonicalFieldElement.`,
          }));
          return;
        }
        // Add BN254 Fr modulus `r` so `nullifier + r === nullifier (mod r)` in Fr arithmetic
        await client.castVoteWithSigner(signer, sandboxKeypair.publicKey(), {
          proposalId: votedProposalId,
          nullifierHash: voteProof.nullifierHash + BN254_FR_MODULUS,
          voteChoice: VoteChoice.For,
          merkleRoot: voteProof.merkleRoot,
          proof: voteProof.proof,
        });
      }
      setAttackResults((prev) => ({
        ...prev,
        [kind]: "Unexpectedly succeeded",
      }));
    } catch (err) {
      const msg =
        err instanceof QuorumZeroContractError
          ? `REJECTED ON-CHAIN: ${err.errorName} (Contract Error #${err.code})`
          : err instanceof Error
            ? err.message
            : String(err);
      setAttackResults((prev) => ({ ...prev, [kind]: msg }));
    } finally {
      setBusyStep(null);
    }
  }

  async function runStep4Finalize() {
    const pId = votedProposalId ?? targetProposal?.id;
    if (!pId) return;
    setBusyStep("step4");
    setErrorMsg(null);
    try {
      const kp = sandboxKeypair ?? (await createEphemeralBurnerAccount());
      if (!sandboxKeypair) setSandboxKeypair(kp);
      const signer = createKeypairSigner(kp);
      const res = await client.finalizeProposal(signer, kp.publicKey(), pId);
      setStep4Tx(res.txHash);
      setSettledStatus(res.returnValue);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyStep(null);
    }
  }

  const settleTargetId = votedProposalId ?? targetProposal?.id ?? null;
  const settleTargetProp = settleTargetId
    ? proposals.find((p) => p.id === settleTargetId) ?? null
    : null;

  return (
    <div className="card card-highlight">
      <div className="card-header">
        <div>
          <h3 className="card-title">
            1-Click Judge Live Testnet Sandbox & On-Chain Attack Lab
          </h3>
          <p className="card-desc">
            Zero wallet setup required. Executes real Friendbot funding, browser WASM Groth16 proving, zero-link burner voting, adversarial attack simulations, and SEP-41 XLM payouts live on Stellar Testnet (Protocol 30).
          </p>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            className="btn btn-sm"
            onClick={() => void handleSpawnJudgeProposal()}
            disabled={busyStep !== null}
          >
            {busyStep === "spawnProposal"
              ? "Creating Proposal..."
              : "+ Spawn Fresh 50 XLM Judge Proposal"}
          </button>
          <button
            className="btn btn-primary"
            onClick={() => void handleOneClickAutonomousFlow()}
            disabled={busyStep !== null}
          >
            {busyStep === "step1" ||
            busyStep === "step2" ||
            busyStep === "spawnProposal"
              ? "Executing Live ZK Pipeline..."
              : "⚡ Run 1-Click Live ZK Enrollment + Anonymous Vote"}
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="alert-banner alert-error">
          <span>{errorMsg}</span>
          <button className="btn btn-sm" onClick={() => setErrorMsg(null)}>
            Dismiss
          </button>
        </div>
      )}

      <div
        style={{
          marginBottom: 16,
          display: "flex",
          alignItems: "center",
          gap: 10,
          flexWrap: "wrap",
        }}
      >
        <span className="field-label" style={{ margin: 0 }}>
          Target Active Proposal:
        </span>
        {activeProposals.length > 0 ? (
          <select
            className="input"
            style={{ width: "auto", minWidth: 300 }}
            value={targetProposal?.id.toString() ?? ""}
            onChange={(e) => setSelectedProposalId(e.target.value)}
          >
            {activeProposals.map((p) => (
              <option key={p.id.toString()} value={p.id.toString()}>
                #{p.id.toString()} — {p.title} ({formatXlm(p.amount)}, Quorum{" "}
                {p.forVotes + p.againstVotes + p.abstainVotes}/{p.quorum})
              </option>
            ))}
          </select>
        ) : (
          <span style={{ fontSize: 13, color: "var(--accent-amber)" }}>
            All current proposals are settled — click &quot;+ Spawn Fresh 50 XLM Judge Proposal&quot; or &quot;⚡ Run 1-Click&quot; to create one automatically!
          </span>
        )}
      </div>

      <div className="steps-grid">
        {/* STEP 1 */}
        <div className={`step-box ${step1Tx ? "done" : ""}`}>
          <div>
            <div className="step-num">Step 1 · Soroban Poseidon Census</div>
            <h4>Enroll Anonymous ZK Member</h4>
            <p>
              Funds a fresh Testnet Member Wallet via Friendbot, computes{" "}
              <code>Poseidon(secret, nullifier)</code> in browser, and appends a leaf to the depth-12 on-chain Merkle tree.
            </p>
          </div>
          <div>
            {step1Tx && sandboxKeypair && (
              <div
                className="mono-box"
                style={{ marginBottom: 10, fontSize: 11.5 }}
              >
                <div>
                  Member:{" "}
                  <a
                    href={stellarExpertAccountUrl(sandboxKeypair.publicKey())}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {shortenAddress(sandboxKeypair.publicKey())} ↗
                  </a>{" "}
                  (Leaf #{enrolledLeafIdx})
                </div>
                <div>
                  Tx:{" "}
                  <a
                    href={stellarExpertTxUrl(step1Tx)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {shortenHex(step1Tx, 10, 8)} ↗
                  </a>
                </div>
              </div>
            )}
            <button
              className="btn btn-sm"
              style={{ width: "100%" }}
              onClick={() => void runStep1Enroll()}
              disabled={busyStep !== null}
            >
              {busyStep === "step1"
                ? "Funding & Enrolling on Testnet..."
                : step1Tx
                  ? "✓ Re-Enroll Fresh Sandbox Member"
                  : "1. Enroll ZK Identity On-Chain"}
            </button>
          </div>
        </div>

        {/* STEP 2 */}
        <div className={`step-box ${step2Tx ? "done" : ""}`}>
          <div>
            <div className="step-num">
              Step 2 · BN254 Groth16 + Zero-Link Burner
            </div>
            <h4>Prove in Browser & Cast Ballot</h4>
            <p>
              Generates a domain-bound Groth16 proof locally via{" "}
              <code>snarkjs</code> WASM, spawns an unrelated disposable burner account, and verifies via <code>bn254().pairing_check()</code>.
            </p>
          </div>
          <div>
            {step2Tx && voteProof && burnerPub && (
              <div
                className="mono-box"
                style={{ marginBottom: 10, fontSize: 11.5 }}
              >
                <div style={{ color: "#34d399" }}>
                  Proved in {voteProof.proveTimeMs} ms · Proposal #
                  {votedProposalId?.toString()}
                </div>
                <div>
                  Burner:{" "}
                  <a
                    href={stellarExpertAccountUrl(burnerPub)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {shortenAddress(burnerPub)} ↗
                  </a>
                </div>
                <div>
                  Tx:{" "}
                  <a
                    href={stellarExpertTxUrl(step2Tx)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {shortenHex(step2Tx, 10, 8)} ↗
                  </a>
                </div>
              </div>
            )}
            <button
              className="btn btn-primary btn-sm"
              style={{ width: "100%" }}
              onClick={() => void runStep2Vote()}
              disabled={busyStep !== null || !sandboxIdentity}
            >
              {busyStep === "step2"
                ? "Proving Groth16 & Relaying via Burner..."
                : "2. Prove & Cast Anonymous FOR Vote"}
            </button>
          </div>
        </div>
      </div>

      {/* STEP 3 — LIVE ATTACK LAB (Placed BEFORE Step 4 so judges test attacks while proposal is Active) */}
      <div style={{ marginTop: 18 }}>
        <div className="step-num">
          Step 3 · Adversarial On-Chain Security Lab (Run Before Finalizing Proposal)
        </div>
        <p className="card-desc" style={{ marginTop: 2 }}>
          {voteProof
            ? "Click any attack vector below to fire a real tampered invocation against QuorumZeroContract on Stellar Testnet and inspect the Soroban host rejection:"
            : "Complete Step 2 above to unlock live adversarial replay, relayer ballot-flip, and BN254 scalar-aliasing attack tests."}
        </p>

        <div className="attack-grid">
          <div className="attack-card">
            <div>
              <strong style={{ fontSize: 13.5 }}>
                Attack A: Double-Vote Replay
              </strong>
              <p className="card-desc" style={{ fontSize: 12.2 }}>
                Replays the valid Groth16 proof from a different wallet to test proposal-scoped nullifier double-spend defense (<code>#18</code>).
              </p>
            </div>
            {attackResults["doubleVote"] && (
              <div
                className="mono-box"
                style={{ color: "#fda4af", fontSize: 11.5 }}
              >
                {attackResults["doubleVote"]}
              </div>
            )}
            <button
              className="btn btn-danger btn-sm"
              disabled={!voteProof || busyStep !== null}
              onClick={() => void runAttackSimulation("doubleVote")}
            >
              {busyStep === "doubleVote"
                ? "Testing on Soroban RPC..."
                : "3A. Simulate Double-Vote Replay"}
            </button>
          </div>

          <div className="attack-card">
            <div>
              <strong style={{ fontSize: 13.5 }}>
                Attack B: Malicious Relayer Ballot Flip
              </strong>
              <p className="card-desc" style={{ fontSize: 12.2 }}>
                Uses an unspent valid <code>FOR (1)</code> proof &amp; unspent <code>nullifierHash</code>, changing <strong>only</strong> public input <code>voteChoice</code> to <code>AGAINST (0)</code> (<code>#21</code>).
              </p>
            </div>
            {attackResults["ballotFlip"] && (
              <div
                className="mono-box"
                style={{ color: "#fda4af", fontSize: 11.5 }}
              >
                {attackResults["ballotFlip"]}
              </div>
            )}
            <button
              className="btn btn-danger btn-sm"
              disabled={!voteProof || busyStep !== null}
              onClick={() => void runAttackSimulation("ballotFlip")}
            >
              {busyStep === "ballotFlip"
                ? "Proving Unspent Ballot & Flipping..."
                : "3B. Simulate Relayer Ballot Flip"}
            </button>
          </div>

          <div className="attack-card">
            <div>
              <strong style={{ fontSize: 13.5 }}>
                Attack C: Scalar Aliasing (`nullifier + r`)
              </strong>
              <p className="card-desc" style={{ fontSize: 12.2 }}>
                Submits <code>nullifierHash + BN254_FR_MODULUS</code> (distinct <code>U256</code> key, identical <code>mod r</code> scalar) to test canonical field enforcement (<code>#8</code>).
              </p>
            </div>
            {attackResults["scalarAlias"] && (
              <div
                className="mono-box"
                style={{ color: "#fda4af", fontSize: 11.5 }}
              >
                {attackResults["scalarAlias"]}
              </div>
            )}
            <button
              className="btn btn-danger btn-sm"
              disabled={!voteProof || busyStep !== null}
              onClick={() => void runAttackSimulation("scalarAlias")}
            >
              {busyStep === "scalarAlias"
                ? "Testing Canonical Guard..."
                : "3C. Simulate Scalar Aliasing (≥ r)"}
            </button>
          </div>
        </div>
      </div>

      {/* STEP 4 — SEP-41 GRANT SETTLEMENT */}
      <div className={`step-box ${step4Tx ? "done" : ""}`} style={{ marginTop: 18 }}>
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 14,
          }}
        >
          <div style={{ flex: "1 1 420px" }}>
            <div className="step-num">Step 4 · SEP-41 Grant Settlement</div>
            <h4>
              Finalize Proposal{" "}
              {settleTargetId ? `#${settleTargetId.toString()}` : ""} &amp;
              Disburse Escrowed XLM
            </h4>
            <p>
              Invokes permissionless <code>finalize_proposal</code>. Once quorum is met and <code>FOR &gt; AGAINST</code>, Soroban automatically transfers the escrowed XLM grant ({settleTargetProp ? formatXlm(settleTargetProp.amount) : "SEP-41"}) to the recipient.
            </p>
          </div>

          <div style={{ flex: "0 1 320px", minWidth: 260 }}>
            {step4Tx && settledStatus && (
              <div
                className="mono-box"
                style={{ marginBottom: 10, fontSize: 11.5 }}
              >
                <div
                  style={{
                    color:
                      settledStatus === "Executed"
                        ? "#34d399"
                        : settledStatus === "Claimable"
                          ? "#fbbf24"
                          : "#fb7185",
                  }}
                >
                  Outcome: {settledStatus}{" "}
                  {settledStatus === "Executed"
                    ? "(SEP-41 XLM Disbursed)"
                    : settledStatus === "Claimable"
                      ? "(Pull Payout Ready)"
                      : "(Escrow Released)"}
                </div>
                <div>
                  Tx:{" "}
                  <a
                    href={stellarExpertTxUrl(step4Tx)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {shortenHex(step4Tx, 10, 8)} ↗
                  </a>
                </div>
              </div>
            )}
            <button
              className="btn btn-primary btn-sm"
              style={{ width: "100%" }}
              onClick={() => void runStep4Finalize()}
              disabled={
                busyStep !== null ||
                !settleTargetProp ||
                settleTargetProp.status !== "Active"
              }
            >
              {busyStep === "step4"
                ? "Settling Grant on Stellar Testnet..."
                : settleTargetProp && settleTargetProp.status !== "Active"
                  ? `✓ Proposal #${settleTargetProp.id.toString()} Settled (${settleTargetProp.status})`
                  : "4. Settle Proposal & Execute Grant"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
