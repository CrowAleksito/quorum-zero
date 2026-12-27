import {
  BN254_FR_MODULUS,
  assertCanonicalFr,
  bigintToHex32,
  bytesToBigInt,
  hexToBytes,
  poseidonHash2,
} from "./poseidon.js";

export const NOTE_PREFIX = "qz-note-v1";
const STRICT_HEX32_RE = /^[0-9a-fA-F]{64}$/;

export interface QuorumIdentity {
  secret: bigint;
  nullifier: bigint;
  commitment: bigint;
  commitmentHex: string;
  note: string;
}

function randomCanonicalFieldElement(): bigint {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== "function") {
    throw new Error(
      "Secure CSPRNG (globalThis.crypto.getRandomValues) is required to generate ZK identities"
    );
  }

  // Full 254-bit uniform rejection sampling over [1, BN254_FR_MODULUS - 1] with zero modulo bias.
  const buf = new Uint8Array(32);
  for (let attempt = 0; attempt < 256; attempt++) {
    cryptoObj.getRandomValues(buf);
    // Mask top 2 bits so candidate < 2^254 (acceptance rate ~76.2% per draw against BN254 Fr).
    buf[0] = (buf[0] ?? 0) & 0x3f;
    const candidate = bytesToBigInt(buf);
    if (candidate > 0n && candidate < BN254_FR_MODULUS) {
      return candidate;
    }
  }
  throw new Error("CSPRNG rejection sampling failed to produce a canonical BN254 scalar");
}

export async function identityFromSecrets(
  secret: bigint,
  nullifier: bigint
): Promise<QuorumIdentity> {
  if (typeof secret !== "bigint" || typeof nullifier !== "bigint") {
    throw new TypeError("Identity secret and nullifier must be bigints");
  }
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
  if (typeof note !== "string") {
    throw new TypeError("Identity note must be a string");
  }
  const parts = note.trim().split(":");
  if (parts.length !== 3 || parts[0] !== NOTE_PREFIX) {
    throw new Error(
      `Invalid QuorumZero note format; expected "${NOTE_PREFIX}:<64-hex-secret>:<64-hex-nullifier>"`
    );
  }
  const rawSecret = parts[1] ?? "";
  const rawNullifier = parts[2] ?? "";
  if (!STRICT_HEX32_RE.test(rawSecret) || !STRICT_HEX32_RE.test(rawNullifier)) {
    throw new Error(
      "Identity note secret and nullifier must each be exact 64-character hexadecimal strings"
    );
  }

  return identityFromSecrets(
    bytesToBigInt(hexToBytes(rawSecret)),
    bytesToBigInt(hexToBytes(rawNullifier))
  );
}
