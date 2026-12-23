import { useState } from "react";
import {
  type QuorumIdentity,
  type QuorumZeroClient,
  type TxSigner,
  generateIdentity,
  parseIdentityNote,
} from "@quorum-zero/sdk";
import { shortenHex, stellarExpertTxUrl } from "../utils/format";

interface IdentityVaultProps {
  identity: QuorumIdentity | null;
  leaves: readonly bigint[];
  walletAddress: string | null;
  walletSigner: TxSigner | null;
  client: QuorumZeroClient;
  onIdentityChange: (next: QuorumIdentity) => void;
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
  const [lastRegTx, setLastRegTx] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const leafIndex = identity
    ? leaves.findIndex((l) => l === identity.commitment)
    : -1;

  async function handleGenerateNew() {
    setLocalError(null);
    const fresh = await generateIdentity();
    onIdentityChange(fresh);
    setLastRegTx(null);
  }

  async function handleImport() {
    setLocalError(null);
    try {
      const parsed = await parseIdentityNote(importText);
      onIdentityChange(parsed);
      setImportText("");
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleCopyNote() {
    if (!identity) return;
    await navigator.clipboard.writeText(identity.note);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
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
          <h3 className="card-title">Local ZK Identity Vault (`qz-note-v1`)</h3>
          <p className="card-desc">
            Your <code>(identitySecret, identityNullifier)</code> remain strictly inside browser storage. Only <code>Poseidon(secret, nullifier)</code> is registered in the on-chain Merkle census.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn btn-sm" onClick={handleGenerateNew} disabled={busy}>
            Generate Fresh Note
          </button>
          {identity && (
            <button className="btn btn-sm" onClick={handleCopyNote}>
              {copied ? "Copied Note!" : "Copy Secret Note"}
            </button>
          )}
        </div>
      </div>

      {localError && (
        <div className="alert-banner alert-error">
          <span>{localError}</span>
        </div>
      )}

      {identity ? (
        <div className="grid-2">
          <div>
            <div className="field-label">Poseidon Leaf Commitment (Public Census Hash)</div>
            <div className="mono-box">0x{identity.commitmentHex}</div>
            <div style={{ marginTop: 10, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              {leafIndex >= 0 ? (
                <span className="badge badge-executed">
                  Enrolled On-Chain · Leaf #{leafIndex}
                </span>
              ) : (
                <>
                  <span className="badge badge-active">Not Enrolled On-Chain Yet</span>
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={handleRegisterOnChain}
                    disabled={busy}
                  >
                    {busy ? "Enrolling on Soroban..." : "Enroll Commitment On-Chain"}
                  </button>
                </>
              )}
              {lastRegTx && (
                <a
                  href={stellarExpertTxUrl(lastRegTx)}
                  target="_blank"
                  rel="noreferrer"
                  style={{ fontSize: 12.5, fontFamily: "var(--font-mono)" }}
                >
                  Enrollment Tx: {shortenHex(lastRegTx, 8, 6)} ↗
                </a>
              )}
            </div>
          </div>

          <div>
            <div className="field-label">Import Existing `qz-note-v1` Credential</div>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                className="input mono"
                placeholder="qz-note-v1:<secretHex>:<nullifierHex>"
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
              />
              <button
                className="btn btn-sm"
                onClick={handleImport}
                disabled={!importText.trim()}
              >
                Import
              </button>
            </div>
          </div>
        </div>
      ) : (
        <button className="btn btn-primary" onClick={handleGenerateNew}>
          Initialize Local ZK Identity
        </button>
      )}
    </div>
  );
}
