import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { Activity, ActivityProvider } from "@/components/activity.tsx";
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
          <header className="top">
            <Link href="/" className="brand">
              <span className="mark" aria-hidden>▣</span> Lockbox
            </Link>
            <nav>
              <Link href="/business">Business</Link>
              <Link href="/financier">Financier</Link>
            </nav>
            <span className="net">testnet</span>
          </header>
          <main>
            {children}
            <Activity />
          </main>
          <footer className="foot">
            Testnet only. Every action is one transaction signed by one wallet.
          </footer>
        </ActivityProvider>
        </WalletProvider>
      </body>
    </html>
  );
}
