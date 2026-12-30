"use client";
/**
 * Primeira tela /aircraft — AERONAVES DISPONÍVEIS para catálogos grandes (50+):
 * busca no topo, filtros Todas/Personalizadas/GLB/Procedurais e lista agrupada
 * (Personalizadas → GLB no servidor → Procedurais), alfabética, com rolagem
 * própria. Só metadados leves do `loadCatalog` + Registry: nenhuma imagem/
 * miniatura e nenhum download de thumbnail/GLB para montar a lista ou a
 * seleção. GLB só aparece com versão ativa no servidor (listing.ts).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Plane, Boxes, ArrowLeft, Wrench, Upload, Search, RefreshCw } from "lucide-react";
import { safeListAircraft, type RegistryEntry } from "@/lib/aircraft/registry";
import { loadCatalog, type CatalogEntryDto } from "@/lib/aircraft/catalog/client";
import {
  buildAircraftListing,
  filterAircraftListing,
  listingCounts,
  formatFileSize,
  AIRCRAFT_GROUP_LABEL,
  type AircraftListFilter,
  type AircraftListItem,
} from "@/lib/aircraft/catalog/listing";
import AircraftInspector from "@/components/AircraftInspector";

export const dynamic = "force-dynamic";

const FILTERS: { id: AircraftListFilter; label: string }[] = [
  { id: "all", label: "Todas" },
  { id: "custom", label: "Personalizadas" },
  { id: "glb", label: "GLB" },
  { id: "procedural", label: "Procedurais" },
];

const badgeClass = (b: string) =>
  b.startsWith("GLB")
    ? "bg-sky-900/50 text-sky-300"
    : b === "PERSONALIZADA"
      ? "bg-fuchsia-900/50 text-fuchsia-300"
      : b === "SEM GLB ATIVO"
        ? "bg-amber-900/50 text-amber-300"
        : "bg-emerald-900/50 text-emerald-300";

export default function AircraftDemoPage() {
  const [registry] = useState<RegistryEntry[]>(() => safeListAircraft());
  const [catalog, setCatalog] = useState<CatalogEntryDto[]>([]);
  const [catalogState, setCatalogState] = useState<"loading" | "ok" | "error">("loading");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<AircraftListFilter>("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [openInspector, setOpenInspector] = useState(false);
  const [importMode, setImportMode] = useState(false);

  const reloadCatalog = useCallback(async () => {
    setCatalogState("loading");
    const c = await loadCatalog(true);
    setCatalog(c.aircraft);
    setCatalogState(c.ok ? "ok" : "error");
  }, []);
  useEffect(() => {
    void Promise.resolve().then(() => reloadCatalog());
  }, [reloadCatalog]);

  const items = useMemo(() => buildAircraftListing(registry, catalog), [registry, catalog]);
  const sections = useMemo(() => filterAircraftListing(items, query, filter), [items, query, filter]);
  const counts = useMemo(() => listingCounts(items), [items]);
  const visibleCount = sections.reduce((a, s) => a + s.items.length, 0);
  const selected: AircraftListItem | null = items.find((i) => i.key === selectedKey) ?? null;
  const selectedRegistry = selected?.registryId ? registry.find((r) => r.id === selected.registryId) ?? null : null;
  const selectedCatalog = selected ? catalog.find((c) => c.aircraftId === selected.aircraftId) ?? null : null;
  const manifest = selectedCatalog?.active?.manifest ?? null;

  const openSelected = () => {
    if (!selected) return;
    setImportMode(false);
    setOpenInspector(true);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-200">
      <div className="mx-auto max-w-6xl px-4 py-6 pb-24">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-black tracking-widest text-slate-100">CATÁLOGO DE AERONAVES</h1>
            <p className="mt-1 text-[11px] text-slate-500">
              Personalizadas e GLB do servidor + procedurais · busca e filtros, sem baixar modelo para listar.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                setImportMode(true);
                setOpenInspector(true);
              }}
              className="flex items-center gap-2 rounded bg-amber-500 px-3 py-2 text-[11px] font-black tracking-wider text-slate-950 transition hover:bg-amber-400"
              title="Abrir o Inspector já no modo de importação local (GLB/GLTF do dispositivo, sem upload)"
            >
              <Upload size={13} /> IMPORTAR AERONAVE
            </button>
            <Link href="/" className="flex items-center gap-2 rounded border border-slate-700 bg-slate-900 px-3 py-2 text-[11px] font-bold tracking-wider text-slate-300 transition hover:border-amber-400 hover:text-amber-300">
              <ArrowLeft size={13} /> Hangar
            </Link>
          </div>
        </div>

        <div className="grid items-start gap-5 md:grid-cols-[340px_1fr]">
          {/* lista: busca + filtros fixos no topo, rolagem própria */}
          <div className="flex h-[58vh] flex-col rounded-lg border border-slate-800 bg-slate-950/60 md:h-[calc(100vh-180px)] md:min-h-[420px]">
            <div className="shrink-0 border-b border-slate-800 p-3 pb-2">
              <h2 className="mb-2 flex items-center gap-2 font-display text-[11px] font-bold tracking-[0.2em] text-slate-400">
                <Plane size={13} className="text-amber-300" /> AERONAVES DISPONÍVEIS
                <span className="ml-auto flex items-center gap-2 tracking-normal">
                  <span className="text-[10px] font-normal text-slate-500">
                    {visibleCount} de {items.length}
                  </span>
                  <button
                    onClick={() => void reloadCatalog()}
                    disabled={catalogState === "loading"}
                    className="rounded border border-slate-700 p-1 text-slate-400 transition hover:border-amber-400 hover:text-amber-300 disabled:opacity-40"
                    title="Relê o catálogo do servidor (personalizadas e GLB ativos)"
                  >
                    <RefreshCw size={11} className={catalogState === "loading" ? "animate-spin" : ""} />
                  </button>
                </span>
              </h2>
              <label className="relative block">
                <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Buscar aeronave… (ex.: F-15)"
                  className="w-full rounded-md border border-slate-700 bg-slate-900 py-2 pl-8 pr-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                />
              </label>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {FILTERS.map((f) => (
                  <button
                    key={f.id}
                    onClick={() => setFilter(f.id)}
                    aria-pressed={filter === f.id}
                    className={`rounded-full border px-2.5 py-1 text-[10px] font-bold transition ${
                      filter === f.id
                        ? "border-amber-400/70 bg-amber-400/15 text-amber-300"
                        : "border-slate-700 bg-slate-900/60 text-slate-400 hover:border-slate-500 hover:text-slate-200"
                    }`}
                  >
                    {f.label} <span className="font-normal opacity-70">({counts[f.id]})</span>
                  </button>
                ))}
              </div>
              {catalogState === "error" && (
                <p className="mt-2 rounded border border-amber-800/60 bg-amber-950/40 px-2 py-1.5 text-[10px] leading-4 text-amber-300">
                  Catálogo do servidor indisponível — mostrando só as procedurais. Toque em atualizar para tentar de novo.
                </p>
              )}
              {catalogState === "loading" && catalog.length === 0 && (
                <p className="mt-2 text-[10px] text-slate-500">Consultando o catálogo do servidor…</p>
              )}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {sections.map((section) => (
                <div key={section.group} className="mb-2">
                  <h3 className="sticky top-0 z-10 bg-slate-950/95 px-1 py-1.5 font-display text-[10px] font-bold tracking-[0.2em] text-slate-400">
                    {section.label.toUpperCase()} <span className="font-normal text-slate-600">({section.items.length})</span>
                  </h3>
                  <div className="space-y-1.5">
                    {section.items.map((a) => (
                      <button
                        key={a.key}
                        onClick={() => setSelectedKey(a.key)}
                        onDoubleClick={() => {
                          setSelectedKey(a.key);
                          setImportMode(false);
                          setOpenInspector(true);
                        }}
                        aria-pressed={selectedKey === a.key}
                        className={`w-full rounded-md border px-3 py-2 text-left transition ${
                          selectedKey === a.key
                            ? "border-amber-400/70 bg-amber-400/10"
                            : "border-slate-800 bg-slate-900/50 hover:border-slate-600"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className={`truncate font-display text-sm font-bold ${selectedKey === a.key ? "text-amber-300" : "text-slate-100"}`}>{a.name}</span>
                          <span className="flex shrink-0 flex-wrap justify-end gap-1">
                            {a.badges.map((b) => (
                              <span key={b} className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${badgeClass(b)}`}>
                                {b}
                              </span>
                            ))}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate text-[10px] text-slate-500">{a.detail}</div>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              {visibleCount === 0 && (
                <div className="px-3 py-8 text-center text-[11px] leading-5 text-slate-500">
                  Nenhuma aeronave para {query ? `“${query}”` : "este filtro"}.
                  {query && (
                    <button onClick={() => setQuery("")} className="mt-2 block w-full font-bold text-amber-300 hover:text-amber-200">
                      Limpar busca
                    </button>
                  )}
                </div>
              )}
              <p className="px-1 pb-1 pt-2 text-[9px] leading-4 text-slate-600">
                GLB só entra com versão ativa no servidor; modelo pré-definido sem arquivo no servidor não é listado como GLB (a
                procedural equivalente aparece em Procedurais).
              </p>
            </div>
          </div>

          {/* detalhes leves da seleção (sem imagem, sem baixar GLB) */}
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4">
            {!selected ? (
              <div className="flex min-h-[420px] flex-col items-center justify-center text-center text-slate-500">
                <Boxes size={40} className="mb-3 text-slate-600" />
                <div className="font-display text-sm font-bold tracking-widest text-slate-400">SELECIONE UMA AERONAVE</div>
                <p className="mt-1 max-w-sm text-[11px]">
                  Busque pelo nome (ex.: F-15), filtre por tipo e escolha na lista. O modelo só é baixado ao abrir o Inspector —
                  e fica em cache no navegador até a versão ativa mudar.
                </p>
                <button onClick={() => { setImportMode(true); setOpenInspector(true); }} className="mt-4 rounded bg-emerald-600 px-4 py-2 text-[11px] font-bold text-white transition hover:bg-emerald-500">
                  ou importar um arquivo GLB/GLTF do dispositivo →
                </button>
              </div>
            ) : (
              <div>
                <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
                  <div className="min-w-0">
                    <div className="font-display text-xl font-black text-slate-100">{selected.name}</div>
                    <div className="mt-0.5 text-[10px] text-slate-500">{selected.detail}</div>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[9px]">
                      {selected.badges.map((b) => (
                        <span key={b} className={`rounded px-1.5 py-0.5 font-bold ${badgeClass(b)}`}>
                          {b}
                        </span>
                      ))}
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-400">{AIRCRAFT_GROUP_LABEL[selected.group]}</span>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-slate-400">ID: {selected.aircraftId}</span>
                    </div>
                  </div>
                  <button
                    onClick={openSelected}
                    className="flex h-9 shrink-0 items-center gap-1.5 rounded bg-emerald-600 px-3 text-[11px] font-bold text-white transition hover:bg-emerald-500"
                  >
                    <Wrench size={13} /> ABRIR INSPECTOR
                  </button>
                </div>

                <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-[11px] md:grid-cols-3">
                  {selectedRegistry && (
                    <>
                      <div>
                        <dt className="text-[9px] font-bold tracking-widest text-slate-500">FABRICANTE</dt>
                        <dd className="text-slate-300">{selectedRegistry.manufacturer}</dd>
                      </div>
                      <div>
                        <dt className="text-[9px] font-bold tracking-widest text-slate-500">MODELO</dt>
                        <dd className="text-slate-300">
                          {selectedRegistry.model}
                          {selectedRegistry.variant ? ` · ${selectedRegistry.variant}` : ""}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[9px] font-bold tracking-widest text-slate-500">CATEGORIA</dt>
                        <dd className="text-slate-300">{selectedRegistry.category}</dd>
                      </div>
                    </>
                  )}
                  {selected.hasActiveGlb && (
                    <>
                      <div>
                        <dt className="text-[9px] font-bold tracking-widest text-slate-500">VERSÃO ATIVA NO SERVIDOR</dt>
                        <dd className="text-slate-300">v{selected.activeVersion}</dd>
                      </div>
                      <div>
                        <dt className="text-[9px] font-bold tracking-widest text-slate-500">TAMANHO DO GLB</dt>
                        <dd className="text-slate-300">{formatFileSize(selected.fileSize) ?? "—"}</dd>
                      </div>
                      <div>
                        <dt className="text-[9px] font-bold tracking-widest text-slate-500">ATUALIZADA</dt>
                        <dd className="text-slate-300">
                          {selected.updatedAt ? new Date(selected.updatedAt).toLocaleString("pt-BR") : "—"}
                        </dd>
                      </div>
                    </>
                  )}
                  {manifest && (
                    <>
                      <div>
                        <dt className="text-[9px] font-bold tracking-widest text-slate-500">ARTICULAÇÕES CONFIGURADAS</dt>
                        <dd className="text-slate-300">{manifest.lab?.articulations?.length ?? 0}</dd>
                      </div>
                      <div>
                        <dt className="text-[9px] font-bold tracking-widest text-slate-500">LUZES / MOTORES</dt>
                        <dd className="text-slate-300">
                          {manifest.lights?.length ?? 0} / {manifest.engines?.length ?? 0}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[9px] font-bold tracking-widest text-slate-500">TEXTURAS EXTERNAS</dt>
                        <dd className="text-slate-300">{manifest.textures?.length ?? 0}</dd>
                      </div>
                    </>
                  )}
                </dl>

                <p className="mt-4 rounded border border-slate-800 bg-slate-900/50 p-3 text-[10px] leading-4 text-slate-500">
                  {selected.group === "custom" && !selected.hasActiveGlb
                    ? "Aeronave personalizada ainda sem GLB ativo: abra o Inspector para importar o modelo e salvar/ativar na aba CATÁLOGO."
                    : selected.hasActiveGlb
                      ? "Ao abrir o Inspector, o GLB da versão ativa é baixado em partes e guardado no cache do navegador; nas próximas aberturas ele vem do cache e só baixa de novo quando uma nova versão for ativada."
                      : "Aeronave procedural: a geometria é construída por código, sem download. Se um GLB for salvo e ativado para ela, ele passa a aparecer também em “GLB no servidor”."}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ação principal sempre visível após selecionar, mesmo com a lista rolada */}
      {selected && !openInspector && (
        <button
          onClick={openSelected}
          className="fixed bottom-5 right-5 z-40 flex items-center gap-2 rounded-full bg-emerald-600 px-5 py-3 text-xs font-black tracking-wider text-white shadow-lg shadow-emerald-950/60 transition hover:bg-emerald-500"
        >
          <Wrench size={15} /> ABRIR INSPECTOR
          <span className="max-w-[180px] truncate font-bold normal-case tracking-normal opacity-90">{selected.name}</span>
        </button>
      )}

      {openInspector && (
        <AircraftInspector
          key={importMode ? "import" : selected?.key ?? "none"}
          entry={importMode ? null : selectedRegistry}
          initialAircraftId={importMode ? undefined : selected?.aircraftId}
          initialSource={selected?.group === "procedural" ? "procedural" : "imported"}
          startLocal={importMode}
          onClose={() => {
            setOpenInspector(false);
            setImportMode(false);
            void reloadCatalog();
          }}
        />
      )}
    </div>
  );
}
