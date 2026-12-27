import { useState } from "react";
import {
  type ProposalStatusLabel,
  type ProposalView,
  type QuorumIdentity,
  type QuorumZeroClient,
  type TxSigner,
  VoteChoice,
  type VoteChoiceValue,
  computeNullifierHash,
  createEphemeralBurnerAccount,
  createKeypairSigner,
  generateVoteProof,
} from "@quorum-zero/sdk";
import { IconArrowUpRight, IconLock, IconPlus } from "./Icons";
import type { ProofReceiptMeta } from "./ProofInspector";
import {
  STROOPS_PER_XLM,
  bigintToShortHex,
  formatDeadlineStatus,
  formatXlm,
  isValidStellarRecipient,
  shortenAddress,
  shortenHex,
  stellarExpertAccountUrl,
  stellarExpertTxUrl,
  xlmToStroops,
} from "../utils/format";

interface ProposalBoardProps {
  client: QuorumZeroClient;
  domainId: bigint;
  openRegistration: boolean;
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
const SANDBOX_MAX_GRANT_STROOPS = 1_000n * STROOPS_PER_XLM;

function statusBadgeClass(status: ProposalStatusLabel): string {
  switch (status) {
    case "Executed":
      return "badge-executed";
    case "Defeated":
      return "badge-defeated";
    case "Cancelled":
      return "badge-cancelled";
    case "Claimable":
      return "badge-claimable";
    case "Active":
      return "badge-active";
  }
}

export function ProposalBoard({
  client,
  domainId,
  openRegistration,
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
    setFeedback(null);

    const cleanTitle = title.trim();
    const cleanDesc =
      description.trim() || "Escrowed SEP-41 DAO grant proposal";
    const trimmedRecipient = recipient.trim();
    const encoder = new TextEncoder();

    if (cleanTitle.length === 0 || encoder.encode(cleanTitle).length > 200) {
      setFeedback({
        type: "error",
        text: "Proposal title must be between 1 and 200 UTF-8 bytes.",
      });
      return;
    }
    if (encoder.encode(cleanDesc).length > 2048) {
      setFeedback({
        type: "error",
        text: "Proposal description must not exceed 2,048 UTF-8 bytes.",
      });
      return;
    }
    if (trimmedRecipient && !isValidStellarRecipient(trimmedRecipient)) {
      setFeedback({
        type: "error",
        text: "Recipient must be a valid Stellar public key (G...) or Soroban contract address (C...).",
      });
      return;
    }

    let stroops: bigint;
    try {
      stroops = xlmToStroops(amountXlm);
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    if (openRegistration && stroops > SANDBOX_MAX_GRANT_STROOPS) {
      setFeedback({
        type: "error",
        text: "OpenSandbox mode caps single grant proposals at 1,000 XLM per proposal.",
      });
      return;
    }

    const parsedQuorum = Number(quorum);
    if (
      !Number.isInteger(parsedQuorum) ||
      parsedQuorum < 1 ||
      parsedQuorum > 4096
    ) {
      setFeedback({
        type: "error",
        text: "Quorum must be a whole number between 1 and 4,096.",
      });
      return;
    }

    setBusyAction("create");
    try {
      const active =
        walletAddress && walletSigner
          ? { address: walletAddress, signer: walletSigner }
          : await onEnsureWallet();
      const targetRecipient = trimmedRecipient || active.address;

      const res = await client.createProposal(active.signer, {
        proposer: active.address,
        title: cleanTitle,
        description: cleanDesc,
        recipient: targetRecipient,
        amountStroops: stroops,
        durationSecs: 14n * 24n * 3600n,
        quorum: parsedQuorum,
        allowEarlyFinalize: true,
      });

      setTitle("");
      setDescription("");
      setShowCreate(false);
      setFeedback({
        type: "success",
        text: `Proposal #${res.returnValue.toString()} created & ${amountXlm.trim()} XLM locked in escrow!`,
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
    setFeedback(null);
    let stroops: bigint;
    try {
      stroops = xlmToStroops(fundXlm);
      if (stroops <= 0n) {
        throw new Error("Treasury top-up amount must be greater than 0 XLM.");
      }
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    setBusyAction("fund");
    try {
      const active =
        walletAddress && walletSigner
          ? { address: walletAddress, signer: walletSigner }
          : await onEnsureWallet();
      const res = await client.fundTreasury(
        active.signer,
        active.address,
        stroops
      );
      setFeedback({
        type: "success",
        text: `Funded DAO treasury with +${fundXlm.trim()} XLM!`,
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
    proposal: ProposalView,
    choice: VoteChoiceValue
  ) {
    if (!identity || !isIdentityEnrolled) {
      setFeedback({
        type: "error",
        text: "Enroll your local ZK Identity in the Identity Vault above (or use Tab 01 Judge Sandbox) before casting a ballot.",
      });
      return;
    }
    const actionKey = `vote-${proposal.id.toString()}-${choice}`;
    setBusyAction(actionKey);
    setFeedback(null);
    try {
      const expectedNullifier = await computeNullifierHash(
        identity.nullifier,
        proposal.externalNullifier
      );
      const alreadyVoted = await client.hasNullifier(
        proposal.id,
        expectedNullifier
      );
      if (alreadyVoted) {
        setFeedback({
          type: "error",
          text: `Your local ZK Identity has already cast a ballot on Proposal #${proposal.id.toString()} (NullifierAlreadyUsed #18).`,
        });
        return;
      }

      const currentLeaves = await client.getAllLeaves();
      const generated = await generateVoteProof({
        identity,
        leaves: currentLeaves,
        contractId: client.contractId,
        networkPassphrase: client.networkPassphrase,
        domainId,
        proposalId: proposal.id,
        externalNullifier: proposal.externalNullifier,
        voteChoice: choice,
        wasmSource: ZK_WASM_URL,
        zkeySource: ZK_ZKEY_URL,
      });
      const receipt = await client.castVoteViaEphemeralBurner({
        proposalId: proposal.id,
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
        proposalId: proposal.id,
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
              return {
                address: kp.publicKey(),
                signer: createKeypairSigner(kp),
              };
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

  async function handleCancelProposal(proposalId: bigint) {
    if (!walletAddress || !walletSigner) return;
    const actionKey = `cancel-${proposalId.toString()}`;
    setBusyAction(actionKey);
    setFeedback(null);
    try {
      const res = await client.cancelProposal(
        walletSigner,
        walletAddress,
        proposalId
      );
      setFeedback({
        type: "success",
        text: `Proposal #${proposalId.toString()} ${res.returnValue.toLowerCase()} & escrowed XLM returned to available treasury.`,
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

  async function handleClaimGrant(proposalId: bigint) {
    const actionKey = `claim-${proposalId.toString()}`;
    setBusyAction(actionKey);
    setFeedback(null);
    try {
      const active =
        walletAddress && walletSigner
          ? { address: walletAddress, signer: walletSigner }
          : await onEnsureWallet();
      const res = await client.claimGrant(
        active.signer,
        active.address,
        proposalId
      );
      setFeedback({
        type: "success",
        text: `Claimable grant for Proposal #${proposalId.toString()} disbursed (${res.returnValue})!`,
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
        <div
          className="card-header"
          style={{ marginBottom: showCreate ? 16 : 0 }}
        >
          <div>
            <div className="section-eyebrow">1:1 Backed Treasury Custody</div>
            <h3 className="card-title">SEP-41 Escrowed Grant Proposals</h3>
            <p className="card-desc">
              Every proposal locks 1:1 SEP-41 funds upon creation and disburses
              automatically once anonymous ZK quorum is reached.
            </p>
          </div>
          <div
            style={{
              display: "flex",
              gap: 8,
              flexWrap: "wrap",
              alignItems: "center",
            }}
          >
            <input
              className="input mono"
              style={{ width: 96 }}
              value={fundXlm}
              onChange={(e) => setFundXlm(e.target.value)}
              aria-label="XLM amount to fund treasury"
            />
            <button
              className="btn btn-sm"
              onClick={() => void handleTopUpTreasury()}
              disabled={busyAction !== null}
            >
              {busyAction === "fund" ? "Funding..." : "Top Up Treasury (XLM)"}
            </button>
            <button
              className="btn btn-stellar btn-sm"
              onClick={() => setShowCreate((v) => !v)}
            >
              <IconPlus size={14} />
              {showCreate ? "Close Composer" : "New Grant Proposal"}
            </button>
          </div>
        </div>

        {showCreate && (
          <form
            className="form-grid"
            onSubmit={(e) => void handleCreateProposal(e)}
          >
            <div className="grid-2">
              <div>
                <label className="field-label">
                  Proposal Title (max 200 bytes)
                </label>
                <input
                  className="input"
                  required
                  maxLength={200}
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
                  placeholder="G... or C..."
                  value={recipient}
                  onChange={(e) => setRecipient(e.target.value)}
                />
              </div>
            </div>

            <div className="grid-2">
              <div>
                <label className="field-label">
                  Grant Escrow Amount (XLM
                  {openRegistration ? ", max 1,000" : ""})
                </label>
                <input
                  className="input mono"
                  required
                  value={amountXlm}
                  onChange={(e) => setAmountXlm(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">
                  Required Anonymous Quorum (Votes)
                </label>
                <input
                  className="input mono"
                  type="number"
                  min={1}
                  max={4096}
                  step={1}
                  required
                  value={quorum}
                  onChange={(e) => setQuorum(e.target.value)}
                />
              </div>
            </div>

            <div>
              <label className="field-label">Grant Scope &amp; Milestones</label>
              <textarea
                className="textarea"
                rows={2}
                maxLength={2048}
                placeholder="Describe deliverables and milestone criteria..."
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

            <div>
              <button
                type="submit"
                className="btn btn-stellar"
                disabled={busyAction !== null}
              >
                <IconLock size={14} />
                {busyAction === "create"
                  ? "Locking SEP-41 Escrow on Soroban..."
                  : "Create Proposal & Lock 1:1 Escrow"}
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
                className="ext-link"
                href={stellarExpertTxUrl(feedback.txHash)}
                target="_blank"
                rel="noreferrer"
                style={{ marginLeft: 8, fontFamily: "var(--font-mono)" }}
              >
                Tx {shortenHex(feedback.txHash, 8, 6)}
                <IconArrowUpRight size={11} />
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
        const deadlineInfo = formatDeadlineStatus(p.deadline);
        const irreversibleMajority =
          openRegistration ||
          p.forVotes > Math.floor(p.snapshotMemberCount / 2);
        const canEarlySettle =
          p.status === "Active" &&
          p.allowEarlyFinalize &&
          p.forVotes >= p.quorum &&
          p.forVotes > p.againstVotes &&
          irreversibleMajority;
        const canSettleExpired = p.status === "Active" && deadlineInfo.expired;
        const canProposerCancel =
          p.status === "Active" &&
          totalVotes === 0 &&
          walletAddress !== null &&
          walletAddress === p.proposer;

        return (
          <div className="card" key={p.id.toString()}>
            <div className="card-header" style={{ marginBottom: 12 }}>
              <div style={{ flex: "1 1 380px" }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    flexWrap: "wrap",
                  }}
                >
                  <span className={`badge ${statusBadgeClass(p.status)}`}>
                    {p.status}
                  </span>
                  <span
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: 12,
                      color: "var(--text-muted)",
                    }}
                  >
                    PROPOSAL #{p.id.toString()}
                  </span>
                </div>
                <h4
                  style={{
                    margin: "8px 0 0",
                    fontFamily: "var(--font-display)",
                    fontSize: 18,
                    letterSpacing: "-0.02em",
                  }}
                >
                  {p.title}
                </h4>
                <p className="card-desc" style={{ marginTop: 6 }}>
                  {p.description}
                </p>
              </div>

              <div className="proposal-amount-box">
                <div
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: 10.5,
                    textTransform: "uppercase",
                    letterSpacing: "0.08em",
                    color: "var(--text-muted)",
                  }}
                >
                  SEP-41 Grant
                </div>
                <div className="proposal-amount-figure">
                  {formatXlm(p.amount)}
                </div>
                <div
                  style={{
                    fontSize: 11.5,
                    color: "var(--text-secondary)",
                    fontFamily: "var(--font-mono)",
                    marginTop: 2,
                  }}
                >
                  To:{" "}
                  <a
                    className="ext-link"
                    href={stellarExpertAccountUrl(p.recipient)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {shortenAddress(p.recipient)}
                    <IconArrowUpRight size={10} />
                  </a>
                </div>
              </div>
            </div>

            <div className="vote-bars">
              <div className="vote-bar-row">
                <span
                  style={{ color: "var(--status-emerald)", fontWeight: 600 }}
                >
                  For
                </span>
                <div className="bar-track">
                  <div
                    className="bar-fill-for"
                    style={{
                      width: `${Math.min(100, (p.forVotes / denom) * 100)}%`,
                    }}
                  />
                </div>
                <span
                  style={{
                    fontFamily: "var(--font-mono)",
                    textAlign: "right",
                    fontWeight: 600,
                  }}
                >
                  {p.forVotes}
                </span>
              </div>

              <div className="vote-bar-row">
                <span
                  style={{ color: "var(--status-crimson)", fontWeight: 600 }}
                >
                  Against
                </span>
                <div className="bar-track">
                  <div
                    className="bar-fill-against"
                    style={{
                      width: `${Math.min(100, (p.againstVotes / denom) * 100)}%`,
                    }}
                  />
                </div>
                <span
                  style={{
                    fontFamily: "var(--font-mono)",
                    textAlign: "right",
                    fontWeight: 600,
                  }}
                >
                  {p.againstVotes}
                </span>
              </div>

              <div className="vote-bar-row">
                <span style={{ color: "var(--text-muted)", fontWeight: 600 }}>
                  Abstain
                </span>
                <div className="bar-track">
                  <div
                    className="bar-fill-abstain"
                    style={{
                      width: `${Math.min(100, (p.abstainVotes / denom) * 100)}%`,
                    }}
                  />
                </div>
                <span
                  style={{
                    fontFamily: "var(--font-mono)",
                    textAlign: "right",
                    fontWeight: 600,
                  }}
                >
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
                paddingTop: 6,
              }}
            >
              <div
                style={{
                  fontSize: 12,
                  color: "var(--text-muted)",
                  fontFamily: "var(--font-mono)",
                }}
              >
                Quorum: <strong style={{ color: "var(--text-primary)" }}>{totalVotes}/{p.quorum}</strong> ·{" "}
                {p.status === "Active" ? `${deadlineInfo.label} · ` : ""}
                extNullifier: {bigintToShortHex(p.externalNullifier)}
              </div>

              {p.status === "Active" && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {!deadlineInfo.expired && (
                    <>
                      <button
                        className="btn btn-soroban btn-sm"
                        disabled={busyAction !== null}
                        onClick={() =>
                          void handleAnonymousVote(p, VoteChoice.For)
                        }
                      >
                        {busyAction === `vote-${p.id.toString()}-1`
                          ? "Proving ZK..."
                          : "Vote FOR (ZK)"}
                      </button>
                      <button
                        className="btn btn-sm"
                        disabled={busyAction !== null}
                        onClick={() =>
                          void handleAnonymousVote(p, VoteChoice.Against)
                        }
                      >
                        {busyAction === `vote-${p.id.toString()}-0`
                          ? "Proving ZK..."
                          : "Vote AGAINST (ZK)"}
                      </button>
                      <button
                        className="btn btn-sm"
                        disabled={busyAction !== null}
                        onClick={() =>
                          void handleAnonymousVote(p, VoteChoice.Abstain)
                        }
                      >
                        {busyAction === `vote-${p.id.toString()}-2`
                          ? "Proving ZK..."
                          : "Abstain (ZK)"}
                      </button>
                    </>
                  )}
                  {(canEarlySettle || canSettleExpired) && (
                    <button
                      className="btn btn-stellar btn-sm"
                      disabled={busyAction !== null}
                      onClick={() => void handleFinalize(p.id)}
                    >
                      {busyAction === `fin-${p.id.toString()}`
                        ? "Settling..."
                        : canEarlySettle
                          ? "Finalize & Disburse XLM"
                          : "Settle Expired Proposal"}
                    </button>
                  )}
                  {canProposerCancel && (
                    <button
                      className="btn btn-danger btn-sm"
                      disabled={busyAction !== null}
                      onClick={() => void handleCancelProposal(p.id)}
                    >
                      {busyAction === `cancel-${p.id.toString()}`
                        ? "Cancelling..."
                        : "Cancel Proposal"}
                    </button>
                  )}
                </div>
              )}

              {p.status === "Claimable" && (
                <button
                  className="btn btn-stellar btn-sm"
                  disabled={busyAction !== null}
                  onClick={() => void handleClaimGrant(p.id)}
                >
                  {busyAction === `claim-${p.id.toString()}`
                    ? "Claiming..."
                    : "Claim Approved SEP-41 Grant"}
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
