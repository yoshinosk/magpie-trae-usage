// Timestamp helpers. Trae writes epoch seconds today, but older builds (and a
// test fixture) can carry milliseconds. Normalize once, in the read layer, so
// a record's `t` and a turn's duration never depend on the column's unit.

export function epochSeconds(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n >= 1e11 ? n / 1000 : n);
}

export function epochMillis(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n >= 1e11 ? n : n * 1000);
}

// spanMs returns a duration capped at 24 hours, from start/end when they are
// usable and the fallback (in seconds) otherwise.
export function spanMs(start, end, fallbackSeconds = 0) {
  const a = epochMillis(start), b = epochMillis(end);
  if (a > 0 && b >= a) {
    const ms = b - a;
    if (ms > 0 && ms < 24 * 3600 * 1000) return Math.round(ms);
  }
  const fallback = Number(fallbackSeconds) || 0;
  return Math.max(0, Math.min(24 * 3600 * 1000, Math.round(fallback * 1000)));
}
