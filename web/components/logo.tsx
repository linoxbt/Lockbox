// The Lockbox mark: two L-shaped halves that close into a box around a coin.
// L for Lockbox; two halves for the two parties who share the box (the
// business and the financier); the coin is the money it holds. Closed, it also
// reads as a vault door with its dial. The 3D object on the front page is this
// exact geometry, extruded.

/** Design grid 48 x 48: bar 8, seam 2.5, outer corner radius 5, coin radius 7.5. */
export const MARK = { size: 48, bar: 8, seam: 2.5, corner: 5, coin: 7.5 } as const;

/** Anything that can draw a path: an SVG string builder or a THREE.Shape. */
export interface Pen {
  moveTo(x: number, y: number): unknown;
  lineTo(x: number, y: number): unknown;
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): unknown;
}

/** The lower-left half. */
export function drawA(p: Pen) {
  const { size: s, bar: t, seam: g, corner: R } = MARK;
  const e = s - t - g;
  p.moveTo(t, 0);
  p.lineTo(R, 0);
  p.quadraticCurveTo(0, 0, 0, R);
  p.lineTo(0, s - R);
  p.quadraticCurveTo(0, s, R, s);
  p.lineTo(e, s);
  p.lineTo(e, s - t);
  p.lineTo(t, s - t);
  p.lineTo(t, 0);
}

/** The upper-right half: the same piece turned half a circle about the centre. */
export function drawB(p: Pen) {
  const { size: s } = MARK;
  const flip: Pen = {
    moveTo: (x, y) => p.moveTo(s - x, s - y),
    lineTo: (x, y) => p.lineTo(s - x, s - y),
    quadraticCurveTo: (cx, cy, x, y) => p.quadraticCurveTo(s - cx, s - cy, s - x, s - y),
  };
  drawA(flip);
}

function svgPath(draw: (p: Pen) => void): string {
  let d = "";
  draw({
    moveTo: (x, y) => (d += `M${x} ${y}`),
    lineTo: (x, y) => (d += `L${x} ${y}`),
    quadraticCurveTo: (cx, cy, x, y) => (d += `Q${cx} ${cy} ${x} ${y}`),
  });
  return d + "Z";
}

export const PATH_A = svgPath(drawA);
export const PATH_B = svgPath(drawB);

export function Mark({ size = 28, className, title }: { size?: number; className?: string; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" className={className} role={title ? "img" : undefined} aria-hidden={title ? undefined : true}>
      {title ? <title>{title}</title> : null}
      <path className="mark-a" d={PATH_A} fill="currentColor" />
      <path className="mark-b" d={PATH_B} fill="currentColor" />
      <circle className="mark-coin" cx={24} cy={24} r={MARK.coin} fill="currentColor" />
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
