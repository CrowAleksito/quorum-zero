import { useState } from "react";
import {
  type QuorumIdentity,
  type QuorumZeroClient,
  type TxSigner,
  generateIdentity,
  parseIdentityNote,
} from "@quorum-zero/sdk";
import { IconArrowUpRight, IconKey, IconLock } from "./Icons";
import { shortenHex, stellarExpertTxUrl } from "../utils/format";

interface IdentityVaultProps {
  identity: QuorumIdentity | null;
  leaves: readonly bigint[];
  walletAddress: string | null;
  walletSigner: TxSigner | null;
  client: QuorumZeroClient;
  onIdentityChange: (next: QuorumIdentity | null) => void;
  onRegistered: () => Promise<void>;
  onEnsureWallet: () => Promise<{ address: string; signer: TxSigner }>;
}

export function IdentityVault({
  identity,
  leaves,
  walletAddress,
  walletSigner,
  client,
  onIdentityChange,
  onRegistered,
  onEnsureWallet,
}: IdentityVaultProps) {
  const [importText, setImportText] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [revealNote, setRevealNote] = useState(false);
  const [lastRegTx, setLastRegTx] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const leafIndex = identity
    ? leaves.findIndex((l) => l === identity.commitment)
    : -1;

  function confirmOverwriteIfEnrolled(actionLabel: string): boolean {
    if (leafIndex < 0) return true;
    return globalThis.confirm(
      `Your current ZK identity is enrolled on-chain (Leaf #${leafIndex}). Make sure you backed up your qz-note-v1 secret note before continuing.\n\nProceed to ${actionLabel}?`
    );
  }

  async function handleGenerateNew() {
    if (!confirmOverwriteIfEnrolled("replace it with a fresh note")) {
      return;
    }
    setLocalError(null);
    const fresh = await generateIdentity();
    onIdentityChange(fresh);
    setLastRegTx(null);
    setRevealNote(false);
  }

  async function handleImport() {
    setLocalError(null);
    try {
      const parsed = await parseIdentityNote(importText);
      if (!confirmOverwriteIfEnrolled("overwrite it with the imported note")) {
        return;
      }
      onIdentityChange(parsed);
      setImportText("");
      setRevealNote(false);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleCopyNote() {
    if (!identity) return;
    setLocalError(null);
    try {
      await navigator.clipboard.writeText(identity.note);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setRevealNote(true);
      setLocalError(
        "Clipboard access was blocked by the browser — your secret note is revealed below so you can copy it manually."
      );
    }
  }

  function handleClearVault() {
    if (!confirmOverwriteIfEnrolled("clear it from browser storage")) {
      return;
    }
    onIdentityChange(null);
    setLastRegTx(null);
    setRevealNote(false);
    setLocalError(null);
  }

  async function handleRegisterOnChain() {
    if (!identity) return;
    setBusy(true);
    setLocalError(null);
    try {
      const active =
        walletAddress && walletSigner
          ? { address: walletAddress, signer: walletSigner }
          : await onEnsureWallet();
      const res = await client.registerCommitment(
        active.signer,
        active.address,
        identity.commitment
      );
      setLastRegTx(res.txHash);
      await onRegistered();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card">
      <div className="card-header">
        <div>
          <div className="section-eyebrow">Client-Side Secret Credential</div>
          <h3 className="card-title">
            Local ZK Identity Vault (<code>qz-note-v1</code>)
          </h3>
          <p className="card-desc">
            Your 254-bit <code>(identitySecret, identityNullifier)</code> remain
            strictly in browser storage. Only the one-way hash{" "}
            <code>Poseidon(secret, nullifier)</code> is published to the
            Soroban Merkle census.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            className="btn btn-sm"
            onClick={() => void handleGenerateNew()}
            disabled={busy}
          >
            <IconKey size={14} />
            Generate Fresh Note
          </button>
          {identity && (
            <>
              <button
                className="btn btn-sm"
                onClick={() => setRevealNote((v) => !v)}
              >
                <IconLock size={13} />
                {revealNote ? "Hide Note" : "Reveal Note"}
              </button>
              <button
                className="btn btn-sm"
                onClick={() => void handleCopyNote()}
              >
                {copied ? "Copied!" : "Copy Secret Note"}
              </button>
              <button
                className="btn btn-danger btn-sm"
                onClick={handleClearVault}
                disabled={busy}
              >
                Clear Vault
              </button>
            </>
          )}
        </div>
      </div>

      {localError && (
        <div className="alert-banner alert-error">
          <span>{localError}</span>
          <button className="btn btn-sm" onClick={() => setLocalError(null)}>
            Dismiss
          </button>
        </div>
      )}

      {identity ? (
        <div className="grid-2">
          <div>
            <div className="field-label">
              Poseidon Leaf Commitment (Public Census Hash)
            </div>
            <div className="mono-box">0x{identity.commitmentHex}</div>

            {revealNote && (
              <div style={{ marginTop: 12 }}>
                <div
                  className="field-label"
                  style={{ color: "var(--status-amber)" }}
                >
                  Secret Recovery Note (Keep Private — Grants Anonymous Voting
                  Power)
                </div>
                <div className="mono-box">{identity.note}</div>
              </div>
            )}

            <div
              style={{
                marginTop: 12,
                display: "flex",
                alignItems: "center",
                gap: 10,
                flexWrap: "wrap",
              }}
            >
              {leafIndex >= 0 ? (
                <span className="badge badge-executed">
                  Enrolled On-Chain · Leaf #{leafIndex}
                </span>
              ) : (
                <>
                  <span className="badge badge-cancelled">
                    Unregistered Local Commitment
                  </span>
                  <button
                    className="btn btn-stellar btn-sm"
                    onClick={() => void handleRegisterOnChain()}
                    disabled={busy}
                  >
                    {busy
                      ? "Enrolling on Soroban..."
                      : "Enroll Commitment On-Chain"}
                  </button>
                </>
              )}
              {lastRegTx && (
                <a
                  className="ext-link"
                  href={stellarExpertTxUrl(lastRegTx)}
                  target="_blank"
                  rel="noreferrer"
                  style={{ fontSize: 12, fontFamily: "var(--font-mono)" }}
                >
                  Tx {shortenHex(lastRegTx, 8, 6)}
                  <IconArrowUpRight size={11} />
                </a>
              )}
            </div>
          </div>

          <div>
            <div className="field-label">
              Restore Portable qz-note-v1 Credential
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                className="input mono"
                placeholder="qz-note-v1:<64-hex-secret>:<64-hex-nullifier>"
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
              />
              <button
                className="btn btn-sm"
                onClick={() => void handleImport()}
                disabled={!importText.trim()}
              >
                Import
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div
          style={{
            display: "flex",
            gap: 12,
            flexWrap: "wrap",
            alignItems: "center",
          }}
        >
          <button
            className="btn btn-stellar"
            onClick={() => void handleGenerateNew()}
          >
            <IconKey size={15} />
            Initialize Local ZK Identity
          </button>
          <div style={{ display: "flex", gap: 8, flex: "1 1 320px" }}>
            <input
              className="input mono"
              placeholder="Or import qz-note-v1:<64-hex-secret>:<64-hex-nullifier>"
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
            />
            <button
              className="btn btn-sm"
              onClick={() => void handleImport()}
              disabled={!importText.trim()}
            >
              Import
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
