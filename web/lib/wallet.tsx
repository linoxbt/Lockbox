"use client";
// Wallet connection through Stellar Wallets Kit (Freighter, xBull, Albedo, …).
//
// Every action in Lockbox is a one-signer transaction, so the wallet only
// ever signs an ordinary transaction envelope (signTransaction). It never
// has to understand a W address or sign someone else's auth entry.
//
// Automated browser tests inject a testnet secret as
// `window.__lockboxTestSecret` before the page loads; that adds a local
// keypair module. The hook exists only in development builds, or in a
// production build made with NEXT_PUBLIC_TEST_WALLET=1 for testing: a normal
// production build compiles it out. Nothing in the app ever reads or stores
// a secret otherwise.

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { CONFIG, onNetworkChange } from "./config.ts";

declare global {
  interface Window {
    __lockboxTestSecret?: string;
  }
}

type Kit = typeof import("@creit.tech/stellar-wallets-kit/sdk").StellarWalletsKit;
let kitPromise: Promise<Kit> | null = null;
// The kit is set up for one network: build it again after a switch.
onNetworkChange(() => { kitPromise = null; });
const TEST_MODULE_ID = "lockbox-test-keypair";
// Never on mainnet: the injected key signs whatever it is handed.
const testHook = () => !CONFIG.mainnet && (process.env.NODE_ENV !== "production" || process.env.NEXT_PUBLIC_TEST_WALLET === "1");
const testSecret = () => (testHook() && typeof window !== "undefined" ? window.__lockboxTestSecret : undefined);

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
    const secret = testSecret();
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
    StellarWalletsKit.init({ modules, network: CONFIG.mainnet ? types.Networks.PUBLIC : types.Networks.TESTNET });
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

/**
 * Signs with the connected wallet, then checks the result: the transaction
 * must be the one we prepared, signed by `address` for this network. A wallet
 * set to another account or network produces a signature that doesn't verify
 * here, and the user gets a clear message instead of a network rejection.
 */
export async function signXdr(xdr: string, address: string): Promise<string> {
  let signedTxXdr: string;
  try {
    ({ signedTxXdr } = await (await kit()).signTransaction(xdr, { networkPassphrase: CONFIG.passphrase, address }));
  } catch (e) {
    throw walletError(e);
  }
  const sdk = await import("@stellar/stellar-sdk");
  const sent = sdk.TransactionBuilder.fromXDR(xdr, CONFIG.passphrase);
  let signed: ReturnType<typeof sdk.TransactionBuilder.fromXDR>;
  try {
    signed = sdk.TransactionBuilder.fromXDR(signedTxXdr, CONFIG.passphrase);
  } catch {
    throw new Error(`The wallet returned something that isn't a ${CONFIG.networkLabel} transaction.`);
  }
  const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  const hash = signed.hash();
  if (hex(hash) !== hex(sent.hash())) throw new Error("The wallet changed the transaction before signing it. Nothing was sent.");
  const kp = sdk.Keypair.fromPublicKey(address);
  if (!signed.signatures.some((sig) => kp.verify(hash, sig.signature))) {
    throw new Error(`The wallet didn't sign as the connected account on ${CONFIG.networkLabel}. Check the wallet's account and network.`);
  }
  return signedTxXdr;
}

/**
 * The wallet the visitor connected, kept so a reload doesn't disconnect them (D-078): which wallet (the kit's module
 * id) and the public address it gave. Nothing secret: every signature still goes through the wallet, and signXdr
 * refuses one that isn't from this address on this network.
 */
const SAVED_KEY = "lockbox-wallet";
const isG = (a: unknown): a is string => typeof a === "string" && /^G[A-Z2-7]{55}$/.test(a);

function saved(): { id: string; address: string } | null {
  try {
    const v = JSON.parse(localStorage.getItem(SAVED_KEY) ?? "null") as { id?: unknown; address?: unknown } | null;
    return v && typeof v.id === "string" && isG(v.address) ? { id: v.id, address: v.address } : null;
  } catch {
    return null;
  }
}

function save(v: { id: string; address: string } | null): void {
  try {
    if (v) localStorage.setItem(SAVED_KEY, JSON.stringify(v));
    else localStorage.removeItem(SAVED_KEY);
  } catch { /* storage off: the connection lasts this page load */ }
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

  // Reconnect after a reload, without opening any wallet window: select the same wallet and take the address it
  // gave. A test keypair is restored only where the test hook exists.
  useEffect(() => {
    const v = saved();
    if (!v || (v.id === TEST_MODULE_ID && !testSecret())) return;
    let live = true;
    void (async () => {
      try {
        const k = await kit();
        k.setWallet(v.id);
        if (live) setAddress((a) => a ?? v.address);
      } catch {
        save(null);
      }
    })();
    return () => { live = false; };
  }, []);

  const connect = useCallback(async () => {
    setConnecting(true);
    setError(null);
    try {
      const k = await kit();
      let a: string;
      if (testSecret()) {
        k.setWallet(TEST_MODULE_ID);
        ({ address: a } = await k.fetchAddress());
      } else {
        ({ address: a } = await k.authModal());
      }
      // A wallet set to the other network would sign transactions this network rejects: say so now, not after
      // the first signature (audit B9). Wallets that can't report their network are let through.
      const net = await k.getNetwork().catch(() => null);
      if (net?.networkPassphrase && net.networkPassphrase !== CONFIG.passphrase) {
        setError(`Your wallet is set to a different Stellar network. Switch it to ${CONFIG.mainnet ? "Mainnet (Public)" : "Testnet"}, then connect again.`);
        return;
      }
      setAddress(a);
      save({ id: k.selectedModule.productId, address: a });
    } catch (e) {
      const msg = walletError(e).message;
      // Closing the wallet window is a choice, not a failure.
      setError(/closed the modal|user (closed|rejected|cancel)/i.test(msg) ? "No wallet connected: the wallet window was closed." : msg);
    } finally {
      setConnecting(false);
    }
  }, []);

  const disconnect = useCallback(() => {
    setAddress(null);
    save(null);
    void kit().then((k) => k.disconnect()).catch(() => { /* nothing to close */ });
  }, []);

  return <Ctx.Provider value={{ address, connecting, error, connect, disconnect }}>{children}</Ctx.Provider>;
}

export function useWallet(): WalletState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useWallet outside WalletProvider");
  return v;
}
