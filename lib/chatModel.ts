/** Shared chat data shapes and pure helpers (no React or network code). */

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt?: string;
  conversationId?: string | null;
  activeVariant?: number;
  variantCount?: number;
  variants?: string[];
  /** Client-only: live reply currently being streamed into this bubble. */
  streaming?: boolean;
  /** Client-only: local bubble shown while a regenerate/edit is connecting. */
  pending?: boolean;
};

export type ChatConversation = {
  id: string;
  title: string;
  memorySummary?: string;
  summarizedThrough?: number;
  personaId?: string | null;
  createdAt?: string;
  updatedAt?: string;
};

export type ChatPagination = {
  limit: number;
  hasMore: boolean;
  nextCursor: string | null;
};

export type MemoryPin = {
  id: string;
  content: string;
  category?: string;
  conversationId?: string | null;
  createdAt?: string;
  updatedAt?: string;
};

export type MemorySnapshot = {
  memorySummary: string;
  summarizedThrough: number;
  totalMessages: number;
  pins: MemoryPin[];
};

export const MAX_MEMORY_PINS = 100;
export const MAX_MEMORY_PIN_LENGTH = 2000;

export const MEMORY_PIN_CATEGORIES = [
  "fact",
  "person",
  "preference",
  "relationship",
  "event",
  "moment",
  "boundary",
] as const;

export type MemoryPinCategory = (typeof MEMORY_PIN_CATEGORIES)[number];

export function memoryCategoryLabel(category?: string | null): string {
  const clean = (category ?? "").trim().toLowerCase();
  if (!clean) return "Fact";
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

export function variantCountOf(message: Pick<ChatMessage, "variantCount" | "variants">): number {
  if (typeof message.variantCount === "number" && message.variantCount > 0) return message.variantCount;
  if (Array.isArray(message.variants) && message.variants.length > 0) return message.variants.length;
  return 1;
}

export function activeVariantOf(message: Pick<ChatMessage, "activeVariant" | "variantCount" | "variants">): number {
  const count = Math.max(1, variantCountOf(message));
  const raw = typeof message.activeVariant === "number" && Number.isFinite(message.activeVariant)
    ? Math.trunc(message.activeVariant)
    : 0;
  return raw >= 0 && raw < count ? raw : 0;
}

export function isDefaultStoryTitle(title?: string | null): boolean {
  const clean = (title ?? "").trim().toLowerCase();
  return clean === "" || clean === "new story" || clean === "untitled story";
}

/** Turn the first user line into a short, human story title. */
export function deriveStoryTitle(text: string, maxLength = 48): string {
  const withoutActions = text
    .replace(/\*[^*]*\*/g, " ")
    .replace(/_[^_]*_/g, " ")
    .replace(/[`#>~]+/g, " ");
  const clean = withoutActions.replace(/\s+/g, " ").trim();
  if (!clean) return "New story";
  const limit = Math.max(8, maxLength);
  if (clean.length <= limit) return clean;
  const slice = clean.slice(0, limit - 1);
  const lastSpace = slice.lastIndexOf(" ");
  return `${(lastSpace >= Math.floor(limit * 0.55) ? slice.slice(0, lastSpace) : slice).trimEnd()}…`;
}

/** A compact, single-line excerpt suitable for a pinned memory. */
export function messagePinExcerpt(content: string, maxLength = 280): string {
  const clean = content.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLength) return clean;
  const slice = clean.slice(0, maxLength - 1);
  const lastSpace = slice.lastIndexOf(" ");
  return `${(lastSpace >= Math.floor(maxLength * 0.6) ? slice.slice(0, lastSpace) : slice).trimEnd()}…`;
}

/**
 * Merge a freshly fetched latest page of messages with older paginated messages
 * already loaded above it in the transcript. Preserves chronological order and
 * never duplicates IDs or wipes out earlier loaded pages on a post-send refresh.
 * If the latest page is disjoint from existing (e.g. conversation cleared or
 * switched), returns `latestPage` directly.
 */
export function mergeLatestMessagesPage(existing: ChatMessage[], latestPage: ChatMessage[]): ChatMessage[] {
  if (latestPage.length === 0) return [];
  if (existing.length === 0) return latestPage;

  const latestIds = new Set(latestPage.map((m) => m.id));
  const firstOverlapIndex = existing.findIndex((m) => latestIds.has(m.id));
  if (firstOverlapIndex <= 0) {
    // Either no overlap (different story / truncated below loaded prefix) or
    // the latest page already starts at index 0.
    return latestPage;
  }

  // Keep only persisted earlier messages strictly before the overlap anchor.
  const olderPrefix = existing
    .slice(0, firstOverlapIndex)
    .filter((m) => !m.id.startsWith("local-") && !latestIds.has(m.id));
  return olderPrefix.length > 0 ? [...olderPrefix, ...latestPage] : latestPage;
}

/** Prepend an older page of messages without duplicating any already-present ID. */
export function prependOlderMessagesPage(existing: ChatMessage[], olderPage: ChatMessage[]): ChatMessage[] {
  if (olderPage.length === 0) return existing;
  const existingIds = new Set(existing.map((m) => m.id));
  const uniqueOlder = olderPage.filter((m) => !existingIds.has(m.id));
  return uniqueOlder.length > 0 ? [...uniqueOlder, ...existing] : existing;
}

export type ProseSegment = {
  kind: "text" | "code" | "bold" | "action" | "ooc" | "dialogue";
  text: string;
};

const SPEAKER_LABEL_ONLY_RE = /^[\p{L}][\p{L}\p{M} .'\u2019-]{0,30}:$/u;

/**
 * True when an assistant message has no *asterisk* markup at all, yet is
 * formatted as novel-style quoted dialogue (at least one line opens with a
 * straight or curly quote and contains a closed quoted span). In that layout,
 * unquoted runs between quotes are narration beats and can be styled cleanly
 * as italic actions without altering the stored text.
 */
export function usesNovelNarrationFormat(text: string): boolean {
  if (!text || text.includes("*")) return false;
  if (!/(^|\n)[ \t]*["\u201c]/.test(text)) return false;
  return /"[^"\n]+"|\u201c[^\u201d\n]+\u201d/.test(text);
}

function lineHasBalancedQuotes(line: string): boolean {
  const straight = (line.match(/"/g) ?? []).length;
  if (straight % 2 !== 0) return false;
  const curlyOpen = (line.match(/\u201c/g) ?? []).length;
  const curlyClose = (line.match(/\u201d/g) ?? []).length;
  return curlyOpen === curlyClose;
}

function pushNarrationRun(out: ProseSegment[], raw: string, styleAsAction: boolean) {
  if (!raw) return;
  if (!styleAsAction) {
    out.push({ kind: "text", text: raw });
    return;
  }
  const core = raw.trim();
  if (!core || !/\p{L}/u.test(core) || SPEAKER_LABEL_ONLY_RE.test(core)) {
    out.push({ kind: "text", text: raw });
    return;
  }
  const lead = raw.match(/^\s*/)![0];
  const trail = raw.match(/\s*$/)![0];
  if (lead) out.push({ kind: "text", text: lead });
  out.push({ kind: "action", text: core });
  if (trail) out.push({ kind: "text", text: trail });
}

function splitActionBlock(block: string): string[] {
  if (block.length < 60 || !block.includes("*")) return [block];
  // Split around full-sentence *action.* (or *action*.) beats of at least 12
  // chars so walls of inline action + dialogue breathe across paragraphs
  // without breaking short inline beats like `*nods* Hi`.
  const fullActionRe = /\*[^*\n]{12,}(?:[.!?…]\*|\*[.!?…]+)/g;
  const matches = [...block.matchAll(fullActionRe)];
  if (matches.length === 0) return [block];

  const parts: string[] = [];
  let cursor = 0;
  for (const m of matches) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const before = block.slice(cursor, start).trim();
    if (before) parts.push(before);
    parts.push(m[0].trim());
    cursor = end;
  }
  const tail = block.slice(cursor).trim();
  if (tail) parts.push(tail);
  return parts.length >= 2 ? parts : [block];
}

/**
 * Split a chat message into display paragraphs. Respects explicit blank lines
 * (`\n\n`). For assistant replies, also treats single newline breaks between
 * beats as distinct paragraphs and gently breaks single-line walls of
 * `*action.*` + dialogue into readable paragraphs without altering a single
 * word of the stored text.
 */
export function splitDisplayParagraphs(text: string, isAssistant = false): string[] {
  const normalized = (text || "").replace(/\r\n/g, "\n");
  if (!normalized) return [""];
  if (/\n\s*\n/.test(normalized)) {
    return normalized.split(/\n\s*\n/).filter((p) => p.length > 0);
  }
  if (!isAssistant) return [normalized];

  if (normalized.includes("\n")) {
    const lines = normalized.split("\n").map((l) => l.trim()).filter((l) => l.length > 0);
    if (lines.length >= 2) {
      return lines.flatMap((line) => splitActionBlock(line));
    }
  }

  return splitActionBlock(normalized);
}

/**
 * Parse a single line of chat prose into styled segments:
 * `code`, **bold**, *action*, ((OOC)), "straight" / “curly” dialogue.
 * Also inserts a clean visual separator when an *action* beat is glued directly
 * to adjacent words (e.g. `*slaps*hey` -> `*slaps*` + ` ` + `hey`).
 */
export function parseProseLine(line: string, novelNarrationMode = false): ProseSegment[] {
  const out: ProseSegment[] = [];
  const styleUnquoted = novelNarrationMode && lineHasBalancedQuotes(line);
  const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\n]+\*)|(\(\([^)]+\)\))|("[^"\n]+")|(\u201c[^\u201d\n]+\u201d)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(line))) {
    if (match.index > lastIndex) {
      pushNarrationRun(out, line.slice(lastIndex, match.index), styleUnquoted);
    }
    const token = match[0];
    if (token.startsWith("`")) {
      out.push({ kind: "code", text: token.slice(1, -1) });
    } else if (token.startsWith("**")) {
      out.push({ kind: "bold", text: token.slice(2, -2) });
    } else if (token.startsWith("*")) {
      const beforeChar = match.index > 0 ? line[match.index - 1] : "";
      if (beforeChar && /[\p{L}\p{N}]/u.test(beforeChar)) {
        out.push({ kind: "text", text: " " });
      }
      out.push({ kind: "action", text: token.slice(1, -1) });
      const afterChar = pattern.lastIndex < line.length ? line[pattern.lastIndex] : "";
      if (afterChar && /[\p{L}\p{N}"\u201c]/u.test(afterChar)) {
        out.push({ kind: "text", text: " " });
      }
    } else if (token.startsWith("((")) {
      out.push({ kind: "ooc", text: token });
    } else {
      out.push({ kind: "dialogue", text: token });
    }
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < line.length) {
    pushNarrationRun(out, line.slice(lastIndex), styleUnquoted);
  }
  return out;
}

/**
 * Wrap the selected text (or insert a placeholder at the cursor) inside the
 * roleplay composer for quick *action*, "dialogue", or ((OOC)) formatting.
 */
export function wrapComposerSelection(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  prefix: string,
  suffix: string,
  placeholder: string,
  maxLength = 4000
): { value: string; cursorStart: number; cursorEnd: number } {
  const start = Math.max(0, Math.min(selectionStart, value.length));
  const end = Math.max(start, Math.min(selectionEnd, value.length));
  const selected = value.slice(start, end);
  const inner = selected || placeholder;
  const before = value.slice(0, start);
  const after = value.slice(end);
  const needsLeadingSpace = before.length > 0 && !/[\s(\[{*"]$/.test(before);
  const leading = needsLeadingSpace ? " " : "";
  const needsTrailingSpace = after.length === 0 || !/^[\s.,!?;:)\]}"*']/.test(after);
  let trailing = needsTrailingSpace ? " " : "";
  let combined = `${before}${leading}${prefix}${inner}${suffix}${trailing}${after}`;
  if (combined.length > maxLength && trailing) {
    trailing = "";
    combined = `${before}${leading}${prefix}${inner}${suffix}${after}`;
  }
  if (combined.length > maxLength) {
    return { value, cursorStart: start, cursorEnd: end };
  }
  const innerStart = before.length + leading.length + prefix.length;
  const innerEnd = innerStart + inner.length;
  return { value: combined, cursorStart: innerStart, cursorEnd: innerEnd };
}

/** Relative time label used by the story switcher and history cards. */
export function relativeTimeLabel(iso?: string, now: number = Date.now()): string | null {
  if (!iso) return null;
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return null;
  const diffMs = Math.max(0, now - then);
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
