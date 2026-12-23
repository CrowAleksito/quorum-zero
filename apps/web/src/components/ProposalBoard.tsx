import { useState } from "react";
import {
  type ProposalView,
  type QuorumIdentity,
  type QuorumZeroClient,
  type TxSigner,
  VoteChoice,
  type VoteChoiceValue,
  createEphemeralBurnerAccount,
  createKeypairSigner,
  generateVoteProof,
} from "@quorum-zero/sdk";
import type { ProofReceiptMeta } from "./ProofInspector";
import {
  bigintToShortHex,
  formatXlm,
  shortenAddress,
  shortenHex,
  stellarExpertAccountUrl,
  stellarExpertTxUrl,
  xlmToStroops,
} from "../utils/format";

interface ProposalBoardProps {
  client: QuorumZeroClient;
  domainId: bigint;
  proposals: readonly ProposalView[];
  leaves: readonly bigint[];
  identity: QuorumIdentity | null;
  walletAddress: string | null;
  walletSigner: TxSigner | null;
  onEnsureWallet: () => Promise<{ address: string; signer: TxSigner }>;
  onRefresh: () => Promise<void>;
  onProofGenerated: (meta: ProofReceiptMeta) => void;
}

const ZK_WASM_URL = `${import.meta.env.BASE_URL}zk/quorum_vote.wasm`;
const ZK_ZKEY_URL = `${import.meta.env.BASE_URL}zk/quorum_vote_final.zkey`;

export function ProposalBoard({
  client,
  domainId,
  proposals,
  leaves,
  identity,
  walletAddress,
  walletSigner,
  onEnsureWallet,
  onRefresh,
  onProofGenerated,
}: ProposalBoardProps) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [recipient, setRecipient] = useState("");
  const [amountXlm, setAmountXlm] = useState("100");
  const [quorum, setQuorum] = useState("1");
  const [fundXlm, setFundXlm] = useState("250");
  const [showCreate, setShowCreate] = useState(false);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
    txHash?: string;
  } | null>(null);

  const isIdentityEnrolled =
    identity !== null && leaves.some((l) => l === identity.commitment);

  async function handleCreateProposal(e: React.FormEvent) {
    e.preventDefault();
    setBusyAction("create");
    setFeedback(null);
    try {
      const active =
        walletAddress && walletSigner
          ? { address: walletAddress, signer: walletSigner }
          : await onEnsureWallet();
      const targetRecipient = recipient.trim() || active.address;
      const stroops = xlmToStroops(amountXlm);
      const q = Math.max(1, Number.parseInt(quorum, 10) || 1);

      const res = await client.createProposal(active.signer, {
        proposer: active.address,
        title: title.trim(),
        description: description.trim() || "Escrowed SEP-41 DAO grant proposal",
        recipient: targetRecipient,
        amountStroops: stroops,
        durationSecs: 14n * 24n * 3600n,
        quorum: q,
        allowEarlyFinalize: true,
      });

      setTitle("");
      setDescription("");
      setShowCreate(false);
      setFeedback({
        type: "success",
        text: `Proposal #${res.returnValue.toString()} created & ${amountXlm} XLM locked in escrow!`,
        txHash: res.txHash,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleTopUpTreasury() {
    setBusyAction("fund");
    setFeedback(null);
    try {
      const active =
        walletAddress && walletSigner
          ? { address: walletAddress, signer: walletSigner }
          : await onEnsureWallet();
      const stroops = xlmToStroops(fundXlm);
      const res = await client.fundTreasury(
        active.signer,
        active.address,
        stroops
      );
      setFeedback({
        type: "success",
        text: `Funded DAO treasury with +${fundXlm} XLM!`,
        txHash: res.txHash,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleAnonymousVote(
    proposalId: bigint,
    choice: VoteChoiceValue
  ) {
    if (!identity || !isIdentityEnrolled) {
      setFeedback({
        type: "error",
        text: "Enroll your local ZK Identity in the Identity Vault above (or use the 1-Click Judge Sandbox tab) before casting a ballot.",
      });
      return;
    }
    const actionKey = `vote-${proposalId.toString()}-${choice}`;
    setBusyAction(actionKey);
    setFeedback(null);
    try {
      const currentLeaves = await client.getAllLeaves();
      const generated = await generateVoteProof({
        identity,
        leaves: currentLeaves,
        domainId,
        proposalId,
        voteChoice: choice,
        wasmSource: ZK_WASM_URL,
        zkeySource: ZK_ZKEY_URL,
      });
      const receipt = await client.castVoteViaEphemeralBurner({
        proposalId,
        nullifierHash: generated.nullifierHash,
        voteChoice: choice,
        merkleRoot: generated.merkleRoot,
        proof: generated.proof,
      });

      onProofGenerated({
        generated,
        txHash: receipt.txHash,
        burnerAddress: receipt.burnerAddress,
        memberAddress: walletAddress ?? undefined,
        proposalId,
      });

      setFeedback({
        type: "success",
        text: `Anonymous Groth16 ballot (${generated.proveTimeMs} ms) verified on-chain via zero-link burner ${shortenAddress(receipt.burnerAddress)}!`,
        txHash: receipt.txHash,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleFinalize(proposalId: bigint) {
    const actionKey = `fin-${proposalId.toString()}`;
    setBusyAction(actionKey);
    setFeedback(null);
    try {
      const active =
        walletAddress && walletSigner
          ? { address: walletAddress, signer: walletSigner }
          : await (async () => {
              const kp = await createEphemeralBurnerAccount();
              return { address: kp.publicKey(), signer: createKeypairSigner(kp) };
            })();

      const res = await client.finalizeProposal(
        active.signer,
        active.address,
        proposalId
      );
      setFeedback({
        type: "success",
        text: `Proposal #${proposalId.toString()} settled as ${res.returnValue}!`,
        txHash: res.txHash,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <div>
      <div className="card">
        <div className="card-header" style={{ marginBottom: showCreate ? 16 : 0 }}>
          <div>
            <h3 className="card-title">SEP-41 Escrowed Grant Proposals</h3>
            <p className="card-desc">
              Proposals reserve 1:1 SEP-41 funds on creation and disburse automatically upon anonymous ZK quorum approval.
            </p>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <input
              className="input mono"
              style={{ width: 95 }}
              value={fundXlm}
              onChange={(e) => setFundXlm(e.target.value)}
              aria-label="XLM amount to fund treasury"
            />
            <button
              className="btn btn-sm"
              onClick={handleTopUpTreasury}
              disabled={busyAction !== null}
            >
              {busyAction === "fund" ? "Funding..." : "+ Top Up Treasury (XLM)"}
            </button>
            <button
              className="btn btn-primary btn-sm"
              onClick={() => setShowCreate((v) => !v)}
            >
              {showCreate ? "Close Form" : "+ New Grant Proposal"}
            </button>
          </div>
        </div>

        {showCreate && (
          <form className="form-grid" onSubmit={handleCreateProposal}>
            <div className="grid-2">
              <div>
                <label className="field-label">Proposal Title</label>
                <input
                  className="input"
                  required
                  placeholder="e.g. Soroban ZK Light-Client Research Grant"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">
                  Grant Recipient Address (leave blank to use your wallet)
                </label>
                <input
                  className="input mono"
                  placeholder="G..."
                  value={recipient}
                  onChange={(e) => setRecipient(e.target.value)}
                />
              </div>
            </div>

            <div className="grid-2">
              <div>
                <label className="field-label">Grant Escrow Amount (XLM)</label>
                <input
                  className="input mono"
                  required
                  value={amountXlm}
                  onChange={(e) => setAmountXlm(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">Required Anonymous Quorum (Votes)</label>
                <input
                  className="input mono"
                  type="number"
                  min={1}
                  required
                  value={quorum}
                  onChange={(e) => setQuorum(e.target.value)}
                />
              </div>
            </div>

            <div>
              <label className="field-label">Grant Scope & Milestones</label>
              <textarea
                className="textarea"
                rows={2}
                placeholder="Describe deliverables and milestone criteria..."
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

            <div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={busyAction !== null}
              >
                {busyAction === "create"
                  ? "Locking SEP-41 Escrow on Soroban..."
                  : "Create Proposal & Lock Escrow"}
              </button>
            </div>
          </form>
        )}
      </div>

      {feedback && (
        <div
          className={`alert-banner ${
            feedback.type === "error" ? "alert-error" : "alert-success"
          }`}
        >
          <span>
            {feedback.text}{" "}
            {feedback.txHash && (
              <a
                href={stellarExpertTxUrl(feedback.txHash)}
                target="_blank"
                rel="noreferrer"
                style={{ marginLeft: 8, fontFamily: "var(--font-mono)" }}
              >
                View Tx ({shortenHex(feedback.txHash, 8, 6)}) ↗
              </a>
            )}
          </span>
          <button className="btn btn-sm" onClick={() => setFeedback(null)}>
            Dismiss
          </button>
        </div>
      )}

      {proposals.map((p) => {
        const totalVotes = p.forVotes + p.againstVotes + p.abstainVotes;
        const denom = Math.max(totalVotes, p.quorum, 1);
        const canEarlySettle =
          p.status === "Active" &&
          p.allowEarlyFinalize &&
          p.forVotes >= p.quorum &&
          p.forVotes > p.againstVotes;

        return (
          <div className="card" key={p.id.toString()}>
            <div className="card-header">
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  <span
                    className={`badge ${
                      p.status === "Executed"
                        ? "badge-executed"
                        : p.status === "Defeated"
                          ? "badge-defeated"
                          : "badge-active"
                    }`}
                  >
                    {p.status.toUpperCase()}
                  </span>
                  <h4 style={{ margin: 0, fontSize: 16.5 }}>
                    #{p.id.toString()} · {p.title}
                  </h4>
                </div>
                <p className="card-desc" style={{ marginTop: 6 }}>
                  {p.description}
                </p>
              </div>

              <div style={{ textAlign: "right" }}>
                <div
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: 18,
                    fontWeight: 700,
                    color: "var(--accent-cyan)",
                  }}
                >
                  {formatXlm(p.amount)}
                </div>
                <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  Recipient:{" "}
                  <a
                    href={stellarExpertAccountUrl(p.recipient)}
                    target="_blank"
                    rel="noreferrer"
                    style={{ fontFamily: "var(--font-mono)" }}
                  >
                    {shortenAddress(p.recipient)} ↗
                  </a>
                </div>
              </div>
            </div>

            <div className="vote-bars">
              <div className="vote-bar-row">
                <span style={{ color: "#34d399", fontWeight: 600 }}>For</span>
                <div className="bar-track">
                  <div
                    className="bar-fill-for"
                    style={{ width: `${Math.min(100, (p.forVotes / denom) * 100)}%` }}
                  />
                </div>
                <span style={{ fontFamily: "var(--font-mono)", textAlign: "right" }}>
                  {p.forVotes}
                </span>
              </div>

              <div className="vote-bar-row">
                <span style={{ color: "#fb7185", fontWeight: 600 }}>Against</span>
                <div className="bar-track">
                  <div
                    className="bar-fill-against"
                    style={{
                      width: `${Math.min(100, (p.againstVotes / denom) * 100)}%`,
                    }}
                  />
                </div>
                <span style={{ fontFamily: "var(--font-mono)", textAlign: "right" }}>
                  {p.againstVotes}
                </span>
              </div>

              <div className="vote-bar-row">
                <span style={{ color: "#94a3b8", fontWeight: 600 }}>Abstain</span>
                <div className="bar-track">
                  <div
                    className="bar-fill-abstain"
                    style={{
                      width: `${Math.min(100, (p.abstainVotes / denom) * 100)}%`,
                    }}
                  />
                </div>
                <span style={{ fontFamily: "var(--font-mono)", textAlign: "right" }}>
                  {p.abstainVotes}
                </span>
              </div>
            </div>

            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 12,
                paddingTop: 10,
                borderTop: "1px solid var(--border-subtle)",
              }}
            >
              <div
                style={{
                  fontSize: 12,
                  color: "var(--text-muted)",
                  fontFamily: "var(--font-mono)",
                }}
              >
                Quorum: {totalVotes}/{p.quorum} · externalNullifier:{" "}
                {bigintToShortHex(p.externalNullifier)}
              </div>

              {p.status === "Active" && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={busyAction !== null}
                    onClick={() => handleAnonymousVote(p.id, VoteChoice.For)}
                  >
                    {busyAction === `vote-${p.id.toString()}-1`
                      ? "Proving ZK..."
                      : "Vote FOR (ZK)"}
                  </button>
                  <button
                    className="btn btn-sm"
                    disabled={busyAction !== null}
                    onClick={() => handleAnonymousVote(p.id, VoteChoice.Against)}
                  >
                    {busyAction === `vote-${p.id.toString()}-0`
                      ? "Proving ZK..."
                      : "Vote AGAINST (ZK)"}
                  </button>
                  <button
                    className="btn btn-sm"
                    disabled={busyAction !== null}
                    onClick={() => handleAnonymousVote(p.id, VoteChoice.Abstain)}
                  >
                    {busyAction === `vote-${p.id.toString()}-2`
                      ? "Proving ZK..."
                      : "Abstain (ZK)"}
                  </button>
                  {canEarlySettle && (
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={busyAction !== null}
                      onClick={() => handleFinalize(p.id)}
                    >
                      {busyAction === `fin-${p.id.toString()}`
                        ? "Disbursing..."
                        : "Finalize & Disburse XLM"}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
