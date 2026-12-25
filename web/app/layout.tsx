import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/inter/wght.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import { ActivityProvider } from "@/components/activity.tsx";
import { NetworkGate } from "@/components/network.tsx";
import { Shell } from "@/components/shell.tsx";
import { BOOT_NETWORK } from "@/lib/config.ts";
import { SmoothScroll } from "@/lib/motion.tsx";
import { WalletProvider } from "@/lib/wallet.tsx";
import { WorkspaceProvider } from "@/lib/workspace.tsx";
import "./globals.css";

// Shared links (the preview image above all) need an absolute address. Netlify sets URL to the site's main address
// during its build; elsewhere the hosted app's address stands in.
const SITE = process.env.URL && /^https:\/\//.test(process.env.URL) ? process.env.URL : "https://lockbox-stellar.netlify.app";

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: "Lockbox: get paid today for an invoice your client pays next month",
  description: "Every invoice gets its own Stellar address. A lender advances the money now, and is repaid from the client's payment before the business can touch it.",
};

// Pages are static shells, but a cache in front of the server may keep one for
// at most a minute: Next's default for static pages is a year, so a proxy could
// serve HTML that points at scripts a redeploy has removed (second audit).
export const revalidate = 60;

export const viewport: Viewport = { themeColor: "#0a0a0a", colorScheme: "dark" };

// Runs while <head> is parsed, before React hydrates:
// 1. Marks the page for motion (or stillness, with reduced motion on) before first paint.
// 2. Removes the comment a host injects into <head> (Netlify's free plan adds
//    one after <meta charset>) and the line breaks around it, which the parser
//    keeps as text nodes. React would report them as hydration error #418 and
//    recover by re-rendering the page (D-043). React never renders a comment or
//    bare text directly in <head>, so nothing of its is removed.
// 3. Hides the page while the visitor wants the network the page wasn't rendered
//    on, until NetworkGate has switched (D-056).
const BOOT = `document.documentElement.classList.add(matchMedia("(prefers-reduced-motion: reduce)").matches ? "still" : "motion");
for (const n of [...document.head.childNodes]) if (n.nodeType === 8 || n.nodeType === 3) n.remove();
${BOOT_NETWORK}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: BOOT }} />
      </head>
      <body>
        <NetworkGate>
          <SmoothScroll>
            <WalletProvider>
              <WorkspaceProvider>
                <ActivityProvider>
                  <Shell>{children}</Shell>
                </ActivityProvider>
              </WorkspaceProvider>
            </WalletProvider>
          </SmoothScroll>
        </NetworkGate>
      </body>
    </html>
  );
}
