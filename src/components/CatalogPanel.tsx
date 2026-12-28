"use client";
/**
 * CATÁLOGO (PRD 03) — aba do Inspector que fecha o ciclo importar → configurar →
 * salvar → testar → ativar → voltar à versão anterior.
 * Reaproveita o estado do Inspector (PRD 01) e o LabConfig do Laboratório (PRD 02):
 * o manifesto é gerado a partir deles, sem formato paralelo.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import type * as THREE from "three";
import { Save, CloudUpload, CheckCircle2, XCircle, RotateCcw, Eye, Power, RefreshCw, KeyRound, ChevronDown, ChevronRight, X, Database, Trash2, Copy, Download, Upload, Bot } from "lucide-react";
import { AIRCRAFT, byId, specFromCustom, type CustomAircraftParams } from "@/sim/aircraft";
import type { LabConfig } from "@/lib/aircraft/articulation";
import { componentsFromArticulations, manifestFromLab, validateManifest, customIdFromName, isCustomAircraftId, type AircraftAssetManifest, type ManifestCockpit, type ManifestEmitter, type ManifestLight, type ManifestMaterialRef } from "@/lib/aircraft/catalog/manifest";
import { detectManifestPoints } from "@/lib/aircraft/catalog/detectPoints";
import {
  activateVersionRemote, deleteAircraftRemote, deleteVersionRemote, fileUrl, getAdminToken, getEntry, loadCatalog, rollbackRemote, setAdminToken, uploadVersion,
  validateVersionRemote, versionRef, type CatalogDto, type CatalogEntryDto, type ImportedModelRef, type VersionSummaryDto,
} from "@/lib/aircraft/catalog/client";
import type { VisualDiagnostics } from "@/lib/aircraft/factory";
import type { ModelStats } from "@/lib/aircraft/glbImport";
import type { Orientation } from "@/lib/aircraft/inspectorUi";
import { buildLlmSpecExport, applyLlmSpec, cleanLlmSpecText, type LlmImportResult } from "@/lib/aircraft/llmSpec";

const HangarPreview = dynamic(() => import("./HangarPreview"), { ssr: false });

/** Configuração lida do disco no Inspector (articulações, luzes, parâmetros). */
export interface ImportedConfig {
  aircraftId?: string;
  name?: string;
  lab?: AircraftAssetManifest["lab"];
  lights?: ManifestLight[];
  /** pontos de exaustão/heat haze (emitters "afterburner" do manifesto) */
  exhausts?: ManifestEmitter[];
  /** ajustes de material (roughness/metalness/alpha) por nome */
  materials?: ManifestMaterialRef[];
  /** câmera do cockpit (olho do piloto X/Y/Z no referencial do GLB; eye null = padrão) */
  cockpit?: ManifestCockpit;
  scale?: number;
  orientation?: { x: number; y: number; z: number };
  customSpec?: CustomAircraftParams;
}

interface Props {
  /** aeronave selecionada no Inspector (sincroniza o seletor da aba CATÁLOGO) */
  initialAircraftId?: string;
  /** pontos de luz definidos no Inspector (aba LABORATÓRIO) */
  lights?: ManifestLight[];
  /** pontos de exaustão/heat haze definidos no Inspector */
  exhausts?: ManifestEmitter[];
  /** câmera do cockpit ajustada no Inspector (undefined = manter detectada/salva) */
  cockpit?: ManifestCockpit;
  /** ajustes de material do Inspector (aba MATERIAIS) */
  materialOverrides?: ManifestMaterialRef[];
  /** articulações atuais do laboratório (p/ detectar alteração) */
  labDefs?: unknown;
  labPreset?: string;
  /** configuração importada do disco (aplica orientação/parâmetros) */
  importedConfig?: ImportedConfig | null;
  /** orientação atual (estado do Inspector: slider gira o display em tempo real) */
  orientation: Orientation;
  /** manual = slider/preset do usuário; catalog-load = valor salvo carregado */
  onOrientationChange: (o: Orientation, source: "manual" | "catalog-load") => void;
  onCatalogChanged?: () => void;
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
  /** escala efetiva do manifesto (base do GLB × calibração/medida real) */
  scale: number;
  /** fator de calibração sobre o tamanho exibido (p/ dimensões) */
  calibFactor?: number;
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

function guessAircraft(name: string | null): string {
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
  const [aircraftId, setAircraftId] = useState<string>(() => p.initialAircraftId || guessAircraft(p.modelName));
  useEffect(() => {
    if (p.initialAircraftId) setAircraftId(p.initialAircraftId);
  }, [p.initialAircraftId]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmDeleteVersion, setConfirmDeleteVersion] = useState<number | null>(null);
  // parâmetros da aeronave nova (padrões de caça leve, editáveis)
  const [custom, setCustom] = useState<CustomAircraftParams>(() => {
    const b = byId("f16");
    return {
      name: "", short: "", role: "Personalizada", nation: "—", panel: "mfd",
      afterburner: true, fixedGear: false, length: 15, span: 10, gearHeight: 1.8,
      hp: 120, mass: b.mass, dryMass: b.dryMass, fuelKg: b.fuelKg, wingArea: b.wingArea,
      thrust: b.thrust, abThrust: b.abThrust, maxSpeed: b.maxSpeed, stallSpeed: b.stallSpeed,
      pitchRate: b.pitchRate, rollRate: b.rollRate, yawRate: b.yawRate, turnCoupling: b.turnCoupling,
      gLimit: b.gLimit, loadout: { ...b.loadout }, gunsight: true, cd0: b.cd0, aStall: b.aStall,
      stab: b.stab, rollStab: b.rollStab, tailStrike: b.tailStrike, propeller: false, supersonic: true,
      cm: { ...b.cm }, topKmh: b.topKmh, ceilingFt: b.ceilingFt, stats: { ...b.stats }, desc: "",
    };
  });
  const isNew = aircraftId === "__new__" || isCustomAircraftId(aircraftId);
  const effectiveId = aircraftId === "__new__" ? customIdFromName(custom.short || custom.name || p.modelName || "aeronave") : aircraftId;
  // orientação vive no Inspector (slider + display 3D); aqui só os presets
  const { x: pitch, y: yaw, z: roll } = p.orientation;
  const onOrientationChange = p.onOrientationChange;
  const setYaw = (v: number) => onOrientationChange({ ...p.orientation, y: v }, "manual");
  const setPitch = (v: number) => onOrientationChange({ ...p.orientation, x: v }, "manual");
  const setRoll = (v: number) => onOrientationChange({ ...p.orientation, z: v }, "manual");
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
  useEffect(() => {
    const cfg = p.importedConfig;
    if (!cfg) return;
    if (cfg.orientation) onOrientationChange(cfg.orientation, "catalog-load");
    if (cfg.customSpec) {
      setCustom((c) => ({ ...c, ...cfg.customSpec }));
      setAircraftId(cfg.aircraftId && isCustomAircraftId(cfg.aircraftId) ? cfg.aircraftId : "__new__");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.importedConfig]);
  // Ao abrir uma aeronave já salva, o formulário nasce com os valores do
  // catálogo (nome, descrição, parâmetros, orientação) — editar qualquer
  // campo conta como alteração salvável.
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [baseline, setBaseline] = useState<string | null>(null);
  useEffect(() => {
    if (!entry || loadedFor === entry.aircraftId) return;
    setLoadedFor(entry.aircraftId);
    if (entry.customSpec) setCustom((c) => ({ ...c, ...entry.customSpec }));
    const o = entry.active?.manifest?.orientation;
    if (o) onOrientationChange(o, "catalog-load");
    setBaseline(null); // recaptura após aplicar os valores acima
  }, [entry, loadedFor, onOrientationChange]);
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
    if (aircraftId === "__new__") return;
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
    const size = p.stats?.size ?? [0, 0, 0];
    const sorted = [...size].map((x) => x * (p.calibFactor ?? p.scale)).sort((a, b) => b - a);
    const points = detectManifestPoints(root, p.materials);
    if (p.materialOverrides?.length) {
      const ov = new Map(p.materialOverrides.map((x) => [x.name, x]));
      points.materials = points.materials.map((m) => ({ ...m, ...ov.get(m.name), name: m.name, texture: m.texture ?? null }));
      for (const x of p.materialOverrides) if (!points.materials.some((m) => m.name === x.name)) points.materials.push({ texture: null, ...x });
    }
    // pontos de luz definidos no Inspector prevalecem sobre os detectados por nome
    if (p.lights?.length) points.lights = p.lights;
    // pontos de exaustão do Inspector prevalecem (heat haze/chama/rastro)
    if (p.exhausts?.length) points.emitters = [...points.emitters.filter((e) => e.kind !== "afterburner"), ...p.exhausts];
    // câmera do cockpit do Inspector prevalece sobre a detectada por nome
    // (inclusive eye null = voltar à posição padrão do simulador)
    if (p.cockpit) points.cockpit = p.cockpit;
    const specName = isNew ? custom.name || p.modelName || "Aeronave nova" : `${AIRCRAFT.find((a) => a.id === aircraftId)?.short ?? aircraftId} — ${p.modelName ?? "modelo importado"}`;
    return manifestFromLab({
      aircraftId: effectiveId,
      name: specName,
      lab,
      scale: +p.scale.toFixed(6),
      orientation: { x: pitch, y: yaw, z: roll },
      dimensions: { length: +(isNew && custom.length ? custom.length : sorted[0]).toFixed(2), wingspan: +(isNew && custom.span ? custom.span : sorted[1]).toFixed(2), height: +sorted[2].toFixed(2) },
      clips: p.clips,
      points,
      customSpec: isNew ? { ...custom, name: custom.name || specName, short: custom.short || custom.name || specName } : undefined,
    });
  }, [p, aircraftId, effectiveId, isNew, custom, yaw, pitch, roll]);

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
    // Sem arquivo local (aeronave já salva, aberta do banco): mudança só de
    // configuração — ex.: pontos de luz — salva nova versão reusando o GLB
    // (e texturas) da versão ativa, com o manifesto atualizado. Não exige
    // reimportar o GLB nem mexer em outra coisa.
    const activeBase = !files?.length && entry?.active?.manifest && entry.activeVersion !== null ? entry : null;
    if (!files?.length && !activeBase) return setMsg({ kind: "err", text: "Salvar no catálogo exige um arquivo importado do dispositivo (IMPORTAR AERONAVE) ou uma versão ativa no catálogo." });
    const manifest = activeBase
      ? (() => {
          const base = activeBase.active!.manifest!;
          const lab = p.getLab();
          const arts = lab?.articulations?.length ? lab.articulations.map((a) => ({ ...a, manual: null })) : null;
          return {
            ...base,
            id: effectiveId,
            name: isNew && (custom.name || custom.short) ? custom.name || custom.short : base.name,
            lights: p.lights ?? base.lights,
            materials: p.materialOverrides?.length ? (() => { const ov = new Map(p.materialOverrides.map((x) => [x.name, x])); const merged = (base.materials ?? []).map((m) => ({ ...m, ...ov.get(m.name), name: m.name })); for (const x of p.materialOverrides) if (!merged.some((m) => m.name === x.name)) merged.push({ texture: null, ...x }); return merged; })() : base.materials,
            emitters: p.exhausts?.length ? [...base.emitters.filter((e) => e.kind !== "afterburner"), ...p.exhausts] : base.emitters,
            cockpit: p.cockpit ?? base.cockpit,
            scale: +p.scale.toFixed(6),
            dimensions: (() => {
              const size = p.stats?.size;
              if (!size) return base.dimensions;
              const sorted = [...size].map((x) => x * (p.calibFactor ?? 1)).sort((a, b) => b - a);
              return {
                length: +(isNew && custom.length ? custom.length : sorted[0]).toFixed(2),
                wingspan: +(isNew && custom.span ? custom.span : sorted[1]).toFixed(2),
                height: +sorted[2].toFixed(2),
              };
            })(),
            orientation: { x: pitch, y: yaw, z: roll },
            ...(arts ? { lab: { preset: lab!.preset, articulations: arts, clip: { ...lab!.clip } }, components: componentsFromArticulations(arts) } : {}),
            ...(isNew ? { customSpec: { ...custom, name: custom.name || base.name, short: custom.short || custom.name || base.name } } : {}),
          };
        })()
      : currentManifest();
    if (!manifest) return;
    if (manifest.id !== effectiveId) manifest.id = effectiveId;
    const local = validateManifest(manifest);
    if (!local.ok) return setMsg({ kind: "err", text: local.errors.slice(0, 4).map((e) => `${e.path}: ${e.message}`).join(" · ") });
    setAdminToken(token.trim());
    try {
      setBusy("Gerando miniatura…");
      const thumb = await p.captureThumbnail().catch(() => null);
      const glbFile = files?.find((f) => /\.glb$/i.test(f.name));
      let model: Blob;
      let modelName: string;
      let textures: { name: string; blob: Blob }[] | undefined;
      if (activeBase) {
        setBusy("Reusando o GLB da versão ativa…");
        const v = activeBase.activeVersion!;
        const mr = await fetch(fileUrl(effectiveId, v, "model.glb"), { cache: "no-store" });
        if (!mr.ok) throw new Error(`não foi possível ler o GLB ativo (HTTP ${mr.status})`);
        model = await mr.blob();
        modelName = "model.glb";
        textures = [];
        for (const t of activeBase.active!.textures ?? []) {
          const tr = await fetch(fileUrl(effectiveId, v, `textures/${t}`), { cache: "no-store" });
          if (tr.ok) textures.push({ name: t, blob: await tr.blob() });
        }
      } else if (glbFile) {
        model = glbFile;
        modelName = glbFile.name;
      } else {
        setBusy("Empacotando GLTF em GLB…");
        model = await p.packGltf(files!);
        modelName = `${(p.modelName ?? "modelo").replace(/\.[^.]+$/, "")}.glb`;
      }
      setBusy(`Enviando ${mb(model.size)}…`);
      const draft = await uploadVersion(
        effectiveId,
        { model, modelName, manifest: { ...local.manifest!, thumbnail: thumb ? (thumb.type === "image/png" ? "thumbnail.png" : "thumbnail.webp") : null }, thumbnail: thumb, textures },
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
      const v = await validateVersionRemote(effectiveId, draft.version);
      setResult(v);
      setMsg(v.status === "validated"
        ? { kind: "ok", text: `Versão ${v.version} salva e VALIDADA. Use TESTAR VERSÃO e depois ATIVAR. A versão ativa atual não foi alterada.` }
        : { kind: "err", text: `Versão ${v.version} salva, porém INVÁLIDA — não pode ser ativada. Corrija e salve novamente.` });
      await refreshEntry(effectiveId);
      p.onCatalogChanged?.();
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
      await refreshEntry(effectiveId);
      setCatalog(await loadCatalog(true));
      p.onCatalogChanged?.();
    } catch (e) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };
  const test = async (v: number) => {
    try {
      setTestRef(await versionRef(effectiveId, v));
    } catch (e) {
      setMsg({ kind: "err", text: `Não foi possível abrir a versão ${v}: ${e instanceof Error ? e.message : String(e)}` });
    }
  };

  const hasModel = Boolean(p.getRoot());
  // Detecção geral de alteração: luzes, descrição/parâmetros/nome (custom),
  // articulações, orientação ou manifesto editado — qualquer um habilita salvar.
  const dirtySnapshot = JSON.stringify({ lights: p.lights ?? [], exhausts: p.exhausts ?? [], cockpit: p.cockpit ?? null, materialOverrides: p.materialOverrides ?? [], custom: isNew ? custom : null, yaw, pitch, roll, scale: p.scale, lab: p.labDefs ?? null, preset: p.labPreset ?? null });
  useEffect(() => {
    if (baseline === null && entry && loadedFor === entry.aircraftId) setBaseline(dirtySnapshot);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseline, entry, loadedFor]);
  const dirty = hasModel || manifestEdited || (baseline !== null && dirtySnapshot !== baseline);
  const hasActive = Boolean(entry?.active?.manifest && entry.activeVersion !== null);
  const canSave = hasModel || hasActive;
  const canRollback = Boolean(entry?.versions.some((v) => v.status === "validated" && v.activatedAt));
  const storage = catalog?.storage;
  const spec = useMemo(() => AIRCRAFT.find((a) => a.id === aircraftId) ?? byId(effectiveId), [aircraftId, effectiveId]);
  const customEntries = (catalog?.aircraft ?? []).filter((a) => a.customSpec);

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
          <select data-testid="catalog-aircraft" value={aircraftId} onChange={(e) => { setAircraftId(e.target.value); setConfirmDelete(false); if (e.target.value === "__new__") setEntry(null); }} className="w-full rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-[10px] text-slate-200">
            {AIRCRAFT.map((a) => (
              <option key={a.id} value={a.id}>{a.short} — {a.name}</option>
            ))}
            {customEntries.map((a) => (
              <option key={a.aircraftId} value={a.aircraftId}>{a.customSpec?.short ?? a.name} — {a.name} (nova)</option>
            ))}
            <option value="__new__">＋ NOVA AERONAVE (sem procedural)…</option>
          </select>
        </label>
        {!isNew && (
          <div className="mt-1 font-mono text-[8px] leading-3 text-slate-500">
            Massa {spec.mass.toLocaleString("pt-BR")} kg · área alar {spec.wingArea} m² · empuxo {spec.thrust.toLocaleString("pt-BR")} N · estol {spec.stallSpeed} m/s · {spec.gLimit} G — continuam do SBVS; o GLB é só visual.
          </div>
        )}
        {isNew && <CustomSpecForm custom={custom} setCustom={setCustom} effectiveId={effectiveId} />}
        <div className="mt-2 grid grid-cols-3 gap-1.5">
          {([["GUINADA (Y)", yaw, setYaw, [0, 90, 180, 270]], ["ARFAGEM (X)", pitch, setPitch, [0, 90, -90, 180]], ["ROLAGEM (Z)", roll, setRoll, [0, 90, -90, 180]]] as const).map(([l, v, set, opts]) => (
            <label key={l} className="block">
              <span className="mb-0.5 block text-[8px] font-bold tracking-wider text-slate-500">{l}</span>
              <select value={v} onChange={(e) => set(Number(e.target.value))} className="w-full rounded border border-slate-700 bg-slate-950 px-1 py-1 text-[10px] text-slate-200">
                {opts.map((o) => <option key={o} value={o}>{o}°</option>)}
                {!opts.includes(v as never) && <option value={v}>{v}° (slider)</option>}
              </select>
            </label>
          ))}
        </div>
        <p className="mt-1 text-[8px] leading-3 text-slate-500">Orientação aplicada ao GLB para o nariz apontar para −Z (convenção glTF: frente em +Z → guinada 180°). A guinada também gira pelo slider ROTAÇÃO junto da escala, girando o display em tempo real; presets e slider são o mesmo valor. Escala ×{p.scale.toLocaleString("pt-BR", { maximumFractionDigits: 4 })} vem da calibração/medida real do Inspector e é gravada no manifesto. Confira em TESTAR VERSÃO.</p>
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
        <button data-testid="catalog-save" disabled={!canSave || Boolean(busy)} onClick={() => void save()} className={`${btn} mt-2 w-full border-fuchsia-500/70 bg-fuchsia-500/15 py-2 text-[10px] text-fuchsia-200 hover:bg-fuchsia-500/25`}>
          <Save size={12} /> SALVAR NO CATÁLOGO{dirty && hasActive && !hasModel ? " ● alterações" : ""}
        </button>
        {!hasModel && hasActive && <p className="mt-1 text-[8px] text-slate-500">Aeronave já no catálogo: qualquer alteração (luzes, descrição, parâmetros, nome, articulações, orientação) pode ser salva — cria nova versão reusando o GLB ativo, sem reimportar.</p>}
        {!canSave && <p className="mt-1 text-[8px] text-slate-500">Importe um GLB/GLTF para salvar uma nova versão.</p>}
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
          <span>VERSÕES — {isNew ? custom.short || custom.name || "nova" : spec.short}</span>
          <button onClick={() => void refreshEntry(effectiveId)} className="text-slate-500 hover:text-slate-200" title="Atualizar"><RefreshCw size={10} /></button>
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
                <button onClick={() => void act(`Ativando v${v.version}…`, () => activateVersionRemote(effectiveId, v.version), `Versão ${v.version} ATIVA — o hangar e o voo passam a usá-la.`)} disabled={Boolean(busy)} className={`${btn} border-emerald-700 bg-emerald-950/50 px-1.5 py-1 text-emerald-300 hover:border-emerald-400`}><Power size={10} /> ATIVAR</button>
              )}
              <button data-testid={`catalog-delete-version-${v.version}`} onClick={() => setConfirmDeleteVersion(confirmDeleteVersion === v.version ? null : v.version)} disabled={Boolean(busy)} className={`${btn} border-red-900/70 bg-red-950/30 px-1.5 py-1 text-red-300 hover:border-red-500`} title={`Excluir somente a versão ${v.version}`}><Trash2 size={10} /></button>
            </div>
          ))}
        </div>
        {confirmDeleteVersion !== null && entry?.versions.some((v) => v.version === confirmDeleteVersion) && (() => {
          const v = entry.versions.find((x) => x.version === confirmDeleteVersion)!;
          const isActive = entry.activeVersion === v.version || v.status === "active";
          const only = entry.versions.length === 1;
          const blocked = isActive && !only;
          return (
            <div className="mt-1.5 rounded border border-red-700/70 bg-red-950/40 p-2" data-testid="catalog-delete-version-confirm">
              <p className="text-[9px] leading-4 text-red-200">
                {blocked
                  ? <>A <b>versão {v.version}</b> está <b>ATIVA</b> e há outras versões: ative outra versão antes de excluir esta, para a aeronave não ficar sem modelo no hangar.</>
                  : <>Excluir <b>somente a versão {v.version}</b> ({STATUS[v.status][0].toLowerCase()}, {mb(v.fileSize)})? O GLB, as texturas e o manifesto dela serão apagados do banco; as outras versões{isCustomAircraftId(effectiveId) ? " e os parâmetros da aeronave" : ""} ficam intactos.
                    {only && (isCustomAircraftId(effectiveId)
                      ? " É a ÚNICA versão: a aeronave fica sem GLB e sai do hangar até salvar/ativar de novo — os parâmetros NÃO são apagados."
                      : " É a ÚNICA versão: a aeronave fica sem GLB e o hangar volta ao modelo procedural.")}</>}
              </p>
              <div className="mt-1.5 flex gap-1.5">
                {!blocked && (
                  <button
                    data-testid="catalog-delete-version-yes"
                    disabled={Boolean(busy)}
                    onClick={() => {
                      setAdminToken(token.trim());
                      void act(`Excluindo versão ${v.version}…`, async () => {
                        await deleteVersionRemote(effectiveId, v.version);
                        setConfirmDeleteVersion(null);
                      }, `Versão ${v.version} excluída do catálogo.`);
                    }}
                    className={`${btn} flex-1 border-red-500 bg-red-700 text-white hover:bg-red-600`}
                  >SIM, EXCLUIR v{v.version}</button>
                )}
                <button onClick={() => setConfirmDeleteVersion(null)} className={`${btn} flex-1 border-slate-700 bg-slate-900 text-slate-300`}>{blocked ? "ENTENDI" : "CANCELAR"}</button>
              </div>
            </div>
          );
        })()}
        <button
          data-testid="catalog-rollback"
          onClick={() => void act("Voltando à versão anterior…", () => rollbackRemote(effectiveId), "Versão anterior reativada.")}
          disabled={!canRollback || Boolean(busy)}
          className={`${btn} mt-2 w-full border-amber-700/70 bg-amber-950/30 text-amber-300 hover:border-amber-400`}
        >
          <RotateCcw size={10} /> VOLTAR À VERSÃO ANTERIOR
        </button>
        {(entry?.versions.length || isCustomAircraftId(aircraftId)) && (
          <div className="mt-2 border-t border-red-900/50 pt-2">
            {!confirmDelete ? (
              <button
                data-testid="catalog-delete"
                onClick={() => setConfirmDelete(true)}
                disabled={Boolean(busy)}
                className={`${btn} w-full border-red-800/70 bg-red-950/30 text-red-300 hover:border-red-500`}
              >
                <Trash2 size={10} /> EXCLUIR A AERONAVE DO CATÁLOGO
              </button>
            ) : (
              <div className="rounded border border-red-700/70 bg-red-950/40 p-2">
                <p className="text-[9px] leading-4 text-red-200">
                  Excluir a aeronave <b>{isNew ? custom.name || effectiveId : spec.name}</b> do catálogo/banco?
                  {isCustomAircraftId(aircraftId)
                    ? " A aeronave nova, o GLB e os parâmetros serão apagados e ela sai do hangar."
                    : " Todas as versões do GLB serão apagadas; a aeronave procedural continua no simulador."}
                </p>
                <div className="mt-1.5 flex gap-1.5">
                  <button
                    data-testid="catalog-delete-confirm"
                    disabled={Boolean(busy)}
                    onClick={() => {
                      setAdminToken(token.trim());
                      void act("Excluindo a aeronave do catálogo…", async () => {
                        await deleteAircraftRemote(effectiveId);
                        setConfirmDelete(false);
                        setEntry(null);
                        if (isCustomAircraftId(aircraftId)) setAircraftId("f16");
                      }, "Aeronave excluída do catálogo.");
                    }}
                    className={`${btn} flex-1 border-red-500 bg-red-700 text-white hover:bg-red-600`}
                  >SIM, EXCLUIR A AERONAVE</button>
                  <button onClick={() => setConfirmDelete(false)} className={`${btn} flex-1 border-slate-700 bg-slate-900 text-slate-300`}>CANCELAR</button>
                </div>
              </div>
            )}
          </div>
        )}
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

/** Parâmetros da aeronave nova: nome/modelo, tanque, armadura, manobrabilidade e o resto das opções das aeronaves atuais. */
function CustomSpecForm({ custom, setCustom, effectiveId }: { custom: CustomAircraftParams; setCustom: React.Dispatch<React.SetStateAction<CustomAircraftParams>>; effectiveId: string }) {
  const set = (patch: Partial<CustomAircraftParams>) => setCustom((c) => ({ ...c, ...patch }));
  const num = (label: string, key: keyof CustomAircraftParams, step = 1) => (
    <label className="block">
      <span className="mb-0.5 block text-[8px] font-bold tracking-wider text-slate-500">{label}</span>
      <input
        type="number" step={step} value={(custom[key] as number | undefined) ?? ""}
        onChange={(e) => set({ [key]: e.target.value === "" ? undefined : Number(e.target.value) } as Partial<CustomAircraftParams>)}
        className="w-full rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-[10px] text-slate-200"
      />
    </label>
  );
  const txt = (label: string, key: keyof CustomAircraftParams) => (
    <label className="block">
      <span className="mb-0.5 block text-[8px] font-bold tracking-wider text-slate-500">{label}</span>
      <input value={(custom[key] as string | undefined) ?? ""} onChange={(e) => set({ [key]: e.target.value } as Partial<CustomAircraftParams>)} className="w-full rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-[10px] text-slate-200" />
    </label>
  );
  const chk = (label: string, key: keyof CustomAircraftParams) => (
    <label className="flex items-center gap-1.5 text-[9px] text-slate-300">
      <input type="checkbox" checked={Boolean(custom[key])} onChange={(e) => set({ [key]: e.target.checked } as Partial<CustomAircraftParams>)} className="accent-fuchsia-500" />
      {label}
    </label>
  );
  return (
    <div className="mt-2 space-y-2 rounded border border-fuchsia-800/50 bg-fuchsia-950/20 p-2" data-testid="custom-spec-form">
      <div className="text-[9px] font-bold tracking-widest text-fuchsia-300">AERONAVE NOVA — <span className="font-mono normal-case">{effectiveId}</span></div>
      {(() => { const ef = specFromCustom(effectiveId, custom); return (
        <div className="rounded border border-slate-800 bg-slate-950/60 px-2 py-1 text-[9px] leading-relaxed text-slate-400" data-testid="custom-effective">
          Efetivo em voo: área alar <b className="text-slate-200">{ef.wingArea.toFixed(1)} m²</b>{custom.wingArea !== undefined && Math.abs(ef.wingArea - custom.wingArea) > 0.05 ? ` (declarada ${custom.wingArea}, ajustada pela massa/estol)` : ""} · massa ref. <b className="text-slate-200">{Math.round(ef.mass).toLocaleString("pt-BR")} kg</b> · limite <b className="text-slate-200">{ef.gLimit}G</b> · arfagem <b className="text-slate-200">{ef.pitchRate.toFixed(2)} rad/s</b> · teto <b className="text-slate-200">{ef.ceilingFt.toLocaleString("pt-BR")} ft</b>{custom.ceilingFt !== undefined && ef.ceilingFt !== custom.ceilingFt ? ` (declarado ${custom.ceilingFt.toLocaleString("pt-BR")})` : ""}
        </div> ); })()}
      <div className="grid grid-cols-2 gap-1.5">
        {txt("NOME", "name")}
        {txt("MODELO (curto)", "short")}
        {txt("FUNÇÃO", "role")}
        {txt("NAÇÃO", "nation")}
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {num("TANQUE (kg)", "fuelKg")}
        {num("ARMADURA (hp)", "hp")}
        {num("LIMITE G", "gLimit", 0.5)}
        {num("ARFAGEM (rad/s)", "pitchRate", 0.05)}
        {num("ROLAGEM (rad/s)", "rollRate", 0.1)}
        {num("GUINADA (rad/s)", "yawRate", 0.05)}
        {num("MASSA (kg)", "mass")}
        {num("MASSA SECA (kg)", "dryMass")}
        {num("ÁREA ALAR (m²)", "wingArea")}
        {num("EMPUXO (N)", "thrust", 1000)}
        {num("EMPUXO PÓS-COMB. (N)", "abThrust", 1000)}
        {num("V. MÁX (m/s)", "maxSpeed")}
        {num("ESTOL (m/s)", "stallSpeed")}
        {num("COMPRIMENTO (m)", "length", 0.1)}
        {num("ENVERGADURA (m)", "span", 0.1)}
        {num("ALT. TREM (m)", "gearHeight", 0.1)}
        {num("TETO (ft)", "ceilingFt", 1000)}
        {num("V. MÁX (km/h)", "topKmh")}
      </div>
      <div className="grid grid-cols-4 gap-1.5">
        {(["cannon", "bomb", "missileIR", "missileRAD"] as const).map((k) => (
          <label key={k} className="block">
            <span className="mb-0.5 block text-[8px] font-bold tracking-wider text-slate-500">{k === "cannon" ? "CANHÃO" : k === "bomb" ? "BOMBAS" : k === "missileIR" ? "MÍSSIL IR" : "MÍSSIL RÁDIO"}</span>
            <input type="number" value={custom.loadout?.[k] ?? 0} onChange={(e) => set({ loadout: { cannon: 0, bomb: 0, missileIR: 0, missileRAD: 0, ...custom.loadout, [k]: Number(e.target.value) || 0 } })} className="w-full rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-[10px] text-slate-200" />
          </label>
        ))}
      </div>
      <div className="grid grid-cols-4 gap-1.5">
        {(["speed", "agility", "firepower", "armor"] as const).map((k) => (
          <label key={k} className="block">
            <span className="mb-0.5 block text-[8px] font-bold tracking-wider text-slate-500">{k === "speed" ? "VELOC." : k === "agility" ? "AGILID." : k === "firepower" ? "FOGO" : "RESIST."} 0-100</span>
            <input type="number" min={0} max={100} value={custom.stats?.[k] ?? 50} onChange={(e) => set({ stats: { speed: 50, agility: 50, firepower: 50, armor: 50, ...custom.stats, [k]: Math.max(0, Math.min(100, Number(e.target.value) || 0)) } })} className="w-full rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-[10px] text-slate-200" />
          </label>
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {chk("pós-combustão", "afterburner")}
        {chk("trem fixo", "fixedGear")}
        {chk("hélice", "propeller")}
        {chk("supersônico", "supersonic")}
        {chk("mira", "gunsight")}
        <label className="flex items-center gap-1.5 text-[9px] text-slate-300">
          painel
          <select value={custom.panel ?? "mfd"} onChange={(e) => set({ panel: e.target.value as CustomAircraftParams["panel"] })} className="rounded border border-slate-700 bg-slate-950 px-1 py-0.5 text-[9px] text-slate-200">
            <option value="mfd">MFD</option>
            <option value="steam">analógico</option>
            <option value="glass">glass</option>
          </select>
        </label>
      </div>
      <label className="block">
        <span className="mb-0.5 block text-[8px] font-bold tracking-wider text-slate-500">DESCRIÇÃO (hangar)</span>
        <textarea value={custom.desc ?? ""} onChange={(e) => set({ desc: e.target.value })} rows={2} className="w-full rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-[10px] text-slate-200" />
      </label>
      <LlmSpecBox custom={custom} setCustom={setCustom} />
      <p className="text-[8px] leading-3 text-slate-500">Salvar no catálogo grava o GLB e estes parâmetros; depois de ATIVAR, a aeronave aparece no hangar e pode voar. Dá para salvar/ler tudo em arquivo com SALVAR CONFIG / LER CONFIG.</p>
    </div>
  );
}

/**
 * DADOS PARA LLM: exporta o formulário (JSON legível com instruções embutidas)
 * p/ colar numa LLM e pedir os dados reais; importa a resposta (arquivo ou
 * texto colado) validando campo a campo. Só preenche o formulário p/ revisão —
 * salvar continua sendo o botão SALVAR NO CATÁLOGO.
 */
function LlmSpecBox({ custom, setCustom }: { custom: CustomAircraftParams; setCustom: React.Dispatch<React.SetStateAction<CustomAircraftParams>> }) {
  const [text, setText] = useState("");
  const [result, setResult] = useState<LlmImportResult | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const exportText = () => JSON.stringify(buildLlmSpecExport(custom), null, 2);
  const fileName = () => `dados-llm-${(custom.short || custom.name || "aeronave").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "aeronave"}.json`;

  const download = () => {
    const url = URL.createObjectURL(new Blob([exportText()], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName();
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    setNote("Arquivo exportado: cole o conteúdo numa LLM, peça os dados reais e importe a resposta aqui.");
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(exportText());
      setNote("Copiado: cole numa LLM, peça os dados reais e importe a resposta aqui.");
    } catch {
      setText(exportText());
      setNote("Não deu para copiar automaticamente — o texto está na caixa abaixo, copie manualmente.");
    }
  };
  const apply = (raw: string) => {
    const r = applyLlmSpec(custom, raw);
    // o texto colado é substituído pelo JSON limpo na própria caixa
    if (r.cleanedText) setText(r.cleanedText);
    setResult(r);
    setNote(null);
    if (!r.error && r.applied.length) setCustom(r.custom);
  };

  return (
    <div className="space-y-1.5 rounded border border-sky-800/50 bg-sky-950/20 p-2" data-testid="llm-spec-box">
      <div className="flex items-center gap-1.5 text-[9px] font-bold tracking-widest text-sky-300">
        <Bot size={11} /> DADOS PARA LLM
      </div>
      <p className="text-[8px] leading-3 text-slate-400">
        Exporte/copie, cole numa LLM para ela pesquisar os dados reais e preencher o JSON, depois importe a
        resposta (arquivo ou texto colado). Importar só preenche o formulário para revisão — não salva nada.
      </p>
      <div className="flex flex-wrap gap-1.5">
        <button onClick={download} className={`${btn} border-sky-700 bg-sky-950/50 text-sky-200 hover:border-sky-400`} data-testid="llm-export">
          <Download size={10} /> EXPORTAR P/ LLM
        </button>
        <button onClick={() => void copy()} className={`${btn} border-sky-700 bg-sky-950/50 text-sky-200 hover:border-sky-400`} data-testid="llm-copy">
          <Copy size={10} /> COPIAR P/ LLM
        </button>
        <button onClick={() => fileRef.current?.click()} className={`${btn} border-emerald-700 bg-emerald-950/50 text-emerald-200 hover:border-emerald-400`} data-testid="llm-import-file">
          <Upload size={10} /> IMPORTAR ARQUIVO DA LLM
        </button>
        <input
          ref={fileRef} type="file" accept=".json,application/json,text/plain" className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void file.text().then(apply, () => setResult({ custom, applied: [], ignored: [], warnings: [], cleaningNotes: [], error: "não foi possível ler o arquivo" }));
          }}
        />
      </div>
      <textarea
        value={text} onChange={(e) => setText(e.target.value)} rows={3} spellCheck={false}
        onPaste={(e) => {
          // colou resposta suja da LLM: a caixa mostra direto o JSON limpo
          const pasted = e.clipboardData.getData("text");
          if (!pasted) return;
          const clean = cleanLlmSpecText(pasted);
          if (clean.changed && clean.text.includes("{")) {
            e.preventDefault();
            setText(clean.text);
            setNote(`Resposta limpa ao colar: ${clean.notes.join("; ")}. Confira e aplique.`);
          }
        }}
        placeholder="…ou cole aqui a resposta da LLM (JSON) e aplique"
        className="w-full rounded border border-slate-700 bg-slate-950 px-1.5 py-1 font-mono text-[9px] leading-3 text-slate-200 outline-none focus:border-sky-500"
        data-testid="llm-import-text"
      />
      <button onClick={() => apply(text)} disabled={!text.trim()} className={`${btn} w-full border-emerald-700 bg-emerald-950/50 text-emerald-200 hover:border-emerald-400`} data-testid="llm-import-apply">
        <Upload size={10} /> IMPORTAR TEXTO COLADO DA LLM
      </button>
      {note && <p className="text-[8px] leading-3 text-sky-200">{note}</p>}
      {result?.error && (
        <p className="rounded border border-red-700/60 bg-red-950/40 px-2 py-1 text-[8px] leading-3 text-red-200" data-testid="llm-result">
          Não importou: {result.error}. Confira se colou o JSON completo da resposta.
        </p>
      )}
      {result && !result.error && (
        <div className="space-y-0.5 rounded border border-slate-700 bg-slate-950/60 px-2 py-1.5 text-[8px] leading-3" data-testid="llm-result">
          <p className={result.applied.length ? "text-emerald-300" : "text-amber-300"}>
            {result.applied.length
              ? `Aplicados ${result.applied.length} campo(s) no formulário: ${result.applied.join(", ")}. Revise e salve no catálogo quando estiver certo.`
              : "Nenhum campo aplicado — o formulário ficou como estava."}
          </p>
          {result.ignored.map((i) => (
            <p key={i.field} className="text-amber-300">Ignorado — {i.label} ({i.field}): {i.reason}.</p>
          ))}
          {result.warnings.map((w) => (
            <p key={w} className="text-amber-300">Aviso: {w}</p>
          ))}
        </div>
      )}
    </div>
  );
}
