import { Address, Networks, StrKey } from "@stellar/stellar-sdk";

export interface PoseidonField {
  toString(element: unknown, radix?: number): string;
  toObject(element: unknown): bigint;
}

export interface PoseidonHasher {
  (inputs: readonly (bigint | number | string)[]): unknown;
  F: PoseidonField;
}

/** BN254 scalar field prime order `r` */
export const BN254_FR_MODULUS =
  0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001n;

/** BN254 base field prime modulus `p` */
export const BN254_FP_MODULUS =
  0x30644e72e131a029b85045b68181585d97816a916871ca8d3c208c16d87cfd47n;

export const MAX_U64 = 0xffff_ffff_ffff_ffffn;

const EVEN_HEX_RE = /^[0-9a-fA-F]*$/;

let poseidonPromise: Promise<PoseidonHasher> | null = null;

export function getPoseidon(): Promise<PoseidonHasher> {
  if (!poseidonPromise) {
    poseidonPromise = import("circomlibjs")
      .then((m) => m.buildPoseidon())
      .catch((err: unknown) => {
        poseidonPromise = null;
        throw err;
      });
  }
  return poseidonPromise;
}

export function assertCanonicalFr(value: bigint, label = "scalar"): void {
  if (typeof value !== "bigint") {
    throw new TypeError(`Expected bigint for ${label}, received ${typeof value}`);
  }
  if (value < 0n || value >= BN254_FR_MODULUS) {
    throw new RangeError(
      `Non-canonical BN254 Fr ${label}: must satisfy 0 <= x < r`
    );
  }
}

export function assertU64(value: bigint, label = "u64"): void {
  if (typeof value !== "bigint") {
    throw new TypeError(`Expected bigint for ${label}, received ${typeof value}`);
  }
  if (value < 0n || value > MAX_U64) {
    throw new RangeError(`Out-of-range u64 ${label}: must satisfy 0 <= x <= 2^64-1`);
  }
}

export function bigintToBytes32(value: bigint): Uint8Array {
  if (typeof value !== "bigint") {
    throw new TypeError(`Expected bigint, received ${typeof value}`);
  }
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
  if (typeof hexInput !== "string") {
    throw new TypeError("Hex input must be a string");
  }
  const clean =
    hexInput.startsWith("0x") || hexInput.startsWith("0X")
      ? hexInput.slice(2)
      : hexInput;
  if (clean.length % 2 !== 0) {
    throw new Error(`Invalid odd-length hex string (${clean.length})`);
  }
  if (!EVEN_HEX_RE.test(clean)) {
    throw new Error("Invalid non-hexadecimal character in hex string");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bigintToHex32(value: bigint): string {
  return bytesToHex(bigintToBytes32(value));
}

async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("WebCrypto SubtleCrypto SHA-256 is unavailable in this environment");
  }
  const copy = new Uint8Array(data.length);
  copy.set(data);
  const digest = await subtle.digest("SHA-256", copy.buffer);
  return new Uint8Array(digest);
}

export interface ContractDomainParams {
  contractId: string;
  domainId: bigint;
  networkPassphrase?: string;
  /** Optional raw 32-byte ledger `network_id` override (e.g. `new Uint8Array(32)` for local Rust unit-test fixtures). */
  networkIdBytes?: Uint8Array;
}

/**
 * Computes the cross-contract and cross-network domain separator tag matching
 * `merkle::compute_contract_domain_tag` on Soroban Protocol 30 bit-for-bit:
 * `SHA256(network_id || contract_address.to_xdr() || domain_id_be8) & ((1 << 253) - 1)`
 */
export async function computeContractDomainTag(
  params: ContractDomainParams
): Promise<bigint> {
  if (!StrKey.isValidContract(params.contractId)) {
    throw new Error(`Invalid Soroban contract ID: ${params.contractId}`);
  }
  assertU64(params.domainId, "domainId");

  let networkId: Uint8Array;
  if (params.networkIdBytes) {
    if (params.networkIdBytes.length !== 32) {
      throw new RangeError("networkIdBytes must be exactly 32 bytes");
    }
    networkId = params.networkIdBytes;
  } else {
    const passphrase = params.networkPassphrase ?? Networks.TESTNET;
    networkId = await sha256Bytes(new TextEncoder().encode(passphrase));
  }

  const addrXdr = Uint8Array.from(
    new Address(params.contractId).toScVal().toXDR()
  );
  const domainBuf = new ArrayBuffer(8);
  new DataView(domainBuf).setBigUint64(0, params.domainId, false);
  const domainBe8 = new Uint8Array(domainBuf);

  const preimage = new Uint8Array(
    networkId.length + addrXdr.length + domainBe8.length
  );
  preimage.set(networkId, 0);
  preimage.set(addrXdr, networkId.length);
  preimage.set(domainBe8, networkId.length + addrXdr.length);

  const digest = await sha256Bytes(preimage);
  digest[0] = (digest[0] ?? 0) & 0x1f;
  return bytesToBigInt(digest);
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

export interface ExternalNullifierContext {
  contractId: string;
  networkPassphrase?: string;
  networkIdBytes?: Uint8Array;
}

/**
 * Computes the proposal-scoped external nullifier:
 * `Poseidon(2)([computeContractDomainTag(network, contractId, domainId), proposalId])`.
 */
export async function computeExternalNullifier(
  domainId: bigint,
  proposalId: bigint,
  context: ExternalNullifierContext
): Promise<bigint> {
  assertU64(domainId, "domainId");
  assertU64(proposalId, "proposalId");
  const domainTag = await computeContractDomainTag({
    contractId: context.contractId,
    domainId,
    networkPassphrase: context.networkPassphrase,
    networkIdBytes: context.networkIdBytes,
  });
  return poseidonHash2(domainTag, proposalId);
}

export async function computeNullifierHash(
  identityNullifier: bigint,
  externalNullifier: bigint
): Promise<bigint> {
  return poseidonHash2(identityNullifier, externalNullifier);
}
