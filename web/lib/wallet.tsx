"use client";
// Wallet connection through Stellar Wallets Kit (Freighter, xBull, Albedo, …).
//
// Every action in Lockbox is a one-signer transaction, so the wallet only
// ever signs an ordinary transaction envelope (signTransaction). It never
// has to understand a W address or sign someone else's auth entry.
//
// Automated browser tests inject a testnet secret as
// `window.__lockboxTestSecret` before the page loads; that adds a local
// keypair module. Nothing in the app ever reads or stores a secret otherwise.

import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { CONFIG } from "./config.ts";

declare global {
  interface Window {
    __lockboxTestSecret?: string;
  }
}

type Kit = typeof import("@creit.tech/stellar-wallets-kit/sdk").StellarWalletsKit;
let kitPromise: Promise<Kit> | null = null;
const TEST_MODULE_ID = "lockbox-test-keypair";

async function kit(): Promise<Kit> {
  kitPromise ??= (async () => {
    const [{ StellarWalletsKit }, { FreighterModule }, { xBullModule }, { AlbedoModule }, types, sdk] = await Promise.all([
      import("@creit.tech/stellar-wallets-kit/sdk"),
      import("@creit.tech/stellar-wallets-kit/modules/freighter"),
      import("@creit.tech/stellar-wallets-kit/modules/xbull"),
      import("@creit.tech/stellar-wallets-kit/modules/albedo"),
      import("@creit.tech/stellar-wallets-kit/types"),
      import("@stellar/stellar-sdk"),
    ]);
    const modules: import("@creit.tech/stellar-wallets-kit/types").ModuleInterface[] = [
      new FreighterModule(), new xBullModule(), new AlbedoModule(),
    ];
    const secret = window.__lockboxTestSecret;
    if (secret) {
      const kp = sdk.Keypair.fromSecret(secret);
      modules.unshift({
        moduleType: types.ModuleType.HOT_WALLET,
        productId: TEST_MODULE_ID,
        productName: "Test keypair (automation)",
        productUrl: "https://stellar.org",
        productIcon: "",
        isAvailable: async () => true,
        getAddress: async () => ({ address: kp.publicKey() }),
        signTransaction: async (xdr: string, opts?: { networkPassphrase?: string }) => {
          const tx = sdk.TransactionBuilder.fromXDR(xdr, opts?.networkPassphrase ?? CONFIG.passphrase);
          tx.sign(kp);
          return { signedTxXdr: tx.toXDR(), signerAddress: kp.publicKey() };
        },
        signAuthEntry: async () => { throw new Error("not used by Lockbox"); },
        signMessage: async () => { throw new Error("not used by Lockbox"); },
        getNetwork: async () => ({ network: "testnet", networkPassphrase: CONFIG.passphrase }),
      } as import("@creit.tech/stellar-wallets-kit/types").ModuleInterface);
    }
    StellarWalletsKit.init({ modules, network: types.Networks.TESTNET });
    return StellarWalletsKit;
  })();
  return kitPromise;
}

/** Wallets Kit rejects with plain {code, message} objects; make them readable. */
function walletError(e: unknown): Error {
  if (e instanceof Error) return e;
  if (e && typeof e === "object" && "message" in e) return new Error(String((e as { message: unknown }).message));
  return new Error(String(e));
}

export async function signXdr(xdr: string, address: string): Promise<string> {
  try {
    const { signedTxXdr } = await (await kit()).signTransaction(xdr, { networkPassphrase: CONFIG.passphrase, address });
    return signedTxXdr;
  } catch (e) {
    throw walletError(e);
  }
}

interface WalletState {
  address: string | null;
  connecting: boolean;
  error: string | null;
  connect: () => Promise<void>;
  disconnect: () => void;
}

const Ctx = createContext<WalletState | null>(null);

export function WalletProvider({ children }: { children: ReactNode }) {
  const [address, setAddress] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const connect = useCallback(async () => {
    setConnecting(true);
    setError(null);
    try {
      const k = await kit();
      let a: string;
      if (window.__lockboxTestSecret) {
        k.setWallet(TEST_MODULE_ID);
        ({ address: a } = await k.fetchAddress());
      } else {
        ({ address: a } = await k.authModal());
      }
      setAddress(a);
    } catch (e) {
      setError(walletError(e).message);
    } finally {
      setConnecting(false);
    }
  }, []);

  const disconnect = useCallback(() => {
    setAddress(null);
  }, []);

  return <Ctx.Provider value={{ address, connecting, error, connect, disconnect }}>{children}</Ctx.Provider>;
}

export function useWallet(): WalletState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useWallet outside WalletProvider");
  return v;
}
