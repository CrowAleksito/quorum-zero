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
import {
  IconAlert,
  IconArrowUpRight,
  IconBolt,
  IconCheck,
  IconPlus,
  IconShield,
} from "./Icons";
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
      setErrorMsg("Complete Step 01 first to enroll a sandbox ZK identity.");
      return;
    }
    if (!pId) {
      setErrorMsg(
        "No active proposal selected — click 'Spawn 50 XLM Judge Proposal' first."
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
        const votedProp = proposals.find((p) => p.id === votedProposalId);
        if (votedProp && votedProp.status !== "Active") {
          setAttackResults((prev) => ({
            ...prev,
            doubleVote: `Proposal #${votedProposalId.toString()} is already ${votedProp.status} (#16 ProposalAlreadyFinalized). Run Step 03 before Step 04 (or run 1-Click) to test live #18 NullifierAlreadyUsed.`,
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
            scalarAlias: `Proposal #${votedProposalId.toString()} is already ${votedProp.status} (#16 ProposalAlreadyFinalized). Run Step 03 before Step 04 (or run 1-Click) to test live #8 NonCanonicalFieldElement.`,
          }));
          return;
        }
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
          ? `REJECTED ON-CHAIN · ${err.errorName} (Error #${err.code})`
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
  const anyAttackVerified = Object.keys(attackResults).length > 0;

  return (
    <div className="card card-featured">
      <div className="card-header">
        <div>
          <div className="section-eyebrow">
            Zero-Setup Interactive Verification
          </div>
          <h3 className="card-title">
            1-Click Judge Testnet Sandbox &amp; Adversarial Red-Team Lab
          </h3>
          <p className="card-desc">
            No wallet extension required. Executes real Friendbot funding,
            Poseidon Merkle enrollment, client-side WASM Groth16 proving,
            zero-link burner voting, live exploit simulations, and automatic
            SEP-41 XLM grant payouts on Stellar Testnet.
          </p>
        </div>

        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <button
            className="btn"
            onClick={() => void handleSpawnJudgeProposal()}
            disabled={busyStep !== null}
          >
            <IconPlus />
            {busyStep === "spawnProposal"
              ? "Locking 50 XLM Escrow..."
              : "Spawn 50 XLM Judge Proposal"}
          </button>
          <button
            className="btn btn-stellar"
            onClick={() => void handleOneClickAutonomousFlow()}
            disabled={busyStep !== null}
          >
            <IconBolt />
            {busyStep === "step1" ||
            busyStep === "step2" ||
            busyStep === "spawnProposal"
              ? "Running Live ZK Pipeline..."
              : "Run 1-Click ZK Enrollment + Anonymous Vote"}
          </button>
        </div>
      </div>

      {/* Live 4-Stage Pipeline Status Ribbon */}
      <div className="pipeline-ribbon" aria-label="Execution progress">
        <div
          className={`pipeline-pill ${
            busyStep === "step1"
              ? "active-run"
              : step1Tx
                ? "complete"
                : "ready"
          }`}
        >
          <span className="pipeline-pill-num">
            {step1Tx ? <IconCheck size={12} /> : "01"}
          </span>
          <span>Poseidon Member Census</span>
        </div>

        <div
          className={`pipeline-pill ${
            busyStep === "step2"
              ? "active-run"
              : step2Tx
                ? "complete"
                : step1Tx
                  ? "ready"
                  : ""
          }`}
        >
          <span className="pipeline-pill-num">
            {step2Tx ? <IconCheck size={12} /> : "02"}
          </span>
          <span>Groth16 Burner Ballot</span>
        </div>

        <div
          className={`pipeline-pill ${
            busyStep === "doubleVote" ||
            busyStep === "ballotFlip" ||
            busyStep === "scalarAlias"
              ? "active-run"
              : anyAttackVerified
                ? "complete"
                : step2Tx
                  ? "ready"
                  : ""
          }`}
        >
          <span className="pipeline-pill-num">
            {anyAttackVerified ? <IconCheck size={12} /> : "03"}
          </span>
          <span>Red-Team Exploit Lab</span>
        </div>

        <div
          className={`pipeline-pill ${
            busyStep === "step4"
              ? "active-run"
              : step4Tx
                ? "complete"
                : step2Tx
                  ? "ready"
                  : ""
          }`}
        >
          <span className="pipeline-pill-num">
            {step4Tx ? <IconCheck size={12} /> : "04"}
          </span>
          <span>SEP-41 Grant Payout</span>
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

      <div className="selector-bar">
        <span className="field-label" style={{ margin: 0 }}>
          Active Ballot Target
        </span>
        {activeProposals.length > 0 ? (
          <select
            className="input mono"
            style={{ width: "auto", minWidth: 320, flex: "1 1 320px", maxWidth: 640 }}
            value={targetProposal?.id.toString() ?? ""}
            onChange={(e) => setSelectedProposalId(e.target.value)}
          >
            {activeProposals.map((p) => (
              <option key={p.id.toString()} value={p.id.toString()}>
                #{p.id.toString()} · {p.title} ({formatXlm(p.amount)} · Quorum{" "}
                {p.forVotes + p.againstVotes + p.abstainVotes}/{p.quorum})
              </option>
            ))}
          </select>
        ) : (
          <span style={{ fontSize: 13, color: "var(--status-amber)" }}>
            All proposals settled — click &quot;Spawn 50 XLM Judge Proposal&quot; or &quot;Run 1-Click&quot; to create a fresh escrowed grant automatically.
          </span>
        )}
      </div>

      <div className="steps-grid-2">
        {/* STEP 01 */}
        <div className={`step-box ${step1Tx ? "done" : ""}`}>
          <div>
            <div className="step-tag-row">
              <span className="step-num">Stage 01 · Soroban Poseidon(2)</span>
              {step1Tx && <span className="badge badge-executed">Enrolled</span>}
            </div>
            <h4>Enroll Anonymous ZK Member</h4>
            <p>
              Funds a fresh Testnet Member Account via Friendbot, derives{" "}
              <code>Poseidon(secret, nullifier)</code> in browser, and appends a
              leaf to the on-chain depth-12 Merkle census.
            </p>
          </div>
          <div>
            {step1Tx && sandboxKeypair && (
              <div className="mono-box" style={{ marginBottom: 12 }}>
                <div className="mono-kv">
                  <span>Member Wallet</span>
                  <a
                    className="ext-link"
                    href={stellarExpertAccountUrl(sandboxKeypair.publicKey())}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {shortenAddress(sandboxKeypair.publicKey())}
                    <IconArrowUpRight size={11} />
                  </a>
                </div>
                <div className="mono-kv">
                  <span>Census Leaf</span>
                  <strong style={{ color: "var(--text-primary)" }}>
                    #{enrolledLeafIdx}
                  </strong>
                </div>
                <div className="mono-kv">
                  <span>Ledger Tx</span>
                  <a
                    className="ext-link"
                    href={stellarExpertTxUrl(step1Tx)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {shortenHex(step1Tx, 10, 8)}
                    <IconArrowUpRight size={11} />
                  </a>
                </div>
              </div>
            )}
            <button
              className="btn"
              style={{ width: "100%" }}
              onClick={() => void runStep1Enroll()}
              disabled={busyStep !== null}
            >
              {busyStep === "step1"
                ? "Funding & Enrolling on Testnet..."
                : step1Tx
                  ? "Re-Enroll Fresh Sandbox Member"
                  : "01. Enroll ZK Identity On-Chain"}
            </button>
          </div>
        </div>

        {/* STEP 02 */}
        <div className={`step-box ${step2Tx ? "done" : ""}`}>
          <div>
            <div className="step-tag-row">
              <span className="step-num">Stage 02 · BN254 Groth16 Relay</span>
              {step2Tx && voteProof && (
                <span className="badge badge-lilac">
                  {voteProof.proveTimeMs} ms WASM
                </span>
              )}
            </div>
            <h4>Prove in Browser &amp; Relay Ballot</h4>
            <p>
              Computes a domain-bound Groth16 proof in WebAssembly, spawns an
              unrelated disposable burner account, and verifies on-chain via{" "}
              <code>bn254().pairing_check()</code>.
            </p>
          </div>
          <div>
            {step2Tx && voteProof && burnerPub && (
              <div className="mono-box" style={{ marginBottom: 12 }}>
                <div className="mono-kv">
                  <span>Ballot Target</span>
                  <strong style={{ color: "var(--status-emerald)" }}>
                    Proposal #{votedProposalId?.toString()} · FOR (1)
                  </strong>
                </div>
                <div className="mono-kv">
                  <span>Zero-Link Burner</span>
                  <a
                    className="ext-link"
                    href={stellarExpertAccountUrl(burnerPub)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {shortenAddress(burnerPub)}
                    <IconArrowUpRight size={11} />
                  </a>
                </div>
                <div className="mono-kv">
                  <span>Pairing Tx</span>
                  <a
                    className="ext-link"
                    href={stellarExpertTxUrl(step2Tx)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {shortenHex(step2Tx, 10, 8)}
                    <IconArrowUpRight size={11} />
                  </a>
                </div>
              </div>
            )}
            <button
              className="btn btn-soroban"
              style={{ width: "100%" }}
              onClick={() => void runStep2Vote()}
              disabled={busyStep !== null || !sandboxIdentity}
            >
              {busyStep === "step2"
                ? "Proving Groth16 & Relaying via Burner..."
                : "02. Prove & Cast Anonymous FOR Vote"}
            </button>
          </div>
        </div>
      </div>

      {/* STEP 03 — ADVERSARIAL RED-TEAM LAB */}
      <div className="redteam-shell">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 10,
          }}
        >
          <div>
            <div className="step-num" style={{ color: "var(--status-crimson)" }}>
              Stage 03 · Adversarial On-Chain Security Console (Run Before
              Finalizing Proposal)
            </div>
            <p className="card-desc" style={{ marginTop: 4 }}>
              {voteProof
                ? "Fire live tampered transactions against QuorumZeroContract on Stellar Testnet to verify cryptographic host rejections:"
                : "Complete Stage 02 above to unlock live double-vote replay, malicious relayer ballot-flip, and BN254 scalar-aliasing exploit tests."}
            </p>
          </div>
          <span className="badge badge-defeated">
            <IconShield size={12} />3 Cryptographic Invariants
          </span>
        </div>

        <div className="attack-grid">
          <div
            className={`attack-card ${attackResults["doubleVote"] ? "rejected" : ""}`}
          >
            <div>
              <div className="attack-vector-kicker">
                <span>Vector 3A · Nullifier Guard</span>
                <span>Expected #18</span>
              </div>
              <strong style={{ fontSize: 14 }}>Double-Vote Replay</strong>
              <p className="card-desc" style={{ fontSize: 12.5 }}>
                Replays the valid Groth16 proof from a second wallet to test
                proposal-scoped nullifier double-spend rejection.
              </p>
            </div>
            {attackResults["doubleVote"] && (
              <div className="rejection-readout">
                {attackResults["doubleVote"]}
              </div>
            )}
            <button
              className="btn btn-danger btn-sm"
              disabled={!voteProof || busyStep !== null}
              onClick={() => void runAttackSimulation("doubleVote")}
            >
              <IconAlert size={13} />
              {busyStep === "doubleVote"
                ? "Simulating Exploit on Soroban..."
                : "Simulate Double-Vote Replay"}
            </button>
          </div>

          <div
            className={`attack-card ${attackResults["ballotFlip"] ? "rejected" : ""}`}
          >
            <div>
              <div className="attack-vector-kicker">
                <span>Vector 3B · IC[4] Pairing Binding</span>
                <span>Expected #21</span>
              </div>
              <strong style={{ fontSize: 14 }}>
                Malicious Relayer Ballot Flip
              </strong>
              <p className="card-desc" style={{ fontSize: 12.5 }}>
                Uses an unspent valid <code>FOR (1)</code> proof &amp; unspent{" "}
                <code>nullifierHash</code>, flipping <strong>only</strong>{" "}
                <code>voteChoice</code> to <code>AGAINST (0)</code>.
              </p>
            </div>
            {attackResults["ballotFlip"] && (
              <div className="rejection-readout">
                {attackResults["ballotFlip"]}
              </div>
            )}
            <button
              className="btn btn-danger btn-sm"
              disabled={!voteProof || busyStep !== null}
              onClick={() => void runAttackSimulation("ballotFlip")}
            >
              <IconAlert size={13} />
              {busyStep === "ballotFlip"
                ? "Proving Unspent Ballot & Tampering..."
                : "Simulate Relayer Ballot Flip"}
            </button>
          </div>

          <div
            className={`attack-card ${attackResults["scalarAlias"] ? "rejected" : ""}`}
          >
            <div>
              <div className="attack-vector-kicker">
                <span>Vector 3C · Canonical Fr &lt; r</span>
                <span>Expected #8</span>
              </div>
              <strong style={{ fontSize: 14 }}>
                Scalar Aliasing (`nullifier + r`)
              </strong>
              <p className="card-desc" style={{ fontSize: 12.5 }}>
                Submits <code>nullifierHash + BN254_FR_MODULUS</code> (distinct{" "}
                <code>U256</code> key, identical <code>mod r</code> field
                element).
              </p>
            </div>
            {attackResults["scalarAlias"] && (
              <div className="rejection-readout">
                {attackResults["scalarAlias"]}
              </div>
            )}
            <button
              className="btn btn-danger btn-sm"
              disabled={!voteProof || busyStep !== null}
              onClick={() => void runAttackSimulation("scalarAlias")}
            >
              <IconAlert size={13} />
              {busyStep === "scalarAlias"
                ? "Testing Canonical Field Guard..."
                : "Simulate Scalar Aliasing (≥ r)"}
            </button>
          </div>
        </div>
      </div>

      {/* STEP 04 — SEP-41 GRANT SETTLEMENT */}
      <div
        className={`step-box ${step4Tx ? "done" : ""}`}
        style={{ marginTop: 16 }}
      >
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 16,
          }}
        >
          <div style={{ flex: "1 1 420px" }}>
            <div className="step-num">Stage 04 · SEP-41 Treasury Execution</div>
            <h4>
              Settle Proposal{" "}
              {settleTargetId ? `#${settleTargetId.toString()}` : ""} &amp;
              Disburse Escrowed XLM
            </h4>
            <p>
              Calls permissionless <code>finalize_proposal</code>. Once quorum
              is reached and <code>FOR &gt; AGAINST</code>, Soroban
              automatically transfers{" "}
              <strong>
                {settleTargetProp
                  ? formatXlm(settleTargetProp.amount)
                  : "the escrowed SEP-41 grant"}
              </strong>{" "}
              from contract custody to the recipient.
            </p>
          </div>

          <div style={{ flex: "0 1 340px", minWidth: 270 }}>
            {step4Tx && settledStatus && (
              <div className="mono-box" style={{ marginBottom: 10 }}>
                <div className="mono-kv">
                  <span>Status</span>
                  <strong
                    style={{
                      color:
                        settledStatus === "Executed"
                          ? "var(--status-emerald)"
                          : settledStatus === "Claimable"
                            ? "var(--status-amber)"
                            : "var(--status-crimson)",
                    }}
                  >
                    {settledStatus}
                  </strong>
                </div>
                <div className="mono-kv">
                  <span>Payout Tx</span>
                  <a
                    className="ext-link"
                    href={stellarExpertTxUrl(step4Tx)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {shortenHex(step4Tx, 10, 8)}
                    <IconArrowUpRight size={11} />
                  </a>
                </div>
              </div>
            )}
            <button
              className="btn btn-stellar"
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
                  ? `Proposal #${settleTargetProp.id.toString()} Settled (${settleTargetProp.status})`
                  : "04. Settle Proposal & Execute SEP-41 Grant"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
