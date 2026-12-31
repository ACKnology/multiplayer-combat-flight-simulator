"use client";
/**
 * AircraftInspector — visualizador e analisador de aeronaves:
 *  - entradas do Registry (procedurais e GLB do servidor)
 *  - importação LOCAL de GLB/GLTF (arquivos do computador/celular, sem upload)
 * Câmera orbital com predefinições, perspectiva/ortográfica, modos de exibição,
 * iluminação/ambiente, hierarquia com visibilidade, seleção destacada, stats
 * geométricas com calibração de escala, inspeção PBR com thumbnails de texturas,
 * laboratório de animações e descarte rigoroso de recursos ao trocar de modelo.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { RGBELoader } from "three/examples/jsm/loaders/RGBELoader.js";
import { safeListAircraft, checkAvailability, modelUrl, type RegistryEntry } from "@/lib/aircraft/registry";
import { buildProceduralVisual, buildGlbVisual, type AircraftVisualInstance } from "@/lib/aircraft/visual";
import { inspectionOf, type InspectionResult } from "@/lib/aircraft/discovery";
import type { ControlChannel, DiscoveryStatus } from "@/lib/aircraft/types";
import {
  importFiles, disposeImported, computeStats, autoUnitFactor, materialTextureSlots,
  type ModelStats, type ImportResult,
} from "@/lib/aircraft/glbImport";
import {
  X, Play, Square, RefreshCw, ChevronDown, ChevronRight, AlertTriangle, Crosshair, Boxes, Wrench,
  Upload, Download, Trash2, Eye, EyeOff, Camera, Lightbulb, Grid3x3, SunMedium, Film, Gauge, FolderOpen, RotateCw, GripVertical, Undo2, Redo2,
} from "lucide-react";
import {
  ArticulationEngine, suggestArticulations, loadLabSession, saveLabSession, toArticulationState,
  type ArticulationDef, type LabConfig, type VehicleType,
} from "@/lib/aircraft/articulation";
import AnimationLab from "./AnimationLab";
import FilterableSelect from "./FilterableSelect";
import CatalogPanel, { type ImportedConfig } from "./CatalogPanel";
import { loadCatalog, refFromEntry, listInspectorHistory, appendInspectorHistory, type CatalogEntryDto } from "@/lib/aircraft/catalog/client";
import {
  describeSnapshotDiff, groupHistoryByDay, snapshotKey, loadLocalHistory, appendLocalHistory,
  type InspectorHistoryEntry,
} from "@/lib/aircraft/inspectorHistory";
import { createAircraftVisual } from "@/lib/aircraft/factory";
import { detectManifestPoints } from "@/lib/aircraft/catalog/detectPoints";
import { validateManifest, DEFAULT_LIGHT_DIRECTION, lightAimVector, lightModeOf, clampLightCone, sanitizeLightFields, clampLightIntensity, clampLightHalo, clampLightLens, sanitizeCockpit, sanitizeNodeOffset, COCKPIT_EYE_LIMIT, type ManifestCockpit, type ManifestEmitter, type ManifestLight, type LightKind, type LightMode, type Vec3 } from "@/lib/aircraft/catalog/manifest";
import { adjustBoundPointAxis, bindPoint, boundWorldPosition, glbPositionOfBound, nodeLocalQuaternion, nodeLocalDeltaQuaternion, unbindPoint } from "@/lib/aircraft/nodeBinding";
import { registerCustomSpecs, type CustomAircraftParams } from "@/sim/aircraft";
import { groundOffsetY, scaleFactorForMeasure, MEASURE_AXIS_INDEX, type MeasureAxis } from "@/lib/aircraft/grounding";
import { clampOrientation, clampPanelWidth, yawSliderValue, DEFAULT_ORIENTATION, PANEL_DEFAULT_W, PANEL_WIDTH_KEY, type Orientation } from "@/lib/aircraft/inspectorUi";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { aircraftLightGroup, beaconOnAt, strobeOnAt } from "@/sim/models";
import { findArticulationForChain, isClickGesture, pickAnchorId, resolvePickTag, type InspectorPick, type PickTag } from "@/lib/aircraft/inspectorPick";
import {
  applySeparations, separateObjects, regroupSeparation, findSeparatedNode, findSeparationNodeById, renameSeparationNode, nodeRefOf, cutMeshByPlane, clipGeometryByPlane,
  cutMeshByRegion, splitGeometryByRegion,
  allNodeNames, separationIdOf, sanitizeSeparations, uniqueSeparationName, nextSeparationId,
  type SeparationDef, type MeshRegionDef,
} from "@/lib/aircraft/separation";
import {
  ensureUniqueTreeIds, flattenTree, moveTreeItem, moveTreeItemBy, normalizeTreeOrder,
  removeTreeItem, subtreeIds, type DropZone,
} from "@/lib/aircraft/elementTree";

/**
 * Pose de REPOUSO do nó no referencial do modelo (referência do delta que
 * gira feixe/chama presos ao nó). Nunca a pose do instante: remontar a
 * prévia com o trem recolhido e depois baixar girava a direção configurada
 * junto (luz de pouso apontando para baixo — relato do Chris).
 */
function restLocalQuatOf(model: THREE.Object3D, art: ArticulationEngine | null, node: THREE.Object3D): THREE.Quaternion {
  if (!art) return nodeLocalQuaternion(node, model);
  model.updateWorldMatrix(true, false);
  const modelQ = model.getWorldQuaternion(new THREE.Quaternion());
  return modelQ.invert().multiply(art.restWorldQuaternion(node));
}

/** marcador discreto de edição p/ fonte invisível (não perder a luz de vista) */
function discreetMarker(color: number): THREE.Mesh {
  const m = new THREE.Mesh(
    new THREE.SphereGeometry(0.07, 10, 8),
    new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.4, wireframe: true })
  );
  m.renderOrder = 999;
  m.name = "__light_source_marker";
  return m;
}

/** Etiqueta de clique-para-selecionar num marcador do display (luz/exaustão/olho). */
function tagPick(obj: THREE.Object3D, tag: PickTag): void {
  obj.traverse((o) => { o.userData.inspectorPick = tag; });
}

/** Anel âmbar em volta do objeto selecionado pelo clique no cenário. */
function pickRing(radius = 0.34): THREE.Mesh {
  const m = new THREE.Mesh(
    new THREE.SphereGeometry(radius, 18, 12),
    new THREE.MeshBasicMaterial({ color: 0xf59e0b, depthTest: false, transparent: true, opacity: 0.9, wireframe: true })
  );
  m.renderOrder = 1002;
  m.name = "__pick_ring";
  return m;
}

interface Props {
  entry?: RegistryEntry | null;
  /** id inicial no catálogo (ex.: custom-* sem entrada no Registry, vindo de /aircraft) */
  initialAircraftId?: string;
  /** fonte inicial no display (item Procedural abre procedural mesmo com GLB ativo) */
  initialSource?: "procedural" | "imported";
  /** abre direto no importador local (botão "Importar aeronave") */
  startLocal?: boolean;
  onClose: () => void;
}

interface ChannelRow {
  channel: ControlChannel;
  node: string | null;
  confidence: number;
  status: DiscoveryStatus;
  source: string;
}
type DisplayMode = "original" | "wireframe" | "normals" | "neutral" | "texture";
type ViewPreset = "persp" | "front" | "rear" | "left" | "right" | "top";
interface TreeNode {
  name: string; id: string; kind: string; mesh: boolean; triangles: number; visible: boolean; children: TreeNode[];
}

const STATUS_COLOR: Record<DiscoveryStatus, string> = {
  confirmed: "bg-emerald-500/20 text-emerald-300",
  probable: "bg-amber-500/20 text-amber-300",
  ambiguous: "bg-orange-500/20 text-orange-300",
  unidentified: "bg-slate-700/60 text-slate-400",
};

const fmt = (n: number, d = 0) => n.toLocaleString("pt-BR", { maximumFractionDigits: d, minimumFractionDigits: d });

function kindOf(o: THREE.Object3D): string {
  if ((o as THREE.SkinnedMesh).isSkinnedMesh) return "SkinnedMesh";
  if ((o as THREE.Bone).isBone) return "Bone";
  if ((o as THREE.Mesh).isMesh) return "Mesh";
  if ((o as THREE.Camera).isCamera) return "Camera";
  if ((o as THREE.Light).isLight) return "Luz";
  if ((o as THREE.Group).isGroup) return o.type === "Scene" ? "Scene" : "Grupo";
  return o.type;
}

/** thumbnail 64px do mapa de uma textura (image decodificada) */
function Thumb({ tex }: { tex: THREE.Texture }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    const img = tex.image as HTMLImageElement | ImageBitmap | undefined;
    if (!cv || !img) return;
    const w = (img as HTMLImageElement).width ?? (img as ImageBitmap).width ?? 0;
    const h = (img as HTMLImageElement).height ?? (img as ImageBitmap).height ?? 0;
    if (!w || !h) return;
    const S = 64;
    cv.width = S; cv.height = S;
    const c = cv.getContext("2d");
    if (!c) return;
    c.fillStyle = "#0b1220";
    c.fillRect(0, 0, S, S);
    const s = Math.min(S / w, S / h);
    try {
      c.drawImage(img as CanvasImageSource, (S - w * s) / 2, (S - h * s) / 2, w * s, h * s);
    } catch {
      /* formato não desenhável */
    }
  }, [tex]);
  const has = Boolean((tex.image as { width?: number } | undefined)?.width);
  return <canvas ref={ref} className={`h-16 w-16 rounded border border-slate-700 bg-slate-900 ${has ? "" : "opacity-30"}`} />;
}

/**
 * ROTAÇÃO (guinada Y): slider 0–360 + caixa de valor exato, junto da escala.
 * Gira o display em tempo real e é o mesmo orientation.y dos presets do
 * CATÁLOGO, do manifesto salvo e do voo. Arfagem/rolagem ficam nos presets.
 */
function RotationControl({ orientation, onChange }: {
  orientation: Orientation;
  onChange: (o: Orientation, source: "manual" | "catalog-load") => void;
}) {
  const [text, setText] = useState(String(orientation.y));
  const focusedRef = useRef(false);
  useEffect(() => {
    if (!focusedRef.current) setText(String(orientation.y));
  }, [orientation.y]);
  const setYaw = (y: number) => onChange({ ...orientation, y }, "manual");
  return (
    <div
      className="flex items-center gap-1 rounded border border-slate-700 bg-slate-950/85 px-2 py-1 text-slate-300 backdrop-blur"
      title="Rotação do modelo (guinada Y, graus): gira o display e grava no catálogo/configuração. 180° = nariz para −Z (padrão glTF)"
      data-testid="rotation-control"
    >
      <RotateCw size={9} />
      <span className="font-bold">ROTAÇÃO</span>
      <input
        type="range" min={0} max={360} step={0.5} value={yawSliderValue(orientation.y)}
        onChange={(e) => setYaw(Number(e.target.value))}
        className="w-24 accent-amber-400"
        aria-label="Rotação (guinada) em graus"
        data-testid="rotation-slider"
      />
      <input
        type="number" min={-360} max={360} step={0.1} value={text}
        onFocus={() => { focusedRef.current = true; }}
        onBlur={() => { focusedRef.current = false; setText(String(orientation.y)); }}
        onChange={(e) => {
          setText(e.target.value);
          const v = Number(e.target.value.replace(",", "."));
          if (e.target.value.trim() && Number.isFinite(v)) setYaw(Math.max(-360, Math.min(360, v)));
        }}
        className="w-14 rounded border border-slate-700 bg-slate-950 px-1 py-0.5 font-mono text-[9px] text-amber-200 outline-none focus:border-amber-400"
        aria-label="Rotação exata em graus"
        data-testid="rotation-value"
      />
      <span className="font-mono text-[8px] text-slate-500">°</span>
    </div>
  );
}

/** Campo X/Y/Z da câmera do cockpit: texto local enquanto digita (aceita "-"), valor ao vivo na prévia. */
function EyeAxisInput({ axis, value, onChange }: { axis: string; value: number | null; onChange: (v: number) => void }) {
  const [text, setText] = useState(value === null ? "" : String(value));
  const focusedRef = useRef(false);
  useEffect(() => {
    if (!focusedRef.current) setText(value === null ? "" : String(value));
  }, [value]);
  return (
    <label className="flex items-center gap-1 font-mono text-[8px] text-slate-500">
      {axis}
      <input
        type="number" step={0.05} value={text} placeholder="padrão"
        onFocus={() => { focusedRef.current = true; }}
        onBlur={() => { focusedRef.current = false; setText(value === null ? "" : String(value)); }}
        onChange={(e) => {
          setText(e.target.value);
          const v = Number(e.target.value.replace(",", "."));
          if (e.target.value.trim() && Number.isFinite(v)) onChange(v);
        }}
        className="w-full rounded border border-cyan-900 bg-slate-950 px-1 py-0.5 text-[9px] text-cyan-100"
        aria-label={`Câmera do cockpit ${axis}`}
        data-testid={`cockpit-eye-${axis}`}
      />
    </label>
  );
}

export default function AircraftInspector({ entry, initialAircraftId, initialSource, startLocal, onClose }: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const hdrInputRef = useRef<HTMLInputElement | null>(null);
  // barrinha de ações: arrastar com o botão esquerdo desliza (drag-to-scroll);
  // arrasto além do limiar suprime o clique do botão ao soltar
  const actionBarRef = useRef<HTMLDivElement | null>(null);
  const actionDragRef = useRef<{ startX: number; startScroll: number; moved: boolean } | null>(null);

  type Engine = {
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    persp: THREE.PerspectiveCamera;
    ortho: THREE.OrthographicCamera;
    active: "persp" | "ortho";
    controls: OrbitControls;
    key: THREE.DirectionalLight;
    amb: THREE.AmbientLight;
    hemi: THREE.HemisphereLight;
    rim: THREE.DirectionalLight;
    grid: THREE.GridHelper;
    axes: THREE.AxesHelper;
    shadowPlane: THREE.Mesh;
    model: THREE.Object3D | null;
    visual: AircraftVisualInstance | null;
    disposeModel: (() => void) | null;
    box: THREE.Box3 | null;
    highlight: THREE.BoxHelper | null;
    selUuid: string | null;
    mixer: THREE.AnimationMixer | null;
    action: THREE.AnimationAction | null;
    clock: THREE.Clock;
    originals: Map<string, THREE.Material | THREE.Material[]>;
    subs: { normal: THREE.MeshNormalMaterial; neutral: THREE.MeshStandardMaterial; basic: Map<string, THREE.MeshBasicMaterial> };
    pmrem: THREE.PMREMGenerator | null;
    envRT: THREE.WebGLRenderTarget | null;
    raf: number;
    hostW: () => number;
    hostH: () => number;
    clips: THREE.AnimationClip[];
    art: ArticulationEngine | null;
    clipSpeed: number;
    clipPaused: boolean;
    clipLoop: boolean;
    testIv: number;
    testChannel: ControlChannel | null;
    testT: number;
    state: { rollIn: number; pitchIn: number; yawIn: number; flaps: number; spoilerPos: number; gearDown: boolean; propAngle: number };
    /** vista COCKPIT ativa: câmera travada no olho do piloto (sem orbitar) */
    cockpitCam: { pos: THREE.Vector3; quat: THREE.Quaternion; fov: number } | null;
  };
  const engineRef = useRef<Engine | null>(null);
  /** arquivos originais da última importação local (PRD 03: SALVAR NO CATÁLOGO) */
  const sourceFilesRef = useRef<File[] | null>(null);

  const [catalog] = useState<RegistryEntry[]>(() => safeListAircraft());
  const [selectedId, setSelectedId] = useState<string>(entry?.id ?? initialAircraftId ?? catalog[0]?.id ?? "");
  const selected = useMemo(() => catalog.find((c) => c.id === selectedId) ?? null, [catalog, selectedId]);
  const [mode, setMode] = useState<"registry" | "local">(startLocal && (entry === null || entry === undefined) ? "local" : "registry");
  useEffect(() => {
    if (startLocal) setMode("local");
  }, [startLocal]);

  const [loading, setLoading] = useState(false);
  const [loadPct, setLoadPct] = useState(0);
  const [loadStage, setLoadStage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [dragOn, setDragOn] = useState(false);

  const [report, setReport] = useState<InspectionResult | null>(null);
  const [channels, setChannels] = useState<ChannelRow[]>([]);
  const [selectedChannel, setSelectedChannel] = useState<ControlChannel | null>(null);
  const [testing, setTesting] = useState(false);
  const [assetAvailable, setAssetAvailable] = useState<boolean | null>(null);

  const [tree, setTree] = useState<TreeNode[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selNode, setSelNode] = useState<{ uuid: string; name: string; kind: string } | null>(null);
  /** objeto selecionado clicando no cenário 3D (abre o quadrinho dele no painel) */
  const [picked, setPicked] = useState<InspectorPick | null>(null);
  /** articulação a expandir/rolar no AnimationLab (nonce p/ repetir o clique) */
  const [focusArt, setFocusArt] = useState<{ id: string; nonce: number } | null>(null);
  /** modo identificação: hover destaca o mesh e mostra o nome do nó */
  const [identifyOn, setIdentifyOn] = useState(false);
  const [identifyInfo, setIdentifyInfo] = useState<{ name: string; path: string } | null>(null);
  const identifyRef = useRef<{ mesh: THREE.Mesh; material: THREE.Material | THREE.Material[]; box: THREE.BoxHelper } | null>(null);
  /** handler de clique no canvas (atualizado a cada render; o engine monta 1×) */
  const pickAtRef = useRef<((clientX: number, clientY: number) => void) | null>(null);
  const [testLights, setTestLights] = useState(false);
  const [testExhaust, setTestExhaust] = useState(false);
  /** potência do teste de exaustão: 0,15 marcha lenta · 1 máxima · >1 pós-combustão */
  const [exhaustPower, setExhaustPower] = useState(1);
  const [stats, setStats] = useState<ModelStats | null>(null);
  const [calib, setCalib] = useState(1);
  /** escala já embutida no visual carregado (manifesto do GLB do banco); a escala salva = baseScale × calib */
  const [baseScale, setBaseScale] = useState(1);
  const [measureOpen, setMeasureOpen] = useState(false);
  const [measure, setMeasure] = useState<Record<MeasureAxis, string>>({ height: "", length: "", span: "" });
  const [groundTick, setGroundTick] = useState(0);
  // orientação do GLB (graus; y=guinada do slider): estado único p/ display,
  // presets do CATÁLOGO, SALVAR CONFIG/GLB+CONFIG e manifesto/voo
  const [orientation, setOrientation] = useState<Orientation>(DEFAULT_ORIENTATION);
  const orientationRef = useRef(orientation);
  orientationRef.current = orientation;
  /** usuário mexeu no slider/preset: carregamento do catálogo não sobrescreve */
  const orientationDirtyRef = useRef(false);
  /** o que está no display: só GLB local/importado gira; procedural já é orientado */
  const modelKindRef = useRef<"local" | "imported" | "procedural">("procedural");
  // largura do painel lateral (divisória arrastável, persistida)
  const [panelW, setPanelW] = useState(PANEL_DEFAULT_W);
  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(PANEL_WIDTH_KEY));
      if (saved > 0) setPanelW(clampPanelWidth(saved, window.innerWidth));
    } catch { /* sem localStorage: fica o padrão */ }
  }, []);
  const pendingFrameRef = useRef(false);
  const [unitNote, setUnitNote] = useState("");

  const [display, setDisplay] = useState<DisplayMode>("original");
  const [ortho, setOrtho] = useState(false);
  const [bg, setBg] = useState<"dark" | "light" | "grid">("dark");
  const [ambient, setAmbient] = useState(0.65);
  const [keyI, setKeyI] = useState(2.2);
  const [shadows, setShadows] = useState(true);
  const [envOn, setEnvOn] = useState(false);
  const [clips, setClips] = useState<{ name: string; duration: number }[]>([]);
  const [clipIdx, setClipIdx] = useState(-1);
  const [speed, setSpeed] = useState(1);
  const [matInfo, setMatInfo] = useState<{ name: string; type: string; color: string; metal: number | null; rough: number | null; opacity: number; transparent: boolean; slots: { slot: string; size: string }[] }[]>([]);
  const [localName, setLocalName] = useState<string | null>(null);

  const [tab, setTab] = useState<"hier" | "mats" | "anims" | "lab" | "cat" | "hist">("hier");
  // catálogo persistente (GLB do banco + aeronaves novas) e fonte do display
  const [dbCatalog, setDbCatalog] = useState<CatalogEntryDto[]>([]);
  const [dbSource, setDbSource] = useState<"procedural" | "imported">(initialSource ?? "imported");
  const [lights, setLights] = useState<ManifestLight[]>([]);
  // árvore de elementos por tipo (luzes/exaustões): handlezinho reordena,
  // soltar sobre outro agrupa; ordem+parentId salvam e entram no histórico
  const [dragPoint, setDragPoint] = useState<{ kind: "light" | "exhaust"; id: string } | null>(null);
  const [dropPointHint, setDropPointHint] = useState<{ kind: "light" | "exhaust"; id: string; zone: DropZone } | null>(null);
  const [collapsedPoints, setCollapsedPoints] = useState<Set<string>>(new Set());
  /** ajustes de material por nome (roughness/metalness/alpha) */
  const [matOverrides, setMatOverrides] = useState<Record<string, { roughness?: number; metalness?: number; opacity?: number }>>({});
  const matOriginalsRef = useRef(new Map<string, { roughness?: number; metalness?: number; opacity: number; transparent: boolean; depthWrite: boolean }>());
  const [exhausts, setExhausts] = useState<ManifestEmitter[]>([]);
  // câmera do cockpit por aeronave (olho do piloto X/Y/Z no referencial do
  // GLB; eye null = posição padrão atual do simulador, manifestos antigos)
  const [cockpit, setCockpit] = useState<ManifestCockpit>({ eye: null, orientation: { pitch: 0, yaw: 0, roll: 0 }, fov: null, nodes: [] });
  /** vista COCKPIT: display mostra exatamente o que a câmera do cockpit vê */
  const [cockpitView, setCockpitView] = useState(false);
  /** olho estimado p/ prévia quando eye é null (não grava até o usuário mexer) */
  const [eyeEstimate, setEyeEstimate] = useState<Vec3 | null>(null);
  const [importedConfig, setImportedConfig] = useState<ImportedConfig | null>(null);
  const [configMsg, setConfigMsg] = useState<string | null>(null);
  const configInputRef = useRef<HTMLInputElement | null>(null);
  const loadTokenRef = useRef(0);
  const refreshDbCatalog = useCallback(async () => {
    const c = await loadCatalog(true);
    // custom-* mesmo sem customSpec (fallback igual ao do hangar): sem isto a
    // spec não registra e o factory cai no procedural errado
    registerCustomSpecs(
      c.aircraft
        .filter((a) => a.aircraftId.startsWith("custom-"))
        .map((a) => ({ id: a.aircraftId, params: a.customSpec ?? a.active?.manifest?.customSpec ?? { name: a.name || a.aircraftId, short: a.name || a.aircraftId } }))
    );
    setDbCatalog(c.aircraft);
    return c.aircraft;
  }, []);
  useEffect(() => { void refreshDbCatalog(); }, [refreshDbCatalog]);
  const dbEntry = dbCatalog.find((a) => a.aircraftId === selectedId) ?? null;
  const dbRef = refFromEntry(dbEntry);
  const customEntries = dbCatalog.filter((a) => a.aircraftId.startsWith("custom-"));

  // ---------------- laboratório de animações / articulações (PRD 02) ----------------
  const [lab, setLab] = useState<ArticulationDef[]>([]);
  const [labPreset, setLabPreset] = useState<LabConfig["preset"]>("none");
  const [vehicleType, setVehicleType] = useState<VehicleType>("aircraft");
  const [labSessionId, setLabSessionId] = useState("");
  const [clipPaused, setClipPaused] = useState(false);
  const [clipLoop, setClipLoop] = useState(true);
  const [showPivots, setShowPivots] = useState(false);
  const [labMsg, setLabMsg] = useState<string | null>(null);
  // histórico completo de alterações (banco + fallback local), por modelo
  const [histEntries, setHistEntries] = useState<InspectorHistoryEntry[]>([]);
  const [histMsg, setHistMsg] = useState<string | null>(null);
  const [histBusy, setHistBusy] = useState(false);
  /** ponto atual na lista (0 = mais recente); desfazer anda p/ trás, refazer p/ frente */
  const [histPointer, setHistPointer] = useState(0);
  const histLastKeyRef = useRef<string | null>(null);
  const histLoadedForRef = useRef<string>("");
  const histSuppressRef = useRef(false);
  const pendingRestoreRef = useRef<ImportedConfig | null>(null);
  const [manualT, setManualT] = useState(0);
  void manualT;

  // ---------------- separação de elemento/mesh (vista isolada) ----------------
  /** separações salvas do modelo atual (nós novos nomeados; vão p/ sessão/config/catálogo) */
  const [separations, setSeparations] = useState<SeparationDef[]>([]);
  const separationsRef = useRef<SeparationDef[]>([]);
  separationsRef.current = separations;
  type IsoOp = {
    kind: "separate" | "regroup" | "rename" | "cut";
    def: SeparationDef;
    /** nome anterior (rename) p/ atualizar articulações e cancelar */
    oldName?: string;
    /** nome novo (rename de A, B, restante ou nó qualquer) p/ articulações */
    renamedTo?: string;
    undo: () => void;
    redo: () => void;
  };
  /** vista isolada ativa: só o subgrafo deste objeto aparece no display */
  const [isolation, setIsolation] = useState<{ uuid: string; name: string } | null>(null);
  const isoRef = useRef<{
    root: THREE.Object3D;
    /** ramos ocultados ao entrar (restaurados ao voltar) */
    hiddenBranches: { obj: THREE.Object3D; visible: boolean }[];
    /** meshes ocultados pelo olhinho dentro da vista (restaurados ao voltar) */
    hiddenMeshes: Map<string, { obj: THREE.Object3D; visible: boolean }>;
    ops: IsoOp[];
    redoStack: IsoOp[];
    cam: { pos: THREE.Vector3; target: THREE.Vector3 };
  } | null>(null);
  const [isoTick, setIsoTick] = useState(0);
  const bumpIso = () => setIsoTick((x) => x + 1);
  void isoTick;
  /** nome digitado p/ a parte que sai (nó novo separado) */
  const [isoName, setIsoName] = useState("");
  /** nome digitado p/ o OUTRO objeto, o que fica (restante); vazio = mantém */
  const [isoRestName, setIsoRestName] = useState("");
  /** nome digitado p/ renomear o nó selecionado (qualquer nó desta janela) */
  const [renameSelName, setRenameSelName] = useState("");
  /** renomear direto na hierarquia: caixinha inline já preenchida com o
   *  nome atual, cursor no fim (sem selecionar tudo); clicar fora salva
   *  se mudou e não faz nada se não mudou; Enter confirma, Esc cancela.
   *  Sem botões ✓/X (Chris). */
  const [inlineRename, setInlineRename] = useState<{ uuid: string; value: string; original: string } | null>(null);
  const inlineRenameRef = useRef<{ uuid: string; value: string; original: string } | null>(null);
  const [isoSearch, setIsoSearch] = useState("");
  /** meshes marcados p/ separar juntos num mesmo nó novo */
  const [isoChecked, setIsoChecked] = useState<Set<string>>(new Set());
  const [isoMsg, setIsoMsg] = useState<string | null>(null);
  /** função ativa na vista isolada: só a dela aparece (sem caixa que não se aplica) */
  const [isoMode, setIsoMode] = useState<"separar" | "cortar">("separar");
  /** posição da janelinha de isolamento (arrastável pela alça/título; lembrada na sessão) */
  const [isoPanelPos, setIsoPanelPos] = useState<{ x: number; y: number } | null>(() => {
    try { const raw = sessionStorage.getItem("sbvs-iso-panel-pos"); return raw ? JSON.parse(raw) as { x: number; y: number } : null; } catch { return null; }
  });
  const isoPanelDragRef = useRef<{ dx: number; dy: number } | null>(null);
  /** corte de mesh: eixo do plano, posição % na caixa do mesh, nome da 2ª parte */
  const [cutAxis, setCutAxis] = useState<"x" | "y" | "z">("x");
  const [cutPos, setCutPos] = useState(50);
  const [cutNameA, setCutNameA] = useState("");
  const [cutNameB, setCutNameB] = useState("");
  /** inclinação do plano vermelho (graus) e lado que vira a parte B */
  const [cutTilt, setCutTilt] = useState(0);
  const [cutFlip, setCutFlip] = useState(false);
  const [cutPreviewOn, setCutPreviewOn] = useState(true);
  /** ferramenta de corte: plano vermelho, mão livre (laço) ou janela retangular */
  const [cutTool, setCutTool] = useState<"plano" | "mao-livre" | "janela">("plano");
  /** contorno sendo desenhado / desenhado na tela (px relativos ao viewport) */
  const [regionDraw, setRegionDraw] = useState<{ kind: "lasso" | "rect"; points: { x: number; y: number }[]; done: boolean } | null>(null);
  /** região 3D pronta p/ prévia/confirmação (prisma no espaço local do mesh) */
  const [regionReady, setRegionReady] = useState<{ meshUuid: string; region: MeshRegionDef } | null>(null);
  /** MÃO LIVRE/JANELA: sem Ctrl o arrasto gira/move o objeto; segurar
   *  Ctrl desativa a órbita e ativa o desenho; soltar volta a girar. */
  const [ctrlDraw, setCtrlDraw] = useState(false);
  const drawToolActiveRef = useRef(false);
  useEffect(() => {
    drawToolActiveRef.current = !!isolation && isoMode === "cortar" && cutTool !== "plano";
    if (!drawToolActiveRef.current) setCtrlDraw(false);
  }, [isolation, isoMode, cutTool]);
  useEffect(() => {
    const down = (ev: KeyboardEvent) => { if (ev.key === "Control" || ev.key === "Meta") setCtrlDraw(true); };
    const up = (ev: KeyboardEvent) => { if (ev.key === "Control" || ev.key === "Meta") setCtrlDraw(false); };
    const blur = () => setCtrlDraw(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);


  // ---------------- engine persistente (monta 1×) ----------------
  useEffect(() => {
    const hostEl = document.createElement("div");
    hostEl.style.cssText = "position:absolute;inset:0;overflow:hidden;";
    hostRef.current?.appendChild(hostEl);
    canvasHostRef.current = hostEl;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.domElement.style.cssText = "width:100%;height:100%;display:block;touch-action:none;";
    hostEl.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b1220);
    const amb = new THREE.AmbientLight(0xbfd6ff, 0.65);
    const hemi = new THREE.HemisphereLight(0xbfd6ff, 0x3a3426, 0.5);
    const key = new THREE.DirectionalLight(0xfff4e0, 2.2);
    key.position.set(8, 14, 6);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    const ksc = key.shadow.camera;
    ksc.left = -20; ksc.right = 20; ksc.top = 20; ksc.bottom = -20; ksc.near = 1; ksc.far = 80;
    const rim = new THREE.DirectionalLight(0x66aaff, 0.8);
    rim.position.set(-8, 4, -7);
    scene.add(amb, hemi, key, key.target, rim);
    const grid = new THREE.GridHelper(60, 60, 0x334155, 0x1e293b);
    scene.add(grid);
    const axes = new THREE.AxesHelper(3);
    // rótulos X/Y/Z nas pontas do eixozinho, cada letra na cor do seu eixo
    // (cores padrão do AxesHelper), legíveis de qualquer ângulo (sprite)
    for (const [letter, color, pos] of [
      ["X", "#ff4444", new THREE.Vector3(3.45, 0, 0)],
      ["Y", "#44dd44", new THREE.Vector3(0, 3.45, 0)],
      ["Z", "#4488ff", new THREE.Vector3(0, 0, 3.45)],
    ] as const) {
      const cv = document.createElement("canvas");
      cv.width = cv.height = 128;
      const cx = cv.getContext("2d")!;
      cx.font = "bold 96px system-ui, sans-serif";
      cx.textAlign = "center";
      cx.textBaseline = "middle";
      cx.lineWidth = 10;
      cx.strokeStyle = "rgba(2,6,16,0.9)";
      cx.strokeText(letter, 64, 68);
      cx.fillStyle = color;
      cx.fillText(letter, 64, 68);
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, opacity: 0.75 }));
      sprite.position.copy(pos);
      sprite.scale.setScalar(0.38); // bem discreto, só para identificar o eixo
      sprite.renderOrder = 999;
      axes.add(sprite); // acompanha a visibilidade do eixozinho (cockpit/miniatura escondem)
    }
    scene.add(axes);
    const shadowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(120, 120).rotateX(-Math.PI / 2),
      new THREE.ShadowMaterial({ opacity: 0.32 })
    );
    shadowPlane.receiveShadow = true;
    scene.add(shadowPlane);

    const persp = new THREE.PerspectiveCamera(45, 1, 0.05, 800);
    persp.position.set(14, 6, 14);
    const ortho = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.05, 800);
    const controls = new OrbitControls(persp, renderer.domElement);
    controls.enableDamping = true;
    controls.enableRotate = true;
    controls.enableZoom = true;
    controls.enablePan = true;
    // Botão esquerdo é dono do arrasto manual abaixo (orbita sempre, mesmo
    // começando sobre fundo de toolbar/painel). OrbitControls fica com
    // roda (zoom), botão direito (pan) e toque/pinça — sem rotação dupla.
    controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    controls.target.set(0, 1.4, 0);

    const e: Engine = {
      renderer, scene, persp, ortho, active: "persp", controls, key, amb, hemi, rim, grid, axes, shadowPlane,
      model: null, visual: null, disposeModel: null, box: null, highlight: null, selUuid: null,
      mixer: null, action: null, clock: new THREE.Clock(),
      originals: new Map(),
      subs: {
        normal: new THREE.MeshNormalMaterial(),
        neutral: new THREE.MeshStandardMaterial({ color: 0xd6d9de, roughness: 0.92, metalness: 0.02 }),
        basic: new Map(),
      },
      pmrem: null, envRT: null, raf: 0, testIv: 0, testChannel: null, testT: 0, hostW: () => 1, hostH: () => 1, clips: [],
      art: null, clipSpeed: 1, clipPaused: false, clipLoop: true, cockpitCam: null,
      state: { rollIn: 0, pitchIn: 0, yawIn: 0, flaps: 0, spoilerPos: 0, gearDown: true, propAngle: 0 },
    };
    engineRef.current = e;
    (window as unknown as { __insp?: Engine }).__insp = e; // gancho p/ testes de memória

    const resize = () => {
      const w = hostEl.clientWidth || 1;
      const h = hostEl.clientHeight || 1;
      renderer.setSize(w, h, false);
      persp.aspect = w / h;
      persp.updateProjectionMatrix();
      const hs = (ortho.top - ortho.bottom) / 2;
      ortho.left = -hs * (w / h);
      ortho.right = hs * (w / h);
      ortho.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(hostEl);
    e.hostW = () => hostEl.clientWidth || 1;
    e.hostH = () => hostEl.clientHeight || 1;
    window.addEventListener("resize", resize);

    // clique-para-selecionar: apertou e soltou quase sem andar = clique no
    // objeto; arrastou = orbit (OrbitControls continua dono do arrasto)
    let downAt: { x: number; y: number; t: number; button: number } | null = null;
    const onPointerDown = (ev: PointerEvent) => { downAt = { x: ev.clientX, y: ev.clientY, t: performance.now(), button: ev.button }; };
    const onPointerUp = (ev: PointerEvent) => {
      const d = downAt;
      downAt = null;
      if (!d || d.button !== 0 || ev.button !== 0) return;
      if (drawToolActiveRef.current && (ev.ctrlKey || ev.metaKey)) return; // Ctrl = desenhar, não selecionar
      if (isClickGesture(d.x, d.y, d.t, ev.clientX, ev.clientY, performance.now())) {
        pickAtRef.current?.(ev.clientX, ev.clientY);
      }
    };
    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointerup", onPointerUp);

    // ---- arrasto manual garantido (regressão relatada pelo Chris) ----
    // Depois do enquadramento automático da hierarquia ele não conseguia
    // mais rotacionar com o botão esquerdo: overlays (toolbar que quebra
    // em várias linhas, painel da vista isolada) cobrem boa parte da área
    // 3D e engolem o pointerdown antes do canvas/OrbitControls. Aqui o
    // arrasto é ouvido em CAPTURA no contêiner inteiro do viewport:
    // esquerdo arrastando orbita SEMPRE (canvas ou fundo de painel),
    // direito arrastando faz pan, roda dá zoom. Só elementos interativos
    // de verdade (botão, input, select, label, link) ficam de fora, e a
    // vista COCKPIT continua travada no olho do piloto. Seleção por
    // clique, raio X e plano de corte não capturam o arrasto.
    const viewportEl = hostRef.current;
    const interactive = (t: EventTarget | null) =>
      t instanceof Element && !!t.closest("button, input, select, textarea, label, a, [role='separator']");
    const activeCam = () => (e.active === "persp" ? e.persp : e.ortho);
    const syncCams = () => {
      const cam = activeCam();
      const other = cam === e.persp ? e.ortho : e.persp;
      other.position.copy(cam.position);
      other.quaternion.copy(cam.quaternion);
    };
    let drag: { id: number; button: number; x: number; y: number; moved: boolean; t: number } | null = null;
    const onDragDown = (ev: PointerEvent) => {
      // MÃO LIVRE/JANELA com Ctrl: órbita desligada, quem recebe o arrasto
      // é o desenho do contorno. Sem Ctrl, arrastar gira/move normalmente.
      if (drawToolActiveRef.current && ev.button === 0 && (ev.ctrlKey || ev.metaKey)) return;
      if (e.cockpitCam || interactive(ev.target)) return;
      if (ev.pointerType === "touch") return; // toque/pinça: OrbitControls
      if (ev.button !== 0 && ev.button !== 2) return;
      drag = { id: ev.pointerId, button: ev.button, x: ev.clientX, y: ev.clientY, moved: false, t: performance.now() };
      try { viewportEl?.setPointerCapture(ev.pointerId); } catch { /* captura é reforço, não requisito */ }
      if (viewportEl) viewportEl.style.cursor = "grabbing";
    };
    const onDragMove = (ev: PointerEvent) => {
      if (!drag || ev.pointerId !== drag.id || e.cockpitCam) return;
      const dx = ev.clientX - drag.x;
      const dy = ev.clientY - drag.y;
      if (!dx && !dy) return;
      drag.x = ev.clientX; drag.y = ev.clientY;
      if (Math.abs(dx) + Math.abs(dy) > 0) drag.moved = true;
      const cam = activeCam();
      if (drag.button === 0) {
        // orbitar ao redor do alvo, preservando distância/zoom exatos
        const offset = cam.position.clone().sub(e.controls.target);
        if (offset.lengthSq() < 1e-9) offset.set(1, 0.55, 1);
        const sph = new THREE.Spherical().setFromVector3(offset);
        sph.theta -= dx * 0.0055;
        sph.phi = THREE.MathUtils.clamp(sph.phi - dy * 0.0055, 0.04, Math.PI - 0.04);
        cam.position.copy(e.controls.target).add(new THREE.Vector3().setFromSpherical(sph));
        cam.lookAt(e.controls.target);
      } else {
        // pan no plano da tela, proporcional à distância (ou ao frustum orto)
        const h = Math.max(1, hostEl.clientHeight || 1);
        const scale = e.active === "ortho"
          ? ((e.ortho.top - e.ortho.bottom) / Math.max(0.01, e.ortho.zoom)) / h
          : (2 * cam.position.distanceTo(e.controls.target) * Math.tan(THREE.MathUtils.degToRad(e.persp.fov) / 2)) / h;
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
        const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
        const delta = right.multiplyScalar(-dx * scale).add(up.multiplyScalar(dy * scale));
        cam.position.add(delta);
        e.controls.target.add(delta);
        cam.lookAt(e.controls.target);
      }
      syncCams();
      e.controls.enabled = true;
      e.controls.update();
      ev.preventDefault();
    };
    const onDragUp = (ev: PointerEvent) => {
      if (!drag || ev.pointerId !== drag.id) return;
      const wasClick = drag.button === 0 && !drag.moved;
      const startedOnCanvas = ev.target === renderer.domElement;
      drag = null;
      if (viewportEl) viewportEl.style.cursor = "";
      // clique (sem arrastar) sobre fundo de overlay também seleciona;
      // no canvas quem seleciona é o onPointerUp acima (sem duplicar)
      if (wasClick && !startedOnCanvas && !interactive(ev.target)) pickAtRef.current?.(ev.clientX, ev.clientY);
    };
    const onWheelZoom = (ev: WheelEvent) => {
      if (e.cockpitCam || interactive(ev.target)) return;
      if (ev.target instanceof Element && ev.target.closest("[data-testid='isolation-panel']")) return; // rolar o painel
      if (ev.target === renderer.domElement) return; // no canvas o OrbitControls já dá zoom
      ev.preventDefault();
      const cam = activeCam();
      const factor = Math.exp(THREE.MathUtils.clamp(ev.deltaY, -240, 240) * 0.0012);
      if (e.active === "ortho") {
        e.ortho.zoom = THREE.MathUtils.clamp(e.ortho.zoom / factor, 0.02, 200);
        e.ortho.updateProjectionMatrix();
      } else {
        const offset = cam.position.clone().sub(e.controls.target);
        const len = THREE.MathUtils.clamp(offset.length() * factor, 0.15, 600);
        cam.position.copy(e.controls.target).add(offset.setLength(len));
        cam.lookAt(e.controls.target);
      }
      syncCams();
      e.controls.enabled = true;
      e.controls.update();
    };
    const onContextMenu = (ev: Event) => { if (!interactive(ev.target)) ev.preventDefault(); };
    viewportEl?.addEventListener("pointerdown", onDragDown, true);
    viewportEl?.addEventListener("pointermove", onDragMove, true);
    viewportEl?.addEventListener("pointerup", onDragUp, true);
    viewportEl?.addEventListener("pointercancel", onDragUp, true);
    viewportEl?.addEventListener("wheel", onWheelZoom, { capture: true, passive: false });
    viewportEl?.addEventListener("contextmenu", onContextMenu, true);

    const loop = () => {
      e.raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, e.clock.getDelta());
      if (e.cockpitCam) {
        // vista COCKPIT: posição/orientação/FOV exatos do olho configurado,
        // atualizados em tempo real ao mexer X/Y/Z (sem OrbitControls)
        e.persp.position.copy(e.cockpitCam.pos);
        e.persp.quaternion.copy(e.cockpitCam.quat);
        if (e.persp.fov !== e.cockpitCam.fov) {
          e.persp.fov = e.cockpitCam.fov;
          e.persp.updateProjectionMatrix();
        }
      } else {
        e.controls.update();
      }
      if (e.mixer && e.action && !e.clipPaused) e.mixer.update(dt * e.clipSpeed);
      if (e.art) {
        const st = e.state;
        e.art.update(dt, toArticulationState({
          rollIn: st.rollIn, pitchIn: st.pitchIn, yawIn: st.yawIn,
          flaps: st.flaps, spoilerPos: st.spoilerPos, gearPos: st.gearDown ? 1 : 0,
          gearDown: st.gearDown, eng: 0, propAngle: st.propAngle,
        }));
      }

      if (e.visual) {
        if (e.testChannel) {
          const st = e.state;
          e.visual.update(1 / 60, {
            pitchIn: st.pitchIn, rollIn: st.rollIn, yawIn: st.yawIn, flaps: st.flaps, spoilerPos: st.spoilerPos,
            gearPos: st.gearDown ? 1 : 0, gearMoving: true, gearDown: st.gearDown, eng: 0,
            propAngle: st.propAngle, mainRotorAngle: st.propAngle, tailRotorAngle: st.propAngle,
            navLights: true, beacon: true, strobe: false, landing: false,
          });
        }
      }
      if (e.highlight && e.selUuid) e.highlight.setFromObject(e.scene.getObjectByProperty("uuid", e.selUuid) ?? e.scene);
      renderer.render(scene, e.active === "persp" ? persp : ortho);
    };
    loop();

    return () => {
      ro.disconnect();
      window.removeEventListener("resize", resize);
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      viewportEl?.removeEventListener("pointerdown", onDragDown, true);
      viewportEl?.removeEventListener("pointermove", onDragMove, true);
      viewportEl?.removeEventListener("pointerup", onDragUp, true);
      viewportEl?.removeEventListener("pointercancel", onDragUp, true);
      viewportEl?.removeEventListener("wheel", onWheelZoom, true);
      viewportEl?.removeEventListener("contextmenu", onContextMenu, true);
      cancelAnimationFrame(e.raf);
      if (e.testIv) window.clearInterval(e.testIv);
      e.controls.dispose();
      e.art?.dispose();
      e.subs.basic.forEach((m) => m.dispose());
      e.subs.normal.dispose();
      e.subs.neutral.dispose();
      e.envRT?.dispose();
      e.pmrem?.dispose();
      shadowPlane.geometry.dispose();
      (shadowPlane.material as THREE.Material).dispose();
      grid.dispose();
      axes.traverse((o) => {
        const sp = o as THREE.Sprite;
        if (sp.isSprite) { sp.material.map?.dispose(); sp.material.dispose(); }
      });
      axes.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      hostEl.remove();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------------- enquadramento e predefinições ----------------
  const frame = useCallback((preset: ViewPreset = "persp") => {
    const e = engineRef.current;
    if (!e || !e.box) return;
    // qualquer vista orbital sai da vista COCKPIT (câmera destrava)
    if (e.cockpitCam) {
      e.cockpitCam = null;
      e.controls.enabled = true;
      e.persp.fov = 45;
      e.persp.updateProjectionMatrix();
      setCockpitView(false);
    }
    const c = e.box.getCenter(new THREE.Vector3());
    const r = Math.max(0.6, e.box.getBoundingSphere(new THREE.Sphere()).radius);
    const d = r * 2.7;
    const places: Record<ViewPreset, [number, number, number]> = {
      persp: [c.x + d * 0.72, c.y + r * 0.85, c.z + d * 0.72],
      front: [c.x, c.y + r * 0.08, c.z - d],
      rear: [c.x, c.y + r * 0.08, c.z + d],
      left: [c.x - d, c.y + r * 0.08, c.z],
      right: [c.x + d, c.y + r * 0.08, c.z],
      top: [c.x, c.y + d, c.z + 0.0001],
    };
    e.controls.target.copy(c);
    const p = places[preset];
    e.persp.position.set(p[0], p[1], p[2]);
    e.ortho.position.set(p[0], p[1], p[2]);
    const hs = r * 1.45;
    e.ortho.top = hs; e.ortho.bottom = -hs;
    const asp = (e.hostW() || 1) / (e.hostH() || 1);
    e.ortho.left = -hs * asp; e.ortho.right = hs * asp;
    e.ortho.updateProjectionMatrix();
    e.persp.updateProjectionMatrix();
    e.controls.update();
  }, []);


  /** Enquadra UM elemento da hierarquia girando a câmera p/ o ângulo
   *  onde ele realmente aparece (pedido do Chris): testa direções
   *  candidatas com raycast contra o resto do modelo e escolhe a
   *  vista livre de oclusão, perto da direção atual e com elevação
   *  boa — em vez de só destacar um objeto escondido atrás da
   *  fuselagem/asa. Distância pelo raio da caixa e pelo FOV/aspecto. */
  const frameSelectedObject = useCallback((obj: THREE.Object3D) => {
    const e = engineRef.current;
    if (!e?.model) return;
    if (e.cockpitCam) {
      e.cockpitCam = null;
      e.controls.enabled = true;
      e.persp.fov = 45;
      e.persp.updateProjectionMatrix();
      setCockpitView(false);
    }
    obj.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(obj);
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(0.05, box.getBoundingSphere(new THREE.Sphere()).radius);
    // Zoom/distância atuais são SAGRADOS (pedido do Chris): clicar na
    // hierarquia só ROTACIONA a vista p/ o elemento aparecer — nada de
    // aproximar/afastar. Zoom só na roda/controle. O raio só serve p/
    // testar oclusão a partir da distância atual.
    const camNow = e.active === "persp" ? e.persp : e.ortho;
    const dist = Math.max(0.15, camNow.position.distanceTo(e.controls.target));
    const currentDir = e.persp.position.clone().sub(e.controls.target);
    if (currentDir.lengthSq() < 1e-6) currentDir.set(1, 0.55, 1);
    currentDir.normalize();
    const candidates = [
      currentDir,
      new THREE.Vector3(1, 0.55, 1), new THREE.Vector3(-1, 0.55, 1),
      new THREE.Vector3(1, 0.55, -1), new THREE.Vector3(-1, 0.55, -1),
      new THREE.Vector3(0, 0.35, -1), new THREE.Vector3(0, 0.35, 1),
      new THREE.Vector3(-1, 0.35, 0), new THREE.Vector3(1, 0.35, 0),
      new THREE.Vector3(0.35, 1, 0.35), new THREE.Vector3(-0.35, 1, -0.35),
    ].map((v) => v.normalize());
    const isInSelected = (o: THREE.Object3D) => {
      for (let n: THREE.Object3D | null = o; n; n = n.parent) if (n === obj) return true;
      return false;
    };
    const ray = new THREE.Raycaster();
    let bestDir = candidates[0];
    let bestScore = -Infinity;
    for (const dir of candidates) {
      const origin = center.clone().addScaledVector(dir, dist);
      ray.set(origin, dir.clone().negate());
      ray.far = Math.max(0.01, dist - radius * 0.55);
      const hits = ray.intersectObject(e.model, true).filter((h) => h.object.visible && !isInSelected(h.object));
      const clear = hits.length === 0;
      const score = (clear ? 100 : -Math.max(0, dist - radius - (hits[0]?.distance ?? 0)) * 0.01)
        + dir.dot(currentDir) * 8
        - Math.abs(dir.y - 0.45) * 10;
      if (score > bestScore) { bestScore = score; bestDir = dir; }
    }
    e.controls.target.copy(center);
    e.persp.position.copy(center).addScaledVector(bestDir, dist);
    e.ortho.position.copy(e.persp.position);
    // frustum/zoom orto intocados (sem zoom); só direção e alvo mudam
    e.persp.lookAt(center);
    e.ortho.quaternion.copy(e.persp.quaternion);
    e.controls.object = e.active === "persp" ? e.persp : e.ortho;
    e.controls.enabled = true; // enquadrar nunca trava o arrasto manual
    e.controls.update();
  }, []);

  /** Raiz no referencial do arquivo GLB (luzes/articulações são relativas a ela, não ao plano). */
  const glbRootOf = useCallback((model: THREE.Object3D): THREE.Object3D => {
    const orient = model.getObjectByName("__orient");
    return orient?.children[0] ?? model;
  }, []);

  /**
   * Olho estimado (referencial do GLB) p/ prévia quando `cockpit.eye` é null
   * (manifesto antigo/padrão): detecção por nome de nó (canopy/eye) ou, sem
   * ela, caixa do modelo — centro, 72% da altura, 28% do comprimento rumo ao
   * nariz. Só prévia: grava quando o usuário mexer em X/Y/Z.
   */
  const estimateEye = useCallback((): Vec3 | null => {
    const e = engineRef.current;
    if (!e?.model) return null;
    const root = glbRootOf(e.model);
    const det = detectManifestPoints(root, []).cockpit.eye;
    if (det) return det;
    e.model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(e.model);
    if (box.isEmpty()) return null;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const nose = new THREE.Vector3(0, 0, -1).applyQuaternion(e.model.getWorldQuaternion(new THREE.Quaternion()));
    const world = new THREE.Vector3(center.x, box.min.y + size.y * 0.72, center.z)
      .addScaledVector(nose, Math.max(size.x, size.z) * 0.28);
    const local = root.worldToLocal(world);
    return [+local.x.toFixed(4), +local.y.toFixed(4), +local.z.toFixed(4)];
  }, [glbRootOf]);

  /** Olho efetivo da prévia: configurado ou estimado (padrão). */
  const previewEye: Vec3 | null = cockpit.eye ?? eyeEstimate;
  /** Calcula a estimativa do padrão sob demanda (clique/edição, sem efeito). */
  const ensureEyeEstimate = useCallback(() => {
    if (!cockpit.eye && !eyeEstimate) setEyeEstimate(estimateEye());
  }, [cockpit.eye, eyeEstimate, estimateEye]);

  // Vista COCKPIT: trava a câmera do display no olho do piloto (posição,
  // orientação e FOV iguais aos do voo), em tempo real ao mexer X/Y/Z.
  // Sair (botão de novo ou qualquer vista orbital) restaura a câmera.
  const cockpitCamSavedRef = useRef<{ pos: THREE.Vector3; target: THREE.Vector3; fov: number } | null>(null);
  useEffect(() => {
    const e = engineRef.current;
    if (!e) return;
    if (!cockpitView) {
      if (e.cockpitCam) {
        e.cockpitCam = null;
        e.controls.enabled = true;
        const saved = cockpitCamSavedRef.current;
        if (saved) {
          e.persp.position.copy(saved.pos);
          e.controls.target.copy(saved.target);
          e.persp.fov = saved.fov;
        } else {
          e.persp.fov = 45;
        }
        e.persp.updateProjectionMatrix();
        e.controls.update();
        cockpitCamSavedRef.current = null;
      }
      e.grid.visible = bg === "grid" || bg === "dark";
      e.axes.visible = true;
      if (e.highlight) e.highlight.visible = true;
      return;
    }
    if (!e.model) return;
    if (!cockpit.eye && !eyeEstimate) return; // estimativa vem do clique no botão
    const eye = cockpit.eye ?? eyeEstimate;
    if (!eye) return;
    if (!e.cockpitCam) {
      cockpitCamSavedRef.current = { pos: e.persp.position.clone(), target: e.controls.target.clone(), fov: e.persp.fov };
    }
    e.model.updateMatrixWorld(true);
    const root = glbRootOf(e.model);
    const pos = root.localToWorld(new THREE.Vector3(eye[0], eye[1], eye[2]));
    // orientação igual à do voo: atitude da aeronave (nariz −Z) + orientação
    // inicial da cabine do manifesto (pitch/yaw/roll, YXZ)
    const DEG = Math.PI / 180;
    const quat = e.model.getWorldQuaternion(new THREE.Quaternion())
      .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(
        cockpit.orientation.pitch * DEG, cockpit.orientation.yaw * DEG, cockpit.orientation.roll * DEG, "YXZ"
      )));
    e.cockpitCam = { pos, quat, fov: cockpit.fov ?? 74 };
    e.active = "persp";
    e.controls.enabled = false;
    e.grid.visible = false;
    e.axes.visible = false;
    if (e.highlight) e.highlight.visible = false;
  }, [cockpitView, cockpit, eyeEstimate, estimateEye, glbRootOf, bg, calib, groundTick, orientation, localName, selectedId, dbSource]);

  /**
   * Pousa a aeronave sobre o plano da grid (y=0): a roda do trem (quando
   * identificável) ou o ponto mais baixo encosta no plano, e recentra X/Z
   * na origem (girar/escalar não faz o modelo orbitar nem sair da grid).
   * Só desloca a exibição — coordenadas de configuração continuam
   * relativas ao modelo.
   */
  const groundModel = useCallback((): boolean => {
    const e = engineRef.current;
    if (!e?.model) return false;
    e.model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(e.model);
    if (box.isEmpty()) return false;
    const size = box.getSize(new THREE.Vector3());
    // trem identificável por nome (rodas/pernas), visível, sem portas
    const gearBox = new THREE.Box3();
    let gearFound = false;
    e.model.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || !o.name || o.name.startsWith("__")) return;
      if (!/(wheel|tyre|tire|roda|pneu|gear|trem)/i.test(o.name)) return;
      if (/(door|porta)/i.test(o.name)) return;
      let vis = true;
      for (let n: THREE.Object3D | null = o; n && n !== e.model; n = n.parent) if (!n.visible) { vis = false; break; }
      if (!vis) return;
      gearBox.expandByObject(o);
      gearFound = true;
    });
    e.model.position.y += groundOffsetY(box.min.y, size.y, gearFound && !gearBox.isEmpty() ? gearBox.min.y : null);
    const bc = box.getCenter(new THREE.Vector3());
    e.model.position.x -= bc.x;
    e.model.position.z -= bc.z;
    e.model.updateMatrixWorld(true);
    const grounded = new THREE.Box3().setFromObject(e.model);
    e.box = grounded;
    e.shadowPlane.position.y = 0;
    const c = grounded.getCenter(new THREE.Vector3());
    setStats((st) => (st ? { ...st, center: [c.x / Math.max(1e-6, calib), c.y / Math.max(1e-6, calib), c.z / Math.max(1e-6, calib)] } : st));
    setGroundTick((t) => t + 1);
    return true;
  }, [calib]);

  /** Aplica a medida real informada (m) escalando o modelo proporcionalmente. */
  const applyMeasure = useCallback((axis: MeasureAxis) => {
    const target = Number(measure[axis].replace(",", "."));
    if (!stats) return;
    const current = stats.size[MEASURE_AXIS_INDEX[axis]] * calib;
    const f = scaleFactorForMeasure(current, target);
    if (!f) {
      setConfigMsg("Informe uma medida real válida em metros (ex.: 6 para 6 m de altura).");
      return;
    }
    setCalib((c) => c * f);
    setMeasure((m) => ({ ...m, [axis]: "" }));
    setConfigMsg(`Escala ajustada pela medida real: ${axis === "height" ? "altura" : axis === "length" ? "comprimento" : "envergadura"} = ${fmt(target, 2)} m (×${fmt(f, 3)}). Salve no catálogo ou em SALVAR CONFIG para guardar.`);
  }, [measure, stats, calib]);

  /**
   * Gira o modelo no display conforme a orientação persistida (YXZ, igual ao
   * voo em importedVisual): GLB do banco gira no nó __orient (absoluto, sem
   * duplicar a rotação do manifesto); GLB local gira na raiz importada —
   * mesmo referencial que detectManifestPoints/luzes usam (coordenadas
   * relativas ao GLB não mudam). Recentra X/Z e repousa no plano, p/ o
   * modelo não orbitar nem afundar ao girar. Procedural não gira.
   */
  const applyOrientationToModel = useCallback((o: Orientation) => {
    const e = engineRef.current;
    if (!e?.model || modelKindRef.current === "procedural") return;
    const DEG = Math.PI / 180;
    const orientNode = modelKindRef.current === "imported" ? e.model.getObjectByName("__orient") : null;
    (orientNode ?? e.model).rotation.set(o.x * DEG, o.y * DEG, o.z * DEG, "YXZ");
    groundModel(); // recentra X/Z e repousa no plano
  }, [groundModel]);

  /** Slider/presets (manual) e valor salvo carregado (catalog-load). */
  const onOrientationChange = useCallback((o: Orientation, source: "manual" | "catalog-load") => {
    if (source === "catalog-load" && orientationDirtyRef.current) return;
    if (source === "manual") orientationDirtyRef.current = true;
    setOrientation(clampOrientation(o));
  }, []);
  const applyOrientationRef = useRef(applyOrientationToModel);
  applyOrientationRef.current = applyOrientationToModel;
  useEffect(() => {
    applyOrientationRef.current(orientation);
  }, [orientation]);

  // ---------------- display modes ----------------
  const applyDisplay = useCallback((m: DisplayMode) => {
    const e = engineRef.current;
    if (!e || !e.model) return;
    e.model.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const orig = e.originals.get(mesh.uuid) ?? mesh.material;
      if (m === "original") {
        mesh.material = orig;
        const list = Array.isArray(orig) ? orig : [orig];
        for (const mm of list) (mm as THREE.MeshStandardMaterial).wireframe = false;
      } else if (m === "wireframe") {
        mesh.material = orig;
        const list = Array.isArray(orig) ? orig : [orig as THREE.Material];
        for (const mm of list) (mm as THREE.MeshStandardMaterial).wireframe = true;
      } else if (m === "normals") {
        mesh.material = e.subs.normal;
      } else if (m === "neutral") {
        mesh.material = e.subs.neutral;
      } else {
        const src = (Array.isArray(orig) ? orig[0] : orig) as THREE.MeshStandardMaterial;
        const key = src?.uuid ?? "none";
        let basic = e.subs.basic.get(key);
        if (!basic) {
          basic = new THREE.MeshBasicMaterial({ map: src?.map ?? null, color: src?.map ? 0xffffff : (src?.color ?? new THREE.Color(0x888888)) });
          e.subs.basic.set(key, basic);
        }
        mesh.material = basic;
      }
    });
  }, []);

  // ---------------- carregar modelo do Registry ----------------
  const loadRegistry = useCallback(async () => {
    const e = engineRef.current;
    if (!e || (!selected && !dbEntry)) return;
    const token = ++loadTokenRef.current;
    setLoading(true);
    setError(null);
    setWarnings([]);
    setReport(null);
    setChannels([]);
    setSelectedChannel(null);
    setLocalName(null);
    setClipIdx(-1);
    setAssetAvailable(selected?.origin === "procedural" ? true : null);
    try {
      let visual: AircraftVisualInstance;
      const ref = refFromEntry(dbEntry);
      if (ref && dbSource === "imported") {
        // GLB salvo no banco (catálogo persistente) — mesma rota do hangar
        visual = await createAircraftVisual({ specId: selectedId, imported: ref });
        setAssetAvailable(true);
        setLights(normalizeTreeOrder(ensureUniqueTreeIds(ref.manifest.lights ?? [])));
        setCockpit(sanitizeCockpit(ref.manifest.cockpit));
        setEyeEstimate(null);
        setMatOverrides(Object.fromEntries((ref.manifest.materials ?? []).filter((x) => x.roughness !== undefined || x.metalness !== undefined || x.opacity !== undefined).map((x) => [x.name, { roughness: x.roughness, metalness: x.metalness, opacity: x.opacity }])));
        setExhausts(normalizeTreeOrder(ensureUniqueTreeIds((ref.manifest.emitters ?? []).filter((e) => e.kind === "afterburner"))));
      } else if (selected) {
        const available = await checkAvailability(selected);
        setAssetAvailable(available);
        if (selected.origin === "glb" && selected.config && available) visual = await buildGlbVisual(selected.config, { modelLengthMeters: 14 });
        else if (selected.origin === "glb") visual = buildProceduralVisual(selected.config?.manifest?.aircraftId === "c172" ? "c172" : "b737");
        else visual = buildProceduralVisual(selected.specId ?? selected.id);
        setLights([]);
        setExhausts([]);
        setCockpit({ eye: null, orientation: { pitch: 0, yaw: 0, roll: 0 }, fov: null, nodes: [] });
        setEyeEstimate(null);
        setMatOverrides({});
      } else {
        throw new Error("Aeronave nova sem GLB ativo no banco — importe o GLB e salve/ative na aba CATÁLOGO.");
      }
      if (token !== loadTokenRef.current) { try { visual.dispose(); } catch { /* noop */ } return; }
      // troca de aeronave: remove e descarta o modelo anterior ANTES de adicionar
      // o novo (bug: modelos acumulavam um em cima do outro no display)
      e.disposeModel?.();
      e.highlight?.removeFromParent();
      e.highlight = null;
      e.selUuid = null;
      setSelNode(null);
      e.model = visual.group;
      e.visual = visual;
      e.disposeModel = () => {
        try { visual.dispose(); } catch { /* noop */ }
        e.scene.remove(visual.group);
      };
      e.scene.add(visual.group);
      modelKindRef.current = ref && dbSource === "imported" ? "imported" : "procedural";
      if (modelKindRef.current === "imported" && ref) {
        // display nasce com a orientação salva (slider/presets sincronizados)
        orientationDirtyRef.current = false;
        setOrientation(clampOrientation(ref.manifest.orientation));
        applyOrientationToModel(clampOrientation(ref.manifest.orientation));
      }
      setBaseScale(ref && dbSource === "imported" ? ref.manifest.scale || 1 : 1);
      pendingFrameRef.current = true;
      groundModel(); // abre POUSADA sobre a grid, não no meio dela
      frame("persp");
      const res = inspectionOf(visual.group, [], selectedId);
      setReport(res);
      setChannels(res.components.map((c): ChannelRow => ({ channel: c.channel, node: c.node, confidence: c.confidence, status: c.status, source: c.source })));
      setTree(buildTree(visual.group));
      const st = computeStats(visual.group);
      setStats(st);
      const au = autoUnitFactor(st);
      setCalib(1);
      setUnitNote(au.guessed);
      groundModel();
      frame("persp");
      setMatInfo(collectMats(visual.group));
      setupLab(e, selectedId, visual.group, ref && dbSource === "imported" ? ref.manifest.lab.separations : undefined);
      setClips([]);
      e.clips = [];
      e.mixer = null;
      e.action = null;
      reindex(e);
      applyDisplay(display);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (token === loadTokenRef.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, selectedId, dbEntry, dbSource, frame, applyDisplay, display]);

  // ---------------- importar arquivo local ----------------
  const importLocal = useCallback(
    async (files: File[]) => {
      const e = engineRef.current;
      if (!e || !files.length) return;
      const token = ++loadTokenRef.current;
      setLoading(true);
      setError(null);
      setWarnings([]);
      setLoadPct(0);
      setLoadStage("validando…");
      try {
        const res: ImportResult = await importFiles(files, (p, stage) => {
          setLoadPct(Math.round(p));
          setLoadStage(stage);
        });
        if (token !== loadTokenRef.current) { disposeImported(res.root); return; }
        setWarnings(res.warnings);
        // descarta anterior (sem acumular modelos no display)
        e.disposeModel?.();
        e.highlight?.removeFromParent();
        e.highlight = null;
        e.selUuid = null;
        setSelNode(null);
        e.visual = null;
        e.model = res.root;
        modelKindRef.current = "local";
        e.scene.add(res.root);
        applyOrientationToModel(orientationRef.current);
        e.disposeModel = () => {
          disposeImported(res.root);
          res.urls.length = 0;
        };
        setBaseScale(1);
        pendingFrameRef.current = true;
        groundModel(); // GLB importado também pousa no plano da grid
        frame("persp");
        setLocalName(res.name);
        sourceFilesRef.current = files;
        setTree(buildTree(res.root));
        const st = computeStats(res.root);
        setStats(st);
        const au = autoUnitFactor(st);
        setCalib(au.factor);
        setUnitNote(au.guessed);
        groundModel();
        setMatInfo(collectMats(res.root));
        setClips(res.clips.map((c) => ({ name: c.name || "(sem nome)", duration: c.duration })));
        e.clips = res.clips;
        e.mixer = res.clips.length ? new THREE.AnimationMixer(res.root) : null;
        e.action = null;
        setClipIdx(-1);
        const rep = inspectionOf(res.root, res.clips, "importado");
        setReport(rep);
        setChannels(rep.components.map((c): ChannelRow => ({ channel: c.channel, node: c.node, confidence: c.confidence, status: c.status, source: c.source })));
        setupLab(e, `imported:${res.name}`, res.root);
        { const det = detectManifestPoints(res.root, []); setLights(normalizeTreeOrder(ensureUniqueTreeIds(det.lights)));
          setCockpit(det.cockpit);
          setEyeEstimate(null);
          setExhausts(normalizeTreeOrder(ensureUniqueTreeIds(det.engines.map((e, i) => ({ id: `exaustao${i}`, kind: "afterburner" as const, position: e.position, node: e.node ?? null }))))); }
        reindex(e);
        applyDisplay(display);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
        setLoadStage("");
      }
    },
    [frame, applyDisplay, display, applyOrientationToModel]
  );

  // reindexa materiais originais após troca de modelo
  function reindex(e: Engine) {
    e.originals.clear();
    e.subs.basic.clear();
    if (!e.model) return;
    e.model.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) e.originals.set(m.uuid, m.material);
    });
  }
  /** Instala o mesmo mecanismo de articulação usado pela simulação. */
  function setupLab(e: Engine, id: string, root: THREE.Object3D, seedSeparations?: SeparationDef[]) {
    // troca de modelo encerra qualquer vista isolada do modelo anterior
    isoRef.current = null;
    setRegionDraw(null);
    setRegionReady(null);
    setIsolation(null);
    setIsoChecked(new Set());
    e.art?.dispose();
    const art = new ArticulationEngine(root);
    const saved = loadLabSession(id);
    // elementos separados: manifesto do catálogo (já aplicados no visual,
    // idempotente) ou sessão salva — aplicados ANTES das articulações
    const merged = new Map<string, SeparationDef>();
    for (const d of sanitizeSeparations(seedSeparations)) merged.set(d.id, d);
    for (const d of sanitizeSeparations(saved?.separations)) merged.set(d.id, d);
    const seps = [...merged.values()];
    if (seps.length) applySeparations(root, seps);
    setSeparations(seps);
    setTree(buildTree(root));
    // sessão antiga pode ter articulação presa a nó sintético do visual
    // (__afterburner etc.), que não existe no GLB e invalidava o salvamento
    const savedDefs = (saved?.articulations ?? []).filter((d) => !d.objectName?.startsWith("__"));
    const defs = savedDefs.length ? savedDefs : suggestArticulations(root);
    art.setDefs(defs);
    e.art = art;
    setLab(defs);
    setLabPreset(saved?.preset ?? "none");
    setVehicleType(saved?.vehicleType ?? "aircraft"); // config antiga sem tipo = aeronave
    setLabSessionId(id);
    if (saved?.clip) {
      setSpeed(saved.clip.speed);
      setClipLoop(saved.clip.loop);
      setClipIdx(saved.clip.idx);
    }
    if (saved) setLabMsg(`Configuração de sessão restaurada (${saved.articulations.length} articulações).`);
    // restauração do histórico que exigiu recarregar o modelo (separações):
    // aplica luzes/câmera/escala/orientação do ponto restaurado por cima
    if (pendingRestoreRef.current) {
      const cfg = pendingRestoreRef.current;
      pendingRestoreRef.current = null;
      applyConfigFields(cfg);
    }
    else if (defs.length) setLabMsg(`${defs.length} articulações sugeridas por nome de nó — calibre eixos/sentidos no LABORATÓRIO.`);
  }

  function buildTree(root: THREE.Object3D): TreeNode[] {
    const conv = (o: THREE.Object3D): TreeNode => {
      const mesh = o as THREE.Mesh;
      return {
        name: o.name || `(${o.type})`,
        id: o.uuid,
        kind: kindOf(o),
        mesh: Boolean(mesh.isMesh),
        triangles: mesh.isMesh && mesh.geometry ? Math.floor((mesh.geometry.index ? mesh.geometry.index.count : mesh.geometry.getAttribute("position")?.count ?? 0) / 3) : 0,
        visible: o.visible,
        children: o.children.map(conv),
      };
    };
    return [conv(root)];
  }
  function collectMats(root: THREE.Object3D) {
    const seen = new Map<string, { name: string; type: string; color: string; metal: number | null; rough: number | null; opacity: number; transparent: boolean; slots: { slot: string; size: string }[] }>();
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const list = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of list) {
        if (!mat || seen.has(mat.uuid)) continue;
        const s = mat as THREE.MeshStandardMaterial;
        seen.set(mat.uuid, {
          name: mat.name || "(sem nome)",
          type: (mat as { type?: string }).type ?? mat.constructor.name,
          color: s.color ? `#${s.color.getHexString()}` : "—",
          metal: typeof s.metalness === "number" ? s.metalness : null,
          rough: typeof s.roughness === "number" ? s.roughness : null,
          opacity: s.opacity ?? 1,
          transparent: Boolean(s.transparent),
          slots: materialTextureSlots(mat).map((x) => {
            const img = x.tex.image as { width?: number; height?: number } | undefined;
            return { slot: x.slot, size: img?.width ? `${img.width}×${img.height}` : "—" };
          }),
        });
      }
    });
    return [...seen.values()];
  }

  // efeito de carga do modo registry
  useEffect(() => {
    if (mode === "registry") void loadRegistry();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, selectedId, dbSource, dbEntry?.activeVersion]);

  // seleção de câmera / controles reagem a toggles
  useEffect(() => {
    const e = engineRef.current;
    if (!e) return;
    e.active = ortho ? "ortho" : "persp";
    e.controls.object = ortho ? e.ortho : e.persp;
    e.controls.update();
  }, [ortho]);
  useEffect(() => {
    const e = engineRef.current;
    if (e) e.amb.intensity = ambient, e.hemi.intensity = Math.max(0, ambient - 0.15);
  }, [ambient]);
  useEffect(() => {
    const e = engineRef.current;
    if (e) e.key.intensity = keyI;
  }, [keyI]);
  useEffect(() => {
    const e = engineRef.current;
    if (!e) return;
    e.renderer.shadowMap.enabled = shadows;
    e.key.castShadow = shadows;
    e.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.material) (Array.isArray(m.material) ? m.material : [m.material]).forEach((mm) => (mm.needsUpdate = true));
    });
  }, [shadows]);
  useEffect(() => {
    const e = engineRef.current;
    if (!e) return;
    e.scene.background = new THREE.Color(bg === "light" ? 0xdfe7f0 : 0x0b1220);
    e.grid.visible = bg === "grid" || bg === "dark";
  }, [bg]);
  // estado do clip player → engine (evita closure stale dentro do loop)
  useEffect(() => {
    const e = engineRef.current;
    if (!e) return;
    e.clipSpeed = speed;
    e.clipPaused = clipPaused;
    e.clipLoop = clipLoop;
    if (e.action) {
      e.action.paused = clipPaused;
      e.action.setLoop(clipLoop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
    }
  }, [speed, clipPaused, clipLoop]);

  // sincroniza defs do laboratório com o engine (estrutural → rebind; numérico → patch)
  useEffect(() => {
    const e = engineRef.current;
    const art = e?.art;
    if (!art) return;
    const ids = art.defs.map((d) => d.id);
    const next = lab.map((d) => d.id);
    if (ids.length !== next.length || ids.some((x, i) => x !== next[i])) {
      art.setDefs(lab);
    } else {
      for (const d of lab) art.patch(d.id, { ...d, manual: undefined });
    }
    art.showPivots(showPivots, e!.scene);
  }, [lab, showPivots]);

  // reinício de clipe, pausa e parada usados pelo laboratório
  const restartClip = () => {
    const e = engineRef.current;
    if (!e?.action) return;
    e.action.reset().play();
    e.action.paused = false;
    setClipPaused(false);
  };
  const stopClip = () => {
    const e = engineRef.current;
    e?.action?.stop();
    if (e) e.action = null;
    setClipIdx(-1);
  };
  const saveLab = (useInSim: boolean) => {
    const e = engineRef.current;
    if (!e?.art || !e.model) {
      setLabMsg("Carregue um modelo antes de salvar.");
      return;
    }
    const id = labSessionId || labSessionIdFromMode();
    const cfg = e.art.serialize(id, mode === "local" ? localName ?? "Importado" : selected?.name ?? id, { idx: clipIdx, speed, loop: clipLoop }, labPreset, vehicleType, separationsRef.current);
    saveLabSession({ ...cfg, aircraftId: id });
    if (useInSim && mode !== "local" && selected?.origin === "glb") {
      // chave que buildGlbVisual lê na simulação
      saveLabSession({ ...cfg, aircraftId: selected.id });
      setLabMsg(`Configuração aplicada à simulação para ${selected.id}. Recarregue o voo para ver as superfícies seguirem o motor.`);
      return;
    }
    setLabMsg(useInSim
      ? "Para usar na simulação, cadastre o GLB no Registry e abra esta aeronave pelo catálogo."
      : `Sessão salva: ${cfg.articulations.length} articulações (${id}).`);
    window.setTimeout(() => void recordHistoryRef.current("salvar", "Sessão salva (poses/articulações)"), 0);
  };
  /** Miniatura (PRD 03): renderiza a vista atual sem auxiliares e recorta em 384×216 (WebP; PNG se o navegador não suportar). */
  const captureThumbnail = useCallback(async (): Promise<Blob | null> => {
    const e = engineRef.current;
    if (!e?.model) return null;
    const cam = e.active === "persp" ? e.persp : e.ortho;
    const hide = [e.grid, e.axes, e.highlight, e.shadowPlane].filter(Boolean) as THREE.Object3D[];
    const prev = hide.map((o) => o.visible);
    hide.forEach((o) => (o.visible = false));
    const out = document.createElement("canvas");
    out.width = 384;
    out.height = 216;
    const ctx = out.getContext("2d");
    try {
      e.renderer.render(e.scene, cam);
      const src = e.renderer.domElement;
      const k = Math.max(out.width / src.width, out.height / src.height);
      const w = out.width / k, h = out.height / k;
      ctx?.drawImage(src, (src.width - w) / 2, (src.height - h) / 2, w, h, 0, 0, out.width, out.height);
    } finally {
      hide.forEach((o, i) => (o.visible = prev[i]));
    }
    return new Promise((res) => out.toBlob((b) => res(b), "image/webp", 0.85));
  }, []);

  /** .gltf multi-arquivo → GLB único (GLTFExporter) a partir de uma importação limpa (sem pivôs do laboratório). */
  const packGltf = useCallback(async (files: File[]): Promise<Blob> => {
    const res = await importFiles(files, () => undefined);
    try {
      const out = await new GLTFExporter().parseAsync(res.root, { binary: true, animations: res.clips, onlyVisible: false });
      if (!(out instanceof ArrayBuffer)) throw new Error("exportação GLB falhou");
      return new Blob([out], { type: "model/gltf-binary" });
    } finally {
      disposeImported(res.root);
    }
  }, []);

  const labSessionIdFromMode = () => (mode === "local" ? `imported:${localName ?? "modelo"}` : selectedId);

  useEffect(() => {
    const e = engineRef.current;
    if (!e) return;
    if (!envOn) {
      e.scene.environment = null;
      return;
    }
    if (!e.pmrem) e.pmrem = new THREE.PMREMGenerator(e.renderer);
    if (!e.envRT) {
      const room = new RoomEnvironment();
      e.envRT = e.pmrem.fromScene(room, 0.04);
      room.dispose?.();
    }
    e.scene.environment = e.envRT.texture;
  }, [envOn]);
  useEffect(() => {
    applyDisplay(display);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [display, mode]);
  useEffect(() => {
    const e = engineRef.current;
    if (!e || !e.model) return;
    e.model.scale.setScalar(Math.max(0.0001, calib));
    groundModel(); // escalar mantém a aeronave pousada no plano
    if (pendingFrameRef.current) {
      pendingFrameRef.current = false;
      frame("persp");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calib]);

  // ---------------- clip player ----------------
  const playClip = (idx: number) => {
    const e = engineRef.current;
    if (!e || !e.mixer) return;
    if (e.action) e.action.stop();
    if (idx < 0) {
      e.action = null;
      return;
    }
    const c = e.clips[idx];
    if (!c) return;
    setClipIdx(idx);
    e.action = e.mixer.clipAction(c);
    e.action.setLoop(e.clipLoop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
    e.action.paused = e.clipPaused;
    e.action.reset().play();
  };

  // ---------------- drop/input ----------------
  const gatherFiles = async (dt: DataTransfer): Promise<File[]> => {
    const out: File[] = [];
    const items = dt.items ? Array.from(dt.items) : [];
    const entryOf = (it: DataTransferItem): (FileSystemEntry | null) =>
      typeof (it as { webkitGetAsEntry?: () => FileSystemEntry | null }).webkitGetAsEntry === "function"
        ? (it as unknown as { webkitGetAsEntry: () => FileSystemEntry | null }).webkitGetAsEntry()
        : null;
    const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
      if (entry.isFile) {
        const f = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
        out.push(new File([f], entry.name, { type: f.type }));
        void prefix;
      } else if (entry.isDirectory) {
        const rd = (entry as FileSystemDirectoryEntry).createReader();
        for (;;) {
          let kids: FileSystemEntry[] = [];
          try {
            kids = await new Promise((res, rej) => rd.readEntries(res, rej));
          } catch {
            break;
          }
          if (!kids.length) break;
          for (const k of kids) await walk(k, prefix + entry.name + "/");
        }
      }
    };
    if (items.length && items.some((i) => i.kind === "file")) {
      for (const it of items) {
        const fe = entryOf(it);
        if (fe) await walk(fe, "");
        else if (it.getAsFile) {
          const f = it.getAsFile();
          if (f) out.push(f);
        }
      }
    } else if (dt.files) out.push(...Array.from(dt.files));
    return out;
  };

  const onDrop = async (ev: React.DragEvent) => {
    ev.preventDefault();
    ev.stopPropagation();
    setDragOn(false);
    const files = await gatherFiles(ev.dataTransfer);
    if (files.length) {
      setMode("local");
      await importLocal(files);
    }
  };

  // persistência leve da última importação: não guarda (memória); ok.

  const closeAll = useCallback(() => {
    stopTest();
    onClose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose]);

  function stopTest() {
    const e = engineRef.current;
    if (e) {
      e.testChannel = null;
      if (e.testIv) window.clearInterval(e.testIv);
      e.testIv = 0;
    }
    setTesting(false);
  }
  const startTest = useCallback(() => {
    const e = engineRef.current;
    if (!e || !selectedChannel || !e.visual) return;
    e.testChannel = selectedChannel;
    e.testT = 0;
    setTesting(true);
    e.testIv = window.setInterval(() => {
      const eng = engineRef.current;
      if (!eng) return;
      eng.testT += 0.016;
      const v = Math.sin(eng.testT * 2.2);
      switch (selectedChannel) {
        case "aileronLeft": case "aileronRight": eng.state.rollIn = v; break;
        case "elevator": eng.state.pitchIn = v; break;
        case "rudder": eng.state.yawIn = v; break;
        case "flapL": case "flapR": eng.state.flaps = Math.max(0, v); break;
        case "spoiler": case "speedbrake": eng.state.spoilerPos = Math.max(0, v); break;
        case "gear": case "gearLeft": case "gearRight": case "gearNose": case "gearDoor": eng.state.gearDown = v > 0; break;
        case "propeller": case "prop": case "mainRotor": case "tailRotor": eng.state.propAngle += 0.35; break;
      }
    }, 16);
  }, [selectedChannel]);

  const rerunDiscovery = useCallback(() => {
    const e = engineRef.current;
    if (!e || !e.model) return;
    const res = inspectionOf(e.model, [], mode === "local" ? "importado" : selectedId);
    setReport(res);
    setChannels(res.components.map((c): ChannelRow => ({ channel: c.channel, node: c.node, confidence: c.confidence, status: c.status, source: c.source })));
    setTree(buildTree(e.model));
    setMatInfo(collectMats(e.model));
    const st = computeStats(e.model);
    setStats(st);
  }, [mode, selectedId]);

  const flatNodes = useMemo(() => {
    const out: { uuid: string; name: string; kind: string; parent: string }[] = [];
    const walk = (n: TreeNode, parent: string) => {
      out.push({ uuid: n.id, name: n.name, kind: n.kind, parent });
      n.children.forEach((c) => walk(c, n.name));
    };
    tree.forEach((n) => walk(n, "scene"));
    return out;
  }, [tree]);

  /** Posição (referencial do GLB) de um nó pelo uuid, para prender o ponto nele. */
  const posOfNode = useCallback((uuid: string): [number, number, number] | null => {
    const e = engineRef.current;
    const obj = e?.scene.getObjectByProperty("uuid", uuid);
    if (!e?.model || !obj) return null;
    e.model.updateMatrixWorld(true);
    const wp = glbRootOf(e.model).worldToLocal(obj.getWorldPosition(new THREE.Vector3()));
    return [+wp.x.toFixed(4), +wp.y.toFixed(4), +wp.z.toFixed(4)];
  }, [glbRootOf]);

  /** Caixa de seleção de nó do GLB (combo com filtro ao digitar) para prender luz/exaustão. */
  const nodePicker = (current: string | null | undefined, onPick: (name: string | null, pos: [number, number, number] | null, uuid: string | null) => void) => {
    const opts = flatNodes.filter((n) => n.name);
    const currentUuid = current ? opts.find((n) => n.name === current)?.uuid ?? "" : "";
    return (
      <div className="mt-1 flex items-center gap-1">
        <FilterableSelect
          value={currentUuid}
          placeholder={current ? `preso ao nó: ${current}` : "— prender a um nó do GLB —"}
          searchPlaceholder="digite parte do nome do nó… (ex.: gear)"
          ariaLabel="Prender a um nó do GLB"
          onChange={(uuid) => {
            if (!uuid) { onPick(null, null, null); return; }
            const n = flatNodes.find((x) => x.uuid === uuid);
            if (n) onPick(n.name, posOfNode(uuid), uuid);
          }}
          className="min-w-0 flex-1 rounded border border-sky-800 bg-slate-950 px-1 py-0.5 text-[9px] text-sky-100"
          title="Escolha um nó do GLB para prender este ponto nele (digite para filtrar): a posição atual é mantida (offset guardado) e ajustar X/Y/Z NÃO desvincula — acompanha o movimento e a rotação do nó"
          options={[
            { value: "", label: current ? `preso ao nó: ${current} — soltar (posição livre)` : "— prender a um nó do GLB —" },
            ...opts.map((n) => ({ value: n.uuid, label: `${n.name}${n.parent && n.parent !== "scene" ? `  (${n.parent})` : ""}` })),
          ]}
        />
        {opts.length === 0 && <span className="text-[8px] text-amber-300">nenhum nó no modelo</span>}
      </div>
    );
  };

  // ---------- árvore de luzes/exaustões (handlezinho: reordenar/agrupar) ----------
  const pointZoneOf = (e: ReactDragEvent<HTMLDivElement>): DropZone => {
    const r = e.currentTarget.getBoundingClientRect();
    const y = r.height > 0 ? (e.clientY - r.top) / r.height : 0.5;
    return y < 0.25 ? "before" : y > 0.75 ? "after" : "inside";
  };
  const dropPoint = (kind: "light" | "exhaust", targetId: string, zone: DropZone) => {
    const drag = dragPoint;
    setDragPoint(null);
    setDropPointHint(null);
    if (!drag || drag.kind !== kind || drag.id === targetId) return;
    if (kind === "light") setLights((ls) => moveTreeItem(ls, drag.id, targetId, zone));
    else setExhausts((xs) => moveTreeItem(xs, drag.id, targetId, zone));
    setLabMsg(zone === "inside"
      ? `${kind === "light" ? "Luz" : "Exaustão"} agrupada em árvore. Ordem e agrupamento salvam na config/catálogo e entram no histórico.`
      : `${kind === "light" ? "Luz" : "Exaustão"} reordenada — semelhantes juntas. A ordem salva na config/catálogo e entra no histórico.`);
  };
  const pointRows = <T extends { id: string; parentId?: string | null }>(kind: "light" | "exhaust", list: T[]) => {
    const rows: ReturnType<typeof flattenTree<T>> = [];
    let hideBelow = Infinity;
    for (const f of flattenTree(list)) {
      if (f.depth > hideBelow) continue;
      hideBelow = Infinity;
      rows.push(f);
      if (collapsedPoints.has(`${kind}:${f.item.id}`)) hideBelow = f.depth;
    }
    return rows;
  };
  /** handlezinho + árvore/desagrupar de um cartão de luz/exaustão */
  const pointTreeHead = (kind: "light" | "exhaust", id: string, depth: number, hasChildren: boolean, parentId: string | null | undefined, label: string) => (
    <>
      <span
        draggable
        role="button" tabIndex={0}
        aria-label={`Arrastar ${label} para reordenar ou agrupar em árvore`}
        title="Arraste para cima/baixo para reordenar (semelhantes juntas) · solte SOBRE outra para agrupar em árvore · Alt+↑/↓ reordena pelo teclado"
        onDragStart={(e) => { setDragPoint({ kind, id }); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", id); }}
        onDragEnd={() => { setDragPoint(null); setDropPointHint(null); }}
        onKeyDown={(e) => {
          if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
            e.preventDefault();
            const dir = e.key === "ArrowUp" ? -1 : 1;
            if (kind === "light") setLights((ls) => moveTreeItemBy(ls, id, dir));
            else setExhausts((xs) => moveTreeItemBy(xs, id, dir));
          }
        }}
        className="shrink-0 cursor-grab touch-none rounded px-0.5 py-1 text-slate-500 hover:bg-slate-800 hover:text-amber-300 active:cursor-grabbing"
      ><GripVertical size={12} /></span>
      {hasChildren && (
        <button
          onClick={() => setCollapsedPoints((st) => { const n = new Set(st); const k = `${kind}:${id}`; if (n.has(k)) n.delete(k); else n.add(k); return n; })}
          className="shrink-0 rounded bg-emerald-900/50 px-1 font-mono text-[8px] font-bold text-emerald-300 hover:bg-emerald-800/60"
          title={collapsedPoints.has(`${kind}:${id}`) ? "Mostrar os elementos da árvore" : "Esconder os elementos da árvore"}
        >{collapsedPoints.has(`${kind}:${id}`) ? "▸" : "▾"} árvore · {kind === "light" ? subtreeIds(lights, id).length : subtreeIds(exhausts, id).length}</button>
      )}
      {depth > 0 && parentId && (
        <button
          onClick={() => dropPointUngroup(kind, id, parentId)}
          className="shrink-0 rounded border border-slate-700 px-1 py-0.5 font-mono text-[8px] font-bold text-slate-400 hover:border-amber-400 hover:text-amber-300"
          title="Tirar do grupo (vira elemento solto)"
        >⤴ desagrupar</button>
      )}
    </>
  );
  const dropPointUngroup = (kind: "light" | "exhaust", id: string, parentId: string) => {
    if (kind === "light") setLights((ls) => moveTreeItem(ls, id, parentId, "after"));
    else setExhausts((xs) => moveTreeItem(xs, id, parentId, "after"));
    setLabMsg(`${kind === "light" ? "Luz" : "Exaustão"} saiu do grupo.`);
  };
  const pointCardProps = (kind: "light" | "exhaust", id: string) => ({
    onDragOver: (e: ReactDragEvent<HTMLDivElement>) => {
      if (dragPoint?.kind === kind && dragPoint.id !== id) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setDropPointHint({ kind, id, zone: pointZoneOf(e) });
      }
    },
    onDragLeave: () => setDropPointHint((h) => (h?.kind === kind && h.id === id ? null : h)),
    onDrop: (e: ReactDragEvent<HTMLDivElement>) => { e.preventDefault(); dropPoint(kind, id, pointZoneOf(e)); },
  });
  const pointHintCls = (kind: "light" | "exhaust", id: string) => {
    const hint = dropPointHint?.kind === kind && dropPointHint.id === id && dragPoint?.id !== id ? dropPointHint.zone : null;
    return hint === "inside" ? "border-emerald-300 bg-emerald-500/15 ring-2 ring-emerald-400/60"
      : hint === "before" ? "border-t-2 border-t-amber-300"
      : hint === "after" ? "border-b-2 border-b-amber-300" : "";
  };

  // ---------- vínculo luz/exaustão ↔ nó com offset local ----------
  type BoundUiPoint = { position: Vec3; node?: string | null; nodeOffset?: Vec3 };
  const nodeObjOf = (point: BoundUiPoint, uuid?: string | null): THREE.Object3D | null => {
    const e = engineRef.current;
    if (!e?.model) return null;
    if (uuid) return e.scene.getObjectByProperty("uuid", uuid) ?? null;
    return point.node ? e.model.getObjectByName(point.node) ?? null : null;
  };
  const glbRootNow = (): THREE.Object3D | null => {
    const e = engineRef.current;
    return e?.model ? glbRootOf(e.model) : null;
  };
  /** Posição exibida nos campos X/Y/Z: viva (nó+offset) quando vinculado. */
  const displayPos = (point: BoundUiPoint): Vec3 => {
    const node = nodeObjOf(point);
    const root = glbRootNow();
    return point.node && node && root ? glbPositionOfBound(node, root, point.nodeOffset) : point.position;
  };
  /** Ajustar X/Y/Z atualiza o offset MANTENDO o vínculo (nunca desvincula). */
  const adjustPoint = <T extends BoundUiPoint,>(point: T, axis: number, value: number): T =>
    adjustBoundPointAxis(point, axis, value, nodeObjOf(point), glbRootNow());
  /** Prender/soltar pelo seletor de nó (soltar = opção explícita ou botão). */
  const pickNode = <T extends BoundUiPoint,>(point: T, name: string | null, pos: Vec3 | null, uuid: string | null): T => {
    if (!name) return unbindPoint(point, nodeObjOf(point), glbRootNow());
    return bindPoint(point, name, nodeObjOf(point, uuid), glbRootNow(), pos);
  };
  const offsetLabel = (point: BoundUiPoint): string => {
    const o = point.nodeOffset;
    if (!point.node) return "posição livre";
    if (!o || o.every((v) => Math.abs(v) < 0.0005)) return `✓ preso ao nó: ${point.node}`;
    return `✓ preso ao nó: ${point.node} (offset ${o.map((v) => v.toFixed(2)).join(", ")})`;
  };

  // ---------- configuração em arquivo (salvar / ler do disco) ----------
  const downloadBlob = (blob: Blob, name: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  };
  /** Configuração completa atual (articulações, luzes, escala, orientação, parâmetros). */
  const currentConfig = useCallback((): ImportedConfig & { schema: string } => {
    const e = engineRef.current;
    const labCfg = e?.art
      ? e.art.serialize(labSessionId || selectedId, mode === "local" ? localName ?? "Importado" : selected?.name ?? dbEntry?.name ?? selectedId, { idx: clipIdx, speed, loop: clipLoop }, labPreset, vehicleType, separationsRef.current)
      : null;
    return {
      schema: "sbvs.aircraft-config",
      aircraftId: mode === "local" ? importedConfig?.aircraftId ?? selectedId : selectedId,
      name: mode === "local" ? localName ?? "Importado" : selected?.name ?? dbEntry?.name ?? selectedId,
      lab: labCfg ? { preset: labCfg.preset, vehicleType: labCfg.vehicleType, articulations: labCfg.articulations, separations: labCfg.separations, clip: labCfg.clip } : undefined,
      lights,
      exhausts,
      cockpit,
      materials: Object.entries(matOverrides).map(([name, v]) => ({ name, texture: null, ...v })),
      scale: baseScale * calib,
      orientation,
      customSpec: importedConfig?.customSpec ?? dbEntry?.customSpec,
    };
  }, [labSessionId, selectedId, mode, localName, selected, dbEntry, clipIdx, speed, clipLoop, labPreset, vehicleType, lights, exhausts, cockpit, matOverrides, calib, baseScale, importedConfig, orientation]);

  /** Aplica os campos de uma configuração (histórico/importação) no estado atual. */
  function applyConfigFields(cfg: ImportedConfig) {
    if (cfg.lab?.articulations) {
      setLab(normalizeTreeOrder(cfg.lab.articulations.map((a) => ({ ...a, manual: null }))));
      if (cfg.lab.preset) setLabPreset(cfg.lab.preset);
      setVehicleType(cfg.lab.vehicleType ?? "aircraft");
    }
    if (cfg.lights) setLights(normalizeTreeOrder(ensureUniqueTreeIds(cfg.lights.map((l) => ({ ...l, nodeOffset: sanitizeNodeOffset(l.nodeOffset), ...sanitizeLightFields(l) })))));
    if (cfg.exhausts) setExhausts(normalizeTreeOrder(ensureUniqueTreeIds(cfg.exhausts.map((x) => ({ ...x, nodeOffset: sanitizeNodeOffset(x.nodeOffset) })))));
    if (cfg.cockpit) { setCockpit(sanitizeCockpit(cfg.cockpit)); setEyeEstimate(null); }
    if (cfg.materials) setMatOverrides(Object.fromEntries(cfg.materials.filter((x) => x.roughness !== undefined || x.metalness !== undefined || x.opacity !== undefined).map((x) => [x.name, { roughness: x.roughness, metalness: x.metalness, opacity: x.opacity }])));
    if (typeof cfg.scale === "number" && cfg.scale > 0) setCalib(cfg.scale / Math.max(1e-6, baseScale));
    if (cfg.orientation) {
      orientationDirtyRef.current = false;
      setOrientation(clampOrientation(cfg.orientation));
      applyOrientationToModel(clampOrientation(cfg.orientation));
    }
    setImportedConfig(cfg);
  }

  // ---------------- histórico completo de alterações (banco + local) ----------------
  const histModelKey = () => labSessionId || labSessionIdFromMode();
  const currentConfigRef = useRef(currentConfig);
  currentConfigRef.current = currentConfig;

  /** Grava uma alteração no log (banco; fallback local se indisponível). */
  const recordHistory = useCallback(async (
    kind: string,
    description: string,
    snapshot?: Record<string, unknown>,
    force = false,
  ) => {
    const modelKey = labSessionId || (mode === "local" ? `imported:${localName ?? "modelo"}` : selectedId);
    if (!modelKey) return;
    const snap = snapshot ?? (currentConfigRef.current() as unknown as Record<string, unknown>);
    const key = snapshotKey(snap);
    if (!force && histLastKeyRef.current === key) return;
    histLastKeyRef.current = key;
    const aircraftId = (snap.aircraftId as string) || selectedId || modelKey;
    const localEntry: InspectorHistoryEntry = {
      id: null, aircraftId, modelKey, kind, description, snapshot: snap,
      createdAt: new Date().toISOString(), source: "local",
    };
    try {
      const saved = await appendInspectorHistory(aircraftId, { modelKey, kind, description, snapshot: snap });
      setHistEntries((list) => [saved, ...list.filter((e) => e.id !== saved.id)]);
      setHistPointer(0);
    } catch {
      appendLocalHistory(localEntry);
      setHistEntries((list) => [localEntry, ...list]);
      setHistPointer(0);
      setHistMsg("Histórico gravado localmente (banco/token admin indisponível) — nada se perdeu; ao salvar no catálogo com token, as próximas alterações vão para o banco.");
    }
  }, [labSessionId, mode, localName, selectedId]);
  const recordHistoryRef = useRef(recordHistory);
  recordHistoryRef.current = recordHistory;

  /** Carrega o log do modelo ao abrir/trocar (banco + entradas só locais). */
  useEffect(() => {
    const modelKey = labSessionId;
    if (!modelKey || histLoadedForRef.current === modelKey) return;
    histLoadedForRef.current = modelKey;
    let alive = true;
    void (async () => {
      const local = loadLocalHistory(modelKey);
      let db: InspectorHistoryEntry[] = [];
      try {
        db = await listInspectorHistory(selectedId || modelKey, modelKey);
      } catch { /* banco indisponível: fica o local */ }
      if (!alive) return;
      const seen = new Set(db.map((e) => `${e.createdAt}|${e.description}`));
      const merged = [...db, ...local.filter((e) => !seen.has(`${e.createdAt}|${e.description}`))]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      setHistEntries(merged);
      setHistPointer(0);
      histLastKeyRef.current = merged[0] ? snapshotKey(merged[0].snapshot) : null;
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [labSessionId]);

  /** Registro automático: qualquer alteração de configuração entra no log. */
  useEffect(() => {
    if (!labSessionId || histLoadedForRef.current !== labSessionId || histSuppressRef.current) return;
    const snap = currentConfig() as unknown as Record<string, unknown>;
    const key = snapshotKey(snap);
    if (histLastKeyRef.current === key) return;
    const timer = window.setTimeout(() => {
      if (histSuppressRef.current) return;
      const now = currentConfigRef.current() as unknown as Record<string, unknown>;
      if (snapshotKey(now) === histLastKeyRef.current) return;
      setHistEntries((list) => {
        const desc = describeSnapshotDiff(list[0]?.snapshot ?? null, now) ?? "Configuração alterada";
        void recordHistoryRef.current("alteracao", desc, now);
        return list;
      });
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [currentConfig, labSessionId]);

  /** Restaura qualquer ponto do histórico — cria nova entrada, nunca apaga. */
  const restoreHistoryEntry = async (entry: InspectorHistoryEntry, pointerAfter: number) => {
    if (histBusy) return;
    setHistBusy(true);
    histSuppressRef.current = true;
    try {
      const cfg = entry.snapshot as unknown as ImportedConfig;
      const modelKey = histModelKey();
      // sessão do laboratório volta junto (poses/separações ao recarregar)
      if (cfg.lab) {
        saveLabSession({
          version: 1, aircraftId: modelKey, name: cfg.name ?? modelKey,
          preset: cfg.lab.preset ?? "none", vehicleType: cfg.lab.vehicleType ?? "aircraft",
          articulations: (cfg.lab.articulations ?? []).map((a) => ({ ...a, manual: null })),
          separations: sanitizeSeparations(cfg.lab.separations),
          clip: cfg.lab.clip ?? { idx: -1, speed: 1, loop: true },
          updatedAt: Date.now(),
        });
      }
      const sepsNow = JSON.stringify(separationsRef.current);
      const sepsTarget = JSON.stringify(sanitizeSeparations(cfg.lab?.separations));
      if (sepsNow !== sepsTarget) {
        // separações/cortes só reaplicam limpos num modelo recarregado
        pendingRestoreRef.current = cfg;
        if (mode === "local" && sourceFilesRef.current?.length) await importLocal(sourceFilesRef.current);
        else await loadRegistry();
      } else {
        applyConfigFields(cfg);
      }
      const when = new Date(entry.createdAt).toLocaleString("pt-BR");
      await recordHistory("restauracao", `Restaurado ponto de ${when} — ${entry.description}`,
        entry.snapshot, true);
      setHistPointer(pointerAfter);
      setHistMsg(`Ponto de ${when} restaurado. O histórico foi mantido inteiro — a restauração entrou como nova entrada. Confira e salve no catálogo para valer no voo.`);
    } finally {
      histSuppressRef.current = false;
      setHistBusy(false);
    }
  };

  const exportConfig = useCallback(() => {
    const cfg = currentConfig();
    downloadBlob(new Blob([JSON.stringify(cfg, null, 2)], { type: "application/json" }), `config-${cfg.aircraftId}.json`);
    setConfigMsg("Configuração exportada (articulações, luzes, exaustão, câmera do cockpit, escala, orientação e parâmetros).");
  }, [currentConfig]);

  /** GLB + configuração juntos: baixa o modelo e o arquivo de configuração. */
  const exportGlbWithConfig = useCallback(async () => {
    const cfg = currentConfig();
    try {
      const src = sourceFilesRef.current?.find((f) => /\.glb$/i.test(f.name));
      if (src) downloadBlob(src, src.name);
      else if (sourceFilesRef.current?.length) downloadBlob(await packGltf(sourceFilesRef.current), `${(localName ?? "modelo").replace(/\.[^.]+$/, "")}.glb`);
      else if (dbRef) {
        const r = await fetch(dbRef.modelUrl);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        downloadBlob(await r.blob(), `${cfg.aircraftId}-v${dbRef.version}.glb`);
      } else throw new Error("nenhum GLB carregado (importe um arquivo ou carregue o GLB do banco)");
      downloadBlob(new Blob([JSON.stringify(cfg, null, 2)], { type: "application/json" }), `config-${cfg.aircraftId}.json`);
      setConfigMsg("GLB e configuração exportados (dois arquivos).");
    } catch (err) {
      setConfigMsg(`Falha ao exportar GLB: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [currentConfig, packGltf, localName, dbRef]);

  /** Lê uma configuração do disco e aplica no modelo atual (sem reconfigurar). */
  const importConfigFile = useCallback(async (f: File) => {
    try {
      const raw = JSON.parse(await f.text()) as Record<string, unknown>;
      // aceita: arquivo de configuração do Inspector, manifesto do catálogo ou LabConfig
      let cfg: ImportedConfig;
      if (raw.schema === "sbvs.aircraft-manifest") {
        const v = validateManifest(raw);
        if (!v.ok || !v.manifest) throw new Error(v.errors.slice(0, 3).map((x) => `${x.path}: ${x.message}`).join(" · "));
        const m = v.manifest;
        cfg = { aircraftId: m.id, name: m.name, lab: m.lab, lights: m.lights, exhausts: m.emitters.filter((e) => e.kind === "afterburner"), cockpit: m.cockpit, materials: m.materials, scale: m.scale, orientation: m.orientation, customSpec: m.customSpec };
      } else if (Array.isArray(raw.articulations)) {
        cfg = { lab: { preset: (raw.preset as LabConfig["preset"]) ?? "none", vehicleType: (raw.vehicleType as VehicleType) ?? "aircraft", articulations: raw.articulations as ArticulationDef[], separations: sanitizeSeparations(raw.separations), clip: (raw.clip as LabConfig["clip"]) ?? { idx: -1, speed: 1, loop: true } } };
      } else {
        cfg = raw as ImportedConfig;
      }
      if (cfg.lab?.separations) {
        const seps = sanitizeSeparations(cfg.lab.separations);
        const e = engineRef.current;
        if (e?.model && seps.length) {
          applySeparations(e.model, seps);
          setTree(buildTree(e.model));
        }
        setSeparations(seps);
      }
      if (cfg.lab?.articulations) {
        setLab(normalizeTreeOrder(cfg.lab.articulations.map((a) => ({ ...a, manual: null }))));
        if (cfg.lab.preset) setLabPreset(cfg.lab.preset);
        setVehicleType(cfg.lab.vehicleType ?? "aircraft");
      }
      // offset/cabine de arquivo antigo ou editado à mão: saneados de forma
      // tolerante (clamp, inválido = padrão) — nunca quebram a leitura
      if (cfg.lights) setLights(normalizeTreeOrder(ensureUniqueTreeIds(cfg.lights.map((l) => ({ ...l, nodeOffset: sanitizeNodeOffset(l.nodeOffset), ...sanitizeLightFields(l) })))));
      if (cfg.exhausts) setExhausts(normalizeTreeOrder(ensureUniqueTreeIds(cfg.exhausts.map((x) => ({ ...x, nodeOffset: sanitizeNodeOffset(x.nodeOffset) })))));
      if (cfg.cockpit) { setCockpit(sanitizeCockpit(cfg.cockpit)); setEyeEstimate(null); }
      if (cfg.materials) setMatOverrides(Object.fromEntries(cfg.materials.filter((x) => x.roughness !== undefined || x.metalness !== undefined || x.opacity !== undefined).map((x) => [x.name, { roughness: x.roughness, metalness: x.metalness, opacity: x.opacity }])));
      if (typeof cfg.scale === "number" && cfg.scale > 0) setCalib(cfg.scale / Math.max(1e-6, baseScale));
      if (cfg.orientation) {
        orientationDirtyRef.current = false;
        setOrientation(clampOrientation(cfg.orientation));
        applyOrientationToModel(clampOrientation(cfg.orientation));
      }
      setImportedConfig(cfg);
      setConfigMsg(`Configuração aplicada: ${cfg.lab?.articulations.length ?? 0} articulações, ${cfg.lights?.length ?? 0} luzes, ${cfg.exhausts?.length ?? 0} exaustões${cfg.cockpit?.eye ? ", câmera do cockpit" : ""}${cfg.customSpec ? ", parâmetros da aeronave" : ""}. Confira no LABORATÓRIO e salve na aba CATÁLOGO.`);
      setTab("lab");
      window.setTimeout(() => void recordHistoryRef.current("importacao", "Configuração lida do disco aplicada"), 0);
    } catch (err) {
      setConfigMsg(`Não foi possível ler a configuração: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [baseScale, applyOrientationToModel]);

  // prévia imediata dos ajustes de material no display 3D
  useEffect(() => {
    const e = engineRef.current;
    if (!e?.model) return;
    e.model.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || !mesh.material) return;
      for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (!mat || mat.name.startsWith("__")) continue;
        const std = mat as THREE.MeshStandardMaterial;
        if (!matOriginalsRef.current.has(mat.uuid)) {
          matOriginalsRef.current.set(mat.uuid, { roughness: std.roughness, metalness: std.metalness, opacity: mat.opacity, transparent: mat.transparent, depthWrite: mat.depthWrite });
        }
        const orig = matOriginalsRef.current.get(mat.uuid)!;
        const ov = matOverrides[mat.name];
        if (typeof std.roughness === "number") std.roughness = ov?.roughness ?? orig.roughness ?? std.roughness;
        if (typeof std.metalness === "number") std.metalness = ov?.metalness ?? orig.metalness ?? std.metalness;
        const op = ov?.opacity ?? orig.opacity;
        mat.opacity = op;
        mat.transparent = op < 1 || orig.transparent;
        mat.depthWrite = op < 1 ? false : orig.depthWrite;
        mat.needsUpdate = true;
      }
    });
  }, [matOverrides, matInfo]);

  // TESTAR LUZES: acende no display como no voo (nav fixa, beacon/strobe
  // piscando no ritmo, pouso/táxi com feixe na direção configurada),
  // escurecendo o ambiente para enxergar posição/cor/direção.
  useEffect(() => {
    const e = engineRef.current;
    if (!testLights || !e?.model) return;
    const prev = { amb: e.amb.intensity, hemi: e.hemi.intensity, key: e.key.intensity, rim: e.rim.intensity };
    e.amb.intensity *= 0.18; e.hemi.intensity *= 0.18; e.key.intensity *= 0.22; e.rim.intensity *= 0.3;
    const group = new THREE.Group();
    group.name = "__light_test";
    e.model.updateMatrixWorld(true);
    const root = glbRootOf(e.model);
    const blinkers: { obj: THREE.Object3D; kind: string }[] = [];
    // luz presa a nó acompanha o nó em tempo real (trem abrindo/fechando etc.)
    const followers: (() => void)[] = [];
    // mesmo brilho das Opções do voo (sbvs-options.lightBrightness, padrão 100%)
    const brightness = (() => { try { const v = JSON.parse(localStorage.getItem("sbvs-options") ?? "null")?.lightBrightness; return typeof v === "number" && v > 0 ? v : 1; } catch { return 1; } })();
    const span = new THREE.Box3().setFromObject(e.model).getSize(new THREE.Vector3()).x || 10;
    for (const [li, l] of lights.entries()) {
      if (l.enabled === false) continue; // desligada: testar uma de cada vez
      const node = l.node ? e.model.getObjectByName(l.node) : null;
      // vinculado: origem do nó + offset local (posição exata ajustada)
      const pos = node ? boundWorldPosition(node, l.nodeOffset) : root.localToWorld(new THREE.Vector3(l.position[0], l.position[1], l.position[2]));
      // referência = pose de REPOUSO do nó (não a pose de agora)
      const refLocalQuat = node ? restLocalQuatOf(e.model, e.art, node) : null;
      const lightMode = lightModeOf(l);
      const hideSource = l.hideSource === true;
      const color = new THREE.Color(l.color ?? (l.kind === "beacon" ? "#ff3b1f" : l.kind === "landing" || l.kind === "taxi" ? "#fff4e0" : "#ffffff"));
      if (hideSource) {
        // fonte invisível: só marcador discreto de edição + efeito
        const marker = discreetMarker(color.getHex());
        marker.position.copy(pos);
        tagPick(marker, { kind: "light", index: li });
        group.add(marker);
        if (node) followers.push(() => marker.position.copy(boundWorldPosition(node, l.nodeOffset)));
      } else {
        // lente HDR + halo iguais ao voo/procedural (antes: esferinha cor <=1
        // sem halo, abaixo do bloom — TESTAR LUZES parecia fraco)
        const bulb = aircraftLightGroup({
          kind: l.kind, color: l.color ?? (l.kind === "beacon" ? "#ff3b1f" : l.kind === "landing" || l.kind === "taxi" ? "#fff4e0" : "#ffffff"),
          span, bulbRadius: l.kind === "landing" || l.kind === "taxi" ? 0.16 : 0.11,
          depthTest: false, renderOrder: 1000, brightness, intensity: clampLightIntensity(l.intensity), hdr: l.hdr, haloScale: clampLightHalo(l.halo), lensScale: clampLightLens(l.lensSize),
        });
        bulb.position.copy(pos);
        tagPick(bulb, { kind: "light", index: li });
        group.add(bulb);
        if (node) followers.push(() => bulb.position.copy(boundWorldPosition(node, l.nodeOffset)));
        if (l.kind === "beacon" || l.kind === "strobe") blinkers.push({ obj: bulb, kind: l.kind });
      }
      if (lightMode === "directional") {
        const d = lightAimVector(l.direction);
        const baseDir = new THREE.Vector3(d[0], d[1], d[2]);
        const dirOf = () => {
          const local = node && refLocalQuat
            ? baseDir.clone().applyQuaternion(nodeLocalDeltaQuaternion(node, e.model!, refLocalQuat))
            : baseDir.clone();
          return local.applyQuaternion(e.model!.getWorldQuaternion(new THREE.Quaternion())).normalize();
        };
        const dir = dirOf();
        const coneRad = clampLightCone(l.coneAngle) * Math.PI / 180;
        const spot = new THREE.SpotLight(color, 900 * brightness * clampLightIntensity(l.intensity), 220, coneRad, 0.55, 1.4);
        spot.position.copy(pos);
        spot.target.position.copy(pos).addScaledVector(dir, 60);
        group.add(spot, spot.target);
        if (l.kind === "beacon" || l.kind === "strobe") blinkers.push({ obj: spot, kind: l.kind });
        // cone translúcido do feixe (raio pelo foco configurado)
        const coneLen = 14;
        const cone = new THREE.Mesh(
          new THREE.ConeGeometry(coneLen * Math.tan(Math.min(coneRad, 1.15)), coneLen, 20, 1, true),
          new THREE.MeshBasicMaterial({ color, transparent: true, opacity: Math.min(0.35, 0.10 * clampLightIntensity(l.intensity)), depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending })
        );
        cone.position.copy(pos).addScaledVector(dir, coneLen / 2);
        cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir);
        cone.renderOrder = 999;
        tagPick(cone, { kind: "light", index: li });
        group.add(cone);
        if (node) followers.push(() => {
          const pp = boundWorldPosition(node, l.nodeOffset);
          // feixe gira junto com o pivô do nó, desde a pose de repouso:
          // nó de volta ao repouso = direção exatamente a configurada
          const dd = dirOf();
          spot.position.copy(pp);
          spot.target.position.copy(pp).addScaledVector(dd, 60);
          cone.position.copy(pp).addScaledVector(dd, coneLen / 2);
          cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dd);
        });
      } else if (hideSource) {
        // omni de fonte invisível: iluminação sem lente/halo
        const pt = new THREE.PointLight(color, 140 * brightness * clampLightIntensity(l.intensity), 60, 1.6);
        pt.position.copy(pos);
        group.add(pt);
        if (l.kind === "beacon" || l.kind === "strobe") blinkers.push({ obj: pt, kind: l.kind });
        if (node) followers.push(() => pt.position.copy(boundWorldPosition(node, l.nodeOffset)));
      }
    }
    e.scene.add(group);
    let raf = 0;
    const followLoop = () => { raf = requestAnimationFrame(followLoop); for (const f of followers) f(); };
    if (followers.length) followLoop();
    const iv = window.setInterval(() => {
      const now = performance.now();
      for (const b of blinkers) {
        b.obj.visible = b.kind === "beacon" ? beaconOnAt(now) : strobeOnAt(now);
      }
    }, 40);
    return () => {
      cancelAnimationFrame(raf);
      window.clearInterval(iv);
      e.amb.intensity = prev.amb; e.hemi.intensity = prev.hemi; e.key.intensity = prev.key; e.rim.intensity = prev.rim;
      group.removeFromParent();
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); }
        const sp = o as THREE.Sprite;
        if (sp.isSprite) (sp.material as THREE.Material).dispose();
      });
    };
  }, [testLights, lights, localName, selectedId, dbSource, calib, groundTick, glbRootOf, orientation]);

  // TESTAR EXAUSTÃO: chama/heat haze/rastro a partir dos pontos configurados,
  // com potência ajustável (marcha lenta → máxima → pós-combustão).
  useEffect(() => {
    const e = engineRef.current;
    if (!testExhaust || !e?.model) return;
    const group = new THREE.Group();
    group.name = "__exhaust_test";
    e.model.updateMatrixWorld(true);
    const root = glbRootOf(e.model);
    const back = new THREE.Vector3(0, 0, 1).applyQuaternion(e.model.getWorldQuaternion(new THREE.Quaternion())).normalize();
    const flames: THREE.Mesh[] = [];
    const followers: (() => void)[] = []; // exaustão presa a nó segue o nó
    const pw = exhaustPower;
    const ab = pw > 1.02;
    for (const [xi, x] of exhausts.entries()) {
      const node = x.node ? e.model.getObjectByName(x.node) : null;
      const pos = node ? boundWorldPosition(node, x.nodeOffset) : root.localToWorld(new THREE.Vector3(x.position[0], x.position[1], x.position[2]));
      const refLocalQuat = node ? restLocalQuatOf(e.model, e.art, node) : null;
      const r = 0.32 * (x.scale ?? 1);
      const mkCone = (radius: number, len: number, color: number, opacity: number, additive = true) => {
        const cone = new THREE.Mesh(
          new THREE.ConeGeometry(radius, len, 18, 1, true),
          new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending })
        );
        cone.position.copy(pos).addScaledVector(back, len / 2);
        cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), back);
        cone.renderOrder = 998;
        tagPick(cone, { kind: "exhaust", index: xi });
        group.add(cone);
        return cone;
      };
      // chama: curta/translúcida em marcha lenta, longa e azulada na pós-combustão
      const flameLen = (ab ? 7.5 : 1.2 + pw * 3.2) * (x.scale ?? 1);
      flames.push(mkCone(r * (ab ? 1 : 0.8), flameLen, ab ? 0xff7a2a : 0xff9a40, ab ? 0.55 : 0.16 + pw * 0.22));
      flames.push(mkCone(r * 0.55, flameLen * 0.6, ab ? 0x9ad0ff : 0xffd9a0, ab ? 0.8 : 0.25 + pw * 0.3));
      // heat haze: cone de ar quente atrás da chama (aproximação visual do tremular)
      mkCone(r * 1.5, 3 + pw * 6, 0xcfe8ff, 0.05 + pw * 0.05);
      // rastro leve de queima
      mkCone(r * 0.9, 6 + pw * 16, 0x8a6a4a, 0.05 + pw * 0.07, false);
      const glow = new THREE.PointLight(0xff9a40, ab ? 260 : 20 + pw * 90, 26, 1.8);
      glow.position.copy(pos).addScaledVector(back, 0.6);
      group.add(glow);
      if (node) {
        const cones = group.children.filter((c) => c !== glow).slice(-4) as THREE.Mesh[];
        const lens = [flameLen, flameLen * 0.6, 3 + pw * 6, 6 + pw * 16];
        followers.push(() => {
          const pp = boundWorldPosition(node, x.nodeOffset);
          // chama gira junto com o pivô do nó vinculado, desde a pose de repouso
          const bb = new THREE.Vector3(0, 0, 1)
            .applyQuaternion(refLocalQuat ? nodeLocalDeltaQuaternion(node, e.model!, refLocalQuat) : new THREE.Quaternion())
            .applyQuaternion(e.model!.getWorldQuaternion(new THREE.Quaternion())).normalize();
          cones.forEach((cone, ci) => {
            cone.position.copy(pp).addScaledVector(bb, lens[ci] / 2);
            cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), bb);
          });
          glow.position.copy(pp).addScaledVector(bb, 0.6);
        });
      }
    }
    e.scene.add(group);
    let raf = 0;
    const followLoop = () => { raf = requestAnimationFrame(followLoop); for (const f of followers) f(); };
    if (followers.length) followLoop();
    const iv = window.setInterval(() => {
      const f = 0.92 + Math.random() * 0.16;
      for (const fl of flames) fl.scale.set(1, f, 1);
    }, 50);
    return () => {
      cancelAnimationFrame(raf);
      window.clearInterval(iv);
      group.removeFromParent();
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); }
      });
    };
  }, [testExhaust, exhaustPower, exhausts, localName, selectedId, dbSource, calib, groundTick, glbRootOf, orientation]);

  // Prévia das luzes no display 3D, SEMPRE em tempo real (sem precisar do
  // TESTAR LUZES): cada ponto é desenhado como a luz de verdade (lente+halo),
  // então LIGADA, LENTE HDR, HALO e INTENSIDADE mudam na hora ao ajustar.
  // Antes era só uma esferinha fixa de marcador — mexer nos controles não
  // mudava nada na vista normal. Desligada vira marcador cinza apagado (o
  // ponto não some). Com TESTAR LUZES ligado, quem desenha é o teste
  // (ambiente escuro, piscando, feixe) e esta prévia sai para não duplicar.
  useEffect(() => {
    const e = engineRef.current;
    if (!e?.model) return;
    const group = new THREE.Group();
    group.name = "__light_markers";
    // As luzes PRÓPRIAS do modelo carregado (manifesto/procedural/nós do GLB)
    // nascem acesas e ficavam por cima da prévia: desligar/intensidade não
    // mudava nada, nem no TESTAR LUZES. Com pontos configurados, quem manda
    // no display é a prévia/teste — esconde as do modelo e restaura ao sair.
    const hiddenOwn: { obj: THREE.Object3D; vis: boolean }[] = [];
    if (lights.length || exhausts.length) {
      const hide = (obj: THREE.Object3D | null | undefined) => {
        if (obj && obj.visible) { hiddenOwn.push({ obj, vis: obj.visible }); obj.visible = false; }
      };
      e.model.traverse((o) => {
        if (lights.length && (o.name.startsWith("__light_") || o.name === "__light_halo")) hide(o);
        if (exhausts.length && (o.name === "__afterburner" || o.name === "__nozzle_glow")) hide(o);
      });
      const proc = e.visual?.procedural ?? (e.visual as unknown as { engineModel?: { nav: THREE.Object3D[]; beacons: THREE.Object3D[]; strobes: THREE.Object3D[]; landing: THREE.Object3D[] } } | null)?.engineModel;
      if (lights.length && proc) for (const arr of [proc.nav, proc.beacons, proc.strobes, proc.landing]) for (const o of arr) hide(o);
    }
    e.model.updateMatrixWorld(true);
    const root = glbRootOf(e.model);
    const span = new THREE.Box3().setFromObject(e.model).getSize(new THREE.Vector3()).x || 10;
    const brightness = (() => { try { const v = JSON.parse(localStorage.getItem("sbvs-options") ?? "null")?.lightBrightness; return typeof v === "number" && v > 0 ? v : 1; } catch { return 1; } })();
    const followers: (() => void)[] = []; // luz/exaustão presa a nó segue o nó
    const nodeObj = (name: string | null | undefined) => (name ? e.model!.getObjectByName(name) : null);
    const posOf = (point: { node?: string | null; position: [number, number, number]; nodeOffset?: Vec3 }) => {
      const n = point.node ? e.model!.getObjectByName(point.node) : null;
      return n ? boundWorldPosition(n, point.nodeOffset) : root.localToWorld(new THREE.Vector3(point.position[0], point.position[1], point.position[2]));
    };
    if (!testLights) {
      for (const [li, l] of lights.entries()) {
        const pos = posOf(l);
        if (l.enabled === false) {
          const off = new THREE.Mesh(
            new THREE.SphereGeometry(0.09, 10, 8),
            new THREE.MeshBasicMaterial({ color: 0x64748b, depthTest: false, transparent: true, opacity: 0.35, wireframe: true })
          );
          off.renderOrder = 999;
          off.position.copy(pos);
          tagPick(off, { kind: "light", index: li });
          group.add(off);
          const offNode = nodeObj(l.node);
          if (offNode) followers.push(() => off.position.copy(boundWorldPosition(offNode, l.nodeOffset)));
          continue;
        }
        if (l.hideSource === true) {
          // fonte invisível: marcador discreto de edição (não perder de vista)
          const marker = discreetMarker(new THREE.Color(l.color ?? "#ffffff").getHex());
          marker.position.copy(pos);
          tagPick(marker, { kind: "light", index: li });
          group.add(marker);
          const markerNode = nodeObj(l.node);
          if (markerNode) followers.push(() => marker.position.copy(boundWorldPosition(markerNode, l.nodeOffset)));
        } else {
          const bulb = aircraftLightGroup({
            kind: l.kind, color: l.color ?? (l.kind === "beacon" ? "#ff3b1f" : l.kind === "landing" || l.kind === "taxi" ? "#fff4e0" : "#ffffff"),
            span, bulbRadius: l.kind === "landing" || l.kind === "taxi" ? 0.16 : 0.11,
            depthTest: false, renderOrder: 1000, brightness, intensity: clampLightIntensity(l.intensity), hdr: l.hdr, haloScale: clampLightHalo(l.halo), lensScale: clampLightLens(l.lensSize),
          });
          bulb.position.copy(pos);
          tagPick(bulb, { kind: "light", index: li });
          group.add(bulb);
          const bulbNode = nodeObj(l.node);
          if (bulbNode) followers.push(() => bulb.position.copy(boundWorldPosition(bulbNode, l.nodeOffset)));
        }
        if (lightModeOf(l) === "directional") {
          const d = lightAimVector(l.direction);
          const baseDir = new THREE.Vector3(d[0], d[1], d[2]);
          const arrowNode = nodeObj(l.node);
          const refLocalQuat = arrowNode ? restLocalQuatOf(e.model, e.art, arrowNode) : null;
          const dirOf = () => {
            const local = arrowNode && refLocalQuat
              ? baseDir.clone().applyQuaternion(nodeLocalDeltaQuaternion(arrowNode, e.model!, refLocalQuat))
              : baseDir.clone();
            return local.applyQuaternion(e.model!.getWorldQuaternion(new THREE.Quaternion())).normalize();
          };
          const arrow = new THREE.ArrowHelper(dirOf(), pos.clone(), 2.2, 0xffe9a8, 0.55, 0.3);
          arrow.traverse((o) => { o.renderOrder = 999; const m = o as THREE.Mesh; if (m.material) (m.material as THREE.Material).depthTest = false; });
          tagPick(arrow, { kind: "light", index: li });
          group.add(arrow);
          if (arrowNode) {
            followers.push(() => {
              arrow.position.copy(boundWorldPosition(arrowNode, l.nodeOffset));
              arrow.setDirection(dirOf());
            });
          }
        }
      }
    }
    for (const [xi, x] of exhausts.entries()) {
      const mesh = new THREE.Mesh(
        new THREE.SphereGeometry(0.16, 10, 8),
        new THREE.MeshBasicMaterial({ color: 0xff7a2a, depthTest: false, transparent: true, opacity: 0.95 })
      );
      mesh.renderOrder = 999;
      mesh.position.copy(posOf(x));
      tagPick(mesh, { kind: "exhaust", index: xi });
      group.add(mesh);
      const exNode = nodeObj(x.node);
      if (exNode) followers.push(() => mesh.position.copy(boundWorldPosition(exNode, x.nodeOffset)));
    }
    // marcador do olho do piloto (ciano) + seta do olhar, fora da vista
    // COCKPIT — para posicionar vendo onde a cabeça fica no modelo
    const eye = cockpit.eye ?? eyeEstimate;
    if (eye && !cockpitView) {
      const eyePos = root.localToWorld(new THREE.Vector3(eye[0], eye[1], eye[2]));
      const eyeMesh = new THREE.Mesh(
        new THREE.SphereGeometry(0.13, 12, 10),
        new THREE.MeshBasicMaterial({ color: 0x22d3ee, depthTest: false, transparent: true, opacity: cockpit.eye ? 0.95 : 0.45, wireframe: !cockpit.eye })
      );
      eyeMesh.renderOrder = 1001;
      eyeMesh.position.copy(eyePos);
      tagPick(eyeMesh, { kind: "cockpit" });
      group.add(eyeMesh);
      const look = new THREE.Vector3(0, 0, -1)
        .applyEuler(new THREE.Euler(cockpit.orientation.pitch * Math.PI / 180, cockpit.orientation.yaw * Math.PI / 180, cockpit.orientation.roll * Math.PI / 180, "YXZ"))
        .applyQuaternion(root.getWorldQuaternion(new THREE.Quaternion()))
        .normalize(); // setinha acompanha inclinação/guinada do olhar
      const eyeArrow = new THREE.ArrowHelper(look, eyePos.clone(), 1.6, 0x22d3ee, 0.4, 0.22);
      eyeArrow.traverse((o) => { o.renderOrder = 1001; const m = o as THREE.Mesh; if (m.material) (m.material as THREE.Material).depthTest = false; });
      tagPick(eyeArrow, { kind: "cockpit" });
      group.add(eyeArrow);
    }
    // anel âmbar no objeto selecionado pelo clique (destaque visual)
    if (picked && (picked.kind === "light" || picked.kind === "exhaust" || picked.kind === "cockpit")) {
      const ring = pickRing(picked.kind === "cockpit" ? 0.3 : 0.36);
      const place = () => {
        if (picked.kind === "light" && lights[picked.index ?? -1]) ring.position.copy(posOf(lights[picked.index ?? 0]));
        else if (picked.kind === "exhaust" && exhausts[picked.index ?? -1]) ring.position.copy(posOf(exhausts[picked.index ?? 0]));
        else if (picked.kind === "cockpit" && (cockpit.eye ?? eyeEstimate)) {
          const ep = (cockpit.eye ?? eyeEstimate)!;
          ring.position.copy(root.localToWorld(new THREE.Vector3(ep[0], ep[1], ep[2])));
        }
        const pulse = 1 + Math.sin(performance.now() / 220) * 0.12;
        ring.scale.setScalar(pulse);
      };
      place();
      group.add(ring);
      followers.push(place);
    }
    e.scene.add(group);
    let raf = 0;
    const followLoop = () => { raf = requestAnimationFrame(followLoop); for (const f of followers) f(); };
    if (followers.length) followLoop();
    return () => {
      cancelAnimationFrame(raf);
      for (const h of hiddenOwn) h.obj.visible = h.vis;
      group.removeFromParent();
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); }
        const sp = o as THREE.Sprite;
        if (sp.isSprite) (sp.material as THREE.Material).dispose();
      });
    };
  }, [lights, exhausts, testLights, cockpit, eyeEstimate, cockpitView, picked, localName, selectedId, dbSource, calib, groundTick, glbRootOf, orientation]);

  const exportJson = useCallback(() => {
    const labCfg = engineRef.current?.art
      ? engineRef.current.art.serialize(labSessionId || selectedId, mode === "local" ? localName ?? "Importado" : selected?.name ?? selectedId, { idx: clipIdx, speed, loop: clipLoop }, labPreset, vehicleType, separationsRef.current)
      : null;
    const payload = {
      id: mode === "local" ? "imported-aircraft" : selectedId,
      name: mode === "local" ? localName ?? "Importado" : selected?.name,
      origin: mode === "local" ? "local-import" : "registry",
      category: selected?.category ?? "experimental",
      stats,
      displayScale: calib,
      unitNote,
      components: channels.map((c) => ({ channel: c.channel, node: c.node, status: c.status, confidence: +c.confidence.toFixed(2) })),
      materials: matInfo.map((m) => ({ name: m.name, type: m.type, metalness: m.metal, roughness: m.rough, maps: m.slots.map((s) => s.slot) })),
      animations: clips.map((c) => c.name),
      lab: labCfg,
      warnings,
      generatedAt: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `aircraft-config-${payload.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [mode, selectedId, localName, selected, stats, calib, unitNote, channels, matInfo, clips, warnings, labSessionId, clipIdx, speed, clipLoop, labPreset, vehicleType]);

  // seleção na árvore ↔ highlight
  const selectNode = (id: string, name: string, kind: string) => {
    const e = engineRef.current;
    if (!e) return;
    if (e.selUuid === id) {
      e.selUuid = null;
      e.highlight?.removeFromParent();
      e.highlight = null;
      setSelNode(null);
      return;
    }
    const obj = e.scene.getObjectByProperty("uuid", id);
    if (!obj) return;
    e.selUuid = id;
    if (!e.highlight) {
      e.highlight = new THREE.BoxHelper(obj, 0xf59e0b);
      e.scene.add(e.highlight);
    } else {
      e.highlight.setFromObject(obj);
    }
    setSelNode({ uuid: id, name, kind });
    frameSelectedObject(obj); // hierarquia: gira/enquadra até o elemento aparecer
  };
  /** Seleciona o nó sem alternar (clique no cenário sempre seleciona). */
  const selectNodeForce = (obj: THREE.Object3D, frameIt = false) => {
    const e = engineRef.current;
    if (!e) return;
    e.selUuid = obj.uuid;
    if (!e.highlight) {
      e.highlight = new THREE.BoxHelper(obj, 0xf59e0b);
      e.scene.add(e.highlight);
    } else {
      e.highlight.setFromObject(obj);
    }
    e.highlight.visible = !e.cockpitCam;
    setSelNode({ uuid: obj.uuid, name: obj.name || `(${obj.type})`, kind: kindOf(obj) });
    if (frameIt) frameSelectedObject(obj);
  };

  /** Rola o painel até o quadrinho do objeto clicado (após trocar de aba). */
  const scrollPanelTo = (pick: InspectorPick) => {
    const id = pickAnchorId(pick);
    window.setTimeout(() => {
      document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 90);
  };

  /**
   * Clique no cenário 3D: abre direto as opções do objeto clicado.
   * Marcadores (luz/exaustão/olho) têm prioridade — são desenhados por cima
   * (depthTest desligado), então clicar neles vale mesmo atrás da fuselagem.
   * Peça da aeronave: articulação correspondente (subindo pelos ancestrais)
   * ou, sem articulação, o nó selecionado na hierarquia.
   */
  const pickAt = (clientX: number, clientY: number) => {
    const e = engineRef.current;
    if (!e?.model || e.cockpitCam) return;
    const rect = e.renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    const ray = new THREE.Raycaster();
    ray.params.Line.threshold = 0.02;
    ray.params.Points.threshold = 0.02;
    ray.setFromCamera(ndc, e.active === "persp" ? e.persp : e.ortho);
    const skip = new Set<THREE.Object3D>([e.grid, e.axes, e.shadowPlane, ...(e.highlight ? [e.highlight] : [])]);
    const hits = ray.intersectObjects(e.scene.children, true).filter((h) => {
      // só malhas visíveis: sprite de halo/rótulo e linha não roubam o clique
      if (!(h.object as THREE.Mesh).isMesh) return false;
      for (let o: THREE.Object3D | null = h.object; o; o = o.parent) {
        if (skip.has(o) || !o.visible) return false;
      }
      return true;
    });
    if (!hits.length) return;
    const chainOf = (obj: THREE.Object3D) => {
      const chain: THREE.Object3D[] = [];
      for (let o: THREE.Object3D | null = obj; o && o !== e.scene; o = o.parent) chain.push(o);
      return chain;
    };
    // vista isolada de separação: clique seleciona o mesh e sugere o nome
    if (isoRef.current) {
      const mh = hits.find((h) => chainOf(h.object).includes(e.model!));
      if (mh) {
        selectNodeForce(mh.object);
        setIsoName(`${mh.object.name || "elemento"} separado`);
        setIsoMsg(null);
      }
      return;
    }
    // 1) marcador etiquetado (luz/exaustão/olho) em qualquer hit
    for (const h of hits) {
      const tag = resolvePickTag(chainOf(h.object).map((o) => o.userData.inspectorPick));
      if (!tag) continue;
      const pick: InspectorPick = tag.kind === "cockpit" ? { kind: "cockpit" } : { kind: tag.kind, index: tag.index };
      setPicked(pick);
      setTab("lab");
      if (pick.kind === "cockpit") ensureEyeEstimate();
      scrollPanelTo(pick);
      return;
    }
    // 2) peça da aeronave: articulação mais próxima subindo os ancestrais
    const modelHit = hits.find((h) => chainOf(h.object).includes(e.model!));
    if (!modelHit) return;
    const chain = chainOf(modelHit.object);
    const art = findArticulationForChain(lab, chain.map((o) => ({ uuid: o.uuid, name: o.name })));
    if (art) {
      const nodeObj = chain.find((o) => o.uuid === art.object || (art.objectName && o.name === art.objectName)) ?? modelHit.object;
      selectNodeForce(nodeObj);
      const pick: InspectorPick = { kind: "articulation", id: art.id, nodeUuid: nodeObj.uuid, nodeName: nodeObj.name };
      setPicked(pick);
      setTab("lab");
      setFocusArt({ id: art.id, nonce: Date.now() });
      scrollPanelTo(pick);
      return;
    }
    // 3) sem articulação: seleciona o nó clicado na hierarquia (expandindo os pais)
    const obj = modelHit.object;
    selectNodeForce(obj);
    const pick: InspectorPick = { kind: "node", nodeUuid: obj.uuid, nodeName: obj.name };
    setPicked(pick);
    setExpanded((prev) => {
      const next = new Set(prev);
      for (const o of chain) next.add(o.uuid);
      return next;
    });
    setTab("hier");
    scrollPanelTo(pick);
  };
  pickAtRef.current = pickAt;

  // ---------------- modo identificação (hover) ----------------
  // Ligado: passar o mouse sobre o modelo destaca o mesh sob o cursor
  // (emissivo temporário num clone + caixa) e mostra legenda com o nome do
  // nó e o caminho na hierarquia. O material original é restaurado ao sair
  // do mesh, desligar o modo ou trocar de modelo — nada salvo é alterado.
  // Desligado: nenhum listener, comportamento atual intacto.
  useEffect(() => {
    const e = engineRef.current;
    if (!identifyOn || !e) return;
    const el = e.renderer.domElement;
    let raf = 0;
    let last: { x: number; y: number } | null = null;
    const restore = () => {
      const cur = identifyRef.current;
      if (!cur) return;
      cur.mesh.material = cur.material;
      cur.box.removeFromParent();
      cur.box.geometry.dispose();
      (cur.box.material as THREE.Material).dispose();
      identifyRef.current = null;
    };
    const clear = () => { restore(); setIdentifyInfo(null); };
    const apply = (mesh: THREE.Mesh) => {
      if (identifyRef.current?.mesh === mesh) return;
      restore();
      const original = mesh.material;
      const tint = (m: THREE.Material) => {
        const c = m.clone() as THREE.MeshStandardMaterial;
        if ("emissive" in c) { c.emissive = new THREE.Color(0xf59e0b); c.emissiveIntensity = 0.9; } // destaque AMARELO
        return c;
      };
      mesh.material = Array.isArray(original) ? original.map(tint) : tint(original);
      const box = new THREE.BoxHelper(mesh, 0xfacc15);
      e.scene.add(box);
      identifyRef.current = { mesh, material: original, box };
      const names: string[] = [];
      for (let o: THREE.Object3D | null = mesh; o && o !== e.scene; o = o.parent) {
        if (o.name && !o.name.startsWith("__")) names.unshift(o.name);
      }
      setIdentifyInfo({ name: mesh.name || "(sem nome)", path: names.join(" / ") });
    };
    const onMove = (ev: PointerEvent) => {
      last = { x: ev.clientX, y: ev.clientY };
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (!last || !e.model || e.cockpitCam) return clear();
        const rect = el.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const ndc = new THREE.Vector2(
          ((last.x - rect.left) / rect.width) * 2 - 1,
          -((last.y - rect.top) / rect.height) * 2 + 1,
        );
        const ray = new THREE.Raycaster();
        ray.setFromCamera(ndc, e.active === "persp" ? e.persp : e.ortho);
        const hits = ray.intersectObject(e.model, true).filter((h) => {
          if (!(h.object as THREE.Mesh).isMesh) return false;
          for (let o: THREE.Object3D | null = h.object; o; o = o.parent) if (!o.visible) return false;
          return true;
        });
        if (hits.length) apply(hits[0].object as THREE.Mesh);
        else clear();
      });
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerleave", clear);
    return () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerleave", clear);
      if (raf) cancelAnimationFrame(raf);
      clear();
    };
  }, [identifyOn]);


  // ---------------- vista isolada: separar elemento/mesh ----------------
  // Fluxo do Chris: isolar o objeto (só ele no display) → selecionar o mesh
  // (clique, lista ou raio X) → nomear o nó novo → SEPARAR ELEMENTO →
  // SALVAR SEPARAÇÃO → VOLTAR ao objeto total já com o elemento separado.
  // Nada é gravado antes de salvar: cancelar desfaz tudo e volta ao estado
  // anterior. Salvar persiste na sessão (e segue p/ config/catálogo como as
  // demais calibrações, via LabConfig.separations).

  const refreshTree = () => {
    const e = engineRef.current;
    if (e?.model) setTree(buildTree(e.model));
  };

  /** Enquadra a câmera num objeto qualquer (vista isolada). */
  const frameObject = (obj: THREE.Object3D) => {
    const e = engineRef.current;
    if (!e) return;
    obj.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(obj);
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3());
    const r = Math.max(0.05, box.getBoundingSphere(new THREE.Sphere()).radius);
    const d = r * 2.9;
    e.controls.target.copy(c);
    e.persp.position.set(c.x + d * 0.72, c.y + r * 0.8, c.z + d * 0.72);
    e.ortho.position.copy(e.persp.position);
    const hs = r * 1.5;
    e.ortho.top = hs; e.ortho.bottom = -hs;
    const asp = (e.hostW() || 1) / (e.hostH() || 1);
    e.ortho.left = -hs * asp; e.ortho.right = hs * asp;
    e.ortho.updateProjectionMatrix();
    e.controls.update();
  };

  const enterIsolation = () => {
    const e = engineRef.current;
    const obj = selNode ? e?.scene.getObjectByProperty("uuid", selNode.uuid) : null;
    if (!e?.model || !obj) return;
    if (obj === e.model) { setIsoMsg("Selecione um objeto dentro do modelo para isolar."); return; }
    if (isoRef.current) return;
    // oculta tudo que não é o objeto nem ancestral dele
    const hiddenBranches: { obj: THREE.Object3D; visible: boolean }[] = [];
    const isAncestor = (n: THREE.Object3D) => {
      for (let o: THREE.Object3D | null = obj; o; o = o.parent) if (o === n) return true;
      return false;
    };
    const walk = (n: THREE.Object3D) => {
      if (n === obj) return;
      if (isAncestor(n)) { n.children.forEach(walk); return; }
      hiddenBranches.push({ obj: n, visible: n.visible });
      n.visible = false;
    };
    e.model.children.forEach(walk);
    isoRef.current = {
      root: obj, hiddenBranches, hiddenMeshes: new Map(), ops: [], redoStack: [],
      cam: { pos: e.persp.position.clone(), target: e.controls.target.clone() },
    };
    setIsolation({ uuid: obj.uuid, name: obj.name || `(${obj.type})` });
    setIsoChecked(new Set());
    setIsoSearch("");
    setIsoName("");
    setIsoRestName("");
    setRenameSelName("");
    setCutNameA("");
    setCutNameB("");
    setIsoMsg(null);
    setIsoMode("separar");
    setCutTool("plano");
    setRegionDraw(null);
    setRegionReady(null);
    frameObject(obj);
    bumpIso();
  };

  /** Grava as operações pendentes nas separações salvas + sessão. */
  const commitIsolation = (): SeparationDef[] => {
    const iso = isoRef.current;
    if (!iso) return separationsRef.current;
    let list = [...separationsRef.current];
    const renames: { oldName: string; newName: string }[] = [];
    for (const op of iso.ops) {
      if (op.kind === "separate" || op.kind === "cut") list = [...list.filter((d) => d.id !== op.def.id), op.def];
      else if (op.kind === "regroup") list = list.filter((d) => d.id !== op.def.id);
      else if (op.kind === "rename") {
        // troca a definição inteira (A, B, restante ou renameOnly novo)
        list = list.some((d) => d.id === op.def.id)
          ? list.map((d) => (d.id === op.def.id ? op.def : d))
          : [...list, op.def];
        const newName = op.renamedTo ?? op.def.name;
        if (op.oldName && op.oldName !== newName) renames.push({ oldName: op.oldName, newName });
      }
    }
    const opsDesc = iso.ops.map((op) =>
      op.kind === "cut" ? `Cortou mesh → "${op.def.name}" + "${op.def.cut?.nameB ?? op.def.region?.nameB ?? "parte B"}"`
      : op.kind === "separate" ? `Separou "${op.def.name}"${op.def.restName ? ` (restante: "${op.def.restName}")` : ""}`
      : op.kind === "regroup" ? `Reagrupou "${op.def.name}"`
      : `Renomeou "${op.oldName ?? ""}" → "${op.renamedTo ?? op.def.name}"`).join(" · ");
    iso.ops = [];
    iso.redoStack = [];
    setSeparations(list);
    if (opsDesc) window.setTimeout(() => void recordHistoryRef.current("separacao", opsDesc), 0);
    separationsRef.current = list;
    // articulação presa ao nó renomeado acompanha o nome novo
    if (renames.length) {
      setLab((defs) => defs.map((d) => {
        const r = renames.find((x) => x.oldName === d.objectName);
        return r ? { ...d, objectName: r.newName } : d;
      }));
    }
    // persiste na sessão já (como SALVAR SESSÃO do laboratório)
    const e = engineRef.current;
    if (e?.art) {
      const id = labSessionId || labSessionIdFromMode();
      const cfg = e.art.serialize(id, mode === "local" ? localName ?? "Importado" : selected?.name ?? id, { idx: clipIdx, speed, loop: clipLoop }, labPreset, vehicleType, list);
      saveLabSession({ ...cfg, aircraftId: id });
      if (mode !== "local" && selected?.origin === "glb") saveLabSession({ ...cfg, aircraftId: selected.id });
    }
    refreshTree();
    return list;
  };

  const exitIsolation = (save: boolean) => {
    const e = engineRef.current;
    const iso = isoRef.current;
    if (!e || !iso) return;
    let lastGroup: THREE.Object3D | null = null;
    if (save) {
      const sepOps = iso.ops.filter((o) => o.kind === "separate" || o.kind === "cut");
      commitIsolation();
      const def = sepOps[sepOps.length - 1]?.def;
      if (def && e.model) lastGroup = findSeparatedNode(e.model, def);
    } else {
      // cancelar sem salvar: desfaz tudo, estado anterior intacto
      for (const op of [...iso.ops].reverse()) op.undo();
      iso.ops = [];
      iso.redoStack = [];
    }
    for (const h of iso.hiddenBranches) h.obj.visible = h.visible;
    for (const h of iso.hiddenMeshes.values()) h.obj.visible = h.visible;
    e.persp.position.copy(iso.cam.pos);
    e.controls.target.copy(iso.cam.target);
    e.controls.update();
    isoRef.current = null;
    setIsolation(null);
    setIsoChecked(new Set());
    setIsoMsg(null);
    refreshTree();
    // volta ao objeto total já com o elemento separado selecionado
    if (lastGroup) selectNodeForce(lastGroup);
    bumpIso();
  };

  /** Separa os meshes para um nó novo nomeado (operação pendente, desfazível). */
  const stageSeparate = (sources: THREE.Object3D[], desiredName: string, parent: THREE.Object3D, desiredRestName = "") => {
    const e = engineRef.current;
    const iso = isoRef.current;
    if (!e?.model || !iso) return false;
    // sem o próprio objeto isolado, sem descendente de outro selecionado
    const src = sources.filter((x) => x !== iso.root && x.parent);
    const top = src.filter((x) => !src.some((y) => y !== x && isDescendantOf(x, y)));
    if (!top.length) { setIsoMsg("Selecione um mesh/elemento dentro do objeto isolado."); return false; }
    const taken = allNodeNames(e.model);
    const name = uniqueSeparationName(desiredName || `${top[0].name || "elemento"} separado`, taken);
    // o OUTRO objeto (o que fica = objeto isolado) também pode ser nomeado
    const restDesired = desiredRestName.trim();
    const restName = restDesired && restDesired !== iso.root.name
      ? uniqueSeparationName(restDesired, [...taken, name].filter((n) => n !== iso.root.name))
      : undefined;
    const restOldName = iso.root.name;
    const def: SeparationDef = {
      id: nextSeparationId(),
      name,
      sources: top.map((x) => nodeRefOf(glbRootOf(e.model!), x)),
      parent: top.length === 1 && top[0].parent === parent ? null
        : parent.name && !parent.name.startsWith("__") ? nodeRefOf(glbRootOf(e.model), parent) : null,
      ...(restName ? { restName, restTarget: nodeRefOf(glbRootOf(e.model), iso.root) } : {}),
    };
    const op: IsoOp = {
      kind: "separate", def,
      undo: () => undefined, redo: () => undefined,
    };
    const apply = () => {
      const r = separateObjects(top, def.name, parent, def.id);
      if (r) {
        op.undo = () => { r.undo(); if (def.restName) renameSeparationNode(iso.root, restOldName); };
        if (def.restName) renameSeparationNode(iso.root, def.restName);
        selectNodeForce(r.group);
      }
      return r;
    };
    if (!apply()) { setIsoMsg("Não foi possível separar este elemento."); return false; }
    op.redo = () => { apply(); };
    iso.ops.push(op);
    iso.redoStack = [];
    setIsoChecked(new Set());
    setIsoName("");
    setIsoRestName("");
    setIsoMsg(def.restName
      ? `"${name}" separado e o que fica virou "${def.restName}" (pendente). SALVAR grava os dois nomes; VOLTAR SEM SALVAR desfaz.`
      : `"${name}" criado (pendente). SALVAR SEPARAÇÃO grava; VOLTAR SEM SALVAR desfaz.`);
    refreshTree();
    bumpIso();
    return true;
  };

  const isDescendantOf = (obj: THREE.Object3D, ancestor: THREE.Object3D) => {
    for (let o = obj.parent; o; o = o.parent) if (o === ancestor) return true;
    return false;
  };

  const separateSelected = () => {
    const e = engineRef.current;
    const iso = isoRef.current;
    if (!e?.model || !iso) return;
    const checked = [...isoChecked]
      .map((uuid) => e.scene.getObjectByProperty("uuid", uuid))
      .filter((o): o is THREE.Object3D => Boolean(o));
    if (checked.length) {
      // vários meshes → um mesmo nó novo, filho do objeto isolado
      stageSeparate(checked, isoName || "Elementos separados", iso.root, isoRestName);
      return;
    }
    const obj = selNode ? e.scene.getObjectByProperty("uuid", selNode.uuid) : null;
    if (!obj || obj === iso.root) { setIsoMsg("Clique num mesh (ou marque vários na lista) e dê o nome do nó novo."); return; }
    stageSeparate([obj], isoName, obj.parent ?? iso.root, isoRestName);
  };

  /**
   * Mesh alvo do corte: o selecionado, se for mesh (inclusive o próprio
   * objeto isolado); se for grupo, o maior mesh dentro dele; sem seleção,
   * o maior mesh do objeto isolado. Sem isso o Chris isolava o objeto,
   * clicava CORTAR e nada acontecia (seleção era o grupo/raiz).
   */
  const resolveCutMesh = (): THREE.Mesh | null => {
    const e = engineRef.current;
    const iso = isoRef.current;
    if (!e?.model || !iso) return null;
    const obj = selNode ? e.scene.getObjectByProperty("uuid", selNode.uuid) : null;
    if ((obj as THREE.Mesh | null)?.isMesh) return obj as THREE.Mesh;
    const root = obj && (obj === iso.root || isDescendantOf(obj, iso.root)) ? obj : iso.root;
    let best: THREE.Mesh | null = null;
    let bestVol = -1;
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.visible || o.name.startsWith("__")) return;
      m.geometry.computeBoundingBox();
      const bb = m.geometry.boundingBox;
      if (!bb) return;
      const size = bb.getSize(new THREE.Vector3());
      const vol = Math.max(size.x, 1e-6) * Math.max(size.y, 1e-6) * Math.max(size.z, 1e-6);
      if (vol > bestVol) { bestVol = vol; best = m; }
    });
    return best;
  };

  /**
   * Plano de corte (espaço local da geometria) a partir dos controles:
   * plano YZ/XZ/XY (normal X/Y/Z), posição % ao longo da normal na caixa
   * do mesh, inclinação e lado B. A prévia vermelha e o corte usam
   * EXATAMENTE este plano — o que ele vê é onde corta.
   */
  const cutPlaneFor = (mesh: THREE.Mesh): THREE.Plane | null => {
    mesh.geometry.computeBoundingBox();
    const bb = mesh.geometry.boundingBox;
    if (!bb || bb.isEmpty()) return null;
    const axisIdx = cutAxis === "x" ? 0 : cutAxis === "y" ? 1 : 2;
    const normal = new THREE.Vector3(axisIdx === 0 ? 1 : 0, axisIdx === 1 ? 1 : 0, axisIdx === 2 ? 1 : 0);
    if (cutTilt !== 0) {
      const tiltAxis = axisIdx === 1 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
      normal.applyAxisAngle(tiltAxis, THREE.MathUtils.degToRad(cutTilt)).normalize();
    }
    const center = bb.getCenter(new THREE.Vector3());
    const size = bb.getSize(new THREE.Vector3());
    const extent = Math.abs(normal.x) * size.x + Math.abs(normal.y) * size.y + Math.abs(normal.z) * size.z;
    if (extent < 1e-9) return null;
    const frac = Math.min(0.98, Math.max(0.02, cutPos / 100));
    const point = center.clone().addScaledVector(normal, (frac - 0.5) * extent);
    if (cutFlip) normal.negate();
    return new THREE.Plane(normal, -normal.dot(point));
  };

  /** Prévia: plano VERMELHO visível no 3D + pedaço B destacado em vermelho. */
  useEffect(() => {
    const e = engineRef.current;
    if (!e || !isolation || isoMode !== "cortar" || cutTool !== "plano" || !cutPreviewOn) return;
    const mesh = resolveCutMesh();
    if (!mesh) return;
    const plane = cutPlaneFor(mesh);
    if (!plane) return;
    mesh.geometry.computeBoundingBox();
    const bb = mesh.geometry.boundingBox!;
    const size = bb.getSize(new THREE.Vector3());
    const diag = Math.max(size.length(), 1e-6) * 1.15;
    const group = new THREE.Group();
    group.name = "__cut_preview";
    const point = plane.normal.clone().multiplyScalar(-plane.constant);
    const fill = new THREE.Mesh(
      new THREE.PlaneGeometry(diag, diag),
      new THREE.MeshBasicMaterial({ color: 0xff2222, transparent: true, opacity: 0.32, side: THREE.DoubleSide, depthTest: false, depthWrite: false }),
    );
    fill.position.copy(point);
    fill.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), plane.normal.clone().normalize());
    fill.renderOrder = 997;
    fill.raycast = () => undefined;
    group.add(fill);
    const half = diag / 2;
    const borderGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-half, -half, 0), new THREE.Vector3(half, -half, 0),
      new THREE.Vector3(half, half, 0), new THREE.Vector3(-half, half, 0),
    ]);
    const border = new THREE.LineLoop(borderGeo, new THREE.LineBasicMaterial({ color: 0xff3333, depthTest: false, transparent: true, opacity: 0.95 }));
    border.position.copy(fill.position);
    border.quaternion.copy(fill.quaternion);
    border.renderOrder = 999;
    border.raycast = () => undefined;
    group.add(border);
    // pedaço que será separado (parte B, lado positivo do plano) destacado
    const halves = clipGeometryByPlane(mesh.geometry, plane);
    if (halves) {
      const overlay = new THREE.Mesh(
        halves[1],
        new THREE.MeshBasicMaterial({ color: 0xff2222, transparent: true, opacity: 0.45, depthTest: false, depthWrite: false }),
      );
      overlay.renderOrder = 998;
      overlay.raycast = () => undefined;
      group.add(overlay);
      halves[0].dispose();
    }
    mesh.add(group);
    return () => {
      group.removeFromParent();
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose?.();
        const mat = m.material as THREE.Material | undefined;
        mat?.dispose?.();
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isolation, isoMode, cutTool, selNode, cutAxis, cutPos, cutTilt, cutFlip, cutPreviewOn, isoTick]);


  // ---------------- corte por contorno desenhado (mão livre / janela) ----------------
  // O Chris desenha o laço (ou arrasta a janela retangular) sobre o objeto
  // isolado; o contorno vira um prisma no espaço local do mesh (eixos da
  // vista no momento do desenho) e os triângulos de dentro viram a parte B,
  // destacada em vermelho na prévia antes de confirmar. A definição é
  // persistida (sessão/catálogo/histórico) e refeita igual ao recarregar.

  const clearRegionDraw = () => { setRegionDraw(null); setRegionReady(null); };

  /** Esc cancela o contorno desenhado (sem confirmar nada). */
  useEffect(() => {
    if (!regionDraw) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") { clearRegionDraw(); setIsoMsg("Contorno cancelado. Segure Ctrl e desenhe de novo; sem Ctrl, arrastar gira a vista."); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [regionDraw !== null]);

  /** Converte o contorno da tela (px do viewport) p/ a região local do mesh. */
  const regionFromScreen = (kind: "lasso" | "rect", pts: { x: number; y: number }[]): MeshRegionDef | null => {
    const e = engineRef.current;
    const host = hostRef.current;
    const mesh = resolveCutMesh();
    if (!e || !host || !mesh) return null;
    const rect = host.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return null;
    const cam = e.active === "persp" ? e.persp : e.ortho;
    cam.updateMatrixWorld();
    mesh.updateWorldMatrix(true, false);
    mesh.geometry.computeBoundingBox();
    const bb = mesh.geometry.boundingBox;
    if (!bb || bb.isEmpty()) return null;
    const originLocal = bb.getCenter(new THREE.Vector3());
    const centerWorld = mesh.localToWorld(originLocal.clone());
    const forward = cam.getWorldDirection(new THREE.Vector3());
    const drawPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(forward, centerWorld);
    const raycaster = new THREE.Raycaster();
    const toLocal = (pt: { x: number; y: number }): THREE.Vector3 | null => {
      const ndc = new THREE.Vector2((pt.x / rect.width) * 2 - 1, -(pt.y / rect.height) * 2 + 1);
      raycaster.setFromCamera(ndc, cam);
      const hit = new THREE.Vector3();
      if (!raycaster.ray.intersectPlane(drawPlane, hit)) return null;
      return mesh.worldToLocal(hit);
    };
    const corners = kind === "rect" && pts.length >= 2
      ? [
          { x: pts[0].x, y: pts[0].y }, { x: pts[1].x, y: pts[0].y },
          { x: pts[1].x, y: pts[1].y }, { x: pts[0].x, y: pts[1].y },
        ]
      : pts;
    // laço com pontos demais: amostra mantendo a forma (teto da definição)
    let sampled = corners;
    if (sampled.length > 256) {
      const stride = Math.ceil(sampled.length / 256);
      sampled = sampled.filter((_, i) => i % stride === 0);
    }
    const inv3 = new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld).invert();
    const u = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion).applyMatrix3(inv3).normalize();
    const v = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion).applyMatrix3(inv3);
    v.addScaledVector(u, -v.dot(u)).normalize();
    if (u.lengthSq() < 0.5 || v.lengthSq() < 0.5) return null;
    const polygon: [number, number][] = [];
    for (const pt of sampled) {
      const local = toLocal(pt);
      if (!local) return null;
      const d = local.sub(originLocal);
      polygon.push([d.dot(u), d.dot(v)]);
    }
    if (polygon.length < 3) return null;
    return {
      kind,
      origin: originLocal.toArray() as [number, number, number],
      u: u.toArray() as [number, number, number],
      v: v.toArray() as [number, number, number],
      polygon,
      nameB: "", // preenchido ao confirmar, com o nome digitado
    };
  };

  /** Termina o desenho: valida, destaca a parte B na prévia e aguarda confirmar. */
  const finishRegionDraw = (kind: "lasso" | "rect", pts: { x: number; y: number }[]) => {
    const mesh = resolveCutMesh();
    const label = kind === "lasso" ? "laço" : "janela";
    const xs = pts.map((q) => q.x); const ys = pts.map((q) => q.y);
    const w = Math.max(...xs) - Math.min(...xs);
    const h = Math.max(...ys) - Math.min(...ys);
    if (!mesh || pts.length < (kind === "lasso" ? 8 : 2) || w < 10 || h < 10) {
      clearRegionDraw();
      setIsoMsg(`Contorno muito pequeno. Desenhe o ${label} em volta da parte que quer separar.`);
      return;
    }
    const region = regionFromScreen(kind, pts);
    const halves = region ? splitGeometryByRegion(mesh.geometry, region) : null;
    if (!region || !halves) {
      clearRegionDraw();
      setIsoMsg(`O ${label} não pegou parte do mesh (ou pegou ele inteiro). Desenhe em volta de só um pedaço do objeto.`);
      return;
    }
    halves[0].dispose(); halves[1].dispose();
    selectNodeForce(mesh);
    setRegionReady({ meshUuid: mesh.uuid, region });
    setRegionDraw({ kind, points: pts, done: true });
    setIsoMsg(`Parte dentro do ${label} destacada em vermelho. Nomeie as duas partes e confirme em SEPARAR; Esc ou CANCELAR CONTORNO desfaz o desenho.`);
  };

  /** Prévia da região: pedaço de dentro do contorno em vermelho no 3D. */
  useEffect(() => {
    const e = engineRef.current;
    if (!e || !isolation || isoMode !== "cortar" || cutTool === "plano" || !regionReady) return;
    const mesh = e.scene.getObjectByProperty("uuid", regionReady.meshUuid) as THREE.Mesh | null;
    if (!mesh?.isMesh) return;
    const halves = splitGeometryByRegion(mesh.geometry, regionReady.region);
    if (!halves) return;
    const overlay = new THREE.Mesh(
      halves[1],
      new THREE.MeshBasicMaterial({ color: 0xff2222, transparent: true, opacity: 0.5, depthTest: false, depthWrite: false }),
    );
    overlay.name = "__region_preview";
    overlay.renderOrder = 998;
    overlay.raycast = () => undefined;
    mesh.add(overlay);
    halves[0].dispose();
    return () => {
      overlay.removeFromParent();
      overlay.geometry.dispose();
      (overlay.material as THREE.Material).dispose();
    };
  }, [isolation, isoMode, cutTool, regionReady, isoTick]);

  /**
   * Corta o mesh DE VERDADE em duas partes a partir do plano vermelho
   * posicionado na prévia, gerando dois nós nomeados. Pendente e
   * desfazível; o plano fica gravado e o corte é refeito a cada carga.
   */
  const stageCut = () => {
    const e = engineRef.current;
    const iso = isoRef.current;
    if (!e?.model || !iso) return;
    const mesh = resolveCutMesh();
    if (!mesh) {
      setIsoMsg("Nenhum mesh dentro do objeto isolado para cortar. Clique num mesh na lista ou no 3D.");
      return;
    }
    if (cutTool !== "plano") {
      const label = cutTool === "mao-livre" ? "laço" : "janela";
      if (!regionReady || regionReady.meshUuid !== mesh.uuid) {
        setIsoMsg(`Desenhe o ${label} em volta da parte que quer separar (arrastando sobre o objeto) e confira o pedaço em vermelho.`);
        return;
      }
      selectNodeForce(mesh);
      const takenR = allNodeNames(e.model);
      const nameAR = uniqueSeparationName(cutNameA || isoName || `${mesh.name || "mesh"} parte A`, takenR);
      const nameBR = uniqueSeparationName(cutNameB || `${mesh.name || "mesh"} parte B`, [...takenR, nameAR]);
      const defR: SeparationDef = {
        id: nextSeparationId(),
        name: nameAR,
        sources: [nodeRefOf(glbRootOf(e.model), mesh)],
        parent: null,
        region: { ...regionReady.region, nameB: nameBR },
      };
      const opR: IsoOp = { kind: "cut", def: defR, undo: () => undefined, redo: () => undefined };
      const applyR = () => {
        const r = cutMeshByRegion(mesh, defR.region!, defR.name, nameBR, defR.id);
        if (r) { opR.undo = r.undo; selectNodeForce(r.groupA); }
        return r;
      };
      if (!applyR()) {
        setIsoMsg(`O ${label} não dividiu o mesh em duas partes. Desenhe de novo em volta de só um pedaço.`);
        return;
      }
      opR.redo = () => { applyR(); };
      iso.ops.push(opR);
      iso.redoStack = [];
      clearRegionDraw();
      setIsoName("");
      setCutNameA("");
      setCutNameB("");
      setIsoMsg(`Pedaço do ${label} separado: A "${nameAR}" (fora) + B "${nameBR}" (dentro) — pendente. SALVAR grava os dois nomes e o contorno; VOLTAR SEM SALVAR restaura o mesh original.`);
      refreshTree();
      bumpIso();
      return;
    }
    const plane = cutPlaneFor(mesh);
    if (!plane) { setIsoMsg("Este mesh não tem espessura nesse plano para cortar."); return; }
    selectNodeForce(mesh);
    const taken = allNodeNames(e.model);
    const nameA = uniqueSeparationName(cutNameA || isoName || `${mesh.name || "mesh"} parte A`, taken);
    const nameB = uniqueSeparationName(cutNameB || `${mesh.name || "mesh"} parte B`, [...taken, nameA]);
    const def: SeparationDef = {
      id: nextSeparationId(),
      name: nameA,
      sources: [nodeRefOf(glbRootOf(e.model), mesh)],
      parent: null,
      cut: { normal: [plane.normal.x, plane.normal.y, plane.normal.z], constant: plane.constant, nameB },
    };
    const op: IsoOp = { kind: "cut", def, undo: () => undefined, redo: () => undefined };
    const apply = () => {
      const r = cutMeshByPlane(mesh, plane, def.name, nameB, def.id);
      if (r) { op.undo = r.undo; selectNodeForce(r.groupA); }
      return r;
    };
    if (!apply()) {
      setIsoMsg("O plano vermelho não dividiu o mesh em duas partes (mova a posição ou troque o plano).");
      return;
    }
    op.redo = () => { apply(); };
    iso.ops.push(op);
    iso.redoStack = [];
    setIsoName("");
    setCutNameA("");
    setCutNameB("");
    setIsoMsg(`Mesh "${mesh.name || "mesh"}" cortado em A "${nameA}" + B "${nameB}" (pendente). SALVAR grava os dois nomes; VOLTAR SEM SALVAR restaura o mesh original.`);
    refreshTree();
    bumpIso();
  };

  /** Desagrupar: cada filho direto vira um nó próprio nomeado (editável na lista). */
  const ungroupChildren = () => {
    const e = engineRef.current;
    const iso = isoRef.current;
    if (!e?.model || !iso) return;
    const obj = selNode ? e.scene.getObjectByProperty("uuid", selNode.uuid) : null;
    const target = obj && obj !== iso.root ? obj : iso.root;
    const kids = target.children.filter((c) => !c.name.startsWith("__") && !separationIdOf(c));
    if (!kids.length) { setIsoMsg(`"${target.name || "objeto"}" não tem filhos para desagrupar.`); return; }
    let done = 0;
    for (const kid of kids) {
      if (stageSeparate([kid], `${kid.name || "elemento"} separado`, target)) done++;
    }
    if (done) setIsoMsg(`${done} filho(s) desagrupado(s) em nós próprios (pendente). Renomeie na lista e SALVE.`);
  };

  const undoIso = () => {
    const iso = isoRef.current;
    const op = iso?.ops.pop();
    if (!iso || !op) return;
    op.undo();
    iso.redoStack.push(op);
    refreshTree();
    bumpIso();
  };

  const redoIso = () => {
    const iso = isoRef.current;
    const op = iso?.redoStack.pop();
    if (!iso || !op) return;
    op.redo();
    iso.ops.push(op);
    refreshTree();
    bumpIso();
  };

  /**
   * Desfazer/refazer globais (setinhas estilo Word no topo + Ctrl+Z /
   * Ctrl+Y / Ctrl+Shift+Z): primeiro as operações pendentes da vista
   * isolada; sem pendente, anda no HISTÓRICO persistente (banco/local)
   * — desfaz inclusive renomear já salvo por acidente. Restaurar cria
   * nova entrada, o histórico nunca é apagado.
   */
  const undoTop = () => {
    if (isoRef.current?.ops.length) { undoIso(); return; }
    const t = histEntries[histPointer + 1];
    if (t && !histBusy) void restoreHistoryEntry(t, histPointer + 2);
  };
  const redoTop = () => {
    if (isoRef.current?.redoStack.length) { redoIso(); return; }
    const t = histEntries[histPointer - 1];
    if (t && !histBusy) void restoreHistoryEntry(t, histPointer);
  };
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (!(ev.ctrlKey || ev.metaKey) || ev.altKey) return;
      const target = ev.target as HTMLElement | null;
      // dentro de campo de texto, Ctrl+Z é o desfazer do próprio texto
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      const k = ev.key.toLowerCase();
      if (k === "z" && !ev.shiftKey) { ev.preventDefault(); undoTop(); }
      else if (k === "y" || (k === "z" && ev.shiftKey)) { ev.preventDefault(); redoTop(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [histEntries, histPointer, histBusy]);

  /** Reagrupar uma separação salva (pendente até salvar; cancelar restaura). */
  const stageRegroup = (def: SeparationDef) => {
    const e = engineRef.current;
    const iso = isoRef.current;
    if (!e?.model || !iso) return;
    const group = findSeparatedNode(e.model, def);
    if (!group) { setIsoMsg(`Nó "${def.name}" não está no modelo atual.`); return; }
    const op: IsoOp = { kind: "regroup", def, undo: () => undefined, redo: () => undefined };
    const apply = () => {
      const g = findSeparatedNode(e.model!, def);
      const r = g ? regroupSeparation(g) : null;
      if (r) op.undo = r.undo;
      return r;
    };
    if (!apply()) return;
    op.redo = () => { apply(); };
    iso.ops.push(op);
    iso.redoStack = [];
    setIsoMsg(`"${def.name}" reagrupado (pendente). SALVAR confirma; cancelar restaura.`);
    refreshTree();
    bumpIso();
  };

  /**
   * Renomear uma das partes de uma separação salva — A (nó novo/que fica),
   * B (pedaço apartado do corte) ou o restante — pendente até salvar.
   * Os dois nomes ficam na definição e persistem ao recarregar.
   */
  const stageRename = (def: SeparationDef, desired: string, part: "a" | "b" | "rest" = "a") => {
    const e = engineRef.current;
    const iso = isoRef.current;
    if (!e?.model || !iso) return;
    const clean = desired.trim();
    const current = part === "b" ? def.cut?.nameB ?? def.region?.nameB : part === "rest" ? def.restName : def.name;
    if (!clean || !current || clean === current) return;
    const node = part === "b"
      ? findSeparationNodeById(e.model, `${def.id}:b`)
      : part === "rest"
        ? e.model.getObjectByName(current) ?? null
        : def.renameOnly ? e.model.getObjectByName(current) ?? null : findSeparatedNode(e.model, def);
    if (!node) { setIsoMsg(`Nó "${current}" não está no modelo atual.`); return; }
    const taken = allNodeNames(e.model).filter((n) => n !== current);
    const name = uniqueSeparationName(clean, taken);
    const newDef: SeparationDef = part === "b" && def.cut
      ? { ...def, cut: { ...def.cut, nameB: name } }
      : part === "b" && def.region
        ? { ...def, region: { ...def.region, nameB: name } }
      : part === "rest" ? { ...def, restName: name } : { ...def, name };
    const op: IsoOp = {
      kind: "rename", def: newDef, oldName: current, renamedTo: name,
      undo: () => { renameSeparationNode(node, current); },
      redo: () => { renameSeparationNode(node, name); },
    };
    renameSeparationNode(node, name);
    iso.ops.push(op);
    iso.redoStack = [];
    setIsoMsg(`Renomeado para "${name}" (pendente). SALVAR confirma e persiste ao recarregar.`);
    refreshTree();
    bumpIso();
  };

  /**
   * Renomear QUALQUER nó selecionado nesta janela: parte A/B/restante de uma
   * separação, ou nó original do GLB (vira definição renameOnly persistida,
   * reaplicada na carga — o nome novo sobrevive a recarregar).
   */
  const stageRenameSelected = () => {
    const e = engineRef.current;
    const obj = selNode ? e?.scene.getObjectByProperty("uuid", selNode.uuid) ?? null : null;
    if (!obj) { setIsoMsg("Selecione um nó na lista ou no 3D para renomear."); return; }
    if (renameNodeStaged(obj, renameSelName)) setRenameSelName("");
  };

  /** Renomeia um nó qualquer (pendente na vista isolada; quem chama decide salvar). */
  const renameNodeStaged = (obj: THREE.Object3D, desired: string): boolean => {
    const e = engineRef.current;
    const iso = isoRef.current;
    if (!e?.model || !iso) return false;
    const clean = desired.trim();
    if (obj.name.startsWith("__")) { setIsoMsg("Este nó interno não pode ser renomeado."); return false; }
    if (!clean || clean === obj.name) { setIsoMsg("Digite o nome novo do nó selecionado."); return false; }
    // parte de separação pendente: edita a operação pendente direto
    const sepId = separationIdOf(obj);
    if (sepId) {
      const pending = iso.ops.find((o) => (o.kind === "separate" || o.kind === "cut") && (o.def.id === sepId || `${o.def.id}:b` === sepId));
      if (pending) {
        renamePendingOp(pending, sepId.endsWith(":b") ? "b" : "a", clean);
        return true;
      }
      const saved = separationsRef.current.find((d) => d.id === sepId || `${d.id}:b` === sepId);
      if (saved) {
        stageRename(saved, clean, sepId.endsWith(":b") ? "b" : "a");
        return true;
      }
    }
    // restante de separação ainda pendente: edita a operação pendente
    const pendingRest = iso.ops.find((o) => o.kind === "separate" && o.def.restName === obj.name);
    if (pendingRest) { renamePendingOp(pendingRest, "rest", clean); return true; }
    // restante de separação salva / nó já renomeado antes: mesma definição
    const restDef = separationsRef.current.find((d) => d.restName === obj.name);
    if (restDef) { stageRename(restDef, clean, "rest"); return true; }
    const prior = separationsRef.current.find((d) => d.renameOnly && d.name === obj.name);
    if (prior) { stageRename(prior, clean, "a"); return true; }
    // nó original do GLB: definição renameOnly nova (referência = nome original)
    const name = uniqueSeparationName(clean, allNodeNames(e.model).filter((n) => n !== obj.name));
    const oldName = obj.name;
    const def: SeparationDef = {
      id: nextSeparationId(), name,
      sources: [nodeRefOf(glbRootOf(e.model), obj)], parent: null, renameOnly: true,
    };
    const op: IsoOp = {
      kind: "rename", def, oldName, renamedTo: name,
      undo: () => { renameSeparationNode(obj, oldName); },
      redo: () => { renameSeparationNode(obj, name); },
    };
    renameSeparationNode(obj, name);
    iso.ops.push(op);
    iso.redoStack = [];
    setIsoMsg(`"${oldName}" renomeado para "${name}" (pendente). SALVAR confirma e persiste ao recarregar.`);
    refreshTree();
    bumpIso();
    return true;
  };

  /** Editar o nome A/B/restante de uma operação ainda pendente (antes de salvar). */
  const renamePendingOp = (op: IsoOp, part: "a" | "b" | "rest", desired: string) => {
    const e = engineRef.current;
    const clean = desired.trim();
    const current = part === "b" ? op.def.cut?.nameB ?? op.def.region?.nameB : part === "rest" ? op.def.restName : op.def.name;
    if (!e?.model || !clean || !current || clean === current) return current ?? "";
    const name = uniqueSeparationName(clean, allNodeNames(e.model).filter((n) => n !== current));
    // muta a definição no lugar: undo/redo da operação leem dela
    if (part === "b" && op.def.cut) op.def.cut = { ...op.def.cut, nameB: name };
    else if (part === "b" && op.def.region) op.def.region = { ...op.def.region, nameB: name };
    else if (part === "rest") op.def.restName = name;
    else op.def.name = name;
    const node = part === "b"
      ? findSeparationNodeById(e.model, `${op.def.id}:b`)
      : part === "rest" ? e.model.getObjectByName(current) ?? null : findSeparatedNode(e.model, op.def);
    if (node) renameSeparationNode(node, name);
    setIsoMsg(`Nome atualizado para "${name}" (pendente). SALVAR grava os dois nomes.`);
    refreshTree();
    bumpIso();
    return name;
  };

  /** Clicar de novo no nome já selecionado (igual renomear arquivo no Windows): abre a caixinha inline ali mesmo. */
  const startInlineRename = (uuid: string, name: string) => {
    if (!name || name.startsWith("__")) return;
    const editing = { uuid, value: name, original: name };
    inlineRenameRef.current = editing;
    setInlineRename(editing);
  };

  /** Clicar fora / Enter: se mudou, renomeia E SALVA na hora (sessão +
   *  histórico no banco); se não mudou, não faz nada. Esc cancela. */
  const confirmInlineRename = () => {
    const e = engineRef.current;
    const editing = inlineRenameRef.current;
    inlineRenameRef.current = null;
    setInlineRename(null);
    if (!e?.model || !editing) return;
    const obj = e.scene.getObjectByProperty("uuid", editing.uuid);
    const clean = editing.value.trim();
    if (!obj || !clean || clean === editing.original || clean === obj.name) return;
    const oldName = obj.name;
    const hadIso = Boolean(isoRef.current);
    if (!hadIso) {
      // fora da vista isolada: estrutura mínima só p/ reaproveitar o mesmo
      // caminho de salvar (commitIsolation grava sessão + histórico/banco)
      isoRef.current = {
        root: obj, hiddenBranches: [], hiddenMeshes: new Map(), ops: [], redoStack: [],
        cam: { pos: e.persp.position.clone(), target: e.controls.target.clone() },
      };
    }
    const ok = renameNodeStaged(obj, clean);
    if (ok) commitIsolation();
    if (!hadIso) isoRef.current = null;
    if (ok) {
      selectNodeForce(obj);
      refreshTree();
      bumpIso();
      setConfigMsg(`"${oldName}" renomeado para "${obj.name}" e salvo (histórico no banco; restaurar volta atrás).`);
      setIsoMsg(`"${oldName}" renomeado para "${obj.name}" e SALVO no histórico.`);
    }
  };

  /** Caixinha inline de renomear: já preenchida, cursor no fim, sem
   *  selecionar tudo e sem botões — clicar fora salva se mudou. */
  const renderInlineRename = (uuid: string) => (
    <span className="flex min-w-0 flex-1 items-center gap-1" onClick={(ev) => ev.stopPropagation()} onDoubleClick={(ev) => ev.stopPropagation()}>
      <input
        autoFocus
        value={inlineRename?.value ?? ""}
        onChange={(ev) => {
          const next = { uuid, value: ev.target.value, original: inlineRename?.original ?? ev.target.value };
          inlineRenameRef.current = next;
          setInlineRename(next);
        }}
        onFocus={(ev) => {
          // cursor no FIM do nome atual, sem selecionar tudo: digitar
          // acrescenta/edita, não apaga o nome inteiro (Chris)
          const el = ev.currentTarget;
          requestAnimationFrame(() => {
            const end = el.value.length;
            try { el.setSelectionRange(end, end); } catch { /* noop */ }
          });
        }}
        onBlur={() => confirmInlineRename()}
        onKeyDown={(ev) => {
          if (ev.key === "Enter") { ev.preventDefault(); confirmInlineRename(); }
          else if (ev.key === "Escape") {
            ev.preventDefault();
            inlineRenameRef.current = null;
            setInlineRename(null);
          }
        }}
        className="min-w-0 flex-1 rounded border border-emerald-500/70 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-100 outline-none focus:border-emerald-400"
        aria-label="Editar nome do nó"
        title="Edite o nome: clicar fora ou Enter salva (se mudou); Esc cancela sem alterar"
        data-testid="hierarchy-rename-input"
      />
    </span>
  );

  /** Ocultar/mostrar um mesh que atrapalha (só nesta vista; volta ao sair). */
  const toggleIsoHidden = (obj: THREE.Object3D) => {
    const iso = isoRef.current;
    if (!iso) return;
    if (!iso.hiddenMeshes.has(obj.uuid)) iso.hiddenMeshes.set(obj.uuid, { obj, visible: obj.visible });
    obj.visible = !obj.visible;
    bumpIso();
  };

  const toggleVisible = (id: string) => {
    const e = engineRef.current;
    const obj = e?.scene.getObjectByProperty("uuid", id);
    if (obj) obj.visible = !obj.visible;
    setTree((t) => rebuild(t));
    function rebuild(list: TreeNode[]): TreeNode[] {
      return list.map((n) => ({
        ...n,
        visible: (e?.scene.getObjectByProperty("uuid", n.id) as { visible?: boolean } | undefined)?.visible ?? n.visible,
        children: rebuild(n.children),
      }));
    }
  };

  const toggleNode = (id: string) =>
    setExpanded((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const selectedObj = selNode ? engineRef.current?.scene.getObjectByProperty("uuid", selNode.uuid) ?? null : null;
  const tf = selectedObj
    ? {
        pos: selectedObj.position.toArray().map((n) => fmt(n, 2)),
        rot: [selectedObj.rotation.x, selectedObj.rotation.y, selectedObj.rotation.z].map((r) => fmt((r * 180) / Math.PI, 1)),
        scl: selectedObj.scale.toArray().map((n) => fmt(n, 3)),
      }
    : null;

  const dimM = stats ? (["x", "y", "z"] as const).map((i) => fmt(stats.size[i === "x" ? 0 : i === "y" ? 1 : 2] * calib, 2)) : null;

  const renderTree = (n: TreeNode, depth = 0): React.ReactNode => {
    const open = expanded.has(n.id) || depth < 1;
    const hasKids = n.children.length > 0;
    const isSel = selNode?.uuid === n.id;
    return (
      <div key={n.id} style={{ paddingLeft: depth * 10 }}>
        <div id={`insp-node-${n.id}`} className={`flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-mono transition ${isSel ? "bg-amber-400/15 ring-1 ring-amber-400/50" : "hover:bg-slate-800"}`}>
          <button className="flex min-w-0 flex-1 items-center gap-1 text-left" onClick={() => (hasKids ? toggleNode(n.id) : undefined)}>
            {hasKids ? (open ? <ChevronDown size={10} /> : <ChevronRight size={10} />) : <span className="w-2.5" />}
          </button>
          {inlineRename?.uuid === n.id ? renderInlineRename(n.id) : (
            <button
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              title={isSel ? "Clique de novo no nome para renomear aqui mesmo (✓ salva no histórico, X cancela)" : "Selecionar (depois clique de novo no nome para renomear)"}
              onClick={() => (isSel ? startInlineRename(n.id, n.name) : selectNode(n.id, n.name, n.kind))}
            >
              <span className={n.mesh ? "text-emerald-300" : "text-slate-500"}>{n.name}</span>
              <span className="shrink-0 rounded bg-slate-800 px-1 text-[8px] text-slate-400">{n.kind}</span>
              {n.triangles > 0 && <span className="shrink-0 text-[8px] text-slate-600">{fmt(n.triangles)} tri</span>}
            </button>
          )}
          <button className="shrink-0 rounded p-0.5 text-slate-500 hover:text-slate-200" title={n.visible ? "Ocultar objeto" : "Exibir objeto"} onClick={() => toggleVisible(n.id)}>
            {n.visible ? <Eye size={11} /> : <EyeOff size={11} />}
          </button>
        </div>
        {open && n.children.map((c) => renderTree(c, depth + 1))}
      </div>
    );
  };

  // lista de elementos do objeto isolado (busca + seleção + ocultar)
  const isoRootObj = isolation ? isoRef.current?.root ?? null : null;
  const isoRows: { obj: THREE.Object3D; depth: number; path: string }[] = [];
  if (isoRootObj) {
    const walkIso = (n: THREE.Object3D, depth: number, path: string) => {
      for (const c of n.children) {
        if (c.name.startsWith("__")) continue;
        const pth = path ? `${path} / ${c.name || `(${c.type})`}` : c.name || `(${c.type})`;
        isoRows.push({ obj: c, depth, path: pth });
        walkIso(c, depth + 1, pth);
      }
    };
    walkIso(isoRootObj, 0, "");
  }
  const isoRowsShown = isoSearch.trim()
    ? isoRows.filter((r) => (r.obj.name || "").toLowerCase().includes(isoSearch.trim().toLowerCase()))
    : isoRows;
  const selPath = (() => {
    if (!selectedObj || !isoRootObj) return null;
    const names: string[] = [];
    for (let o: THREE.Object3D | null = selectedObj; o && o !== isoRootObj.parent; o = o.parent) {
      if (o.name && !o.name.startsWith("__")) names.unshift(o.name);
      if (o === isoRootObj) break;
    }
    return names.join(" / ");
  })();
  const isoOps = isoRef.current?.ops ?? [];
  const isoRedo = isoRef.current?.redoStack ?? [];

  return (
    <div className="fixed inset-0 z-[70] flex flex-col bg-slate-950/97">
      {/* header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/70 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Wrench size={15} className="shrink-0 text-amber-300" />
          <span className="font-display text-sm font-bold tracking-[0.2em] text-amber-300">INSPECTOR</span>
          <span className="truncate font-display text-sm font-bold text-slate-100">
            — {mode === "local" ? localName ?? "Importação local" : selected?.name ?? dbEntry?.name ?? selectedId}
          </span>
          <span className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[9px] font-bold ${mode === "local" ? "bg-fuchsia-500/20 text-fuchsia-300" : "bg-emerald-500/10 text-emerald-300"}`}>
            {mode === "local" ? "ARQUIVO LOCAL" : "REGISTRY"}
          </span>
          {stats && (
            <span className="hidden shrink-0 font-mono text-[9px] text-slate-500 md:block">
              {fmt(stats.triangles)} tri · {fmt(stats.vertices)} verts · {stats.materials} mat.
            </span>
          )}
          {/* setinhas estilo Word: trás = desfazer, frente = refazer */}
          <span className="ml-1 flex shrink-0 items-center gap-1">
            <button
              onClick={undoTop}
              disabled={histBusy || (!isoOps.length && histPointer + 1 >= histEntries.length)}
              className="flex items-center gap-1 rounded border border-slate-600 px-2 py-1 text-[9px] font-black tracking-wider text-slate-200 transition enabled:hover:border-amber-400 enabled:hover:text-amber-200 disabled:cursor-not-allowed disabled:opacity-35"
              title={isoOps.length
                ? "Desfazer a última operação pendente (Ctrl+Z)"
                : histEntries[histPointer + 1]
                  ? `Desfazer: voltar ao ponto anterior do histórico — ${histEntries[histPointer + 1].description} (Ctrl+Z)`
                  : "Nada para desfazer (Ctrl+Z)"}
              aria-label="Desfazer"
              data-testid="inspector-undo"
            ><Undo2 size={13} /> DESFAZER</button>
            <button
              onClick={redoTop}
              disabled={histBusy || (!isoRedo.length && histPointer <= 0)}
              className="flex items-center gap-1 rounded border border-slate-600 px-2 py-1 text-[9px] font-black tracking-wider text-slate-200 transition enabled:hover:border-amber-400 enabled:hover:text-amber-200 disabled:cursor-not-allowed disabled:opacity-35"
              title={isoRedo.length
                ? "Refazer a operação desfeita (Ctrl+Y ou Ctrl+Shift+Z)"
                : histPointer > 0 && histEntries[histPointer - 1]
                  ? `Refazer: avançar de novo no histórico — ${histEntries[histPointer - 1].description} (Ctrl+Y)`
                  : "Nada para refazer (Ctrl+Y ou Ctrl+Shift+Z)"}
              aria-label="Refazer"
              data-testid="inspector-redo"
            ><Redo2 size={13} /> REFAZER</button>
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1.5 rounded bg-amber-500 px-3 py-1.5 text-[10px] font-black tracking-widest text-slate-950 transition hover:bg-amber-400"
            title="Selecionar .glb ou .gltf (+ .bin/texturas) do dispositivo — nada é enviado ao servidor"
          >
            <Upload size={12} /> IMPORTAR AERONAVE
          </button>
          {mode === "local" && (
            <>
              <button onClick={() => fileInputRef.current?.click()} className="flex items-center gap-1 rounded border border-slate-600 bg-slate-900 px-2 py-1.5 text-[10px] font-bold text-slate-300 hover:border-amber-400">
                <FolderOpen size={11} /> ABRIR ARQUIVO
              </button>
              <button
                onClick={() => {
                  const e = engineRef.current;
                  e?.art?.dispose();
                  e?.disposeModel?.();
                  if (e) {
                    e.model = null; e.visual = null; e.disposeModel = null; e.box = null; e.mixer = null; e.action = null; e.art = null; e.selUuid = null;
                    e.highlight?.removeFromParent(); e.highlight = null;
                  }
                  setStats(null); setTree([]); setClips([]); setMatInfo([]); setReport(null); setChannels([]); setLocalName(null); setSelNode(null); setLab([]); setShowPivots(false);
                  sourceFilesRef.current = null;
                }}
                className="flex items-center gap-1 rounded border border-red-800/70 bg-red-950/40 px-2 py-1.5 text-[10px] font-bold text-red-300 hover:border-red-500"
              >
                <Trash2 size={11} /> DESCARREGAR
              </button>
              <button
                onClick={() => {
                  const e = engineRef.current;
                  e?.art?.dispose();
                  e?.disposeModel?.();
                  if (e) { e.visual = null; e.model = null; e.disposeModel = null; e.art = null; e.highlight?.removeFromParent(); e.highlight = null; e.selUuid = null; }
                  setShowPivots(false);
                  setMode("registry");
                }}
                className="flex items-center gap-1 rounded border border-emerald-700 bg-emerald-950/40 px-2 py-1.5 text-[10px] font-bold text-emerald-300 hover:border-emerald-400"
              >
                <RefreshCw size={11} /> RESTAURAR PROCEDURAL
              </button>
            </>
          )}
          <button onClick={closeAll} className="rounded p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"><X size={16} /></button>
        </div>
      </div>

      {/* faixas: catálogo (registry) */}
      {mode === "registry" && (
        <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-slate-800 bg-slate-950/80 px-4 py-2">
          <Boxes size={13} className="shrink-0 text-slate-500" />
          {customEntries.map((a) => (
            <button
              key={a.aircraftId}
              onClick={() => setSelectedId(a.aircraftId)}
              className={`shrink-0 rounded border px-2 py-1 text-[10px] font-bold transition ${
                selectedId === a.aircraftId ? "border-amber-400/70 bg-amber-400/10 text-amber-300" : "border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-600 hover:text-slate-200"
              }`}
            >
              {a.customSpec?.short ?? a.active?.manifest?.customSpec?.short ?? a.name}
              <span className="ml-1.5 rounded bg-fuchsia-900/60 px-1 text-[8px] text-fuchsia-300">NOVA</span>
            </button>
          ))}
          {catalog.map((c) => (
            <button
              key={c.id}
              onClick={() => setSelectedId(c.id)}
              className={`shrink-0 rounded border px-2 py-1 text-[10px] font-bold transition ${
                selectedId === c.id ? "border-amber-400/70 bg-amber-400/10 text-amber-300" : "border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-600 hover:text-slate-200"
              }`}
            >
              {c.model || c.name}
              <span className={`ml-1.5 rounded px-1 text-[8px] ${c.origin === "glb" ? "bg-sky-900/60 text-sky-400" : "bg-emerald-900/60 text-emerald-400"}`}>{c.origin === "glb" ? "GLB" : "PROC"}</span>
            </button>
          ))}
        </div>
      )}

      {mode === "registry" && dbRef && (
        <div className="flex shrink-0 items-center gap-2 border-b border-slate-800 bg-slate-950/80 px-4 py-1.5 text-[9px] font-bold tracking-widest">
          <span className="text-slate-500">MODELO NO DISPLAY:</span>
          {(["imported", "procedural"] as const).map((k) => (
            <button key={k} onClick={() => setDbSource(k)} className={`rounded border px-2 py-1 transition ${dbSource === k ? "border-amber-400/70 bg-amber-400/10 text-amber-300" : "border-slate-700 text-slate-400 hover:text-slate-200"}`}>
              {k === "imported" ? `GLB DO BANCO v${dbRef.version}` : "PROCEDURAL"}
            </button>
          ))}
          <span className="font-mono text-[8px] normal-case tracking-normal text-slate-500">{dbRef.manifest.name}</span>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* ------- viewport ------- */}
        <div
          ref={hostRef}
          className={`relative flex-1 cursor-grab bg-slate-950 ${dragOn ? "outline outline-2 -outline-offset-2 outline-amber-400" : ""}`}
          onDragOver={(e) => { e.preventDefault(); if (!dragOn) setDragOn(true); }}
          onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOn(false); }}
          onDrop={(e) => void onDrop(e)}
        >
          {/* ajuda + coordenadas EMPILHADAS no canto inferior esquerdo:
              antes as duas caixas eram absolute bottom-2 left-2 e uma
              ficava por cima da outra, ilegível (relato do Chris) */}
          {!isolation && (<div className="pointer-events-none absolute bottom-2 left-2 z-10 flex max-w-[calc(100%-1rem)] flex-col items-start gap-1.5">
            <div className="rounded border border-slate-800 bg-slate-950/85 px-2 py-1 font-mono text-[8px] leading-3 text-slate-300 backdrop-blur">
              clique num objeto (luz, câmera, exaustão, peça) para abrir as opções dele · arrastar orbita
            </div>
            {stats && dimM && (
              <div className="rounded border border-slate-700 bg-slate-950/85 px-2.5 py-1.5 font-mono text-[9px] leading-4 text-slate-200 backdrop-blur">
                <span className="text-slate-500">CAIXA (m): </span>
                X {dimM[0]} · Y {dimM[1]} · Z {dimM[2]}
                <div className="text-slate-400">centro {fmt(stats.center[0] * calib, 2)}, {fmt(stats.center[1] * calib, 2)}, {fmt(stats.center[2] * calib, 2)} · {unitNote}</div>
              </div>
            )}
          </div>)}
          {identifyOn && !isolation && (
            <div className="pointer-events-none absolute bottom-28 left-1/2 z-10 max-w-[80%] -translate-x-1/2 rounded border border-yellow-400/60 bg-slate-950/90 px-3 py-1.5 text-center backdrop-blur">
              {identifyInfo ? (<>
                <div className="font-mono text-[11px] font-bold text-yellow-200">{identifyInfo.name}</div>
                {identifyInfo.path && identifyInfo.path !== identifyInfo.name && (
                  <div className="truncate font-mono text-[8px] text-slate-400">{identifyInfo.path}</div>
                )}
              </>) : (
                <div className="font-mono text-[9px] text-slate-400">MODO RAIO X ligado — passe o mouse sobre o modelo</div>
              )}
            </div>
          )}
          {/* desenho do contorno (mão livre/janela): captura o arrasto sobre
              o 3D; o painel (z-20) continua clicável p/ trocar de ferramenta */}
          {isolation && isoMode === "cortar" && cutTool !== "plano" && (
            <div
              className={`absolute inset-0 z-[15] touch-none select-none ${ctrlDraw ? "cursor-crosshair" : "cursor-grab"}`}
              data-testid="iso-region-overlay"
              onContextMenu={(ev) => ev.preventDefault()}
              onPointerDown={(ev) => {
                if (ev.pointerType === "mouse" && (ev.button !== 0 || !(ev.ctrlKey || ev.metaKey))) return;
                ev.preventDefault();
                const host = hostRef.current;
                if (!host) return;
                const r = host.getBoundingClientRect();
                const pt = { x: ev.clientX - r.left, y: ev.clientY - r.top };
                (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
                setRegionReady(null);
                setRegionDraw({ kind: cutTool === "mao-livre" ? "lasso" : "rect", points: [pt], done: false });
              }}
              onPointerMove={(ev) => {
                if (!regionDraw || regionDraw.done) return;
                const host = hostRef.current;
                if (!host) return;
                const r = host.getBoundingClientRect();
                const pt = { x: ev.clientX - r.left, y: ev.clientY - r.top };
                if (regionDraw.kind === "rect") {
                  setRegionDraw({ ...regionDraw, points: [regionDraw.points[0], pt] });
                } else {
                  const last = regionDraw.points[regionDraw.points.length - 1];
                  if (Math.hypot(pt.x - last.x, pt.y - last.y) >= 4) {
                    setRegionDraw({ ...regionDraw, points: [...regionDraw.points, pt] });
                  }
                }
              }}
              onPointerUp={(ev) => {
                if (!regionDraw || regionDraw.done) return;
                const host = hostRef.current;
                const r = host?.getBoundingClientRect();
                const pt = r ? { x: ev.clientX - r.left, y: ev.clientY - r.top } : regionDraw.points[regionDraw.points.length - 1];
                const pts = regionDraw.kind === "rect"
                  ? [regionDraw.points[0], pt]
                  : [...regionDraw.points, pt];
                finishRegionDraw(regionDraw.kind, pts);
              }}
              onPointerCancel={() => clearRegionDraw()}
            >
              <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
                {regionDraw && regionDraw.kind === "lasso" && regionDraw.points.length > 1 && (
                  <polygon
                    points={regionDraw.points.map((q) => `${q.x},${q.y}`).join(" ")}
                    fill="rgba(255,34,34,0.16)" stroke="#ff3333" strokeWidth={2} strokeDasharray="6 4" strokeLinejoin="round"
                  />
                )}
                {regionDraw && regionDraw.kind === "rect" && regionDraw.points.length > 1 && (
                  <rect
                    x={Math.min(regionDraw.points[0].x, regionDraw.points[1].x)}
                    y={Math.min(regionDraw.points[0].y, regionDraw.points[1].y)}
                    width={Math.abs(regionDraw.points[1].x - regionDraw.points[0].x)}
                    height={Math.abs(regionDraw.points[1].y - regionDraw.points[0].y)}
                    fill="rgba(255,34,34,0.16)" stroke="#ff3333" strokeWidth={2} strokeDasharray="6 4"
                  />
                )}
              </svg>
              <div className="pointer-events-none absolute left-1/2 top-14 -translate-x-1/2 rounded border border-red-500/60 bg-slate-950/90 px-3 py-1.5 text-center text-[10px] font-bold text-red-200 backdrop-blur">
                {regionDraw && !regionDraw.done
                  ? "DESENHANDO — solte o mouse para fechar o contorno (o objeto não gira)"
                  : regionReady
                    ? "Contorno pronto: o pedaço em vermelho é a parte B. Nomeie e confirme no painel, ou Ctrl+arraste para desenhar de novo."
                    : ctrlDraw
                      ? cutTool === "mao-livre"
                        ? "DESENHO ATIVO: Ctrl+arraste o contorno em volta da parte · solte o Ctrl para voltar a girar"
                        : "DESENHO ATIVO: Ctrl+arraste a janela em volta da parte · solte o Ctrl para voltar a girar"
                      : "Arraste para girar/mover o objeto · segure Ctrl e arraste para desenhar sem mover"}
              </div>
            </div>
          )}
          {/* vista isolada: separar elemento/mesh do objeto (fluxo do Chris) */}
          {isolation && isoRootObj && (
            <div
              className={`absolute z-20 flex max-h-[calc(100%-4.5rem)] w-[330px] max-w-[calc(100%-1rem)] flex-col overflow-hidden rounded-lg border border-amber-500/60 bg-slate-950/95 shadow-2xl backdrop-blur ${isoPanelPos ? "" : "right-2 top-14"}`}
              style={isoPanelPos ? { left: isoPanelPos.x, top: isoPanelPos.y } : undefined}
              data-testid="isolation-panel"
            >
              <div
                className="shrink-0 cursor-grab touch-none select-none border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 active:cursor-grabbing"
                title="Arraste pelo título/alça para mover a janelinha (posição lembrada nesta sessão)"
                data-testid="isolation-panel-handle"
                onPointerDown={(ev) => {
                  if ((ev.target as HTMLElement).closest("button,input,select,textarea,a")) return;
                  const panel = (ev.currentTarget as HTMLElement).parentElement;
                  const host = panel?.parentElement;
                  if (!panel || !host) return;
                  const pr = panel.getBoundingClientRect(); const hr = host.getBoundingClientRect();
                  isoPanelDragRef.current = { dx: ev.clientX - pr.left, dy: ev.clientY - pr.top };
                  setIsoPanelPos({ x: pr.left - hr.left, y: pr.top - hr.top });
                  (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
                }}
                onPointerMove={(ev) => {
                  const drag = isoPanelDragRef.current;
                  const panel = (ev.currentTarget as HTMLElement).parentElement;
                  const host = panel?.parentElement;
                  if (!drag || !panel || !host) return;
                  const hr = host.getBoundingClientRect();
                  const x = Math.max(0, Math.min(hr.width - 80, ev.clientX - hr.left - drag.dx));
                  const y = Math.max(0, Math.min(hr.height - 48, ev.clientY - hr.top - drag.dy));
                  setIsoPanelPos({ x, y });
                }}
                onPointerUp={(ev) => {
                  if (!isoPanelDragRef.current) return;
                  isoPanelDragRef.current = null;
                  try { if (isoPanelPos) sessionStorage.setItem("sbvs-iso-panel-pos", JSON.stringify(isoPanelPos)); } catch { /* sessão sem storage */ }
                  void ev;
                }}
              >
                <div className="flex items-center gap-1.5 text-[10px] font-black tracking-widest text-amber-300">
                  <span aria-hidden className="text-amber-500">⠿</span> OBJETO ISOLADO
                  <span className="ml-auto rounded bg-amber-500/20 px-1.5 py-0.5 text-[8px] text-amber-200">só ele visível</span>
                </div>
                <div className="truncate font-mono text-[11px] font-bold text-slate-100" title={isolation.name}>{isolation.name}</div>
                <div className="text-[9px] leading-4 text-slate-400">O resto está oculto, não apagado. Voltar mostra tudo de novo.</div>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
                {isoMsg && <div className="mb-2 rounded border border-sky-800/60 bg-sky-950/40 px-2 py-1.5 text-[9px] leading-4 text-sky-200">{isoMsg}</div>}
                <div className="mb-1 text-[9px] font-bold tracking-widest text-slate-400">1 · ELEMENTO SELECIONADO</div>
                <div className="mb-2 rounded border border-slate-800 bg-slate-900/60 px-2 py-1.5 font-mono text-[10px] text-slate-200">
                  {selNode ? <><b className="text-amber-300">{selNode.name}</b> <span className="text-slate-500">({selNode.kind})</span>{selPath && <div className="truncate text-[9px] text-slate-500" title={selPath}>{selPath}</div>}</> : "nenhum — clique num mesh"}
                </div>
                {selNode && (<div className="mb-2 flex gap-1.5">
                  <input
                    value={renameSelName}
                    onChange={(e) => setRenameSelName(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") stageRenameSelected(); }}
                    placeholder={selNode ? `Renomear "${selNode.name}" para…` : "Selecione um nó para renomear"}
                    className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-[11px] text-slate-100 outline-none focus:border-sky-400"
                    data-testid="iso-rename-selected-name"
                  />
                  <button onClick={stageRenameSelected} className="shrink-0 rounded border border-sky-700 bg-sky-950/40 px-2 py-1.5 text-[9px] font-bold text-sky-300 hover:border-sky-400" title="Renomear o nó selecionado (qualquer nó: parte A, parte B, restante ou nó original). Pendente até SALVAR; o nome novo persiste ao recarregar." data-testid="iso-rename-selected-btn">
                    RENOMEAR
                  </button>
                </div>)}
                <div className="mb-1 text-[9px] font-bold tracking-widest text-slate-400">2 · O QUE FAZER</div>
                <div className="mb-2 grid grid-cols-2 gap-1.5" role="tablist" aria-label="Separar ou cortar">
                  <button onClick={() => setIsoMode("separar")} className={`rounded px-2 py-1.5 text-[10px] font-black tracking-widest ${isoMode === "separar" ? "bg-amber-500 text-slate-950" : "border border-slate-700 text-slate-300 hover:border-amber-400"}`} data-testid="iso-mode-separar">SEPARAR</button>
                  <button onClick={() => setIsoMode("cortar")} className={`rounded px-2 py-1.5 text-[10px] font-black tracking-widest ${isoMode === "cortar" ? "bg-red-600 text-white" : "border border-slate-700 text-slate-300 hover:border-red-400"}`} data-testid="iso-mode-cortar">✂ CORTAR</button>
                </div>
                {isoMode === "separar" && (<>
                <div className="mb-1.5 text-[9px] leading-4 text-slate-400">O elemento selecionado vira um nó próprio. Nomeie a parte que sai e, se quiser, o que fica.</div>
                <label className="mb-1 block text-[9px] font-bold tracking-widest text-amber-300" htmlFor="iso-new-name">NOME DA PARTE QUE SAI (nó novo separado)</label>
                <input
                  id="iso-new-name"
                  value={isoName}
                  onChange={(e) => setIsoName(e.target.value)}
                  placeholder="ex.: Porta do trem esquerda"
                  className="mb-1.5 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-[11px] text-slate-100 outline-none focus:border-amber-400"
                  data-testid="iso-new-name"
                />
                <label className="mb-1 block text-[9px] font-bold tracking-widest text-slate-300" htmlFor="iso-rest-name">NOME DO QUE FICA (objeto restante — opcional)</label>
                <input
                  id="iso-rest-name"
                  value={isoRestName}
                  onChange={(e) => setIsoRestName(e.target.value)}
                  placeholder={`vazio = manter "${isolation.name}"`}
                  className="mb-2 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-[11px] text-slate-100 outline-none focus:border-amber-400"
                  data-testid="iso-rest-name"
                />
                <div className="mb-2 flex gap-1.5">
                  <button onClick={separateSelected} className="flex-1 rounded bg-amber-500 px-2 py-2 text-[10px] font-black tracking-widest text-slate-950 transition hover:bg-amber-400" data-testid="iso-separate-btn">
                    SEPARAR ELEMENTO{isoChecked.size > 1 ? ` (${isoChecked.size} meshes)` : ""}
                  </button>
                  <button onClick={ungroupChildren} className="rounded border border-amber-700 bg-amber-950/40 px-2 py-2 text-[9px] font-bold text-amber-300 hover:border-amber-400" title="Cada filho direto do objeto selecionado vira um nó próprio nomeado (renomeável na lista de pendentes)">
                    DESAGRUPAR FILHOS
                  </button>
                </div>
                </>)}
                {isoMode === "cortar" && (
                <div className="mb-2 rounded border border-red-900/60 bg-red-950/20 px-2 py-2">
                  <div className="mb-1 text-[9px] font-black tracking-widest text-red-300">CORTAR O MESH EM DUAS PARTES</div>
                  <div className="mb-1.5 grid grid-cols-3 gap-1.5" role="tablist" aria-label="Ferramenta de corte">
                    {([["plano", "PLANO"], ["mao-livre", "MÃO LIVRE"], ["janela", "JANELA"]] as const).map(([tool, label]) => (
                      <button
                        key={tool}
                        onClick={() => { setCutTool(tool); clearRegionDraw(); setIsoMsg(null); }}
                        className={`rounded px-2 py-1.5 text-[9px] font-black tracking-widest ${cutTool === tool ? "bg-red-600 text-white" : "border border-slate-700 text-slate-300 hover:border-red-400"}`}
                        title={tool === "plano" ? "Cortar pelo plano vermelho posicionado no 3D" : tool === "mao-livre" ? "Desenhar um contorno (laço) em volta da parte que quer separar" : "Arrastar uma janela retangular em volta da parte que quer separar"}
                        data-testid={`iso-cut-tool-${tool}`}
                      >{label}</button>
                    ))}
                  </div>
                  {cutTool === "plano" ? (
                  <div className="mb-1.5 text-[9px] leading-4 text-slate-400">
                    Posicione o plano VERMELHO no 3D. O pedaço em vermelho é a parte B. Nomeie as duas partes.
                  </div>) : (
                  <div className="mb-1.5 text-[9px] leading-4 text-slate-400">
                    {cutTool === "mao-livre"
                      ? "Segure Ctrl e arraste sobre o objeto desenhando o contorno (laço) em volta da parte que quer separar."
                      : "Segure Ctrl e arraste sobre o objeto a janela retangular em volta da parte que quer separar."}
                    {" "}O pedaço de dentro fica em vermelho na prévia. Sem Ctrl, arrastar gira/move o objeto; soltar o Ctrl volta a girar.
                  </div>)}
                  {cutTool === "plano" && (<>
                  <div className="mb-1.5 flex items-center gap-1.5">
                    {([["x", "YZ"], ["y", "XZ"], ["z", "XY"]] as const).map(([ax, label]) => (
                      <button key={ax} onClick={() => setCutAxis(ax)} className={`rounded px-2 py-1 text-[9px] font-black ${cutAxis === ax ? "bg-red-500 text-white" : "border border-slate-700 text-slate-300 hover:border-red-400"}`} title={`Plano de corte ${label} (vermelho no 3D)`}>
                        {label}
                      </button>
                    ))}
                    <input type="range" min={2} max={98} step={1} value={cutPos} onChange={(e) => setCutPos(Number(e.target.value))} className="min-w-0 flex-1 accent-red-400" aria-label="Posição do corte no mesh (%)" data-testid="iso-cut-pos" />
                    <span className="shrink-0 font-mono text-[9px] text-slate-300">{cutPos}%</span>
                  </div>
                  <div className="mb-1.5 flex items-center gap-1.5">
                    <span className="shrink-0 text-[9px] font-bold text-slate-400">INCLINAÇÃO</span>
                    <input type="range" min={-60} max={60} step={1} value={cutTilt} onChange={(e) => setCutTilt(Number(e.target.value))} className="min-w-0 flex-1 accent-red-400" aria-label="Inclinação do plano de corte (graus)" />
                    <span className="shrink-0 font-mono text-[9px] text-slate-300">{cutTilt}°</span>
                    <button onClick={() => setCutFlip((v) => !v)} className="shrink-0 rounded border border-red-800 px-2 py-1 text-[9px] font-bold text-red-300 hover:border-red-400" title="Trocar o lado destacado em vermelho (parte B)">
                      LADO B ⇄
                    </button>
                    <label className="flex shrink-0 cursor-pointer items-center gap-1 text-[9px] font-bold text-slate-300" title="Mostrar o plano vermelho e o pedaço destacado no 3D">
                      <input type="checkbox" checked={cutPreviewOn} onChange={(e) => setCutPreviewOn(e.target.checked)} className="accent-red-500" />
                      PLANO
                    </label>
                  </div>
                  </>)}
                  {cutTool !== "plano" && regionDraw && (
                    <button onClick={() => { clearRegionDraw(); setIsoMsg("Contorno cancelado. Segure Ctrl e desenhe de novo; sem Ctrl, arrastar gira a vista."); }} className="mb-1.5 w-full rounded border border-slate-600 px-2 py-1.5 text-[9px] font-bold text-slate-200 hover:border-red-400 hover:text-red-300" data-testid="iso-region-cancel">
                      ✕ CANCELAR CONTORNO
                    </button>
                  )}
                  <div className="mb-1.5 grid grid-cols-2 gap-1.5">
                    <div>
                      <label className="mb-0.5 block text-[8px] font-black tracking-widest text-slate-300" htmlFor="iso-cut-name-a">{cutTool === "plano" ? "PARTE A — QUE FICA" : "PARTE A — FORA DO CONTORNO"}</label>
                      <input
                        id="iso-cut-name-a"
                        value={cutNameA}
                        onChange={(e) => setCutNameA(e.target.value)}
                        placeholder="ex.: Asa esquerda"
                        className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-[11px] text-slate-100 outline-none focus:border-red-400"
                        data-testid="iso-cut-name-a"
                      />
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[8px] font-black tracking-widest text-red-300" htmlFor="iso-cut-name-b">{cutTool === "plano" ? "PARTE B — VERMELHA, QUE SAI" : cutTool === "mao-livre" ? "PARTE B — DENTRO DO LAÇO, QUE SAI" : "PARTE B — DENTRO DA JANELA, QUE SAI"}</label>
                      <input
                        id="iso-cut-name-b"
                        value={cutNameB}
                        onChange={(e) => setCutNameB(e.target.value)}
                        placeholder="ex.: Ponta da asa"
                        className="w-full rounded border border-red-900/70 bg-slate-900 px-2 py-1.5 text-[11px] text-slate-100 outline-none focus:border-red-400"
                        data-testid="iso-cut-name-b"
                      />
                    </div>
                  </div>
                  <button
                    onClick={stageCut}
                    disabled={cutTool !== "plano" && !regionReady}
                    className="w-full rounded bg-red-600 px-2 py-2 text-[10px] font-black tracking-widest text-white transition enabled:hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-40"
                    data-testid="iso-cut-btn"
                    title={cutTool === "plano" ? "Corta a malha do mesh selecionado em duas partes nomeadas (pendente até SALVAR; desfazível)" : "Separa o pedaço de dentro do contorno desenhado (pendente até SALVAR; desfazível)"}
                  >
                    {cutTool === "plano" ? "✂ CORTAR MESH" : cutTool === "mao-livre" ? "✂ SEPARAR O QUE ESTÁ NO LAÇO" : "✂ SEPARAR O QUE ESTÁ NA JANELA"}
                  </button>
                </div>)}
                <div className="mb-1 flex items-center justify-between">
                  <span className="text-[9px] font-bold tracking-widest text-slate-400">ESCOLHER ELEMENTO ({isoRows.length})</span>
                  <span className="text-[8px] text-slate-600">{isoMode === "separar" ? "☑ = separar juntos" : "clique p/ cortar"}</span>
                </div>
                <input
                  value={isoSearch}
                  onChange={(e) => setIsoSearch(e.target.value)}
                  placeholder="Buscar por nome…"
                  className="mb-1.5 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-100 outline-none focus:border-amber-400"
                />
                <div className="mb-2 max-h-44 overflow-y-auto rounded border border-slate-800 bg-slate-900/40 p-1">
                  {isoRowsShown.length === 0 && <div className="p-1.5 text-[9px] text-slate-500">Nenhum elemento{isoSearch ? " com esse nome" : " dentro do objeto"}.</div>}
                  {isoRowsShown.slice(0, 300).map(({ obj, depth, path }) => (
                    <div key={obj.uuid} className={`flex items-center gap-1 rounded px-1 py-0.5 font-mono text-[10px] ${selNode?.uuid === obj.uuid ? "bg-amber-400/15 ring-1 ring-amber-400/50" : "hover:bg-slate-800"}`} style={{ paddingLeft: 4 + depth * 10 }}>
                      {isoMode === "separar" && (<input
                        type="checkbox"
                        checked={isoChecked.has(obj.uuid)}
                        onChange={(e) => setIsoChecked((prev) => { const n = new Set(prev); if (e.target.checked) n.add(obj.uuid); else n.delete(obj.uuid); return n; })}
                        className="shrink-0 accent-amber-400"
                        title="Marcar para separar junto com outros meshes num mesmo nó novo"
                      />)}
                      {inlineRename?.uuid === obj.uuid ? renderInlineRename(obj.uuid) : (
                        <button
                          className="min-w-0 flex-1 truncate text-left"
                          title={selNode?.uuid === obj.uuid ? `${path} — clique de novo no nome para renomear aqui mesmo (✓ salva no histórico, X cancela)` : path}
                          onClick={() => {
                            if (selNode?.uuid === obj.uuid) { startInlineRename(obj.uuid, obj.name); return; }
                            selectNodeForce(obj, true); setIsoName(`${obj.name || "elemento"} separado`); setIsoMsg(null);
                          }}
                        >
                          <span className={(obj as THREE.Mesh).isMesh ? "text-emerald-300" : "text-slate-300"}>{obj.name || `(${obj.type})`}</span>
                          {separationIdOf(obj) && <span className="ml-1 rounded bg-emerald-500/20 px-1 text-[8px] text-emerald-300">separado</span>}
                        </button>
                      )}
                      <button className="shrink-0 rounded p-0.5 text-slate-500 hover:text-slate-200" title={obj.visible ? "Ocultar nesta vista (volta ao sair)" : "Mostrar de novo"} onClick={() => toggleIsoHidden(obj)}>
                        {obj.visible ? <Eye size={11} /> : <EyeOff size={11} />}
                      </button>
                    </div>
                  ))}
                  {isoRowsShown.length > 300 && <div className="p-1 text-[8px] text-slate-600">…e mais {isoRowsShown.length - 300} (refine a busca)</div>}
                </div>
                {isoOps.length > 0 && (
                  <>
                    <div className="mb-1 text-[9px] font-bold tracking-widest text-amber-300">3 · PENDENTE — ainda não salvo (nomes editáveis)</div>
                    <div className="mb-2 space-y-1">
                      {isoOps.map((op, i) => (
                        <div key={`${op.def.id}-${i}`} className="rounded border border-amber-800/50 bg-amber-950/30 px-2 py-1 text-[10px]">
                          <span className="mr-1.5 rounded bg-amber-500/20 px-1 text-[8px] font-bold text-amber-300">
                            {op.kind === "separate" ? "SEPARAR" : op.kind === "cut" ? "CORTAR" : op.kind === "regroup" ? "REAGRUPAR" : "RENOMEAR"}
                          </span>
                          {op.kind === "separate" || op.kind === "cut" ? (
                            <span className="flex flex-wrap items-center gap-1">
                              <label className="text-[8px] font-black text-slate-300">{op.kind === "cut" ? "A (fica)" : "QUE SAI"}</label>
                              <input
                                defaultValue={op.def.name}
                                className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-100 outline-none focus:border-amber-400"
                                title="Nome da parte A / que sai (Enter ou sair do campo aplica)"
                                data-testid="iso-pending-name-a"
                                onBlur={(e) => { e.target.value = renamePendingOp(op, "a", e.target.value) || op.def.name; }}
                              />
                              {(op.def.cut || op.def.region) && (<>
                                <label className="text-[8px] font-black text-red-300">B (sai)</label>
                                <input
                                  defaultValue={(op.def.cut ?? op.def.region)!.nameB}
                                  className="min-w-0 flex-1 rounded border border-red-900/70 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-100 outline-none focus:border-red-400"
                                  title="Nome da parte B, o pedaço apartado (Enter ou sair do campo aplica)"
                                  data-testid="iso-pending-name-b"
                                  onBlur={(e) => { e.target.value = renamePendingOp(op, "b", e.target.value) || (op.def.cut ?? op.def.region)!.nameB; }}
                                />
                              </>)}
                              {op.def.restName && (<>
                                <label className="text-[8px] font-black text-slate-300">QUE FICA</label>
                                <input
                                  defaultValue={op.def.restName}
                                  className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-100 outline-none focus:border-amber-400"
                                  title="Nome do objeto restante, o que fica (Enter ou sair do campo aplica)"
                                  data-testid="iso-pending-name-rest"
                                  onBlur={(e) => { e.target.value = renamePendingOp(op, "rest", e.target.value) || op.def.restName!; }}
                                />
                              </>)}
                            </span>
                          ) : (
                            <span className="font-mono text-slate-200">{op.kind === "rename" ? `${op.oldName} → ${op.renamedTo ?? op.def.name}` : op.def.name}</span>
                          )}
                        </div>
                      ))}
                    </div>
                  </>
                )}
                {separations.length > 0 && (
                  <>
                    <div className="mb-1 text-[9px] font-bold tracking-widest text-slate-400">JÁ SALVO — renomear partes</div>
                    <div className="space-y-1">
                      {separations.map((d) => (
                        <div key={`${d.id}-${d.name}-${d.cut?.nameB ?? d.region?.nameB ?? ""}-${d.restName ?? ""}`} className="rounded border border-slate-800 bg-slate-900/60 px-2 py-1 text-[10px]">
                          <span className="flex flex-wrap items-center gap-1">
                            <label className="text-[8px] font-black text-slate-300">{d.cut || d.region ? "A" : d.renameOnly ? "NÓ" : "QUE SAI"}</label>
                            <input
                              defaultValue={d.name}
                              className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-100 outline-none focus:border-amber-400"
                              title="Renomear esta parte (Enter ou sair do campo; pendente até SALVAR, persiste ao recarregar)"
                              data-testid="iso-saved-name-a"
                              onBlur={(e) => { stageRename(d, e.target.value, "a"); e.target.value = d.name; }}
                            />
                            {(d.cut || d.region) && (<>
                              <label className="text-[8px] font-black text-red-300">B</label>
                              <input
                                defaultValue={(d.cut ?? d.region)!.nameB}
                                className="min-w-0 flex-1 rounded border border-red-900/70 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-100 outline-none focus:border-red-400"
                                title="Renomear a parte B, o pedaço apartado (pendente até SALVAR, persiste ao recarregar)"
                                data-testid="iso-saved-name-b"
                                onBlur={(e) => { stageRename(d, e.target.value, "b"); e.target.value = (d.cut ?? d.region)!.nameB; }}
                              />
                            </>)}
                            {d.restName && (<>
                              <label className="text-[8px] font-black text-slate-300">QUE FICA</label>
                              <input
                                defaultValue={d.restName}
                                className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-100 outline-none focus:border-amber-400"
                                title="Renomear o objeto restante, o que fica (pendente até SALVAR, persiste ao recarregar)"
                                data-testid="iso-saved-name-rest"
                                onBlur={(e) => { stageRename(d, e.target.value, "rest"); e.target.value = d.restName!; }}
                              />
                            </>)}
                            {d.renameOnly
                              ? <span className="shrink-0 rounded bg-sky-500/20 px-1 text-[8px] font-bold text-sky-300">renomeado</span>
                              : (
                                <button onClick={() => stageRegroup(d)} className="shrink-0 rounded border border-slate-600 px-1.5 py-0.5 text-[8px] font-bold text-slate-300 hover:border-red-400 hover:text-red-300" title="Desfazer esta separação: os meshes voltam ao pai original (pendente até SALVAR)">
                                  REAGRUPAR
                                </button>
                              )}
                          </span>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
              <div className="shrink-0 border-t border-slate-800 px-3 py-2">
                {isoOps.length > 0 ? (<>
                  <div className="mb-1.5 flex gap-1.5">
                    <button onClick={undoIso} className="flex-1 rounded border border-slate-600 px-2 py-1.5 text-[9px] font-bold text-slate-200 hover:border-amber-400">↩ DESFAZER</button>
                    <button onClick={redoIso} disabled={!isoRedo.length} className="flex-1 rounded border border-slate-600 px-2 py-1.5 text-[9px] font-bold text-slate-200 enabled:hover:border-amber-400 disabled:opacity-40">↪ REFAZER</button>
                    <button
                      onClick={() => { commitIsolation(); setIsoMsg("Salvo. Continue editando ou volte para mostrar tudo."); bumpIso(); }}
                      className="flex-1 rounded border border-emerald-700 bg-emerald-950/40 px-2 py-1.5 text-[9px] font-black text-emerald-300 hover:border-emerald-400"
                      data-testid="iso-save-btn"
                    >SALVAR E CONTINUAR</button>
                  </div>
                  <div className="flex gap-1.5">
                    <button onClick={() => exitIsolation(true)} className="flex-1 rounded bg-emerald-600 px-2 py-2 text-[10px] font-black tracking-widest text-white hover:bg-emerald-500" data-testid="iso-save-back-btn">✓ SALVAR E MOSTRAR TUDO</button>
                    <button onClick={() => exitIsolation(false)} className="rounded border border-slate-600 px-2 py-2 text-[9px] font-bold text-slate-300 hover:border-red-400 hover:text-red-300" title="Descarta o pendente e mostra tudo como estava">DESCARTAR</button>
                  </div>
                </>) : (
                  <button onClick={() => exitIsolation(false)} className="w-full rounded bg-amber-500 px-2 py-2 text-[10px] font-black tracking-widest text-slate-950 hover:bg-amber-400" data-testid="iso-back-btn">← VOLTAR · MOSTRAR TUDO</button>
                )}
              </div>
            </div>
          )}

          {/* toolbar de visualização (topo do viewport) */}
          <div className="pointer-events-none absolute left-2 right-2 top-2 z-10 flex flex-wrap items-center gap-1.5 text-[9px] [&>*]:pointer-events-auto">
            {(
              [
                ["persp", "PERSP"], ["front", "FRENTE"], ["rear", "TRÁS"], ["right", "DIR."], ["left", "ESQ."], ["top", "TOPO"],
              ] as [ViewPreset, string][]
            ).map(([p, l]) => (
              <button key={p} onClick={() => frame(p)} className="rounded border border-slate-700 bg-slate-950/85 px-2 py-1 font-bold text-slate-300 backdrop-blur hover:border-amber-400" title={`Vista ${l}`}>
                <Camera size={9} className="mr-1 inline" />
                {l}
              </button>
            ))}
            <button
              onClick={() => { setOrtho(false); ensureEyeEstimate(); setCockpitView((v) => !v); }}
              className={`rounded border px-2 py-1 font-bold backdrop-blur ${cockpitView ? "border-yellow-300 bg-yellow-500/25 text-yellow-100" : "border-cyan-800 bg-slate-950/85 text-cyan-300 hover:border-cyan-400"}`}
              title="Vista da câmera do cockpit: exatamente o que o piloto vê (posição X/Y/Z ajustável no LABORATÓRIO, com prévia em tempo real vendo os painéis). Clique de novo ou numa vista orbital para sair."
              data-testid="cockpit-view-btn"
            >
              <Eye size={9} className="mr-1 inline" />
              COCKPIT
            </button>
            <button onClick={() => { setCockpitView(false); setOrtho((v) => !v); }} className={`rounded border px-2 py-1 font-bold backdrop-blur ${ortho ? "border-sky-400 bg-sky-500/20 text-sky-200" : "border-slate-700 bg-slate-950/85 text-slate-300"}`} title="Alternar perspectiva ⇄ ortográfica">
              ORTO
            </button>
            <div className="mx-1 h-4 w-px bg-slate-700" />
            {(["original", "wireframe", "normals", "neutral", "texture"] as DisplayMode[]).map((d) => (
              <button key={d} onClick={() => setDisplay(d)} className={`rounded border px-2 py-1 font-bold uppercase backdrop-blur ${display === d ? "border-emerald-400 bg-emerald-500/20 text-emerald-200" : "border-slate-700 bg-slate-950/85 text-slate-400"}`}>
                {d === "original" ? "MATERIAL" : d === "texture" ? "TEXTURA" : d}
              </button>
            ))}
            <div className="mx-1 h-4 w-px bg-slate-700" />
            <label className={`flex cursor-pointer items-center gap-1.5 rounded border px-2 py-1 font-bold backdrop-blur ${identifyOn ? "border-yellow-300 bg-yellow-500/25 text-yellow-100" : "border-slate-700 bg-slate-950/85 text-slate-300 hover:border-cyan-400"}`}
              title="Modo raio X: com a caixinha marcada, passar o mouse sobre o modelo destaca o mesh e mostra o nome do nó embaixo. Desmarcada, nenhum destaque nem legenda.">
              <input type="checkbox" checked={identifyOn} onChange={(e) => setIdentifyOn(e.target.checked)} className="accent-yellow-400" />
              MODO RAIO X
            </label>
            <button
              onClick={() => setTestLights((v) => !v)}
              className={`rounded border px-2 py-1 font-bold backdrop-blur ${testLights ? "border-amber-300 bg-amber-500/25 text-amber-100" : "border-slate-700 bg-slate-950/85 text-slate-300 hover:border-amber-400"}`}
              title="Testar as luzes como no voo, sem sair da área 3D (o mesmo botão do laboratório): escurece o ambiente, pisca beacon/strobe e mostra o feixe"
              data-testid="test-lights-3d-btn"
            >
              {testLights ? "■ DESLIGAR TESTE DE LUZES" : "💡 TESTAR LUZES"}
            </button>
            {selNode && !isolation && (
              <button onClick={enterIsolation} className="rounded border border-amber-500 bg-amber-500/20 px-2 py-1 font-bold text-amber-200 backdrop-blur hover:bg-amber-500/35" title={`Isolar "${selNode.name}" numa visualização só dele para separar um mesh/elemento num nó novo nomeado`}>
                ISOLAR OBJETO
              </button>
            )}
            <button onClick={() => setBg(bg === "dark" ? "light" : bg === "light" ? "grid" : "dark")} className="rounded border border-slate-700 bg-slate-950/85 px-2 py-1 font-bold text-slate-300 backdrop-blur hover:border-amber-400" title="Fundo">
              <Grid3x3 size={9} className="mr-1 inline" />
              {bg.toUpperCase()}
            </button>
            <label className="flex items-center gap-1 rounded border border-slate-700 bg-slate-950/85 px-2 py-1 text-slate-300 backdrop-blur" title="Intensidade ambiente">
              <Lightbulb size={9} />
              <input type="range" min={0} max={2} step={0.05} value={ambient} onChange={(e) => setAmbient(Number(e.target.value))} className="w-14 accent-amber-400" />
            </label>
            <label className="flex items-center gap-1 rounded border border-slate-700 bg-slate-950/85 px-2 py-1 text-slate-300 backdrop-blur" title="Luz direcional">
              <SunMedium size={9} />
              <input type="range" min={0} max={4} step={0.1} value={keyI} onChange={(e) => setKeyI(Number(e.target.value))} className="w-14 accent-amber-400" />
            </label>
            <button onClick={() => setShadows((v) => !v)} className={`rounded border px-2 py-1 font-bold backdrop-blur ${shadows ? "border-emerald-400 bg-emerald-500/15 text-emerald-300" : "border-slate-700 bg-slate-950/85 text-slate-500"}`} title="Sombras">
              SOMBRAS
            </button>
            <button onClick={() => setEnvOn((v) => !v)} className={`rounded border px-2 py-1 font-bold backdrop-blur ${envOn ? "border-sky-400 bg-sky-500/15 text-sky-300" : "border-slate-700 bg-slate-950/85 text-slate-500"}`} title="Ambiente estúdio (HDRI procedural) — para PBR">
              HDRI
            </button>
            <button onClick={() => hdrInputRef.current?.click()} className="rounded border border-slate-700 bg-slate-950/85 px-2 py-1 font-bold text-slate-300 backdrop-blur hover:border-sky-400" title="Carregar um .hdr próprio como ambiente">
              .HDR
            </button>
            <div className="flex items-center gap-1 rounded border border-slate-700 bg-slate-950/85 px-2 py-1 text-slate-300 backdrop-blur" title="Calibração da escala de visualização (não altera o arquivo)">
              <Gauge size={9} />
              <input type="range" min={0.01} max={10} step={0.01} value={Math.min(10, Math.max(0.01, calib))} onChange={(e) => setCalib(Number(e.target.value))} className="w-16 accent-amber-400" />
              <span className="font-mono text-[8px] text-amber-300">×{fmt(calib, 2)}</span>
            </div>
            <RotationControl orientation={orientation} onChange={onOrientationChange} />
          </div>

          {/* avisos */}
          {warnings.length > 0 && !isolation && (
            <div className="pointer-events-none absolute bottom-2 right-2 z-10 max-w-[300px] rounded border border-amber-600/60 bg-amber-950/80 px-3 py-2 text-[9px] leading-4 text-amber-200 backdrop-blur">
              {warnings.map((w, i) => <div key={i}>⚠ {w}</div>)}
            </div>
          )}

          {/* overlay de carregamento */}
          {loading && (
            <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-slate-950/85">
              <div className="radar-loader mb-4 h-14 w-14 rounded-full border-2 border-amber-400/40" />
              <div className="font-display text-sm font-bold tracking-[0.25em] text-amber-300">CARREGANDO…</div>
              <div className="mt-2 h-1.5 w-64 overflow-hidden rounded bg-slate-800">
                <div className="h-full bg-gradient-to-r from-amber-500 to-orange-400 transition-all" style={{ width: `${loadPct}%` }} />
              </div>
              <div className="mt-1.5 font-mono text-[10px] text-slate-400">{loadStage || "preparando…"}</div>
            </div>
          )}

          {/* erro */}
          {error && !loading && (
            <div className="absolute inset-0 z-20 flex items-center justify-center bg-slate-950/90 p-8">
              <div className="max-w-md rounded-lg border border-red-800 bg-slate-900 p-5">
                <AlertTriangle className="mx-auto text-red-400" size={32} />
                <div className="mt-3 text-center text-sm font-bold text-red-300">Falha na importação</div>
                <div className="mt-2 max-h-40 overflow-y-auto break-words text-center font-mono text-[10px] leading-4 text-slate-400">{error}</div>
                <div className="mt-3 flex justify-center gap-2">
                  <button onClick={() => fileInputRef.current?.click()} className="rounded bg-red-700 px-3 py-1.5 text-[10px] font-bold text-white hover:bg-red-600">TENTAR OUTRO ARQUIVO</button>
                  {mode === "registry" && (
                    <button onClick={() => void loadRegistry()} className="rounded bg-slate-800 px-3 py-1.5 text-[10px] font-bold text-slate-200 hover:bg-slate-700">TENTAR NOVAMENTE</button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* drop zone / vazio */}
          {!loading && !error && mode === "local" && !localName && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-6">
              <div className="max-w-sm rounded-xl border-2 border-dashed border-slate-600 bg-slate-950/80 p-8 text-center backdrop-blur">
                <Upload size={30} className="mx-auto text-amber-400" />
                <div className="mt-2 font-display text-sm font-bold tracking-widest text-slate-200">ARRASTE O GLB AQUI</div>
                <p className="mt-2 text-[11px] leading-4 text-slate-400">
                  ou use <b className="text-amber-300">IMPORTAR AERONAVE</b>. Nada é enviado ao servidor — a leitura é feita no dispositivo.
                  Para <code className="text-sky-300">.gltf</code>, selecione junto os arquivos <code className="text-sky-300">.bin</code> e texturas.
                </p>
              </div>
            </div>
          )}
          {assetAvailable === false && mode === "registry" && !loading && (
            <div className="pointer-events-none absolute left-3 top-14 z-10 max-w-xs rounded-md border border-amber-600/60 bg-amber-950/70 px-3 py-2 text-[10px] leading-4 text-amber-200 backdrop-blur">
              <b>GLB não disponível no servidor.</b> Fallback procedural ativo — use IMPORTAR para carregar o arquivo local.
            </div>
          )}
        </div>

        {/* divisória display/painel: arrastar (mouse/toque), setas do teclado, duplo clique restaura */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Largura do painel lateral"
          aria-valuenow={panelW}
          tabIndex={0}
          data-testid="inspector-divider"
          title="Arraste para ajustar a largura do painel (duplo clique restaura)"
          className="group z-20 flex w-[7px] shrink-0 cursor-col-resize touch-none items-center justify-center bg-slate-900 outline-none hover:bg-amber-500/30 focus:bg-amber-500/30"
          onDoubleClick={() => {
            setPanelW(PANEL_DEFAULT_W);
            try { localStorage.setItem(PANEL_WIDTH_KEY, String(PANEL_DEFAULT_W)); } catch { /* noop */ }
          }}
          onKeyDown={(ev) => {
            if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
            ev.preventDefault();
            const next = clampPanelWidth(panelW + (ev.key === "ArrowLeft" ? 16 : -16), window.innerWidth);
            setPanelW(next);
            try { localStorage.setItem(PANEL_WIDTH_KEY, String(next)); } catch { /* noop */ }
          }}
          onPointerDown={(ev) => {
            ev.preventDefault();
            const startX = ev.clientX;
            const startW = panelW;
            const move = (mv: PointerEvent) => setPanelW(clampPanelWidth(startW - (mv.clientX - startX), window.innerWidth));
            const up = (uv: PointerEvent) => {
              window.removeEventListener("pointermove", move);
              window.removeEventListener("pointerup", up);
              const next = clampPanelWidth(startW - (uv.clientX - startX), window.innerWidth);
              setPanelW(next);
              try { localStorage.setItem(PANEL_WIDTH_KEY, String(next)); } catch { /* noop */ }
            };
            window.addEventListener("pointermove", move);
            window.addEventListener("pointerup", up);
          }}
        >
          <GripVertical size={12} className="text-slate-600 group-hover:text-amber-300" />
        </div>

        {/* ------- painel lateral ------- */}
        <div
          className="flex max-w-[55vw] shrink-0 flex-col border-l border-slate-800 bg-slate-950/95 md:max-w-[72vw]"
          style={{ width: panelW }}
        >
          {/* barrinha fina de ações globais: uma linha só, botões pequenininhos,
              para a área de edição/rolagem ficar com todo o espaço abaixo */}
          <div
            ref={actionBarRef}
            title="Arraste para o lado para ver todos os botões"
            className="flex shrink-0 cursor-grab items-center gap-1 overflow-x-auto border-b border-slate-800 px-2 py-1 [scrollbar-width:none] active:cursor-grabbing [&::-webkit-scrollbar]:hidden"
            onPointerDown={(e) => {
              if (e.pointerType !== "mouse" || e.button !== 0) return; // toque/rodinha: rolagem nativa
              actionDragRef.current = { startX: e.clientX, startScroll: actionBarRef.current?.scrollLeft ?? 0, moved: false };
            }}
            onPointerMove={(e) => {
              const d = actionDragRef.current;
              if (!d || !actionBarRef.current) return;
              const dx = e.clientX - d.startX;
              if (Math.abs(dx) > 4) d.moved = true;
              if (d.moved) actionBarRef.current.scrollLeft = d.startScroll - dx;
            }}
            onPointerUp={() => { /* mantém moved p/ suprimir o clique; se soltou fora, limpa logo depois */ window.setTimeout(() => { actionDragRef.current = null; }, 80); }}
            onPointerLeave={() => { if (actionDragRef.current && !actionDragRef.current.moved) actionDragRef.current = null; }}
            onClickCapture={(e) => {
              if (actionDragRef.current?.moved) { e.preventDefault(); e.stopPropagation(); }
              actionDragRef.current = null;
            }}
          >
            <button onClick={rerunDiscovery} className="flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 text-[8px] font-bold bg-emerald-700 text-white hover:bg-emerald-600" title="Re-analisar o modelo"><RefreshCw size={9} /> RE-ANALISAR</button>
            <button onClick={exportJson} className="flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 text-[8px] font-bold bg-sky-700 text-white hover:bg-sky-600" title="Exportar análise em JSON"><Download size={9} /> EXPORTAR</button>
            <button onClick={exportConfig} className="flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 text-[8px] font-bold bg-violet-700 text-white hover:bg-violet-600" title="Salvar a configuração (articulações, luzes, parâmetros) em arquivo">SALVAR CONFIG</button>
            <button onClick={() => configInputRef.current?.click()} className="flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 text-[8px] font-bold bg-violet-900 text-violet-200 hover:bg-violet-800" title="Ler uma configuração do disco e aplicar no GLB atual">LER CONFIG</button>
            <button onClick={() => void exportGlbWithConfig()} className="flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 text-[8px] font-bold bg-fuchsia-800 text-fuchsia-100 hover:bg-fuchsia-700" title="Exportar o GLB junto com a configuração">GLB+CONFIG</button>
            <button
              onClick={() => { if (groundModel()) setConfigMsg("Aeronave pousada no plano da grid (roda/ponto mais baixo encostado no plano)."); }}
              className="flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 text-[8px] font-bold bg-emerald-800 font-black tracking-wide text-emerald-100 hover:bg-emerald-700"
              title="Encosta a aeronave no plano da grid: a roda do trem de pouso fica certinha sobre o plano"
            >
              POUSAR NO PLANO
            </button>
            <button onClick={() => setMeasureOpen((v) => !v)} className={`flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 text-[8px] font-bold border ${measureOpen ? "border-amber-400 bg-amber-500/15 text-amber-200" : "border-slate-700 text-slate-300 hover:border-amber-400"}`} title="Escalar o modelo por uma medida real (altura, comprimento ou envergadura)">
              MEDIDA REAL {measureOpen ? "▾" : "▸"}
            </button>
          </div>

          {/* medida real: expansível, fechado por padrão — não rouba altura da edição */}
          {measureOpen && (
            <div className="shrink-0 border-b border-slate-800 bg-slate-900/40 px-3 py-2">
              <div className="flex items-center gap-2">
              {stats && (
                <span className="font-mono text-[9px] leading-3 text-slate-400">
                  altura {fmt(stats.size[1] * calib, 2)} m · comprimento {fmt(stats.size[2] * calib, 2)} m · envergadura {fmt(stats.size[0] * calib, 2)} m
                </span>
              )}
              </div>
            <div className="mt-1.5 grid grid-cols-3 gap-1.5">
              {([["height", "ALTURA real (m)"], ["length", "COMPRIM. real (m)"], ["span", "ENVERG. real (m)"]] as [MeasureAxis, string][]).map(([axis, label]) => (
                <label key={axis} className="block">
                  <span className="mb-0.5 block text-[8px] font-bold tracking-wider text-slate-500">{label}</span>
                  <span className="flex gap-1">
                    <input
                      type="number" min={0} step={0.1} value={measure[axis]} placeholder={stats ? fmt(stats.size[MEASURE_AXIS_INDEX[axis]] * calib, 2) : ""}
                      onChange={(e) => setMeasure((m) => ({ ...m, [axis]: e.target.value }))}
                      onKeyDown={(e) => { if (e.key === "Enter") applyMeasure(axis); }}
                      className="w-full min-w-0 rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-[10px] text-slate-200 outline-none focus:border-amber-400"
                    />
                    <button onClick={() => applyMeasure(axis)} className="shrink-0 rounded border border-amber-700 bg-amber-950/50 px-1.5 text-[9px] font-bold text-amber-300 hover:border-amber-400" title="Escalar o modelo proporcionalmente para esta medida real">OK</button>
                  </span>
                </label>
              ))}
            </div>
              <p className="mt-1 text-[8px] leading-3 text-slate-500">Informe UMA medida real (ex.: altura do chão ao topo do leme) e o modelo escala proporcional ao mundo, já pousado no plano. A escala entra na configuração salva (catálogo e SALVAR CONFIG); luzes e articulações acompanham, pois são relativas ao modelo.</p>
            </div>
          )}

          {/* abas */}
          <div className="flex shrink-0 border-b border-slate-800 text-[9px] font-bold tracking-widest">
            {(
              [
                ["hier", "HIERARQUIA"], ["mats", `MATERIAIS (${matInfo.length})`],
                ["anims", `CLIPS (${clips.length})`], ["lab", `LABORATÓRIO (${lab.length})`], ["cat", "CATÁLOGO"], ["hist", "HISTÓRICO"],
              ] as ["hier" | "mats" | "anims" | "lab" | "cat" | "hist", string][]
            ).map(([k, l]) => (
              <button key={k} onClick={() => { setTab(k); if (k === "lab") ensureEyeEstimate(); }} className={`flex-1 py-1.5 transition ${tab === k ? "bg-slate-800 text-amber-300" : "text-slate-500 hover:text-slate-300"}`}>{l}</button>
            ))}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-2.5 [scrollbar-gutter:stable]">
            {configMsg && (
              <div className="mb-2 rounded border border-violet-800/60 bg-violet-950/50 px-2.5 py-1.5 text-[9px] leading-4 text-violet-200">
                {configMsg}
                <button className="ml-2 font-bold text-violet-400" onClick={() => setConfigMsg(null)}>×</button>
              </div>
            )}
            {tab === "hier" && (
              <>
                {selNode && tf && (
                  <div className="mb-2 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 font-mono text-[9px] leading-4 text-amber-200">
                    <div className="flex items-center justify-between">
                      <b className="truncate">{selNode.name}</b>
                      <span>{selNode.kind}</span>
                    </div>
                    <div className="text-amber-300/80">pos {tf.pos.join(", ")} · rot {tf.rot.join(", ")}° · scale {tf.scl.join(", ")}</div>
                    {!isolation && (
                      <button
                        onClick={enterIsolation}
                        className="mt-1.5 w-full rounded bg-amber-500 px-2 py-1.5 text-[10px] font-black tracking-widest text-slate-950 transition hover:bg-amber-400"
                        title="Abre uma visualização 3D só deste objeto, isolado do resto, para separar um mesh/elemento dele num nó novo nomeado"
                        data-testid="isolate-object-btn"
                      >
                        ISOLAR OBJETO (separar elemento)
                      </button>
                    )}
                    {selectedObj && separationIdOf(selectedObj) && (
                      <div className="mt-1 text-emerald-300">✓ nó criado por separação — calibre/articule no LABORATÓRIO; renomear/reagrupar na vista isolada.</div>
                    )}
                  </div>
                )}
                {separations.length > 0 && !isolation && (
                  <div className="mb-2 rounded border border-emerald-800/60 bg-emerald-950/30 px-2 py-1.5 text-[9px] leading-4 text-emerald-200">
                    Elementos separados neste modelo: {separations.map((d) => [d.name, d.cut?.nameB ?? d.region?.nameB, d.restName].filter(Boolean).join(" + ")).join(" · ")}
                  </div>
                )}
                <div className="rounded border border-slate-800 bg-slate-900/40 p-1">
                  {tree.length ? tree.map((n) => renderTree(n)) : <div className="p-2 text-[9px] text-slate-500">Nada carregado.</div>}
                  {tree.length > 0 && <div className="px-1 pb-0.5 pt-1 text-[8px] text-slate-500">Renomear: selecione o nó e clique de novo no nome (igual arquivo no Windows) — a caixinha abre preenchida, cursor no fim; clicar fora ou Enter salva se mudou, Esc cancela. Ctrl+Z desfaz.</div>}
                </div>
                <div className="mt-3 text-[10px] font-bold tracking-widest text-slate-400">GEOMETRIA</div>
                <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 rounded border border-slate-800 bg-slate-900/40 p-2 font-mono text-[9px] text-slate-300">
                  <span>malhas: <b>{stats ? fmt(stats.meshes) : "—"}</b></span>
                  <span>vértices: <b>{stats ? fmt(stats.vertices) : "—"}</b></span>
                  <span>triângulos: <b>{stats ? fmt(stats.triangles) : "—"}</b></span>
                  <span>materiais: <b>{stats ? fmt(stats.materials) : "—"}</b></span>
                  <span>skinned: <b>{stats ? fmt(stats.skinned) : "—"}</b></span>
                  <span>bones: <b>{stats ? fmt(stats.bones) : "—"}</b></span>
                </div>
                {stats && (
                  <div className="mt-1.5 rounded border border-slate-800 bg-slate-900/40 p-2 text-[9px] text-slate-400">
                    Eixos: X largura · Y vertical · Z proa-popa — {unitNote}. Calibração ×{fmt(calib, 2)} afeta apenas a visualização.
                  </div>
                )}
                <div className="mt-3 text-[10px] font-bold tracking-widest text-slate-400">COMPONENTES DETECTADOS</div>
                <div className="mt-1 space-y-1">
                  {channels.length === 0 && <div className="rounded border border-slate-800 bg-slate-900/50 p-2 text-[9px] leading-4 text-slate-500">Nenhum componente identificado por alias. Os nomes de nós importados podem exigir dicionário próprio (PRD futuro).</div>}
                  {channels.map((c) => (
                    <button key={c.channel} onClick={() => setSelectedChannel(c.channel)} className={`w-full rounded-md border px-2 py-1.5 text-left text-[10px] ${selectedChannel === c.channel ? "border-sky-400/80 bg-sky-500/15" : "border-slate-800 bg-slate-900/60 hover:border-slate-600"}`}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-200">{c.channel}</span>
                        <span className={`rounded px-1.5 py-0.5 font-mono text-[8px] font-bold ${STATUS_COLOR[c.status]}`}>{c.status} · {c.confidence.toFixed(2)}</span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[9px] text-slate-500">nó: {c.node ?? "—"} · {c.source}</div>
                    </button>
                  ))}
                </div>
              </>
            )}

            {tab === "mats" && (
              <div className="space-y-2">
                {matInfo.length === 0 && <div className="rounded border border-slate-800 bg-slate-900/50 p-3 text-[10px] text-slate-500">Nenhum material encontrado.</div>}
                {matInfo.map((m, i) => (
                  <div key={i} className="rounded border border-slate-800 bg-slate-900/50 p-2">
                    <div className="flex items-center gap-2">
                      <span className="h-4 w-4 shrink-0 rounded border border-slate-600" style={{ background: m.color }} />
                      <span className="min-w-0 flex-1 truncate font-display text-[11px] font-bold text-slate-100">{m.name}</span>
                      <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[8px] text-sky-300">{m.type.replace("Material", "")}</span>
                    </div>
                    <div className="mt-1 font-mono text-[9px] text-slate-400">
                      metalness <b className="text-slate-200">{m.metal === null ? "—" : fmt(m.metal, 2)}</b> · roughness <b className="text-slate-200">{m.rough === null ? "—" : fmt(m.rough, 2)}</b>
                      {m.transparent && <> · <span className="text-sky-300">alpha {fmt(m.opacity, 2)}</span></>}
                    </div>
                    {m.slots.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {m.slots.map((s, j) => (
                          <span key={j} className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[8px] text-slate-300">{s.slot}: {s.size}</span>
                        ))}
                      </div>
                    )}
                    {m.slots.length === 0 && <div className="mt-0.5 text-[8px] text-slate-600">sem texturas (fatores PBR puros)</div>}
                    <div className="mt-1.5 space-y-1 border-t border-slate-800 pt-1.5">
                      {([["roughness", "rugosidade (roughness)", m.rough], ["metalness", "metalness", m.metal], ["opacity", "alpha (opacidade)", m.opacity]] as const).map(([key, label, base]) => base === null ? null : (
                        <label key={key} className="flex items-center gap-1.5 font-mono text-[8px] text-slate-400">
                          <span className="w-28 shrink-0">{label}</span>
                          <input
                            type="range" min={0} max={1} step={0.01}
                            value={matOverrides[m.name]?.[key] ?? base}
                            onChange={(e) => setMatOverrides((o) => ({ ...o, [m.name]: { ...o[m.name], [key]: Number(e.target.value) } }))}
                            className="min-w-0 flex-1 accent-sky-500"
                          />
                          <input
                            type="number" min={0} max={1} step={0.01}
                            value={+(matOverrides[m.name]?.[key] ?? base).toFixed(2)}
                            onChange={(e) => setMatOverrides((o) => ({ ...o, [m.name]: { ...o[m.name], [key]: Math.max(0, Math.min(1, Number(e.target.value) || 0)) } }))}
                            className="w-14 shrink-0 rounded border border-slate-700 bg-slate-950 px-1 py-0.5 text-[9px] text-slate-200"
                          />
                        </label>
                      ))}
                      {matOverrides[m.name] && (
                        <button onClick={() => setMatOverrides((o) => { const n = { ...o }; delete n[m.name]; return n; })} className="text-[8px] font-bold text-amber-300">
                          ↩ voltar aos valores do GLB
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                <button onClick={() => setDisplay(display === "texture" ? "original" : "texture")} className={`flex w-full items-center justify-center gap-1.5 rounded border px-2 py-1.5 text-[10px] font-bold ${display === "texture" ? "border-emerald-400/70 bg-emerald-500/15 text-emerald-300" : "border-slate-700 text-slate-400"}`}>
                  <Film size={11} /> MODO TEXTURA {display === "texture" ? "ATIVO" : "— ver texturas no 3D"}
                </button>
              </div>
            )}

            {tab === "anims" && (
              <div className="space-y-1.5">
                {clips.length === 0 && <div className="rounded border border-slate-800 bg-slate-900/50 p-3 text-[10px] leading-4 text-slate-500">Nenhuma AnimationClip no modelo. Animações de trem/hélices podem vir associadas a nós por nome — use RE-ANALISAR.</div>}
                {clips.map((c, i) => (
                  <button
                    key={i}
                    onClick={() => {
                      setClipIdx(i);
                      playClip(i);
                    }}
                    className={`flex w-full items-center justify-between rounded border px-2 py-1.5 text-left text-[10px] font-mono ${clipIdx === i ? "border-emerald-400/70 bg-emerald-500/10 text-emerald-200" : "border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-600"}`}
                  >
                    <span className="truncate">▶ {c.name}</span>
                    <span className="shrink-0 text-slate-500">{fmt(c.duration, 1)}s</span>
                  </button>
                ))}
                {clips.length > 0 && (
                  <div className="flex items-center gap-2 pt-1">
                    <button onClick={stopClip} className="flex items-center gap-1 rounded bg-slate-800 px-2 py-1 text-[9px] font-bold text-slate-300"><Square size={9} /> PARAR</button>
                    <label className="flex flex-1 items-center gap-1.5 font-mono text-[9px] text-slate-400">
                      velocidade
                      <input type="range" min={0.1} max={2} step={0.1} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} className="flex-1 accent-emerald-500" />
                      ×{fmt(speed, 1)}
                    </label>
                  </div>
                )}
              </div>
            )}

            {tab === "hist" && (
              <div data-testid="inspector-history">
                <div className="mb-2 flex items-center gap-1.5">
                  <button
                    onClick={() => { const t = histEntries[histPointer + 1]; if (t) void restoreHistoryEntry(t, histPointer + 2); }}
                    disabled={histBusy || histPointer + 1 >= histEntries.length}
                    className="flex-1 rounded border border-slate-600 px-2 py-1.5 text-[9px] font-bold text-slate-200 transition enabled:hover:border-amber-400 disabled:opacity-40"
                    title="Voltar ao ponto anterior do histórico (mesmo depois de salvar; nada é apagado)"
                  >↩ DESFAZER</button>
                  <button
                    onClick={() => { const t = histEntries[histPointer - 1]; if (t) void restoreHistoryEntry(t, histPointer); }}
                    disabled={histBusy || histPointer <= 0}
                    className="flex-1 rounded border border-slate-600 px-2 py-1.5 text-[9px] font-bold text-slate-200 transition enabled:hover:border-amber-400 disabled:opacity-40"
                    title="Refazer: avançar de novo no histórico"
                  >↪ REFAZER</button>
                </div>
                <p className="mb-2 text-[8px] leading-3 text-slate-500">
                  Todas as alterações deste modelo (separar/cortar/renomear, poses e keyframes, câmera do cockpit, luzes, escala…),
                  gravadas no banco por data/hora. Restaurar qualquer ponto cria uma nova entrada — o histórico nunca é apagado.
                  Depois de restaurar, salve na aba CATÁLOGO para valer no voo (lá também dá para voltar à versão anterior do GLB).
                </p>
                {histMsg && <div className="mb-2 rounded border border-emerald-700/60 bg-emerald-950/40 px-2 py-1.5 text-[9px] leading-4 text-emerald-200">{histMsg}</div>}
                {!histEntries.length && <p className="text-[9px] text-slate-500">Nenhuma alteração registrada ainda para este modelo — mexa em qualquer coisa e ela entra aqui.</p>}
                {groupHistoryByDay(histEntries).map((g) => (
                  <div key={g.day} className="mb-2">
                    <div className="mb-1 font-mono text-[9px] font-bold uppercase tracking-widest text-amber-300/90">{g.label}</div>
                    <div className="space-y-1">
                      {g.entries.map((e) => {
                        const idx = histEntries.indexOf(e);
                        return (
                          <div key={`${e.id ?? "local"}-${e.createdAt}-${idx}`} className={`flex items-start gap-1.5 rounded border px-1.5 py-1 ${idx === histPointer ? "border-amber-500/60 bg-amber-500/10" : "border-slate-800 bg-slate-950/60"}`}>
                            <span className="shrink-0 font-mono text-[9px] text-slate-400">
                              {new Date(e.createdAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                            </span>
                            <span className="min-w-0 flex-1 text-[9px] leading-3.5 text-slate-200">
                              {e.description}
                              {e.source === "local" && <span className="ml-1 rounded bg-slate-700/60 px-1 text-[8px] font-bold text-slate-300">local</span>}
                              {idx === histPointer && <span className="ml-1 rounded bg-amber-500/25 px-1 text-[8px] font-bold text-amber-200">atual</span>}
                            </span>
                            <button
                              onClick={() => void restoreHistoryEntry(e, idx + 1)}
                              disabled={histBusy}
                              className="shrink-0 rounded border border-sky-700 px-1.5 py-0.5 text-[8px] font-bold text-sky-300 transition enabled:hover:border-sky-400 disabled:opacity-40"
                              title="Restaurar a configuração exatamente como estava neste ponto (cria nova entrada no histórico)"
                            >RESTAURAR</button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {tab === "cat" && (
              <CatalogPanel
                initialAircraftId={selectedId}
                getRoot={() => (mode === "local" ? engineRef.current?.model ?? null : null)}
                getLab={() => {
                  const e = engineRef.current;
                  if (!e?.art) return null;
                  return e.art.serialize(labSessionId || labSessionIdFromMode(), localName ?? "Importado", { idx: clipIdx, speed, loop: clipLoop }, labPreset, vehicleType, separationsRef.current);
                }}
                getSourceFiles={() => (mode === "local" ? sourceFilesRef.current : null)}
                packGltf={packGltf}
                captureThumbnail={captureThumbnail}
                modelName={mode === "local" ? localName : null}
                scale={baseScale * calib}
                calibFactor={calib}
                stats={stats}
                clips={clips.map((c) => c.name)}
                materials={matInfo.map((m) => m.name)}
                lights={lights}
                exhausts={exhausts}
                cockpit={mode === "local" || dbSource === "imported" ? cockpit : undefined}
                materialOverrides={Object.entries(matOverrides).map(([name, v]) => ({ name, texture: null, ...v }))}
                labDefs={lab}
                labPreset={labPreset}
                importedConfig={importedConfig}
                orientation={orientation}
                onOrientationChange={onOrientationChange}
                onCatalogChanged={() => void refreshDbCatalog()}
              />
            )}

            {tab === "lab" && (
              <>
                {labMsg && (
                  <div className="mb-2 rounded border border-emerald-700/60 bg-emerald-950/40 px-2 py-1.5 text-[9px] leading-4 text-emerald-200">{labMsg}
                    <button className="ml-2 font-bold text-emerald-400" onClick={() => setLabMsg(null)}>×</button>
                  </div>
                )}
                <section id="insp-cockpit-camera" className={`mb-2 rounded-lg border bg-slate-900/40 p-2.5 transition ${picked?.kind === "cockpit" ? "border-cyan-300 ring-2 ring-cyan-400/60" : "border-cyan-900/60"}`} data-testid="cockpit-camera-section">
                  <div className="mb-1.5 flex items-center justify-between text-[9px] font-bold tracking-widest text-cyan-300">
                    <span>CÂMERA DO COCKPIT (olho do piloto)</span>
                    <button
                      onClick={() => { setOrtho(false); ensureEyeEstimate(); setCockpitView((v) => !v); }}
                      className={`rounded border px-1.5 py-0.5 text-[8px] font-bold ${cockpitView ? "border-yellow-300 bg-yellow-500/25 text-yellow-100" : "border-cyan-800 text-cyan-300 hover:border-cyan-400"}`}
                      title="Mostrar no display exatamente o que a câmera do cockpit vê, para ajustar X/Y/Z vendo os painéis"
                    >{cockpitView ? "■ SAIR DA VISTA COCKPIT" : "👁 VISTA COCKPIT"}</button>
                  </div>
                  <p className="mb-1.5 text-[8px] leading-3 text-slate-500">
                    Posição da cabeça do piloto nesta aeronave (X lateral · <b>Y altura</b> · Z frente/trás, no referencial do arquivo GLB — marcador ciano no display).
                    {cockpit.eye
                      ? " Posição própria gravada na configuração/catálogo e aplicada no voo (cabeça WASD e variações existentes continuam por cima dela)."
                      : " Sem posição própria: vale a padrão atual do simulador; os valores abaixo são a estimativa inicial — mexer em X/Y/Z grava a posição desta aeronave."}
                    {" "}Use a VISTA COCKPIT e ajuste vendo os painéis, com prévia em tempo real.
                  </p>
                  <div className="grid grid-cols-3 gap-1">
                    {(["X", "Y (altura)", "Z"] as const).map((axis, ai) => (
                      <EyeAxisInput
                        key={axis}
                        axis={axis}
                        value={previewEye ? previewEye[ai] : null}
                        onChange={(v) => {
                          const base: Vec3 = [...(previewEye ?? estimateEye() ?? [0, 0, 0])] as Vec3;
                          base[ai] = Math.max(-COCKPIT_EYE_LIMIT, Math.min(COCKPIT_EYE_LIMIT, v));
                          setCockpit((c) => ({ ...c, eye: base }));
                        }}
                      />
                    ))}
                  </div>
                  {/* direção do olhar: inclinação vertical (cima/baixo) +
                      guinada, com prévia em tempo real na VISTA COCKPIT
                      e na setinha ciano do marcador (pedido do Chris) */}
                  <div className="mt-2 rounded border border-cyan-900/50 bg-slate-950/40 p-2">
                    <div className="mb-1 flex items-center justify-between text-[8px] font-bold tracking-widest text-cyan-300">
                      <span>DIREÇÃO DO OLHAR</span>
                      <button
                        onClick={() => setCockpit((c) => ({ ...c, orientation: { pitch: 0, yaw: 0, roll: 0 } }))}
                        className="rounded border border-slate-700 px-1.5 py-0.5 text-[8px] font-bold text-slate-300 hover:border-cyan-400"
                        title="Voltar a olhar reto para a frente (inclinação e guinada zeradas)"
                      >↩ RETO</button>
                    </div>
                    {([
                      ["INCLINAÇÃO VERTICAL °", "pitch", -60, 60, "para onde a câmera olha: positivo = para cima, negativo = para baixo (ex.: -8° enxerga mais painel/pista)"],
                      ["GUINADA °", "yaw", -90, 90, "direção lateral do olhar: positivo = para a direita, negativo = para a esquerda"],
                    ] as const).map(([label, key, mn, mx, hint]) => (
                      <div key={key} className="mb-1 flex items-center gap-2" title={hint}>
                        <label className="w-32 shrink-0 font-mono text-[8px] text-slate-400" htmlFor={`cockpit-${key}`}>{label}</label>
                        <span className="font-mono text-[8px] text-slate-600">{key === "pitch" ? "baixo" : "esq."}</span>
                        <input
                          id={`cockpit-${key}`}
                          type="range" min={mn} max={mx} step={0.5}
                          value={cockpit.orientation[key]}
                          onChange={(e) => {
                            const v = Math.max(mn, Math.min(mx, Number(e.target.value) || 0));
                            setCockpit((c) => ({ ...c, orientation: { ...c.orientation, [key]: v } }));
                          }}
                          className="min-w-0 flex-1 accent-cyan-400"
                          aria-label={label}
                          data-testid={`cockpit-${key}-range`}
                        />
                        <span className="font-mono text-[8px] text-slate-600">{key === "pitch" ? "cima" : "dir."}</span>
                        <input
                          type="number" min={mn} max={mx} step={0.5}
                          value={cockpit.orientation[key]}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (!Number.isFinite(v)) return;
                            setCockpit((c) => ({ ...c, orientation: { ...c.orientation, [key]: Math.max(mn, Math.min(mx, v)) } }));
                          }}
                          className="w-14 rounded border border-cyan-900 bg-slate-950 px-1 py-0.5 text-[9px] text-cyan-100"
                          aria-label={`${label} (graus)`}
                          data-testid={`cockpit-${key}-input`}
                        />
                      </div>
                    ))}
                    <p className="text-[8px] leading-3 text-slate-500">
                      Prévia em tempo real: ligue a <b className="text-cyan-300">VISTA COCKPIT</b> e arraste a inclinação vendo o painel/pista; fora dela, a setinha ciano do marcador mostra para onde o olhar aponta. Gravado na configuração/catálogo e aplicado no voo.
                    </p>
                  </div>
                  <div className="mt-1.5 flex items-center gap-2">
                    <label className="flex items-center gap-1 font-mono text-[8px] text-slate-500" title="Campo de visão da câmera do cockpit no voo e na prévia (vazio = padrão 74°)">
                      FOV °
                      <input
                        type="number" step={1} min={20} max={120}
                        value={cockpit.fov ?? ""}
                        placeholder="74"
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setCockpit((c) => ({ ...c, fov: e.target.value.trim() && Number.isFinite(v) ? Math.max(20, Math.min(120, v)) : null }));
                        }}
                        className="w-14 rounded border border-cyan-900 bg-slate-950 px-1 py-0.5 text-[9px] text-cyan-100"
                        aria-label="FOV da câmera do cockpit"
                      />
                    </label>
                    {cockpit.eye && (
                      <button
                        onClick={() => { setCockpit((c) => ({ ...c, eye: null })); setEyeEstimate(null); }}
                        className="rounded border border-slate-700 px-1.5 py-0.5 text-[8px] font-bold text-slate-300 hover:border-cyan-400"
                        title="Apagar a posição própria e voltar à posição padrão atual do simulador"
                      >↩ VOLTAR AO PADRÃO</button>
                    )}
                    <span className="font-mono text-[8px] text-slate-500">{cockpit.eye ? "posição própria ✓" : "padrão do simulador"}</span>
                  </div>
                </section>
                <section className="mb-2 rounded-lg border border-slate-800 bg-slate-900/40 p-2.5">
                  <div className="mb-1.5 flex items-center justify-between text-[9px] font-bold tracking-widest text-amber-300">
                    <span>PONTOS DE LUZ ({lights.length})</span>
                    <button
                      onClick={() => setLights((ls) => [...ls, { id: `luz-${Date.now().toString(36)}`, kind: "nav" as LightKind, position: [0, 0, 0], color: "#ffffff", node: null }])}
                      className="rounded border border-amber-700 bg-amber-950/40 px-1.5 py-0.5 text-[8px] text-amber-300 hover:border-amber-400"
                    >+ LUZ</button>
                  </div>
                  <p className="mb-1.5 text-[8px] leading-3 text-slate-500">Onde as luzes procedurais (navegação, beacon, strobe, pouso e luz do cockpit — interna, tecla L no voo, ilumina painel/interior do ponto configurado) se encaixam no GLB. Cada luz tem intensidade própria (0–300%), lente HDR liga/desliga, tamanho do halo (0% = sem halo), tamanho da lente/bolinha (10–400%) e liga/desliga individual — ex.: navegação sem HDR/halo, strobe com tudo; desligue as outras para testar uma de cada vez. A prévia no display 3D é em tempo real: ligar/desligar, HDR, halo e intensidade mudam na hora, sem precisar do TESTAR LUZES (ele escurece o ambiente, pisca beacon/strobe e mostra o feixe). Posição no referencial do arquivo. Use a caixa “prender a um nó do GLB” de cada luz para escolher o nó (tem busca): presa ao nó, a luz acompanha o movimento e a rotação dele (ex.: trem recolhendo) na posição exata ajustada — ajustar X/Y/Z atualiza o offset e NÃO desvincula; só o botão SOLTAR DO NÓ desfaz o vínculo.</p>
                  <button
                    onClick={() => setTestLights((v) => !v)}
                    className={`mb-1.5 w-full rounded border px-2 py-1.5 text-[10px] font-bold ${testLights ? "border-amber-400 bg-amber-500/20 text-amber-200" : "border-slate-700 text-slate-300 hover:border-amber-400"}`}
                  >{testLights ? "■ DESLIGAR TESTE DE LUZES" : "💡 TESTAR LUZES (como no voo)"}</button>
                  {lights.length > 1 && <p className="mb-1.5 text-[8px] leading-3 text-slate-500">Arraste pelo <b className="text-slate-300">handlezinho ⠿</b> para reordenar (duas luzes semelhantes juntas); solte <b className="text-emerald-300">sobre</b> outra para agrupar em árvore. Ordem e agrupamento salvam e entram no histórico.</p>}
                  <div className="space-y-1.5">
                    {pointRows("light", lights).map(({ item: l, index: i, depth, hasChildren }) => (
                      <div key={l.id} id={`insp-light-${i}`} style={{ marginLeft: depth * 16 }} {...pointCardProps("light", l.id)}
                        className={`rounded border bg-slate-950/60 p-1.5 transition ${depth > 0 ? "border-l-2 border-l-emerald-700/70" : ""} ${pointHintCls("light", l.id)} ${dragPoint?.kind === "light" && dragPoint.id === l.id ? "opacity-50" : ""} ${picked?.kind === "light" && picked.index === i ? "border-amber-300 ring-2 ring-amber-400/60" : "border-slate-800"}`}>
                        <div className="flex items-center gap-1">
                          {pointTreeHead("light", l.id, depth, hasChildren, l.parentId, `luz ${l.kind}`)}
                          <input type="color" value={l.color ?? "#ffffff"} onChange={(e) => setLights((ls) => ls.map((x, j) => (j === i ? { ...x, color: e.target.value } : x)))} className="h-5 w-6 shrink-0 cursor-pointer rounded bg-transparent" />
                          <FilterableSelect value={l.kind} onChange={(v) => setLights((ls) => ls.map((x, j) => (j === i ? { ...x, kind: v as LightKind } : x)))} className="rounded border border-slate-700 bg-slate-950 px-1 py-0.5 text-[9px] text-slate-200" ariaLabel="Tipo da luz"
                            options={[
                              { value: "nav", label: "navegação" },
                              { value: "beacon", label: "beacon" },
                              { value: "strobe", label: "strobe" },
                              { value: "landing", label: "pouso" },
                              { value: "taxi", label: "táxi" },
                              { value: "cockpit", label: "luz do cockpit (L)" },
                            ]} />
                          <span className={`min-w-0 flex-1 truncate font-mono text-[8px] ${l.node ? "font-bold text-sky-300" : "text-slate-500"}`}>{offsetLabel(l)}</span>
                          {l.node && (
                            <button
                              onClick={() => { setLights((ls) => ls.map((x, j) => (j === i ? unbindPoint(x, nodeObjOf(x), glbRootNow()) : x))); setLabMsg("Luz solta do nó (posição livre, exatamente onde estava)."); }}
                              className="shrink-0 rounded border border-sky-800 px-1 py-0.5 text-[8px] font-bold text-sky-300 hover:border-sky-400"
                              title="Desfazer o vínculo com o nó (única forma de desvincular; ajustar X/Y/Z mantém o vínculo)"
                            >SOLTAR DO NÓ</button>
                          )}
                          <button onClick={() => setLights((ls) => removeTreeItem(ls, l.id))} title="Remover esta luz (filhos da árvore são promovidos, não somem junto)" className="rounded border border-red-800/70 px-1 py-0.5 text-[8px] font-bold text-red-300">×</button>
                        </div>
                        {nodePicker(l.node, (name, pos, uuid) => { setLights((ls) => ls.map((x, j) => (j === i ? pickNode(x, name, pos, uuid) : x))); setLabMsg(name ? `Luz presa ao nó “${name}” mantendo a posição atual (offset guardado) — ajuste X/Y/Z à vontade: continua presa e acompanha o nó.` : "Luz solta do nó (posição livre, exatamente onde estava)."); })}
                        <div className="mt-1 grid grid-cols-3 gap-1">
                          {(["X", "Y", "Z"] as const).map((axis, ai) => (
                            <label key={axis} className="flex items-center gap-1 font-mono text-[8px] text-slate-500">
                              {axis}
                              <input
                                type="number" step={0.1} value={displayPos(l)[ai]}
                                onChange={(e) => setLights((ls) => ls.map((x, j) => (j === i ? adjustPoint(x, ai, Number(e.target.value) || 0) : x)))}
                                className="w-full rounded border border-slate-700 bg-slate-950 px-1 py-0.5 text-[9px] text-slate-200"
                                title={l.node ? "Ajustar mantém o vínculo com o nó (atualiza o offset)" : undefined}
                              />
                            </label>
                          ))}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5" title="Intensidade só desta luz: furtiva bem fraca, comercial bem forte. Multiplica o brilho global das Opções; muda na hora na prévia do display 3D.">
                          <span className="shrink-0 font-mono text-[8px] text-slate-500">INTENSIDADE</span>
                          <input
                            type="range" min={0} max={300} step={5}
                            value={Math.round(clampLightIntensity(l.intensity) * 100)}
                            onChange={(e) => setLights((ls) => ls.map((x, j) => (j === i ? { ...x, intensity: Number(e.target.value) / 100 } : x)))}
                            className="min-w-0 flex-1 accent-amber-400"
                            aria-label={`Intensidade da luz ${i + 1}`}
                          />
                          <span className="flex shrink-0 items-center gap-0.5 font-mono text-[8px] text-slate-500">
                            <input
                              type="number" min={0} max={300} step={5}
                              value={Math.round(clampLightIntensity(l.intensity) * 100)}
                              onChange={(e) => setLights((ls) => ls.map((x, j) => (j === i ? { ...x, intensity: Math.max(0, Math.min(300, Number(e.target.value) || 0)) / 100 } : x)))}
                              className="w-12 rounded border border-amber-800/70 bg-slate-950 px-1 py-0.5 text-[9px] text-amber-100"
                              aria-label={`Intensidade da luz ${i + 1} em porcentagem`}
                            />%
                          </span>
                        </div>
                        <div className="mt-1 flex items-center gap-2">
                          <label className="flex cursor-pointer items-center gap-1 font-mono text-[8px] text-slate-400" title="Liga/desliga só esta luz (TESTAR LUZES e voo) — testar uma de cada vez sem apagar o ponto">
                            <input type="checkbox" checked={l.enabled !== false} onChange={(e) => setLights((ls) => ls.map((x, j) => (j === i ? { ...x, enabled: e.target.checked } : x)))} className="accent-emerald-400" aria-label={`Luz ${i + 1} ligada`} />
                            LIGADA
                          </label>
                          <label className="flex cursor-pointer items-center gap-1 font-mono text-[8px] text-slate-400" title="Lente HDR: brilho acima do normal, passa do bloom e dá flash/glow (strobe). Desligada = cor normal, sem flash (navegação discreta)">
                            <input type="checkbox" checked={l.hdr !== false} onChange={(e) => setLights((ls) => ls.map((x, j) => (j === i ? { ...x, hdr: e.target.checked } : x)))} className="accent-amber-400" aria-label={`Lente HDR da luz ${i + 1}`} />
                            LENTE HDR
                          </label>
                          <label className="flex cursor-pointer items-center gap-1 font-mono text-[8px] text-slate-400" title="Fonte invisível: esconde lente/halo e deixa só o efeito (feixe ou iluminação). No Inspector fica um marcador discreto de edição para não perder a luz de vista">
                            <input type="checkbox" checked={l.hideSource === true} onChange={(e) => setLights((ls) => ls.map((x, j) => (j === i ? { ...x, hideSource: e.target.checked } : x)))} className="accent-sky-400" aria-label={`Fonte invisível da luz ${i + 1}`} />
                            FONTE INVISÍVEL
                          </label>
                          <label className="flex items-center gap-1 font-mono text-[8px] text-slate-400" title="OMNI irradia para todos os lados (navegação, beacon, strobe); DIRECIONAL é feixe apontado com direção e foco (pouso, táxi). Padrão pelo tipo">
                            MODO
                            <FilterableSelect
                              value={lightModeOf(l)}
                              onChange={(v) => setLights((ls) => ls.map((x, j) => (j === i ? { ...x, mode: v as LightMode } : x)))}
                              className="rounded border border-amber-800/70 bg-slate-950 px-1 py-0.5 text-[9px] text-amber-100"
                              ariaLabel={`Modo da luz ${i + 1}: omni ou direcional`}
                              options={[{ value: "omni", label: "OMNI" }, { value: "directional", label: "DIRECIONAL" }]}
                            />
                          </label>
                        </div>
                        <div className="mt-1 flex items-center gap-1.5" title="Tamanho do halo (glow) só desta luz: 0% = sem halo, 100% = padrão, até 300%. Muda na hora na prévia do display 3D">
                          <span className="shrink-0 font-mono text-[8px] text-slate-500">HALO</span>
                          <input
                            type="range" min={0} max={300} step={5}
                            value={Math.round(clampLightHalo(l.halo) * 100)}
                            onChange={(e) => setLights((ls) => ls.map((x, j) => (j === i ? { ...x, halo: Number(e.target.value) / 100 } : x)))}
                            className="min-w-0 flex-1 accent-sky-400"
                            aria-label={`Tamanho do halo da luz ${i + 1}`}
                          />
                          <span className="flex shrink-0 items-center gap-0.5 font-mono text-[8px] text-slate-500">
                            <input
                              type="number" min={0} max={300} step={5}
                              value={Math.round(clampLightHalo(l.halo) * 100)}
                              onChange={(e) => setLights((ls) => ls.map((x, j) => (j === i ? { ...x, halo: Math.max(0, Math.min(300, Number(e.target.value) || 0)) / 100 } : x)))}
                              className="w-12 rounded border border-sky-800/70 bg-slate-950 px-1 py-0.5 text-[9px] text-sky-100"
                              aria-label={`Tamanho do halo da luz ${i + 1} em porcentagem`}
                            />%
                          </span>
                        </div>
                        <div className="mt-1 flex items-center gap-1.5" title="Tamanho da lente (a bolinha colorida) só desta luz: 100% = padrão, 10% bem menor, até 400% bem maior. Muda na hora na prévia do display 3D; halo e brilho não mudam">
                          <span className="shrink-0 font-mono text-[8px] text-slate-500">TAMANHO DA LENTE</span>
                          <input
                            type="range" min={10} max={400} step={5}
                            value={Math.round(clampLightLens(l.lensSize) * 100)}
                            onChange={(e) => setLights((ls) => ls.map((x, j) => (j === i ? { ...x, lensSize: Number(e.target.value) / 100 } : x)))}
                            className="min-w-0 flex-1 accent-rose-400"
                            aria-label={`Tamanho da lente da luz ${i + 1}`}
                          />
                          <span className="flex shrink-0 items-center gap-0.5 font-mono text-[8px] text-slate-500">
                            <input
                              type="number" min={10} max={400} step={5}
                              value={Math.round(clampLightLens(l.lensSize) * 100)}
                              onChange={(e) => setLights((ls) => ls.map((x, j) => (j === i ? { ...x, lensSize: Math.max(10, Math.min(400, Number(e.target.value) || 100)) / 100 } : x)))}
                              className="w-12 rounded border border-rose-800/70 bg-slate-950 px-1 py-0.5 text-[9px] text-rose-100"
                              aria-label={`Tamanho da lente da luz ${i + 1} em porcentagem`}
                            />%
                          </span>
                        </div>
                        {lightModeOf(l) === "directional" && (
                          <div className="mt-1 grid grid-cols-2 gap-1">
                            {([["GUINADA °", "yaw", -180, 180], ["INCLINAÇÃO °", "pitch", -90, 90]] as const).map(([label, key, mn, mx]) => (
                              <label key={key} className="flex items-center gap-1 font-mono text-[8px] text-slate-500" title={key === "yaw" ? "0 = frente; positivo = direita; negativo = esquerda" : "0 = horizontal; negativo = para baixo; positivo = para cima"}>
                                {label}
                                <input
                                  type="number" step={1} min={mn} max={mx}
                                  value={l.direction?.[key] ?? DEFAULT_LIGHT_DIRECTION[key]}
                                  onChange={(e) => setLights((ls) => ls.map((x, j) => j === i ? { ...x, direction: { yaw: x.direction?.yaw ?? DEFAULT_LIGHT_DIRECTION.yaw, pitch: x.direction?.pitch ?? DEFAULT_LIGHT_DIRECTION.pitch, [key]: Math.max(mn, Math.min(mx, Number(e.target.value) || 0)) } } : x))}
                                  className="w-full rounded border border-amber-800/70 bg-slate-950 px-1 py-0.5 text-[9px] text-amber-100"
                                />
                              </label>
                            ))}
                            <div className="col-span-2 flex items-center gap-1.5" title="Foco do feixe: semiângulo do cone em graus — menor = feixe mais fechado/concentrado, maior = mais aberto. Padrão 18°">
                              <span className="shrink-0 font-mono text-[8px] text-slate-500">FOCO °</span>
                              <input
                                type="range" min={3} max={75} step={1}
                                value={clampLightCone(l.coneAngle)}
                                onChange={(e) => setLights((ls) => ls.map((x, j) => (j === i ? { ...x, coneAngle: Number(e.target.value) } : x)))}
                                className="min-w-0 flex-1 accent-amber-400"
                                aria-label={`Foco do feixe da luz ${i + 1} em graus`}
                              />
                              <input
                                type="number" min={3} max={75} step={1}
                                value={clampLightCone(l.coneAngle)}
                                onChange={(e) => setLights((ls) => ls.map((x, j) => (j === i ? { ...x, coneAngle: Math.max(3, Math.min(75, Number(e.target.value) || 18)) } : x)))}
                                className="w-12 shrink-0 rounded border border-amber-800/70 bg-slate-950 px-1 py-0.5 text-[9px] text-amber-100"
                                aria-label={`Foco do feixe da luz ${i + 1} em graus (número)`}
                              />
                            </div>
                            <p className="col-span-2 text-[8px] leading-3 text-slate-500">Direção do feixe: guinada 0 = frente (+ direita), inclinação negativa = para baixo. Foco menor = cone mais fechado. A setinha no display mostra para onde aponta.</p>
                          </div>
                        )}
                      </div>
                    ))}
                    {lights.length === 0 && <p className="text-[9px] text-slate-500">Nenhum ponto definido — no voo, luzes padrão são geradas pela caixa do modelo. Adicione pontos para posicionar com precisão.</p>}
                  </div>
                </section>
                <section className="mb-2 rounded-lg border border-slate-800 bg-slate-900/40 p-2.5">
                  <div className="mb-1.5 flex items-center justify-between text-[9px] font-bold tracking-widest text-orange-300">
                    <span>PONTOS DE EXAUSTÃO / HEAT HAZE ({exhausts.length})</span>
                    <button
                      onClick={() => setExhausts((xs) => [...xs, { id: `exaustao-${Date.now().toString(36)}`, kind: "afterburner" as const, position: [0, 0, 0], node: null }])}
                      className="rounded border border-orange-700 bg-orange-950/40 px-1.5 py-0.5 text-[8px] text-orange-300 hover:border-orange-400"
                    >+ EXAUSTÃO</button>
                  </div>
                  <p className="mb-1.5 text-[8px] leading-3 text-slate-500">Saída de cada turbina: o tremular do ar quente, a chama da pós-combustão e o rastro começam atrás deste ponto. Marcador laranja no display; posição no referencial do arquivo. Use a caixa “prender a um nó do GLB” de cada ponto para escolher o nó (tem busca): preso ao nó, o ponto acompanha o movimento e a rotação dele na posição exata ajustada — ajustar X/Y/Z atualiza o offset e NÃO desvincula; só o botão SOLTAR DO NÓ desfaz o vínculo. Sem pontos, usa a estimativa automática.</p>
                  <button
                    onClick={() => setTestExhaust((v) => !v)}
                    className={`mb-1 w-full rounded border px-2 py-1.5 text-[10px] font-bold ${testExhaust ? "border-orange-400 bg-orange-500/20 text-orange-200" : "border-slate-700 text-slate-300 hover:border-orange-400"}`}
                  >{testExhaust ? "■ DESLIGAR TESTE DE EXAUSTÃO" : "🔥 TESTAR EXAUSTÃO (chama/heat haze/rastro)"}</button>
                  {testExhaust && (
                    <label className="mb-1.5 flex items-center gap-1.5 font-mono text-[8px] text-slate-400">
                      <span className="shrink-0">potência</span>
                      <input type="range" min={0.15} max={1.3} step={0.01} value={exhaustPower} onChange={(e) => setExhaustPower(Number(e.target.value))} className="min-w-0 flex-1 accent-orange-500" />
                      <span className="shrink-0 font-bold text-orange-200">{exhaustPower > 1.02 ? "PÓS-COMBUSTÃO" : exhaustPower < 0.35 ? "marcha lenta" : `${Math.round(exhaustPower * 100)}%`}</span>
                    </label>
                  )}
                  {exhausts.length > 1 && <p className="mb-1.5 text-[8px] leading-3 text-slate-500">Arraste pelo <b className="text-slate-300">handlezinho ⠿</b> para reordenar; solte <b className="text-emerald-300">sobre</b> outra para agrupar em árvore. Ordem e agrupamento salvam e entram no histórico.</p>}
                  <div className="space-y-1.5">
                    {pointRows("exhaust", exhausts).map(({ item: x, index: i, depth, hasChildren }) => (
                      <div key={x.id} id={`insp-exhaust-${i}`} style={{ marginLeft: depth * 16 }} {...pointCardProps("exhaust", x.id)}
                        className={`rounded border bg-slate-950/60 p-1.5 transition ${depth > 0 ? "border-l-2 border-l-emerald-700/70" : ""} ${pointHintCls("exhaust", x.id)} ${dragPoint?.kind === "exhaust" && dragPoint.id === x.id ? "opacity-50" : ""} ${picked?.kind === "exhaust" && picked.index === i ? "border-orange-300 ring-2 ring-orange-400/60" : "border-slate-800"}`}>
                        <div className="flex items-center gap-1">
                          {pointTreeHead("exhaust", x.id, depth, hasChildren, x.parentId, "exaustão")}
                          <span className="h-3 w-3 shrink-0 rounded-full bg-orange-500" />
                          <span className={`min-w-0 flex-1 truncate font-mono text-[8px] ${x.node ? "font-bold text-sky-300" : "text-slate-500"}`}>{offsetLabel(x)}</span>
                          {x.node && (
                            <button
                              onClick={() => { setExhausts((xs) => xs.map((y, j) => (j === i ? unbindPoint(y, nodeObjOf(y), glbRootNow()) : y))); setLabMsg("Exaustão solta do nó (posição livre, exatamente onde estava)."); }}
                              className="shrink-0 rounded border border-sky-800 px-1 py-0.5 text-[8px] font-bold text-sky-300 hover:border-sky-400"
                              title="Desfazer o vínculo com o nó (única forma de desvincular; ajustar X/Y/Z mantém o vínculo)"
                            >SOLTAR DO NÓ</button>
                          )}
                          <button onClick={() => setExhausts((xs) => removeTreeItem(xs, x.id))} title="Remover esta exaustão (filhos da árvore são promovidos, não somem junto)" className="rounded border border-red-800/70 px-1 py-0.5 text-[8px] font-bold text-red-300">×</button>
                        </div>
                        {nodePicker(x.node, (name, pos, uuid) => { setExhausts((xs) => xs.map((y, j) => (j === i ? pickNode(y, name, pos, uuid) : y))); setLabMsg(name ? `Exaustão presa ao nó “${name}” mantendo a posição atual (offset guardado) — ajuste X/Y/Z à vontade: continua presa e acompanha o nó.` : "Exaustão solta do nó (posição livre, exatamente onde estava)."); })}
                        <div className="mt-1 grid grid-cols-3 gap-1">
                          {(["X", "Y", "Z"] as const).map((axis, ai) => (
                            <label key={axis} className="flex items-center gap-1 font-mono text-[8px] text-slate-500">
                              {axis}
                              <input
                                type="number" step={0.1} value={displayPos(x)[ai]}
                                onChange={(e) => setExhausts((xs) => xs.map((y, j) => (j === i ? adjustPoint(y, ai, Number(e.target.value) || 0) : y)))}
                                className="w-full rounded border border-slate-700 bg-slate-950 px-1 py-0.5 text-[9px] text-slate-200"
                                title={x.node ? "Ajustar mantém o vínculo com o nó (atualiza o offset)" : undefined}
                              />
                            </label>
                          ))}
                        </div>
                      </div>
                    ))}
                    {exhausts.length === 0 && <p className="text-[9px] text-slate-500">Nenhum ponto definido — no voo, a exaustão é estimada pela caixa do modelo. Adicione um ponto por turbina para posicionar com precisão.</p>}
                  </div>
                </section>
                <AnimationLab
                  lab={lab}
                  onChange={(defs) => { setLab(defs); setManualT((x) => x + 1); }}
                  getArt={() => engineRef.current?.art ?? null}
                  getModel={() => engineRef.current?.model ?? null}
                  clips={clips}
                  clipIdx={clipIdx}
                  onSelectClip={(i) => playClip(i)}
                  onStopClip={stopClip}
                  clipPaused={clipPaused}
                  setClipPaused={setClipPaused}
                  clipLoop={clipLoop}
                  setClipLoop={setClipLoop}
                  speed={speed}
                  setSpeed={setSpeed}
                  nodes={flatNodes}
                  showPivots={showPivots}
                  setShowPivots={setShowPivots}
                  preset={labPreset}
                  setPreset={setLabPreset}
                  vehicleType={vehicleType}
                  setVehicleType={setVehicleType}
                  onSave={saveLab}
                  onMessage={setLabMsg}
                  focusArt={focusArt}
                />
              </>
            )}
          </div>

          {/* teste de articulação (registry/procedural) */}
          <div className="shrink-0 border-t border-slate-800 p-3">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[9px] text-slate-500">Testar articulação visual</span>
              {!testing ? (
                <button onClick={startTest} disabled={!selectedChannel || !engineRef.current?.visual} className="flex items-center gap-1 rounded bg-sky-700 px-2 py-1 text-[10px] font-bold text-white hover:bg-sky-600 disabled:opacity-40"><Play size={10} /> TESTAR</button>
              ) : (
                <button onClick={stopTest} className="flex items-center gap-1 rounded bg-red-700 px-2 py-1 text-[10px] font-bold text-white hover:bg-red-600"><Square size={10} /> PARAR</button>
              )}
            </div>
            {selectedChannel && (
              <div className="mt-1 rounded bg-slate-900/80 px-2 py-1.5 font-mono text-[9px] text-slate-400"><span className="flex items-center gap-1"><Crosshair size={10} /> {selectedChannel}</span></div>
            )}
            {mode === "local" && (
              <div className="mt-1.5 rounded bg-fuchsia-950/40 px-2 py-1.5 text-[9px] leading-4 text-fuchsia-200/80">
                Modelo importado é exibido como está no arquivo — nada é alterado nos dados originais. Use a seleção na hierarquia para inspecionar nós.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* inputs ocultos */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".glb,.gltf,.bin,image/*,.ktx2"
        multiple
        className="hidden"
        onChange={(e) => {
          const fs = Array.from(e.target.files ?? []);
          e.currentTarget.value = "";
          if (fs.length) {
            setMode("local");
            void importLocal(fs);
          }
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        className="hidden"
        // @ts-expect-error atributo não-padrão suportado em Chromium/Android
        webkitdirectory=""
        onChange={(e) => {
          const fs = Array.from(e.target.files ?? []).filter((f) => /\.(glb|gltf|bin|png|jpg|jpeg|webp|ktx2)$/i.test(f.name));
          e.currentTarget.value = "";
          if (fs.length) {
            setMode("local");
            void importLocal(fs);
          } else setError("A pasta não contém arquivos de modelo (.glb/.gltf).");
        }}
      />
      <input
        ref={configInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={(e) => {
          const f = (e.target.files ?? [])[0];
          e.currentTarget.value = "";
          if (f) void importConfigFile(f);
        }}
      />
      <input
        ref={hdrInputRef}
        type="file"
        accept=".hdr,image/vnd.radiance"
        className="hidden"
        onChange={(e) => {
          const f = (e.target.files ?? [])[0];
          e.currentTarget.value = "";
          if (!f) return;
          const e2 = engineRef.current;
          if (!e2) return;
          const url = URL.createObjectURL(f);
          new RGBELoader().load(
            url,
            (tex) => {
              if (!e2.pmrem) e2.pmrem = new THREE.PMREMGenerator(e2.renderer);
              e2.envRT?.dispose();
              e2.envRT = e2.pmrem.fromEquirectangular(tex as THREE.Texture);
              (tex as THREE.Texture).dispose();
              e2.scene.environment = e2.envRT.texture;
              setEnvOn(true);
              setWarnings((w) => [...w, `Ambiente HDRI aplicado: ${f.name}`]);
              URL.revokeObjectURL(url);
            },
            undefined,
            () => {
              URL.revokeObjectURL(url);
              setWarnings((w) => [...w, "Falha ao ler o .hdr (formato não suportado neste dispositivo?)"]);
            }
          );
        }}
      />
    </div>
  );

}

// silhueta p/ tipos DOM de pasta
type FileSystemEntry = { isFile: boolean; isDirectory: boolean; name: string };
type FileSystemFileEntry = FileSystemEntry & { file: (ok: (f: File) => void, ko: (e: unknown) => void) => void };
type FileSystemDirectoryEntry = FileSystemEntry & { createReader: () => { readEntries: (ok: (e: FileSystemEntry[]) => void, ko: (e: unknown) => void) => void } };
