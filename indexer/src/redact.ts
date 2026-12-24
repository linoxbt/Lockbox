// Keeps credentials out of the backend's logs and /health (audit S10). An RPC or backup URL can carry an API key
// in its path, query or user info, so every URL in a message is cut to its origin.

/** Every http(s) URL in `s`, cut to its origin ("…" marks a path or query that was dropped). */
export function redactUrls(s: string): string {
  return s.replace(/https?:\/\/[^\s"'<>()]+/g, (u) => {
    try {
      const x = new URL(u);
      return x.origin + (x.pathname.length > 1 || x.search || x.username ? "/…" : "");
    } catch {
      return "<url>";
    }
  });
}

/** One log argument with its URLs cut: strings, and errors by their stack (or message). */
export function redactArg(a: unknown): unknown {
  if (typeof a === "string") return redactUrls(a);
  if (a instanceof Error) return redactUrls(a.stack ?? `${a.name}: ${a.message}`);
  return a;
}
