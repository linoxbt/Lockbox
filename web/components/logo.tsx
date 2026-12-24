// The Lockbox mark is the Swiper template's mark, the look the whole app follows (D-067): two equal planes leaning
// right, a white one in front and a grey one behind, offset down and to the right, with a dark seam between them.
// Measured from the template on a 48 x 48 grid; the seam is cut out of the back plane, so the mark sits on any
// background without a mask.

export const MARK_SIZE = 48;
/** The front plane (white). */
export const FRONT = "M16.57 8.41 16.25 8.49 16.00 8.71 2.77 27.61 2.67 27.84 2.65 28.09 2.72 28.34 2.88 28.54 3.10 28.67 3.34 28.71 20.49 28.71 20.81 28.63 21.06 28.41 34.29 9.51 34.39 9.28 34.41 9.03 34.34 8.79 34.18 8.59 33.96 8.46 33.72 8.41Z";
/** The back plane (grey), with the seam already cut out of it. */
export const BACK = "M13.65 38.49 13.54 38.72 13.52 38.97 13.60 39.21 13.75 39.41 13.97 39.54 14.22 39.59 31.36 39.59 31.68 39.51 31.93 39.29 45.16 20.39 45.27 20.16 45.29 19.91 45.21 19.66 45.06 19.46 44.84 19.33 44.59 19.29 31.23 19.29 30.91 19.37 30.66 19.59 22.31 31.51 18.89 31.51 18.57 31.59 18.32 31.81Z";

/** `tone="mono"` draws the mark in the current text colour, the back plane at half strength. */
export function Mark({ size = 28, className, title, tone = "color" }: { size?: number; className?: string; title?: string; tone?: "color" | "mono" }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" className={`mark mark-${tone}${className ? ` ${className}` : ""}`} role={title ? "img" : undefined} aria-hidden={title ? undefined : true}>
      {title ? <title>{title}</title> : null}
      <path className="mark-back" d={BACK} />
      <path className="mark-front" d={FRONT} />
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
