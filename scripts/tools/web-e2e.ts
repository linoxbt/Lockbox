// End-to-end check of the web app against testnet, in headless Chromium.
//
// Drives the real pages with the real contract and indexer. The only stand-in
// is the wallet: a headless browser has no extension, so each page gets a
// testnet secret as window.__lockboxTestSecret, which adds a local keypair
// module to Stellar Wallets Kit (web/lib/wallet.tsx). Secrets come from the
// environment and are never written anywhere.
//
//   BUSINESS_SECRET=S... CLIENT_SECRET=S... FINANCIER_SECRET=S... \
//     node scripts/tools/web-e2e.ts [--web http://localhost:3000] [--shots dir]
//
// Run it through scripts/web-e2e.sh, which reads the secrets from the local
// Stellar CLI config. It needs the web app and the indexer running.
//
// Flow (leaves the lockbox with no open request or financing):
//   1. business: withdraw any balance, create an invoice
//   2. client:   open the pay link, check the trust banner is absent,
//                acknowledge, pay part of it
//   3. business: payment shows as partial (from the indexer); request an advance;
//                withdraw now shows the RequestPending lock; revoke the request
//   4. a tampered pay link (unknown contract) shows the "don't pay" banner
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Browser, type Page } from "playwright";

const { values: a } = parseArgs({
  options: { web: { type: "string", default: "http://localhost:3000" }, shots: { type: "string" } },
});
const env = (k: string): string => {
  const v = process.env[k];
  if (!v) { console.error(`missing ${k}`); process.exit(2); }
  return v;
};
const secrets = { business: env("BUSINESS_SECRET"), client: env("CLIENT_SECRET") };
const WEB = a.web!;
if (a.shots) mkdirSync(a.shots, { recursive: true });

declare global {
  interface Window { __lockboxTestSecret?: string }
}

const TX = 90_000;
let step = 0;
const log = (m: string) => console.log(`[${++step}] ${m}`);

async function open(browser: Browser, secret: string | null, path: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.error("  pageerror:", e.message));
  page.on("console", (m) => { if (m.type() === "error") console.error("  console:", m.text()); });
  if (secret) await page.addInitScript((s: string) => { window.__lockboxTestSecret = s; }, secret);
  await page.goto(WEB + path);
  if (secret) {
    await page.getByTestId("connect").click();
    await page.getByText("Signed in as").waitFor();
  }
  return page;
}

/**
 * Clicks a TxButton and waits for its outcome; throws with the shown error.
 * Success is read from the session activity log, because some cards unmount
 * once their action succeeds (web/components/activity.tsx).
 */
async function tx(page: Page, testId: string): Promise<string> {
  const btn = page.getByTestId(testId);
  await btn.waitFor();
  const reason = page.getByTestId(`${testId}-reason`);
  if (await reason.isVisible()) throw new Error(`${testId} is disabled: ${await reason.textContent()}`);
  const logged = page.getByTestId(`activity-${testId}`);
  const before = await logged.count();
  await btn.click();
  const err = page.getByTestId(`${testId}-err`);
  await page.waitForFunction(
    ([id, n]: readonly [string, string]) => document.querySelectorAll(`[data-testid="activity-${id}"]`).length > Number(n) ||
      !!document.querySelector(`[data-testid="${id}-err"]`),
    [testId, String(before)] as const,
    { timeout: TX },
  );
  if (await err.isVisible()) throw new Error(`${testId} failed: ${await err.textContent()}`);
  return (await logged.first().locator("a").getAttribute("data-tx")) ?? "?";
}

async function shot(page: Page, name: string) {
  if (a.shots) await page.screenshot({ path: join(a.shots, `${name}.png`), fullPage: true });
}

const browser = await chromium.launch();
let failed = false;
try {
  // 1. Business: clear the balance so the advance request has no surprise, then invoice.
  const biz = await open(browser, secrets.business, "/business");
  await biz.getByTestId("balance").filter({ hasNotText: "…" }).waitFor();
  const reason = biz.getByTestId("withdraw-reason");
  await biz.waitForTimeout(500);
  if (!(await reason.isVisible())) log(`withdraw balance: ${await tx(biz, "withdraw")}`);
  else log(`withdraw skipped: ${await reason.textContent()}`);

  await biz.getByTestId("new-amount").fill("6");
  log(`create invoice (6 USDC): ${await tx(biz, "create")}`);
  const payLink = await biz.getByTestId("paylink").getAttribute("href");
  if (!payLink) throw new Error("no pay link");
  const id = payLink.split("/").pop()!;
  log(`invoice ${id}, pay link ${payLink}`);
  // Not acknowledged yet, so the request button explains why.
  const reqReason = await biz.getByTestId("request-reason").textContent();
  if (!reqReason?.includes("NotAcknowledged")) throw new Error(`expected NotAcknowledged reason, got: ${reqReason}`);
  log(`request disabled before acknowledgement: "${reqReason}"`);
  await shot(biz, "1-business-created");

  // 2. Client: trust check, acknowledge, partial payment.
  const cli = await open(browser, secrets.client, new URL(payLink).pathname);
  await cli.getByTestId("pay-status").waitFor();
  if (await cli.getByTestId("untrusted").isVisible()) throw new Error("genuine lockbox flagged as untrusted");
  log(`acknowledge: ${await tx(cli, "ack")}`);
  await cli.getByTestId("pay-amount").fill("2");
  log(`pay 2 of 6 USDC: ${await tx(cli, "pay")}`);
  await cli.getByTestId("pay-status").filter({ hasText: "2.00 of 6.00 paid" }).waitFor({ timeout: 60_000 });
  log(`pay page shows: "${(await cli.getByTestId("pay-status").textContent())?.trim()}"`);
  await shot(cli, "2-client-paid");

  // 3. Business sees it, requests an advance, sees the lock, revokes.
  await biz.reload();
  await biz.getByText("Signed in as").waitFor({ timeout: 1000 }).catch(async () => {
    await biz.getByTestId("connect").click();
    await biz.getByText("Signed in as").waitFor();
  });
  const payCell = biz.getByTestId(`payment-${id}`);
  await payCell.filter({ hasText: "2.00" }).waitFor({ timeout: 60_000 });
  log(`business table payment column: "${(await payCell.textContent())?.trim()}"`);
  await biz.getByTestId(`invoice-${id}`).getByRole("button", { name: "details" }).click();
  // The 2 USDC just paid sits in the lockbox: withdraw it first, as the warning says.
  if (await biz.getByTestId("balance-warning").isVisible()) {
    log(`balance warning shown: "${(await biz.getByTestId("balance-warning").textContent())?.trim()}"`);
    log(`withdraw: ${await tx(biz, "withdraw")}`);
    await biz.getByTestId("balance-warning").waitFor({ state: "hidden", timeout: 30_000 });
  }
  await biz.getByTestId("principal").fill("99");
  const capReason = await biz.getByTestId("request-reason").textContent();
  if (!capReason?.includes("AdvanceTooLarge")) throw new Error(`expected cap reason, got: ${capReason}`);
  log(`over-cap advance blocked in the UI: "${capReason}"`);
  await biz.getByTestId("principal").fill("4");
  await biz.getByTestId("fee").fill("0.2");
  log(`request advance 4 + 0.2 fee: ${await tx(biz, "request")}`);
  await biz.getByTestId("withdraw-reason").filter({ hasText: "RequestPending" }).waitFor({ timeout: 30_000 });
  log(`withdraw locked: "${await biz.getByTestId("withdraw-reason").textContent()}"`);
  await shot(biz, "3-business-requested");
  log(`revoke request: ${await tx(biz, "revoke")}`);

  // 4. A pay link for a contract the factory didn't create.
  const fake = await open(browser, null, `/pay/${process.env.FAKE_LOCKBOX ?? "CAOWBIPICUQGLVGHZ5VUUEISTVWCGAWNYGDOG2MVSXPPFDDIWQQFIR6Z"}/1`);
  const banner = fake.getByTestId("untrusted").or(fake.getByText("Could not load this invoice"));
  await banner.waitFor({ timeout: 30_000 });
  log(`untrusted link: "${(await banner.textContent())?.trim()}"`);
  await shot(fake, "4-untrusted");

  console.log("web e2e: PASS");
} catch (e) {
  failed = true;
  console.error("web e2e: FAIL:", e instanceof Error ? e.message : e);
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
