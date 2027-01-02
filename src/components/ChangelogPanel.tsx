"use client";
// Log de atualizacoes do hangar: historico completo de versoes desde o
// inicio do projeto. Carregado sob demanda (dynamic import na page), entao
// os dados de src/lib/changelog.ts nao pesam no carregamento do hangar.
import { useMemo, useState } from "react";
import { History, Search, X } from "lucide-react";
import { CHANGELOG_ENTRIES } from "@/lib/changelog";
import { APP_VERSION } from "@/lib/buildInfo";

type Filter = "all" | "versioned" | "unversioned";

function fmtDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return d && m && y ? `${d}/${m}/${y}` : iso;
}

export default function ChangelogPanel({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [openSha, setOpenSha] = useState<string | null>(null);

  const versioned = useMemo(
    () => CHANGELOG_ENTRIES.filter((e) => e.version).length,
    [],
  );

  const entries = useMemo(() => {
    const q = query.trim().toLowerCase();
    return CHANGELOG_ENTRIES.filter((e) => {
      if (filter === "versioned" && !e.version) return false;
      if (filter === "unversioned" && e.version) return false;
      if (!q) return true;
      const hay = `${e.version ?? ""} ${e.date} ${fmtDate(e.date)} ${e.sha} ${e.title} ${e.detail}`.toLowerCase();
      return q.split(/\s+/).every((w) => hay.includes(w));
    });
  }, [query, filter]);

  const chip = (value: Filter, label: string) => (
    <button
      key={value}
      onClick={() => setFilter(value)}
      className={`rounded px-2 py-1 text-[10px] font-bold tracking-widest transition ${
        filter === value
          ? "bg-amber-400/20 text-amber-300 ring-1 ring-amber-400/50"
          : "bg-slate-900 text-slate-400 hover:text-slate-200"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-3 backdrop-blur-sm sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Log de atualizações"
    >
      <div
        className="flex max-h-[92vh] w-full max-w-3xl flex-col rounded-xl border border-slate-700 bg-slate-900 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-800 px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-display text-sm font-bold tracking-[0.2em] text-slate-100">
              <History size={15} className="shrink-0 text-amber-300" />
              LOG DE ATUALIZAÇÕES
            </div>
            <p className="mt-1 text-[10px] leading-4 text-slate-500">
              Histórico completo desde o início do projeto: {CHANGELOG_ENTRIES.length} registros,{" "}
              {versioned} com número de versão. A numeração semântica começou na v2.1.0
              (28/12/2026); antes disso os registros são os commits sem versão. Não há
              registro de v2.14.0 nos commits.
            </p>
          </div>
          <button
            onClick={onClose}
            title="Fechar"
            className="shrink-0 rounded p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 px-4 py-2.5">
          <label className="flex min-w-[180px] flex-1 items-center gap-2 rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5">
            <Search size={13} className="shrink-0 text-slate-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar versão, data ou palavra…"
              className="min-w-0 flex-1 bg-transparent text-[11px] text-slate-200 outline-none placeholder:text-slate-600"
            />
            {query && (
              <button onClick={() => setQuery("")} title="Limpar busca" className="shrink-0 text-slate-500 hover:text-slate-200">
                <X size={12} />
              </button>
            )}
          </label>
          {chip("all", "TODAS")}
          {chip("versioned", "SÓ VERSÕES")}
          {chip("unversioned", "SEM VERSÃO")}
          <span className="ml-auto font-mono text-[10px] text-slate-500">
            {entries.length} registro{entries.length === 1 ? "" : "s"}
          </span>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {entries.length === 0 ? (
            <p className="py-8 text-center text-[11px] text-slate-500">
              Nenhum registro encontrado para essa busca.
            </p>
          ) : (
            <ol className="space-y-2">
              {entries.map((e, i) => {
                const key = `${e.sha || e.version || "atual"}-${i}`;
                const isCurrent = e.version === APP_VERSION;
                const expanded = openSha === key;
                return (
                  <li
                    key={key}
                    className={`rounded-lg border px-3 py-2.5 ${
                      isCurrent
                        ? "border-amber-400/70 bg-amber-400/10"
                        : "border-slate-800 bg-slate-950/50"
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span
                        className={`font-display text-[12px] font-bold tracking-wide ${
                          e.version ? "text-amber-300" : "text-slate-500"
                        }`}
                      >
                        {e.version ? `v${e.version}` : "sem versão"}
                      </span>
                      {isCurrent && (
                        <span className="rounded bg-amber-400/25 px-1.5 py-0.5 text-[8px] font-black tracking-widest text-amber-200">
                          ATUAL
                        </span>
                      )}
                      <span className="font-mono text-[10px] text-slate-500">{fmtDate(e.date)}</span>
                      {e.sha && <span className="font-mono text-[10px] text-slate-600">{e.sha}</span>}
                    </div>
                    <p className="mt-1 text-[11px] leading-4 text-slate-300">{e.title}</p>
                    {e.detail && (
                      <>
                        <button
                          onClick={() => setOpenSha(expanded ? null : key)}
                          className="mt-1.5 text-[10px] font-bold tracking-widest text-sky-400 transition hover:text-sky-300"
                        >
                          {expanded ? "FECHAR DETALHES" : "VER DETALHES"}
                        </button>
                        {expanded && (
                          <p className="mt-1.5 whitespace-pre-wrap text-[11px] leading-4 text-slate-400">
                            {e.detail}
                          </p>
                        )}
                      </>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </div>
    </div>
  );
}
