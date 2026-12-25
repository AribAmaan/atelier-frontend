/** Streaming transport: retain incomplete markers across arbitrary byte chunks. */
const MARKER = "\u0000EVT:";
export type StreamSegment = { type: "text"; value: string } | { type: "event"; value: Record<string, unknown> };

export function extractEvents(buffer: string): { segments: StreamSegment[]; rest: string } {
  const segments: StreamSegment[] = [];
  let rest = buffer;
  while (rest) {
    const start = rest.indexOf(MARKER);
    if (start < 0) {
      let held = 0;
      for (let n = Math.min(rest.length, MARKER.length - 1); n > 0; n--) {
        if (rest.endsWith(MARKER.slice(0, n))) { held = n; break; }
      }
      const text = held ? rest.slice(0, -held) : rest;
      if (text) segments.push({ type: "text", value: text });
      return { segments, rest: held ? rest.slice(-held) : "" };
    }
    if (start > 0) segments.push({ type: "text", value: rest.slice(0, start) });
    rest = rest.slice(start);
    const end = rest.indexOf("\u0000", MARKER.length);
    if (end < 0) return { segments, rest };
    try {
      const value: unknown = JSON.parse(rest.slice(MARKER.length, end));
      if (value && typeof value === "object" && !Array.isArray(value)) {
        segments.push({ type: "event", value: value as Record<string, unknown> });
      }
    } catch { /* Drop invalid transport events, never display them as dialogue. */ }
    rest = rest.slice(end + 1);
  }
  return { segments, rest };
}

export type ReplyFinalReconciliation = {
  /** The text to display after applying the authoritative reply_final event. */
  text: string;
  /** Extra characters appended to already-visible text (no retraction). */
  appended: string;
  /** True when the visible text changed at all. */
  changed: boolean;
  /**
   * True only when an out-of-contract final disagreed with what was already
   * shown (for example a legacy server sending raw text before cleanup).
   * Under the Phase 0 contract this stays false, so live text never flickers.
   */
  replaced: boolean;
};

/**
 * Reconcile the append-only live buffer with the backend's authoritative
 * reply_final event.
 *
 * Contract: emitted plain-text deltas concatenate exactly to reply_final.
 * Therefore the common cases are `final === visible` (no-op) or `final`
 * extending `visible` by a trailing chunk that raced the final event (append
 * the suffix only). We never clear or rerender visible text for either case.
 * If a legacy/out-of-contract server returns something else, the authoritative
 * final still wins so the bubble matches the saved message.
 */
export function reconcileReplyFinal(visible: string, final: string): ReplyFinalReconciliation {
  if (final === visible) {
    return { text: final, appended: "", changed: false, replaced: false };
  }
  if (final.startsWith(visible)) {
    return { text: final, appended: final.slice(visible.length), changed: true, replaced: false };
  }
  return { text: final, appended: "", changed: true, replaced: true };
}
