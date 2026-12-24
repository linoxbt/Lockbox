// Drives Varial (formerly Freighter, Chrome Web Store id bcacfldlkkdogcmkkibnjlakofdplcbk)
// in its own Chromium profile: one profile per wallet, as a person with one browser would have.
//
// The extension is the store's own build, unpacked from its .crx (scripts/live-runs.sh fetches it).
// Each wallet is imported from its recovery phrase through Varial's own onboarding screens; the
// phrase is read from the gitignored Stellar CLI config and never written anywhere else.
import { existsSync, rmSync } from "node:fs";
import { chromium, type BrowserContext, type Page } from "playwright";

const PASSWORD = "Lockbox-live-run-1";
const CHROMIUM = process.env.LIVE_CHROMIUM ?? (existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);

export interface Wallet {
  name: string;
  ctx: BrowserContext;
  extId: string;
  /** Every wallet prompt this wallet answered, in order: what it said and what was clicked. */
  prompts: { kind: string; text: string; clicked: string; shot: string }[];
}

export async function launch(name: string, ext: string, profile: string, videoDir?: string): Promise<Wallet> {
  rmSync(profile, { recursive: true, force: true });
  const ctx = await chromium.launchPersistentContext(profile, {
    executablePath: CHROMIUM,
    headless: true,
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
    viewport: { width: 1280, height: 860 },
    ...(videoDir ? { recordVideo: { dir: videoDir, size: { width: 1280, height: 860 } } } : {}),
  });
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker", { timeout: 30_000 }));
  return { name, ctx, extId: new URL(sw.url()).host, prompts: [] };
}

/** Varial's onboarding: password, terms, then the recovery phrase. */
export async function importPhrase(w: Wallet, phrase: string): Promise<void> {
  const words = phrase.trim().split(/\s+/);
  const p = await w.ctx.newPage();
  await p.setViewportSize({ width: 400, height: 640 });
  await p.goto(`chrome-extension://${w.extId}/index.html`);
  await p.getByText("Import wallet").click();
  await p.fill("input[name=password]", PASSWORD);
  await p.fill("input[name=confirmPassword]", PASSWORD);
  await p.locator("input[name=termsOfUse]").click({ force: true });
  await p.getByRole("button", { name: "Confirm" }).click();
  await p.locator("input[name=MnemonicPhrase-1]").waitFor();
  if (words.length === 24) {
    await p.evaluate(() => (document.getElementById("RecoverAccount__toggle") as HTMLInputElement).click());
    await p.locator("input[name=MnemonicPhrase-24]").waitFor({ timeout: 5_000 });
  }
  for (let i = 0; i < words.length; i++) await p.fill(`input[name=MnemonicPhrase-${i + 1}]`, words[i]!);
  await p.getByRole("button", { name: "Import" }).click();
  await p.getByText("You’re all set!").or(p.getByText("all set")).first().waitFor({ timeout: 30_000 });
  await p.close();
}

const APPROVE = ["Connect anyway", "Connect", "Confirm anyway", "Sign anyway", "Confirm", "Sign transaction", "Sign", "Approve", "Submit", "Continue"];

/**
 * Waits for the wallet's next prompt (a page Varial opens), records what it says, screenshots it,
 * and approves it. Returns the prompt's text.
 */
export async function approveNext(w: Wallet, shot: string, timeout = 60_000): Promise<string> {
  const page = await w.ctx.waitForEvent("page", {
    timeout,
    predicate: (pg) => pg.url().startsWith(`chrome-extension://${w.extId}/`),
  });
  return approve(w, page, shot);
}

async function approve(w: Wallet, page: Page, shot: string): Promise<string> {
  await page.waitForLoadState("domcontentloaded");
  const kind = (new URL(page.url()).hash.split("?")[0] ?? "").replace("#/", "") || "prompt";
  // The prompt renders its review asynchronously (simulation, site scan): wait for a button we know.
  const button = page.getByRole("button").filter({ hasText: new RegExp(`^(${APPROVE.join("|")})$`) });
  await button.first().waitFor({ timeout: 45_000 });
  await page.waitForTimeout(1_500);
  // A transaction review can open behind a "details" step; expanding it changes nothing on chain.
  const text = (await page.evaluate(() => document.body.innerText)).replace(/\n{2,}/g, "\n").trim();
  await page.screenshot({ path: shot, fullPage: true });
  let clicked = "";
  for (const label of APPROVE) {
    const b = page.getByRole("button", { name: label, exact: true });
    if ((await b.count()) && (await b.first().isEnabled())) { clicked = label; await b.first().click(); break; }
  }
  if (!clicked) throw new Error(`${w.name}: no approve button in the ${kind} prompt: ${text.slice(0, 300)}`);
  // A flagged site or transaction asks twice: answer a second confirmation in the same window.
  await new Promise((r) => setTimeout(r, 1_200)); // the prompt usually closes itself here
  if (!page.isClosed()) {
    for (const label of ["Confirm anyway", "Sign anyway", "Connect anyway", "I understand", "Proceed"]) {
      const b = page.getByRole("button", { name: label, exact: true });
      if ((await b.count().catch(() => 0)) && (await b.first().isEnabled().catch(() => false))) { clicked += ` → ${label}`; await b.first().click(); break; }
    }
  }
  w.prompts.push({ kind, text, clicked, shot });
  return text;
}
