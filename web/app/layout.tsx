import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/geist/wght.css";
import "@fontsource-variable/geist-mono/wght.css";
import { ActivityProvider } from "@/components/activity.tsx";
import { NetworkGate } from "@/components/network.tsx";
import { Shell } from "@/components/shell.tsx";
import { BOOT_NETWORK } from "@/lib/config.ts";
import { SmoothScroll } from "@/lib/motion.tsx";
import { WalletProvider } from "@/lib/wallet.tsx";
import "./globals.css";

export const metadata: Metadata = {
  title: "Lockbox: invoice collection on Stellar",
  description: "The client pays a normal Stellar address. The lender is repaid from that address before the business can touch the money.",
};

// Pages are static shells, but a cache in front of the server may keep one for
// at most a minute: Next's default for static pages is a year, so a proxy could
// serve HTML that points at scripts a redeploy has removed (second audit).
export const revalidate = 60;

export const viewport: Viewport = { themeColor: "#080808", colorScheme: "dark" };

// Runs while <head> is parsed, before React hydrates:
// 1. Marks the page for motion before first paint, so text that will be
//    revealed starts hidden, and never hides it when reduced motion is on.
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
              <ActivityProvider>
                <Shell>{children}</Shell>
              </ActivityProvider>
            </WalletProvider>
          </SmoothScroll>
        </NetworkGate>
      </body>
    </html>
  );
}
