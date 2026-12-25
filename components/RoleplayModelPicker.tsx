"use client";

/// <reference types="react" />
import { useEffect, useMemo, useState } from "react";
import {
  SPICE_LEVEL_LABELS,
  ROLEPLAY_STYLE_LABELS,
  SCENE_STEERS,
  type RoleplayPreferences,
  type RoleplayStyle,
  type SpiceLevel,
} from "@/lib/roleplayPreferences";
import {
  ROLEPLAY_ENGINES,
  applyEngine,
  activeEngineLabel,
  type RoleplayEngine,
  type RoleplayEngineId,
} from "@/lib/roleplayEngines";

type Props = {
  open: boolean;
  onClose: () => void;
  prefs: RoleplayPreferences;
  engineId: RoleplayEngineId;
  onApply: (prefs: RoleplayPreferences, engineId: RoleplayEngineId) => void;
  canSteerScene: boolean;
  onSteerScene: (directive: string) => void;
  steering: boolean;
};

const ENGINE_SPECS: Record<Exclude<RoleplayEngineId, "custom">, { length: string; memory: string }> = {
  strawberry: { length: "~50–70 words", memory: "18 recent msgs" },
  choco_hazelnut: { length: "~105–130 words", memory: "31 recent msgs + deep recall" },
};

function EngineCard({
  engine,
  selected,
  onSelect,
}: {
  engine: RoleplayEngine;
  selected: boolean;
  onSelect: () => void;
}) {
  const specs = ENGINE_SPECS[engine.id];
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={`engine-card flex items-start gap-3 w-full text-left rounded-2xl border px-3.5 py-3 transition-all duration-200 focus-ring ${
        selected
          ? "engine-card-selected border-gold/40 bg-plum-deep/85 shadow-lg shadow-gold/10"
          : "border-parchment/12 bg-plum/45 hover:border-parchment/25 hover:bg-plum/70"
      }`}
    >
      <span
        className="engine-avatar shrink-0 w-11 h-11 rounded-full flex items-center justify-center text-xl mt-0.5"
        style={{ background: "linear-gradient(145deg, rgba(201,162,39,0.16), rgba(181,101,122,0.22))" }}
      >
        {engine.emoji}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 flex-wrap">
          <span className="font-medium text-parchment">{engine.name}</span>
          <span className="engine-badge inline-flex items-center gap-0.5 text-[10px] font-medium px-2 py-0.5 rounded-full bg-violet-500/25 text-violet-100">
            {engine.outcomeLabel}
          </span>
          {engine.tag && (
            <span className="text-[10px] uppercase tracking-wide text-gold/80 font-medium">{engine.tag}</span>
          )}
          {selected && (
            <span className="ml-auto text-[10px] font-semibold text-gold uppercase tracking-wider">Active</span>
          )}
        </span>
        <span className="block text-xs text-parchment/60 leading-relaxed mt-1">{engine.description}</span>
        <span className="flex flex-wrap gap-1.5 mt-2">
          <span className="text-[10px] px-2 py-0.5 rounded-full border border-parchment/15 text-parchment/65 bg-white/[0.03]">
            {specs.length}
          </span>
          <span className="text-[10px] px-2 py-0.5 rounded-full border border-parchment/15 text-parchment/65 bg-white/[0.03]">
            {specs.memory}
          </span>
        </span>
      </span>
    </button>
  );
}

export default function RoleplayModelPicker({
  open,
  onClose,
  prefs,
  engineId,
  onApply,
  canSteerScene,
  onSteerScene,
  steering,
}: Props) {
  const [customExpanded, setCustomExpanded] = useState(engineId === "custom");

  useEffect(() => {
    if (open) setCustomExpanded(engineId === "custom");
  }, [open, engineId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const freeEngines = useMemo(() => ROLEPLAY_ENGINES.filter((e) => e.minTier === "free"), []);
  const premiumEngines = useMemo(() => ROLEPLAY_ENGINES.filter((e) => e.minTier !== "free"), []);

  if (!open) return null;

  function selectEngine(engine: RoleplayEngine) {
    const next = applyEngine(engine, prefs);
    onApply(next, engine.id);
    setCustomExpanded(false);
  }

  function applyCustomPatch(patch: Partial<RoleplayPreferences>) {
    const next: RoleplayPreferences = {
      ...prefs,
      explicitMode: true,
      ...patch,
      engineId: "custom",
    };
    onApply(next, "custom");
    setCustomExpanded(true);
  }

  return (
    <div className="rp-engine-overlay fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal aria-labelledby="engine-picker-title">
      <button
        type="button"
        className="absolute inset-0 bg-ink/70 backdrop-blur-[2px]"
        onClick={onClose}
        aria-label="Close engine picker"
      />
      <div className="relative w-full max-w-md h-full bg-plum-deep border-l border-parchment/10 shadow-2xl flex flex-col engine-sheet">
        <header className="shrink-0 px-5 pt-5 pb-3 border-b border-parchment/10">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 id="engine-picker-title" className="font-display text-lg">
                Choose your engine
              </h2>
              <p className="text-xs text-parchment/55 mt-1">
                Active: {activeEngineLabel(prefs, engineId)}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="text-parchment/60 hover:text-gold text-sm px-2.5 py-1.5 rounded-lg focus-ring"
            >
              Done
            </button>
          </div>
          <div className="mt-3 rounded-xl bg-gradient-to-r from-violet-500/10 to-gold/10 border border-violet-400/25 px-3 py-2.5 flex items-start gap-2 text-xs text-parchment/90">
            <span className="text-base leading-none">💎</span>
            <div>
              <p className="font-medium text-parchment mb-0.5">Both engines are free during early access</p>
              <p className="text-parchment/60 leading-relaxed">
                Strawberry keeps replies crisp and natural; Choco Hazelnut remembers further back and builds richer scenes.
              </p>
            </div>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 space-y-6">
          <section>
            <h3 className="text-xs font-medium text-parchment/45 uppercase tracking-wider mb-3">Free</h3>
            <div className="space-y-2.5">
              {freeEngines.map((engine) => (
                <EngineCard
                  key={engine.id}
                  engine={engine}
                  selected={engineId === engine.id}
                  onSelect={() => selectEngine(engine)}
                />
              ))}
            </div>
          </section>

          <section>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-xs font-medium text-parchment/45 uppercase tracking-wider">Premium</h3>
              <span className="text-[10px] text-rose/85 border border-rose/30 rounded-full px-2 py-0.5">Deep memory</span>
            </div>
            <div className="space-y-2.5">
              {premiumEngines.map((engine) => (
                <EngineCard
                  key={engine.id}
                  engine={engine}
                  selected={engineId === engine.id}
                  onSelect={() => selectEngine(engine)}
                />
              ))}
            </div>
          </section>

          <section>
            <button
              type="button"
              onClick={() => setCustomExpanded((v) => !v)}
              aria-expanded={customExpanded}
              className={`w-full flex items-center justify-between rounded-2xl border px-3.5 py-2.5 text-left transition-all focus-ring ${
                engineId === "custom"
                  ? "border-gold/40 bg-plum-deep/85 text-parchment"
                  : "border-parchment/12 bg-plum/35 text-parchment/75 hover:border-parchment/25"
              }`}
            >
              <span className="flex items-center gap-2.5">
                <span className="text-base">✦</span>
                <span>
                  <span className="block text-sm font-medium">Custom heat &amp; style</span>
                  <span className="block text-[11px] text-parchment/50">
                    Override preset engines with manual tone controls
                  </span>
                </span>
              </span>
              <span className="text-xs text-parchment/50">{customExpanded ? "Hide" : "Tune"}</span>
            </button>

            {customExpanded && (
              <div className="mt-2.5 rounded-2xl border border-parchment/12 bg-plum/30 p-3.5 space-y-3 animate-fade-in">
                <div>
                  <p className="text-[11px] text-parchment/50 mb-1.5 font-medium uppercase tracking-wider">Heat</p>
                  <div className="flex flex-wrap gap-1.5">
                    {(Object.keys(SPICE_LEVEL_LABELS) as SpiceLevel[]).map((level) => (
                      <button
                        key={level}
                        type="button"
                        onClick={() => applyCustomPatch({ spiceLevel: level })}
                        className={`text-xs rounded-full px-2.5 py-1 border focus-ring transition-all ${
                          engineId === "custom" && prefs.spiceLevel === level
                            ? "bg-rose/25 border-rose/60 text-parchment shadow-md shadow-rose/10"
                            : "border-parchment/15 text-parchment/60 hover:border-rose/35 hover:bg-rose/5"
                        }`}
                      >
                        {SPICE_LEVEL_LABELS[level]}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="text-[11px] text-parchment/50 mb-1.5 font-medium uppercase tracking-wider">Writing style</p>
                  <div className="flex flex-wrap gap-1.5">
                    {(Object.keys(ROLEPLAY_STYLE_LABELS) as RoleplayStyle[]).map((style) => (
                      <button
                        key={style}
                        type="button"
                        onClick={() => applyCustomPatch({ roleplayStyle: style })}
                        className={`text-xs rounded-full px-2.5 py-1 border focus-ring transition-all ${
                          engineId === "custom" && prefs.roleplayStyle === style
                            ? "bg-gold/15 border-gold/50 text-parchment shadow-md shadow-gold/10"
                            : "border-parchment/15 text-parchment/60 hover:border-gold/35 hover:bg-gold/5"
                        }`}
                      >
                        {ROLEPLAY_STYLE_LABELS[style]}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </section>

          {canSteerScene && (
            <section className="pb-4">
              <h3 className="text-xs font-medium text-parchment/45 uppercase tracking-wider mb-2">Steer next reply</h3>
              <div className="flex flex-wrap gap-2">
                {SCENE_STEERS.map(({ label, directive }) => (
                  <button
                    key={label}
                    type="button"
                    disabled={steering}
                    onClick={() => {
                      onSteerScene(directive);
                      onClose();
                    }}
                    className="text-xs rounded-full px-3 py-1.5 border border-parchment/15 text-parchment/70 hover:border-rose/40 hover:text-gold focus-ring disabled:opacity-40"
                  >
                    {label}
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
