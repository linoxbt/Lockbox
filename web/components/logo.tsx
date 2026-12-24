// The Lockbox mark: two planes leaning the same way, an even gap between them. The upper plane is the invoice; the
// lower one is the lender's share of its payment, and its rounded end is the coin the lockbox sets aside for the
// lender, who is repaid first. Flat and slanted in the manner of the Swiper template the app's look follows, drawn
// for Lockbox rather than copied from it.
//
// Design grid 48 x 48: both planes are 17.5 tall and lean 0.6 across for every unit up; the lower plane ends in a
// half circle of radius 8.75. A round stroke of 2.4 in the fill colour softens every corner, which leaves a seam of
// 3.6 between the planes and a mark from 1.3 to 46.5 across.

export const MARK_SIZE = 48;
/** The invoice: the upper plane. */
export const PLANE = "M15.5 3.5H45L34.5 21H5Z";
/** The lender's share: the lower plane, ending in the coin. */
export const SHARE = "M13 27H36.5A8.75 8.75 0 0 1 36.5 44.5H2.5Z";
export const STROKE = 2.4;

/** `tone="mono"` draws both planes in the current text colour. */
export function Mark({ size = 28, className, title, tone = "color" }: { size?: number; className?: string; title?: string; tone?: "color" | "mono" }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" className={`mark mark-${tone}${className ? ` ${className}` : ""}`} role={title ? "img" : undefined} aria-hidden={title ? undefined : true}>
      {title ? <title>{title}</title> : null}
      <path className="mark-l" d={PLANE} strokeWidth={STROKE} strokeLinejoin="round" />
      <path className="mark-share" d={SHARE} strokeWidth={STROKE} strokeLinejoin="round" />
    </svg>
  );
}

/** Mark and wordmark, as used in the header and footer. */
export function Logo({ size = 22, className }: { size?: number; className?: string }) {
  return (
    <span className={`logo${className ? ` ${className}` : ""}`}>
      <Mark size={size} />
      <span className="logo-word">Lockbox</span>
    </span>
  );
}
