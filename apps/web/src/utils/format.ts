export const STROOPS_PER_XLM = 10_000_000n;

export function formatXlm(stroops: bigint): string {
  const whole = stroops / STROOPS_PER_XLM;
  const frac = stroops % STROOPS_PER_XLM;
  const wholeStr = whole.toLocaleString("en-US");
  if (frac === 0n) {
    return `${wholeStr} XLM`;
  }
  const fracStr = frac.toString().padStart(7, "0").replace(/0+$/, "").slice(0, 4);
  return `${wholeStr}.${fracStr} XLM`;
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

export function stellarExpertTxUrl(txHash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${txHash}`;
}

export function stellarExpertContractUrl(contractId: string): string {
  return `https://stellar.expert/explorer/testnet/contract/${contractId}`;
}

export function stellarExpertAccountUrl(accountId: string): string {
  return `https://stellar.expert/explorer/testnet/account/${accountId}`;
}
