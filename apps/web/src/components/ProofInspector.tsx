import type { GeneratedVoteProof } from "@quorum-zero/sdk";
import { bigintToHex32 } from "@quorum-zero/sdk";
import { IconArrowUpRight, IconShield, IconUnlink } from "./Icons";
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
        <div className="card-header" style={{ marginBottom: 0 }}>
          <div>
            <div className="section-eyebrow">Cryptographic Telemetry</div>
            <h3 className="card-title">
              BN254 Groth16 Proof &amp; Zero-Link Relay Inspector
            </h3>
            <p className="card-desc">
              Cast an anonymous ballot in the Judge Sandbox or Proposal Board to
              inspect live EIP-197 BN254 G1/G2 curve coordinates, domain-bound
              public inputs, and zero-link wallet separation.
            </p>
          </div>
          <span className="badge badge-lilac">Awaiting Ballot</span>
        </div>
      </div>
    );
  }

  const { generated, txHash, burnerAddress, memberAddress, proposalId } =
    receipt;

  return (
    <div className="card card-featured">
      <div className="card-header">
        <div>
          <div className="section-eyebrow">
            Verified On-Chain Multi-Pairing Telemetry
          </div>
          <h3 className="card-title">
            BN254 Groth16 Proof Matrix — Proposal #{proposalId.toString()}
          </h3>
          <p className="card-desc">
            Verified inside Soroban Protocol 30 via{" "}
            <code>env.crypto().bn254().g1_msm()</code> +{" "}
            <code>pairing_check()</code> using uncompressed big-endian EIP-197
            encoding.
          </p>
        </div>
        <span className="badge badge-lilac" style={{ padding: "6px 11px" }}>
          <IconShield size={13} />
          Proved in Browser: {generated.proveTimeMs} ms
        </span>
      </div>

      {(memberAddress || burnerAddress) && (
        <div className="zerolink-bridge">
          <div className="mono-box">
            <div
              style={{
                fontSize: 11,
                textTransform: "uppercase",
                letterSpacing: "0.06em",
                color: "var(--text-muted)",
                marginBottom: 6,
              }}
            >
              01 · Enrolled Member Wallet (Never Signs Vote)
            </div>
            {memberAddress ? (
              <a
                className="ext-link"
                href={stellarExpertAccountUrl(memberAddress)}
                target="_blank"
                rel="noreferrer"
                style={{ color: "var(--text-primary)", fontWeight: 600 }}
              >
                {shortenAddress(memberAddress, 10, 8)}
                <IconArrowUpRight size={11} />
              </a>
            ) : (
              <span>Local Vault Identity</span>
            )}
            <div style={{ color: "var(--text-muted)", marginTop: 6 }}>
              Private Witness Leaf: #{generated.leafIndex} (stays in browser)
            </div>
          </div>

          <div className="zerolink-divider">
            <IconUnlink size={16} />
            <span>Zero On-Chain Link</span>
          </div>

          <div className="mono-box">
            <div
              style={{
                fontSize: 11,
                textTransform: "uppercase",
                letterSpacing: "0.06em",
                color: "var(--status-emerald)",
                marginBottom: 6,
              }}
            >
              02 · Disposable Burner Submitter
            </div>
            {burnerAddress && (
              <a
                className="ext-link"
                href={stellarExpertAccountUrl(burnerAddress)}
                target="_blank"
                rel="noreferrer"
                style={{ color: "var(--text-primary)", fontWeight: 600 }}
              >
                {shortenAddress(burnerAddress, 10, 8)}
                <IconArrowUpRight size={11} />
              </a>
            )}
            {txHash && (
              <div style={{ marginTop: 6 }}>
                Pairing Tx:{" "}
                <a
                  className="ext-link"
                  href={stellarExpertTxUrl(txHash)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {shortenHex(txHash, 10, 8)}
                  <IconArrowUpRight size={11} />
                </a>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="grid-2">
        <div>
          <div className="field-label">
            Public Inputs (4 × Canonical BN254 Fr &lt; r)
          </div>
          <div className="mono-box">
            <div>
              <strong style={{ color: "var(--text-primary)" }}>
                [0] merkleRoot:
              </strong>{" "}
              0x{bigintToHex32(generated.merkleRoot)}
            </div>
            <div style={{ marginTop: 8 }}>
              <strong style={{ color: "var(--text-primary)" }}>
                [1] nullifierHash:
              </strong>{" "}
              0x{bigintToHex32(generated.nullifierHash)}
            </div>
            <div style={{ marginTop: 8 }}>
              <strong style={{ color: "var(--text-primary)" }}>
                [2] externalNullifier:
              </strong>{" "}
              0x{bigintToHex32(generated.externalNullifier)}
            </div>
            <div style={{ marginTop: 8 }}>
              <strong style={{ color: "var(--text-primary)" }}>
                [3] voteChoice:
              </strong>{" "}
              <span style={{ color: "var(--stellar-gold-text)" }}>
                {CHOICE_LABELS[generated.voteChoice] ?? generated.voteChoice}
              </span>
            </div>
          </div>
        </div>

        <div>
          <div className="field-label">
            Groth16 Curve Points (G1 = 64 B, G2 = 128 B EIP-197 c1‖c0)
          </div>
          <div className="mono-box">
            <div>
              <strong style={{ color: "var(--text-primary)" }}>
                π_A (Bn254G1Affine):
              </strong>{" "}
              0x{generated.proof.aHex}
            </div>
            <div style={{ marginTop: 8 }}>
              <strong style={{ color: "var(--text-primary)" }}>
                π_B (Bn254G2Affine):
              </strong>{" "}
              0x{generated.proof.bHex}
            </div>
            <div style={{ marginTop: 8 }}>
              <strong style={{ color: "var(--text-primary)" }}>
                π_C (Bn254G1Affine):
              </strong>{" "}
              0x{generated.proof.cHex}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
