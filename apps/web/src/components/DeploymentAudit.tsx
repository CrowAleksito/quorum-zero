import deployment from "../config/testnetDeployment.json";
import {
  shortenAddress,
  shortenHex,
  stellarExpertAccountUrl,
  stellarExpertContractUrl,
  stellarExpertTxUrl,
} from "../utils/format";

const TX_LABELS: ReadonlyArray<{ key: keyof typeof deployment.transactions; title: string; detail: string }> = [
  {
    key: "uploadWasm",
    title: "1. Upload Soroban P30 WASM",
    detail: "Uploads optimized quorum_zero.wasm (Poseidon + BN254 Groth16 verifier)",
  },
  {
    key: "deployContract",
    title: "2. Instantiate QuorumZeroContract",
    detail: "Initializes depth-12 Poseidon(2) Merkle tree & compiled BN254 VK",
  },
  {
    key: "fundTreasury",
    title: "3. Fund SEP-41 DAO Treasury",
    detail: "Transfers 2,500 XLM via Stellar Asset Contract into DAO escrow",
  },
  {
    key: "registerMemberA",
    title: "4. Enroll Member A Commitment",
    detail: "Inserts Poseidon leaf #0 & updates 32-root history ring buffer",
  },
  {
    key: "registerMemberB",
    title: "5. Enroll Member B Commitment",
    detail: "Inserts Poseidon leaf #1 (anonymity set expands)",
  },
  {
    key: "registerMemberC",
    title: "6. Enroll Member C Commitment",
    detail: "Inserts Poseidon leaf #2 (3-member anonymity set)",
  },
  {
    key: "createProposal1",
    title: "7. Create Proposal #1 (250 XLM Grant)",
    detail: "Locks 250 XLM in 1:1 treasury reservation & sets externalNullifier",
  },
  {
    key: "anonymousZkVoteProposal1",
    title: "8. Cast Zero-Link Anonymous Groth16 Vote",
    detail: "Submitted by disposable burner account; verified by bn254().pairing_check()",
  },
  {
    key: "finalizeGrantProposal1",
    title: "9. Finalize Proposal #1 & Disburse Grant",
    detail: "Permissionlessly settles ballot & transfers 250 XLM to recipient via SEP-41",
  },
  {
    key: "createActiveProposal2",
    title: "10. Create Active Proposal #2 (400 XLM)",
    detail: "Live active proposal (quorum=1) ready for 1-click judge testing",
  },
  {
    key: "createActiveProposal3",
    title: "11. Create Active Proposal #3 (600 XLM)",
    detail: "Live active multi-member proposal (quorum=2)",
  },
];

export function DeploymentAudit() {
  return (
    <div className="card">
      <div className="card-header">
        <div>
          <h3 className="card-title">
            Verified Stellar Testnet Deployment & On-Chain Proof Ledger
          </h3>
          <p className="card-desc">
            Every contract address, account, and transaction below was executed on live Stellar Testnet (Protocol 30) and is independently verifiable on Stellar Expert.
          </p>
        </div>
        {deployment.contractId && (
          <a
            className="btn btn-sm"
            href={stellarExpertContractUrl(deployment.contractId)}
            target="_blank"
            rel="noreferrer"
          >
            Inspect Contract on Stellar Expert ↗
          </a>
        )}
      </div>

      <div className="grid-2" style={{ marginBottom: 18 }}>
        <div className="mono-box">
          <div>
            <strong>QuorumZero Contract ID:</strong>{" "}
            {deployment.contractId ? (
              <a
                href={stellarExpertContractUrl(deployment.contractId)}
                target="_blank"
                rel="noreferrer"
              >
                {deployment.contractId} ↗
              </a>
            ) : (
              "Pending deployment"
            )}
          </div>
          <div style={{ marginTop: 6 }}>
            <strong>SEP-41 Native XLM SAC:</strong>{" "}
            {deployment.tokenSacId ? (
              <a
                href={stellarExpertContractUrl(deployment.tokenSacId)}
                target="_blank"
                rel="noreferrer"
              >
                {deployment.tokenSacId} ↗
              </a>
            ) : (
              "—"
            )}
          </div>
          <div style={{ marginTop: 6 }}>
            <strong>WASM Hash:</strong>{" "}
            {deployment.wasmHash ? shortenHex(deployment.wasmHash, 14, 12) : "—"}
          </div>
        </div>

        <div className="mono-box">
          <div>
            <strong>Member B (Identity Wallet):</strong>{" "}
            {deployment.accounts.memberB ? (
              <a
                href={stellarExpertAccountUrl(deployment.accounts.memberB)}
                target="_blank"
                rel="noreferrer"
              >
                {shortenAddress(deployment.accounts.memberB, 10, 8)} ↗
              </a>
            ) : (
              "—"
            )}
          </div>
          <div style={{ marginTop: 6 }}>
            <strong>Proposal #1 Burner Submitter:</strong>{" "}
            {deployment.accounts.ephemeralBurner ? (
              <a
                href={stellarExpertAccountUrl(
                  deployment.accounts.ephemeralBurner
                )}
                target="_blank"
                rel="noreferrer"
              >
                {shortenAddress(deployment.accounts.ephemeralBurner, 10, 8)} ↗
              </a>
            ) : (
              "—"
            )}
          </div>
          <div style={{ marginTop: 6 }}>
            <strong>Grant Recipient (+250 XLM):</strong>{" "}
            {deployment.accounts.grantRecipient ? (
              <a
                href={stellarExpertAccountUrl(
                  deployment.accounts.grantRecipient
                )}
                target="_blank"
                rel="noreferrer"
              >
                {shortenAddress(deployment.accounts.grantRecipient, 10, 8)} ↗
              </a>
            ) : (
              "—"
            )}
          </div>
        </div>
      </div>

      <div style={{ overflowX: "auto" }}>
        <table className="tx-table">
          <thead>
            <tr>
              <th>Lifecycle Step</th>
              <th>What Happened On-Chain</th>
              <th>Stellar Testnet Transaction</th>
            </tr>
          </thead>
          <tbody>
            {TX_LABELS.map((item) => {
              const hash = deployment.transactions[item.key];
              return (
                <tr key={item.key}>
                  <td style={{ fontWeight: 600 }}>{item.title}</td>
                  <td style={{ color: "var(--text-secondary)" }}>{item.detail}</td>
                  <td style={{ fontFamily: "var(--font-mono)" }}>
                    {hash ? (
                      <a
                        href={stellarExpertTxUrl(hash)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {shortenHex(hash, 12, 10)} ↗
                      </a>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
