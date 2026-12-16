"use client";
// An invoice's reference (D-045): the SHA-256 of its document, or of its
// invoice number when there is no file. The business enters it when issuing an
// invoice; the client enters the same number (or file) to acknowledge it.
import { useEffect, useState } from "react";
import { invoiceReference, toHex } from "@lockbox/core";

export interface Reference {
  /** Lowercase hex of the SHA-256, or null while nothing is entered. */
  hex: string | null;
  /** What it was computed from, for display. */
  source: string | null;
}

export function useReference(): [Reference, { text: string; setText: (v: string) => void; setFile: (f: File | null) => void; file: File | null }] {
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [ref, setRef] = useState<Reference>({ hex: null, source: null });
  useEffect(() => {
    let live = true;
    const go = async () => {
      if (file) {
        const hex = toHex(await invoiceReference(new Uint8Array(await file.arrayBuffer())));
        if (live) setRef({ hex, source: `file ${file.name}` });
      } else if (text.trim()) {
        const hex = toHex(await invoiceReference(text));
        if (live) setRef({ hex, source: `invoice number ${text.trim()}` });
      } else if (live) setRef({ hex: null, source: null });
    };
    go().catch(() => { if (live) setRef({ hex: null, source: null }); });
    return () => { live = false; };
  }, [text, file]);
  return [ref, { text, setText, file, setFile }];
}

/** The invoice number field with an optional document upload. */
export function ReferenceFields({ ctl, testId, label }: {
  ctl: ReturnType<typeof useReference>[1];
  testId: string;
  label: string;
}) {
  return (
    <>
      <label>{label}
        <input value={ctl.text} onChange={(e) => ctl.setText(e.target.value)} placeholder="e.g. INV-2026-014"
          disabled={!!ctl.file} data-testid={testId} autoComplete="off" />
      </label>
      <label className="small muted">Or use the invoice file (PDF): its SHA-256 becomes the reference
        <input type="file" accept="application/pdf,image/*,.txt" data-testid={`${testId}-file`}
          onChange={(e) => ctl.setFile(e.target.files?.[0] ?? null)} />
      </label>
    </>
  );
}

/** A reference's hex, abbreviated for display. */
export const shortRef = (hex: string) => `${hex.slice(0, 10)}…${hex.slice(-6)}`;

/** The on-chain reference as hex, whatever form the SDK returned it in. */
export function refHex(v: unknown): string {
  if (v instanceof Uint8Array) return toHex(v);
  if (typeof v === "string") return v.toLowerCase();
  return "";
}
