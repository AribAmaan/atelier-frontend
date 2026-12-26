"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { apiFetch } from "@/lib/api";

export type SavedPersona = {
  id: string;
  name: string;
  gender: string | null;
  pronouns: string | null;
  details: string;
  isDefault: boolean;
};

type Props = {
  open: boolean;
  activePersonaId: string | null;
  onSelect: (persona: SavedPersona | null) => void;
  onUpdated?: (persona: SavedPersona) => void;
  onClose: () => void;
};

/**
 * Server-synced Multi-Persona Manager. Lets users maintain reusable personas
 * (name, pronouns, role/details) and bind any persona to the current story
 * across devices — matching JanitorAI, Character.AI, and SillyTavern.
 */
export default function PersonaPickerModal({ open, activePersonaId, onSelect, onUpdated, onClose }: Props) {
  const [personas, setPersonas] = useState<SavedPersona[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [gender, setGender] = useState("");
  const [pronouns, setPronouns] = useState("");
  const [details, setDetails] = useState("");
  const [isDefault, setIsDefault] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [defaultingId, setDefaultingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch("/api/auth/personas");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Couldn't load personas.");
        return;
      }
      setPersonas(Array.isArray(data.personas) ? (data.personas as SavedPersona[]) : []);
    } catch {
      setError("Couldn't reach the server.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setCreating(false);
    setEditingId(null);
    setName("");
    setGender("");
    setPronouns("");
    setDetails("");
    setIsDefault(false);
    setError("");
    void load();
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  function startNewPersona() {
    setEditingId(null);
    setName("");
    setGender("");
    setPronouns("");
    setDetails("");
    setIsDefault(false);
    setCreating(true);
    setError("");
  }

  function startEditPersona(p: SavedPersona) {
    setEditingId(p.id);
    setName(p.name);
    setGender(p.gender ?? "");
    setPronouns(p.pronouns ?? "");
    setDetails(p.details ?? "");
    setIsDefault(p.isDefault);
    setCreating(true);
    setError("");
  }

  function closeForm() {
    setCreating(false);
    setEditingId(null);
    setName("");
    setGender("");
    setPronouns("");
    setDetails("");
    setIsDefault(false);
  }

  async function onSubmitPersona(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || saving) return;
    setSaving(true);
    setError("");
    try {
      const payload = {
        name: name.trim(),
        gender: gender.trim() || null,
        pronouns: pronouns.trim() || null,
        details: details.trim(),
        isDefault,
      };
      if (editingId) {
        const res = await apiFetch(`/api/auth/personas/${editingId}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(data.error || "Couldn't update persona.");
          return;
        }
        const updated = data.persona as SavedPersona;
        setPersonas((prev) =>
          prev.map((p) => {
            if (p.id === updated.id) return updated;
            return updated.isDefault ? { ...p, isDefault: false } : p;
          })
        );
        onUpdated?.(updated);
        closeForm();
      } else {
        const res = await apiFetch("/api/auth/personas", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(data.error || "Couldn't save persona.");
          return;
        }
        const created = data.persona as SavedPersona;
        setPersonas((prev) => [created, ...prev.map((p) => (created.isDefault ? { ...p, isDefault: false } : p))]);
        closeForm();
        onSelect(created);
      }
    } catch {
      setError("Couldn't reach the server.");
    } finally {
      setSaving(false);
    }
  }

  async function onSetDefault(p: SavedPersona) {
    if (defaultingId || p.isDefault) return;
    setDefaultingId(p.id);
    setError("");
    try {
      const res = await apiFetch(`/api/auth/personas/${p.id}`, {
        method: "PATCH",
        body: JSON.stringify({ isDefault: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Couldn't update default persona.");
        return;
      }
      const updated = data.persona as SavedPersona;
      setPersonas((prev) => prev.map((item) => (item.id === updated.id ? updated : { ...item, isDefault: false })));
      onUpdated?.(updated);
    } catch {
      setError("Couldn't reach the server.");
    } finally {
      setDefaultingId(null);
    }
  }

  async function onDelete(id: string) {
    if (deletingId) return;
    setDeletingId(id);
    setError("");
    try {
      const res = await apiFetch(`/api/auth/personas/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "Couldn't delete persona.");
        return;
      }
      if (editingId === id) closeForm();
      if (activePersonaId === id) onSelect(null);
      await load();
    } catch {
      setError("Couldn't reach the server.");
    } finally {
      setDeletingId(null);
    }
  }

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm px-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="persona-modal-title"
        className="glass-panel w-full max-w-lg rounded-2xl border border-white/10 p-5 shadow-2xl max-h-[85vh] flex flex-col"
      >
        <div className="flex items-start justify-between gap-3 mb-3">
          <div>
            <p className="rp-eyebrow">MULTI-PERSONA</p>
            <h2 id="persona-modal-title" className="font-display text-xl gradient-text">
              Who are you in this story?
            </h2>
            <p className="text-xs text-parchment/55 mt-0.5">
              Synced across devices. Switch personas anytime per story.
            </p>
          </div>
          <button type="button" onClick={onClose} className="rp-icon-button" aria-label="Close personas">
            ✕
          </button>
        </div>

        {error && (
          <p role="alert" className="mb-3 text-xs text-rose bg-rose/10 border border-rose/30 rounded-lg px-3 py-2">
            {error}
          </p>
        )}

        <div className="flex-1 overflow-y-auto space-y-2.5 pr-1">
          <button
            type="button"
            onClick={() => {
              onSelect(null);
              onClose();
            }}
            className={`w-full text-left rounded-xl p-3 border transition-all ${
              !activePersonaId
                ? "border-gold/50 bg-gold/10"
                : "border-white/10 bg-white/5 hover:border-white/25"
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-parchment">Account default persona</span>
              {!activePersonaId && <span className="text-[11px] text-gold font-medium">Active</span>}
            </div>
            <p className="text-xs text-parchment/55 mt-0.5">Uses your profile persona from Account settings.</p>
          </button>

          {loading ? (
            <div className="space-y-2 py-2">
              <div className="skeleton-text w-full" />
              <div className="skeleton-text w-4/5" />
            </div>
          ) : (
            personas.map((p) => {
              const active = activePersonaId === p.id;
              return (
                <div
                  key={p.id}
                  className={`rounded-xl p-3 border transition-all flex items-start justify-between gap-3 ${
                    active
                      ? "border-gold/50 bg-gold/10"
                      : "border-white/10 bg-white/5 hover:border-white/25"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelect(p);
                      onClose();
                    }}
                    className="flex-1 text-left min-w-0"
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-medium text-parchment truncate">{p.name}</span>
                      {p.pronouns && (
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/10 text-parchment/70">
                          {p.pronouns}
                        </span>
                      )}
                      {p.isDefault && (
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-gold/20 text-gold">Default</span>
                      )}
                      {active && <span className="text-[11px] text-gold font-medium">Active</span>}
                    </div>
                    {p.details && (
                      <p className="text-xs text-parchment/60 mt-1 line-clamp-2">{p.details}</p>
                    )}
                  </button>
                  <div className="flex items-center gap-1 shrink-0">
                    {!p.isDefault && (
                      <button
                        type="button"
                        onClick={() => void onSetDefault(p)}
                        disabled={defaultingId === p.id}
                        className="rp-story-icon"
                        title="Make default persona"
                        aria-label={`Set ${p.name} as default persona`}
                      >
                        {defaultingId === p.id ? "…" : "☆"}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => startEditPersona(p)}
                      className="rp-story-icon"
                      title="Edit persona"
                      aria-label={`Edit persona ${p.name}`}
                    >
                      ✎
                    </button>
                    <button
                      type="button"
                      onClick={() => void onDelete(p.id)}
                      disabled={deletingId === p.id}
                      className="rp-story-icon rp-story-delete"
                      title="Delete persona"
                      aria-label={`Delete persona ${p.name}`}
                    >
                      {deletingId === p.id ? "…" : "🗑"}
                    </button>
                  </div>
                </div>
              );
            })
          )}

          {creating && (
            <form onSubmit={onSubmitPersona} className="rounded-xl border border-gold/30 bg-plum-deep/60 p-3.5 space-y-2.5">
              <p className="text-xs font-medium text-gold">{editingId ? "Edit persona" : "New persona"}</p>
              <input
                required
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Name (e.g., Amaan, Kael, Detective Riya)"
                className="w-full rounded-lg bg-surface-raised border border-white/15 px-3 py-2 text-sm text-parchment focus-ring"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  maxLength={60}
                  value={gender}
                  onChange={(e) => setGender(e.target.value)}
                  placeholder="Gender (optional)"
                  className="rounded-lg bg-surface-raised border border-white/15 px-3 py-1.5 text-xs text-parchment focus-ring"
                />
                <input
                  maxLength={60}
                  value={pronouns}
                  onChange={(e) => setPronouns(e.target.value)}
                  placeholder="Pronouns (e.g., he/him)"
                  className="rounded-lg bg-surface-raised border border-white/15 px-3 py-1.5 text-xs text-parchment focus-ring"
                />
              </div>
              <textarea
                rows={3}
                maxLength={2000}
                value={details}
                onChange={(e) => setDetails(e.target.value)}
                placeholder="Appearance, vibe, backstory, or relationship to the character…"
                className="w-full rounded-lg bg-surface-raised border border-white/15 px-3 py-2 text-xs text-parchment focus-ring"
              />
              <label className="flex items-center gap-2 text-xs text-parchment/70">
                <input
                  type="checkbox"
                  checked={isDefault}
                  onChange={(e) => setIsDefault(e.target.checked)}
                />
                Make my default persona for new stories
              </label>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={closeForm}
                  className="px-3 py-1.5 rounded-full text-xs text-parchment/60 hover:text-parchment"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving || !name.trim()}
                  className="px-4 py-1.5 rounded-full bg-gold text-ink text-xs font-medium hover:brightness-110 disabled:opacity-50"
                >
                  {saving ? "Saving…" : editingId ? "Save changes" : "Save & use"}
                </button>
              </div>
            </form>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 pt-3 mt-3 border-t border-white/10">
          <button
            type="button"
            onClick={() => (creating ? closeForm() : startNewPersona())}
            className="text-xs px-3.5 py-1.5 rounded-full border border-gold/40 bg-gold/10 text-gold hover:bg-gold/20 focus-ring"
          >
            {creating ? "Hide form" : "+ Create new persona"}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="text-xs px-4 py-1.5 rounded-full border border-white/15 text-parchment/75 hover:border-white/30"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
