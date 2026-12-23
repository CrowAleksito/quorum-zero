import {
  assertCanonicalFr,
  bigintToHex32,
  bytesToBigInt,
  hexToBytes,
  poseidonHash2,
} from "./poseidon.js";

export const NOTE_PREFIX = "qz-note-v1";

export interface QuorumIdentity {
  secret: bigint;
  nullifier: bigint;
  commitment: bigint;
  commitmentHex: string;
  note: string;
}

function randomCanonicalFieldElement(): bigint {
  // 31 random bytes = 248 bits < 254-bit BN254 Fr modulus, zero modulo bias.
  const buf = new Uint8Array(31);
  globalThis.crypto.getRandomValues(buf);
  const candidate = bytesToBigInt(buf);
  return candidate === 0n ? 1n : candidate;
}

export async function identityFromSecrets(
  secret: bigint,
  nullifier: bigint
): Promise<QuorumIdentity> {
  if (secret <= 0n || nullifier <= 0n) {
    throw new RangeError("Identity secret and nullifier must be strictly positive");
  }
  assertCanonicalFr(secret, "identitySecret");
  assertCanonicalFr(nullifier, "identityNullifier");

  const commitment = await poseidonHash2(secret, nullifier);
  const secretHex = bigintToHex32(secret);
  const nullifierHex = bigintToHex32(nullifier);
  const commitmentHex = bigintToHex32(commitment);

  return {
    secret,
    nullifier,
    commitment,
    commitmentHex,
    note: `${NOTE_PREFIX}:${secretHex}:${nullifierHex}`,
  };
}

export async function generateIdentity(): Promise<QuorumIdentity> {
  const secret = randomCanonicalFieldElement();
  const nullifier = randomCanonicalFieldElement();
  return identityFromSecrets(secret, nullifier);
}

export async function parseIdentityNote(note: string): Promise<QuorumIdentity> {
  const parts = note.trim().split(":");
  if (parts.length !== 3 || parts[0] !== NOTE_PREFIX) {
    throw new Error(
      `Invalid QuorumZero note format; expected "${NOTE_PREFIX}:<secretHex>:<nullifierHex>"`
    );
  }
  const secretBytes = hexToBytes(parts[1] ?? "");
  const nullifierBytes = hexToBytes(parts[2] ?? "");
  if (secretBytes.length !== 32 || nullifierBytes.length !== 32) {
    throw new Error("Identity note secret and nullifier must each be 32-byte hex values");
  }
  return identityFromSecrets(
    bytesToBigInt(secretBytes),
    bytesToBigInt(nullifierBytes)
  );
}
