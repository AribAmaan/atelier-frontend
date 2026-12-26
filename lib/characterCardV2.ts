/**
 * Zero-dependency TavernAI / Spec V2 & V3 Character Card PNG + JSON parser and
 * V2 exporter. Lets users drag-and-drop character cards from Chub.ai,
 * JanitorAI, Pygmalion, and SillyTavern straight into Atelier — preserving
 * alternate greetings, dialogue examples, tags, embedded lorebooks
 * (`character_book`), and the card's PNG portrait itself.
 */

export type ImportedLoreEntry = {
  title: string;
  keywords: string;
  content: string;
  alwaysActive?: boolean;
  priority?: number;
};

export type ParsedV2Card = {
  name: string;
  tagline: string;
  personality: string;
  backstory: string;
  greeting: string;
  alternateGreetings?: string[];
  examples?: string;
  tags?: string;
  isExplicit: boolean;
  roleplayNotes?: string;
  loreEntries?: ImportedLoreEntry[];
};

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function decodeBase64Utf8(b64: string): string {
  const clean = b64.replace(/\s+/g, "");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder("utf-8").decode(bytes);
}

/**
 * Extracts raw Character Card JSON from a PNG's `tEXt` chunk (`ccv3` preferred,
 * fallback to `chara`). Returns null if the buffer is not a PNG character card.
 */
export function extractCharacterJsonFromPng(buffer: ArrayBuffer): unknown | null {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 24) return null;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return null;
  }

  const view = new DataView(buffer);
  let offset = 8;
  let v3Json: string | null = null;
  let v2Json: string | null = null;

  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7]
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) break;

    if (type === "tEXt") {
      // Format: <keyword>\0<latin1 text>
      let nul = -1;
      for (let i = dataStart; i < dataEnd; i++) {
        if (bytes[i] === 0) {
          nul = i;
          break;
        }
      }
      if (nul > dataStart) {
        const keyword = new TextDecoder("latin1").decode(bytes.subarray(dataStart, nul)).toLowerCase();
        if (keyword === "ccv3" || keyword === "chara") {
          const payload = new TextDecoder("latin1").decode(bytes.subarray(nul + 1, dataEnd));
          try {
            const decoded = decodeBase64Utf8(payload);
            if (keyword === "ccv3") v3Json = decoded;
            else if (!v2Json) v2Json = decoded;
          } catch {
            // Try raw JSON fallback in case a non-standard exporter omitted base64.
            if (payload.trim().startsWith("{")) {
              if (keyword === "ccv3") v3Json = payload;
              else if (!v2Json) v2Json = payload;
            }
          }
        }
      }
    }

    offset = dataEnd + 4;
    if (type === "IEND") break;
  }

  const chosen = v3Json ?? v2Json;
  if (!chosen) return null;
  return JSON.parse(chosen);
}

/** True when an object looks like a TavernAI V1 / Spec V2 / Spec V3 card. */
export function isTavernCardPayload(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  if (obj.spec === "chara_card_v2" || obj.spec === "chara_card_v3") return true;
  if (obj.data && typeof obj.data === "object" && "first_mes" in (obj.data as Record<string, unknown>)) return true;
  return typeof obj.first_mes === "string" || typeof obj.mes_example === "string";
}

function replaceTavernPlaceholders(text: string, charName: string): string {
  if (!text) return "";
  return text
    .replace(/\{\{\s*char\s*\}\}/gi, charName || "Character")
    .replace(/\{\{\s*user\s*\}\}/gi, "you");
}

function parseMesExample(raw: string, charName: string): string | undefined {
  const text = (raw || "").trim();
  if (!text) return undefined;
  const turns: { user: string; character: string }[] = [];
  const blocks = text.split(/<START>/i).map((b) => b.trim()).filter(Boolean);
  for (const block of blocks) {
    let pendingUser = "";
    const lines = block.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const userMatch = /^(?:\{\{user\}\}|user|you)\s*:\s*(.+)$/i.exec(trimmed);
      if (userMatch) {
        pendingUser = replaceTavernPlaceholders(userMatch[1].trim(), charName).slice(0, 400);
        continue;
      }
      const charRe = new RegExp(`^(?:\\{\\{char\\}\\}|char|${charName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})\\s*:\\s*(.+)$`, "i");
      const charMatch = charRe.exec(trimmed);
      if (charMatch) {
        turns.push({ user: pendingUser, character: replaceTavernPlaceholders(charMatch[1].trim(), charName).slice(0, 400) });
        pendingUser = "";
        if (turns.length >= 8) break;
      }
    }
    if (turns.length >= 8) break;
  }
  return turns.length > 0 ? JSON.stringify(turns) : undefined;
}

function extractCharacterBook(book: unknown): ImportedLoreEntry[] {
  if (!book || typeof book !== "object") return [];
  const rawEntries = (book as Record<string, unknown>).entries;
  const list = Array.isArray(rawEntries)
    ? rawEntries
    : rawEntries && typeof rawEntries === "object"
      ? Object.values(rawEntries as Record<string, unknown>)
      : [];
  const out: ImportedLoreEntry[] = [];
  for (const item of list.slice(0, 50)) {
    if (!item || typeof item !== "object") continue;
    const e = item as Record<string, unknown>;
    if (e.enabled === false) continue;
    const content = typeof e.content === "string" ? e.content.trim().slice(0, 2000) : "";
    if (!content) continue;
    const keys = Array.isArray(e.keys)
      ? e.keys.filter((k): k is string => typeof k === "string" && k.trim().length > 0)
      : typeof e.keys === "string"
        ? [e.keys]
        : [];
    const title = (typeof e.name === "string" && e.name.trim()
      ? e.name.trim()
      : typeof e.comment === "string" && e.comment.trim()
        ? e.comment.trim()
        : keys[0] || "World Info"
    ).slice(0, 120);
    const priority = typeof e.priority === "number" && Number.isFinite(e.priority)
      ? Math.max(0, Math.min(100, Math.round(e.priority)))
      : 10;
    out.push({
      title,
      keywords: keys.join(", ").slice(0, 500),
      content,
      alwaysActive: e.constant === true || keys.length === 0,
      priority,
    });
  }
  return out;
}

const NSFW_TAG_RE = /\b(?:nsfw|smut|erotica|explicit|18\+|adult|lewd|hentai|ecchi)\b/i;

/** Converts a TavernAI V1 / Spec V2 / Spec V3 JSON object into Atelier format. */
export function convertTavernCardToAtelier(raw: unknown): ParsedV2Card {
  const root = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const data = (root.data && typeof root.data === "object" ? root.data : root) as Record<string, unknown>;

  const name = typeof data.name === "string" ? data.name.trim().slice(0, 191) : "";
  const description = replaceTavernPlaceholders(typeof data.description === "string" ? data.description.trim() : "", name);
  const scenario = replaceTavernPlaceholders(typeof data.scenario === "string" ? data.scenario.trim() : "", name);
  const rawPersonality = replaceTavernPlaceholders(typeof data.personality === "string" ? data.personality.trim() : "", name);
  const firstMes = replaceTavernPlaceholders(typeof data.first_mes === "string" ? data.first_mes.trim() : "", name);
  const creatorNotes = replaceTavernPlaceholders(typeof data.creator_notes === "string" ? data.creator_notes.trim() : "", name);
  const systemPrompt = replaceTavernPlaceholders(typeof data.system_prompt === "string" ? data.system_prompt.trim() : "", name);

  const personality = (rawPersonality || description.slice(0, 800) || `${name || "Character"} with a distinct voice.`).slice(0, 4000);
  const backstoryParts = [description, scenario ? `Scenario: ${scenario}` : ""].filter(Boolean);
  const backstory = (backstoryParts.join("\n\n") || personality).slice(0, 4000);
  const greeting = (firstMes || `*${name || "They"} glance up as you arrive.* "Hey there."`).slice(0, 4000);

  const rawTagline = creatorNotes.split(/\r?\n/)[0]?.trim() || description.split(/[.!?\n]/)[0]?.trim() || "";
  const tagline = rawTagline.slice(0, 160);

  const tagList = Array.isArray(data.tags)
    ? data.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0).map((t) => t.trim().slice(0, 30)).slice(0, 10)
    : [];
  const isExplicit = tagList.some((t) => NSFW_TAG_RE.test(t)) || NSFW_TAG_RE.test(creatorNotes);

  const alternateGreetings = Array.isArray(data.alternate_greetings)
    ? data.alternate_greetings
        .filter((g): g is string => typeof g === "string" && g.trim().length > 0)
        .map((g) => replaceTavernPlaceholders(g.trim(), name).slice(0, 2000))
        .slice(0, 10)
    : [];

  const examples = typeof data.mes_example === "string" ? parseMesExample(data.mes_example, name || "Character") : undefined;
  const loreEntries = extractCharacterBook(data.character_book).map((e) => ({
    ...e,
    content: replaceTavernPlaceholders(e.content, name).slice(0, 2000),
  }));

  return {
    name,
    tagline,
    personality,
    backstory,
    greeting,
    ...(alternateGreetings.length > 0 ? { alternateGreetings } : {}),
    ...(examples ? { examples } : {}),
    ...(tagList.length > 0 ? { tags: JSON.stringify(tagList) } : {}),
    isExplicit,
    ...(isExplicit && systemPrompt ? { roleplayNotes: systemPrompt.slice(0, 1200) } : {}),
    ...(loreEntries.length > 0 ? { loreEntries } : {}),
  };
}

/** Export any Atelier character into a spec-compliant TavernAI V2 JSON card. */
export function buildV2CharacterCardJson(character: {
  name: string;
  tagline?: string;
  personality: string;
  backstory: string;
  greeting: string;
  alternateGreetings?: string | null;
  examples?: string;
  tags?: string;
  roleplayNotes?: string;
}, loreEntries: ImportedLoreEntry[] = []): string {
  let tags: string[] = [];
  try {
    const parsed = JSON.parse(character.tags || "[]");
    if (Array.isArray(parsed)) tags = parsed.filter((t): t is string => typeof t === "string");
  } catch { /* ignore */ }

  let altGreetings: string[] = [];
  try {
    const parsed = JSON.parse(character.alternateGreetings || "[]");
    if (Array.isArray(parsed)) altGreetings = parsed.filter((g): g is string => typeof g === "string");
  } catch { /* ignore */ }

  let mesExample = "";
  try {
    const parsed = JSON.parse(character.examples || "[]");
    if (Array.isArray(parsed)) {
      mesExample = parsed
        .map((t: { user?: string; character?: string }) =>
          `<START>\n${t.user ? `{{user}}: ${t.user}\n` : ""}${t.character ? `{{char}}: ${t.character}` : ""}`
        )
        .join("\n");
    }
  } catch { /* ignore */ }

  const card = {
    spec: "chara_card_v2",
    spec_version: "2.0",
    data: {
      name: character.name,
      description: character.backstory,
      personality: character.personality,
      scenario: character.tagline || "",
      first_mes: character.greeting,
      mes_example: mesExample,
      creator_notes: character.tagline || "",
      system_prompt: character.roleplayNotes || "",
      post_history_instructions: "",
      alternate_greetings: altGreetings,
      tags,
      creator: "Atelier",
      character_version: "1.0",
      ...(loreEntries.length > 0
        ? {
            character_book: {
              name: `${character.name} Lorebook`,
              entries: loreEntries.map((e, idx) => ({
                id: idx + 1,
                name: e.title,
                keys: e.keywords.split(",").map((k) => k.trim()).filter(Boolean),
                content: e.content,
                enabled: true,
                constant: Boolean(e.alwaysActive),
                priority: e.priority ?? 10,
              })),
            },
          }
        : {}),
    },
  };

  return JSON.stringify(card, null, 2);
}
