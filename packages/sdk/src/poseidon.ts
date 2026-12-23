import { buildPoseidon, type PoseidonHasher } from "circomlibjs";

/** BN254 scalar field prime order `r` */
export const BN254_FR_MODULUS =
  0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001n;

/** BN254 base field prime modulus `p` */
export const BN254_FP_MODULUS =
  0x30644e72e131a029b85045b68181585d97816a916871ca8d3c208c16d87cfd47n;

let poseidonPromise: Promise<PoseidonHasher> | null = null;

export function getPoseidon(): Promise<PoseidonHasher> {
  if (!poseidonPromise) {
    poseidonPromise = buildPoseidon();
  }
  return poseidonPromise;
}

export function assertCanonicalFr(value: bigint, label = "scalar"): void {
  if (value < 0n || value >= BN254_FR_MODULUS) {
    throw new RangeError(
      `Non-canonical BN254 Fr ${label}: must satisfy 0 <= x < r`
    );
  }
}

export function bigintToBytes32(value: bigint): Uint8Array {
  if (value < 0n) {
    throw new RangeError(`Cannot encode negative bigint: ${value}`);
  }
  const hex = value.toString(16).padStart(64, "0");
  if (hex.length !== 64) {
    throw new RangeError(`BigInt overflows 32 bytes: ${value}`);
  }
  return hexToBytes(hex);
}

export function bytesToBigInt(bytes: Uint8Array): bigint {
  if (bytes.length === 0) {
    return 0n;
  }
  return BigInt("0x" + bytesToHex(bytes));
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hexInput: string): Uint8Array {
  const clean = hexInput.startsWith("0x") ? hexInput.slice(2) : hexInput;
  if (clean.length % 2 !== 0) {
    throw new Error(`Invalid odd-length hex string (${clean.length})`);
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    const byteVal = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(byteVal)) {
      throw new Error(`Invalid hex character at offset ${i * 2}`);
    }
    out[i] = byteVal;
  }
  return out;
}

export function bigintToHex32(value: bigint): string {
  return bytesToHex(bigintToBytes32(value));
}

/**
 * Computes `Poseidon(2)([left, right])` over BN254Fr, matching `soroban-poseidon`
 * `PoseidonSponge::<3, Bn254Fr>` and `circomlib`'s `Poseidon(2)` bit-for-bit.
 */
export async function poseidonHash2(left: bigint, right: bigint): Promise<bigint> {
  assertCanonicalFr(left, "left");
  assertCanonicalFr(right, "right");
  const poseidon = await getPoseidon();
  return BigInt(poseidon.F.toString(poseidon([left, right])));
}

export async function computeExternalNullifier(
  domainId: bigint,
  proposalId: bigint
): Promise<bigint> {
  return poseidonHash2(domainId, proposalId);
}

export async function computeNullifierHash(
  identityNullifier: bigint,
  externalNullifier: bigint
): Promise<bigint> {
  return poseidonHash2(identityNullifier, externalNullifier);
}
