import { StrKey } from "@stellar/stellar-sdk";

export const STROOPS_PER_XLM = 10_000_000n;

export function formatXlm(stroops: bigint): string {
  const isNegative = stroops < 0n;
  const abs = isNegative ? -stroops : stroops;
  const sign = isNegative ? "-" : "";

  const whole = abs / STROOPS_PER_XLM;
  const frac = abs % STROOPS_PER_XLM;
  const wholeStr = whole.toLocaleString("en-US");
  if (frac === 0n) {
    return `${sign}${wholeStr} XLM`;
  }
  const fullFrac = frac.toString().padStart(7, "0");
  const trimmedFour = fullFrac.slice(0, 4).replace(/0+$/, "");
  const fracStr =
    trimmedFour.length > 0 ? trimmedFour : fullFrac.replace(/0+$/, "");
  return `${sign}${wholeStr}.${fracStr} XLM`;
}

export function xlmToStroops(xlmInput: string): bigint {
  const trimmed = xlmInput.trim();
  if (!/^\d+(\.\d{1,7})?$/.test(trimmed)) {
    throw new Error("Enter a valid XLM amount (up to 7 decimal places).");
  }
  const [wholePart = "0", fracPart = ""] = trimmed.split(".");
  const paddedFrac = fracPart.padEnd(7, "0");
  return BigInt(wholePart) * STROOPS_PER_XLM + BigInt(paddedFrac);
}

export function isValidStellarRecipient(address: string): boolean {
  return (
    StrKey.isValidEd25519PublicKey(address) || StrKey.isValidContract(address)
  );
}

export function shortenAddress(addr: string, head = 6, tail = 5): string {
  if (!addr || addr.length <= head + tail + 3) {
    return addr || "—";
  }
  return `${addr.slice(0, head)}…${addr.slice(-tail)}`;
}

export function shortenHex(hex: string, head = 10, tail = 8): string {
  const normalized = hex.startsWith("0x") ? hex : `0x${hex}`;
  if (normalized.length <= head + tail + 3) {
    return normalized;
  }
  return `${normalized.slice(0, head)}…${normalized.slice(-tail)}`;
}

export function bigintToShortHex(value: bigint): string {
  const hex = value.toString(16).padStart(64, "0");
  return shortenHex(hex, 12, 8);
}

export function formatDeadlineStatus(deadlineUnixSecs: bigint): {
  expired: boolean;
  label: string;
} {
  const nowSecs = BigInt(Math.floor(Date.now() / 1000));
  if (nowSecs > deadlineUnixSecs) {
    return { expired: true, label: "Voting window ended" };
  }
  const remaining = Number(deadlineUnixSecs - nowSecs);
  if (remaining >= 86_400) {
    const days = Math.floor(remaining / 86_400);
    const hours = Math.floor((remaining % 86_400) / 3_600);
    return { expired: false, label: `${days}d ${hours}h left` };
  }
  if (remaining >= 3_600) {
    const hours = Math.floor(remaining / 3_600);
    const mins = Math.floor((remaining % 3_600) / 60);
    return { expired: false, label: `${hours}h ${mins}m left` };
  }
  const mins = Math.max(1, Math.ceil(remaining / 60));
  return { expired: false, label: `${mins}m left` };
}

export function stellarExpertTxUrl(txHash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${txHash}`;
}

export function stellarExpertContractUrl(contractId: string): string {
  return `https://stellar.expert/explorer/testnet/contract/${contractId}`;
}

export function stellarExpertAccountUrl(address: string): string {
  if (StrKey.isValidContract(address)) {
    return stellarExpertContractUrl(address);
  }
  return `https://stellar.expert/explorer/testnet/account/${address}`;
}
