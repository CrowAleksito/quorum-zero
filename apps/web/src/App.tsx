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
import {
  IconArrowUpRight,
  IconBolt,
  IconLayers,
  IconMoon,
  IconRefresh,
  IconShield,
  IconSun,
  StellarOrbitMark,
} from "./components/Icons";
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
const THEME_STORAGE_KEY = "quorum_zero_stellar_theme";

type ActiveTab = "sandbox" | "governance" | "audit";
type ThemeMode = "dark" | "light";

export function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("sandbox");
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      const stored = localStorage.getItem(THEME_STORAGE_KEY);
      if (stored === "light" || stored === "dark") return stored;
    } catch {
      // Ignore storage access warnings
    }
    return "dark";
  });

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage access warnings
    }
  }, [theme]);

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

  const executedCount = proposals.filter((p) => p.status === "Executed").length;
  const activeCount = proposals.filter((p) => p.status === "Active").length;

  return (
    <>
      <div className="topbar-wrap">
        <header className="topbar">
          <div className="brand-group">
            <div className="brand-emblem">
              <StellarOrbitMark size={28} />
            </div>
            <div>
              <div className="brand-wordmark-row">
                <h1 className="brand-wordmark">QuorumZero</h1>
                <span className="network-tag">
                  <span className="live-beacon" />
                  Stellar Testnet · Protocol 30
                </span>
              </div>
              <div className="brand-caption">
                BN254 Groth16 · Soroban Poseidon(2) · SEP-41 Treasury Escrow
              </div>
            </div>
          </div>

          <div className="wallet-controls">
            <button
              className="btn btn-sm btn-icon"
              onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
              title={
                theme === "dark"
                  ? "Switch to Stellar Editorial Light theme"
                  : "Switch to Soroban Obsidian Dark theme"
              }
              aria-label="Toggle color theme"
            >
              {theme === "dark" ? <IconSun /> : <IconMoon />}
            </button>

            <button
              className="btn btn-sm"
              onClick={() => void refreshChainState()}
              disabled={loadingChain}
            >
              <IconRefresh />
              {loadingChain ? "Syncing RPC..." : "Sync RPC"}
            </button>

            {walletAddress ? (
              <>
                <span className="badge badge-executed" style={{ padding: "7px 11px" }}>
                  {walletMode === "freighter" ? "Varial" : "Testnet"}:{" "}
                  {shortenAddress(walletAddress)}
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
                  <IconBolt />
                  {walletBusy ? "Funding..." : "Instant Testnet Wallet"}
                </button>
                <button
                  className="btn btn-stellar btn-sm"
                  onClick={() => void handleConnectFreighter()}
                  disabled={walletBusy}
                >
                  Connect Varial / Freighter
                </button>
              </>
            )}
          </div>
        </header>
      </div>

      <main className="app-shell">
        {/* Editorial Hero inspired by stellar.org & Full Orbit */}
        <section className="hero-editorial">
          <div>
            <div className="kicker-eyebrow">
              <span className="kicker-dot" />
              Stellar Hacks: Full Orbit · Native Zero-Knowledge Treasury Council
            </div>
            <h2 className="hero-headline">
              Anonymous conviction,{" "}
              <span className="hero-serif-accent">automatic</span> SEP-41 grant
              settlement.
            </h2>
            <p className="hero-lead">
              Grant committees and DAO boards vote without exposing individual
              wallets to social pressure or retaliation. Membership is proven
              locally in WebAssembly via <strong>BN254 Groth16</strong> against
              an on-chain <strong>Poseidon(2) Merkle tree</strong>, relayed
              through a zero-link disposable account, and settled 1:1 in XLM or
              USDC on Soroban Protocol 30.
            </p>
            <div className="hero-specs-row">
              <span className="spec-chip">
                <IconShield size={13} />
                <strong>7,288</strong> R1CS Constraints
              </span>
              <span className="spec-chip">
                <IconLayers size={13} />
                <strong>4,096</strong> Max Anonymity Set
              </span>
              <span className="spec-chip">
                <strong>~350–550 ms</strong> Browser WASM Prover
              </span>
              <span className="spec-chip">
                <strong>0</strong> Trusted Off-Chain Servers
              </span>
            </div>
          </div>

          <aside className="hero-blueprint" aria-label="Protocol flow overview">
            <div className="blueprint-header">
              <span>Zero-Link Protocol Flow</span>
              <span>Soroban P30</span>
            </div>
            <div className="blueprint-flow">
              <div className="blueprint-node">
                <span className="blueprint-idx">01</span>
                <div>
                  <span className="blueprint-node-title">
                    On-Chain Poseidon Census
                  </span>
                  <span className="blueprint-node-sub">
                    Poseidon(secret, nullifier) → Leaf #N
                  </span>
                </div>
              </div>
              <div className="blueprint-node">
                <span className="blueprint-idx">02</span>
                <div>
                  <span className="blueprint-node-title">
                    Client-Side Groth16 Proof
                  </span>
                  <span className="blueprint-node-sub">
                    Proves membership + unique proposal nullifier
                  </span>
                </div>
              </div>
              <div className="blueprint-node">
                <span className="blueprint-idx">03</span>
                <div>
                  <span className="blueprint-node-title">
                    Zero-Link Burner Relay
                  </span>
                  <span className="blueprint-node-sub">
                    cast_vote() requires zero member signature
                  </span>
                </div>
              </div>
              <div className="blueprint-node">
                <span className="blueprint-idx">04</span>
                <div>
                  <span className="blueprint-node-title">
                    Escrowed SEP-41 Payout
                  </span>
                  <span className="blueprint-node-sub">
                    Automatic XLM / SAC transfer upon quorum
                  </span>
                </div>
              </div>
            </div>
          </aside>
        </section>

        {/* Architectural Bento Telemetry Strip */}
        <section className="telemetry-bento" aria-label="Live contract telemetry">
          <div className="metric-cell">
            <div className="metric-kicker">
              <span>Soroban Contract</span>
              <span className="metric-index">[01]</span>
            </div>
            <div className="metric-figure mono">
              {contractId ? (
                <a
                  className="ext-link"
                  href={stellarExpertContractUrl(contractId)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {shortenAddress(contractId, 8, 7)}
                  <IconArrowUpRight />
                </a>
              ) : (
                "Unconfigured"
              )}
            </div>
            <div className="metric-meta">
              bn254().pairing_check + PoseidonSponge
            </div>
          </div>

          <div className="metric-cell">
            <div className="metric-kicker">
              <span>Anonymous Merkle Census</span>
              <span className="metric-index">[02]</span>
            </div>
            <div className="metric-figure">
              {config ? `${config.memberCount} / 4,096` : "—"}
            </div>
            <div className="metric-meta">
              Root: {config ? bigintToShortHex(config.currentRoot) : "Syncing..."}
            </div>
          </div>

          <div className="metric-cell">
            <div className="metric-kicker">
              <span>SEP-41 Available Treasury</span>
              <span className="metric-index">[03]</span>
            </div>
            <div className="metric-figure">
              {treasury ? formatXlm(treasury.availableAmount) : "—"}
            </div>
            <div className="metric-meta">
              Escrow Reserved:{" "}
              {treasury ? formatXlm(treasury.reservedAmount) : "—"}
            </div>
          </div>

          <div className="metric-cell">
            <div className="metric-kicker">
              <span>Governance Ledger</span>
              <span className="metric-index">[04]</span>
            </div>
            <div className="metric-figure">{proposals.length} Proposals</div>
            <div className="metric-meta">
              {executedCount} Executed · {activeCount} Active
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

        <div className="workspace-bar">
          <nav className="nav-tabs" aria-label="Workspace sections">
            <button
              className={`tab-btn ${activeTab === "sandbox" ? "active" : ""}`}
              onClick={() => setActiveTab("sandbox")}
            >
              <span className="tab-num">01</span>
              Judge 1-Click ZK Sandbox &amp; Red-Team Lab
            </button>
            <button
              className={`tab-btn ${activeTab === "governance" ? "active" : ""}`}
              onClick={() => setActiveTab("governance")}
            >
              <span className="tab-num">02</span>
              DAO Proposals &amp; Identity Vault
            </button>
            <button
              className={`tab-btn ${activeTab === "audit" ? "active" : ""}`}
              onClick={() => setActiveTab("audit")}
            >
              <span className="tab-num">03</span>
              Verified Testnet Contract &amp; Tx Ledger
            </button>
          </nav>
        </div>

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

        <footer className="footer-bar">
          <span>
            QuorumZero · Built on Stellar Soroban Protocol 30 (CAP-0074 BN254 +
            CAP-0075 Poseidon)
          </span>
          <span>
            WASM {deployment.wasmSizeBytes.toLocaleString("en-US")} B ·{" "}
            <a
              className="ext-link"
              href={stellarExpertContractUrl(contractId)}
              target="_blank"
              rel="noreferrer"
            >
              Inspect on Stellar Expert
              <IconArrowUpRight size={12} />
            </a>
          </span>
        </footer>
      </main>
    </>
  );
}
