"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { apiFetch } from "@/lib/api";
import ConfirmDialog from "@/components/ConfirmDialog";
import {
  relativeTimeLabel,
  type ChatConversation,
} from "@/lib/chatModel";

type StorySwitcherProps = {
  open: boolean;
  characterId: string;
  characterName: string;
  conversations: ChatConversation[];
  activeConversationId: string | null;
  disabled?: boolean;
  onClose: () => void;
  onSelect: (conversationId: string) => void;
  onCreated: (conversation: ChatConversation, conversations: ChatConversation[]) => void;
  onRenamed: (conversation: ChatConversation) => void;
  onDeleted: (deletedId: string, conversations: ChatConversation[]) => void;
};

/**
 * Story threads for one character. The backend has always kept separate
 * conversations (and a memory summary per conversation); this panel makes
 * them first-class: switch timelines, start a new one, rename it, or delete
 * one without touching any other story.
 */
export default function StorySwitcher({
  open,
  characterId,
  characterName,
  conversations,
  activeConversationId,
  disabled = false,
  onClose,
  onSelect,
  onCreated,
  onRenamed,
  onDeleted,
}: StorySwitcherProps) {
  const [newTitle, setNewTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ChatConversation | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  const newTitleRef = useRef<HTMLInputElement>(null);
  const editInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setNewTitle("");
    setEditingId(null);
    setEditTitle("");
    setBusyId(null);
    setDeleteTarget(null);
    setError("");
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (deleteTarget) return; // ConfirmDialog owns Escape while confirming.
      if (editingId) {
        setEditingId(null);
        setEditTitle("");
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, deleteTarget, editingId, onClose]);

  useEffect(() => {
    if (!open || editingId !== null) return;
    const timer = window.setTimeout(() => newTitleRef.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [open, editingId]);

  useEffect(() => {
    if (editingId === null) return;
    editInputRef.current?.focus();
    editInputRef.current?.select();
  }, [editingId]);

  if (!open) return null;

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (creating || disabled) return;
    setCreating(true);
    setError("");
    try {
      const res = await apiFetch(`/api/chat/${characterId}/conversations`, {
        method: "POST",
        body: JSON.stringify({ title: newTitle.trim() || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.conversation) {
        setError(data.error || "Couldn't start a new story. Please try again.");
        return;
      }
      const list = Array.isArray(data.conversations) ? data.conversations : conversations;
      onCreated(data.conversation, list);
      onClose();
    } catch {
      setError("Couldn't reach the server.");
    } finally {
      setCreating(false);
    }
  }

  function startRename(conversation: ChatConversation) {
    if (disabled || busyId) return;
    setError("");
    setEditingId(conversation.id);
    setEditTitle(conversation.title || "New story");
  }

  async function saveRename(conversation: ChatConversation) {
    const title = editTitle.trim();
    if (!title) {
      setError("A story needs a title.");
      return;
    }
    if (title === conversation.title) {
      setEditingId(null);
      setEditTitle("");
      return;
    }
    setBusyId(conversation.id);
    setError("");
    try {
      const res = await apiFetch(`/api/chat/${characterId}/conversations/${conversation.id}`, {
        method: "PATCH",
        body: JSON.stringify({ title }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Couldn't rename this story.");
        return;
      }
      onRenamed(data.conversation ?? { ...conversation, title });
      setEditingId(null);
      setEditTitle("");
    } catch {
      setError("Couldn't reach the server.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete() {
    if (!deleteTarget || deleting) return;
    const target = deleteTarget;
    setDeleting(true);
    setBusyId(target.id);
    setError("");
    try {
      const res = await apiFetch(`/api/chat/${characterId}/conversations/${target.id}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Couldn't delete this story.");
        setDeleteTarget(null);
        return;
      }
      const list = Array.isArray(data.conversations) ? data.conversations : conversations.filter((c) => c.id !== target.id);
      setDeleteTarget(null);
      onDeleted(target.id, list);
    } catch {
      setError("Couldn't reach the server.");
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
      setBusyId(null);
    }
  }

  return (
    <div
      className="rp-modal-overlay fixed inset-0 z-40 flex items-center justify-center bg-ink/70 px-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="story-switcher-title"
        className="rp-story-panel glass-panel w-full max-w-xl rounded-2xl p-5 sm:p-6 shadow-2xl max-h-[85vh] flex flex-col message-slide-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 mb-1">
          <div className="min-w-0">
            <p className="rp-eyebrow">PARALLEL TIMELINES</p>
            <h2 id="story-switcher-title" className="font-display text-xl gradient-text">
              Stories with {characterName}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rp-icon-button shrink-0 min-w-[40px] min-h-[40px]"
            aria-label="Close story switcher"
          >
            ✕
          </button>
        </div>
        <p className="text-xs text-parchment/45 leading-relaxed mb-4">
          Each story keeps its own messages, memory summary, and pinned facts. Start a fresh timeline
          whenever you want a different beginning.
        </p>

        <form onSubmit={handleCreate} className="rp-story-new">
          <input
            ref={newTitleRef}
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            maxLength={120}
            placeholder="Name a new story (optional)"
            aria-label="New story title"
            disabled={creating || disabled}
          />
          <button
            type="submit"
            disabled={creating || disabled}
            className="rp-button rp-button-small shrink-0"
          >
            {creating ? "Starting…" : "＋ New story"}
          </button>
        </form>

        {disabled && (
          <p className="text-[11px] text-gold/80 mb-2" role="status">
            Stop the current reply before switching stories.
          </p>
        )}
        {error && (
          <p role="alert" className="mb-3 text-xs text-rose bg-rose/10 border border-rose/30 rounded-lg px-3 py-2">
            {error}
          </p>
        )}

        <div className="rp-story-list flex-1 min-h-0 overflow-y-auto mt-3" role="list" aria-label="Your stories">
          {conversations.length === 0 && (
            <p className="text-sm text-parchment/45 text-center py-8">
              No stories yet. Start one above.
            </p>
          )}
          {conversations.map((conversation) => {
            const active = conversation.id === activeConversationId;
            const editing = editingId === conversation.id;
            const busy = busyId === conversation.id;
            const updated = relativeTimeLabel(conversation.updatedAt ?? conversation.createdAt);
            const hasMemory = Boolean(conversation.memorySummary?.trim()) || (conversation.summarizedThrough ?? 0) > 0;
            return (
              <div
                key={conversation.id}
                role="listitem"
                className={`rp-story-row ${active ? "rp-story-row-active" : ""}`}
              >
                <div className="min-w-0 flex-1">
                  {editing ? (
                    <div className="rp-story-rename">
                      <input
                        ref={editInputRef}
                        value={editTitle}
                        onChange={(e) => setEditTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            saveRename(conversation);
                          } else if (e.key === "Escape") {
                            e.stopPropagation();
                            setEditingId(null);
                            setEditTitle("");
                          }
                        }}
                        maxLength={120}
                        aria-label={`Rename ${conversation.title || "story"}`}
                        disabled={busy}
                      />
                      <button type="button" onClick={() => saveRename(conversation)} disabled={busy} className="rp-story-mini rp-story-save">
                        {busy ? "Saving…" : "Save"}
                      </button>
                      <button
                        type="button"
                        onClick={() => { setEditingId(null); setEditTitle(""); }}
                        disabled={busy}
                        className="rp-story-mini"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        if (active || disabled) return;
                        onSelect(conversation.id);
                        onClose();
                      }}
                      disabled={disabled && !active}
                      className="rp-story-open text-left w-full"
                      aria-current={active ? "true" : undefined}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <span className="truncate font-medium text-parchment/90">
                          {conversation.title || "New story"}
                        </span>
                        {active && <span className="rp-story-now">Reading now</span>}
                      </span>
                      <span className="rp-story-meta">
                        {updated && <span>Updated {updated}</span>}
                        {hasMemory && <span>· Memory saved</span>}
                        {!updated && !hasMemory && <span>Empty story</span>}
                      </span>
                    </button>
                  )}
                </div>

                {!editing && (
                  <div className="flex items-center gap-1 shrink-0">
                    {!active && (
                      <button
                        type="button"
                        onClick={() => { if (!disabled) { onSelect(conversation.id); onClose(); } }}
                        disabled={disabled || busy}
                        className="rp-story-mini rp-story-open-btn"
                      >
                        Open
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => startRename(conversation)}
                      disabled={disabled || Boolean(busyId)}
                      className="rp-story-icon"
                      aria-label={`Rename ${conversation.title || "story"}`}
                      title="Rename story"
                    >
                      ✎
                    </button>
                    <button
                      type="button"
                      onClick={() => { setError(""); setDeleteTarget(conversation); }}
                      disabled={disabled || Boolean(busyId) || conversations.length <= 1}
                      className="rp-story-icon rp-story-delete"
                      aria-label={`Delete ${conversation.title || "story"}`}
                      title={conversations.length <= 1 ? "Keep at least one story. Clear it instead." : "Delete story"}
                    >
                      🗑
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <p className="text-[10px] text-parchment/30 mt-3">
          Tip: only one story? Use “Clear conversation” in the chat menu to reset it without changing its name.
        </p>
      </div>

      <ConfirmDialog
        open={deleteTarget !== null}
        title={`Delete "${deleteTarget?.title || "this story"}"?`}
        description="This permanently deletes every message and pinned fact stored inside this story. Your other stories and the character itself stay untouched. This can't be undone."
        confirmLabel={deleting ? "Deleting…" : "Delete story"}
        destructive
        onConfirm={handleDelete}
        onCancel={() => { if (!deleting) setDeleteTarget(null); }}
      />
    </div>
  );
}
