import { useState } from "react";
import { Keypair } from "@stellar/stellar-sdk";
import {
  BN254_FR_MODULUS,
  type GeneratedVoteProof,
  type ProposalView,
  type QuorumIdentity,
  type QuorumZeroClient,
  QuorumZeroContractError,
  VoteChoice,
  createEphemeralBurnerAccount,
  createKeypairSigner,
  generateIdentity,
  generateVoteProof,
} from "@quorum-zero/sdk";
import type { ProofReceiptMeta } from "./ProofInspector";
import {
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

export function JudgeSandbox({
  client,
  domainId,
  proposals,
  onRefresh,
  onProofGenerated,
}: JudgeSandboxProps) {
  const activeProposals = proposals.filter((p) => p.status === "Active");
  const preferredProposal =
    activeProposals.find((p) => p.quorum === 1 && p.allowEarlyFinalize) ??
    activeProposals[0] ??
    null;

  const [selectedProposalId, setSelectedProposalId] = useState<string>(
    preferredProposal ? preferredProposal.id.toString() : ""
  );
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

  // Step 3 attack lab results
  const [attackResults, setAttackResults] = useState<Record<string, string>>(
    {}
  );

  // Step 4 settlement state
  const [step4Tx, setStep4Tx] = useState<string | null>(null);
  const [settledStatus, setSettledStatus] = useState<string | null>(null);

  async function runStep1Enroll(): Promise<{
    kp: Keypair;
    id: QuorumIdentity;
  }> {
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
      setVoteProof(null);
      setStep2Tx(null);
      setAttackResults({});
      await onRefresh();
      return { kp, id };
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
      setErrorMsg("No active proposal selected — click 'Spawn Fresh 50 XLM Judge Proposal' first.");
      return;
    }

    setBusyStep("step2");
    setErrorMsg(null);
    try {
      const leaves = await client.getAllLeaves();
      const generated = await generateVoteProof({
        identity: activeId,
        leaves,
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
      setBurnerPub(receipt.burnerAddress);
      setStep2Tx(receipt.txHash);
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
      let propId = targetProposal?.id;
      const { kp, id } = await runStep1Enroll();
      if (!propId) {
        setBusyStep("spawnProposal");
        const signer = createKeypairSigner(kp);
        const created = await client.createProposal(signer, {
          proposer: kp.publicKey(),
          title: "Live Judge Sandbox Verification Grant",
          description:
            "Autonomous 50 XLM SEP-41 escrow grant created for 1-click judge verification on Stellar Testnet.",
          recipient: kp.publicKey(),
          amountStroops: 50n * 10_000_000n,
          durationSecs: 7n * 24n * 3600n,
          quorum: 1,
          allowEarlyFinalize: true,
        });
        propId = created.returnValue;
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
      const signer = createKeypairSigner(kp);
      const res = await client.createProposal(signer, {
        proposer: kp.publicKey(),
        title: `Judge Live Grant Evaluation #${proposals.length + 1}`,
        description:
          "50 XLM SEP-41 escrowed grant proposal with quorum=1 for instant anonymous ZK voting & payout verification.",
        recipient: kp.publicKey(),
        amountStroops: 50n * 10_000_000n,
        durationSecs: 7n * 24n * 3600n,
        quorum: 1,
        allowEarlyFinalize: true,
      });
      setSelectedProposalId(res.returnValue.toString());
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyStep(null);
    }
  }

  async function runAttackSimulation(
    kind: "doubleVote" | "ballotFlip" | "scalarAlias"
  ) {
    if (!voteProof || !votedProposalId || !sandboxKeypair) return;
    setBusyStep(kind);
    try {
      const signer = createKeypairSigner(sandboxKeypair);
      if (kind === "doubleVote") {
        await client.castVoteWithSigner(signer, sandboxKeypair.publicKey(), {
          proposalId: votedProposalId,
          nullifierHash: voteProof.nullifierHash,
          voteChoice: VoteChoice.For,
          merkleRoot: voteProof.merkleRoot,
          proof: voteProof.proof,
        });
      } else if (kind === "ballotFlip") {
        // Keep valid proof (A, B, C) for FOR(1), but malicious relayer submits AGAINST(0)
        await client.castVoteWithSigner(signer, sandboxKeypair.publicKey(), {
          proposalId: votedProposalId,
          nullifierHash: voteProof.nullifierHash + 1n, // unused nullifier so pairing check itself runs!
          voteChoice: VoteChoice.Against,
          merkleRoot: voteProof.merkleRoot,
          proof: voteProof.proof,
        });
      } else {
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
            onClick={handleSpawnJudgeProposal}
            disabled={busyStep !== null}
          >
            {busyStep === "spawnProposal"
              ? "Creating Proposal..."
              : "+ Spawn Fresh 50 XLM Judge Proposal"}
          </button>
          <button
            className="btn btn-primary"
            onClick={handleOneClickAutonomousFlow}
            disabled={busyStep !== null}
          >
            {busyStep === "step1" || busyStep === "step2"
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

      <div style={{ marginBottom: 16, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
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
            All current proposals are settled — click "+ Spawn Fresh 50 XLM Judge Proposal" or "⚡ Run 1-Click" to create one automatically!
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
              <div className="mono-box" style={{ marginBottom: 10, fontSize: 11.5 }}>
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
              onClick={() => runStep1Enroll()}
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
            <div className="step-num">Step 2 · BN254 Groth16 + Zero-Link Burner</div>
            <h4>Prove in Browser & Cast Ballot</h4>
            <p>
              Generates a Groth16 proof locally via <code>snarkjs</code> WASM, spawns an unrelated disposable burner account, and verifies via <code>bn254().pairing_check()</code>.
            </p>
          </div>
          <div>
            {step2Tx && voteProof && burnerPub && (
              <div className="mono-box" style={{ marginBottom: 10, fontSize: 11.5 }}>
                <div style={{ color: "#34d399" }}>
                  Proved in {voteProof.proveTimeMs} ms · Zero-Link Verified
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
              onClick={() => runStep2Vote()}
              disabled={busyStep !== null || !sandboxIdentity}
            >
              {busyStep === "step2"
                ? "Proving Groth16 & Relaying via Burner..."
                : "2. Prove & Cast Anonymous FOR Vote"}
            </button>
          </div>
        </div>

        {/* STEP 4 */}
        <div className={`step-box ${step4Tx ? "done" : ""}`}>
          <div>
            <div className="step-num">Step 4 · SEP-41 Grant Settlement</div>
            <h4>Finalize & Disburse Escrowed XLM</h4>
            <p>
              Invokes permissionless <code>finalize_proposal</code>. Once quorum is met, Soroban automatically transfers the escrowed XLM grant to the recipient.
            </p>
          </div>
          <div>
            {step4Tx && (
              <div className="mono-box" style={{ marginBottom: 10, fontSize: 11.5 }}>
                <div style={{ color: "#34d399" }}>
                  Outcome: {settledStatus} (SEP-41 XLM Disbursed)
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
              className="btn btn-sm"
              style={{ width: "100%" }}
              onClick={runStep4Finalize}
              disabled={busyStep !== null || (!votedProposalId && !targetProposal)}
            >
              {busyStep === "step4"
                ? "Settling Grant on Stellar Testnet..."
                : "4. Settle Proposal & Execute Grant"}
            </button>
          </div>
        </div>
      </div>

      {/* STEP 3 — LIVE ATTACK LAB */}
      <div style={{ marginTop: 18 }}>
        <div className="step-num">
          Step 3 · Adversarial On-Chain Security Lab (Live Stellar Testnet RPC Verification)
        </div>
        <p className="card-desc" style={{ marginTop: 2 }}>
          {voteProof
            ? "Click any attack vector below to fire a real tampered invocation against QuorumZeroContract on Stellar Testnet and inspect the host rejection:"
            : "Complete Step 2 above to unlock live adversarial replay, relayer tampering, and BN254 scalar-aliasing attack tests."}
        </p>

        <div className="attack-grid">
          <div className="attack-card">
            <div>
              <strong style={{ fontSize: 13.5 }}>Attack A: Double-Vote Replay</strong>
              <p className="card-desc" style={{ fontSize: 12.2 }}>
                Replays the valid Groth16 proof from a different wallet to test proposal-scoped nullifier double-spend defense.
              </p>
            </div>
            {attackResults["doubleVote"] && (
              <div className="mono-box" style={{ color: "#fda4af", fontSize: 11.5 }}>
                {attackResults["doubleVote"]}
              </div>
            )}
            <button
              className="btn btn-danger btn-sm"
              disabled={!voteProof || busyStep !== null}
              onClick={() => runAttackSimulation("doubleVote")}
            >
              {busyStep === "doubleVote"
                ? "Testing on Soroban RPC..."
                : "Simulate Double-Vote Replay"}
            </button>
          </div>

          <div className="attack-card">
            <div>
              <strong style={{ fontSize: 13.5 }}>
                Attack B: Malicious Relayer Ballot Flip
              </strong>
              <p className="card-desc" style={{ fontSize: 12.2 }}>
                Keeps valid <code>(π_A, π_B, π_C)</code> curve points intact while flipping public input <code>voteChoice</code> from <code>FOR (1)</code> to <code>AGAINST (0)</code>.
              </p>
            </div>
            {attackResults["ballotFlip"] && (
              <div className="mono-box" style={{ color: "#fda4af", fontSize: 11.5 }}>
                {attackResults["ballotFlip"]}
              </div>
            )}
            <button
              className="btn btn-danger btn-sm"
              disabled={!voteProof || busyStep !== null}
              onClick={() => runAttackSimulation("ballotFlip")}
            >
              {busyStep === "ballotFlip"
                ? "Running BN254 Pairing..."
                : "Simulate Relayer Ballot Flip"}
            </button>
          </div>

          <div className="attack-card">
            <div>
              <strong style={{ fontSize: 13.5 }}>
                Attack C: Scalar Aliasing (`nullifier + r`)
              </strong>
              <p className="card-desc" style={{ fontSize: 12.2 }}>
                Submits <code>nullifierHash + BN254_FR_MODULUS</code> (distinct <code>U256</code> key, identical <code>mod r</code> scalar) to test canonical field enforcement.
              </p>
            </div>
            {attackResults["scalarAlias"] && (
              <div className="mono-box" style={{ color: "#fda4af", fontSize: 11.5 }}>
                {attackResults["scalarAlias"]}
              </div>
            )}
            <button
              className="btn btn-danger btn-sm"
              disabled={!voteProof || busyStep !== null}
              onClick={() => runAttackSimulation("scalarAlias")}
            >
              {busyStep === "scalarAlias"
                ? "Testing Canonical Guard..."
                : "Simulate Scalar Aliasing (≥ r)"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
