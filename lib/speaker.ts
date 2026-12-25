/**
 * Speaker handoff display.
 *
 * The backend lets another character take over a reply from inside a chat
 * ("*Abigail leaves and Amy takes over*"). That reply is stored in this chat
 * and may open with "Name: ", "**Name**: ", or "*Name:* ". These helpers
 * recognize such replies so the UI labels the active speaker cleanly instead
 * of always showing the chat's primary character.
 *
 * Stored text is never modified; this is display only. To avoid mistaking an
 * ordinary "Listen: ..." or "Note: ..." for a speaker, a prefix only counts
 * when the recent user messages mention that name (or an ongoing handoff is
 * already active for that speaker). This mirrors the backend's speaker handoff
 * detector.
 */

export type SpeakerMessage = { role: string; content: string };
export type SpeakerInfo = { speaker: string; text: string };

const PREFIX = /^\s*(?:\*{1,2})?([\p{Lu}][\p{L}\p{M}'’.\- ]{0,29}?)(?:\*{1,2})?:(?:\*{1,2})?[ \t]+(?=\S)/u;
const NON_SPEAKER_PREFIXES = new Set([
  "note", "tip", "warning", "hint", "listen", "look", "wait", "update",
  "scene", "setting", "time", "location", "ooc", "narrator", "system",
]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function mentionsName(text: string, name: string): boolean {
  if (!name.trim()) return false;
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(name.trim())}($|[^\\p{L}\\p{N}])`, "iu").test(text);
}

/** Per-message speaker info (null for the chat's own character and for user messages). */
export function computeSpeakers(messages: SpeakerMessage[], characterName: string): (SpeakerInfo | null)[] {
  const own = characterName.trim().toLowerCase();
  const recentUsers: string[] = [];
  let ongoing = "";

  return messages.map((message) => {
    if (message.role === "user") {
      recentUsers.push(message.content);
      if (recentUsers.length > 2) recentUsers.shift();
      return null;
    }
    if (message.role !== "assistant") return null;

    const match = PREFIX.exec(message.content);
    const name = match?.[1]?.trim() ?? "";
    const lower = name.toLowerCase();
    if (!match || !name || lower === own || NON_SPEAKER_PREFIXES.has(lower)) {
      ongoing = "";
      return null;
    }

    const mentionedRecently = recentUsers.some((text) => mentionsName(text, name));
    if (mentionedRecently || ongoing.toLowerCase() === lower) {
      ongoing = name;
      return { speaker: name, text: message.content.slice(match[0].length) };
    }
    ongoing = "";
    return null;
  });
}
