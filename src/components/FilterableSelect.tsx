"use client";
/**
 * Combo com filtro ao digitar — TODAS as combos do Inspector (e do resto
 * do simulador) usam este componente, sem exceção (pedido do Chris: é
 * muito chato procurar manualmente). Abriu, já pode digitar: "gear"
 * mostra só os itens que contêm "gear" em qualquer parte do nome, sem
 * diferenciar maiúsculas/acentos. Setas navegam, Enter escolhe, Esc
 * fecha sem trocar a seleção atual.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { filterOptions, type FilterableOption } from "@/lib/filterableSelect";

export type { FilterableOption };

interface Props {
  value: string;
  onChange: (value: string) => void;
  options: FilterableOption[];
  className?: string;
  title?: string;
  ariaLabel?: string;
  placeholder?: string;
  searchPlaceholder?: string;
  disabled?: boolean;
  testId?: string;
}

export default function FilterableSelect({
  value, onChange, options, className, title, ariaLabel, placeholder,
  searchPlaceholder = "digite para filtrar…", disabled, testId,
}: Props) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [rect, setRect] = useState<{ left: number; top: number; width: number; up: boolean } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === value);
  const filtered = useMemo(() => filterOptions(options, term), [options, term]);

  const place = () => {
    const el = btnRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const width = Math.max(r.width, 220);
    const left = Math.max(4, Math.min(r.left, window.innerWidth - width - 4));
    const up = r.bottom + 280 > window.innerHeight && r.top > 280;
    setRect({ left, top: up ? r.top - 4 : r.bottom + 4, width, up });
  };

  const openWith = (initial = "") => {
    if (disabled) return;
    setTerm(initial);
    const idx = filterOptions(options, initial).findIndex((o) => o.value === value);
    setHighlight(idx >= 0 ? idx : 0);
    place();
    setOpen(true);
  };
  const close = () => { setOpen(false); setTerm(""); };
  const pick = (o: FilterableOption) => {
    if (o.disabled) return;
    onChange(o.value);
    close();
    btnRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    inputRef.current?.select();
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!btnRef.current?.contains(t) && !listRef.current?.contains(t)) close();
    };
    const onMove = () => place();
    document.addEventListener("mousedown", onDoc);
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-idx="${highlight}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [highlight, filtered]);

  const onInputKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setHighlight((h) => Math.min(filtered.length - 1, h + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setHighlight((h) => Math.max(0, h - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); const o = filtered[highlight]; if (o) pick(o); }
    else if (e.key === "Escape") { e.preventDefault(); close(); btnRef.current?.focus(); }
    else if (e.key === "Tab") close();
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        data-testid={testId}
        title={title}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? close() : openWith())}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") { e.preventDefault(); openWith(); }
          else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); openWith(e.key); }
        }}
        className={`${className ?? ""} flex items-center justify-between gap-1 text-left ${disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"}`}
      >
        <span className="min-w-0 flex-1 truncate">{selected?.label ?? placeholder ?? value ?? "—"}</span>
        <span aria-hidden className="shrink-0 text-[8px] opacity-70">▾</span>
      </button>
      {open && rect && (
        <div
          ref={listRef}
          role="listbox"
          aria-label={ariaLabel}
          className="fixed z-[9999] overflow-hidden rounded border border-sky-700 bg-slate-950 shadow-2xl shadow-black/70"
          style={{
            left: rect.left, width: rect.width,
            ...(rect.up ? { bottom: window.innerHeight - rect.top } : { top: rect.top }),
          }}
        >
          <input
            ref={inputRef}
            value={term}
            onChange={(e) => { setTerm(e.target.value); setHighlight(0); }}
            onKeyDown={onInputKey}
            placeholder={searchPlaceholder}
            aria-label="Filtrar itens"
            className="w-full border-b border-slate-800 bg-slate-900 px-2 py-1.5 text-[10px] text-slate-100 outline-none placeholder:text-slate-500 focus:border-sky-500"
          />
          <div className="max-h-56 overflow-y-auto py-0.5">
            {filtered.length === 0 && (
              <div className="px-2 py-1.5 text-[9px] text-amber-300">nenhum item com “{term}”</div>
            )}
            {filtered.map((o, i) => (
              <button
                key={`${o.value}-${i}`}
                type="button"
                role="option"
                aria-selected={o.value === value}
                data-idx={i}
                disabled={o.disabled}
                onMouseEnter={() => setHighlight(i)}
                onClick={() => pick(o)}
                className={`block w-full truncate px-2 py-1 text-left text-[10px] ${
                  i === highlight ? "bg-sky-800/70 text-white" : "text-slate-200"
                } ${o.value === value ? "font-bold text-sky-300" : ""} ${o.disabled ? "cursor-not-allowed opacity-40" : ""}`}
                title={o.label}
              >
                {o.value === value ? "✓ " : ""}{o.label}
              </button>
            ))}
          </div>
          <div className="border-t border-slate-800 px-2 py-0.5 font-mono text-[8px] text-slate-500">
            {filtered.length}/{options.length} · digite p/ filtrar · ↑↓ Enter · Esc fecha
          </div>
        </div>
      )}
    </>
  );
}
