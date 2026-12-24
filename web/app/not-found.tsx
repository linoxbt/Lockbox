import Link from "next/link";

export default function NotFound() {
  return (
    <div className="card" style={{ maxWidth: 640, margin: "48px auto" }}>
      <h1 style={{ fontSize: 28, margin: 0 }}>Not found</h1>
      <div style={{ display: "flex", gap: 16, marginTop: 20 }}>
        <Link className="btn btn-primary" href="/overview">Overview</Link>
        <Link className="link" href="/verify">Verify</Link>
      </div>
    </div>
  );
}
