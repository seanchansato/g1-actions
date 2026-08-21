export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function radToDeg(r: number): number {
  return (r * 180) / Math.PI;
}

export function degToRad(d: number): number {
  return (d * Math.PI) / 180;
}

/** Fixed-decimal formatting that avoids "-0.0000". */
export function fmt(v: number, decimals: number): string {
  const s = v.toFixed(decimals);
  return s === "-" + (0).toFixed(decimals) ? (0).toFixed(decimals) : s;
}
