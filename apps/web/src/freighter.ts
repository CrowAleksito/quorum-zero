import {
  getAddress,
  isConnected,
  requestAccess,
  signTransaction,
} from "@stellar/freighter-api";
import type { TxSigner } from "@quorum-zero/sdk";

export interface FreighterConnection {
  address: string;
  signer: TxSigner;
}

export async function detectFreighterInstalled(): Promise<boolean> {
  try {
    const res = await isConnected();
    return Boolean(res.isConnected);
  } catch {
    return false;
  }
}

export async function connectFreighterWallet(): Promise<FreighterConnection> {
  const access = await requestAccess();
  if (access.error) {
    throw new Error(access.error);
  }
  const addr = access.address || (await getAddress()).address;
  if (!addr) {
    throw new Error("Freighter did not return an active Stellar public key.");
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
        signed.error || "Transaction signing rejected in Freighter."
      );
    }
    return signed.signedTxXdr;
  };

  return { address: addr, signer };
}
