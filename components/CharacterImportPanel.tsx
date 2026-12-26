"use client";

import { useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import {
  IMPORT_FORMAT_EXAMPLE,
  previewCharacterImport,
  type CharacterImportEntry,
  type CharacterImportPreview,
} from "@/lib/characterImport";
import { extractCharacterJsonFromPng } from "@/lib/characterCardV2";

type Props = {
  onImported: () => void;
};

export default function CharacterImportPanel({ onImported }: Props) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<CharacterImportPreview | null>(null);
  const [parseError, setParseError] = useState("");
  const [importError, setImportError] = useState("");
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<{ imported: number; failed: number; avatarUploaded?: boolean } | null>(null);
  const [pngCardFile, setPngCardFile] = useState<File | null>(null);

  function onParse() {
    setParseError("");
    setImportError("");
    setImportResult(null);
    try {
      setPreview(previewCharacterImport(text));
    } catch (err) {
      setPreview(null);
      setParseError(err instanceof Error ? err.message : "Couldn't parse that file.");
    }
  }

  async function onFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setParseError("");
    setImportError("");
    setImportResult(null);
    setPngCardFile(null);
    try {
      const isPng = file.type === "image/png" || file.name.toLowerCase().endsWith(".png");
      if (isPng) {
        const buffer = await file.arrayBuffer();
        const extracted = extractCharacterJsonFromPng(buffer);
        if (!extracted) {
          setPreview(null);
          setParseError("That PNG doesn't contain embedded Character Card V2/V3 metadata (chara / ccv3 chunk).");
          return;
        }
        const jsonText = JSON.stringify(extracted, null, 2);
        setText(jsonText);
        setPreview(previewCharacterImport(jsonText));
        setPngCardFile(file);
        return;
      }
      const contents = await file.text();
      setText(contents);
      setPreview(previewCharacterImport(contents));
    } catch (err) {
      setPreview(null);
      setParseError(err instanceof Error ? err.message : "Couldn't read that file.");
    } finally {
      e.target.value = "";
    }
  }

  async function onImport() {
    if (!preview || preview.valid.length === 0 || importing) return;
    setImportError("");
    setImportResult(null);
    setImporting(true);
    try {
      const res = await apiFetch("/api/characters/import", {
        method: "POST",
        body: JSON.stringify({ characters: preview.valid }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setImportError(data.error || "Import failed.");
        return;
      }
      const failed = Array.isArray(data.errors) ? data.errors.length : 0;
      let avatarUploaded = false;
      // If the user uploaded a V2/V3 PNG Character Card, attach the card's
      // portrait automatically as the new character's avatar!
      const firstId = Array.isArray(data.characters) ? data.characters[0]?.id : undefined;
      if (pngCardFile && firstId) {
        try {
          const fd = new FormData();
          fd.append("avatar", pngCardFile);
          const upRes = await apiFetch(`/api/characters/${firstId}/avatar`, {
            method: "POST",
            body: fd,
          });
          if (upRes.ok) avatarUploaded = true;
        } catch {
          // Non-fatal: character imported cleanly even if avatar upload fails.
        }
      }
      setImportResult({ imported: data.imported ?? 0, failed, avatarUploaded });
      if ((data.imported ?? 0) > 0) {
        onImported();
        if (failed === 0) {
          setText("");
          setPreview(null);
          setPngCardFile(null);
        }
      }
    } catch {
      setImportError("Couldn't reach the server. Please try again.");
    } finally {
      setImporting(false);
    }
  }

  function loadExample() {
    setText(IMPORT_FORMAT_EXAMPLE);
    setPreview(null);
    setParseError("");
    setImportError("");
    setImportResult(null);
    setPngCardFile(null);
  }

  return (
    <div className="stitched rounded-2xl bg-plum/60 p-6 mb-8 max-w-2xl">
      <div className="flex items-start justify-between gap-4 mb-2">
        <div>
          <p className="font-display text-lg">Import characters &amp; V2/V3 PNG cards</p>
          <p className="text-sm text-parchment/60 mt-1">
            Upload a <code className="text-parchment/80">.png</code> Character Card (Chub.ai / JanitorAI / SillyTavern V2/V3 — imports portrait, alternate greetings &amp; lorebook!) or paste <code className="text-parchment/80">.json</code>.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="text-sm border border-parchment/30 px-4 py-1.5 rounded-full hover:border-gold focus-ring shrink-0"
        >
          {open ? "Hide" : "Open"}
        </button>
      </div>

      {open && (
        <div className="mt-4 space-y-4">
          <textarea
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setPreview(null);
              setParseError("");
              setImportResult(null);
              setPngCardFile(null);
            }}
            rows={8}
            placeholder={'Paste a JSON array of characters, or the contents of an export file…'}
            className="w-full rounded-lg bg-plum-deep border border-parchment/20 px-3 py-2 text-sm font-mono focus-ring"
          />

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onParse}
              disabled={!text.trim()}
              className="text-sm border border-parchment/30 px-4 py-1.5 rounded-full hover:border-gold focus-ring disabled:opacity-50"
            >
              Preview
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="text-sm border border-gold/40 bg-gold/10 text-gold px-4 py-1.5 rounded-full hover:bg-gold/20 focus-ring"
            >
              Upload PNG card / JSON
            </button>
            <button
              type="button"
              onClick={loadExample}
              className="text-sm text-parchment/60 hover:text-gold focus-ring rounded px-2"
            >
              Load example format
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".png,.json,.txt,.ts,.js,image/png,application/json,text/plain"
              className="hidden"
              onChange={onFileChange}
            />
          </div>

          {parseError && (
            <p className="text-sm text-rose bg-rose/10 border border-rose/30 rounded px-3 py-2">{parseError}</p>
          )}

          {preview && (
            <div className="rounded-lg border border-parchment/15 bg-plum-deep/40 p-4">
              <p className="text-sm text-parchment/80 mb-2">
                Ready to import: <span className="text-gold">{preview.valid.length}</span>
                {preview.errors.length > 0 && (
                  <>
                    {" "}
                    · Skipped: <span className="text-rose">{preview.errors.length}</span>
                  </>
                )}
              </p>

              {preview.valid.length > 0 && (
                <ul className="text-xs text-parchment/60 max-h-32 overflow-y-auto space-y-1 mb-3">
                  {preview.valid.map((c: CharacterImportEntry, idx: number) => (
                    <li key={`${c.name}-${idx}`}>
                      {c.avatarEmoji} {c.name}
                      {c.isExplicit ? " · 18+" : ""}
                      {c.alternateGreetings?.length ? ` · +${c.alternateGreetings.length} greetings` : ""}
                      {c.loreEntries?.length ? ` · ${c.loreEntries.length} lorebook entries` : ""}
                      {pngCardFile ? " · PNG portrait attached" : ""}
                    </li>
                  ))}
                </ul>
              )}

              {preview.errors.length > 0 && (
                <ul className="text-xs text-rose/90 max-h-24 overflow-y-auto space-y-1 mb-3">
                  {preview.errors.map((e) => (
                    <li key={`${e.index}-${e.name}`}>
                      {e.error}
                    </li>
                  ))}
                </ul>
              )}

              <button
                type="button"
                onClick={onImport}
                disabled={importing || preview.valid.length === 0}
                className="bg-gold text-ink px-5 py-2 rounded-full text-sm font-medium hover:brightness-110 focus-ring disabled:opacity-50"
              >
                {importing ? "Importing…" : `Import ${preview.valid.length} character${preview.valid.length === 1 ? "" : "s"}`}
              </button>
            </div>
          )}

          {importError && (
            <p className="text-sm text-rose bg-rose/10 border border-rose/30 rounded px-3 py-2">{importError}</p>
          )}

          {importResult && (
            <p className="text-sm text-gold bg-gold/10 border border-gold/30 rounded px-3 py-2">
              Imported {importResult.imported} character{importResult.imported === 1 ? "" : "s"}
              {importResult.avatarUploaded ? " with PNG card portrait" : ""}.
              {importResult.failed > 0 ? ` ${importResult.failed} failed on the server.` : ""}
            </p>
          )}

          <p className="text-xs text-parchment/40">
            Required fields per character: name, personality, backstory, greeting. Optional: tagline, avatarEmoji,
            accentColor, isExplicit, isPublic. Max 50 per import.
          </p>
        </div>
      )}
    </div>
  );
}
