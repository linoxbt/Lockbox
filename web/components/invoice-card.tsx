// The invoice as a payment card: a lit dark panel with the Lockbox mark in its corner (styles in globals.css).
import type { ReactNode } from "react";
import { Mark } from "./logo.tsx";

export function InvoiceSlip({ children }: { children: ReactNode }) {
  return (
    <div className="invoice-card">
      <div className="invoice-card-in">
        <span className="card-mark" aria-hidden><Mark size={34} /></span>
        {children}
      </div>
    </div>
  );
}
