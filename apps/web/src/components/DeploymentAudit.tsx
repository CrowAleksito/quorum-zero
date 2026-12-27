import deployment from "../config/testnetDeployment.json";
import { IconArrowUpRight } from "./Icons";
import {
  shortenAddress,
  shortenHex,
  stellarExpertAccountUrl,
  stellarExpertContractUrl,
  stellarExpertTxUrl,
} from "../utils/format";

const TX_LABELS: ReadonlyArray<{
  num: string;
  key: keyof typeof deployment.transactions;
  title: string;
  detail: string;
}> = [
  {
    num: "01",
    key: "uploadWasm",
    title: "Upload Soroban P30 WASM",
    detail:
      "Uploads optimized quorum_zero.wasm (PoseidonSponge + BN254 Groth16 verifier)",
  },
  {
    num: "02",
    key: "deployContract",
    title: "Instantiate QuorumZeroContract",
    detail:
      "Initializes depth-12 Poseidon(2) Merkle tree & validates BN254 G2 VK via pairing check",
  },
  {
    num: "03",
    key: "fundTreasury",
    title: "Fund SEP-41 DAO Treasury",
    detail:
      "Transfers 2,500 XLM via Stellar Asset Contract into DAO escrow custody",
  },
  {
    num: "04",
    key: "registerMemberA",
    title: "Enroll Member A Commitment",
    detail:
      "Appends Poseidon leaf #0 into 128-leaf chunked storage & updates 32-root history",
  },
  {
    num: "05",
    key: "registerMemberB",
    title: "Enroll Member B Commitment",
    detail: "Appends Poseidon leaf #1 (anonymity set expands)",
  },
  {
    num: "06",
    key: "registerMemberC",
    title: "Enroll Member C Commitment",
    detail: "Appends Poseidon leaf #2 (3-member committee census)",
  },
  {
    num: "07",
    key: "createProposal1",
    title: "Create Proposal #1 (250 XLM Grant)",
    detail:
      "Locks 250 XLM 1:1 in treasury escrow & derives contract-bound externalNullifier",
  },
  {
    num: "08",
    key: "anonymousZkVoteProposal1",
    title: "Cast Zero-Link Anonymous Groth16 Vote",
    detail:
      "Submitted by disposable burner account; verified on-chain via bn254().pairing_check()",
  },
  {
    num: "09",
    key: "finalizeGrantProposal1",
    title: "Finalize Proposal #1 & Disburse Grant",
    detail:
      "Permissionlessly settles ballot & transfers +250 XLM to recipient via SEP-41",
  },
  {
    num: "10",
    key: "createActiveProposal2",
    title: "Seed Active Proposal #2 (400 XLM)",
    detail: "Live active proposal (quorum = 1) ready for 1-click judge testing",
  },
  {
    num: "11",
    key: "createActiveProposal3",
    title: "Seed Active Proposal #3 (600 XLM)",
    detail: "Live active multi-member proposal (quorum = 2)",
  },
];

export function DeploymentAudit() {
  return (
    <div className="card">
      <div className="card-header">
        <div>
          <div className="section-eyebrow">Public Explorer Provenance</div>
          <h3 className="card-title">
            Verified Stellar Testnet Deployment &amp; On-Chain Proof Ledger
          </h3>
          <p className="card-desc">
            Every contract address, WASM hash, actor account, and transaction
            below was executed live on Stellar Testnet (Protocol 30) and is
            independently verifiable on Stellar Expert.
          </p>
        </div>
        {deployment.contractId && (
          <a
            className="btn btn-stellar btn-sm"
            href={stellarExpertContractUrl(deployment.contractId)}
            target="_blank"
            rel="noreferrer"
          >
            Inspect Contract on Stellar Expert
            <IconArrowUpRight size={13} />
          </a>
        )}
      </div>

      <div className="grid-2" style={{ marginBottom: 20 }}>
        <div className="mono-box">
          <div className="mono-kv">
            <span>QuorumZero Contract</span>
            {deployment.contractId ? (
              <a
                className="ext-link"
                href={stellarExpertContractUrl(deployment.contractId)}
                target="_blank"
                rel="noreferrer"
              >
                {shortenAddress(deployment.contractId, 10, 8)}
                <IconArrowUpRight size={11} />
              </a>
            ) : (
              <span>Pending</span>
            )}
          </div>
          <div className="mono-kv">
            <span>SEP-41 Native XLM SAC</span>
            {deployment.tokenSacId ? (
              <a
                className="ext-link"
                href={stellarExpertContractUrl(deployment.tokenSacId)}
                target="_blank"
                rel="noreferrer"
              >
                {shortenAddress(deployment.tokenSacId, 10, 8)}
                <IconArrowUpRight size={11} />
              </a>
            ) : (
              <span>—</span>
            )}
          </div>
          <div className="mono-kv">
            <span>WASM SHA-256 ({deployment.wasmSizeBytes} B)</span>
            <span style={{ color: "var(--text-primary)" }}>
              {deployment.wasmHash
                ? shortenHex(deployment.wasmHash, 12, 10)
                : "—"}
            </span>
          </div>
        </div>

        <div className="mono-box">
          <div className="mono-kv">
            <span>Member B (Identity Wallet)</span>
            {deployment.accounts.memberB ? (
              <a
                className="ext-link"
                href={stellarExpertAccountUrl(deployment.accounts.memberB)}
                target="_blank"
                rel="noreferrer"
              >
                {shortenAddress(deployment.accounts.memberB, 10, 8)}
                <IconArrowUpRight size={11} />
              </a>
            ) : (
              <span>—</span>
            )}
          </div>
          <div className="mono-kv">
            <span>Proposal #1 Burner Submitter</span>
            {deployment.accounts.ephemeralBurner ? (
              <a
                className="ext-link"
                href={stellarExpertAccountUrl(
                  deployment.accounts.ephemeralBurner
                )}
                target="_blank"
                rel="noreferrer"
              >
                {shortenAddress(deployment.accounts.ephemeralBurner, 10, 8)}
                <IconArrowUpRight size={11} />
              </a>
            ) : (
              <span>—</span>
            )}
          </div>
          <div className="mono-kv">
            <span>Grant Recipient (+250 XLM)</span>
            {deployment.accounts.grantRecipient ? (
              <a
                className="ext-link"
                href={stellarExpertAccountUrl(
                  deployment.accounts.grantRecipient
                )}
                target="_blank"
                rel="noreferrer"
              >
                {shortenAddress(deployment.accounts.grantRecipient, 10, 8)}
                <IconArrowUpRight size={11} />
              </a>
            ) : (
              <span>—</span>
            )}
          </div>
        </div>
      </div>

      <div
        style={{
          overflowX: "auto",
          border: "1px solid var(--border-hairline)",
          borderRadius: 12,
        }}
      >
        <table className="tx-table">
          <thead>
            <tr>
              <th>Lifecycle Action</th>
              <th>On-Chain Verification Detail</th>
              <th>Stellar Testnet Tx</th>
            </tr>
          </thead>
          <tbody>
            {TX_LABELS.map((item) => {
              const hash = deployment.transactions[item.key];
              return (
                <tr key={item.key}>
                  <td style={{ fontWeight: 600, whiteSpace: "nowrap" }}>
                    <span className="tx-step-pill">{item.num}</span>
                    {item.title}
                  </td>
                  <td style={{ color: "var(--text-secondary)" }}>
                    {item.detail}
                  </td>
                  <td
                    style={{
                      fontFamily: "var(--font-mono)",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {hash ? (
                      <a
                        className="ext-link"
                        href={stellarExpertTxUrl(hash)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {shortenHex(hash, 10, 8)}
                        <IconArrowUpRight size={11} />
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
