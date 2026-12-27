import type { GeneratedVoteProof } from "@quorum-zero/sdk";
import { bigintToHex32 } from "@quorum-zero/sdk";
import {
  shortenAddress,
  shortenHex,
  stellarExpertAccountUrl,
  stellarExpertTxUrl,
} from "../utils/format";

export interface ProofReceiptMeta {
  generated: GeneratedVoteProof;
  txHash?: string;
  burnerAddress?: string;
  memberAddress?: string;
  proposalId: bigint;
}

interface ProofInspectorProps {
  receipt: ProofReceiptMeta | null;
}

const CHOICE_LABELS: Record<number, string> = {
  0: "0 — AGAINST",
  1: "1 — FOR (APPROVE GRANT)",
  2: "2 — ABSTAIN",
};

export function ProofInspector({ receipt }: ProofInspectorProps) {
  if (!receipt) {
    return (
      <div className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">
              BN254 Groth16 Proof &amp; Zero-Link Relay Inspector
            </h3>
            <p className="card-desc">
              Generate or cast an anonymous vote in the Judge Sandbox or Proposal Board to inspect live BN254 G1/G2 curve coordinates and domain-bound public inputs.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const { generated, txHash, burnerAddress, memberAddress, proposalId } =
    receipt;

  return (
    <div className="card card-highlight">
      <div className="card-header">
        <div>
          <h3 className="card-title">
            BN254 Groth16 Proof Telemetry — Proposal #{proposalId.toString()}
          </h3>
          <p className="card-desc">
            Verified on-chain via <code>env.crypto().bn254().g1_msm()</code> +{" "}
            <code>pairing_check()</code> (EIP-197 uncompressed big-endian)
          </p>
        </div>
        <span className="protocol-pill">
          Proved in Browser: {generated.proveTimeMs} ms
        </span>
      </div>

      {(memberAddress || burnerAddress || txHash) && (
        <div className="grid-2" style={{ marginBottom: 14 }}>
          {memberAddress && (
            <div className="mono-box">
              <div style={{ color: "#94a3b8", marginBottom: 4 }}>
                1. Registered Member Wallet (Hidden from Vote Tx)
              </div>
              <a
                href={stellarExpertAccountUrl(memberAddress)}
                target="_blank"
                rel="noreferrer"
              >
                {shortenAddress(memberAddress, 10, 8)} ↗
              </a>
              <div style={{ color: "#64748b", marginTop: 4 }}>
                Secret Witness Leaf Index: #{generated.leafIndex} (never leaves browser)
              </div>
            </div>
          )}
          {burnerAddress && (
            <div className="mono-box">
              <div style={{ color: "#34d399", marginBottom: 4 }}>
                2. Zero-Link Ephemeral Burner Submitter
              </div>
              <a
                href={stellarExpertAccountUrl(burnerAddress)}
                target="_blank"
                rel="noreferrer"
              >
                {shortenAddress(burnerAddress, 10, 8)} ↗
              </a>
              {txHash && (
                <div style={{ marginTop: 4 }}>
                  Vote Tx:{" "}
                  <a
                    href={stellarExpertTxUrl(txHash)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {shortenHex(txHash, 10, 8)} ↗
                  </a>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="grid-2">
        <div>
          <div className="field-label">
            Public Inputs (4 × canonical BN254 Fr &lt; r)
          </div>
          <div className="mono-box">
            <div>
              <strong>[0] merkleRoot:</strong> 0x
              {bigintToHex32(generated.merkleRoot)}
            </div>
            <div style={{ marginTop: 6 }}>
              <strong>[1] nullifierHash:</strong> 0x
              {bigintToHex32(generated.nullifierHash)}
            </div>
            <div style={{ marginTop: 6 }}>
              <strong>[2] externalNullifier:</strong> 0x
              {bigintToHex32(generated.externalNullifier)}
            </div>
            <div style={{ marginTop: 6 }}>
              <strong>[3] voteChoice:</strong>{" "}
              {CHOICE_LABELS[generated.voteChoice] ?? generated.voteChoice}
            </div>
          </div>
        </div>

        <div>
          <div className="field-label">
            Groth16 Curve Points (G1 = 64 B, G2 = 128 B EIP-197 c1‖c0)
          </div>
          <div className="mono-box">
            <div>
              <strong>π_A (Bn254G1Affine):</strong> 0x{generated.proof.aHex}
            </div>
            <div style={{ marginTop: 6 }}>
              <strong>π_B (Bn254G2Affine):</strong> 0x{generated.proof.bHex}
            </div>
            <div style={{ marginTop: 6 }}>
              <strong>π_C (Bn254G1Affine):</strong> 0x{generated.proof.cHex}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
