import type { Metadata } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/archivo/wdth.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import { ActivityProvider } from "@/components/activity.tsx";
import { Shell } from "@/components/shell.tsx";
import { WalletProvider } from "@/lib/wallet.tsx";
import "./globals.css";

export const metadata: Metadata = {
  title: "Lockbox: invoice collection on Stellar",
  description: "The client pays a normal Stellar address. The lender is repaid from that address before the business can touch the money.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <WalletProvider>
          <ActivityProvider>
            <Shell>{children}</Shell>
          </ActivityProvider>
        </WalletProvider>
      </body>
    </html>
  );
}
