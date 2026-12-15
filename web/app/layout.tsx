import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/geist/wght.css";
import "@fontsource-variable/geist-mono/wght.css";
import { ActivityProvider } from "@/components/activity.tsx";
import { Shell } from "@/components/shell.tsx";
import { SmoothScroll } from "@/lib/motion.tsx";
import { WalletProvider } from "@/lib/wallet.tsx";
import "./globals.css";

export const metadata: Metadata = {
  title: "Lockbox: invoice collection on Stellar",
  description: "The client pays a normal Stellar address. The lender is repaid from that address before the business can touch the money.",
};

export const viewport: Viewport = { themeColor: "#080808", colorScheme: "dark" };

// Marks the page for motion before first paint, so text that will be revealed
// starts hidden, and never hides it when reduced motion is on.
const MOTION = `document.documentElement.classList.add(matchMedia("(prefers-reduced-motion: reduce)").matches ? "still" : "motion")`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: MOTION }} />
      </head>
      <body>
        <SmoothScroll>
          <WalletProvider>
            <ActivityProvider>
              <Shell>{children}</Shell>
            </ActivityProvider>
          </WalletProvider>
        </SmoothScroll>
      </body>
    </html>
  );
}
