// Spike check 6: build a USDC SAC `transfer(from, W, amount)` in the browser
// and sign it through Stellar Wallets Kit. The page never asks the wallet to
// understand a W address: it builds the contract call itself, and the wallet
// only signs an ordinary Soroban transaction envelope.
//
// Query string: ?sac=C...&w=W...&amount=<stroops>
// Automated runs (scripts/spike/browser.ts) inject a testnet-only keypair
// module through `window.__spikeKeypair`; with a real wallet installed the
// same page works by clicking "Pay with wallet".

import {
  Address,
  Contract,
  Keypair,
  nativeToScVal,
  rpc,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { StellarWalletsKit } from "@creit.tech/stellar-wallets-kit/sdk";
import { FreighterModule } from "@creit.tech/stellar-wallets-kit/modules/freighter";
import { xBullModule } from "@creit.tech/stellar-wallets-kit/modules/xbull";
import { AlbedoModule } from "@creit.tech/stellar-wallets-kit/modules/albedo";
import { ModuleType, Networks, type ModuleInterface } from "@creit.tech/stellar-wallets-kit/types";
import { fromW, TESTNET } from "@lockbox/core";

declare global {
  interface Window {
    __spikeKeypair?: string; // testnet secret, automated runs only
    __spikeResult?: { ok: boolean; hash?: string; error?: string };
  }
}

const KEYPAIR_ID = "spike-keypair";

/** Minimal Wallets Kit module backed by a local keypair (testnet automation only). */
class KeypairModule implements ModuleInterface {
  moduleType = ModuleType.HOT_WALLET;
  productId = KEYPAIR_ID;
  productName = "Spike keypair (testnet)";
  productUrl = "https://stellar.org";
  productIcon = "";
  private readonly kp: Keypair;
  constructor(kp: Keypair) { this.kp = kp; }
  async isAvailable() { return true; }
  async getAddress() { return { address: this.kp.publicKey() }; }
  async signTransaction(xdr: string, opts?: { networkPassphrase?: string }) {
    const tx = TransactionBuilder.fromXDR(xdr, opts?.networkPassphrase ?? TESTNET.passphrase);
    tx.sign(this.kp);
    return { signedTxXdr: tx.toXDR(), signerAddress: this.kp.publicKey() };
  }
  async signAuthEntry(): Promise<never> { throw new Error("not supported in spike"); }
  async signMessage(): Promise<never> { throw new Error("not supported in spike"); }
  async getNetwork() { return { network: "testnet", networkPassphrase: TESTNET.passphrase }; }
}

const $ = (id: string) => document.getElementById(id)!;
const log = (msg: string) => { $("log").textContent += msg + "\n"; };

async function pay(): Promise<void> {
  const q = new URLSearchParams(location.search);
  const sac = q.get("sac") ?? TESTNET.usdc.sac;
  const w = q.get("w") ?? "";
  const amount = BigInt(q.get("amount") ?? "0");
  const { contractId, id } = fromW(w); // validates the W before anything is signed
  log(`paying ${amount} stroops to ${w}\n  = lockbox ${contractId}, invoice ${id}`);

  // The modal connects a wallet and returns its address; selecting a module in
  // code needs an explicit fetchAddress() before getAddress()/signing work.
  let from: string;
  if (window.__spikeKeypair) {
    StellarWalletsKit.setWallet(KEYPAIR_ID);
    ({ address: from } = await StellarWalletsKit.fetchAddress());
  } else {
    ({ address: from } = await StellarWalletsKit.authModal());
  }
  log(`signer ${from}`);

  const server = new rpc.Server(TESTNET.rpcUrl);
  const account = await server.getAccount(from);
  const op = new Contract(sac).call(
    "transfer",
    new Address(from).toScVal(),
    new Address(w).toScVal(), // ScAddress::MuxedContract, built by the page, not the wallet
    nativeToScVal(amount, { type: "i128" }),
  );
  const tx = new TransactionBuilder(account, { fee: "1000000", networkPassphrase: TESTNET.passphrase })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const prepared = await server.prepareTransaction(tx);

  const { signedTxXdr } = await StellarWalletsKit.signTransaction(prepared.toXDR(), {
    networkPassphrase: TESTNET.passphrase,
    address: from,
  });
  const sent = await server.sendTransaction(TransactionBuilder.fromXDR(signedTxXdr, TESTNET.passphrase));
  if (sent.status === "ERROR") throw new Error(`send failed: ${JSON.stringify(sent.errorResult)}`);
  log(`submitted ${sent.hash}`);

  const final = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (final.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`tx ${sent.hash}: ${final.status}`);
  log(`confirmed in ledger ${final.ledger}`);
  window.__spikeResult = { ok: true, hash: sent.hash };
}

const modules: ModuleInterface[] = [new FreighterModule(), new xBullModule(), new AlbedoModule()];
if (window.__spikeKeypair) modules.unshift(new KeypairModule(Keypair.fromSecret(window.__spikeKeypair)));
StellarWalletsKit.init({ modules, network: Networks.TESTNET });

$("pay").addEventListener("click", () => {
  pay().catch((e: unknown) => {
    // Wallets Kit rejects with plain objects ({ code, message }), not Errors.
    const error = e instanceof Error ? e.message : typeof e === "object" ? JSON.stringify(e) : String(e);
    log(`ERROR ${error}`);
    window.__spikeResult = { ok: false, error };
  });
});
$("ready").textContent = "ready";
