"use client";

/// <reference types="react" />
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useCallback,
  type ReactNode,
  type FormEvent,
  type KeyboardEvent,
  type TouchEvent,
} from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { apiFetch, resolveMediaUrl } from "@/lib/api";
import { getCharacterBackground } from "@/lib/characterBackgrounds";
import RequireAuth from "@/components/RequireAuth";
import ConfirmDialog from "@/components/ConfirmDialog";
import RoleplayModelPicker from "@/components/RoleplayModelPicker";
import MemoryPanel from "@/components/MemoryPanel";
import StorySwitcher from "@/components/StorySwitcher";
import AppShell from "@/components/AppShell";
import StoryDirector from "@/components/StoryDirector";
import PersonaPickerModal, { type SavedPersona } from "@/components/PersonaPickerModal";
import { buildV2CharacterCardJson } from "@/lib/characterCardV2";
import { extractEvents, reconcileReplyFinal } from "@/lib/chatStream";
import {
  activeVariantOf,
  deriveStoryTitle,
  isDefaultStoryTitle,
  mergeLatestMessagesPage,
  messagePinExcerpt,
  parseProseLine,
  prependOlderMessagesPage,
  splitDisplayParagraphs,
  usesNovelNarrationFormat,
  variantCountOf,
  wrapComposerSelection,
  type ChatConversation,
  type ChatMessage,
  type ChatPagination,
  type MemoryPin,
} from "@/lib/chatModel";
import { DEFAULT_STORY, loadStory, readLocal, writeLocal, type StorySettings } from "@/lib/storySettings";
import AvatarGenerateModal from "@/components/AvatarGenerateModal";
import {
  loadRoleplayPreferences,
  saveRoleplayPreferences,
  type RoleplayPreferences,
} from "@/lib/roleplayPreferences";
import {
  activeEngineEmoji,
  activeEngineLabel,
  engineById,
  resolveEngineId,
  type RoleplayEngineId,
} from "@/lib/roleplayEngines";
import { computeSpeakers } from "@/lib/speaker";
import { MEMBERSHIP_TIERS } from "@/lib/premium";

type Character = {
  id: string;
  name: string;
  tagline: string;
  avatarEmoji: string;
  avatarUrl: string | null;
  backgroundUrl: string | null;
  accentColor: string;
  personality?: string;
  backstory?: string;
  greeting: string;
  alternateGreetings?: string | null;
  isExplicit: boolean;
  roleplayNotes?: string;
  examples?: string;
  tags?: string;
};

type ReplyLengthMode = "short" | "balanced" | "detailed";
const REPLY_LENGTH_KEY = "rolichat:replyLength";
const REPLY_LENGTH_OPTIONS: { id: ReplyLengthMode; label: string; hint: string }[] = [
  { id: "short", label: "Short", hint: "Snappy, punchy turns" },
  { id: "balanced", label: "Balanced", hint: "Classic 2–3 paragraph pacing" },
  { id: "detailed", label: "Novella", hint: "Rich long-form storytelling (up to 280w)" },
];

function getSavedReplyLength(): ReplyLengthMode {
  if (typeof window === "undefined") return "balanced";
  const stored = readLocal<unknown>(REPLY_LENGTH_KEY, "balanced");
  return stored === "short" || stored === "balanced" || stored === "detailed" ? stored : "balanced";
}

type Message = ChatMessage;
type Reaction = { emoji: string; count: number; reacted: boolean };
type ChatTheme = "midnight" | "aurora" | "ember";
type TextSize = "sm" | "md" | "lg";

type ChatPayload = {
  character: Character;
  conversation: ChatConversation | null;
  conversations?: ChatConversation[];
  messages: Message[];
  relationshipLevel?: number;
  hasMore?: boolean;
  nextCursor?: string | null;
  pagination?: ChatPagination;
};

type VariantsEvent = { count?: number; activeVariant?: number; messageId?: string };

type StreamOutcome = {
  ok: boolean;
  aborted: boolean;
  networkError: boolean;
  fatal: boolean;
  fatalMessage?: string;
  text: string;
  sawFinal: boolean;
  variantsEvent?: VariantsEvent;
};

type SendAction = {
  type: "send";
  text: string;
  sceneDirective?: string;
  requestId: string;
  conversationId: string | null;
};

type EditAction = {
  type: "edit";
  messageId: string;
  editContent: string;
  conversationId: string | null;
};

type LastAction = SendAction | EditAction | { type: "regenerate"; conversationId: string | null } | null;

const CHAT_THEMES: { id: ChatTheme; label: string; emoji: string }[] = [
  { id: "midnight", label: "Midnight", emoji: "🌙" },
  { id: "aurora", label: "Aurora", emoji: "🌌" },
  { id: "ember", label: "Ember", emoji: "🔥" },
];

const TEXT_SIZES: { id: TextSize; label: string }[] = [
  { id: "sm", label: "A-" },
  { id: "md", label: "A" },
  { id: "lg", label: "A+" },
];

const REACTION_EMOJIS = ["❤️", "🔥", "😂", "😮", "😢"];

const SCENARIO_ACTIONS = [
  { label: "Ask a question", action: "*I pause, curious.* What haven't you told me yet?" },
  { label: "Look closer", action: "*I take a closer look at our surroundings, searching for something I might have missed.*" },
  { label: "Make a choice", action: "*I take a breath and step forward.* All right. Let's do this together." },
  { label: "Share a moment", action: "*I sit beside you, letting the comfortable silence settle.*" },
];

const VOICE_SPEEDS = [1, 1.25, 1.5, 1.75] as const;
const MAX_MESSAGE_LENGTH = 4000;
const VOICE_SPEED_KEY = "rolichat:chat:voice-speed";
const TEXT_SIZE_KEY = "rolichat:chat:text-size";
const HISTORY_PAGE_SIZE = 100;

function getChatTheme(): ChatTheme {
  if (typeof window === "undefined") return "midnight";
  let stored: string | null = null;
  try { stored = localStorage.getItem("rolichat:chat:theme"); } catch { return "midnight"; }
  if (stored === "midnight" || stored === "aurora" || stored === "ember") return stored;
  return "midnight";
}

function saveChatTheme(theme: ChatTheme) {
  if (typeof window === "undefined") return;
  try { localStorage.setItem("rolichat:chat:theme", theme); } catch { /* Optional preference. */ }
}

function getVoiceSpeed(): number {
  if (typeof window === "undefined") return 1;
  const stored = readLocal<unknown>(VOICE_SPEED_KEY, 1);
  return typeof stored === "number" && (VOICE_SPEEDS as readonly number[]).includes(stored) ? stored : 1;
}

function getTextSize(): TextSize {
  if (typeof window === "undefined") return "md";
  const stored = readLocal<unknown>(TEXT_SIZE_KEY, "md");
  return stored === "sm" || stored === "md" || stored === "lg" ? stored : "md";
}

function buildChatBody(prefs: RoleplayPreferences, payload: Record<string, unknown>): string {
  const engineSelected = Boolean(prefs.engineId && prefs.engineId !== "custom");
  return JSON.stringify({
    ...payload,
    explicitMode: prefs.explicitMode,
    ...(engineSelected ? { engineId: prefs.engineId } : {}),
    ...(engineSelected || prefs.explicitMode
      ? { spiceLevel: prefs.spiceLevel, roleplayStyle: prefs.roleplayStyle }
      : {}),
  });
}

function readStoryParam(): string | null {
  if (typeof window === "undefined") return null;
  const value = new URLSearchParams(window.location.search).get("story");
  return value && value.trim() ? value.trim() : null;
}

function writeStoryParam(conversationId: string | null) {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    if (conversationId) url.searchParams.set("story", conversationId);
    else url.searchParams.delete("story");
    const next = `${url.pathname}${url.search}${url.hash}`;
    if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== next) {
      window.history.replaceState(window.history.state, "", next);
    }
  } catch { /* URL sync is a convenience; never break the chat for it. */ }
}

function isAbortError(err: unknown): boolean {
  return Boolean(err && typeof err === "object" && (err as { name?: string }).name === "AbortError");
}

function formatTime(iso?: string) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function renderMessageContent(text: string, isAssistant = false): ReactNode {
  const novelNarration = isAssistant && usesNovelNarrationFormat(text);
  const hasAsteriskActions = isAssistant && /\*[^*\n]+\*/.test(text);
  const paragraphs = splitDisplayParagraphs(text, isAssistant);
  if (paragraphs.length <= 1) {
    const lines = paragraphs[0].split("\n");
    return lines.map((line, li) => (
      <span key={li}>
        {renderInline(line, novelNarration, hasAsteriskActions)}
        {li < lines.length - 1 && <br />}
      </span>
    ));
  }
  return paragraphs.map((para, pi) => {
    const lines = para.split("\n");
    return (
      <p key={pi} className="rp-prose-p">
        {lines.map((line, li) => (
          <span key={li}>
            {renderInline(line, novelNarration, hasAsteriskActions)}
            {li < lines.length - 1 && <br />}
          </span>
        ))}
      </p>
    );
  });
}

function renderInline(line: string, novelNarration = false, highlightUnquotedSpeech = false): ReactNode[] {
  return parseProseLine(line, novelNarration).map((seg, idx) => {
    if (seg.kind === "code") {
      return (
        <code key={idx} className="bg-plum-deep/60 rounded px-1 py-0.5 text-[0.9em] font-mono">
          {seg.text}
        </code>
      );
    }
    if (seg.kind === "bold") {
      return <strong key={idx} className="font-semibold text-parchment">{seg.text}</strong>;
    }
    if (seg.kind === "action") {
      return <em key={idx} className="rp-prose-action">{seg.text}</em>;
    }
    if (seg.kind === "ooc") {
      return <span key={idx} className="rp-prose-ooc">{seg.text}</span>;
    }
    if (seg.kind === "dialogue") {
      return <span key={idx} className="rp-prose-dialogue">{seg.text}</span>;
    }
    if (highlightUnquotedSpeech && seg.text.trim() && /[\p{L}\p{N}]/u.test(seg.text)) {
      return <span key={idx} className="rp-prose-dialogue">{seg.text}</span>;
    }
    return seg.text;
  });
}

function shouldAutoTitleFor(conv: ChatConversation | null | undefined, priorMessages: Message[], text: string): boolean {
  const clean = text.trim();
  if (!conv || !isDefaultStoryTitle(conv.title) || !clean) return false;
  const userMessages = priorMessages.filter((m) => m.role === "user");
  if (userMessages.length === 0) return true;
  return userMessages.length === 1 && userMessages[0].content.trim() === clean;
}

function appendVariantLocally(message: Message, text: string): { variants: string[]; activeVariant: number } {
  const base = Array.isArray(message.variants) && message.variants.length > 0
    ? [...message.variants]
    : [message.content];
  const rawCurrent = typeof message.activeVariant === "number" ? Math.trunc(message.activeVariant) : 0;
  const current = rawCurrent >= 0 && rawCurrent < base.length ? rawCurrent : 0;
  if (base[current] === undefined) base[current] = message.content;
  const currentContent = base[current] ?? message.content;
  if (currentContent === text) return { variants: base, activeVariant: current };
  const existing = base.indexOf(text);
  if (existing >= 0) return { variants: base, activeVariant: existing };
  base.push(text);
  return { variants: base, activeVariant: base.length - 1 };
}

/** Fallback when the post-stream refresh fails: fold the streamed reply into
 * the previous assistant message as a variant so the live text never flashes
 * away and the version pager still works. */
function collapseRegeneratedReply(
  previousMessages: Message[],
  tempId: string,
  text: string,
  variantsEvent: VariantsEvent | undefined,
  hadAssistant: boolean
): Message[] {
  const base = previousMessages.filter((m) => m.id !== tempId);
  if (hadAssistant && base.length > 0) {
    const idx = base.length - 1;
    const last = base[idx];
    if (last.role === "assistant") {
      const local = appendVariantLocally(last, text);
      const variants = [...local.variants];
      let activeVariant = local.activeVariant;
      if (variantsEvent && variantsEvent.messageId === last.id) {
        if (typeof variantsEvent.count === "number" && variantsEvent.count > 0) {
          const count = Math.max(1, Math.trunc(variantsEvent.count));
          while (variants.length < count) variants.push("");
          if (variants.length > count) variants.length = count;
        }
        if (typeof variantsEvent.activeVariant === "number") {
          activeVariant = Math.min(Math.max(0, Math.trunc(variantsEvent.activeVariant)), variants.length - 1);
        }
      }
      if (variants.length === 0) variants.push(text);
      if (!variants[activeVariant]) variants[activeVariant] = text;
      return [
        ...base.slice(0, idx),
        { ...last, content: text, activeVariant, variantCount: variants.length, variants, streaming: false, pending: false },
      ];
    }
  }
  return [
    ...base,
    { id: tempId, role: "assistant", content: text, activeVariant: 0, variantCount: 1, variants: [text], streaming: false, pending: false },
  ];
}

function readPagination(data: ChatPayload): { hasMore: boolean; nextCursor: string | null } {
  const hasMore = Boolean(data.hasMore ?? data.pagination?.hasMore ?? false);
  const rawCursor = data.nextCursor ?? data.pagination?.nextCursor ?? null;
  const nextCursor = hasMore && typeof rawCursor === "string" && rawCursor.trim() ? rawCursor.trim() : null;
  return { hasMore: Boolean(hasMore && nextCursor), nextCursor };
}

export default function ChatPage() {
  const { characterId } = useParams<{ characterId: string }>();
  const router = useRouter();
  const activeCharacterRef = useRef(characterId);
  activeCharacterRef.current = characterId;

  const [character, setCharacter] = useState<Character | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [notFound, setNotFound] = useState(false);
  const [toast, setToast] = useState("");
  const [showJump, setShowJump] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [roleplayPrefs, setRoleplayPrefs] = useState<RoleplayPreferences>(() =>
    characterId ? loadRoleplayPreferences(characterId, false) : loadRoleplayPreferences("", false)
  );
  const [enginePickerOpen, setEnginePickerOpen] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [avatarModalOpen, setAvatarModalOpen] = useState(false);
  const [loadingAudioId, setLoadingAudioId] = useState<string | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [voiceError, setVoiceError] = useState("");
  const [voiceSpeed, setVoiceSpeed] = useState<number>(getVoiceSpeed);
  const audioCacheRef = useRef<Map<string, string>>(new Map());
  const audioElRef = useRef<HTMLAudioElement | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingRole, setEditingRole] = useState<"user" | "assistant" | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  const [theme, setTheme] = useState<ChatTheme>(getChatTheme);
  const [textSize, setTextSize] = useState<TextSize>(getTextSize);
  const [focusMode, setFocusMode] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const [reactions, setReactions] = useState<Map<string, Reaction[]>>(new Map());
  const [showQuickActions, setShowQuickActions] = useState(false);
  const [showScenarioActions, setShowScenarioActions] = useState(false);
  const [relationshipLevel, setRelationshipLevel] = useState(0);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<{ id: string; displayName: string; email: string } | null>(null);
  const [chatMenuOpen, setChatMenuOpen] = useState(false);
  const [story, setStory] = useState<StorySettings>(DEFAULT_STORY);
  const [directorOpen, setDirectorOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [searchIndex, setSearchIndex] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const localKeyRef = useRef("");
  const [expandedAvatar, setExpandedAvatar] = useState<string | null>(null);

  const [conversationId, setConversationId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<ChatConversation[]>([]);
  const [storySwitcherOpen, setStorySwitcherOpen] = useState(false);
  const [storyLoading, setStoryLoading] = useState(false);
  const [storyPins, setStoryPins] = useState<MemoryPin[]>([]);
  const [memoryInfo, setMemoryInfo] = useState({ hasSummary: false, summarizedThrough: 0, totalMessages: 0 });
  const [pinningId, setPinningId] = useState<string | null>(null);
  const [swipingId, setSwipingId] = useState<string | null>(null);
  const [streamStatus, setStreamStatus] = useState("");

  // Leapfrog features: Reply Length mode, Multi-Persona binding, Chat Branching,
  // In-Chat Scene/Selfie visualization, Alternate Greetings, and Push-to-Talk Mic STT.
  const [replyLength, setReplyLength] = useState<ReplyLengthMode>(getSavedReplyLength);
  const [personaModalOpen, setPersonaModalOpen] = useState(false);
  const [activePersona, setActivePersona] = useState<SavedPersona | null>(null);
  const activePersonaRef = useRef<SavedPersona | null>(null);
  activePersonaRef.current = activePersona;
  const [activePersonaId, setActivePersonaId] = useState<string | null>(null);
  const [greetingIndex, setGreetingIndex] = useState(0);
  const [branchingId, setBranchingId] = useState<string | null>(null);
  const [sceneImages, setSceneImages] = useState<Record<string, { url: string; mode: "scene" | "selfie"; failed?: boolean }>>({});
  const [visualizingId, setVisualizingId] = useState<string | null>(null);
  const [micSupported, setMicSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const speechRecRef = useRef<{ stop: () => void } | null>(null);

  const conversationIdRef = useRef<string | null>(null);
  const conversationsRef = useRef<ChatConversation[]>([]);
  const draftKeyRef = useRef("");
  const prevDraftScopeRef = useRef("");
  const loadSeqRef = useRef(0);
  const inputRef = useRef("");
  const messagesRef = useRef<Message[]>([]);
  const playingIdRef = useRef<string | null>(null);
  const speakSeqRef = useRef(0);
  const lastSearchScrollRef = useRef("");
  const memoryRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchSwipeRef = useRef<{ x: number; y: number; messageId: string } | null>(null);
  const hasLoadedOlderRef = useRef(false);

  messagesRef.current = messages;
  inputRef.current = input;
  playingIdRef.current = playingId;

  const editTextareaRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const followLatestRef = useRef(true);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const quickActionsRef = useRef<HTMLDivElement>(null);
  const sendingRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const lastActionRef = useRef<LastAction>(null);

  const showToast = useCallback((text: string) => {
    setToast(text);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 3500);
  }, []);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const el = scrollRef.current;
    if (!el) return;
    followLatestRef.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior });
  }, []);

  const autoResize = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    const style = getComputedStyle(el);
    const minimum = parseFloat(style.minHeight) || 64;
    const maximum = Math.max(minimum, Math.min(200, (window.visualViewport?.height ?? window.innerHeight) * 0.3));
    el.style.maxHeight = `${maximum}px`;
    el.style.height = "0px";
    const wanted = el.scrollHeight + (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0);
    el.style.height = `${Math.max(minimum, Math.min(wanted, maximum))}px`;
    el.style.overflowY = wanted > maximum ? "auto" : "hidden";
  }, []);

  const applyConversationId = useCallback((id: string | null) => {
    conversationIdRef.current = id;
    setConversationId(id);
    writeStoryParam(id);
  }, []);

  const commitConversations = useCallback((list: ChatConversation[]) => {
    conversationsRef.current = list;
    setConversations(list);
  }, []);

  const applyChatPayload = useCallback(
    (data: ChatPayload, opts: { preserveOlder?: boolean } = {}) => {
      if (activeCharacterRef.current !== characterId) return;
      if (data.character) setCharacter(data.character);
      const latestPage = Array.isArray(data.messages) ? (data.messages as Message[]) : [];
      if (opts.preserveOlder && hasLoadedOlderRef.current) {
        setMessages((prev) => mergeLatestMessagesPage(prev, latestPage));
      } else {
        hasLoadedOlderRef.current = false;
        setMessages(latestPage);
        const pageInfo = readPagination(data);
        setHasMoreMessages(pageInfo.hasMore);
        setNextCursor(pageInfo.nextCursor);
      }
      if (Array.isArray(data.conversations)) {
        const list = data.conversations.length === 0 && data.conversation ? [data.conversation] : data.conversations;
        commitConversations(list);
      } else if (data.conversation) {
        commitConversations([data.conversation]);
      }
      applyConversationId(data.conversation?.id ?? null);
      if (typeof data.relationshipLevel === "number") setRelationshipLevel(data.relationshipLevel);
    },
    [characterId, applyConversationId, commitConversations]
  );

  const isStillOnThread = useCallback(
    (storyId: string | null) =>
      activeCharacterRef.current === characterId && conversationIdRef.current === storyId,
    [characterId]
  );

  const fetchChatData = useCallback(
    async (
      storyId: string | null,
      opts: { before?: string | null; signal?: AbortSignal } = {}
    ): Promise<{ res: Response; data: ChatPayload | null }> => {
      const params = new URLSearchParams();
      params.set("limit", String(HISTORY_PAGE_SIZE));
      if (storyId) params.set("conversationId", storyId);
      if (opts.before) params.set("before", opts.before);
      const res = await apiFetch(`/api/chat/${characterId}?${params.toString()}`, { signal: opts.signal });
      const data = res.ok ? ((await res.json().catch(() => null)) as ChatPayload | null) : null;
      return { res, data };
    },
    [characterId]
  );

  const refreshMessages = useCallback(
    async (storyIdArg?: string | null, preserveOlder = true): Promise<boolean> => {
      const storyId = storyIdArg === undefined ? conversationIdRef.current : storyIdArg;
      try {
        const { res, data } = await fetchChatData(storyId);
        if (!res.ok || !data) return false;
        if (activeCharacterRef.current !== characterId) return false;
        if (conversationIdRef.current !== storyId) return false;
        applyChatPayload(data, { preserveOlder });
        return true;
      } catch {
        return false;
      }
    },
    [characterId, fetchChatData, applyChatPayload]
  );

  const refreshMemorySnapshot = useCallback(async () => {
    const storyId = conversationIdRef.current;
    const qs = storyId ? `?conversationId=${encodeURIComponent(storyId)}` : "";
    try {
      const res = await apiFetch(`/api/chat/${characterId}/memory${qs}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return;
      if (activeCharacterRef.current !== characterId || conversationIdRef.current !== storyId) return;
      setStoryPins(Array.isArray(data.pins) ? (data.pins as MemoryPin[]) : []);
      const summary = typeof data.memorySummary === "string" ? data.memorySummary : "";
      const summarized = typeof data.summarizedThrough === "number" ? data.summarizedThrough : 0;
      setMemoryInfo({
        hasSummary: Boolean(summary.trim()) || summarized > 0,
        summarizedThrough: summarized,
        totalMessages: typeof data.totalMessages === "number" ? data.totalMessages : 0,
      });
    } catch { /* Snapshot is optional chrome; chat must keep working. */ }
  }, [characterId]);

  const scheduleMemoryRefresh = useCallback(() => {
    if (memoryRefreshTimerRef.current) clearTimeout(memoryRefreshTimerRef.current);
    // The backend runs summarization in the background after reply completion;
    // refresh once immediately and once shortly after so the Memory pill reflects it.
    void refreshMemorySnapshot();
    memoryRefreshTimerRef.current = setTimeout(() => {
      void refreshMemorySnapshot();
    }, 2800);
  }, [refreshMemorySnapshot]);

  const handleMemoryChanged = useCallback(() => {
    void refreshMemorySnapshot();
    void (async () => {
      try {
        const res = await apiFetch(`/api/chat/${characterId}/conversations`);
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !Array.isArray(data.conversations)) return;
        if (activeCharacterRef.current !== characterId) return;
        commitConversations(data.conversations as ChatConversation[]);
      } catch { /* The chat still works without the refreshed list. */ }
    })();
  }, [characterId, commitConversations, refreshMemorySnapshot]);

  const loadOlderMessages = useCallback(async () => {
    if (loadingOlder || !hasMoreMessages || !nextCursor) return;
    const storyId = conversationIdRef.current;
    const cursor = nextCursor;
    setLoadingOlder(true);
    const el = scrollRef.current;
    const prevScrollHeight = el?.scrollHeight ?? 0;
    const prevScrollTop = el?.scrollTop ?? 0;
    try {
      const { res, data } = await fetchChatData(storyId, { before: cursor });
      if (!res.ok || !data) {
        showToast("Couldn't load earlier messages. Try again.");
        return;
      }
      if (activeCharacterRef.current !== characterId || conversationIdRef.current !== storyId) return;
      const olderPage = Array.isArray(data.messages) ? (data.messages as Message[]) : [];
      const pageInfo = readPagination(data);
      hasLoadedOlderRef.current = true;
      followLatestRef.current = false;
      setMessages((prev) => prependOlderMessagesPage(prev, olderPage));
      setHasMoreMessages(pageInfo.hasMore);
      setNextCursor(pageInfo.nextCursor);
      requestAnimationFrame(() => {
        const container = scrollRef.current;
        if (!container) return;
        const delta = container.scrollHeight - prevScrollHeight;
        if (delta > 0) container.scrollTop = prevScrollTop + delta;
      });
    } catch {
      showToast("Couldn't load earlier messages. Try again.");
    } finally {
      setLoadingOlder(false);
    }
  }, [loadingOlder, hasMoreMessages, nextCursor, fetchChatData, characterId, showToast]);

  const displayEngineId = resolveEngineId(roleplayPrefs, roleplayPrefs.engineId);
  // Replies where another character took over (display only; stored text is unchanged).
  const speakers = useMemo(() => computeSpeakers(messages, character?.name ?? ""), [messages, character?.name]);
  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === conversationId) ?? null,
    [conversations, conversationId]
  );
  const activeStoryTitle = activeConversation?.title?.trim() || "New story";
  const memoryActive = memoryInfo.hasSummary || storyPins.length > 0;
  const pinnedExcerpts = useMemo(
    () => new Set(storyPins.map((pin) => pin.content.replace(/\s+/g, " ").trim())),
    [storyPins]
  );

  const searchNeedle = searchText.trim().toLowerCase();
  const searchMatches = useMemo(() => {
    if (!searchNeedle) return [] as string[];
    return messages.filter((m) => m.content.toLowerCase().includes(searchNeedle)).map((m) => m.id);
  }, [messages, searchNeedle]);
  const safeSearchIndex = searchMatches.length === 0
    ? 0
    : Math.min(Math.max(searchIndex, 0), searchMatches.length - 1);
  const currentSearchId = searchMatches[safeSearchIndex] ?? null;

  useEffect(() => {
    document.documentElement.setAttribute("data-chat-theme", theme);
    saveChatTheme(theme);
  }, [theme]);

  useEffect(() => {
    writeLocal(TEXT_SIZE_KEY, textSize);
  }, [textSize]);

  useEffect(() => {
    writeLocal(VOICE_SPEED_KEY, voiceSpeed);
    if (audioElRef.current) audioElRef.current.playbackRate = voiceSpeed;
  }, [voiceSpeed]);

  useEffect(() => () => {
    abortControllerRef.current?.abort();
    speakSeqRef.current += 1;
    audioElRef.current?.pause();
    if (toastTimer.current) clearTimeout(toastTimer.current);
    if (memoryRefreshTimerRef.current) clearTimeout(memoryRefreshTimerRef.current);
    document.documentElement.removeAttribute("data-chat-theme");
  }, []);

  useEffect(() => {
    if (!openMenuId) return;
    function onClick(e: MouseEvent) {
      const target = e.target as HTMLElement;
      if (!target.closest(".message-menu")) setOpenMenuId(null);
    }
    window.addEventListener("click", onClick, true);
    return () => window.removeEventListener("click", onClick, true);
  }, [openMenuId]);

  useEffect(() => {
    const requestedStory = readStoryParam();
    const seq = ++loadSeqRef.current;
    followLatestRef.current = true;
    hasLoadedOlderRef.current = false;
    abortControllerRef.current?.abort();
    speakSeqRef.current += 1;
    audioElRef.current?.pause();
    playingIdRef.current = null;
    setPlayingId(null);
    setLoadingAudioId(null);
    sendingRef.current = false;
    setSending(false);
    setCharacter(null);
    setMessages([]);
    setHasMoreMessages(false);
    setNextCursor(null);
    setLoadingOlder(false);
    messagesRef.current = [];
    setConversations([]);
    conversationsRef.current = [];
    conversationIdRef.current = null;
    setConversationId(null);
    setInput("");
    inputRef.current = "";
    draftKeyRef.current = "";
    prevDraftScopeRef.current = "";
    setLoadError("");
    setNotFound(false);
    setStory(DEFAULT_STORY);
    localKeyRef.current = "";
    setStorySwitcherOpen(false);
    setStoryLoading(false);
    setMemoryOpen(false);
    setDirectorOpen(false);
    setSearchOpen(false);
    setSearchText("");
    setSearchIndex(0);
    setStreamStatus("");
    setEditingId(null);
    setEditingRole(null);
    setEditDraft("");
    setSavingEdit(false);
    setError("");
    setToast("");
    setOpenMenuId(null);
    setChatMenuOpen(false);
    setShowQuickActions(false);
    setShowScenarioActions(false);
    setExpandedAvatar(null);
    setReactions(new Map());
    setStoryPins([]);
    setMemoryInfo({ hasSummary: false, summarizedThrough: 0, totalMessages: 0 });
    setPinningId(null);
    setSwipingId(null);
    setRelationshipLevel(0);
    lastActionRef.current = null;
    lastSearchScrollRef.current = "";

    const controller = new AbortController();
    void (async () => {
      try {
        let wanted = requestedStory;
        let { res, data } = await fetchChatData(wanted, { signal: controller.signal });
        if (res.status === 401) {
          if (seq === loadSeqRef.current) router.replace(`/login?next=/chat/${characterId}`);
          return;
        }
        if (res.status === 404 && wanted) {
          wanted = null;
          ({ res, data } = await fetchChatData(null, { signal: controller.signal }));
          if (res.status === 401) {
            if (seq === loadSeqRef.current) router.replace(`/login?next=/chat/${characterId}`);
            return;
          }
        }
        if (seq !== loadSeqRef.current || controller.signal.aborted) return;
        if (!res.ok || !data) {
          if (res.status === 404) setNotFound(true);
          else setLoadError("Couldn't load this conversation. Please try again.");
          return;
        }
        applyChatPayload(data);
        const prefs = loadRoleplayPreferences(characterId, data.character.isExplicit ?? false);
        setRoleplayPrefs(prefs);
      } catch (err) {
        if (isAbortError(err) || seq !== loadSeqRef.current || controller.signal.aborted) return;
        setLoadError("Couldn't reach the server. Your saved conversation is still there.");
      }
    })();
    return () => { controller.abort(); abortControllerRef.current?.abort(); };
  }, [characterId, loadAttempt, router, fetchChatData, applyChatPayload]);

  useEffect(() => {
    if (!character) return;
    void refreshMemorySnapshot();
  }, [character, conversationId, refreshMemorySnapshot]);

  useEffect(() => {
    if (!character) return;
    saveRoleplayPreferences(character.id, roleplayPrefs);
  }, [character, roleplayPrefs]);

  useEffect(() => {
    apiFetch("/api/auth/me")
      .then(async (r) => (r.ok ? r.json() : Promise.reject()))
      .then((data) => setCurrentUser(data.user ?? null))
      .catch(() => setCurrentUser(null));
  }, [characterId]);

  useEffect(() => {
    if (!chatMenuOpen) return;
    function onClick(e: MouseEvent) {
      const target = e.target as HTMLElement;
      if (!target.closest(".chat-menu")) setChatMenuOpen(false);
    }
    window.addEventListener("click", onClick, true);
    return () => window.removeEventListener("click", onClick, true);
  }, [chatMenuOpen]);

  useEffect(() => {
    if (!expandedAvatar) return;
    function onKeyDown(e: globalThis.KeyboardEvent) {
      if (e.key === "Escape") setExpandedAvatar(null);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [expandedAvatar]);

  // Per-story Scene Director & draft persistence.
  useEffect(() => {
    if (!currentUser?.id || !character?.id) return;
    const baseKey = `rolichat:story:${currentUser.id}:${character.id}`;
    const scopedKey = conversationId ? `${baseKey}:${conversationId}` : baseKey;
    const isInitialBind = prevDraftScopeRef.current === "";
    const scopeChanged = prevDraftScopeRef.current !== scopedKey;
    localKeyRef.current = scopedKey;
    draftKeyRef.current = `${scopedKey}:draft`;
    prevDraftScopeRef.current = scopedKey;

    const scopedStory = loadStory(scopedKey);
    const hasScopedStory = Boolean(
      scopedStory.personaName || scopedStory.persona || scopedStory.scene || scopedStory.boundaries || scopedStory.tone !== "character"
    );
    setStory(hasScopedStory ? scopedStory : loadStory(baseKey));

    // Only fall back to the legacy unscoped draft key when no conversationId
    // exists, so an old draft never leaks onto every newly created story.
    // Also never wipe text the user already began typing before /api/auth/me resolved.
    const storedDraft = conversationId
      ? readLocal<unknown>(draftKeyRef.current, "")
      : readLocal<unknown>(draftKeyRef.current, readLocal<unknown>(`${baseKey}:draft`, ""));
    const nextDraft = typeof storedDraft === "string" ? storedDraft.slice(0, MAX_MESSAGE_LENGTH) : "";
    if (isInitialBind && inputRef.current.length > 0) {
      writeLocal(draftKeyRef.current, inputRef.current);
    } else if (scopeChanged) {
      setInput(nextDraft);
    }
    return () => {
      localKeyRef.current = "";
      draftKeyRef.current = "";
    };
  }, [currentUser?.id, character?.id, conversationId]);

  useEffect(() => {
    if (!followLatestRef.current) return;
    const frame = requestAnimationFrame(() => scrollToBottom("auto"));
    return () => cancelAnimationFrame(frame);
  }, [messages, scrollToBottom]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (!followLatestRef.current) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => scrollToBottom("auto"));
    });
    observer.observe(el);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [character?.id, scrollToBottom]);

  useEffect(() => { autoResize(); }, [input, character?.id, autoResize]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    let width = 0;
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width ?? 0;
      if (next !== width) { width = next; autoResize(); }
    });
    observer.observe(el);
    window.addEventListener("resize", autoResize);
    window.visualViewport?.addEventListener("resize", autoResize);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", autoResize);
      window.visualViewport?.removeEventListener("resize", autoResize);
    };
  }, [character?.id, autoResize]);

  // Step through search matches automatically when index or query changes.
  useEffect(() => {
    if (!searchOpen || !currentSearchId) return;
    const scrollTag = `${searchNeedle}:${safeSearchIndex}:${currentSearchId}`;
    if (lastSearchScrollRef.current === scrollTag) return;
    lastSearchScrollRef.current = scrollTag;
    document.getElementById(`message-${currentSearchId}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [searchOpen, searchNeedle, safeSearchIndex, currentSearchId]);

  useEffect(() => {
    const cache = audioCacheRef.current;
    return () => {
      cache.forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  const updateDraft = useCallback((value: string) => {
    setInput(value);
    if (draftKeyRef.current) writeLocal(draftKeyRef.current, value);
  }, []);

  function applyComposerFormat(prefix: string, suffix: string, placeholder: string) {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? input.length;
    const end = el?.selectionEnd ?? input.length;
    const next = wrapComposerSelection(input, start, end, prefix, suffix, placeholder, MAX_MESSAGE_LENGTH);
    updateDraft(next.value);
    requestAnimationFrame(() => {
      const target = textareaRef.current;
      if (!target) return;
      target.focus();
      target.setSelectionRange(next.cursorStart, next.cursorEnd);
      autoResize();
    });
  }

  function applyStory(value: StorySettings, opener?: string) {
    setStory(value);
    const saved = localKeyRef.current && writeLocal(localKeyRef.current, value);
    if (opener) updateDraft(opener);
    showToast(saved ? "Direction saved. It applies to your next reply." : "Direction applied for this session; browser storage is unavailable.");
  }

  useEffect(() => {
    if (typeof window === "undefined") return;
    const w = window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown };
    setMicSupported(Boolean(w.SpeechRecognition || w.webkitSpeechRecognition));
    return () => {
      try { speechRecRef.current?.stop(); } catch { /* ignore */ }
    };
  }, []);

  // Keep activePersonaId synced with the currently open story's persona binding,
  // and hydrate the persona's name cleanly after reload so the toolbar shows it.
  // Skip when no story exists yet (conversationId === null) so selecting a
  // persona before Message 1 is preserved instead of getting wiped to null.
  useEffect(() => {
    if (!conversationId) return;
    const activeConv = conversations.find((c) => c.id === conversationId);
    if (!activeConv) return;
    const boundId = activeConv.personaId ?? null;
    setActivePersonaId(boundId);
    if (!boundId) {
      setActivePersona(null);
      return;
    }
    if (activePersonaRef.current?.id === boundId) return;
    let cancelled = false;
    apiFetch("/api/auth/personas")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !Array.isArray(data?.personas)) return;
        const found = (data.personas as SavedPersona[]).find((p) => p.id === boundId) ?? null;
        setActivePersona(found);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [conversationId, conversations]);

  // Reset per-character transient UI state whenever the character changes.
  useEffect(() => {
    setGreetingIndex(0);
    setSceneImages({});
    setActivePersonaId(null);
    setActivePersona(null);
  }, [characterId]);

  const greetingChoices = useMemo(() => {
    if (!character) return [];
    const list = [character.greeting];
    if (character.alternateGreetings) {
      try {
        const parsed = JSON.parse(character.alternateGreetings);
        if (Array.isArray(parsed)) {
          for (const g of parsed) {
            if (typeof g === "string" && g.trim() && !list.includes(g.trim())) {
              list.push(g.trim());
            }
          }
        }
      } catch { /* ignore malformed alternateGreetings */ }
    }
    return list;
  }, [character]);

  const activeGreeting = greetingChoices[greetingIndex % Math.max(1, greetingChoices.length)] ?? character?.greeting ?? "";

  function cycleReplyLength() {
    const idx = REPLY_LENGTH_OPTIONS.findIndex((o) => o.id === replyLength);
    const next = REPLY_LENGTH_OPTIONS[(idx + 1) % REPLY_LENGTH_OPTIONS.length];
    setReplyLength(next.id);
    writeLocal(REPLY_LENGTH_KEY, next.id);
    showToast(`Reply length: ${next.label} (${next.hint})`);
  }

  async function handleSelectPersona(persona: SavedPersona | null) {
    const prevPersona = activePersonaRef.current;
    const prevId = activePersonaId;
    setActivePersona(persona);
    const nextId = persona?.id ?? null;
    setActivePersonaId(nextId);
    const activeStoryId = conversationIdRef.current;
    if (activeStoryId) {
      const prevConvs = conversationsRef.current;
      commitConversations(
        prevConvs.map((c) => (c.id === activeStoryId ? { ...c, personaId: nextId } : c))
      );
      try {
        const res = await apiFetch(`/api/chat/${characterId}/conversations/${activeStoryId}`, {
          method: "PATCH",
          body: JSON.stringify({ personaId: nextId }),
        });
        if (!res.ok) {
          commitConversations(prevConvs);
          setActivePersona(prevPersona);
          setActivePersonaId(prevId);
          showToast("Couldn't switch persona for this story.");
          return;
        }
      } catch {
        commitConversations(prevConvs);
        setActivePersona(prevPersona);
        setActivePersonaId(prevId);
        showToast("Couldn't reach the server to switch persona.");
        return;
      }
    }
    showToast(persona ? `Roleplaying as ${persona.name}` : "Using default account persona");
  }

  async function onForkFromMessage(messageId: string) {
    const activeStoryId = conversationIdRef.current;
    if (!activeStoryId || branchingId || sendingRef.current) return;
    setBranchingId(messageId);
    setError("");
    try {
      const res = await apiFetch(`/api/chat/${characterId}/conversations/${activeStoryId}/fork`, {
        method: "POST",
        body: JSON.stringify({ messageId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.conversation) {
        showToast(data.error || "Couldn't branch from that message.");
        return;
      }
      if (Array.isArray(data.conversations)) commitConversations(data.conversations as ChatConversation[]);
      applyConversationId(data.conversation.id);
      hasLoadedOlderRef.current = false;
      setMessages(Array.isArray(data.messages) ? (data.messages as Message[]) : []);
      setHasMoreMessages(false);
      setNextCursor(null);
      setSceneImages({});
      lastActionRef.current = null;
      void refreshMemorySnapshot();
      showToast(`Branched into “${data.conversation.title}”.`);
    } catch {
      showToast("Couldn't branch the story right now.");
    } finally {
      setBranchingId(null);
    }
  }

  async function onVisualizeMessage(messageId: string, mode: "scene" | "selfie" = "scene") {
    if (visualizingId) return;
    setVisualizingId(messageId);
    setError("");
    try {
      const res = await apiFetch(`/api/chat/${characterId}/scene-image`, {
        method: "POST",
        body: JSON.stringify({
          messageId,
          mode,
          ...(conversationIdRef.current ? { conversationId: conversationIdRef.current } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.imageUrl) {
        showToast(data.error || "Couldn't visualize this moment right now.");
        return;
      }
      setSceneImages((prev) => ({ ...prev, [messageId]: { url: data.imageUrl as string, mode } }));
      showToast(mode === "selfie" ? "Selfie generated." : "Scene illustrated.");
    } catch {
      showToast("Couldn't reach the image generator right now.");
    } finally {
      setVisualizingId(null);
    }
  }

  function toggleVoiceMic() {
    if (listening) {
      try { speechRecRef.current?.stop(); } catch { /* ignore */ }
      speechRecRef.current = null;
      setListening(false);
      return;
    }
    const w = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        continuous: boolean;
        onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
        onerror: (() => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        continuous: boolean;
        onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
        onerror: (() => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
    };
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Ctor) {
      showToast("Voice input isn't supported in this browser.");
      return;
    }
    try {
      const rec = new Ctor();
      rec.lang = navigator.language?.toLowerCase().startsWith("hi") ? "hi-IN" : "en-IN";
      rec.interimResults = false;
      rec.continuous = false;
      rec.onresult = (ev) => {
        const transcript = Array.from(ev.results)
          .map((r) => r[0]?.transcript ?? "")
          .join(" ")
          .trim();
        if (transcript) {
          const current = inputRef.current.trim();
          const joined = current ? `${current} ${transcript}` : transcript;
          updateDraft(joined.slice(0, MAX_MESSAGE_LENGTH));
          textareaRef.current?.focus();
        }
      };
      rec.onerror = () => {
        speechRecRef.current = null;
        setListening(false);
        showToast("Voice input stopped — check microphone permission.");
      };
      rec.onend = () => {
        speechRecRef.current = null;
        setListening(false);
      };
      speechRecRef.current = rec;
      setListening(true);
      rec.start();
    } catch {
      setListening(false);
      showToast("Microphone permission is needed for voice input.");
    }
  }

  async function exportV2Card() {
    if (!character) return;
    let loreEntries: { title: string; keywords: string; content: string; alwaysActive?: boolean; priority?: number }[] = [];
    try {
      const qs = conversationIdRef.current ? `?conversationId=${encodeURIComponent(conversationIdRef.current)}` : "";
      const res = await apiFetch(`/api/chat/${characterId}/lore${qs}`);
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        if (Array.isArray(data.entries)) loreEntries = data.entries;
      }
    } catch { /* export character card even if lore fetch fails */ }
    const json = buildV2CharacterCardJson(
      {
        name: character.name,
        tagline: character.tagline,
        personality: character.personality || "",
        backstory: character.backstory || "",
        greeting: character.greeting,
        alternateGreetings: character.alternateGreetings,
        examples: character.examples,
        tags: character.tags,
        roleplayNotes: character.roleplayNotes,
      },
      loreEntries
    );
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const slug = character.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "character";
    a.href = url;
    a.download = `${slug}.v2.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(
      loreEntries.length > 0
        ? `Exported ${character.name} + ${loreEntries.length} lorebook entries as a V2 Card.`
        : `Exported ${character.name} as a V2 Character Card.`
    );
  }

  function buildStoryChatBody(payload: Record<string, unknown>, storyIdOverride?: string | null) {
    const activeStoryId = storyIdOverride === undefined ? conversationIdRef.current : storyIdOverride;
    const pickedAltGreeting = messagesRef.current.length === 0 && greetingChoices.length > 1 && activeGreeting
      ? activeGreeting
      : undefined;
    return buildChatBody(roleplayPrefs, {
      ...payload,
      ...(activeStoryId ? { conversationId: activeStoryId } : {}),
      ...(activePersonaId ? { personaId: activePersonaId } : {}),
      ...(pickedAltGreeting ? { activeGreeting: pickedAltGreeting } : {}),
      replyLength,
      story,
    });
  }

  function applyEnginePrefs(prefs: RoleplayPreferences, engineId: RoleplayEngineId) {
    setRoleplayPrefs({ ...prefs, engineId });
  }

  function onScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    followLatestRef.current = distance < 120;
    setShowJump(distance > 180);
  }

  function stopGenerating() {
    abortControllerRef.current?.abort();
  }

  const autoTitleConversationIfNeeded = useCallback(
    async (storyId: string | null, priorMessages: Message[], userText: string) => {
      if (!storyId) return;
      const currentConv = conversationsRef.current.find((c) => c.id === storyId);
      if (!shouldAutoTitleFor(currentConv, priorMessages, userText)) return;
      const derived = deriveStoryTitle(userText);
      if (isDefaultStoryTitle(derived)) return;
      try {
        const res = await apiFetch(`/api/chat/${characterId}/conversations/${storyId}`, {
          method: "PATCH",
          body: JSON.stringify({ title: derived }),
        });
        if (!res.ok) return;
        const data = await res.json().catch(() => ({}));
        const updated = (data.conversation ?? { ...currentConv, title: derived }) as ChatConversation;
        commitConversations(conversationsRef.current.map((c) => (c.id === storyId ? { ...c, ...updated } : c)));
      } catch { /* Auto-titling is cosmetic; never interrupt chatting. */ }
    },
    [characterId, commitConversations]
  );

  async function runStream(
    res: Response,
    assistantId: string,
    onFatal: (message: string) => void
  ): Promise<StreamOutcome> {
    if (!res.ok || !res.body) {
      if (res.status === 401) {
        router.replace(`/login?next=${encodeURIComponent(`/chat/${characterId}`)}`);
        return { ok: false, aborted: true, networkError: false, fatal: true, fatalMessage: "Not signed in.", text: "", sawFinal: false };
      }
      const data = await res.json().catch(() => ({}));
      const message = data.error || "Something went wrong.";
      setError(message);
      onFatal(message);
      return { ok: false, aborted: false, networkError: false, fatal: true, fatalMessage: message, text: "", sawFinal: false };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let acc = "";
    let carry = "";
    let sawFinal = false;
    let fatal = false;
    let fatalMessage: string | undefined;
    let variantsEvent: VariantsEvent | undefined;

    const BASE_REVEAL_CHARS_PER_SEC = 52;
    const CATCHUP_WINDOW_SECONDS = 0.45;

    let revealedLen = 0;
    let lastTick: number | null = null;
    let animFrame: number | null = null;
    let lastPaint = 0;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const paintRevealed = () => {
      const slice = acc.slice(0, Math.floor(revealedLen));
      setMessages((prev: Message[]) =>
        prev.map((m) => (m.id === assistantId ? { ...m, content: slice, streaming: true } : m))
      );
    };

    const tick = (now: number) => {
      animFrame = null;
      if (lastTick === null) lastTick = now;
      const dt = (now - lastTick) / 1000;
      lastTick = now;
      const backlog = acc.length - revealedLen;
      if (backlog > 0) {
        const speed = Math.max(BASE_REVEAL_CHARS_PER_SEC, backlog / CATCHUP_WINDOW_SECONDS);
        revealedLen = Math.min(acc.length, revealedLen + speed * dt);
        if (now - lastPaint >= 36 || revealedLen === acc.length) { paintRevealed(); lastPaint = now; }
        animFrame = requestAnimationFrame(tick);
      } else {
        lastTick = null;
      }
    };

    const ensureAnimating = () => {
      if (reduceMotion) { revealedLen = acc.length; paintRevealed(); return; }
      if (animFrame === null) animFrame = requestAnimationFrame(tick);
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        carry += decoder.decode(value, { stream: true });
        const { segments, rest } = extractEvents(carry);
        carry = rest;
        for (const seg of segments) {
          if (seg.type === "text") {
            if (seg.value) setStreamStatus("");
            acc += seg.value;
            ensureAnimating();
            continue;
          }
          const ev = seg.value;
          if (ev.type === "ping") {
            continue;
          } else if (ev.type === "failover") {
            acc = "";
            revealedLen = 0;
            setStreamStatus("Switching to another model…");
            paintRevealed();
            showToast("Reconnecting to keep the reply on track…");
          } else if (ev.type === "reply_final" && typeof ev.text === "string") {
            sawFinal = true;
            const reconciled = reconcileReplyFinal(acc, ev.text);
            acc = reconciled.text;
            if (reconciled.replaced) revealedLen = Math.min(revealedLen, acc.length);
            ensureAnimating();
          } else if (ev.type === "variants") {
            variantsEvent = {
              count: typeof ev.count === "number" ? ev.count : undefined,
              activeVariant: typeof ev.activeVariant === "number" ? ev.activeVariant : undefined,
              messageId: typeof ev.messageId === "string" ? ev.messageId : undefined,
            };
          } else if (ev.type === "reply_incomplete") {
            showToast(typeof ev.message === "string" ? ev.message : "Reply interrupted. Use Continue to finish it.");
          } else if (ev.type === "fatal") {
            fatal = true;
            fatalMessage = typeof ev.message === "string" ? ev.message : "Something went wrong.";
            setError(fatalMessage);
            onFatal(fatalMessage);
          } else if (ev.type === "relationship" && typeof ev.level === "number") {
            setRelationshipLevel(ev.level);
          } else if (ev.type === "engine_downgrade" && typeof ev.requested === "string" && typeof ev.used === "string") {
            const requestedName = engineById(ev.requested as RoleplayEngineId)?.name ?? ev.requested;
            const usedName = engineById(ev.used as RoleplayEngineId)?.name ?? ev.used;
            const tier = MEMBERSHIP_TIERS.find((t) => t.id === ev.requiredTier);
            showToast(
              tier
                ? `Replied with ${usedName} — ${requestedName} needs ${tier.name}. Upgrade on the Plus page.`
                : `Replied with ${usedName} instead of ${requestedName}.`
            );
          }
        }
      }
    } finally {
      if (animFrame !== null) {
        cancelAnimationFrame(animFrame);
        animFrame = null;
      }
      setStreamStatus("");
      if (!fatal) {
        setMessages((prev: Message[]) =>
          prev.map((m) => (m.id === assistantId ? { ...m, content: acc, streaming: false, pending: false } : m))
        );
      }
      reader.releaseLock();
    }

    // Never leave a silent empty bubble if the stream closed with zero text.
    if (!fatal && acc.trim().length === 0) {
      const emptyMsg = "Couldn't generate a reply right now. Please try again.";
      setError(emptyMsg);
      onFatal(emptyMsg);
      return { ok: false, aborted: false, networkError: false, fatal: true, fatalMessage: emptyMsg, text: "", sawFinal };
    }

    return { ok: !fatal, aborted: false, networkError: false, fatal, fatalMessage, text: acc, sawFinal, variantsEvent };
  }

  async function sendMessage(userText: string, sceneDirective?: string) {
    const activeStoryId = conversationIdRef.current;
    const priorSnapshot = messagesRef.current;
    setError("");
    setStreamStatus("");
    sendingRef.current = true;
    setSending(true);
    followLatestRef.current = true;
    const requestId = crypto.randomUUID();
    lastActionRef.current = { type: "send", text: userText, sceneDirective, requestId, conversationId: activeStoryId };

    const showUserBubble = Boolean(userText.trim());
    const userMsg: Message | null = showUserBubble
      ? { id: `local-${Date.now()}`, role: "user", content: userText, createdAt: new Date().toISOString() }
      : null;
    const assistantId = `local-${Date.now()}-a`;
    const assistantMsg: Message = { id: assistantId, role: "assistant", content: "", streaming: true, pending: true };
    setMessages((prev: Message[]) => [...prev, ...(userMsg ? [userMsg] : []), assistantMsg]);

    const controller = new AbortController();
    abortControllerRef.current = controller;
    let outcome: StreamOutcome | null = null;

    try {
      const res = await apiFetch(`/api/chat/${characterId}`, {
        method: "POST",
        body: buildStoryChatBody(
          {
            message: userText,
            requestId,
            ...(sceneDirective ? { sceneDirective } : {}),
          },
          activeStoryId
        ),
        signal: controller.signal,
      });
      outcome = await runStream(res, assistantId, () => {
        if (isStillOnThread(activeStoryId)) {
          setMessages((prev: Message[]) => prev.filter((m) => m.id !== assistantId));
        }
      });
    } catch (err) {
      if (!isStillOnThread(activeStoryId)) return;
      if (!isAbortError(err)) {
        setError("Lost connection while streaming the reply.");
        setMessages((prev: Message[]) => prev.filter((m) => m.id !== assistantId));
      } else {
        setMessages((prev: Message[]) =>
          prev
            .map((m) => (m.id === assistantId ? { ...m, streaming: false, pending: false } : m))
            .filter((m) => !(m.id === assistantId && !m.content.trim()))
        );
      }
    } finally {
      if (isStillOnThread(activeStoryId)) {
        setSending(false);
        sendingRef.current = false;
        abortControllerRef.current = null;
        await refreshMessages(activeStoryId, true);
        if (outcome?.ok) {
          if (showUserBubble) void autoTitleConversationIfNeeded(activeStoryId, priorSnapshot, userText);
          scheduleMemoryRefresh();
        }
      }
    }
  }

  async function steerScene(directive: string) {
    if (sendingRef.current || messagesRef.current.length === 0) return;
    await sendMessage("", directive);
  }

  async function triggerScenarioAction(actionText: string) {
    if (sendingRef.current) return;
    setShowScenarioActions(false);
    await sendMessage(actionText);
  }

  async function retryFailedSend(action: SendAction) {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setError("");
    setStreamStatus("");
    setSending(true);
    const assistantId = `local-${Date.now()}-a`;
    const assistantMsg: Message = { id: assistantId, role: "assistant", content: "", streaming: true, pending: true };
    setMessages((prev: Message[]) => [...prev, assistantMsg]);

    const controller = new AbortController();
    abortControllerRef.current = controller;
    let outcome: StreamOutcome | null = null;

    try {
      const res = await apiFetch(`/api/chat/${characterId}`, {
        method: "POST",
        body: buildStoryChatBody(
          {
            message: action.text,
            requestId: action.requestId,
            ...(action.sceneDirective ? { sceneDirective: action.sceneDirective } : {}),
          },
          action.conversationId
        ),
        signal: controller.signal,
      });
      outcome = await runStream(res, assistantId, () => {
        if (isStillOnThread(action.conversationId)) {
          setMessages((prev: Message[]) => prev.filter((m) => m.id !== assistantId));
        }
      });
    } catch (err) {
      if (!isStillOnThread(action.conversationId)) return;
      if (!isAbortError(err)) {
        setError("Lost connection while streaming the reply.");
        setMessages((prev: Message[]) => prev.filter((m) => m.id !== assistantId));
      } else {
        setMessages((prev: Message[]) =>
          prev
            .map((m) => (m.id === assistantId ? { ...m, streaming: false, pending: false } : m))
            .filter((m) => !(m.id === assistantId && !m.content.trim()))
        );
      }
    } finally {
      if (isStillOnThread(action.conversationId)) {
        setSending(false);
        sendingRef.current = false;
        abortControllerRef.current = null;
        await refreshMessages(action.conversationId, true);
        if (outcome?.ok) scheduleMemoryRefresh();
      }
    }
  }

  async function onSend(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!input.trim() || sendingRef.current) return;
    if (listening) {
      try { speechRecRef.current?.stop(); } catch { /* ignore */ }
      speechRecRef.current = null;
      setListening(false);
    }
    const userText = input.trim();
    updateDraft("");
    await sendMessage(userText);
  }

  const onRegenerate = useCallback(async () => {
    const current = messagesRef.current;
    if (sendingRef.current || current.length === 0) return;
    const activeStoryId = conversationIdRef.current;
    const last = current[current.length - 1];
    const hadAssistant = last.role === "assistant";
    const previousMessages = current;
    const tempId = `local-regen-${Date.now()}`;

    setError("");
    setStreamStatus("");
    setSending(true);
    sendingRef.current = true;
    followLatestRef.current = true;
    lastActionRef.current = { type: "regenerate", conversationId: activeStoryId };
    setMessages((prev) =>
      hadAssistant
        ? [...prev.slice(0, -1), { ...last, id: tempId, content: "", streaming: true, pending: true }]
        : [...prev, { id: tempId, role: "assistant", content: "", streaming: true, pending: true }]
    );

    const restore = () => {
      if (isStillOnThread(activeStoryId)) setMessages(previousMessages);
    };
    const controller = new AbortController();
    abortControllerRef.current = controller;
    let outcome: StreamOutcome | null = null;

    try {
      const res = await apiFetch(`/api/chat/${characterId}`, {
        method: "POST",
        body: buildStoryChatBody({ regenerate: true }, activeStoryId),
        signal: controller.signal,
      });
      outcome = await runStream(res, tempId, restore);
    } catch (err) {
      if (!isStillOnThread(activeStoryId)) return;
      if (isAbortError(err)) {
        restore();
      } else {
        setError("Lost connection while regenerating the reply.");
        restore();
      }
    } finally {
      if (isStillOnThread(activeStoryId)) {
        setSending(false);
        sendingRef.current = false;
        abortControllerRef.current = null;
        if (outcome?.ok) {
          const refreshed = await refreshMessages(activeStoryId, true);
          if (!refreshed && isStillOnThread(activeStoryId)) {
            setMessages((prev) =>
              collapseRegeneratedReply(
                previousMessages.length ? [...previousMessages, ...prev.filter((m) => m.id === tempId)] : prev,
                tempId,
                outcome!.text,
                outcome!.variantsEvent,
                hadAssistant
              )
            );
          }
          scheduleMemoryRefresh();
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [characterId, roleplayPrefs, story, refreshMessages, scheduleMemoryRefresh]);

  const onSwipeVariant = useCallback(
    async (messageId: string, direction: "prev" | "next") => {
      if (sendingRef.current || swipingId) return;
      setSwipingId(messageId);
      setError("");
      try {
        const res = await apiFetch(`/api/chat/${characterId}/messages/${messageId}/swipe`, {
          method: "POST",
          body: JSON.stringify({ direction }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          showToast(data.error || "Couldn't switch reply version.");
          return;
        }
        const updated = (data.message ?? null) as Message | null;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === messageId
              ? {
                  ...m,
                  ...(updated ?? {}),
                  content: typeof data.content === "string" ? data.content : updated?.content ?? m.content,
                  activeVariant: typeof data.activeVariant === "number" ? data.activeVariant : updated?.activeVariant ?? m.activeVariant,
                  variantCount: typeof data.variantCount === "number" ? data.variantCount : updated?.variantCount ?? m.variantCount,
                  variants: Array.isArray(data.variants) ? (data.variants as string[]) : updated?.variants ?? m.variants,
                }
              : m
          )
        );
        void refreshMemorySnapshot();
      } catch {
        showToast("Couldn't reach the server to switch versions.");
      } finally {
        setSwipingId(null);
      }
    },
    [characterId, swipingId, showToast, refreshMemorySnapshot]
  );

  async function runEditRegenerate(action: EditAction) {
    if (sendingRef.current || savingEdit) return;
    const current = messagesRef.current;
    const editedIndex = current.findIndex((m) => m.id === action.messageId);
    if (editedIndex === -1) return;
    const previousMessages = current;

    setSavingEdit(true);
    setError("");
    setStreamStatus("");
    const assistantId = `local-edit-${Date.now()}-a`;
    setMessages((prev: Message[]) => [
      ...prev.slice(0, editedIndex),
      { ...prev[editedIndex], content: action.editContent },
      { id: assistantId, role: "assistant", content: "", streaming: true, pending: true },
    ]);
    setEditingId(null);
    setEditingRole(null);
    setEditDraft("");
    setSending(true);
    sendingRef.current = true;
    followLatestRef.current = true;
    lastActionRef.current = action;

    const controller = new AbortController();
    abortControllerRef.current = controller;
    let outcome: StreamOutcome | null = null;
    const restore = () => {
      if (isStillOnThread(action.conversationId)) setMessages(previousMessages);
    };

    try {
      const res = await apiFetch(`/api/chat/${characterId}`, {
        method: "POST",
        body: buildStoryChatBody(
          { editMessageId: action.messageId, editContent: action.editContent },
          action.conversationId
        ),
        signal: controller.signal,
      });
      outcome = await runStream(res, assistantId, (message) => {
        if (isStillOnThread(action.conversationId)) setError(message);
        restore();
      });
    } catch (err) {
      if (!isStillOnThread(action.conversationId)) return;
      if (isAbortError(err)) {
        restore();
      } else {
        setError("Lost connection while saving the edit. Your earlier history is untouched.");
        restore();
      }
    } finally {
      if (isStillOnThread(action.conversationId)) {
        setSavingEdit(false);
        setSending(false);
        sendingRef.current = false;
        abortControllerRef.current = null;
        if (outcome?.ok) {
          await refreshMessages(action.conversationId, true);
          scheduleMemoryRefresh();
        }
      }
    }
  }

  async function onRetry() {
    const action = lastActionRef.current;
    if (!action || sendingRef.current) return;
    if (action.type === "send") await retryFailedSend(action);
    else if (action.type === "edit") await runEditRegenerate(action);
    else await onRegenerate();
  }

  function onResetConversation() {
    setResetConfirmOpen(true);
  }

  function exportChat() {
    if (!character || messages.length === 0) return;
    const lines = messages.map((m, i) => {
      const time = m.createdAt ? `[${formatTime(m.createdAt)}] ` : "";
      const guest = speakers[i];
      const role = m.role === "user" ? story.personaName || currentUser?.displayName || "You" : guest?.speaker ?? character.name;
      return `${time}${role}: ${guest ? guest.text : m.content}`;
    });
    const heading = [
      `Rolichat — ${character.name} (${activeStoryTitle})`,
      `Exported ${new Date().toLocaleString()}`,
      story.scene ? `Scene: ${story.scene}` : "",
      "",
    ]
      .filter(Boolean)
      .join("\n");
    const blob = new Blob([heading + "\n\n" + lines.join("\n\n")], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${character.name} - ${activeStoryTitle}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function confirmResetConversation() {
    setResetConfirmOpen(false);
    setResetting(true);
    try {
      const activeStoryId = conversationIdRef.current;
      const qs = activeStoryId ? `?conversationId=${encodeURIComponent(activeStoryId)}` : "";
      const r = await apiFetch(`/api/chat/${characterId}${qs}`, { method: "DELETE" });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || "Couldn't clear this conversation.");
      hasLoadedOlderRef.current = false;
      setMessages([]);
      setHasMoreMessages(false);
      setNextCursor(null);
      setGreetingIndex(0);
      setSceneImages({});
      if (typeof data.relationshipLevel === "number") setRelationshipLevel(data.relationshipLevel);
      setError("");
      void refreshMemorySnapshot();
      showToast("Conversation cleared.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't clear this conversation.");
    } finally {
      setResetting(false);
    }
  }

  async function switchStory(nextStoryId: string) {
    if (sendingRef.current || nextStoryId === conversationIdRef.current) return;
    setStoryLoading(true);
    setError("");
    setEditingId(null);
    setEditingRole(null);
    setSearchOpen(false);
    setSearchText("");
    setSearchIndex(0);
    setGreetingIndex(0);
    setSceneImages({});
    lastActionRef.current = null;
    try {
      const { res, data } = await fetchChatData(nextStoryId);
      if (!res.ok || !data) {
        showToast("Couldn't open that story. Try again.");
        return;
      }
      followLatestRef.current = true;
      applyChatPayload(data, { preserveOlder: false });
      void refreshMemorySnapshot();
    } catch {
      showToast("Couldn't reach the server.");
    } finally {
      setStoryLoading(false);
    }
  }

  function handleStoryCreated(created: ChatConversation, list: ChatConversation[]) {
    commitConversations(list);
    applyConversationId(created.id);
    hasLoadedOlderRef.current = false;
    setMessages([]);
    setHasMoreMessages(false);
    setNextCursor(null);
    setGreetingIndex(0);
    setSceneImages({});
    setError("");
    lastActionRef.current = null;
    void refreshMemorySnapshot();
    showToast(`Started “${created.title || "New story"}”.`);
  }

  function handleStoryRenamed(updated: ChatConversation) {
    commitConversations(conversationsRef.current.map((c) => (c.id === updated.id ? { ...c, ...updated } : c)));
    showToast("Story renamed.");
  }

  function handleStoryDeleted(deletedId: string, list: ChatConversation[]) {
    commitConversations(list);
    if (deletedId === conversationIdRef.current) {
      const fallback = list[0];
      if (fallback) void switchStory(fallback.id);
      else {
        applyConversationId(null);
        setMessages([]);
        setHasMoreMessages(false);
        setNextCursor(null);
        setGreetingIndex(0);
        setSceneImages({});
      }
    }
    showToast("Story deleted.");
  }

  function toggleMenu(id: string) {
    setOpenMenuId((prev) => (prev === id ? null : id));
  }

  function confirmDelete(id: string) {
    setDeleteTargetId(id);
    setDeleteConfirmOpen(true);
  }

  async function onDeleteMessage() {
    if (!deleteTargetId) return;
    const targetId = deleteTargetId;
    setDeleteConfirmOpen(false);
    try {
      const r = await apiFetch(`/api/chat/${characterId}/messages/${targetId}`, { method: "DELETE" });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || "Couldn't delete that message.");
      if (editingId === targetId) cancelEdit();
      setMessages((prev) => prev.filter((m) => m.id !== targetId));
      if (typeof data.relationshipLevel === "number") setRelationshipLevel(data.relationshipLevel);
      void refreshMemorySnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't delete that message.");
    } finally {
      setDeleteTargetId(null);
    }
  }

  function startEdit(message: Message) {
    if (sendingRef.current || message.id.startsWith("local-")) return;
    setEditingId(message.id);
    setEditingRole(message.role);
    setEditDraft(message.content);
  }

  function cancelEdit() {
    setEditingId(null);
    setEditingRole(null);
    setEditDraft("");
  }

  async function submitEdit(message: Message) {
    const newContent = editDraft.trim();
    if (!newContent || savingEdit) return;

    if (message.role === "assistant") {
      if (newContent === message.content.trim()) {
        cancelEdit();
        return;
      }
      setSavingEdit(true);
      setError("");
      try {
        const res = await apiFetch(`/api/chat/${characterId}/messages/${message.id}`, {
          method: "PATCH",
          body: JSON.stringify({ content: newContent }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(data.error || "Couldn't save reply edit.");
          return;
        }
        const updated = (data.message ?? null) as Message | null;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === message.id
              ? {
                  ...m,
                  ...(updated ?? {}),
                  content: typeof data.content === "string" ? data.content : newContent,
                  activeVariant: typeof data.activeVariant === "number" ? data.activeVariant : m.activeVariant,
                  variantCount: typeof data.variantCount === "number" ? data.variantCount : m.variantCount,
                  variants: Array.isArray(data.variants) ? (data.variants as string[]) : m.variants,
                }
              : m
          )
        );
        cancelEdit();
        void refreshMemorySnapshot();
        showToast("Reply updated (original kept as a swipeable version).");
      } catch {
        setError("Couldn't reach the server to save that edit.");
      } finally {
        setSavingEdit(false);
      }
      return;
    }

    await runEditRegenerate({
      type: "edit",
      messageId: message.id,
      editContent: newContent,
      conversationId: conversationIdRef.current,
    });
  }

  async function onPinMessage(message: Message) {
    if (pinningId || message.id.startsWith("local-")) return;
    const excerpt = messagePinExcerpt(message.content);
    if (!excerpt) return;
    if (pinnedExcerpts.has(excerpt)) {
      setMemoryOpen(true);
      return;
    }
    setPinningId(message.id);
    try {
      const body: Record<string, unknown> = { content: excerpt, category: "moment" };
      if (conversationIdRef.current) body.conversationId = conversationIdRef.current;
      const res = await apiFetch(`/api/chat/${characterId}/memory/pins`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.pin) {
        showToast(data.error || "Couldn't pin that memory.");
        return;
      }
      setStoryPins((prev) => [...prev.filter((p) => p.id !== data.pin.id), data.pin as MemoryPin]);
      showToast("Pinned to story memory.");
    } catch {
      showToast("Couldn't reach the server to pin that memory.");
    } finally {
      setPinningId(null);
    }
  }

  function autoResizeEdit() {
    const el = editTextareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 240) + "px";
  }

  function cycleVoiceSpeed() {
    setVoiceSpeed((cur) => {
      const idx = (VOICE_SPEEDS as readonly number[]).indexOf(cur);
      const next = VOICE_SPEEDS[(idx + 1) % VOICE_SPEEDS.length];
      showToast(`Voice speed ${next}×`);
      return next;
    });
  }

  async function onSpeak(id: string, content: string) {
    setVoiceError("");
    const audioEl = audioElRef.current;
    if (!audioEl) return;

    if (playingIdRef.current === id) {
      speakSeqRef.current += 1;
      audioEl.pause();
      setPlayingId(null);
      return;
    }

    if (playingIdRef.current !== null) {
      audioEl.pause();
      setPlayingId(null);
    }

    const seq = ++speakSeqRef.current;
    // Key cache by message id + exact text so swiping or editing a reply
    // never plays stale audio from an earlier variant.
    const cacheKey = `${id}\0${content}`;
    const cached = audioCacheRef.current.get(cacheKey);
    if (cached) {
      audioEl.src = cached;
      audioEl.playbackRate = voiceSpeed;
      audioEl.play().catch(() => {
        if (seq === speakSeqRef.current) {
          setVoiceError("Failed to play audio.");
          setPlayingId(null);
        }
      });
      setPlayingId(id);
      return;
    }

    setLoadingAudioId(id);
    try {
      const res = await apiFetch(`/api/chat/${characterId}/speak`, {
        method: "POST",
        body: JSON.stringify({ text: content }),
      });
      if (seq !== speakSeqRef.current) return;
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setVoiceError(data.error || "Couldn't generate audio.");
        return;
      }
      const blob = await res.blob();
      if (seq !== speakSeqRef.current) return;
      const url = URL.createObjectURL(blob);
      const cache = audioCacheRef.current;
      cache.set(cacheKey, url);
      if (cache.size > 20) {
        const oldest = cache.keys().next().value!;
        URL.revokeObjectURL(cache.get(oldest)!);
        cache.delete(oldest);
      }
      audioEl.src = url;
      audioEl.playbackRate = voiceSpeed;
      audioEl.play().catch(() => {
        if (seq === speakSeqRef.current) {
          setVoiceError("Failed to play audio.");
          setPlayingId(null);
        }
      });
      setPlayingId(id);
    } catch {
      if (seq === speakSeqRef.current) setVoiceError("Couldn't reach the server for voice playback.");
    } finally {
      if (seq === speakSeqRef.current) setLoadingAudioId(null);
    }
  }

  async function onCopy(id: string, content: string) {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedId(id);
      showToast("Copied to clipboard.");
      setTimeout(() => setCopiedId((c: string | null) => (c === id ? null : c)), 1500);
    } catch {
      /* clipboard permissions can silently fail */
    }
  }

  function toggleReaction(messageId: string, emoji: string) {
    setReactions((prev) => {
      const next = new Map(prev);
      const msgReactions = next.get(messageId) || [];
      const existing = msgReactions.find((r) => r.emoji === emoji);
      if (existing) {
        if (existing.reacted) {
          next.set(
            messageId,
            msgReactions
              .map((r) => (r.emoji === emoji ? { ...r, count: r.count - 1, reacted: false } : r))
              .filter((r) => r.count > 0)
          );
        } else {
          next.set(
            messageId,
            msgReactions.map((r) => (r.emoji === emoji ? { ...r, count: r.count + 1, reacted: true } : r))
          );
        }
      } else {
        next.set(messageId, [...msgReactions, { emoji, count: 1, reacted: true }]);
      }
      return next;
    });
  }

  function stepSearch(delta: number) {
    if (searchMatches.length === 0) return;
    setSearchIndex((idx) => (idx + delta + searchMatches.length) % searchMatches.length);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return;
    const isTouchDevice =
      typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;
    if (e.key === "Enter" && !e.shiftKey && !isTouchDevice) {
      e.preventDefault();
      onSend(e as unknown as FormEvent<HTMLFormElement>);
      return;
    }
    if (e.key === "ArrowUp" && !input && !sendingRef.current && !editingId) {
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === "user" && !messages[i].id.startsWith("local-")) {
          e.preventDefault();
          startEdit(messages[i]);
          break;
        }
      }
    }
  }

  // Global desktop shortcuts: Ctrl/Cmd+F search, Alt+Left/Right swipe variants, ? shortcuts modal, Esc exit focus/search.
  useEffect(() => {
    function onGlobalKeyDown(e: globalThis.KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const inEditable = Boolean(
        target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)
      );
      const modalOpen = enginePickerOpen || memoryOpen || storySwitcherOpen || directorOpen || personaModalOpen || resetConfirmOpen || deleteConfirmOpen || avatarModalOpen;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && !modalOpen) {
        e.preventDefault();
        setSearchOpen((v) => !v);
        return;
      }
      if (e.key === "Escape") {
        if (shortcutsOpen) { setShortcutsOpen(false); return; }
        if (searchOpen && !modalOpen) { setSearchOpen(false); setSearchText(""); return; }
        if (focusMode && !modalOpen && !editingId) { setFocusMode(false); return; }
      }
      if (modalOpen) return;

      const lastMsg = messagesRef.current[messagesRef.current.length - 1];
      const onInteractive = Boolean(target?.closest("button, a, [role='button']"));
      const canSwipeLast = Boolean(
        lastMsg && lastMsg.role === "assistant" && !lastMsg.id.startsWith("local-") && variantCountOf(lastMsg) > 1 && !sendingRef.current
      );
      if (canSwipeLast && ((e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) || (!inEditable && !onInteractive && (e.key === "ArrowLeft" || e.key === "ArrowRight")))) {
        e.preventDefault();
        void onSwipeVariant(lastMsg.id, e.key === "ArrowLeft" ? "prev" : "next");
        return;
      }
      if (!inEditable && e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
      }
    }
    window.addEventListener("keydown", onGlobalKeyDown);
    return () => window.removeEventListener("keydown", onGlobalKeyDown);
  }, [enginePickerOpen, memoryOpen, storySwitcherOpen, directorOpen, personaModalOpen, resetConfirmOpen, deleteConfirmOpen, avatarModalOpen, shortcutsOpen, searchOpen, focusMode, editingId, onSwipeVariant]);

  function onBubbleTouchStart(e: TouchEvent<HTMLDivElement>, message: Message) {
    if (variantCountOf(message) <= 1 || sendingRef.current || message.id.startsWith("local-")) return;
    const touch = e.changedTouches[0];
    if (!touch) return;
    touchSwipeRef.current = { x: touch.clientX, y: touch.clientY, messageId: message.id };
  }

  function onBubbleTouchEnd(e: TouchEvent<HTMLDivElement>, message: Message) {
    const start = touchSwipeRef.current;
    touchSwipeRef.current = null;
    if (!start || start.messageId !== message.id) return;
    const touch = e.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) >= 64 && Math.abs(dy) < 36) {
      void onSwipeVariant(message.id, dx > 0 ? "prev" : "next");
    }
  }

  if (notFound) {
    return (
      <RequireAuth>
        <AppShell>
          <main className="flex-1 flex items-center justify-center gap-4">
            <p className="font-display text-xl">Couldn&apos;t find that character.</p>
            <Link href="/dashboard" className="text-gold hover:underline">
              Back to Studio
            </Link>
          </main>
        </AppShell>
      </RequireAuth>
    );
  }

  if (loadError) {
    return (
      <RequireAuth>
        <AppShell variant="chat">
          <div className="m-auto p-8 text-center">
            <h1 className="font-display text-2xl mb-3">Let&apos;s reconnect</h1>
            <p role="alert" className="text-parchment/60 mb-5">{loadError}</p>
            <button className="rp-button" onClick={() => setLoadAttempt((n) => n + 1)}>
              Try again
            </button>
          </div>
        </AppShell>
      </RequireAuth>
    );
  }

  if (!character) {
    return (
      <RequireAuth>
        <AppShell variant="chat">
          <main className="flex-1 flex flex-col min-h-0 relative animate-pulse">
            <header className="flex items-center gap-3 px-6 py-4 border-b border-white/10">
              <div className="w-6 h-6 rounded bg-white/10" />
              <div className="w-9 h-9 rounded-full bg-white/10" />
              <div className="flex-1 space-y-2">
                <div className="h-4 w-24 rounded bg-white/10" />
                <div className="h-3 w-40 rounded bg-white/10" />
              </div>
            </header>
            <div className="flex-1 px-6 py-6 space-y-4">
              <div className="max-w-[85%] sm:max-w-lg h-16 rounded-2xl bg-surface-card" />
              <div className="max-w-xs h-10 ml-auto rounded-2xl bg-white/5" />
            </div>
          </main>
        </AppShell>
      </RequireAuth>
    );
  }

  const transcriptSizeClass = textSize === "sm" ? "rp-size-sm" : textSize === "lg" ? "rp-size-lg" : "rp-size-md";

  return (
    <RequireAuth>
      <AppShell variant="chat">
        <main className={`rp-chat flex-1 flex flex-col min-h-0 relative ${focusMode ? "rp-focus-mode" : ""}`}>
          {/* Header */}
          <header className="px-3 sm:px-4 md:px-6 py-2 border-b border-white/10 shrink-0 bg-gradient-to-r from-surface-raised to-plum-deep/30">
            <div className="flex items-center justify-between gap-2">
              <button
                onClick={() => router.push("/explore")}
                aria-label="Back to explore"
                className="rp-header-back text-parchment/60 hover:text-gold focus-ring rounded px-2 py-1 transition-colors shrink-0"
              >
                ←
              </button>

              <div className="rp-chat-identity flex items-center gap-2 min-w-0">
                <div
                  className="relative w-8 h-8 sm:w-9 sm:h-9 shrink-0 rounded-full overflow-hidden cursor-pointer ring-1 ring-white/10"
                  style={{ backgroundColor: `${character.accentColor}30` }}
                  title={`View ${character.name}'s portrait`}
                  onClick={() => setExpandedAvatar(character.avatarUrl ?? null)}
                >
                  {character.avatarUrl ? (
                    <img src={resolveMediaUrl(character.avatarUrl)} alt="" className="w-full h-full object-cover" />
                  ) : (
                    <span className="absolute inset-0 flex items-center justify-center text-lg" aria-hidden="true">{character.avatarEmoji}</span>
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <p className="font-display text-base sm:text-lg truncate leading-tight">{character.name}</p>
                    {conversations.length > 0 && !focusMode && (
                      <button
                        type="button"
                        onClick={() => setStorySwitcherOpen(true)}
                        disabled={sending}
                        className="rp-story-chip hidden sm:inline-flex items-center gap-1 max-w-[180px]"
                        title="Switch or start a parallel story"
                      >
                        <span className="truncate">{activeStoryTitle}</span>
                        {conversations.length > 1 && <span className="rp-story-chip-count">{conversations.length}</span>}
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="rp-status-dot" />
                    <span className="text-[10px] text-parchment/40">AI character</span>
                    <span className="text-parchment/20 text-[10px]">·</span>
                    <button
                      type="button"
                      onClick={() => setEnginePickerOpen(true)}
                      className="text-[10px] text-parchment/55 hover:text-gold transition-colors truncate"
                      title="Change roleplay engine"
                    >
                      {activeEngineEmoji(displayEngineId)} {activeEngineLabel(roleplayPrefs, displayEngineId)}
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {focusMode && (
                  <button
                    type="button"
                    onClick={() => setFocusMode(false)}
                    className="text-[11px] px-2.5 py-1 rounded-full border border-gold/30 text-gold bg-gold/10 hover:bg-gold/15 focus-ring"
                  >
                    Exit focus
                  </button>
                )}
                <div className="relative chat-menu shrink-0">
                  <button
                    type="button"
                    onClick={() => setChatMenuOpen((s) => !s)}
                    className="text-parchment/60 hover:text-parchment focus-ring rounded-lg px-2 py-1 transition-colors"
                    aria-label="Chat menu"
                    aria-expanded={chatMenuOpen}
                  >
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      {chatMenuOpen ? (
                        <>
                          <line x1="18" y1="6" x2="6" y2="18" />
                          <line x1="6" y1="6" x2="18" y2="18" />
                        </>
                      ) : (
                        <>
                          <line x1="4" y1="6" x2="20" y2="6" />
                          <line x1="4" y1="12" x2="20" y2="12" />
                          <line x1="4" y1="18" x2="20" y2="18" />
                        </>
                      )}
                    </svg>
                  </button>
                  {chatMenuOpen && (
                    <div className="absolute right-0 top-full mt-1 w-52 bg-plum-deep border border-parchment/15 rounded-xl shadow-xl py-1 z-50 animate-fade-in">
                      <div className="px-3 py-2">
                        <div className="flex items-center justify-between text-[10px] text-parchment/45 mb-1">
                          <span>Closeness</span>
                          <span>{relationshipLevel}%</span>
                        </div>
                        <div className="h-1 rounded-full bg-white/10 overflow-hidden">
                          <div className="h-full bg-gold rounded-full transition-all" style={{ width: `${relationshipLevel}%` }} />
                        </div>
                      </div>
                      <div className="border-t border-parchment/10 my-0.5" />
                      <button onClick={() => { setStorySwitcherOpen(true); setChatMenuOpen(false); }} className="w-full text-left px-3 py-2 text-xs text-parchment/80 hover:bg-white/5 transition-colors">
                        📖 Stories ({conversations.length || 1})
                      </button>
                      <button onClick={() => { setEnginePickerOpen(true); setChatMenuOpen(false); }} className="w-full text-left px-3 py-2 text-xs text-parchment/80 hover:bg-white/5 transition-colors">
                        🎛 Roleplay engine
                      </button>
                      <button onClick={() => { setMemoryOpen(true); setChatMenuOpen(false); }} className="w-full text-left px-3 py-2 text-xs text-parchment/80 hover:bg-white/5 transition-colors">
                        🧠 Memory &amp; pins {storyPins.length > 0 ? `(${storyPins.length})` : ""}
                      </button>
                      <button onClick={() => { setFocusMode((v) => !v); setChatMenuOpen(false); }} className="w-full text-left px-3 py-2 text-xs text-parchment/80 hover:bg-white/5 transition-colors">
                        {focusMode ? "✨ Exit focus mode" : "✨ Focus reading mode"}
                      </button>
                      <button onClick={() => { setShortcutsOpen(true); setChatMenuOpen(false); }} className="w-full text-left px-3 py-2 text-xs text-parchment/80 hover:bg-white/5 transition-colors">
                        ⌨️ Keyboard shortcuts
                      </button>
                      <div className="border-t border-parchment/10 my-0.5" />
                      <button
                        onClick={() => { onResetConversation(); setChatMenuOpen(false); }}
                        disabled={resetting || sending}
                        className="w-full text-left px-3 py-2 text-xs text-parchment/80 hover:bg-white/5 transition-colors disabled:opacity-50"
                      >
                        {resetting ? "Clearing…" : "🗑 Clear conversation"}
                      </button>
                      <button onClick={() => { exportChat(); setChatMenuOpen(false); }} className="w-full text-left px-3 py-2 text-xs text-parchment/80 hover:bg-white/5 transition-colors">
                        📤 Export chat
                      </button>
                      <button onClick={() => { setAvatarModalOpen(true); setChatMenuOpen(false); }} className="w-full text-left px-3 py-2 text-xs text-parchment/80 hover:bg-white/5 transition-colors">
                        🖼 Change portrait
                      </button>
                      <Link href={`/characters/${character.id}/edit`} onClick={() => setChatMenuOpen(false)} className="block w-full text-left px-3 py-2 text-xs text-parchment/80 hover:bg-white/5 transition-colors">
                        ✏️ Edit character
                      </Link>
                      <div className="border-t border-parchment/10 my-0.5" />
                      <div className="px-3 py-2 space-y-2">
                        <div>
                          <p className="text-[10px] text-parchment/40 mb-1">Theme</p>
                          <div className="flex gap-1">
                            {CHAT_THEMES.map((t) => (
                              <button key={t.id} onClick={() => setTheme(t.id)} className={`theme-toggle-btn w-7 h-7 text-xs ${theme === t.id ? "border-gold/50 text-gold bg-gold/10" : ""}`} title={`${t.label} theme`}>
                                {t.emoji}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div>
                          <p className="text-[10px] text-parchment/40 mb-1">Reading size</p>
                          <div className="flex gap-1">
                            {TEXT_SIZES.map((s) => (
                              <button
                                key={s.id}
                                type="button"
                                onClick={() => setTextSize(s.id)}
                                className={`px-2.5 py-1 rounded-lg text-[11px] border transition-colors ${
                                  textSize === s.id
                                    ? "border-gold/50 text-gold bg-gold/10"
                                    : "border-parchment/15 text-parchment/60 hover:text-parchment"
                                }`}
                              >
                                {s.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </header>

          <RoleplayModelPicker
            open={enginePickerOpen}
            onClose={() => setEnginePickerOpen(false)}
            prefs={roleplayPrefs}
            engineId={displayEngineId}
            onApply={applyEnginePrefs}
            canSteerScene={messages.length > 0}
            onSteerScene={steerScene}
            steering={sending}
          />

          <StorySwitcher
            open={storySwitcherOpen}
            characterId={character.id}
            characterName={character.name}
            conversations={conversations}
            activeConversationId={conversationId}
            disabled={sending || storyLoading}
            onClose={() => setStorySwitcherOpen(false)}
            onSelect={switchStory}
            onCreated={handleStoryCreated}
            onRenamed={handleStoryRenamed}
            onDeleted={handleStoryDeleted}
          />

          {!focusMode && (
            <div className="rp-chat-toolbar">
              <button type="button" onClick={() => setStorySwitcherOpen(true)} disabled={sending || storyLoading}>
                📖 {conversations.length > 1 ? `Stories (${conversations.length})` : "Stories"}
              </button>
              <button type="button" onClick={() => setDirectorOpen(true)}>
                ✧ Director{story.scene ? " · On" : ""}
              </button>
              <button type="button" onClick={() => setPersonaModalOpen(true)} className={activePersonaId ? "rp-toolbar-active" : ""}>
                👤 {activePersona ? activePersona.name : activePersonaId ? "Persona · On" : "Persona"}
              </button>
              <button
                type="button"
                onClick={cycleReplyLength}
                className={replyLength !== "balanced" ? "rp-toolbar-active" : ""}
                title="Click to cycle Short / Balanced / Novella reply length"
              >
                ↕ {REPLY_LENGTH_OPTIONS.find((o) => o.id === replyLength)?.label ?? "Balanced"}
              </button>
              <button type="button" onClick={() => setMemoryOpen(true)} className={memoryActive ? "rp-toolbar-active" : ""}>
                ◇ Memory{storyPins.length > 0 ? ` · ${storyPins.length}` : memoryInfo.hasSummary ? " · On" : ""}
              </button>
              <button type="button" aria-expanded={searchOpen} onClick={() => setSearchOpen((v) => !v)}>
                ⌕ Search
              </button>
              <button
                type="button"
                disabled={sending || !messages.length}
                onClick={() => steerScene("Continue naturally from the current moment. Do not choose the user's actions or speak for them.")}
              >
                Continue →
              </button>
            </div>
          )}

          {searchOpen && (
            <div className="rp-chat-search">
              <input
                autoFocus
                aria-label="Search conversation"
                placeholder="Find a moment in this story…"
                value={searchText}
                onChange={(e) => {
                  setSearchText(e.target.value);
                  setSearchIndex(0);
                  lastSearchScrollRef.current = "";
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    stepSearch(e.shiftKey ? -1 : 1);
                  } else if (e.key === "Escape") {
                    setSearchOpen(false);
                    setSearchText("");
                  }
                }}
              />
              <span>
                {searchNeedle
                  ? searchMatches.length > 0
                    ? `${safeSearchIndex + 1} / ${searchMatches.length}`
                    : "0 matches"
                  : "Type to search"}
              </span>
              <button type="button" disabled={searchMatches.length === 0} onClick={() => stepSearch(-1)} aria-label="Previous match">
                ↑ Prev
              </button>
              <button type="button" disabled={searchMatches.length === 0} onClick={() => stepSearch(1)} aria-label="Next match">
                ↓ Next
              </button>
              {hasMoreMessages && (
                <button type="button" disabled={loadingOlder} onClick={() => void loadOlderMessages()} className="text-gold/80 hover:text-gold">
                  {loadingOlder ? "Loading…" : "Load earlier"}
                </button>
              )}
              <button type="button" aria-label="Close search" onClick={() => { setSearchOpen(false); setSearchText(""); }}>
                ✕
              </button>
            </div>
          )}

          <StoryDirector open={directorOpen} value={story} onClose={() => setDirectorOpen(false)} onApply={applyStory} />

          {/* Messages Area */}
          <div
            ref={scrollRef}
            onScroll={onScroll}
            className={`rp-transcript ${transcriptSizeClass} flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 md:px-12 py-6 space-y-4 bg-cover bg-center bg-no-repeat`}
            style={(() => {
              const bg = character.backgroundUrl || getCharacterBackground(character.name);
              return bg ? { backgroundImage: `linear-gradient(rgba(10,10,16,.84), rgba(10,10,16,.95)), url(${resolveMediaUrl(bg)})` } : undefined;
            })()}
          >
            {storyLoading && (
              <div className="text-center py-4 text-xs text-parchment/50" role="status">
                Loading story…
              </div>
            )}

            {hasMoreMessages && nextCursor && (
              <div className="rp-load-older-wrap">
                <button
                  type="button"
                  onClick={() => void loadOlderMessages()}
                  disabled={loadingOlder}
                  className="rp-load-older-btn focus-ring"
                >
                  {loadingOlder ? "Loading earlier messages…" : "↑ Load earlier messages"}
                </button>
              </div>
            )}

            {messages.length === 0 && !storyLoading && (
              <>
                <div className="max-w-[85%] sm:max-w-lg chat-bubble-assistant rounded-2xl rounded-tl-sm px-4 py-3 message-slide-in">
                  {renderMessageContent(activeGreeting, true)}
                </div>
                {greetingChoices.length > 1 && (
                  <div className="flex items-center gap-2 text-xs text-parchment/65">
                    <button
                      type="button"
                      onClick={() => setGreetingIndex((n) => (n - 1 + greetingChoices.length) % greetingChoices.length)}
                      className="rp-inline-pill"
                      aria-label="Previous opening scene"
                    >
                      ‹
                    </button>
                    <span>
                      Opening {(greetingIndex % greetingChoices.length) + 1} / {greetingChoices.length}
                    </span>
                    <button
                      type="button"
                      onClick={() => setGreetingIndex((n) => (n + 1) % greetingChoices.length)}
                      className="rp-inline-pill"
                      aria-label="Next opening scene"
                    >
                      ›
                    </button>
                  </div>
                )}
                <div className="rp-opening">
                  <p>Every good story starts with a choice.</p>
                  <button type="button" onClick={() => setDirectorOpen(true)}>Set the scene ↗</button>
                  <button
                    type="button"
                    onClick={() => {
                      updateDraft("*I smile, curious.* Tell me something about yourself.");
                      textareaRef.current?.focus();
                    }}
                  >
                    Break the ice →
                  </button>
                </div>
              </>
            )}

            {messages.map((m: Message, i: number) => {
              const isLastAssistant = m.role === "assistant" && i === messages.length - 1;
              const isStreamingEmpty = isLastAssistant && sending && !m.content;
              const isActivelyStreaming = Boolean(m.streaming && sending && m.content);
              const isEditing = editingId === m.id;
              const msgReactions = reactions.get(m.id) || [];
              const variantsCount = m.role === "assistant" ? variantCountOf(m) : 1;
              const currentVariant = m.role === "assistant" ? activeVariantOf(m) : 0;
              const isLocalMsg = m.id.startsWith("local-");
              const isPinned = Boolean(m.content && pinnedExcerpts.has(messagePinExcerpt(m.content)));
              const isSearchHit = Boolean(searchOpen && searchNeedle && m.content.toLowerCase().includes(searchNeedle));
              const isActiveSearchHit = isSearchHit && currentSearchId === m.id;

              const userInitial = (story.personaName || currentUser?.displayName || "You").charAt(0).toUpperCase();
              const guest = m.role === "assistant" ? speakers[i] : null;

              return (
                <div
                  data-role={m.role}
                  id={`message-${m.id}`}
                  key={m.id}
                  className={`rp-message group message-slide-in flex gap-2 sm:gap-3 ${m.role === "user" ? "flex-row-reverse" : ""} ${
                    isActiveSearchHit ? "rp-search-match rp-search-match-active" : isSearchHit ? "rp-search-match" : ""
                  }`}
                >
                  {/* Avatar */}
                  {guest ? (
                    <div
                      className="w-8 h-8 sm:w-9 sm:h-9 shrink-0 rounded-full overflow-hidden ring-1 ring-gold/30 flex items-center justify-center text-xs font-semibold text-parchment/90"
                      style={{ backgroundColor: `${character.accentColor}35` }}
                      title={`${guest.speaker} (speaking in this scene)`}
                    >
                      {guest.speaker.charAt(0).toUpperCase()}
                    </div>
                  ) : m.role === "assistant" ? (
                    <div
                      className="relative w-8 h-8 sm:w-9 sm:h-9 shrink-0 rounded-full overflow-hidden cursor-pointer ring-1 ring-white/10"
                      style={{ backgroundColor: `${character.accentColor}30` }}
                      title={`View ${character.name}'s portrait`}
                      onClick={() => setExpandedAvatar(character.avatarUrl ?? null)}
                    >
                      {character.avatarUrl ? (
                        <img src={resolveMediaUrl(character.avatarUrl)} alt="" className="w-full h-full object-cover" />
                      ) : (
                        <span className="absolute inset-0 flex items-center justify-center text-lg" aria-hidden="true">{character.avatarEmoji}</span>
                      )}
                    </div>
                  ) : (
                    <div className="w-8 h-8 sm:w-9 sm:h-9 shrink-0 rounded-full overflow-hidden bg-plum-deep/80 flex items-center justify-center text-xs font-semibold text-parchment/80">
                      {userInitial}
                    </div>
                  )}

                  {/* Content */}
                  <div className={`rp-message-content flex-1 min-w-0 flex flex-col ${m.role === "user" ? "items-end" : "items-start"}`}>
                    {/* Name + badge + time */}
                    <div className="flex items-center gap-2 mb-1">
                      <span className="font-medium text-sm text-parchment/90 truncate">
                        {m.role === "assistant" ? (guest?.speaker ?? character.name) : (story.personaName || currentUser?.displayName || "You")}
                      </span>
                      {m.role === "assistant" && (
                        <span className="text-[9px] text-parchment/40 shrink-0">{guest ? "in scene · AI" : "AI"}</span>
                      )}
                      {isPinned && (
                        <span className="rp-msg-pin-tag" title="Saved in pinned memory">
                          📌 Pinned
                        </span>
                      )}
                      {m.createdAt && (
                        <span className="text-[10px] text-parchment/30">{formatTime(m.createdAt)}</span>
                      )}
                    </div>

                    {/* Bubble */}
                    {isEditing ? (
                      <div className="rp-message-editor max-w-[85%] sm:max-w-lg rounded-2xl bg-plum-deep/95 border border-gold/40 p-3 shadow-lg">
                        <p className="text-[10px] uppercase tracking-wider text-gold/75 mb-1.5">
                          {editingRole === "assistant"
                            ? `Editing ${character.name}'s reply (saved as a new swipeable version)`
                            : "Editing your message (regenerates reply safely — history kept if reply fails)"}
                        </p>
                        <textarea
                          ref={editTextareaRef}
                          autoFocus
                          value={editDraft}
                          onChange={(e) => {
                            setEditDraft(e.target.value);
                            autoResizeEdit();
                          }}
                          onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => {
                            if (e.nativeEvent.isComposing) return;
                            if (e.key === "Enter" && (e.metaKey || e.ctrlKey || (!e.shiftKey && editingRole === "user"))) {
                              e.preventDefault();
                              void submitEdit(m);
                            } else if (e.key === "Escape") {
                              cancelEdit();
                            }
                          }}
                          rows={editingRole === "assistant" ? 4 : 2}
                          maxLength={MAX_MESSAGE_LENGTH}
                          className="w-full bg-transparent resize-none focus:outline-none text-parchment placeholder:text-parchment/40"
                        />
                        <div className="flex justify-end gap-2 mt-2">
                          <button
                            type="button"
                            onClick={cancelEdit}
                            className="text-xs text-parchment/60 hover:text-parchment px-3 py-1 rounded-full border border-parchment/15 focus-ring"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => void submitEdit(m)}
                            disabled={!editDraft.trim() || savingEdit}
                            className="text-xs bg-gold text-ink px-3.5 py-1 rounded-full font-medium hover:brightness-110 focus-ring disabled:opacity-40"
                          >
                            {savingEdit ? "Saving…" : editingRole === "assistant" ? "Save reply" : "Save & regenerate"}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div
                        aria-live={isLastAssistant ? "polite" : undefined}
                        onTouchStart={m.role === "assistant" ? (e) => onBubbleTouchStart(e, m) : undefined}
                        onTouchEnd={m.role === "assistant" ? (e) => onBubbleTouchEnd(e, m) : undefined}
                        className={`rp-message-bubble max-w-[85%] sm:max-w-lg px-4 py-3 rounded-2xl whitespace-pre-wrap break-words ${
                          m.role === "user"
                            ? "chat-bubble-user rounded-tr-sm"
                            : "chat-bubble-assistant rounded-tl-sm"
                        }`}
                      >
                        {isStreamingEmpty ? (
                          <div className="typing-indicator-enhanced">
                            <span className="text-xs text-parchment/65 mr-1">
                              {streamStatus || `${character.name} is thinking`}
                            </span>
                            <span className="typing-indicator-dot" />
                            <span className="typing-indicator-dot" />
                            <span className="typing-indicator-dot" />
                          </div>
                        ) : (
                          <>
                            {renderMessageContent(guest ? guest.text : m.content, m.role === "assistant")}
                            {isActivelyStreaming && <span className="rp-stream-caret" aria-hidden="true" />}
                          </>
                        )}
                      </div>
                    )}

                    {/* Inline Variant Pager + Direct Actions for Assistant Messages */}
                    {m.role === "assistant" && m.content && !isEditing && !m.streaming && (
                      <div className="rp-assistant-bar">
                        {variantsCount > 1 && !isLocalMsg && (
                          <div className="rp-variant-pager" role="group" aria-label="Reply versions">
                            <button
                              type="button"
                              onClick={() => void onSwipeVariant(m.id, "prev")}
                              disabled={sending || swipingId === m.id}
                              aria-label="Previous version"
                              title="Previous version (Alt + ←)"
                            >
                              ‹
                            </button>
                            <span>
                              {currentVariant + 1} / {variantsCount}
                            </span>
                            <button
                              type="button"
                              onClick={() => void onSwipeVariant(m.id, "next")}
                              disabled={sending || swipingId === m.id}
                              aria-label="Next version"
                              title="Next version (Alt + →)"
                            >
                              ›
                            </button>
                          </div>
                        )}

                        {isLastAssistant && !sending && (
                          <button
                            type="button"
                            onClick={() => void onRegenerate()}
                            className="rp-inline-pill"
                            title="Generate another version"
                          >
                            ↻ New take
                          </button>
                        )}

                        {!isLocalMsg && (
                          <button
                            type="button"
                            onClick={() => void onPinMessage(m)}
                            disabled={pinningId === m.id}
                            className={`rp-inline-pill ${isPinned ? "rp-inline-pill-active" : ""}`}
                            title={isPinned ? "View in pinned memory" : "Pin to story memory"}
                          >
                            {pinningId === m.id ? "Pinning…" : isPinned ? "📌 Pinned" : "📌 Pin"}
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => void onSpeak(m.id, guest ? guest.text : m.content)}
                          disabled={loadingAudioId === m.id}
                          className={`rp-inline-pill ${playingId === m.id ? "rp-inline-pill-active" : ""}`}
                          title={playingId === m.id ? "Pause voice" : "Play voice"}
                        >
                          {loadingAudioId === m.id ? "…" : playingId === m.id ? "⏸ Pause" : "🔊"}
                        </button>

                        {playingId === m.id && (
                          <button
                            type="button"
                            onClick={cycleVoiceSpeed}
                            className="rp-inline-pill rp-inline-pill-active"
                            title="Change playback speed"
                          >
                            {voiceSpeed}×
                          </button>
                        )}

                        {!isLocalMsg && (
                          <button
                            type="button"
                            onClick={() => void onVisualizeMessage(m.id, "scene")}
                            disabled={Boolean(visualizingId)}
                            className={`rp-inline-pill ${sceneImages[m.id] ? "rp-inline-pill-active" : ""}`}
                            title="Illustrate this moment as an AI scene image"
                          >
                            {visualizingId === m.id ? "🎨 Drawing…" : "📸 Scene"}
                          </button>
                        )}

                        {!isLocalMsg && conversationId && !sending && (
                          <button
                            type="button"
                            onClick={() => void onForkFromMessage(m.id)}
                            disabled={branchingId === m.id}
                            className="rp-inline-pill"
                            title="Branch a new alternate timeline from this message"
                          >
                            {branchingId === m.id ? "Branching…" : "⑂ Branch"}
                          </button>
                        )}
                      </div>
                    )}

                    {/* Inline generated scene art / selfie card */}
                    {sceneImages[m.id] && (
                      <div className="mt-2 max-w-sm rounded-2xl overflow-hidden border border-gold/25 bg-surface-card shadow-lg message-slide-in">
                        {sceneImages[m.id].failed ? (
                          <div className="px-4 py-6 text-center text-xs text-parchment/60 bg-plum-deep/50">
                            <p className="mb-2">Image couldn&apos;t load.</p>
                            <button
                              type="button"
                              onClick={() => void onVisualizeMessage(m.id, sceneImages[m.id].mode)}
                              disabled={Boolean(visualizingId)}
                              className="px-3 py-1 rounded-full border border-gold/40 text-gold hover:bg-gold/10 disabled:opacity-50"
                            >
                              ↻ Retry
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setExpandedAvatar(resolveMediaUrl(sceneImages[m.id].url) || sceneImages[m.id].url)}
                            className="block w-full focus-ring"
                            title="Tap to expand image"
                          >
                            <img
                              src={resolveMediaUrl(sceneImages[m.id].url) || sceneImages[m.id].url}
                              alt={`${character.name} ${sceneImages[m.id].mode === "selfie" ? "selfie" : "scene"}`}
                              className="w-full max-h-80 object-cover"
                              onError={() =>
                                setSceneImages((prev) =>
                                  prev[m.id] ? { ...prev, [m.id]: { ...prev[m.id], failed: true } } : prev
                                )
                              }
                            />
                          </button>
                        )}
                        <div className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11px] text-parchment/60 bg-plum-deep/60">
                          <span>{sceneImages[m.id].mode === "selfie" ? "🤳 Selfie" : "📸 Scene illustration"}</span>
                          <div className="flex items-center gap-2.5">
                            <button
                              type="button"
                              onClick={() => void onVisualizeMessage(m.id, sceneImages[m.id].mode)}
                              disabled={Boolean(visualizingId)}
                              className="text-parchment/70 hover:text-gold disabled:opacity-50"
                            >
                              ↻ Redo
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void onVisualizeMessage(m.id, sceneImages[m.id].mode === "selfie" ? "scene" : "selfie")
                              }
                              disabled={Boolean(visualizingId)}
                              className="text-gold hover:underline disabled:opacity-50"
                            >
                              {sceneImages[m.id].mode === "selfie" ? "Try scene" : "Try selfie"}
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Reactions */}
                    {m.content && !isEditing && !m.streaming && !focusMode && (
                      <div className="rp-reactions flex flex-wrap items-center gap-1.5 mt-1.5">
                        {REACTION_EMOJIS.map((emoji) => {
                          const existing = msgReactions.find((r) => r.emoji === emoji);
                          return (
                            <button
                              key={emoji}
                              type="button"
                              onClick={() => toggleReaction(m.id, emoji)}
                              className={`reaction-btn ${existing?.reacted ? "reacted" : ""}`}
                              aria-label={`React with ${emoji}${existing ? ` (${existing.count})` : ""}`}
                            >
                              {emoji}
                              {existing && existing.count > 0 && <span className="text-[10px] font-medium">{existing.count}</span>}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {/* Overflow Actions Menu */}
                    {m.content && !isEditing && !m.streaming && (
                      <div className="rp-message-actions flex items-center gap-3 mt-1 text-xs text-parchment/40 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                        <div className="relative message-menu">
                          <button
                            type="button"
                            onClick={() => toggleMenu(m.id)}
                            className="rp-message-options hover:text-gold focus-ring rounded px-1"
                            aria-label="Message options"
                          >
                            <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                              <circle cx="8" cy="3" r="1.5" />
                              <circle cx="8" cy="8" r="1.5" />
                              <circle cx="8" cy="13" r="1.5" />
                            </svg>
                          </button>
                          {openMenuId === m.id && (
                            <div
                              className={`absolute ${m.role === "user" ? "right-0" : "left-0"} bottom-full mb-1 min-w-[164px] rounded-xl bg-plum-deep border border-parchment/15 shadow-xl py-1 z-50 overflow-hidden`}
                            >
                              <button
                                type="button"
                                onClick={() => { void onCopy(m.id, m.content); setOpenMenuId(null); }}
                                className="w-full text-left px-3 py-1.5 hover:bg-white/5 text-parchment/80 hover:text-gold transition-colors text-xs"
                              >
                                {copiedId === m.id ? "✓ Copied" : "📋 Copy"}
                              </button>
                              {!isLocalMsg && (
                                <button
                                  type="button"
                                  onClick={() => { void onPinMessage(m); setOpenMenuId(null); }}
                                  className="w-full text-left px-3 py-1.5 hover:bg-white/5 text-parchment/80 hover:text-gold transition-colors text-xs"
                                >
                                  {isPinned ? "📌 View in memory" : "📌 Pin to memory"}
                                </button>
                              )}
                              {m.role === "assistant" && (
                                <button
                                  type="button"
                                  onClick={() => { void onSpeak(m.id, guest ? guest.text : m.content); setOpenMenuId(null); }}
                                  disabled={loadingAudioId === m.id}
                                  className="w-full text-left px-3 py-1.5 hover:bg-white/5 text-parchment/80 hover:text-gold transition-colors disabled:opacity-50 text-xs"
                                >
                                  {loadingAudioId === m.id ? "Loading…" : playingId === m.id ? "⏸ Pause voice" : "🔊 Play voice"}
                                </button>
                              )}
                              {!isLocalMsg && !sendingRef.current && (
                                <button
                                  type="button"
                                  onClick={() => { startEdit(m); setOpenMenuId(null); }}
                                  className="w-full text-left px-3 py-1.5 hover:bg-white/5 text-parchment/80 hover:text-gold transition-colors text-xs"
                                >
                                  {m.role === "assistant" ? "✎ Edit reply" : "✎ Edit & regenerate"}
                                </button>
                              )}
                              {isLastAssistant && !sendingRef.current && (
                                <button
                                  type="button"
                                  onClick={() => { void onRegenerate(); setOpenMenuId(null); }}
                                  className="w-full text-left px-3 py-1.5 hover:bg-white/5 text-parchment/80 hover:text-gold transition-colors text-xs"
                                >
                                  ↻ Regenerate
                                </button>
                              )}
                              {!isLocalMsg && conversationId && !sendingRef.current && (
                                <button
                                  type="button"
                                  onClick={() => { void onForkFromMessage(m.id); setOpenMenuId(null); }}
                                  className="w-full text-left px-3 py-1.5 hover:bg-white/5 text-parchment/80 hover:text-gold transition-colors text-xs"
                                >
                                  ⑂ Branch story from here
                                </button>
                              )}
                              {!isLocalMsg && m.role === "assistant" && (
                                <button
                                  type="button"
                                  onClick={() => { void onVisualizeMessage(m.id, "selfie"); setOpenMenuId(null); }}
                                  className="w-full text-left px-3 py-1.5 hover:bg-white/5 text-parchment/80 hover:text-gold transition-colors text-xs"
                                >
                                  🤳 Request character selfie
                                </button>
                              )}
                              {!isLocalMsg && (
                                <>
                                  <div className="border-t border-parchment/10 my-0.5" />
                                  <button
                                    type="button"
                                    onClick={() => { confirmDelete(m.id); setOpenMenuId(null); }}
                                    className="w-full text-left px-3 py-1.5 hover:bg-white/5 text-rose hover:text-rose transition-colors text-xs"
                                  >
                                    🗑 Delete
                                  </button>
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            <div ref={bottomRef} />
          </div>

          {/* Quick Actions Bar */}
          {showQuickActions && (
            <div ref={quickActionsRef} className="rp-chat-shortcuts px-4 md:px-12 pb-2">
              <div className="quick-actions-bar max-w-3xl mx-auto">
                <button type="button" onClick={() => setShowQuickActions(false)} className="quick-action-btn" title="Close quick actions">
                  ✕
                </button>
                <div className="w-px h-5 bg-parchment/10" />
                <button type="button" onClick={() => void onRegenerate()} disabled={sending || messages.length === 0} className="quick-action-btn" title="Regenerate last reply">
                  🔄
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const last = messages[messages.length - 1];
                    if (last?.content) void onCopy(last.id, last.content);
                  }}
                  disabled={messages.length === 0}
                  className="quick-action-btn"
                  title="Copy last message"
                >
                  📋
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const lastIdx = messages.length - 1;
                    const last = messages[lastIdx];
                    if (last?.content && last.role === "assistant") {
                      const lastGuest = speakers[lastIdx];
                      void onSpeak(last.id, lastGuest ? lastGuest.text : last.content);
                    }
                  }}
                  disabled={messages.length === 0}
                  className="quick-action-btn"
                  title="Speak last message"
                >
                  🔊
                </button>
                <button type="button" onClick={cycleVoiceSpeed} className="scenario-action-btn" title="Voice playback speed">
                  {voiceSpeed}×
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const last = messages[messages.length - 1];
                    if (last?.content && !last.id.startsWith("local-")) void onPinMessage(last);
                  }}
                  disabled={messages.length === 0}
                  className="quick-action-btn"
                  title="Pin last message"
                >
                  📌
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const last = messages[messages.length - 1];
                    if (last?.role === "assistant") toggleReaction(last.id, "❤️");
                  }}
                  disabled={messages.length === 0}
                  className="quick-action-btn"
                  title="Heart last reply"
                >
                  ❤️
                </button>
                <button
                  type="button"
                  onClick={() => void exportV2Card()}
                  className="scenario-action-btn"
                  title="Export character as V2 Card JSON (SillyTavern / JanitorAI compatible)"
                >
                  ⤓ V2 Card
                </button>
              </div>
            </div>
          )}

          {/* Scenario Actions Bar */}
          {showScenarioActions && (
            <div className="rp-chat-shortcuts px-4 md:px-12 pb-2">
              <div className="quick-actions-bar max-w-3xl mx-auto">
                <button type="button" onClick={() => setShowScenarioActions(false)} className="quick-action-btn" title="Close scenario actions">
                  ✕
                </button>
                <div className="w-px h-5 bg-parchment/10" />
                {SCENARIO_ACTIONS.map((a) => (
                  <button
                    type="button"
                    key={a.label}
                    onClick={() => void triggerScenarioAction(a.action)}
                    disabled={sendingRef.current}
                    className="scenario-action-btn"
                    title={`Send: ${a.action}`}
                  >
                    {a.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <ConfirmDialog
            open={resetConfirmOpen}
            title={`Clear “${activeStoryTitle}” with ${character.name}?`}
            description="This deletes every message in this story and resets its summary. Your other stories stay untouched. This can't be undone."
            confirmLabel="Clear"
            destructive
            onConfirm={confirmResetConversation}
            onCancel={() => setResetConfirmOpen(false)}
          />

          <ConfirmDialog
            open={deleteConfirmOpen}
            title="Delete this message?"
            description="This removes the message and refreshes story memory if it was already summarized. This can't be undone."
            confirmLabel="Delete"
            destructive
            onConfirm={onDeleteMessage}
            onCancel={() => { setDeleteConfirmOpen(false); setDeleteTargetId(null); }}
          />

          <AvatarGenerateModal
            open={avatarModalOpen}
            characterId={character.id}
            characterName={character.name}
            isExplicit={character.isExplicit}
            currentAvatarUrl={character.avatarUrl}
            onClose={() => setAvatarModalOpen(false)}
            onUpdated={(avatarUrl) => setCharacter((c) => (c ? { ...c, avatarUrl } : c))}
          />

          <MemoryPanel
            open={memoryOpen}
            characterId={character.id}
            characterName={character.name}
            conversationId={conversationId}
            conversationTitle={activeStoryTitle}
            onClose={() => setMemoryOpen(false)}
            onChanged={handleMemoryChanged}
          />

          <PersonaPickerModal
            open={personaModalOpen}
            activePersonaId={activePersonaId}
            onSelect={(p) => void handleSelectPersona(p)}
            onUpdated={(updated) => {
              if (updated.id === activePersonaId) setActivePersona(updated);
            }}
            onClose={() => setPersonaModalOpen(false)}
          />

          {shortcutsOpen && (
            <div
              className="rp-modal-overlay fixed inset-0 z-50 flex items-center justify-center bg-ink/70 px-4"
              onClick={() => setShortcutsOpen(false)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="shortcuts-title"
                className="rp-compact-dialog glass-panel w-full max-w-md rounded-2xl p-5 shadow-2xl message-slide-in"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between mb-3">
                  <h2 id="shortcuts-title" className="font-display text-lg gradient-text">Keyboard shortcuts</h2>
                  <button type="button" onClick={() => setShortcutsOpen(false)} className="rp-icon-button" aria-label="Close shortcuts">✕</button>
                </div>
                <dl className="rp-shortcuts-grid">
                  <div><dt><kbd>Enter</kbd></dt><dd>Send message (desktop)</dd></div>
                  <div><dt><kbd>Shift</kbd> + <kbd>Enter</kbd></dt><dd>New line</dd></div>
                  <div><dt><kbd>↑</kbd> (empty box)</dt><dd>Edit your last message</dd></div>
                  <div><dt><kbd>Alt</kbd> + <kbd>←</kbd> / <kbd>→</kbd></dt><dd>Swipe reply versions</dd></div>
                  <div><dt><kbd>Ctrl/⌘</kbd> + <kbd>K</kbd></dt><dd>Search story transcript</dd></div>
                  <div><dt><kbd>?</kbd></dt><dd>Toggle this shortcut guide</dd></div>
                  <div><dt><kbd>Esc</kbd></dt><dd>Close panel, search, or focus mode</dd></div>
                </dl>
              </div>
            </div>
          )}

          {expandedAvatar && (
            <div
              className="fixed inset-0 z-[60] bg-black/90 flex items-center justify-center p-4 animate-fade-in"
              onClick={() => setExpandedAvatar(null)}
            >
              <button
                type="button"
                onClick={() => setExpandedAvatar(null)}
                className="absolute top-4 right-4 text-parchment/60 hover:text-parchment focus-ring rounded-full p-2 transition-colors"
                aria-label="Close expanded avatar"
              >
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
              <div className="max-w-sm max-h-[80vh] rounded-2xl overflow-hidden shadow-2xl" onClick={(e) => e.stopPropagation()}>
                {character.avatarUrl ? (
                  <img src={resolveMediaUrl(character.avatarUrl)} alt={character.name} className="w-full h-full object-cover" />
                ) : (
                  <div className="w-64 h-64 flex items-center justify-center text-8xl" style={{ backgroundColor: `${character.accentColor}30` }}>
                    {character.avatarEmoji}
                  </div>
                )}
              </div>
            </div>
          )}

          <audio ref={audioElRef} onEnded={() => setPlayingId(null)} onError={() => setPlayingId(null)} className="hidden" />

          {voiceError && (
            <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-rose/90 text-ink text-sm px-4 py-2 rounded-full shadow-lg toast-in z-50">
              {voiceError}
              <button type="button" onClick={() => setVoiceError("")} className="ml-3 underline">
                Dismiss
              </button>
            </div>
          )}

          {showJump && (
            <button type="button" onClick={() => scrollToBottom()} className="scroll-jump-btn">
              {sending ? "↓ New reply" : "↓ Jump to latest"}
            </button>
          )}

          {toast && (
            <div
              role="status"
              className="toast-in absolute bottom-24 left-1/2 -translate-x-1/2 bg-plum-deep border border-gold/40 text-sm px-4 py-2 rounded-full shadow-lg max-w-sm text-center z-50"
            >
              {toast}
            </div>
          )}

          {error && (
            <div className="rp-chat-error px-4 sm:px-6 py-2 mb-1 flex items-center gap-3 text-sm">
              <p className="text-rose flex-1">{error}</p>
              {lastActionRef.current && (
                <button
                  type="button"
                  onClick={() => void onRetry()}
                  disabled={sendingRef.current}
                  className="text-parchment/80 hover:text-gold focus-ring rounded px-2.5 py-1 border border-parchment/20 hover:border-gold/50 disabled:opacity-40 shrink-0"
                >
                  {lastActionRef.current.type === "edit" ? "Retry edit" : "Retry"}
                </button>
              )}
              <button
                type="button"
                onClick={() => setError("")}
                className="text-parchment/45 hover:text-parchment text-xs px-1"
                aria-label="Dismiss error"
              >
                ✕
              </button>
            </div>
          )}

          <form onSubmit={onSend} className="rp-composer">
            <div className="rp-composer-input">
              <textarea
                ref={textareaRef}
                value={input}
                onChange={(e) => {
                  updateDraft(e.target.value.slice(0, MAX_MESSAGE_LENGTH));
                }}
                onKeyDown={onKeyDown}
                aria-label={`Message ${character.name}`}
                placeholder={`Write to ${character.name}… (use *action* or "dialogue")`}
                rows={2}
                maxLength={MAX_MESSAGE_LENGTH}
                className="rp-message-input focus-ring"
              />
            </div>
            <div className="rp-composer-controls">
              <button
                type="button"
                onClick={() => { setShowQuickActions((s) => !s); setShowScenarioActions(false); }}
                aria-expanded={showQuickActions}
                className="text-parchment/55 hover:text-parchment/90 focus-ring rounded px-2 py-2 transition-colors"
                title="Quick actions"
                aria-label="Toggle quick actions"
              >
                <span aria-hidden="true">⚡</span><span className="rp-composer-tool-label">Tools</span>
              </button>
              <button
                type="button"
                onClick={() => { setShowScenarioActions((s) => !s); setShowQuickActions(false); }}
                aria-expanded={showScenarioActions}
                className="text-parchment/55 hover:text-gold focus-ring rounded px-2 py-2 transition-colors"
                title="Scenario actions"
                aria-label="Toggle scenario actions"
              >
                <span aria-hidden="true">✧</span><span className="rp-composer-tool-label">Actions</span>
              </button>
              <div className="rp-format-pills" role="group" aria-label="Roleplay formatting helpers">
                <button
                  type="button"
                  onClick={() => applyComposerFormat("*", "*", "action")}
                  title="Wrap or insert *action*"
                  aria-label="Insert action asterisks"
                >
                  <em>*act*</em>
                </button>
                <button
                  type="button"
                  onClick={() => applyComposerFormat('"', '"', "dialogue")}
                  title='Wrap or insert "dialogue"'
                  aria-label="Insert dialogue quotes"
                >
                  “say”
                </button>
                <button
                  type="button"
                  onClick={() => applyComposerFormat("((", "))", "OOC note")}
                  title="Wrap or insert ((out of character note))"
                  aria-label="Insert out of character note"
                >
                  ((ooc))
                </button>
              </div>
              {micSupported && (
                <button
                  type="button"
                  onClick={toggleVoiceMic}
                  aria-pressed={listening}
                  title={listening ? "Stop voice input" : "Speak to type (English / Hinglish)"}
                  aria-label={listening ? "Stop voice input" : "Start voice input"}
                  className={`px-2.5 py-2 rounded-full text-xs border transition-all focus-ring ${
                    listening
                      ? "bg-rose/25 border-rose/50 text-rose animate-pulse"
                      : "border-white/15 text-parchment/70 hover:border-gold/40 hover:text-gold"
                  }`}
                >
                  {listening ? "● Rec" : "🎤"}
                </button>
              )}
              {sending ? (
                <button
                  type="button"
                  onClick={stopGenerating}
                  className="rp-send-button bg-rose/90 text-ink focus-ring"
                >
                  ■ Stop
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!input.trim()}
                  className="rp-send-button bg-gold text-ink focus-ring disabled:opacity-50"
                >
                  Send
                </button>
              )}
            </div>
          </form>
          <p className="rp-composer-note">
            AI characters are fictional.
            <span>
              {input.length > 3000 ? `${input.length} / ${MAX_MESSAGE_LENGTH}` : "Your choices shape the story · Press ? for shortcuts."}
            </span>
          </p>
        </main>
      </AppShell>
    </RequireAuth>
  );
}
