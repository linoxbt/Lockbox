// Invoice references (D-045). An invoice's reference is the SHA-256 of its
// document: the PDF the business sends, or, when there is no file, the
// invoice number as UTF-8 text. The contract refuses a second live invoice
// with the same reference (DuplicateReference) and `acknowledge` must quote it
// (ReferenceMismatch), so the client confirms the document they hold.

/** SHA-256 of a file's bytes, or of an invoice number's trimmed text. */
export async function invoiceReference(doc: Uint8Array | string): Promise<Uint8Array> {
  const bytes = typeof doc === "string" ? new TextEncoder().encode(doc.trim()) : doc;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", copy));
}

export function toHex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function fromHex(h: string): Uint8Array {
  if (!/^(?:[0-9a-fA-F]{2})*$/.test(h)) throw new Error("not hex");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}
