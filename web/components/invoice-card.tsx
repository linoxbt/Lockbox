// The invoice as a paper slip: security-paper ground, the Lockbox mark, a tear-off edge (styles in globals.css).
import type { ReactNode } from "react";
import { Mark } from "./logo.tsx";

export function InvoiceSlip({ children }: { children: ReactNode }) {
  return (
    <div className="invoice-card">
      <div className="invoice-card-in">
        <span className="card-mark" aria-hidden><Mark size={30} /></span>
        {children}
      </div>
    </div>
  );
}
