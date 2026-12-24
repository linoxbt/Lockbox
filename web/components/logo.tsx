// The Lockbox mark: a coin held in the corner of an L. The coin is the payment set aside for the lender, who is
// repaid first; the L that holds it is the box, the business's share and the L of Lockbox. Together they close into
// one square. The two pieces wear the app's two inks, lender blue and business green; in one colour the seam still
// draws them apart.
//
// Design grid 48 x 48: the coin is centred at (34, 14) with radius 14, so it touches the square's top and right
// edges; the L's cut is the same circle widened by a seam of 4 (radius 18), which leaves both of the L's arms
// 22.686 wide at the edge. Only the L's outer corners are rounded (radius 7).

export const MARK_SIZE = 48;
/** The business's L: the square with a round bite out of its top-right corner. */
export const PATH_L = "M7 0H22.686A18 18 0 1 0 48 25.314V41A7 7 0 0 1 41 48H7A7 7 0 0 1 0 41V7A7 7 0 0 1 7 0Z";
/** The lender's coin, held in the bite. */
export const COIN = { cx: 34, cy: 14, r: 14 } as const;

/** `tone="mono"` draws both pieces in the current text colour. */
export function Mark({ size = 28, className, title, tone = "color" }: { size?: number; className?: string; title?: string; tone?: "color" | "mono" }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" className={`mark mark-${tone}${className ? ` ${className}` : ""}`} role={title ? "img" : undefined} aria-hidden={title ? undefined : true}>
      {title ? <title>{title}</title> : null}
      <path className="mark-l" d={PATH_L} />
      <circle className="mark-share" cx={COIN.cx} cy={COIN.cy} r={COIN.r} />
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
