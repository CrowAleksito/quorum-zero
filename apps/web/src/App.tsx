import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type DaoConfigView,
  type ProposalView,
  type QuorumIdentity,
  QuorumZeroClient,
  type TreasurySummaryView,
  type TxSigner,
  createEphemeralBurnerAccount,
  createKeypairSigner,
  generateIdentity,
  parseIdentityNote,
} from "@quorum-zero/sdk";
import deployment from "./config/testnetDeployment.json";
import { connectFreighterWallet } from "./freighter";
import { DeploymentAudit } from "./components/DeploymentAudit";
import { IdentityVault } from "./components/IdentityVault";
import { JudgeSandbox } from "./components/JudgeSandbox";
import {
  ProofInspector,
  type ProofReceiptMeta,
} from "./components/ProofInspector";
import { ProposalBoard } from "./components/ProposalBoard";
import {
  bigintToShortHex,
  formatXlm,
  shortenAddress,
  stellarExpertContractUrl,
} from "./utils/format";

const NOTE_STORAGE_KEY = "quorum_zero_identity_note_v1";

type ActiveTab = "sandbox" | "governance" | "audit";

export function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("sandbox");
  const [contractId] = useState<string>(deployment.contractId);

  const client = useMemo(
    () =>
      new QuorumZeroClient({
        contractId,
        rpcUrl: deployment.rpcUrl,
        networkPassphrase: deployment.networkPassphrase,
      }),
    [contractId]
  );

  const [config, setConfig] = useState<DaoConfigView | null>(null);
  const [treasury, setTreasury] = useState<TreasurySummaryView | null>(null);
  const [proposals, setProposals] = useState<ProposalView[]>([]);
  const [leaves, setLeaves] = useState<bigint[]>([]);
  const [loadingChain, setLoadingChain] = useState(false);
  const [chainError, setChainError] = useState<string | null>(null);

  const [identity, setIdentity] = useState<QuorumIdentity | null>(null);
  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [walletSigner, setWalletSigner] = useState<TxSigner | null>(null);
  const [walletMode, setWalletMode] = useState<"freighter" | "demo" | null>(
    null
  );
  const [walletBusy, setWalletBusy] = useState(false);

  const [latestProof, setLatestProof] = useState<ProofReceiptMeta | null>(null);

  const handleIdentityUpdate = useCallback((next: QuorumIdentity | null) => {
    setIdentity(next);
    try {
      if (next) {
        localStorage.setItem(NOTE_STORAGE_KEY, next.note);
      } else {
        localStorage.removeItem(NOTE_STORAGE_KEY);
      }
    } catch {
      // Ignore private browsing storage quota warnings
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const saved = localStorage.getItem(NOTE_STORAGE_KEY);
        if (saved) {
          const restored = await parseIdentityNote(saved);
          if (!cancelled) {
            setIdentity(restored);
          }
          return;
        }
      } catch {
        // Fall through to fresh generation
      }
      const fresh = await generateIdentity();
      if (cancelled) return;
      // Re-check localStorage in case StrictMode first mount already persisted one
      try {
        const raceSaved = localStorage.getItem(NOTE_STORAGE_KEY);
        if (raceSaved) {
          const restored = await parseIdentityNote(raceSaved);
          if (!cancelled) {
            setIdentity(restored);
          }
          return;
        }
      } catch {
        // Use freshly generated note
      }
      handleIdentityUpdate(fresh);
    })();
    return () => {
      cancelled = true;
    };
  }, [handleIdentityUpdate]);

  const refreshChainState = useCallback(async () => {
    if (!contractId) return;
    setLoadingChain(true);
    setChainError(null);
    try {
      const [cfg, treas, props, allLeaves] = await Promise.all([
        client.getConfig(),
        client.getTreasurySummary(),
        client.listProposals(),
        client.getAllLeaves(),
      ]);
      setConfig(cfg);
      setTreasury(treas);
      setProposals(props);
      setLeaves(allLeaves);
    } catch (err) {
      setChainError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingChain(false);
    }
  }, [client, contractId]);

  useEffect(() => {
    void refreshChainState();
  }, [refreshChainState]);

  async function handleConnectFreighter() {
    setWalletBusy(true);
    setChainError(null);
    try {
      const conn = await connectFreighterWallet(deployment.networkPassphrase);
      setWalletAddress(conn.address);
      setWalletSigner(() => conn.signer);
      setWalletMode("freighter");
    } catch (err) {
      setChainError(err instanceof Error ? err.message : String(err));
    } finally {
      setWalletBusy(false);
    }
  }

  function handleDisconnectWallet() {
    setWalletAddress(null);
    setWalletSigner(null);
    setWalletMode(null);
  }

  const ensureDemoOrActiveWallet = useCallback(async (): Promise<{
    address: string;
    signer: TxSigner;
  }> => {
    if (walletAddress && walletSigner) {
      return { address: walletAddress, signer: walletSigner };
    }
    setWalletBusy(true);
    try {
      const kp = await createEphemeralBurnerAccount();
      const signer = createKeypairSigner(kp);
      setWalletAddress(kp.publicKey());
      setWalletSigner(() => signer);
      setWalletMode("demo");
      return { address: kp.publicKey(), signer };
    } finally {
      setWalletBusy(false);
    }
  }, [walletAddress, walletSigner]);

  async function handleCreateInstantWalletClick() {
    setChainError(null);
    try {
      await ensureDemoOrActiveWallet();
    } catch (err) {
      setChainError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-group">
          <div className="brand-mark">Q0</div>
          <div>
            <h1 className="brand-title">
              QuorumZero
              <span className="protocol-pill">
                <span className="pulse-dot" />
                Stellar Testnet · Protocol 30
              </span>
            </h1>
            <p className="brand-subtitle">
              Anonymous BN254 Groth16 Governance, On-Chain Poseidon Merkle Census &amp; Escrowed SEP-41 Grants
            </p>
          </div>
        </div>

        <div className="wallet-controls">
          <button
            className="btn btn-sm"
            onClick={() => void refreshChainState()}
            disabled={loadingChain}
          >
            {loadingChain ? "Syncing RPC..." : "↻ Refresh RPC"}
          </button>

          {walletAddress ? (
            <>
              <span className="protocol-pill" style={{ padding: "7px 13px" }}>
                {walletMode === "freighter"
                  ? "Varial / Freighter"
                  : "Instant Testnet"}
                : {shortenAddress(walletAddress)}
              </span>
              <button
                className="btn btn-sm"
                onClick={handleDisconnectWallet}
                disabled={walletBusy}
              >
                Disconnect
              </button>
            </>
          ) : (
            <>
              <button
                className="btn btn-sm"
                onClick={() => void handleCreateInstantWalletClick()}
                disabled={walletBusy}
              >
                {walletBusy
                  ? "Funding via Friendbot..."
                  : "⚡ 1-Click Testnet Wallet"}
              </button>
              <button
                className="btn btn-primary btn-sm"
                onClick={() => void handleConnectFreighter()}
                disabled={walletBusy}
              >
                Connect Varial / Freighter
              </button>
            </>
          )}
        </div>
      </header>

      <section className="telemetry-strip">
        <div className="metric-card">
          <div className="metric-label">Soroban Contract (Protocol 30)</div>
          <div className="metric-value">
            {contractId ? (
              <a
                href={stellarExpertContractUrl(contractId)}
                target="_blank"
                rel="noreferrer"
              >
                {shortenAddress(contractId, 8, 7)} ↗
              </a>
            ) : (
              "Unconfigured"
            )}
          </div>
          <div className="metric-sub">Native BN254 Pairing + Poseidon(2)</div>
        </div>

        <div className="metric-card">
          <div className="metric-label">Anonymous Merkle Census</div>
          <div className="metric-value">
            {config ? `${config.memberCount} / 4,096` : "—"}
          </div>
          <div className="metric-sub">
            Root: {config ? bigintToShortHex(config.currentRoot) : "Syncing..."}
          </div>
        </div>

        <div className="metric-card">
          <div className="metric-label">SEP-41 Available Treasury</div>
          <div className="metric-value">
            {treasury ? formatXlm(treasury.availableAmount) : "—"}
          </div>
          <div className="metric-sub">
            Escrow Locked:{" "}
            {treasury ? formatXlm(treasury.reservedAmount) : "—"}
          </div>
        </div>

        <div className="metric-card">
          <div className="metric-label">Governance Proposals</div>
          <div className="metric-value">{proposals.length}</div>
          <div className="metric-sub">
            {proposals.filter((p) => p.status === "Executed").length} Executed ·{" "}
            {proposals.filter((p) => p.status === "Active").length} Active
          </div>
        </div>
      </section>

      {chainError && (
        <div className="alert-banner alert-error">
          <span>{chainError}</span>
          <button className="btn btn-sm" onClick={() => setChainError(null)}>
            Dismiss
          </button>
        </div>
      )}

      <nav className="nav-tabs">
        <button
          className={`tab-btn ${activeTab === "sandbox" ? "active" : ""}`}
          onClick={() => setActiveTab("sandbox")}
        >
          1. Judge 1-Click Live ZK Sandbox &amp; Attack Lab
        </button>
        <button
          className={`tab-btn ${activeTab === "governance" ? "active" : ""}`}
          onClick={() => setActiveTab("governance")}
        >
          2. DAO Proposals &amp; Local Identity Vault
        </button>
        <button
          className={`tab-btn ${activeTab === "audit" ? "active" : ""}`}
          onClick={() => setActiveTab("audit")}
        >
          3. Verified Testnet Contract &amp; Tx Ledger
        </button>
      </nav>

      {activeTab === "sandbox" && (
        <>
          <JudgeSandbox
            client={client}
            domainId={config?.domainId ?? BigInt(deployment.domainId)}
            proposals={proposals}
            onRefresh={refreshChainState}
            onProofGenerated={setLatestProof}
          />
          <ProofInspector receipt={latestProof} />
        </>
      )}

      {activeTab === "governance" && (
        <>
          <IdentityVault
            identity={identity}
            leaves={leaves}
            walletAddress={walletAddress}
            walletSigner={walletSigner}
            client={client}
            onIdentityChange={handleIdentityUpdate}
            onRegistered={refreshChainState}
            onEnsureWallet={ensureDemoOrActiveWallet}
          />
          <ProposalBoard
            client={client}
            domainId={config?.domainId ?? BigInt(deployment.domainId)}
            openRegistration={config?.openRegistration ?? true}
            proposals={proposals}
            leaves={leaves}
            identity={identity}
            walletAddress={walletAddress}
            walletSigner={walletSigner}
            onEnsureWallet={ensureDemoOrActiveWallet}
            onRefresh={refreshChainState}
            onProofGenerated={setLatestProof}
          />
          <ProofInspector receipt={latestProof} />
        </>
      )}

      {activeTab === "audit" && <DeploymentAudit />}
    </div>
  );
}
