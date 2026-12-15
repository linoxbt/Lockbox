"use client";
// Shown when a page throws while rendering. The chain and the indexer are
// unaffected: this is the browser's view of them failing to draw.
import Link from "next/link";
import { useEffect } from "react";

export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <div className="card" role="alert" style={{ maxWidth: 640, margin: "48px auto" }}>
      <h1 style={{ fontSize: 28, margin: 0 }}>This page failed to load</h1>
      <p className="muted" style={{ margin: "12px 0 0" }}>
        Nothing on-chain has changed: no transaction is sent without your wallet signing it. Try again, or check
        whether Stellar RPC and the indexer are up.
      </p>
      <p className="mono small err" style={{ margin: "12px 0 0" }}>{error.message}</p>
      <div style={{ display: "flex", gap: 16, marginTop: 20, alignItems: "center" }}>
        <button type="button" className="btn btn-primary" onClick={reset}>Try again</button>
        <Link className="link" href="/status">System status</Link>
      </div>
    </div>
  );
}
