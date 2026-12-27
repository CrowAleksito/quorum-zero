import {
  getAddress,
  getNetworkDetails,
  isConnected,
  requestAccess,
  signTransaction,
} from "@stellar/freighter-api";
import { Networks } from "@stellar/stellar-sdk";
import type { TxSigner } from "@quorum-zero/sdk";

export interface FreighterConnection {
  address: string;
  signer: TxSigner;
}

function formatFreighterError(err: unknown, fallback: string): string {
  if (!err) return fallback;
  if (typeof err === "string") return err;
  if (typeof err === "object" && "message" in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === "string" && msg.trim().length > 0) {
      return msg;
    }
  }
  return fallback;
}

export async function detectFreighterInstalled(): Promise<boolean> {
  try {
    const res = await isConnected();
    return Boolean(res.isConnected);
  } catch {
    return false;
  }
}

export async function connectFreighterWallet(
  expectedNetworkPassphrase: string = Networks.TESTNET
): Promise<FreighterConnection> {
  const connected = await isConnected().catch(() => ({ isConnected: false }));
  if (!connected.isConnected) {
    throw new Error(
      "Varial / Freighter browser extension was not detected. Install or unlock it, or click '⚡ 1-Click Testnet Wallet' to test immediately without an extension."
    );
  }

  const access = await requestAccess();
  if (access.error) {
    throw new Error(
      formatFreighterError(
        access.error,
        "Wallet access request was declined in Varial / Freighter."
      )
    );
  }

  const netDetails = await getNetworkDetails().catch(() => null);
  if (
    netDetails &&
    !netDetails.error &&
    netDetails.networkPassphrase &&
    netDetails.networkPassphrase !== expectedNetworkPassphrase
  ) {
    throw new Error(
      `Varial / Freighter is currently set to "${netDetails.network || "another network"}". Switch your wallet network to Stellar Testnet and reconnect.`
    );
  }

  const addr = access.address || (await getAddress()).address;
  if (!addr) {
    throw new Error(
      "Varial / Freighter did not return an active Stellar public key."
    );
  }

  const signer: TxSigner = async (
    txXdr: string,
    networkPassphrase: string
  ): Promise<string> => {
    const signed = await signTransaction(txXdr, {
      networkPassphrase,
      address: addr,
    });
    if (signed.error || !signed.signedTxXdr) {
      throw new Error(
        formatFreighterError(
          signed.error,
          "Transaction signing was cancelled in Varial / Freighter."
        )
      );
    }
    return signed.signedTxXdr;
  };

  return { address: addr, signer };
}
