"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { apiFetch } from "@/lib/api";
import ConfirmDialog from "@/components/ConfirmDialog";
import {
  MAX_MEMORY_PIN_LENGTH,
  MAX_MEMORY_PINS,
  MEMORY_PIN_CATEGORIES,
  memoryCategoryLabel,
  type MemoryPin,
} from "@/lib/chatModel";

type MemoryPanelProps = {
  open: boolean;
  characterId: string;
  characterName: string;
  /** Active story thread. Null falls back to legacy/global memory. */
  conversationId: string | null;
  conversationTitle?: string;
  onClose: () => void;
  /** Fired after any summary/pin write succeeds so the chat view can refresh. */
  onChanged?: () => void;
};

type PinScope = "story" | "global";
type MemoryPanelTab = "memory" | "lore";

type LoreEntry = {
  id: string;
  title: string;
  keywords: string;
  content: string;
  enabled: boolean;
  alwaysActive: boolean;
  priority: number;
  conversationId: string | null;
};

function categoryValue(raw: string | undefined | null): string {
  const clean = (raw ?? "").trim().toLowerCase();
  return clean || "fact";
}

function optionsWith(extras: Array<string | undefined | null>): string[] {
  const seen = new Set<string>(MEMORY_PIN_CATEGORIES);
  for (const extra of extras) {
    const value = categoryValue(extra);
    if (value) seen.add(value);
  }
  return Array.from(seen);
}

/**
 * Per-story memory manager. Surfaces the running summary and user-curated
 * pinned facts (with category, search, scope, and inline editing) so
 * "what the AI remembers" is a feature people can read, correct, and trust.
 */
export default function MemoryPanel({
  open,
  characterId,
  characterName,
  conversationId,
  conversationTitle,
  onClose,
  onChanged,
}: MemoryPanelProps) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");

  const [summary, setSummary] = useState("");
  const [savedSummary, setSavedSummary] = useState("");
  const [summarizedThrough, setSummarizedThrough] = useState(0);
  const [totalMessages, setTotalMessages] = useState(0);
  const [pins, setPins] = useState<MemoryPin[]>([]);

  const [savingSummary, setSavingSummary] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const [confirmForgetOpen, setConfirmForgetOpen] = useState(false);

  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");

  const [newPinContent, setNewPinContent] = useState("");
  const [newPinCategory, setNewPinCategory] = useState("fact");
  const [newPinScope, setNewPinScope] = useState<PinScope>(conversationId ? "story" : "global");
  const [addingPin, setAddingPin] = useState(false);
  const [pinError, setPinError] = useState("");

  const [editingPinId, setEditingPinId] = useState<string | null>(null);
  const [editPinContent, setEditPinContent] = useState("");
  const [editPinCategory, setEditPinCategory] = useState("fact");
  const [editPinScope, setEditPinScope] = useState<PinScope>("global");
  const [savingPinId, setSavingPinId] = useState<string | null>(null);
  const [deletingPinId, setDeletingPinId] = useState<string | null>(null);

  // World Info / Lorebook state
  const [activeTab, setActiveTab] = useState<MemoryPanelTab>("memory");
  const [loreEntries, setLoreEntries] = useState<LoreEntry[]>([]);
  const [loreLoading, setLoreLoading] = useState(false);
  const [loreError, setLoreError] = useState("");
  const [newLoreTitle, setNewLoreTitle] = useState("");
  const [newLoreKeywords, setNewLoreKeywords] = useState("");
  const [newLoreContent, setNewLoreContent] = useState("");
  const [newLoreAlways, setNewLoreAlways] = useState(false);
  const [newLoreScope, setNewLoreScope] = useState<PinScope>("global");
  const [addingLore, setAddingLore] = useState(false);
  const [busyLoreId, setBusyLoreId] = useState<string | null>(null);
  const [editingLoreId, setEditingLoreId] = useState<string | null>(null);
  const [editLoreTitle, setEditLoreTitle] = useState("");
  const [editLoreKeywords, setEditLoreKeywords] = useState("");
  const [editLoreContent, setEditLoreContent] = useState("");
  const [editLoreAlways, setEditLoreAlways] = useState(false);

  const loadSeqRef = useRef(0);
  const loreLoadSeqRef = useRef(0);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scopeTitle = conversationTitle?.trim() || "this story";

  const load = useCallback(
    async (silent = false) => {
      const seq = ++loadSeqRef.current;
      if (!silent) setLoading(true);
      setLoadError("");
      if (!silent) {
        setPinError("");
        setEditingPinId(null);
      }
      try {
        const qs = conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : "";
        const res = await apiFetch(`/api/chat/${characterId}/memory${qs}`);
        const data = await res.json().catch(() => ({}));
        if (seq !== loadSeqRef.current) return;
        if (!res.ok) {
          setLoadError(data.error || "Couldn't load memory.");
          return;
        }
        const nextSummary = typeof data.memorySummary === "string" ? data.memorySummary : "";
        setSummary(nextSummary);
        setSavedSummary(nextSummary);
        setSummarizedThrough(typeof data.summarizedThrough === "number" ? data.summarizedThrough : 0);
        setTotalMessages(typeof data.totalMessages === "number" ? data.totalMessages : 0);
        setPins(Array.isArray(data.pins) ? (data.pins as MemoryPin[]) : []);
      } catch {
        if (seq === loadSeqRef.current) setLoadError("Couldn't load memory.");
      } finally {
        if (!silent && seq === loadSeqRef.current) setLoading(false);
      }
    },
    [characterId, conversationId]
  );

  const loadLore = useCallback(async () => {
    const seq = ++loreLoadSeqRef.current;
    setLoreLoading(true);
    setLoreError("");
    try {
      const qs = conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : "";
      const res = await apiFetch(`/api/chat/${characterId}/lore${qs}`);
      const data = await res.json().catch(() => ({}));
      if (seq !== loreLoadSeqRef.current) return;
      if (!res.ok) {
        setLoreError(data.error || "Couldn't load lorebook.");
        return;
      }
      setLoreEntries(Array.isArray(data.entries) ? (data.entries as LoreEntry[]) : []);
    } catch {
      if (seq === loreLoadSeqRef.current) setLoreError("Couldn't reach the server.");
    } finally {
      if (seq === loreLoadSeqRef.current) setLoreLoading(false);
    }
  }, [characterId, conversationId]);

  async function onAddLore(e: FormEvent) {
    e.preventDefault();
    if (!newLoreTitle.trim() || !newLoreContent.trim() || addingLore) return;
    if (!newLoreAlways && !newLoreKeywords.trim()) {
      setLoreError("Add at least one trigger keyword, or mark the entry as Always Active.");
      return;
    }
    setAddingLore(true);
    setLoreError("");
    try {
      const res = await apiFetch(`/api/chat/${characterId}/lore`, {
        method: "POST",
        body: JSON.stringify({
          title: newLoreTitle.trim(),
          keywords: newLoreKeywords.trim(),
          content: newLoreContent.trim(),
          alwaysActive: newLoreAlways,
          ...(newLoreScope === "story" && conversationId ? { conversationId } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLoreError(data.error || "Couldn't save lore entry.");
        return;
      }
      if (data.entry) {
        setLoreEntries((prev) => [data.entry as LoreEntry, ...prev]);
      }
      setNewLoreTitle("");
      setNewLoreKeywords("");
      setNewLoreContent("");
      setNewLoreAlways(false);
      flashNotice("Lore entry added — triggers automatically when mentioned.");
      onChanged?.();
    } catch {
      setLoreError("Couldn't reach the server.");
    } finally {
      setAddingLore(false);
    }
  }

  function startEditLore(entry: LoreEntry) {
    setEditingLoreId(entry.id);
    setEditLoreTitle(entry.title);
    setEditLoreKeywords(entry.keywords);
    setEditLoreContent(entry.content);
    setEditLoreAlways(entry.alwaysActive);
    setLoreError("");
  }

  async function saveEditLore(entryId: string) {
    if (!editLoreTitle.trim() || !editLoreContent.trim() || busyLoreId) return;
    if (!editLoreAlways && !editLoreKeywords.trim()) {
      setLoreError("Add at least one trigger keyword, or mark the entry as Always Active.");
      return;
    }
    setBusyLoreId(entryId);
    setLoreError("");
    try {
      const res = await apiFetch(`/api/chat/${characterId}/lore/${entryId}`, {
        method: "PATCH",
        body: JSON.stringify({
          title: editLoreTitle.trim(),
          keywords: editLoreKeywords.trim(),
          content: editLoreContent.trim(),
          alwaysActive: editLoreAlways,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLoreError(data.error || "Couldn't update lore entry.");
        return;
      }
      if (data.entry) {
        setLoreEntries((prev) => prev.map((e) => (e.id === entryId ? (data.entry as LoreEntry) : e)));
      }
      setEditingLoreId(null);
      flashNotice("Lore entry updated.");
      onChanged?.();
    } catch {
      setLoreError("Couldn't update lore entry.");
    } finally {
      setBusyLoreId(null);
    }
  }

  async function onToggleLore(entry: LoreEntry) {
    if (busyLoreId) return;
    setBusyLoreId(entry.id);
    setLoreError("");
    try {
      const res = await apiFetch(`/api/chat/${characterId}/lore/${entry.id}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !entry.enabled }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.entry) {
        setLoreEntries((prev) => prev.map((e) => (e.id === entry.id ? (data.entry as LoreEntry) : e)));
        onChanged?.();
      }
    } catch {
      setLoreError("Couldn't update lore entry.");
    } finally {
      setBusyLoreId(null);
    }
  }

  async function onDeleteLore(entry: LoreEntry) {
    if (busyLoreId) return;
    setBusyLoreId(entry.id);
    setLoreError("");
    try {
      const res = await apiFetch(`/api/chat/${characterId}/lore/${entry.id}`, { method: "DELETE" });
      if (res.ok) {
        setLoreEntries((prev) => prev.filter((e) => e.id !== entry.id));
        if (editingLoreId === entry.id) setEditingLoreId(null);
        flashNotice(`Removed lore "${entry.title}".`);
        onChanged?.();
      }
    } catch {
      setLoreError("Couldn't delete lore entry.");
    } finally {
      setBusyLoreId(null);
    }
  }

  useEffect(() => {
    if (!open) {
      loadSeqRef.current += 1;
      loreLoadSeqRef.current += 1;
      return;
    }
    setSearch("");
    setCategoryFilter("all");
    setNewPinContent("");
    setNewPinCategory("fact");
    setNewPinScope(conversationId ? "story" : "global");
    setAddingPin(false);
    setPinError("");
    setEditingPinId(null);
    setEditPinContent("");
    setEditPinCategory("fact");
    setEditPinScope("global");
    setSavingPinId(null);
    setDeletingPinId(null);
    setEditingLoreId(null);
    setBusyLoreId(null);
    setConfirmForgetOpen(false);
    setNotice("");
    setActiveTab("memory");
    setLoreError("");
    void load(false);
    void loadLore();
  }, [open, characterId, conversationId, load, loadLore]);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  function flashNotice(text: string) {
    setNotice(text);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(""), 3500);
  }

  function cancelEditPin() {
    setEditingPinId(null);
    setEditPinContent("");
  }

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: globalThis.KeyboardEvent) {
      if (e.key !== "Escape") return;
      if (confirmForgetOpen) return; // ConfirmDialog handles Escape while open.
      if (editingPinId) {
        cancelEditPin();
        return;
      }
      onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, confirmForgetOpen, editingPinId, onClose]);

  const dirty = summary !== savedSummary;

  const categoriesInUse = useMemo(() => {
    const set = new Set<string>();
    for (const pin of pins) set.add(categoryValue(pin.category));
    return set;
  }, [pins]);

  const categoryFilters = useMemo(() => {
    const present = Array.from(categoriesInUse);
    const known = MEMORY_PIN_CATEGORIES.filter((c) => present.includes(c));
    const extras = present.filter((c) => !(MEMORY_PIN_CATEGORIES as readonly string[]).includes(c)).sort();
    return [...known, ...extras];
  }, [categoriesInUse]);

  useEffect(() => {
    if (categoryFilter !== "all" && !categoriesInUse.has(categoryFilter)) {
      setCategoryFilter("all");
    }
  }, [categoriesInUse, categoryFilter]);

  const visiblePins = useMemo(() => {
    const query = search.trim().toLowerCase();
    return pins.filter((pin) => {
      const cat = categoryValue(pin.category);
      if (categoryFilter !== "all" && cat !== categoryFilter) return false;
      if (!query) return true;
      return pin.content.toLowerCase().includes(query) || cat.includes(query);
    });
  }, [pins, search, categoryFilter]);

  const newPinOptions = useMemo(
    () => optionsWith([newPinCategory, ...pins.map((p) => p.category)]),
    [newPinCategory, pins]
  );
  const editPinOptions = useMemo(
    () => optionsWith([editPinCategory, ...pins.map((p) => p.category)]),
    [editPinCategory, pins]
  );

  const hasStoryPins = conversationId
    ? pins.some((pin) => pin.conversationId === conversationId)
    : pins.length > 0;
  const canForget = Boolean(savedSummary) || hasStoryPins;

  async function saveSummary() {
    if (savingSummary || forgetting || loading) return;
    setSavingSummary(true);
    setLoadError("");
    try {
      const body: Record<string, unknown> = { memorySummary: summary };
      if (conversationId) body.conversationId = conversationId;
      const res = await apiFetch(`/api/chat/${characterId}/memory`, {
        method: "PUT",
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLoadError(data.error || "Couldn't save memory.");
        return;
      }
      const next = typeof data.memorySummary === "string" ? data.memorySummary : summary;
      setSummary(next);
      setSavedSummary(next);
      if (typeof data.summarizedThrough === "number") setSummarizedThrough(data.summarizedThrough);
      flashNotice("Summary saved. It shapes the next reply.");
      onChanged?.();
    } catch {
      setLoadError("Couldn't reach the server.");
    } finally {
      setSavingSummary(false);
    }
  }

  async function forgetMemory() {
    setConfirmForgetOpen(false);
    if (forgetting) return;
    setForgetting(true);
    setLoadError("");
    try {
      const body: Record<string, unknown> = { forget: true };
      if (conversationId) body.conversationId = conversationId;
      const res = await apiFetch(`/api/chat/${characterId}/memory`, {
        method: "PUT",
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLoadError(data.error || "Couldn't forget memory.");
        return;
      }
      setSummary("");
      setSavedSummary("");
      if (typeof data.summarizedThrough === "number") setSummarizedThrough(data.summarizedThrough);
      await load(true);
      flashNotice(
        conversationId
          ? "Story summary and story pins cleared. Recent turns and “All stories” pins were kept."
          : "Saved memory cleared. Recent turns stay in view."
      );
      onChanged?.();
    } catch {
      setLoadError("Couldn't reach the server.");
    } finally {
      setForgetting(false);
    }
  }

  async function addPin(e: FormEvent) {
    e.preventDefault();
    const content = newPinContent.trim();
    if (!content) {
      setPinError("Write something to remember first.");
      return;
    }
    if (addingPin) return;
    setAddingPin(true);
    setPinError("");
    try {
      const body: Record<string, unknown> = { content, category: newPinCategory };
      if (conversationId && newPinScope === "story") body.conversationId = conversationId;
      const res = await apiFetch(`/api/chat/${characterId}/memory/pins`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.pin) {
        setPinError(data.error || "Couldn't pin that memory.");
        return;
      }
      setPins((prev) => [...prev.filter((p) => p.id !== data.pin.id), data.pin as MemoryPin]);
      setNewPinContent("");
      flashNotice(
        conversationId && newPinScope === "story"
          ? `Pinned to “${scopeTitle}”.`
          : "Pinned for all stories."
      );
      onChanged?.();
    } catch {
      setPinError("Couldn't reach the server.");
    } finally {
      setAddingPin(false);
    }
  }

  function startEditPin(pin: MemoryPin) {
    if (savingPinId || deletingPinId) return;
    setPinError("");
    setEditingPinId(pin.id);
    setEditPinContent(pin.content);
    setEditPinCategory(categoryValue(pin.category));
    setEditPinScope(conversationId && pin.conversationId === conversationId ? "story" : "global");
  }

  async function savePin(pin: MemoryPin) {
    const content = editPinContent.trim();
    if (!content) {
      setPinError("Pin content can't be empty.");
      return;
    }
    if (savingPinId) return;
    const nextScopeStory = Boolean(conversationId) && editPinScope === "story";
    setSavingPinId(pin.id);
    setPinError("");
    try {
      const res = await apiFetch(`/api/chat/${characterId}/memory/pins/${pin.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          content,
          category: editPinCategory,
          conversationId: nextScopeStory ? conversationId : null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPinError(data.error || "Couldn't update that memory.");
        return;
      }
      const updated: MemoryPin = data.pin ?? {
        ...pin,
        content,
        category: editPinCategory,
        conversationId: nextScopeStory ? conversationId : null,
      };
      setPins((prev) => prev.map((p) => (p.id === pin.id ? updated : p)));
      cancelEditPin();
      flashNotice("Pinned memory updated.");
      onChanged?.();
    } catch {
      setPinError("Couldn't reach the server.");
    } finally {
      setSavingPinId(null);
    }
  }

  async function deletePin(pin: MemoryPin) {
    if (deletingPinId || savingPinId) return;
    setDeletingPinId(pin.id);
    setPinError("");
    try {
      const res = await apiFetch(`/api/chat/${characterId}/memory/pins/${pin.id}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPinError(data.error || "Couldn't remove that memory.");
        return;
      }
      setPins((prev) => prev.filter((p) => p.id !== pin.id));
      if (editingPinId === pin.id) cancelEditPin();
      flashNotice("Pinned memory removed.");
      onChanged?.();
    } catch {
      setPinError("Couldn't reach the server.");
    } finally {
      setDeletingPinId(null);
    }
  }

  function onSummaryKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void saveSummary();
    }
  }

  function onNewPinKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      e.currentTarget.form?.requestSubmit();
    }
  }

  function onEditPinKeyDown(e: KeyboardEvent<HTMLTextAreaElement>, pin: MemoryPin) {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void savePin(pin);
    }
  }

  const coveredCount = Math.min(summarizedThrough, totalMessages || summarizedThrough);
  const liveCount = Math.max(0, totalMessages - coveredCount);
  const pinLimitReached = pins.length >= MAX_MEMORY_PINS;

  if (!open) return null;
  const busy = savingSummary || forgetting;

  return (
    <div
      className="rp-modal-overlay rp-memory-overlay fixed inset-0 z-40 flex items-center justify-center bg-ink/70 px-4 sm:px-6"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="memory-panel-title"
        className="rp-memory-panel glass-panel w-full max-w-2xl rounded-2xl shadow-2xl flex flex-col min-h-0 message-slide-in"
      >
        <div className="rp-memory-head">
          <div className="min-w-0">
            <p className="rp-eyebrow">MEMORY &amp; PINS</p>
            <h2 id="memory-panel-title" className="font-display text-xl gradient-text truncate">
              What {characterName} remembers
            </h2>
            <p className="rp-memory-context">
              {conversationId ? (
                <>
                  In <strong>{scopeTitle}</strong> · edits shape your next reply
                </>
              ) : (
                <>Applies to your chats with {characterName}</>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rp-icon-button shrink-0 min-w-[40px] min-h-[40px]"
            aria-label="Close memory panel"
          >
            ✕
          </button>
        </div>

        <div className="px-5 pt-2 pb-1 flex items-center gap-2 border-b border-white/10">
          <button
            type="button"
            onClick={() => setActiveTab("memory")}
            className={`px-3 py-1.5 rounded-full text-xs font-medium transition-all ${
              activeTab === "memory"
                ? "bg-gold text-ink"
                : "text-parchment/65 hover:text-parchment bg-white/5"
            }`}
          >
            ◇ Summary &amp; Pins ({pins.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("lore")}
            className={`px-3 py-1.5 rounded-full text-xs font-medium transition-all ${
              activeTab === "lore"
                ? "bg-gold text-ink"
                : "text-parchment/65 hover:text-parchment bg-white/5"
            }`}
          >
            📚 Lorebook / World Info ({loreEntries.length})
          </button>
        </div>

        {(loadError || notice) && (
          <div className="rp-memory-alerts">
            {loadError && (
              <p role="alert" className="rp-memory-alert">
                {loadError}
              </p>
            )}
            {notice && (
              <p role="status" className="rp-memory-notice">
                ✓ {notice}
              </p>
            )}
          </div>
        )}

        <div className="rp-memory-body">
          {activeTab === "lore" ? (
            <section className="rp-memory-section space-y-4" aria-label="World Info Lorebook">
              <div>
                <h3 className="text-sm font-medium text-parchment">Keyword-triggered World Info</h3>
                <p className="rp-memory-hint">
                  Entries only enter context when their trigger keywords appear in chat (or when marked Always Active), keeping memory deep without wasting tokens.
                </p>
              </div>

              {loreError && (
                <p role="alert" className="text-xs text-rose bg-rose/10 border border-rose/30 rounded-lg px-3 py-2">
                  {loreError}
                </p>
              )}

              <form onSubmit={onAddLore} className="rounded-xl border border-white/10 bg-white/5 p-3.5 space-y-2.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    required
                    maxLength={120}
                    value={newLoreTitle}
                    onChange={(e) => setNewLoreTitle(e.target.value)}
                    placeholder="Entry title (e.g., Lake House, Sister Maya, Secret Pact)"
                    className="rounded-lg bg-plum-deep/70 border border-white/15 px-3 py-2 text-xs text-parchment focus-ring"
                  />
                  <input
                    maxLength={500}
                    value={newLoreKeywords}
                    onChange={(e) => setNewLoreKeywords(e.target.value)}
                    placeholder="Trigger keywords (comma-separated: lake, cabin, maya)"
                    disabled={newLoreAlways}
                    className="rounded-lg bg-plum-deep/70 border border-white/15 px-3 py-2 text-xs text-parchment focus-ring disabled:opacity-50"
                  />
                </div>
                <textarea
                  required
                  rows={3}
                  maxLength={2000}
                  value={newLoreContent}
                  onChange={(e) => setNewLoreContent(e.target.value)}
                  placeholder="World fact, side character profile, location detail, or rule the AI should follow when triggered…"
                  className="w-full rounded-lg bg-plum-deep/70 border border-white/15 px-3 py-2 text-xs text-parchment focus-ring"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-3 text-xs text-parchment/70">
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newLoreAlways}
                        onChange={(e) => setNewLoreAlways(e.target.checked)}
                      />
                      Always active
                    </label>
                    {conversationId && (
                      <select
                        value={newLoreScope}
                        onChange={(e) => setNewLoreScope(e.target.value as PinScope)}
                        className="rounded-lg bg-plum-deep/70 border border-white/15 px-2 py-1 text-xs text-parchment"
                      >
                        <option value="global">All stories</option>
                        <option value="story">This story only</option>
                      </select>
                    )}
                  </div>
                  <button
                    type="submit"
                    disabled={addingLore || !newLoreTitle.trim() || !newLoreContent.trim()}
                    className="px-4 py-1.5 rounded-full bg-gold text-ink text-xs font-medium hover:brightness-110 disabled:opacity-50"
                  >
                    {addingLore ? "Adding…" : "+ Add lore entry"}
                  </button>
                </div>
              </form>

              {loreLoading ? (
                <div className="space-y-2 py-2">
                  <div className="skeleton-text w-full" />
                  <div className="skeleton-text w-3/4" />
                </div>
              ) : loreEntries.length === 0 ? (
                <p className="text-xs text-parchment/50 py-4 text-center">
                  No lorebook entries yet. Add side characters, locations, shared secrets, or import a V2/V3 PNG Character Card with a built-in lorebook.
                </p>
              ) : (
                <ul className="space-y-2">
                  {loreEntries.map((entry) => (
                    <li
                      key={entry.id}
                      className={`rounded-xl border p-3 transition-all ${
                        entry.enabled
                          ? "border-white/10 bg-white/5"
                          : "border-white/5 bg-white/[0.02] opacity-55"
                      }`}
                    >
                      {editingLoreId === entry.id ? (
                        <div className="space-y-2">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <input
                              maxLength={120}
                              value={editLoreTitle}
                              onChange={(e) => setEditLoreTitle(e.target.value)}
                              placeholder="Entry title"
                              className="rounded-lg bg-plum-deep/70 border border-white/15 px-2.5 py-1.5 text-xs text-parchment focus-ring"
                            />
                            <input
                              maxLength={500}
                              value={editLoreKeywords}
                              onChange={(e) => setEditLoreKeywords(e.target.value)}
                              disabled={editLoreAlways}
                              placeholder="Keywords (comma-separated)"
                              className="rounded-lg bg-plum-deep/70 border border-white/15 px-2.5 py-1.5 text-xs text-parchment focus-ring disabled:opacity-50"
                            />
                          </div>
                          <textarea
                            rows={3}
                            maxLength={2000}
                            value={editLoreContent}
                            onChange={(e) => setEditLoreContent(e.target.value)}
                            className="w-full rounded-lg bg-plum-deep/70 border border-white/15 px-2.5 py-1.5 text-xs text-parchment focus-ring"
                          />
                          <div className="flex items-center justify-between gap-2">
                            <label className="flex items-center gap-1.5 text-xs text-parchment/70 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={editLoreAlways}
                                onChange={(e) => setEditLoreAlways(e.target.checked)}
                              />
                              Always active
                            </label>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                onClick={() => setEditingLoreId(null)}
                                className="text-xs px-3 py-1 rounded-full text-parchment/60 hover:text-parchment"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => void saveEditLore(entry.id)}
                                disabled={busyLoreId === entry.id || !editLoreTitle.trim() || !editLoreContent.trim()}
                                className="text-xs px-3.5 py-1 rounded-full bg-gold text-ink font-medium disabled:opacity-50"
                              >
                                {busyLoreId === entry.id ? "Saving…" : "Save"}
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-xs font-semibold text-parchment">{entry.title}</span>
                              {entry.alwaysActive ? (
                                <span className="text-[10px] px-2 py-0.5 rounded-full bg-gold/20 text-gold">Always active</span>
                              ) : (
                                <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/10 text-parchment/70">
                                  Keys: {entry.keywords || "none"}
                                </span>
                              )}
                              <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/5 text-parchment/50">
                                {entry.conversationId ? "This story" : "All stories"}
                              </span>
                            </div>
                            <p className="text-xs text-parchment/75 mt-1.5 whitespace-pre-wrap">{entry.content}</p>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => startEditLore(entry)}
                              disabled={busyLoreId === entry.id}
                              className="rp-story-icon"
                              title="Edit lore entry"
                            >
                              ✎
                            </button>
                            <button
                              type="button"
                              onClick={() => void onToggleLore(entry)}
                              disabled={busyLoreId === entry.id}
                              className="text-[11px] px-2 py-1 rounded-full border border-white/15 text-parchment/70 hover:border-gold/40"
                              title={entry.enabled ? "Pause entry" : "Enable entry"}
                            >
                              {entry.enabled ? "On" : "Off"}
                            </button>
                            <button
                              type="button"
                              onClick={() => void onDeleteLore(entry)}
                              disabled={busyLoreId === entry.id}
                              className="rp-story-icon rp-story-delete"
                              title="Delete lore entry"
                            >
                              🗑
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : loading ? (
            <div className="space-y-3 py-2" aria-label="Loading memory">
              <div className="skeleton-text w-full" />
              <div className="skeleton-text w-5/6" />
              <div className="skeleton-text w-2/3" />
              <div className="skeleton-text w-4/5" />
              <div className="skeleton-text w-1/2" />
            </div>
          ) : (
            <>
              <section className="rp-memory-section" aria-labelledby="memory-summary-label">
                <div className="rp-memory-section-head">
                  <div>
                    <h3 id="memory-summary-label">Running summary</h3>
                    <p className="rp-memory-hint">
                      {summarizedThrough > 0
                        ? `Covers your first ${coveredCount} of ${totalMessages} messages ${conversationId ? "in this story" : "here"}; the latest ${liveCount} stay live in full detail.`
                        : "Older moments are folded in here automatically in the background without delaying replies. You can also write or correct notes yourself."}
                    </p>
                  </div>
                  <span className="rp-memory-count" aria-hidden="true">
                    {summary.length} / 8000
                  </span>
                </div>
                {totalMessages > 0 && (
                  <div className="rp-memory-meter" aria-label="Memory coverage">
                    <span className="rp-memory-pill">
                      <strong>{coveredCount}</strong> summarized
                    </span>
                    <span className="rp-memory-pill rp-memory-pill-live">
                      <strong>{liveCount}</strong> live in context
                    </span>
                    <span className="rp-memory-pill">
                      <strong>{pins.length}</strong> pinned
                    </span>
                  </div>
                )}
                <textarea
                  aria-label="Conversation memory summary"
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  onKeyDown={onSummaryKeyDown}
                  rows={5}
                  maxLength={8000}
                  placeholder={`Nothing summarized yet. Add anything ${characterName} should always remember…`}
                  className="rp-memory-textarea"
                  disabled={busy}
                />
                {dirty && (
                  <p className="rp-memory-unsaved" role="status">
                    Unsaved summary changes. Use “Save summary” below (Ctrl/⌘ + Enter).
                  </p>
                )}
              </section>

              <section className="rp-memory-section" aria-labelledby="memory-pins-label">
                <div className="rp-memory-section-head">
                  <div>
                    <h3 id="memory-pins-label">Pinned memories</h3>
                    <p className="rp-memory-hint">
                      Pinned facts are always included in {characterName}&apos;s context — no matter how long the
                      story gets.
                    </p>
                  </div>
                  <span className="rp-memory-count">
                    {pins.length} / {MAX_MEMORY_PINS} pinned
                  </span>
                </div>

                <form onSubmit={addPin} className="rp-pin-form">
                  <label className="sr-only" htmlFor="new-pin-content">
                    New pinned memory
                  </label>
                  <textarea
                    id="new-pin-content"
                    value={newPinContent}
                    onChange={(e) => setNewPinContent(e.target.value)}
                    onKeyDown={onNewPinKeyDown}
                    rows={2}
                    maxLength={MAX_MEMORY_PIN_LENGTH}
                    placeholder={
                      pinLimitReached
                        ? `Reached the ${MAX_MEMORY_PINS}-pin limit. Remove or edit an existing pin to add more.`
                        : `Add a fact ${characterName} should never forget…`
                    }
                    disabled={addingPin || pinLimitReached}
                    className="rp-pin-input"
                  />
                  {newPinContent.length > 1200 && (
                    <p className="rp-memory-count text-right">{newPinContent.length} / {MAX_MEMORY_PIN_LENGTH}</p>
                  )}
                  <div className="rp-pin-form-row">
                    <label className="rp-pin-select-label">
                      <span>Type</span>
                      <select
                        value={newPinCategory}
                        onChange={(e) => setNewPinCategory(e.target.value)}
                        disabled={addingPin}
                        aria-label="New pin category"
                      >
                        {newPinOptions.map((cat) => (
                          <option key={cat} value={cat}>
                            {memoryCategoryLabel(cat)}
                          </option>
                        ))}
                      </select>
                    </label>
                    {conversationId && (
                      <div className="rp-scope-toggle" role="group" aria-label="Who should remember this pin?">
                        <button
                          type="button"
                          aria-pressed={newPinScope === "story"}
                          onClick={() => setNewPinScope("story")}
                          disabled={addingPin}
                        >
                          This story
                        </button>
                        <button
                          type="button"
                          aria-pressed={newPinScope === "global"}
                          onClick={() => setNewPinScope("global")}
                          disabled={addingPin}
                        >
                          All stories
                        </button>
                      </div>
                    )}
                    <button
                      type="submit"
                      disabled={addingPin || pinLimitReached || !newPinContent.trim()}
                      className="rp-pin-add-btn"
                    >
                      {addingPin ? "Pinning…" : "＋ Pin"}
                    </button>
                  </div>
                </form>
                {pinError && (
                  <p role="alert" className="rp-memory-alert">
                    {pinError}
                  </p>
                )}

                {pins.length > 0 && (
                  <div className="rp-pin-tools">
                    <input
                      type="search"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search pinned memories…"
                      aria-label="Search pinned memories"
                      className="rp-pin-search"
                    />
                    {categoryFilters.length > 1 && (
                      <div className="rp-pin-filters" role="group" aria-label="Filter pins by category">
                        <button
                          type="button"
                          aria-pressed={categoryFilter === "all"}
                          onClick={() => setCategoryFilter("all")}
                        >
                          All
                        </button>
                        {categoryFilters.map((cat) => (
                          <button
                            key={cat}
                            type="button"
                            aria-pressed={categoryFilter === cat}
                            onClick={() => setCategoryFilter(cat)}
                          >
                            {memoryCategoryLabel(cat)}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {pins.length === 0 ? (
                  <div className="rp-pin-empty">
                    <span aria-hidden="true">📌</span>
                    <p>
                      <strong>No pinned memories yet.</strong> Pin a promise, a nickname, or a boundary —{" "}
                      {characterName} will carry it into every reply.
                    </p>
                  </div>
                ) : visiblePins.length === 0 ? (
                  <div className="rp-pin-empty">
                    <p>No pinned memories match your filter.</p>
                    <button
                      type="button"
                      className="rp-story-mini"
                      onClick={() => {
                        setSearch("");
                        setCategoryFilter("all");
                      }}
                    >
                      Clear filters
                    </button>
                  </div>
                ) : (
                  <ul className="rp-pin-list" aria-label="Pinned memories">
                    {visiblePins.map((pin) => {
                      const editing = editingPinId === pin.id;
                      const scope: PinScope =
                        conversationId && pin.conversationId === conversationId ? "story" : "global";
                      const savingThis = savingPinId === pin.id;
                      const deletingThis = deletingPinId === pin.id;
                      const previewLabel = pin.content.length > 48 ? `${pin.content.slice(0, 48)}…` : pin.content;
                      return (
                        <li key={pin.id} className={`rp-pin-card ${editing ? "rp-pin-card-editing" : ""}`}>
                          {editing ? (
                            <div className="rp-pin-edit">
                              <textarea
                                value={editPinContent}
                                onChange={(e) => setEditPinContent(e.target.value)}
                                onKeyDown={(e) => onEditPinKeyDown(e, pin)}
                                rows={3}
                                maxLength={MAX_MEMORY_PIN_LENGTH}
                                aria-label="Edit pinned memory"
                                disabled={savingThis}
                                className="rp-pin-input"
                              />
                              <div className="rp-pin-form-row">
                                <label className="rp-pin-select-label">
                                  <span>Type</span>
                                  <select
                                    value={editPinCategory}
                                    onChange={(e) => setEditPinCategory(e.target.value)}
                                    disabled={savingThis}
                                    aria-label="Pin category"
                                  >
                                    {editPinOptions.map((cat) => (
                                      <option key={cat} value={cat}>
                                        {memoryCategoryLabel(cat)}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                {conversationId && (
                                  <div className="rp-scope-toggle" role="group" aria-label="Pin scope">
                                    <button
                                      type="button"
                                      aria-pressed={editPinScope === "story"}
                                      onClick={() => setEditPinScope("story")}
                                      disabled={savingThis}
                                    >
                                      This story
                                    </button>
                                    <button
                                      type="button"
                                      aria-pressed={editPinScope === "global"}
                                      onClick={() => setEditPinScope("global")}
                                      disabled={savingThis}
                                    >
                                      All stories
                                    </button>
                                  </div>
                                )}
                                <div className="rp-pin-card-actions">
                                  <button
                                    type="button"
                                    onClick={cancelEditPin}
                                    disabled={savingThis}
                                    className="rp-story-mini"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => savePin(pin)}
                                    disabled={savingThis || !editPinContent.trim()}
                                    className="rp-story-mini rp-story-save"
                                  >
                                    {savingThis ? "Saving…" : "Save"}
                                  </button>
                                </div>
                              </div>
                            </div>
                          ) : (
                            <>
                              <div className="rp-pin-card-top">
                                <span className="rp-pin-tag">{memoryCategoryLabel(pin.category)}</span>
                                <span className={`rp-pin-scope ${scope === "global" ? "rp-pin-scope-global" : ""}`}>
                                  {scope === "global" ? "All stories" : "This story"}
                                </span>
                                <div className="rp-pin-card-actions">
                                  <button
                                    type="button"
                                    onClick={() => startEditPin(pin)}
                                    disabled={Boolean(savingPinId) || Boolean(deletingPinId)}
                                    className="rp-story-icon"
                                    aria-label={`Edit pinned memory: ${previewLabel}`}
                                    title="Edit pin"
                                  >
                                    ✎
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => deletePin(pin)}
                                    disabled={deletingThis || Boolean(savingPinId)}
                                    className="rp-story-icon rp-story-delete"
                                    aria-label={`Delete pinned memory: ${previewLabel}`}
                                    title="Remove pin"
                                  >
                                    {deletingThis ? "…" : "🗑"}
                                  </button>
                                </div>
                              </div>
                              <p className="rp-pin-content">{pin.content}</p>
                            </>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </>
          )}
        </div>

        <div className="rp-memory-actions">
          {activeTab === "memory" ? (
            <>
              <button
                type="button"
                onClick={() => setConfirmForgetOpen(true)}
                disabled={loading || busy || !canForget}
                className="rp-memory-forget"
              >
                🗑 {conversationId ? "Forget this story's memory" : "Forget memory"}
              </button>
              <div className="rp-memory-footer-buttons">
                <button type="button" onClick={onClose} disabled={busy} className="rp-memory-close">
                  Close
                </button>
                <button
                  type="button"
                  onClick={saveSummary}
                  disabled={loading || busy || !dirty}
                  className="rp-memory-save"
                >
                  {savingSummary ? "Saving…" : dirty ? "Save summary" : "Saved ✓"}
                </button>
              </div>
            </>
          ) : (
            <div className="w-full flex items-center justify-between gap-2">
              <span className="text-xs text-parchment/50">Lore changes save immediately.</span>
              <button type="button" onClick={onClose} className="rp-memory-close">
                Done
              </button>
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmForgetOpen}
        title={
          conversationId
            ? `Forget this story's memory with ${characterName}?`
            : `Forget everything ${characterName} remembers?`
        }
        description={
          conversationId
            ? `This clears the running summary and deletes pinned memories that belong only to “${scopeTitle}”. Pins marked “All stories” and your recent unsummarized messages (including ${characterName}'s last reply) stay in view, and no messages are deleted.`
            : `This clears the running summary and deletes pinned memories for ${characterName}. Your recent unsummarized messages (including ${characterName}'s last reply) stay in view, and no messages are deleted.`
        }
        confirmLabel={forgetting ? "Forgetting…" : "Forget"}
        destructive
        onConfirm={forgetMemory}
        onCancel={() => {
          if (!forgetting) setConfirmForgetOpen(false);
        }}
      />
    </div>
  );
}
