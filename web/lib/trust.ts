// Is this contract a genuine lockbox: one the factory deployed, on the network's USDC, still registered to its
// business? Every page that shows where to pay asks this first (the pay page, and the invoice page for a lockbox named
// in its URL), because anything an unknown contract returns could say anything.
import { read, sc } from "./chain.ts";
import { CONFIG } from "./config.ts";

export type Trust =
  | { trusted: true; business: string }
  | { trusted: false; why: "Not a Lockbox contract" | "Wrong token" | "Not registered" };

export async function checkLockbox(lockbox: string): Promise<Trust> {
  const genuine = await read<boolean>(CONFIG.factory, "is_lockbox", [sc.addr(lockbox)]);
  if (!genuine) return { trusted: false, why: "Not a Lockbox contract" };
  const [business, token] = await Promise.all([read<string>(lockbox, "business"), read<string>(lockbox, "usdc")]);
  if (token !== CONFIG.usdcSac) return { trusted: false, why: "Wrong token" };
  const registered = (await read<string | undefined>(CONFIG.factory, "lockbox_of", [sc.addr(business)])) === lockbox;
  if (!registered) return { trusted: false, why: "Not registered" };
  return { trusted: true, business };
}
