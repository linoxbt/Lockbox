// The proof figures the front page and the status page show (repository, transaction count, live runs, each claim's
// lead number), computed from lib/proof-data.json by next.config.ts at build time. Only the proof page imports the
// whole file (audit: it was in the front page's and status page's bundles).
interface ProofSummary {
  repo: string;
  transactions: number;
  liveRuns: number;
  leads: Record<string, string | null>;
}

export const PROOF = JSON.parse(process.env.NEXT_PUBLIC_PROOF_SUMMARY || "{}") as ProofSummary;

/** The first number in claim `id` ("…" if there is none). */
export const lead = (id: string) => PROOF.leads?.[id] ?? "…";
