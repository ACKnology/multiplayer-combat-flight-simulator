"use client";
/**
 * CATÁLOGO (PRD 03) — aba do Inspector que fecha o ciclo importar → configurar →
 * salvar → testar → ativar → voltar à versão anterior.
 * Reaproveita o estado do Inspector (PRD 01) e o LabConfig do Laboratório (PRD 02):
 * o manifesto é gerado a partir deles, sem formato paralelo.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import type * as THREE from "three";
import { Save, CloudUpload, CheckCircle2, XCircle, RotateCcw, Eye, Power, RefreshCw, KeyRound, ChevronDown, ChevronRight, X, Database } from "lucide-react";
import { AIRCRAFT } from "@/sim/aircraft";
import type { LabConfig } from "@/lib/aircraft/articulation";
import { manifestFromLab, validateManifest, isCatalogAircraftId, type AircraftAssetManifest, type CatalogAircraftId } from "@/lib/aircraft/catalog/manifest";
import { detectManifestPoints } from "@/lib/aircraft/catalog/detectPoints";
import {
  activateVersionRemote, getAdminToken, getEntry, loadCatalog, rollbackRemote, setAdminToken, uploadVersion,
  validateVersionRemote, versionRef, type CatalogDto, type CatalogEntryDto, type ImportedModelRef, type VersionSummaryDto,
} from "@/lib/aircraft/catalog/client";
import type { VisualDiagnostics } from "@/lib/aircraft/factory";
import type { ModelStats } from "@/lib/aircraft/glbImport";

const HangarPreview = dynamic(() => import("./HangarPreview"), { ssr: false });

interface Props {
  /** modelo carregado no Inspector (raiz importada) */
  getRoot: () => THREE.Object3D | null;
  /** LabConfig atual do laboratório (PRD 02) */
  getLab: () => LabConfig | null;
  /** arquivos originais da importação local */
  getSourceFiles: () => File[] | null;
  /** empacota .gltf multi-arquivo em GLB (GLTFExporter) */
  packGltf: (files: File[]) => Promise<Blob>;
  captureThumbnail: () => Promise<Blob | null>;
  modelName: string | null;
  scale: number;
  stats: ModelStats | null;
  clips: string[];
  materials: string[];
}

const btn = "flex items-center justify-center gap-1 rounded border px-2 py-1.5 text-[9px] font-bold tracking-wide transition disabled:cursor-not-allowed disabled:opacity-40";
const STATUS: Record<VersionSummaryDto["status"], [string, string]> = {
  draft: ["RASCUNHO", "bg-slate-700/60 text-slate-300"],
  validated: ["VALIDADA", "bg-sky-500/20 text-sky-300"],
  active: ["ATIVA", "bg-emerald-500/20 text-emerald-300"],
  invalid: ["INVÁLIDA", "bg-red-500/20 text-red-300"],
};
const mb = (n: number) => (n < 1048576 ? `${(n / 1024).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} KB` : `${(n / 1048576).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} MB`);

function guessAircraft(name: string | null): CatalogAircraftId {
  const n = (name ?? "").toLowerCase();
  if (/a-?10/.test(n)) return "a10";
  if (/su-?3[57]|flanker/.test(n)) return "su35";
  if (/f-?18|hornet|fa-?18/.test(n)) return "fa18";
  if (/c-?172|cessna|skyhawk/.test(n)) return "c172";
  if (/737|b73|b738/.test(n)) return "b737";
  return "f16";
}

export default function CatalogPanel(p: Props) {
  const [catalog, setCatalog] = useState<CatalogDto | null>(null);
  const [aircraftId, setAircraftId] = useState<CatalogAircraftId>(() => guessAircraft(p.modelName));
  const [yaw, setYaw] = useState(180);
  const [pitch, setPitch] = useState(0);
  const [roll, setRoll] = useState(0);
  const [token, setToken] = useState(() => getAdminToken());
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err" | "info"; text: string } | null>(null);
  const [result, setResult] = useState<VersionSummaryDto | null>(null);
  const [entry, setEntry] = useState<CatalogEntryDto | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [manifestText, setManifestText] = useState("");
  const [manifestEdited, setManifestEdited] = useState(false);
  const [testRef, setTestRef] = useState<ImportedModelRef | null>(null);
  const [testDiag, setTestDiag] = useState<{ d: VisualDiagnostics | null; loading: boolean }>({ d: null, loading: false });

  useEffect(() => {
    void loadCatalog(true).then(setCatalog);
  }, []);
  const refreshEntry = useCallback(
    (id: string) =>
      getEntry(id).then(setEntry, (e: unknown) => {
        setEntry(null);
        setMsg({ kind: "err", text: `Catálogo indisponível: ${e instanceof Error ? e.message : String(e)}` });
      }),
    []
  );
  useEffect(() => {
    let alive = true;
    getEntry(aircraftId).then(
      (en) => alive && setEntry(en),
      (e: unknown) => alive && setMsg({ kind: "err", text: `Catálogo indisponível: ${e instanceof Error ? e.message : String(e)}` })
    );
    return () => {
      alive = false;
    };
  }, [aircraftId]);

  const buildManifest = useCallback((): AircraftAssetManifest | null => {
    const root = p.getRoot();
    const lab = p.getLab();
    if (!root || !lab) return null;
    const spec = AIRCRAFT.find((a) => a.id === aircraftId)!;
    const size = p.stats?.size ?? [0, 0, 0];
    const sorted = [...size].map((x) => x * p.scale).sort((a, b) => b - a);
    return manifestFromLab({
      aircraftId,
      name: `${spec.short} — ${p.modelName ?? "modelo importado"}`,
      lab,
      scale: +p.scale.toFixed(6),
      orientation: { x: pitch, y: yaw, z: roll },
      dimensions: { length: +sorted[0].toFixed(2), wingspan: +sorted[1].toFixed(2), height: +sorted[2].toFixed(2) },
      clips: p.clips,
      points: detectManifestPoints(root, p.materials),
    });
  }, [p, aircraftId, yaw, pitch, roll]);

  const regenerate = () => {
    const m = buildManifest();
    if (!m) return setMsg({ kind: "err", text: "Importe um modelo (IMPORTAR AERONAVE) e configure o LABORATÓRIO antes de gerar o manifesto." });
    setManifestText(JSON.stringify(m, null, 2));
    setManifestEdited(false);
    const v = validateManifest(m);
    setMsg(v.ok ? { kind: "info", text: `Manifesto gerado: ${m.lab.articulations.length} articulações, ${m.hardpoints.length} hardpoints, ${m.engines.length} motores, ${m.lights.length} luzes${m.cockpit.eye ? ", cabine" : ""}.` } : { kind: "err", text: v.errors.map((e) => `${e.path}: ${e.message}`).join(" · ") });
  };

  const currentManifest = (): AircraftAssetManifest | null => {
    if (manifestEdited && manifestText.trim()) {
      const v = validateManifest(manifestText);
      if (!v.ok || !v.manifest) {
        setMsg({ kind: "err", text: `Manifesto editado inválido: ${v.errors.slice(0, 4).map((e) => `${e.path}: ${e.message}`).join(" · ")}` });
        return null;
      }
      return v.manifest;
    }
    return buildManifest();
  };

  const save = async () => {
    setResult(null);
    const files = p.getSourceFiles();
    if (!files?.length) return setMsg({ kind: "err", text: "Salvar no catálogo exige um arquivo importado do dispositivo (IMPORTAR AERONAVE)." });
    const manifest = currentManifest();
    if (!manifest) return;
    if (manifest.id !== aircraftId) manifest.id = aircraftId;
    const local = validateManifest(manifest);
    if (!local.ok) return setMsg({ kind: "err", text: local.errors.slice(0, 4).map((e) => `${e.path}: ${e.message}`).join(" · ") });
    setAdminToken(token.trim());
    try {
      setBusy("Gerando miniatura…");
      const thumb = await p.captureThumbnail().catch(() => null);
      const glbFile = files.find((f) => /\.glb$/i.test(f.name));
      let model: Blob;
      let modelName: string;
      if (glbFile) {
        model = glbFile;
        modelName = glbFile.name;
      } else {
        setBusy("Empacotando GLTF em GLB…");
        model = await p.packGltf(files);
        modelName = `${(p.modelName ?? "modelo").replace(/\.[^.]+$/, "")}.glb`;
      }
      setBusy(`Enviando ${mb(model.size)}…`);
      const draft = await uploadVersion(
        aircraftId,
        { model, modelName, manifest: { ...local.manifest!, thumbnail: thumb ? (thumb.type === "image/png" ? "thumbnail.png" : "thumbnail.webp") : null }, thumbnail: thumb },
        {
          onProgress: (pr) =>
            setBusy(
              pr.phase === "hash" ? `Calculando sha256 de ${mb(pr.total)}…`
              : pr.phase === "complete" ? `Montando ${mb(pr.total)} no servidor…`
              : `Enviando ${mb(pr.sent)} / ${mb(pr.total)} (parte ${pr.chunksDone}/${pr.chunksTotal})…`
            ),
        }
      );
      setBusy(`Validando versão ${draft.version}…`);
      const v = await validateVersionRemote(aircraftId, draft.version);
      setResult(v);
      setMsg(v.status === "validated"
        ? { kind: "ok", text: `Versão ${v.version} salva e VALIDADA. Use TESTAR VERSÃO e depois ATIVAR. A versão ativa atual não foi alterada.` }
        : { kind: "err", text: `Versão ${v.version} salva, porém INVÁLIDA — não pode ser ativada. Corrija e salve novamente.` });
      await refreshEntry(aircraftId);
    } catch (e) {
      setMsg({ kind: "err", text: `Falha ao salvar: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy(null);
    }
  };

  const act = async (label: string, fn: () => Promise<unknown>, ok: string) => {
    setAdminToken(token.trim());
    setBusy(label);
    try {
      await fn();
      setMsg({ kind: "ok", text: ok });
      await refreshEntry(aircraftId);
      setCatalog(await loadCatalog(true));
    } catch (e) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };
  const test = async (v: number) => {
    try {
      setTestRef(await versionRef(aircraftId, v));
    } catch (e) {
      setMsg({ kind: "err", text: `Não foi possível abrir a versão ${v}: ${e instanceof Error ? e.message : String(e)}` });
    }
  };

  const hasModel = Boolean(p.getRoot());
  const canRollback = Boolean(entry?.versions.some((v) => v.status === "validated" && v.activatedAt));
  const storage = catalog?.storage;
  const spec = useMemo(() => AIRCRAFT.find((a) => a.id === aircraftId)!, [aircraftId]);

  return (
    <div className="space-y-2.5" data-testid="catalog-panel">
      <section className="rounded-lg border border-slate-800 bg-slate-900/40 p-2.5">
        <div className="mb-2 flex items-center gap-1.5 text-[10px] font-bold tracking-widest text-fuchsia-300">
          <Database size={12} /> CATÁLOGO PERSISTENTE
          <span className="ml-auto font-mono text-[8px] text-slate-500">
            {catalog === null ? "…" : catalog.ok && storage ? `${storage.driver}${storage.persistent ? " · persistente" : " · NÃO persistente"}${storage.healthy ? "" : " · falha"}` : "indisponível"}
          </span>
        </div>
        <label className="block">
          <span className="mb-0.5 block text-[8px] font-bold tracking-wider text-slate-500">AERONAVE ASSOCIADA (dados físicos preservados)</span>
          <select data-testid="catalog-aircraft" value={aircraftId} onChange={(e) => isCatalogAircraftId(e.target.value) && setAircraftId(e.target.value)} className="w-full rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-[10px] text-slate-200">
            {AIRCRAFT.map((a) => (
              <option key={a.id} value={a.id}>{a.short} — {a.name}</option>
            ))}
          </select>
        </label>
        <div className="mt-1 font-mono text-[8px] leading-3 text-slate-500">
          Massa {spec.mass.toLocaleString("pt-BR")} kg · área alar {spec.wingArea} m² · empuxo {spec.thrust.toLocaleString("pt-BR")} N · estol {spec.stallSpeed} m/s · {spec.gLimit} G — continuam do SBVS; o GLB é só visual.
        </div>
        <div className="mt-2 grid grid-cols-3 gap-1.5">
          {([["GUINADA (Y)", yaw, setYaw, [0, 90, 180, 270]], ["ARFAGEM (X)", pitch, setPitch, [0, 90, -90, 180]], ["ROLAGEM (Z)", roll, setRoll, [0, 90, -90, 180]]] as const).map(([l, v, set, opts]) => (
            <label key={l} className="block">
              <span className="mb-0.5 block text-[8px] font-bold tracking-wider text-slate-500">{l}</span>
              <select value={v} onChange={(e) => set(Number(e.target.value))} className="w-full rounded border border-slate-700 bg-slate-950 px-1 py-1 text-[10px] text-slate-200">
                {opts.map((o) => <option key={o} value={o}>{o}°</option>)}
              </select>
            </label>
          ))}
        </div>
        <p className="mt-1 text-[8px] leading-3 text-slate-500">Orientação aplicada ao GLB para o nariz apontar para −Z (convenção glTF: frente em +Z → guinada 180°). Escala ×{p.scale.toLocaleString("pt-BR", { maximumFractionDigits: 4 })} vem da calibração. Confira em TESTAR VERSÃO.</p>
      </section>

      <section className="rounded-lg border border-slate-800 bg-slate-900/40 p-2.5">
        <button onClick={() => { setAdvanced((x) => !x); if (!manifestText) regenerate(); }} className="flex w-full items-center gap-1 text-[9px] font-bold tracking-widest text-slate-400">
          {advanced ? <ChevronDown size={11} /> : <ChevronRight size={11} />} MANIFESTO (AVANÇADO)
        </button>
        {advanced && (
          <div className="mt-2 space-y-1.5">
            <textarea
              value={manifestText}
              onChange={(e) => { setManifestText(e.target.value); setManifestEdited(true); }}
              spellCheck={false}
              className="h-56 w-full rounded border border-slate-700 bg-slate-950 p-1.5 font-mono text-[9px] leading-3 text-slate-200 outline-none focus:border-fuchsia-500"
            />
            <div className="flex gap-1.5">
              <button onClick={regenerate} className={`${btn} border-slate-700 bg-slate-900 text-slate-300 hover:border-fuchsia-500`}><RefreshCw size={10} /> REGERAR DO MODELO</button>
              <button onClick={() => { const v = validateManifest(manifestText); setMsg(v.ok ? { kind: "ok", text: `Manifesto válido (${v.warnings.length} aviso(s)).` } : { kind: "err", text: v.errors.slice(0, 5).map((e) => `${e.path}: ${e.message}`).join(" · ") }); }} className={`${btn} border-slate-700 bg-slate-900 text-slate-300 hover:border-fuchsia-500`}><CheckCircle2 size={10} /> VALIDAR SCHEMA</button>
            </div>
            <p className="text-[8px] leading-3 text-slate-500">Hardpoints (IR, radar, bombas, canhão, contramedidas), emissores (fumaça, chamas, pós-combustão, explosões, rastros), motores, luzes, trem, materiais, LODs e cabine (olho, orientação, FOV) — coordenadas no referencial do arquivo GLB.</p>
          </div>
        )}
      </section>

      <section className="rounded-lg border border-slate-800 bg-slate-900/40 p-2.5">
        <label className="block">
          <span className="mb-0.5 flex items-center gap-1 text-[8px] font-bold tracking-wider text-slate-500"><KeyRound size={9} /> TOKEN DE ADMINISTRAÇÃO (AIRCRAFT_ADMIN_TOKEN)</span>
          <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="opcional em desenvolvimento" className="w-full rounded border border-slate-700 bg-slate-950 px-1.5 py-1 font-mono text-[10px] text-slate-200 outline-none focus:border-fuchsia-500" />
        </label>
        <button data-testid="catalog-save" disabled={!hasModel || Boolean(busy)} onClick={() => void save()} className={`${btn} mt-2 w-full border-fuchsia-500/70 bg-fuchsia-500/15 py-2 text-[10px] text-fuchsia-200 hover:bg-fuchsia-500/25`}>
          <Save size={12} /> SALVAR NO CATÁLOGO
        </button>
        {!hasModel && <p className="mt-1 text-[8px] text-slate-500">Importe um GLB/GLTF para salvar uma nova versão.</p>}
        {busy && <div className="mt-2 animate-pulse text-[9px] text-fuchsia-200" data-testid="catalog-busy"><CloudUpload size={10} className="mr-1 inline" />{busy}</div>}
        {msg && (
          <div data-testid="catalog-msg" className={`mt-2 rounded border px-2 py-1.5 text-[9px] leading-4 ${msg.kind === "ok" ? "border-emerald-700/60 bg-emerald-950/40 text-emerald-200" : msg.kind === "err" ? "border-red-700/60 bg-red-950/40 text-red-200" : "border-slate-700 bg-slate-900 text-slate-300"}`}>
            {msg.text}
          </div>
        )}
        {result && (result.errors.length > 0 || result.warnings.length > 0) && (
          <ul className="mt-1.5 max-h-32 space-y-0.5 overflow-y-auto text-[8px] leading-3">
            {result.errors.map((e, i) => <li key={`e${i}`} className="text-red-300"><XCircle size={8} className="mr-1 inline" />{e.path}: {e.message}</li>)}
            {result.warnings.map((w, i) => <li key={`w${i}`} className="text-amber-300">⚠ {w.path}: {w.message}</li>)}
          </ul>
        )}
      </section>

      <section className="rounded-lg border border-slate-800 bg-slate-900/40 p-2.5">
        <div className="mb-1.5 flex items-center justify-between text-[9px] font-bold tracking-widest text-slate-400">
          <span>VERSÕES — {spec.short}</span>
          <button onClick={() => void refreshEntry(aircraftId)} className="text-slate-500 hover:text-slate-200" title="Atualizar"><RefreshCw size={10} /></button>
        </div>
        {!entry?.versions.length && <p className="text-[9px] text-slate-500">Nenhuma versão salva — o hangar usa o modelo procedural.</p>}
        <div className="space-y-1" data-testid="catalog-versions">
          {entry?.versions.map((v) => (
            <div key={v.version} data-version={v.version} data-status={v.status} className="flex items-center gap-1.5 rounded border border-slate-800 bg-slate-950/60 px-1.5 py-1">
              <span className="font-mono text-[10px] font-bold text-slate-200">v{v.version}</span>
              <span className={`rounded px-1 py-0.5 text-[7px] font-bold ${STATUS[v.status][1]}`}>{STATUS[v.status][0]}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-[8px] text-slate-500" title={`sha256 ${v.checksum}`}>{mb(v.fileSize)} · {new Date(v.createdAt).toLocaleString("pt-BR")}</span>
              <button onClick={() => void test(v.version)} disabled={v.status === "invalid"} className={`${btn} border-slate-700 bg-slate-900 px-1.5 py-1 text-sky-300 hover:border-sky-500`} title="Testar no preview (mesmo carregamento do simulador)"><Eye size={10} /> TESTAR</button>
              {v.status === "validated" && (
                <button onClick={() => void act(`Ativando v${v.version}…`, () => activateVersionRemote(aircraftId, v.version), `Versão ${v.version} ATIVA — o hangar e o voo passam a usá-la.`)} disabled={Boolean(busy)} className={`${btn} border-emerald-700 bg-emerald-950/50 px-1.5 py-1 text-emerald-300 hover:border-emerald-400`}><Power size={10} /> ATIVAR</button>
              )}
            </div>
          ))}
        </div>
        <button
          data-testid="catalog-rollback"
          onClick={() => void act("Voltando à versão anterior…", () => rollbackRemote(aircraftId), "Versão anterior reativada.")}
          disabled={!canRollback || Boolean(busy)}
          className={`${btn} mt-2 w-full border-amber-700/70 bg-amber-950/30 text-amber-300 hover:border-amber-400`}
        >
          <RotateCcw size={10} /> VOLTAR À VERSÃO ANTERIOR
        </button>
      </section>

      {testRef && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-4" data-testid="catalog-test">
          <div className="relative h-[70vh] w-full max-w-3xl overflow-hidden rounded-xl border border-slate-700 bg-slate-950">
            <HangarPreview aircraftId={testRef.aircraftId} imported={testRef} onDiagnostics={(d, loading) => setTestDiag({ d, loading })} />
            <div className="absolute left-3 top-3 text-[11px] text-slate-200">
              <div className="font-display text-sm font-bold text-fuchsia-300">TESTE — {testRef.manifest.name} · v{testRef.version}</div>
              <div className="text-[10px] text-slate-400">Mesmo carregamento do simulador (AircraftFactory); superfícies e trem em ciclo de demonstração.</div>
              <div className="mt-1 text-[10px]" data-testid="catalog-test-diag">
                {testDiag.loading ? "Carregando…" : testDiag.d?.error ? <span className="text-red-300">Falhou: {testDiag.d.error} (fallback procedural)</span> : testDiag.d ? <span className="text-emerald-300">OK · {testDiag.d.info?.boundArticulations}/{testDiag.d.info?.articulations} articulações · {testDiag.d.info?.triangles.toLocaleString("pt-BR")} tri · {testDiag.d.ms} ms</span> : null}
              </div>
            </div>
            <button onClick={() => setTestRef(null)} className="absolute right-3 top-3 rounded bg-slate-800 p-1 text-slate-300 hover:text-white"><X size={14} /></button>
          </div>
        </div>
      )}
    </div>
  );
}
