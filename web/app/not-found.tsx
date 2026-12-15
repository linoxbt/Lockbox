import Link from "next/link";

export default function NotFound() {
  return (
    <div className="card" style={{ maxWidth: 640, margin: "48px auto" }}>
      <h1 style={{ fontSize: 28, margin: 0 }}>No page here</h1>
      <p className="muted" style={{ margin: "12px 0 0" }}>
        If someone sent you a pay link, check it was copied whole, or ask them to send it again.
      </p>
      <div style={{ display: "flex", gap: 16, marginTop: 20 }}>
        <Link className="btn btn-primary" href="/overview">Go to the overview</Link>
        <Link className="link" href="/verify">Verify a link</Link>
      </div>
    </div>
  );
}
