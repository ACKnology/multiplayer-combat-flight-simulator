/**
 * Manifesto VISUAL de aeronave importada (PRD 03 §4).
 *
 * Isomórfico (servidor + navegador), sem dependências: o schema é validado por um
 * validador escrito à mão (mesma abordagem do `LabConfig` do PRD 02), evitando
 * adicionar uma biblioteca só para isto.
 *
 * Princípios:
 *  - O manifesto descreve SOMENTE a representação visual. Dados físicos e
 *    aerodinâmicos continuam em `src/sim/aircraft.ts` (PRD 03 §5); `dimensions`
 *    é informativo e NUNCA é usado para recalcular a dinâmica de voo.
 *  - Articulações NÃO têm formato paralelo: o manifesto embute o `LabConfig` do
 *    laboratório (`ArticulationDef[]`), o mesmo consumido pelo `ArticulationEngine`.
 *  - Coordenadas (`position`, `eye`, `pivot`) estão no referencial do ARQUIVO GLB
 *    (antes de escala/orientação/offset); o runtime aplica a mesma transformação
 *    do modelo, então os pontos acompanham a geometria. Quando `node` é informado,
 *    a posição viva do nó prevalece (ex.: hardpoint preso a um pilone articulado).
 */
import { sanitizeKeyframes, type ArticulationDef, type LabChannel, type LabConfig } from "../articulation";
import { ensureUniqueTreeIds, normalizeTreeOrder } from "../elementTree";
import { sanitizeSeparations } from "../separationDef";
import { sanitizeBinding } from "../metricBinding";
import type { CustomAircraftParams } from "@/sim/aircraft";
export type { CustomAircraftParams };

export const MANIFEST_SCHEMA = "sbvs.aircraft-manifest" as const;
export const MANIFEST_SCHEMA_VERSION = 1 as const;

/** Ids das aeronaves físicas existentes (src/sim/aircraft.ts). Associação obrigatória. */
export const CATALOG_AIRCRAFT_IDS = ["f16", "a10", "su35", "fa18", "c172", "b737"] as const;
export type CatalogAircraftId = (typeof CATALOG_AIRCRAFT_IDS)[number];
export const isCatalogAircraftId = (s: unknown): s is CatalogAircraftId =>
  typeof s === "string" && (CATALOG_AIRCRAFT_IDS as readonly string[]).includes(s);

/** Aeronave NOVA criada no Inspector, sem correspondente procedural: id `custom-<slug>`. */
export const CUSTOM_ID_RE = /^custom-[a-z0-9][a-z0-9-]{1,40}$/;
export const isCustomAircraftId = (s: unknown): s is string => typeof s === "string" && CUSTOM_ID_RE.test(s);
/** Qualquer id aceito pelo catálogo persistente (existente ou nova). */
export const isAircraftAssetId = (s: unknown): s is string => isCatalogAircraftId(s) || isCustomAircraftId(s);
/** Gera o id de uma aeronave nova a partir do nome/modelo. */
export function customIdFromName(name: string): string {
  const slug = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "aeronave";
  return `custom-${slug.length < 2 ? slug + "-1" : slug}`;
}

export type Vec3 = [number, number, number];

export type HardpointKind = "missileIR" | "missileRAD" | "bomb" | "cannon" | "countermeasure";
export type EmitterKind = "smoke" | "flame" | "afterburner" | "explosion" | "missileTrail";
export type LightKind = "nav" | "beacon" | "strobe" | "landing" | "taxi" | "cockpit";
/** OMNI = irradia para todos os lados (navegação/beacon/strobe); DIRECIONAL = feixe apontado (pouso/táxi). */
export type LightMode = "omni" | "directional";

export const HARDPOINT_KINDS: HardpointKind[] = ["missileIR", "missileRAD", "bomb", "cannon", "countermeasure"];
export const EMITTER_KINDS: EmitterKind[] = ["smoke", "flame", "afterburner", "explosion", "missileTrail"];
export const LIGHT_KINDS: LightKind[] = ["nav", "beacon", "strobe", "landing", "taxi", "cockpit"];

export interface ManifestHardpoint {
  id: string;
  kind: HardpointKind;
  /** ponto no referencial do GLB */
  position: Vec3;
  /** nó do GLB que representa a carga (o motor de armas controla a visibilidade) */
  node?: string | null;
  /** ordem de disparo (0 = primeiro) */
  index?: number;
}

export interface ManifestEmitter {
  id: string;
  kind: EmitterKind;
  position: Vec3;
  /** direção de emissão (referencial do GLB); padrão = para trás */
  direction?: Vec3;
  node?: string | null;
  /**
   * Deslocamento LOCAL em relação ao nó/pivô vinculado (`node`), nas
   * coordenadas locais do nó: o ponto final é `node.localToWorld(nodeOffset)`,
   * então acompanha translação E rotação do pivô (ex.: luz no trem que
   * recolhe). Ausente = [0,0,0] (manifestos antigos: ponto na origem do nó).
   * `position` continua sendo a posição no referencial do GLB (reserva se o
   * nó sumir); ajustar X/Y/Z no Inspector atualiza os dois sem desvincular.
   */
  nodeOffset?: Vec3;
  /** escala relativa do efeito (1 = padrão do simulador) */
  scale?: number;
  /** agrupamento em árvore no Inspector (id do pai na mesma lista); ordem = ordem do array */
  parentId?: string | null;
}

export interface ManifestEngine {
  id: string;
  position: Vec3;
  node?: string | null;
  /** deslocamento local em relação ao nó vinculado (ver ManifestEmitter.nodeOffset) */
  nodeOffset?: Vec3;
  afterburner?: boolean;
  /** raio do bocal (m, referencial do GLB) — usado só para dimensionar a chama */
  radius?: number;
}

export interface ManifestLight {
  id: string;
  /** cockpit = luz interna da cabine (tecla L no voo; manifestos antigos
      sem ela funcionam — o voo usa um ponto padrão discreto no cockpit) */
  kind: LightKind;
  position: Vec3;
  /** cor CSS hex (#rrggbb) */
  color?: string;
  node?: string | null;
  /** deslocamento local em relação ao nó vinculado (ver ManifestEmitter.nodeOffset) */
  nodeOffset?: Vec3;
  /**
   * Direção do feixe (pouso/táxi), graus no referencial da aeronave:
   * yaw 0 = para a frente (−Z), positivo = para a direita;
   * pitch 0 = horizontal, negativo = para baixo. Ausente = padrão
   * (frente e levemente para baixo), como nos manifestos antigos.
   */
  direction?: { yaw: number; pitch: number };
  /**
   * Modo da luz: "omni" (todos os lados) ou "directional" (feixe com
   * direção/foco). Ausente = padrão pelo tipo (pouso/táxi direcionais,
   * demais omni) — manifestos antigos funcionam igual.
   */
  mode?: LightMode;
  /** Foco do feixe direcional: semiângulo do cone em graus (3..75). Ausente = 18° (feixe atual de pouso/táxi). */
  coneAngle?: number;
  /** agrupamento em árvore no Inspector (id da luz-pai); ordem = ordem do array (semelhantes juntas) */
  parentId?: string | null;
  /**
   * Fonte invisível: esconde lente/halo/marcador e deixa só o efeito
   * (feixe direcional ou iluminação omni). Ausente/false = fonte visível.
   */
  hideSource?: boolean;
  /**
   * Intensidade própria desta luz (1 = 100%, padrão dos manifestos antigos).
   * Furtiva pode usar ~0,1 (bem fraca); comercial, 2–3 (precisa aparecer).
   * No voo multiplica o brilho global das Opções.
   */
  intensity?: number;
  /**
   * Lente HDR (pico 7–9, passa do bloom e dá flash/glow). Ausente/true =
   * comportamento atual. false = lente com cor normal (pico 1, sem flash) —
   * ex.: navegação discreta, enquanto o strobe mantém o HDR.
   */
  hdr?: boolean;
  /**
   * Tamanho do halo desta luz (1 = 100%, padrão dos manifestos antigos;
   * 0 = sem halo). Multiplica o diâmetro padrão pelo tipo/envergadura.
   */
  halo?: number;
  /**
   * Tamanho da lente (a bolinha colorida) desta luz: 1 = 100%, padrão dos
   * manifestos antigos; 0,1 = 10% (bem menor), 4 = 400% (bem maior).
   * Multiplica o raio padrão pelo tipo; halo e brilho não mudam.
   */
  lensSize?: number;
  /**
   * Luz habilitada (ausente/true = ligada, manifestos antigos). false =
   * desligada no TESTAR LUZES e no voo — testar/configurar uma de cada vez
   * sem apagar o ponto.
   */
  enabled?: boolean;
}

/** Faixa da intensidade por luz: 0% (apagada) a 300%. */
export const LIGHT_INTENSITY = { min: 0, max: 3, default: 1 } as const;
export function clampLightIntensity(v: number | undefined | null): number {
  return typeof v === "number" && Number.isFinite(v)
    ? Math.min(LIGHT_INTENSITY.max, Math.max(LIGHT_INTENSITY.min, v))
    : LIGHT_INTENSITY.default;
}

/** Faixa do tamanho do halo por luz: 0% (sem halo) a 300%. */
export const LIGHT_HALO = { min: 0, max: 3, default: 1 } as const;
export function clampLightHalo(v: number | undefined | null): number {
  return typeof v === "number" && Number.isFinite(v)
    ? Math.min(LIGHT_HALO.max, Math.max(LIGHT_HALO.min, v))
    : LIGHT_HALO.default;
}

/** Faixa do tamanho da lente por luz: 10% (bem menor) a 400% (bem maior). */
export const LIGHT_LENS = { min: 0.1, max: 4, default: 1 } as const;
export function clampLightLens(v: number | undefined | null): number {
  return typeof v === "number" && Number.isFinite(v)
    ? Math.min(LIGHT_LENS.max, Math.max(LIGHT_LENS.min, v))
    : LIGHT_LENS.default;
}

/** Direção padrão do feixe de pouso/táxi: frente, ~7° para baixo. */
export const DEFAULT_LIGHT_DIRECTION = { yaw: 0, pitch: -7 } as const;

/** Vetor unitário do feixe no referencial da aeronave (nariz = −Z). */
export function lightAimVector(dir?: { yaw: number; pitch: number } | null): Vec3 {
  const yaw = ((dir?.yaw ?? DEFAULT_LIGHT_DIRECTION.yaw) * Math.PI) / 180;
  const pitch = ((dir?.pitch ?? DEFAULT_LIGHT_DIRECTION.pitch) * Math.PI) / 180;
  return [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
}

/** Modo efetivo da luz: escolha salva, ou padrão pelo tipo (antigo = atual). */
export function lightModeOf(l: { kind: LightKind; mode?: LightMode | null }): LightMode {
  if (l.mode === "omni" || l.mode === "directional") return l.mode;
  return l.kind === "landing" || l.kind === "taxi" ? "directional" : "omni";
}

/** Foco do feixe: semiângulo do cone em graus. 18° = feixe atual (0,32 rad). */
export const LIGHT_CONE = { min: 3, max: 75, default: 18 } as const;
export function clampLightCone(v: number | undefined | null): number {
  return typeof v === "number" && Number.isFinite(v)
    ? Math.min(LIGHT_CONE.max, Math.max(LIGHT_CONE.min, v))
    : LIGHT_CONE.default;
}

/** Campos modo/foco/fonte-invisível saneados (LER CONFIG): inválido = ausente (padrão pelo tipo). */
export function sanitizeLightFields(raw: unknown): { mode?: LightMode; coneAngle?: number; hideSource?: boolean; lensSize?: number } {
  const o = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const out: { mode?: LightMode; coneAngle?: number; hideSource?: boolean; lensSize?: number } = {};
  if (o.mode === "omni" || o.mode === "directional") out.mode = o.mode;
  if (typeof o.coneAngle === "number" && Number.isFinite(o.coneAngle)) out.coneAngle = clampLightCone(o.coneAngle);
  if (typeof o.hideSource === "boolean") out.hideSource = o.hideSource;
  if (typeof o.lensSize === "number" && Number.isFinite(o.lensSize)) out.lensSize = clampLightLens(o.lensSize);
  return out;
}

/** Limite são p/ olho da cabine e offset de nó (unidades do GLB; cm cabe folgado). */
export const COCKPIT_EYE_LIMIT = 10000;
export const NODE_OFFSET_LIMIT = 10000;

/**
 * Vetor tolerante: inválido → null; fora do limite → clamp por eixo.
 * Nunca invalida a versão — quem chama registra o aviso em pt-BR.
 */
export function clampVec3Tolerant(raw: unknown, limit: number): { value: Vec3 | null; clamped: boolean } {
  if (!Array.isArray(raw) || raw.length !== 3 || raw.some((x) => typeof x !== "number" || !Number.isFinite(x))) {
    return { value: null, clamped: false };
  }
  const value = raw.map((x) => Math.max(-limit, Math.min(limit, x as number))) as Vec3;
  return { value, clamped: value.some((x, i) => x !== raw[i]) };
}

/** Offset de nó saneado (config/manifesto): inválido/ausente = undefined (= zero, comportamento antigo). */
export function sanitizeNodeOffset(raw: unknown): Vec3 | undefined {
  if (raw === undefined || raw === null) return undefined;
  return clampVec3Tolerant(raw, NODE_OFFSET_LIMIT).value ?? undefined;
}

/**
 * Cabine saneada de forma tolerante (LER CONFIG/manifesto): olho inválido =
 * null (câmera padrão atual do simulador), olho absurdo = clamp, FOV fora de
 * 20..120 = clamp, orientação clampada. Nunca lança nem invalida a aeronave.
 */
export function sanitizeCockpit(raw: unknown): ManifestCockpit {
  const o = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const ori = (o.orientation && typeof o.orientation === "object" ? o.orientation : {}) as Record<string, unknown>;
  const deg = (v: unknown, lim: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(-lim, Math.min(lim, v)) : 0);
  return {
    eye: o.eye === undefined || o.eye === null ? null : clampVec3Tolerant(o.eye, COCKPIT_EYE_LIMIT).value,
    orientation: { pitch: deg(ori.pitch, 90), yaw: deg(ori.yaw, 180), roll: deg(ori.roll, 180) },
    fov: typeof o.fov === "number" && Number.isFinite(o.fov) ? Math.max(20, Math.min(120, o.fov)) : null,
    nodes: Array.isArray(o.nodes) ? o.nodes.filter((n): n is string => typeof n === "string" && n.length > 0).slice(0, MANIFEST_LIMITS.maxNodesList) : [],
  };
}

export interface ManifestLandingGear {
  retractable: boolean;
  /** nós que compõem o trem (informativo + ocultação opcional) */
  nodes: string[];
  wheels?: string[];
  /** oculta `nodes` quando o trem está recolhido (modelos sem articulação de trem) */
  hideWhenRetracted?: boolean;
}

export interface ManifestMaterialRef {
  name: string;
  /** textura externa dentro de textures/ (opcional) */
  texture?: string | null;
  /** ajustes PBR do Inspector (0..1); ausente = valor do GLB */
  roughness?: number;
  metalness?: number;
  /** canal alpha/opacidade (0..1); < 1 liga transparência */
  opacity?: number;
}

export interface ManifestLod {
  level: number;
  /** nó raiz deste nível dentro do mesmo GLB */
  node: string;
  /** distância (m) a partir da qual este nível é usado */
  distance: number;
}

export interface ManifestAnimation {
  name: string;
  /** nome do AnimationClip no GLB */
  clip: string;
  loop: boolean;
  speed: number;
  /** canal do simulador que dispara o clipe (opcional) */
  channel?: LabChannel | null;
}

export interface ManifestCockpit {
  /** posição do olho do piloto (referencial do GLB); null = câmera atual do simulador */
  eye: Vec3 | null;
  /** orientação inicial do olhar, graus */
  orientation: { pitch: number; yaw: number; roll: number };
  /** campo de visão recomendado (graus); null = padrão do simulador */
  fov: number | null;
  /** nós que formam a cabine (opcional; cabine completa não é exigida) */
  nodes: string[];
}

/** Recorte do LabConfig (PRD 02) embutido no manifesto — mesmo formato, sem paralelo. */
export type ManifestLab = Pick<LabConfig, "preset" | "vehicleType" | "articulations" | "separations" | "clip">;

export interface AircraftAssetManifest {
  schema: typeof MANIFEST_SCHEMA;
  schemaVersion: typeof MANIFEST_SCHEMA_VERSION;
  /** id da aeronave física existente OU de aeronave nova (`custom-<slug>`) */
  id: string;
  /** parâmetros de voo da aeronave nova (obrigatório quando id é custom-*; ignorado nas existentes) */
  customSpec?: CustomAircraftParams;
  name: string;
  model: "model.glb";
  format: "glb";
  /** preenchido pelo servidor ao criar a versão */
  version: number;
  /** escala uniforme aplicada ao GLB (ex.: 0,01 para centímetros) */
  scale: number;
  /** rotação (graus) aplicada ao GLB para alinhar o nariz a −Z, +Y para cima */
  orientation: { x: number; y: number; z: number };
  /** "auto" centraliza e apoia o trem no solo usando a altura do trem do SBVS; "manual" usa `offset` */
  alignment: "auto" | "manual";
  /** deslocamento (m, referencial da aeronave) quando alignment = manual */
  offset: Vec3;
  /** dimensões VISUAIS medidas (m). Informativo — não altera a física. */
  dimensions: { length: number; wingspan: number; height: number };
  units: { length: "meters"; angles: "degrees" };
  /** chave semântica → nome do nó (derivado das articulações; legível como no exemplo do PRD) */
  components: Record<string, string>;
  lab: ManifestLab;
  animations: ManifestAnimation[];
  hardpoints: ManifestHardpoint[];
  emitters: ManifestEmitter[];
  engines: ManifestEngine[];
  lights: ManifestLight[];
  landingGear: ManifestLandingGear;
  materials: ManifestMaterialRef[];
  lods: ManifestLod[];
  cockpit: ManifestCockpit;
  /** texturas externas armazenadas em textures/ */
  textures: string[];
  thumbnail: string | null;
  createdAt: string;
  notes?: string;
}

export interface ValidationIssue {
  path: string;
  message: string;
}
export interface ManifestValidation {
  ok: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  manifest: AircraftAssetManifest | null;
}

// ---------------------------------------------------------------- limites
export const MANIFEST_LIMITS = {
  maxBytes: 512 * 1024,
  maxString: 200,
  maxArticulations: 128,
  maxPoints: 64,
  maxNodesList: 256,
  maxTextures: 32,
} as const;

const LAB_CHANNELS: LabChannel[] = [
  "aileron", "elevator", "rudder", "flaps", "spoiler", "gear", "gearNose", "gearLeft", "gearRight",
  "throttle", "afterburner",
  "propeller", "reverser", "canopy", "doors", "brake", "custom", "steering", "wheel", "hood",
];

// ---------------------------------------------------------------- validador
class V {
  errors: ValidationIssue[] = [];
  warnings: ValidationIssue[] = [];
  err(path: string, message: string) {
    this.errors.push({ path, message });
  }
  warn(path: string, message: string) {
    this.warnings.push({ path, message });
  }
  obj(v: unknown, path: string): Record<string, unknown> | null {
    if (!v || typeof v !== "object" || Array.isArray(v)) {
      this.err(path, "deve ser um objeto");
      return null;
    }
    for (const k of Object.keys(v)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") this.err(`${path}.${k}`, "chave proibida");
    }
    return v as Record<string, unknown>;
  }
  str(v: unknown, path: string, opt: { optional?: boolean; max?: number; re?: RegExp; nullable?: boolean } = {}): string | null | undefined {
    if (v === undefined && opt.optional) return undefined;
    if (v === null && (opt.nullable || opt.optional)) return null;
    if (typeof v !== "string") {
      this.err(path, "deve ser texto");
      return undefined;
    }
    if (v.length > (opt.max ?? MANIFEST_LIMITS.maxString)) this.err(path, `texto acima de ${opt.max ?? MANIFEST_LIMITS.maxString} caracteres`);
    if (/[\u0000-\u001f\u007f]/.test(v)) this.err(path, "contém caracteres de controle");
    if (opt.re && !opt.re.test(v)) this.err(path, "formato inválido");
    return v;
  }
  num(v: unknown, path: string, opt: { min?: number; max?: number; optional?: boolean; int?: boolean; nullable?: boolean } = {}): number | null | undefined {
    if (v === undefined && opt.optional) return undefined;
    if (v === null && opt.nullable) return null;
    if (typeof v !== "number" || !Number.isFinite(v)) {
      this.err(path, "deve ser número finito");
      return undefined;
    }
    if (opt.int && !Number.isInteger(v)) this.err(path, "deve ser inteiro");
    if (opt.min !== undefined && v < opt.min) this.err(path, `mínimo ${opt.min}`);
    if (opt.max !== undefined && v > opt.max) this.err(path, `máximo ${opt.max}`);
    return v;
  }
  bool(v: unknown, path: string, optional = false): boolean | undefined {
    if (v === undefined && optional) return undefined;
    if (typeof v !== "boolean") {
      this.err(path, "deve ser booleano");
      return undefined;
    }
    return v;
  }
  vec3(v: unknown, path: string, nullable = false): Vec3 | null | undefined {
    if (v === null && nullable) return null;
    if (!Array.isArray(v) || v.length !== 3 || v.some((x) => typeof x !== "number" || !Number.isFinite(x) || Math.abs(x) > 1e5)) {
      this.err(path, "deve ser [x, y, z] numérico (|v| ≤ 100000)");
      return undefined;
    }
    return [v[0], v[1], v[2]];
  }
  arr(v: unknown, path: string, max: number): unknown[] {
    if (!Array.isArray(v)) {
      this.err(path, "deve ser uma lista");
      return [];
    }
    if (v.length > max) this.err(path, `máximo de ${max} itens`);
    return v.slice(0, max);
  }
  oneOf<T extends string>(v: unknown, path: string, list: readonly T[]): T | undefined {
    if (typeof v !== "string" || !list.includes(v as T)) {
      this.err(path, `valor deve ser um de: ${list.join(", ")}`);
      return undefined;
    }
    return v as T;
  }
}

const ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const TEXTURE_RE = /^[a-z0-9][a-z0-9_.-]{0,95}\.(png|jpg|jpeg|webp)$/;

function validateArticulation(v: V, raw: unknown, path: string): ArticulationDef | null {
  const o = v.obj(raw, path);
  if (!o) return null;
  const id = v.str(o.id, `${path}.id`, { re: ID_RE }) ?? "";
  const label = v.str(o.label, `${path}.label`) ?? "";
  const channel = v.oneOf(o.channel, `${path}.channel`, LAB_CHANNELS) ?? "custom";
  const object = v.str(o.object, `${path}.object`, { max: 80 }) ?? "";
  const objectName = v.str(o.objectName, `${path}.objectName`) ?? "";
  const axis = v.vec3(o.axis, `${path}.axis`) ?? [1, 0, 0];
  if (axis[0] === 0 && axis[1] === 0 && axis[2] === 0) v.err(`${path}.axis`, "eixo nulo");
  const reverse = v.bool(o.reverse, `${path}.reverse`) ?? false;
  const neutral = v.num(o.neutral, `${path}.neutral`, { min: -360, max: 360 }) ?? 0;
  const min = v.num(o.min, `${path}.min`, { min: -720, max: 720 }) ?? 0;
  const max = v.num(o.max, `${path}.max`, { min: -720, max: 720 }) ?? 0;
  const slew = v.num(o.slew, `${path}.slew`, { min: 0, max: 1000 }) ?? 0;
  const gain = v.num(o.gain, `${path}.gain`, { min: -1000, max: 1000 }) ?? 0;
  let translate: ArticulationDef["translate"];
  if (o.translate !== undefined && o.translate !== null) {
    const t = v.obj(o.translate, `${path}.translate`);
    if (t) {
      translate = {
        vector: v.vec3(t.vector, `${path}.translate.vector`) ?? [0, 1, 0],
        distance: v.num(t.distance, `${path}.translate.distance`, { min: -100, max: 100 }) ?? 0,
      };
    }
  }
  const pivot = o.pivot === null || o.pivot === undefined ? null : v.vec3(o.pivot, `${path}.pivot`) ?? null;
  const autoPivot = v.bool(o.autoPivot, `${path}.autoPivot`) ?? false;
  const enabled = v.bool(o.enabled, `${path}.enabled`) ?? false;
  if (enabled && !objectName) v.err(`${path}.objectName`, "articulação habilitada sem nome de nó (o uuid não é estável entre carregamentos)");
  const confidence = v.num(o.confidence, `${path}.confidence`, { min: 0, max: 1, optional: true }) ?? undefined;
  // faixa de atuação no curso (keyframes): ausente = 0–100% (atual); fora da faixa ajusta com aviso
  let rangeStart: number | undefined;
  let rangeEnd: number | undefined;
  if (o.rangeStart !== undefined && o.rangeStart !== null) {
    if (typeof o.rangeStart === "number" && Number.isFinite(o.rangeStart)) {
      rangeStart = Math.min(0.99, Math.max(0, o.rangeStart));
      if (rangeStart !== o.rangeStart) v.warn(`${path}.rangeStart`, "início da faixa fora de 0..99% — ajustado ao limite");
    } else v.warn(`${path}.rangeStart`, "início da faixa inválido — ignorado, vale 0%");
  }
  if (o.rangeEnd !== undefined && o.rangeEnd !== null) {
    if (typeof o.rangeEnd === "number" && Number.isFinite(o.rangeEnd)) {
      rangeEnd = Math.min(1, Math.max((rangeStart ?? 0) + 0.01, o.rangeEnd));
      if (rangeEnd !== o.rangeEnd) v.warn(`${path}.rangeEnd`, "fim da faixa fora do curso — ajustado ao limite");
    } else v.warn(`${path}.rangeEnd`, "fim da faixa inválido — ignorado, vale 100%");
  }
  const keyframes = o.keyframes === undefined || o.keyframes === null ? undefined : sanitizeKeyframes(o.keyframes);
  if (o.keyframes !== undefined && o.keyframes !== null && !keyframes) v.warn(`${path}.keyframes`, "trilha de keyframes inválida — ignorada, vale o cálculo linear");
  const source = o.source === undefined ? undefined : v.oneOf(o.source, `${path}.source`, ["alias", "manual", "preset"] as const);
  // agrupamento em árvore (arrastar sobre outra no Laboratório); inválido = raiz
  const parentId = o.parentId === undefined || o.parentId === null ? undefined
    : (v.str(o.parentId, `${path}.parentId`, { re: ID_RE }) as string | undefined);
  const binding = sanitizeBinding(o.binding);
  if (o.binding !== undefined && o.binding !== null && !binding) {
    v.warn(`${path}.binding`, "vínculo com métrica inválido — ignorado, vale o canal da articulação");
  }
  return {
    id, label, channel, object, objectName, axis, reverse, neutral, min, max, slew, gain,
    ...(binding ? { binding } : {}),
    ...(translate ? { translate } : {}),
    pivot, autoPivot, enabled, manual: null,
    ...(rangeStart !== undefined ? { rangeStart } : {}),
    ...(rangeEnd !== undefined ? { rangeEnd } : {}),
    ...(keyframes ? { keyframes } : {}),
    ...(confidence !== undefined ? { confidence } : {}),
    ...(source ? { source } : {}),
    ...(parentId ? { parentId } : {}),
  };
}

function optNode(v: V, raw: unknown, path: string): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  return (v.str(raw, path) as string | undefined) ?? null;
}

/** Offset local do vínculo com o nó: tolerante (clamp + aviso, nunca invalida). */
function optNodeOffset(v: V, raw: unknown, path: string): Vec3 | undefined {
  if (raw === undefined || raw === null) return undefined;
  const { value, clamped } = clampVec3Tolerant(raw, NODE_OFFSET_LIMIT);
  if (!value) {
    v.warn(path, "offset do vínculo com o nó inválido — ignorado, vale zero (ponto na origem do nó)");
    return undefined;
  }
  if (clamped) v.warn(path, `offset do vínculo com o nó fora de ±${NODE_OFFSET_LIMIT} — ajustado ao limite`);
  return value;
}

/** Parâmetros de voo de aeronave nova: tudo opcional (padrões no runtime), faixas sãs. */
function validateCustomSpec(v: V, raw: unknown, required: boolean): CustomAircraftParams | undefined {
  if (raw === undefined || raw === null) {
    if (required) v.err("customSpec", "aeronave nova exige os parâmetros (nome, modelo, tanque, armadura, manobrabilidade…)");
    return undefined;
  }
  const o = v.obj(raw, "customSpec");
  if (!o) return undefined;
  const n = (k: string, min: number, max: number) => {
    const x = v.num(o[k], `customSpec.${k}`, { min, max, optional: true });
    return typeof x === "number" ? x : undefined;
  };
  const b = (k: string) => v.bool(o[k], `customSpec.${k}`, true);
  const t = (k: string, max = 120) => {
    const x = v.str(o[k], `customSpec.${k}`, { optional: true, max });
    return typeof x === "string" && x ? x : undefined;
  };
  const name = t("name") ?? "";
  const short = t("short", 40) ?? name;
  if (required && !name) v.err("customSpec.name", "informe o nome da aeronave nova");
  const panel = o.panel === undefined ? undefined : v.oneOf(o.panel, "customSpec.panel", ["mfd", "steam", "glass"] as const);
  const cockpitRaw = Array.isArray(o.cockpit) && o.cockpit.length === 2 ? o.cockpit : undefined;
  const loadRaw = o.loadout === undefined ? undefined : v.obj(o.loadout, "customSpec.loadout") ?? undefined;
  const cmRaw = o.cm === undefined ? undefined : v.obj(o.cm, "customSpec.cm") ?? undefined;
  const statsRaw = o.stats === undefined ? undefined : v.obj(o.stats, "customSpec.stats") ?? undefined;
  const colorsRaw = o.colors === undefined ? undefined : v.obj(o.colors, "customSpec.colors") ?? undefined;
  const li = (r: Record<string, unknown> | undefined, k: string, max: number) => {
    if (!r) return 0;
    const x = v.num(r[k], `customSpec.${k}`, { min: 0, max, int: true, optional: true });
    return typeof x === "number" ? x : 0;
  };
  const out: CustomAircraftParams = {
    name, short,
    role: t("role", 60), nation: t("nation", 60), panel,
    afterburner: b("afterburner"), fixedGear: b("fixedGear"),
    length: n("length", 2, 120), span: n("span", 2, 120), gearHeight: n("gearHeight", 0.2, 10),
    cockpit: cockpitRaw ? [Number(cockpitRaw[0]) || 0, Number(cockpitRaw[1]) || 0] : undefined,
    hp: n("hp", 1, 5000), mass: n("mass", 100, 500000), dryMass: n("dryMass", 50, 500000),
    fuelKg: n("fuelKg", 0, 200000), wingArea: n("wingArea", 2, 1000),
    thrust: n("thrust", 0, 2000000), abThrust: n("abThrust", 0, 3000000),
    maxSpeed: n("maxSpeed", 20, 1500), stallSpeed: n("stallSpeed", 5, 300),
    pitchRate: n("pitchRate", 0.05, 5), rollRate: n("rollRate", 0.05, 10), yawRate: n("yawRate", 0.02, 3),
    turnCoupling: n("turnCoupling", 0, 10), gLimit: n("gLimit", 1, 20),
    loadout: loadRaw ? { cannon: li(loadRaw, "cannon", 10000), bomb: li(loadRaw, "bomb", 100), missileIR: li(loadRaw, "missileIR", 100), missileRAD: li(loadRaw, "missileRAD", 100) } : undefined,
    gunsight: b("gunsight"), cd0: n("cd0", 0.001, 0.3), aStall: n("aStall", 0.05, 1.2),
    stab: n("stab", 0, 5), rollStab: n("rollStab", -2, 2), tailStrike: n("tailStrike", 0.02, 1),
    propeller: b("propeller"), supersonic: b("supersonic"),
    cm: cmRaw ? { flare: li(cmRaw, "flare", 1000), chaff: li(cmRaw, "chaff", 1000) } : undefined,
    topKmh: n("topKmh", 50, 5000), ceilingFt: n("ceilingFt", 1000, 100000),
    stats: statsRaw ? { speed: li(statsRaw, "speed", 100), agility: li(statsRaw, "agility", 100), firepower: li(statsRaw, "firepower", 100), armor: li(statsRaw, "armor", 100) } : undefined,
    colors: colorsRaw ? { body: li(colorsRaw, "body", 0xffffff), accent: li(colorsRaw, "accent", 0xffffff), canopy: li(colorsRaw, "canopy", 0xffffff) } : undefined,
    desc: t("desc", 600),
  };
  for (const k of Object.keys(out) as (keyof CustomAircraftParams)[]) if (out[k] === undefined) delete out[k];
  return out;
}

/**
 * Valida e NORMALIZA um manifesto. Nunca lança. Campos opcionais ausentes recebem
 * padrões seguros; campos inválidos geram `errors` (manifesto rejeitado).
 * `opts.nodeNames`: quando informado (validação no servidor com o JSON do GLB),
 * referências a nós inexistentes viram erro (articulações habilitadas) ou aviso.
 */
export function validateManifest(input: unknown, opts: { nodeNames?: Set<string>; clipNames?: Set<string>; textures?: Set<string> } = {}): ManifestValidation {
  const v = new V();
  let raw = input;
  if (typeof raw === "string") {
    if (raw.length > MANIFEST_LIMITS.maxBytes) return { ok: false, errors: [{ path: "$", message: "manifesto acima de 512 KB" }], warnings: [], manifest: null };
    try {
      raw = JSON.parse(raw);
    } catch {
      return { ok: false, errors: [{ path: "$", message: "JSON inválido" }], warnings: [], manifest: null };
    }
  }
  const o = v.obj(raw, "$");
  if (!o) return { ok: false, errors: v.errors, warnings: v.warnings, manifest: null };

  if (o.schema !== MANIFEST_SCHEMA) v.err("schema", `deve ser "${MANIFEST_SCHEMA}"`);
  if (o.schemaVersion !== MANIFEST_SCHEMA_VERSION) v.err("schemaVersion", `versão de schema suportada: ${MANIFEST_SCHEMA_VERSION}`);
  const id = isAircraftAssetId(o.id) ? o.id : (v.err("id", `deve ser uma aeronave existente (${CATALOG_AIRCRAFT_IDS.join(", ")}) ou nova (custom-<nome>)`), "f16");
  const customSpec = validateCustomSpec(v, o.customSpec, isCustomAircraftId(id));
  const name = (v.str(o.name, "name") as string | undefined) ?? "";
  if (o.model !== "model.glb") v.err("model", 'deve ser "model.glb" (caminho lógico fixo; o cliente não escolhe caminhos)');
  if (o.format !== "glb") v.err("format", 'formato suportado: "glb"');
  const version = (v.num(o.version, "version", { min: 0, max: 1e6, int: true }) as number | undefined) ?? 0;
  const scale = (v.num(o.scale, "scale", { min: 1e-5, max: 1e4 }) as number | undefined) ?? 1;
  const ori = v.obj(o.orientation ?? { x: 0, y: 0, z: 0 }, "orientation");
  const orientation = {
    x: (v.num(ori?.x, "orientation.x", { min: -360, max: 360 }) as number | undefined) ?? 0,
    y: (v.num(ori?.y, "orientation.y", { min: -360, max: 360 }) as number | undefined) ?? 0,
    z: (v.num(ori?.z, "orientation.z", { min: -360, max: 360 }) as number | undefined) ?? 0,
  };
  const alignment = o.alignment === undefined ? "auto" : v.oneOf(o.alignment, "alignment", ["auto", "manual"] as const) ?? "auto";
  const offset = o.offset === undefined ? ([0, 0, 0] as Vec3) : v.vec3(o.offset, "offset") ?? [0, 0, 0];
  const dim = v.obj(o.dimensions ?? { length: 0, wingspan: 0, height: 0 }, "dimensions");
  const dimensions = {
    length: (v.num(dim?.length, "dimensions.length", { min: 0, max: 1000 }) as number | undefined) ?? 0,
    wingspan: (v.num(dim?.wingspan, "dimensions.wingspan", { min: 0, max: 1000 }) as number | undefined) ?? 0,
    height: (v.num(dim?.height, "dimensions.height", { min: 0, max: 1000 }) as number | undefined) ?? 0,
  };

  // lab (LabConfig embutido)
  const labRaw = v.obj(o.lab ?? { preset: "none", articulations: [], clip: { idx: -1, speed: 1, loop: true } }, "lab");
  const preset = v.oneOf(labRaw?.preset ?? "none", "lab.preset", ["none", "fighter", "airliner", "propeller", "car", "generic"] as const) ?? "none";
  // manifesto antigo sem tipo de veículo = aeronave (compatibilidade)
  const vehicleType = v.oneOf(labRaw?.vehicleType ?? "aircraft", "lab.vehicleType", ["aircraft", "car", "generic"] as const) ?? "aircraft";
  const arts = v.arr(labRaw?.articulations ?? [], "lab.articulations", MANIFEST_LIMITS.maxArticulations)
    .map((a, i) => validateArticulation(v, a, `lab.articulations[${i}]`))
    .filter((a): a is ArticulationDef => a !== null);
  const ids = new Set<string>();
  arts.forEach((a, i) => {
    if (ids.has(a.id)) v.err(`lab.articulations[${i}].id`, "id duplicado");
    ids.add(a.id);
  });
  // árvore das articulações: ordem de árvore + pai válido (ciclo/órfão = raiz)
  const artsTree = normalizeTreeOrder(arts);
  arts.length = 0;
  arts.push(...artsTree);
  // elementos separados (nós novos nomeados no Inspector): saneamento
  // tolerante — manifesto antigo sem o campo = nenhuma separação
  const separations = sanitizeSeparations(labRaw?.separations);
  if (Array.isArray(labRaw?.separations) && separations.length < labRaw.separations.length) {
    v.warn("lab.separations", "separações inválidas foram descartadas na normalização");
  }
  const clipRaw = v.obj(labRaw?.clip ?? { idx: -1, speed: 1, loop: true }, "lab.clip");
  const clip = {
    idx: (v.num(clipRaw?.idx, "lab.clip.idx", { min: -1, max: 10000, int: true }) as number | undefined) ?? -1,
    speed: (v.num(clipRaw?.speed, "lab.clip.speed", { min: 0, max: 10 }) as number | undefined) ?? 1,
    loop: v.bool(clipRaw?.loop, "lab.clip.loop") ?? true,
  };

  // components: chave → nó
  const components: Record<string, string> = {};
  const compRaw = o.components === undefined ? {} : v.obj(o.components, "components") ?? {};
  for (const [k, val] of Object.entries(compRaw).slice(0, MANIFEST_LIMITS.maxNodesList)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(k)) {
      v.err(`components.${k}`, "chave inválida");
      continue;
    }
    const s = v.str(val, `components.${k}`);
    if (typeof s === "string") components[k] = s;
  }

  const animations = v.arr(o.animations ?? [], "animations", MANIFEST_LIMITS.maxPoints).map((a, i) => {
    const r = v.obj(a, `animations[${i}]`) ?? {};
    return {
      name: (v.str(r.name, `animations[${i}].name`) as string | undefined) ?? "",
      clip: (v.str(r.clip, `animations[${i}].clip`) as string | undefined) ?? "",
      loop: v.bool(r.loop, `animations[${i}].loop`) ?? true,
      speed: (v.num(r.speed, `animations[${i}].speed`, { min: 0, max: 10 }) as number | undefined) ?? 1,
      channel: r.channel === undefined || r.channel === null ? null : v.oneOf(r.channel, `animations[${i}].channel`, LAB_CHANNELS) ?? null,
    } satisfies ManifestAnimation;
  });

  const hardpoints = v.arr(o.hardpoints ?? [], "hardpoints", MANIFEST_LIMITS.maxPoints).map((h, i) => {
    const r = v.obj(h, `hardpoints[${i}]`) ?? {};
    const hp: ManifestHardpoint = {
      id: (v.str(r.id, `hardpoints[${i}].id`, { re: ID_RE }) as string | undefined) ?? `hp${i}`,
      kind: v.oneOf(r.kind, `hardpoints[${i}].kind`, HARDPOINT_KINDS) ?? "bomb",
      position: v.vec3(r.position, `hardpoints[${i}].position`) ?? [0, 0, 0],
      node: optNode(v, r.node, `hardpoints[${i}].node`),
    };
    const idx = v.num(r.index, `hardpoints[${i}].index`, { min: 0, max: 1000, int: true, optional: true });
    if (typeof idx === "number") hp.index = idx;
    return hp;
  });
  const emitters = v.arr(o.emitters ?? [], "emitters", MANIFEST_LIMITS.maxPoints).map((e, i) => {
    const r = v.obj(e, `emitters[${i}]`) ?? {};
    const em: ManifestEmitter = {
      id: (v.str(r.id, `emitters[${i}].id`, { re: ID_RE }) as string | undefined) ?? `em${i}`,
      kind: v.oneOf(r.kind, `emitters[${i}].kind`, EMITTER_KINDS) ?? "smoke",
      position: v.vec3(r.position, `emitters[${i}].position`) ?? [0, 0, 0],
      node: optNode(v, r.node, `emitters[${i}].node`),
    };
    const emOff = optNodeOffset(v, r.nodeOffset, `emitters[${i}].nodeOffset`);
    if (emOff) em.nodeOffset = emOff;
    if (r.direction !== undefined) em.direction = v.vec3(r.direction, `emitters[${i}].direction`) ?? undefined;
    const sc = v.num(r.scale, `emitters[${i}].scale`, { min: 0.01, max: 100, optional: true });
    if (typeof sc === "number") em.scale = sc;
    if (r.parentId !== undefined && r.parentId !== null) {
      const pid = v.str(r.parentId, `emitters[${i}].parentId`, { re: ID_RE }) as string | undefined;
      if (pid) em.parentId = pid;
    }
    return em;
  });
  const engines = v.arr(o.engines ?? [], "engines", MANIFEST_LIMITS.maxPoints).map((e, i) => {
    const r = v.obj(e, `engines[${i}]`) ?? {};
    const en: ManifestEngine = {
      id: (v.str(r.id, `engines[${i}].id`, { re: ID_RE }) as string | undefined) ?? `eng${i}`,
      position: v.vec3(r.position, `engines[${i}].position`) ?? [0, 0, 0],
      node: optNode(v, r.node, `engines[${i}].node`),
    };
    const enOff = optNodeOffset(v, r.nodeOffset, `engines[${i}].nodeOffset`);
    if (enOff) en.nodeOffset = enOff;
    const ab = v.bool(r.afterburner, `engines[${i}].afterburner`, true);
    if (ab !== undefined) en.afterburner = ab;
    const rad = v.num(r.radius, `engines[${i}].radius`, { min: 0, max: 100, optional: true });
    if (typeof rad === "number") en.radius = rad;
    return en;
  });
  const lights = v.arr(o.lights ?? [], "lights", MANIFEST_LIMITS.maxPoints).map((l, i) => {
    const r = v.obj(l, `lights[${i}]`) ?? {};
    const li: ManifestLight = {
      id: (v.str(r.id, `lights[${i}].id`, { re: ID_RE }) as string | undefined) ?? `light${i}`,
      kind: v.oneOf(r.kind, `lights[${i}].kind`, LIGHT_KINDS) ?? "nav",
      position: v.vec3(r.position, `lights[${i}].position`) ?? [0, 0, 0],
      node: optNode(v, r.node, `lights[${i}].node`),
    };
    const liOff = optNodeOffset(v, r.nodeOffset, `lights[${i}].nodeOffset`);
    if (liOff) li.nodeOffset = liOff;
    if (r.color !== undefined) li.color = (v.str(r.color, `lights[${i}].color`, { re: COLOR_RE }) as string | undefined) ?? undefined;
    if (r.direction !== undefined && r.direction !== null) {
      const d = v.obj(r.direction, `lights[${i}].direction`);
      const yaw = d?.yaw, pitch = d?.pitch;
      if (typeof yaw === "number" && Number.isFinite(yaw) && typeof pitch === "number" && Number.isFinite(pitch)) {
        const cy = Math.max(-180, Math.min(180, yaw));
        const cp = Math.max(-90, Math.min(90, pitch));
        if (cy !== yaw || cp !== pitch) v.warn(`lights[${i}].direction`, "direção fora da faixa (yaw ±180, pitch ±90) — ajustada ao limite");
        li.direction = { yaw: cy, pitch: cp };
      } else {
        v.warn(`lights[${i}].direction`, "direção inválida — ignorada, vale o padrão (frente e levemente para baixo)");
      }
    }
    if (r.intensity !== undefined && r.intensity !== null) {
      if (typeof r.intensity === "number" && Number.isFinite(r.intensity)) {
        const ci = clampLightIntensity(r.intensity);
        if (ci !== r.intensity) v.warn(`lights[${i}].intensity`, "intensidade fora de 0..3 (0%..300%) — ajustada ao limite");
        li.intensity = ci;
      } else {
        v.warn(`lights[${i}].intensity`, "intensidade inválida — ignorada, vale 100%");
      }
    }
    if (r.hdr !== undefined && r.hdr !== null) {
      if (typeof r.hdr === "boolean") li.hdr = r.hdr;
      else v.warn(`lights[${i}].hdr`, "lente HDR inválida — ignorada, vale ligada");
    }
    if (r.halo !== undefined && r.halo !== null) {
      if (typeof r.halo === "number" && Number.isFinite(r.halo)) {
        const ch = clampLightHalo(r.halo);
        if (ch !== r.halo) v.warn(`lights[${i}].halo`, "tamanho do halo fora de 0..3 (0%..300%) — ajustado ao limite");
        li.halo = ch;
      } else {
        v.warn(`lights[${i}].halo`, "tamanho do halo inválido — ignorado, vale 100%");
      }
    }
    if (r.enabled !== undefined && r.enabled !== null) {
      if (typeof r.enabled === "boolean") li.enabled = r.enabled;
      else v.warn(`lights[${i}].enabled`, "liga/desliga inválido — ignorado, vale ligada");
    }
    if (r.mode !== undefined && r.mode !== null) {
      if (r.mode === "omni" || r.mode === "directional") li.mode = r.mode;
      else v.warn(`lights[${i}].mode`, "modo inválido — ignorado, vale o padrão pelo tipo (pouso/táxi direcional, demais omni)");
    }
    if (r.coneAngle !== undefined && r.coneAngle !== null) {
      if (typeof r.coneAngle === "number" && Number.isFinite(r.coneAngle)) {
        const cc = clampLightCone(r.coneAngle);
        if (cc !== r.coneAngle) v.warn(`lights[${i}].coneAngle`, "foco fora de 3..75 graus — ajustado ao limite");
        li.coneAngle = cc;
      } else {
        v.warn(`lights[${i}].coneAngle`, "foco inválido — ignorado, vale 18 graus");
      }
    }
    if (r.hideSource !== undefined && r.hideSource !== null) {
      if (typeof r.hideSource === "boolean") li.hideSource = r.hideSource;
      else v.warn(`lights[${i}].hideSource`, "fonte invisível inválida — ignorada, vale fonte visível");
    }
    if (r.lensSize !== undefined && r.lensSize !== null) {
      if (typeof r.lensSize === "number" && Number.isFinite(r.lensSize)) {
        const cl = clampLightLens(r.lensSize);
        if (cl !== r.lensSize) v.warn(`lights[${i}].lensSize`, "tamanho da lente fora de 0,1..4 (10%..400%) — ajustado ao limite");
        li.lensSize = cl;
      } else {
        v.warn(`lights[${i}].lensSize`, "tamanho da lente inválido — ignorado, vale 100%");
      }
    }
    if (r.parentId !== undefined && r.parentId !== null) {
      const pid = v.str(r.parentId, `lights[${i}].parentId`, { re: ID_RE }) as string | undefined;
      if (pid) li.parentId = pid;
    }
    return li;
  });

  const lgRaw = v.obj(o.landingGear ?? { retractable: true, nodes: [] }, "landingGear") ?? {};
  const landingGear: ManifestLandingGear = {
    retractable: v.bool(lgRaw.retractable, "landingGear.retractable") ?? true,
    nodes: v.arr(lgRaw.nodes ?? [], "landingGear.nodes", MANIFEST_LIMITS.maxNodesList).map((n, i) => (v.str(n, `landingGear.nodes[${i}]`) as string | undefined) ?? "").filter(Boolean),
  };
  if (lgRaw.wheels !== undefined) landingGear.wheels = v.arr(lgRaw.wheels, "landingGear.wheels", MANIFEST_LIMITS.maxNodesList).map((n, i) => (v.str(n, `landingGear.wheels[${i}]`) as string | undefined) ?? "").filter(Boolean);
  const hide = v.bool(lgRaw.hideWhenRetracted, "landingGear.hideWhenRetracted", true);
  if (hide !== undefined) landingGear.hideWhenRetracted = hide;

  const materials = v.arr(o.materials ?? [], "materials", MANIFEST_LIMITS.maxNodesList).map((m, i) => {
    const r = v.obj(m, `materials[${i}]`) ?? {};
    const t = r.texture === undefined || r.texture === null ? null : (v.str(r.texture, `materials[${i}].texture`, { re: TEXTURE_RE }) as string | undefined) ?? null;
    const ref: ManifestMaterialRef = { name: (v.str(r.name, `materials[${i}].name`) as string | undefined) ?? "", texture: t };
    for (const k of ["roughness", "metalness", "opacity"] as const) {
      const val = r[k];
      if (val === undefined || val === null) continue;
      if (typeof val === "number" && Number.isFinite(val)) {
        const c = Math.max(0, Math.min(1, val));
        if (c !== val) v.warn(`materials[${i}].${k}`, "fora de 0..1 — ajustado ao limite");
        ref[k] = c;
      } else v.warn(`materials[${i}].${k}`, "inválido — ignorado, vale o valor do GLB");
    }
    return ref;
  });
  const lods = v.arr(o.lods ?? [], "lods", 8).map((l, i) => {
    const r = v.obj(l, `lods[${i}]`) ?? {};
    return {
      level: (v.num(r.level, `lods[${i}].level`, { min: 0, max: 7, int: true }) as number | undefined) ?? i,
      node: (v.str(r.node, `lods[${i}].node`) as string | undefined) ?? "",
      distance: (v.num(r.distance, `lods[${i}].distance`, { min: 0, max: 1e5 }) as number | undefined) ?? 0,
    };
  });
  const ckRaw = v.obj(o.cockpit ?? { eye: null, orientation: { pitch: 0, yaw: 0, roll: 0 }, fov: null, nodes: [] }, "cockpit") ?? {};
  const ckOri = v.obj(ckRaw.orientation ?? { pitch: 0, yaw: 0, roll: 0 }, "cockpit.orientation") ?? {};
  // olho da cabine tolerante: inválido = null (câmera padrão atual), absurdo =
  // clamp — aviso em pt-BR, nunca invalida a versão (manifesto antigo sem
  // cockpit.eye continua exatamente como antes)
  const eyeParsed = ckRaw.eye === undefined || ckRaw.eye === null
    ? { value: null as Vec3 | null, clamped: false }
    : clampVec3Tolerant(ckRaw.eye, COCKPIT_EYE_LIMIT);
  if (ckRaw.eye !== undefined && ckRaw.eye !== null && !eyeParsed.value) {
    v.warn("cockpit.eye", "posição da câmera do cockpit inválida — ignorada, vale a posição padrão atual do simulador");
  }
  if (eyeParsed.clamped) v.warn("cockpit.eye", `posição da câmera do cockpit fora de ±${COCKPIT_EYE_LIMIT} — ajustada ao limite`);
  const cockpit: ManifestCockpit = {
    eye: eyeParsed.value,
    orientation: {
      pitch: (v.num(ckOri.pitch, "cockpit.orientation.pitch", { min: -90, max: 90 }) as number | undefined) ?? 0,
      yaw: (v.num(ckOri.yaw, "cockpit.orientation.yaw", { min: -180, max: 180 }) as number | undefined) ?? 0,
      roll: (v.num(ckOri.roll, "cockpit.orientation.roll", { min: -180, max: 180 }) as number | undefined) ?? 0,
    },
    fov: ckRaw.fov === undefined ? null : (v.num(ckRaw.fov, "cockpit.fov", { min: 20, max: 120, nullable: true }) as number | null | undefined) ?? null,
    nodes: v.arr(ckRaw.nodes ?? [], "cockpit.nodes", MANIFEST_LIMITS.maxNodesList).map((n, i) => (v.str(n, `cockpit.nodes[${i}]`) as string | undefined) ?? "").filter(Boolean),
  };
  const textures = v.arr(o.textures ?? [], "textures", MANIFEST_LIMITS.maxTextures).map((t, i) => (v.str(t, `textures[${i}]`, { re: TEXTURE_RE }) as string | undefined) ?? "").filter(Boolean);
  const thumbnail = o.thumbnail === undefined || o.thumbnail === null ? null : (v.str(o.thumbnail, "thumbnail", { re: /^thumbnail\.(webp|png)$/ }) as string | undefined) ?? null;
  const createdAt = typeof o.createdAt === "string" && o.createdAt.length < 40 ? o.createdAt : new Date(0).toISOString();
  const notes = o.notes === undefined ? undefined : (v.str(o.notes, "notes", { max: 2000 }) as string | undefined);

  // árvores de luzes/exaustões: ordem de árvore + pai válido
  const emittersTree = normalizeTreeOrder(ensureUniqueTreeIds(emitters));
  emitters.length = 0;
  emitters.push(...emittersTree);
  const lightsTree = normalizeTreeOrder(ensureUniqueTreeIds(lights));
  lights.length = 0;
  lights.push(...lightsTree);

  // --------- consistência cruzada
  for (const m of materials) if (m.texture && !textures.includes(m.texture)) v.err("materials", `textura "${m.texture}" não listada em textures`);
  if (opts.textures) for (const t of textures) if (!opts.textures.has(t)) v.err("textures", `textura "${t}" não foi enviada`);
  if (opts.nodeNames) {
    // nó novo de uma separação não existe no GLB, mas nasce na carga do
    // modelo (reparenting) — articulação/luz presa a ele é válida
    const separatedNames = new Set(separations.flatMap((d) => [d.name, d.cut?.nameB ?? d.region?.nameB, d.restName].filter((n): n is string => Boolean(n))));
    const has = (n: string) => opts.nodeNames!.has(n) || separatedNames.has(n);
    for (const d of separations) {
      for (const src of d.sources) {
        if (!opts.nodeNames.has(src.name)) {
          v.warn("lab.separations", `separação "${d.name}": mesh de origem "${src.name}" não existe neste GLB — ela será ignorada na carga`);
        }
      }
    }
    arts.forEach((a, i) => {
      if (!a.enabled || !a.objectName || has(a.objectName)) return;
      if (a.objectName.startsWith("__")) {
        // nó sintético do visual (ex.: "__afterburner", criado ao abrir o GLB
        // do banco): não existe no arquivo e não é articulação de verdade.
        // Desabilita na normalização em vez de invalidar a versão inteira —
        // assim re-salvar/revalidar corrige configurações já gravadas assim.
        a.enabled = false;
        v.warn(`lab.articulations[${i}].objectName`, `"${a.objectName}" é um objeto interno do simulador, não um nó do GLB — articulação "${a.label}" desabilitada automaticamente; a aeronave continua válida`);
      } else {
        v.err(`lab.articulations[${i}].objectName`, `a articulação "${a.label}" aponta para o nó "${a.objectName}", que não existe neste GLB — no Inspector (aba LABORATÓRIO), selecione um nó existente para ela ou desabilite a articulação e salve de novo`);
      }
    });
    for (const [k, n] of Object.entries(components)) if (!has(n)) {
      v.warn(`components.${k}`, `nó "${n}" não existe no GLB — referência removida`);
      delete components[k];
    }
    // pontos livres (exaustão/heat haze, luz, motor, hardpoint): a posição no
    // referencial do modelo basta; nó ausente NÃO invalida — vira ponto livre
    const pts: [string, { node?: string | null; nodeOffset?: Vec3 }[]][] = [["hardpoints", hardpoints], ["emitters", emitters], ["engines", engines], ["lights", lights]];
    for (const [p, list] of pts) list.forEach((x, i) => {
      if (x.node && !has(x.node)) {
        v.warn(`${p}[${i}].node`, `ponto livre: o nó "${x.node}" não existe no GLB, então vale a posição configurada — isso não invalida a aeronave`);
        x.node = null;
        delete x.nodeOffset; // sem nó, o offset não tem referência
      }
    });
    lods.forEach((l, i) => {
      if (!has(l.node)) v.err(`lods[${i}].node`, `nó "${l.node}" não existe no GLB`);
    });
    for (const n of [...landingGear.nodes, ...cockpit.nodes]) if (!has(n)) v.warn("nodes", `nó "${n}" não existe no GLB`);
  }
  if (opts.clipNames) animations.forEach((a, i) => {
    if (!opts.clipNames!.has(a.clip)) v.warn(`animations[${i}].clip`, `clipe "${a.clip}" não existe no GLB`);
  });
  if (!arts.some((a) => a.enabled)) v.warn("lab.articulations", "nenhuma articulação habilitada — o modelo será exibido estático");

  const manifest: AircraftAssetManifest = {
    schema: MANIFEST_SCHEMA, schemaVersion: MANIFEST_SCHEMA_VERSION, id, name, model: "model.glb", format: "glb",
    version, scale, orientation, alignment, offset, dimensions, units: { length: "meters", angles: "degrees" },
    components, lab: { preset, vehicleType, articulations: arts, separations, clip }, animations, hardpoints, emitters, engines, lights,
    landingGear, materials, lods, cockpit, textures, thumbnail, createdAt,
    ...(customSpec ? { customSpec } : {}),
    ...(notes ? { notes } : {}),
  };
  return { ok: v.errors.length === 0, errors: v.errors, warnings: v.warnings, manifest: v.errors.length === 0 ? manifest : null };
}

// ---------------------------------------------------------------- conversões LabConfig ⇄ manifesto

/** nome semântico (como no exemplo do PRD) para cada articulação conhecida */
const COMPONENT_KEY: Record<string, string> = {
  "Aileron esquerdo": "aileronLeft", "Aileron direito": "aileronRight",
  "Profundor esquerdo": "elevatorLeft", "Profundor direito": "elevatorRight", Profundor: "elevator",
  Leme: "rudder", "Flap esquerdo": "flapsLeft", "Flap direito": "flapsRight", Flaps: "flaps",
  "Spoiler esquerdo": "spoilerLeft", "Spoiler direito": "spoilerRight", "Spoilers / freio aerodinâmico": "spoilers",
  "Trem dianteiro": "landingGearNose", "Trem principal esquerdo": "landingGearLeft", "Trem principal direito": "landingGearRight",
  "Trem de pouso": "landingGear", "Portas do trem": "gearDoors", Hélice: "propeller", "Fan / compressor": "fan",
  "Pós-combustão": "afterburner", Canopy: "canopy", Reversores: "reverser",
};

/** Deriva `components` (chave legível → nó) das articulações habilitadas. */
export function componentsFromArticulations(defs: ArticulationDef[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of defs) {
    if (!d.enabled || !d.objectName || d.objectName.startsWith("__")) continue;
    let key = COMPONENT_KEY[d.label] ?? d.channel;
    let n = 2;
    while (out[key] && out[key] !== d.objectName) key = `${COMPONENT_KEY[d.label] ?? d.channel}${n++}`;
    out[key] = d.objectName;
  }
  return out;
}

/** Converte o manifesto de volta ao LabConfig do PRD 02 (mesmo formato do laboratório). */
export function labConfigFromManifest(m: AircraftAssetManifest): LabConfig {
  return {
    version: 1,
    aircraftId: m.id,
    name: m.name,
    preset: m.lab.preset,
    vehicleType: m.lab.vehicleType ?? "aircraft",
    articulations: normalizeTreeOrder(m.lab.articulations.map((a) => ({ ...a, manual: null }))),
    separations: sanitizeSeparations(m.lab.separations),
    clip: { ...m.lab.clip },
    updatedAt: Date.parse(m.createdAt) || 0,
  };
}

export interface ManifestDraftInput {
  aircraftId: string;
  customSpec?: CustomAircraftParams;
  name: string;
  lab: LabConfig;
  scale: number;
  orientation: { x: number; y: number; z: number };
  dimensions: { length: number; wingspan: number; height: number };
  clips?: string[];
  points?: Partial<Pick<AircraftAssetManifest, "hardpoints" | "emitters" | "engines" | "lights" | "landingGear" | "materials" | "lods" | "cockpit" | "textures">>;
  thumbnail?: string | null;
}

/** Monta um manifesto a partir do estado do Inspector/Laboratório (sem formato paralelo). */
export function manifestFromLab(input: ManifestDraftInput): AircraftAssetManifest {
  const arts = normalizeTreeOrder(input.lab.articulations.map((a) => ({ ...a, manual: null })));
  const p = input.points ?? {};
  return {
    schema: MANIFEST_SCHEMA,
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    id: input.aircraftId,
    name: input.name.slice(0, MANIFEST_LIMITS.maxString),
    model: "model.glb",
    format: "glb",
    version: 0,
    scale: input.scale,
    orientation: { ...input.orientation },
    alignment: "auto",
    offset: [0, 0, 0],
    dimensions: { ...input.dimensions },
    units: { length: "meters", angles: "degrees" },
    components: componentsFromArticulations(arts),
    lab: { preset: input.lab.preset, vehicleType: input.lab.vehicleType ?? "aircraft", articulations: arts, separations: sanitizeSeparations(input.lab.separations), clip: { ...input.lab.clip } },
    animations: (input.clips ?? []).filter(Boolean).map((c) => ({ name: c, clip: c, loop: true, speed: 1, channel: null })),
    hardpoints: p.hardpoints ?? [],
    emitters: normalizeTreeOrder(ensureUniqueTreeIds(p.emitters ?? [])),
    engines: p.engines ?? [],
    lights: normalizeTreeOrder(ensureUniqueTreeIds(p.lights ?? [])),
    landingGear: p.landingGear ?? { retractable: true, nodes: [] },
    materials: p.materials ?? [],
    lods: p.lods ?? [],
    cockpit: p.cockpit ?? { eye: null, orientation: { pitch: 0, yaw: 0, roll: 0 }, fov: null, nodes: [] },
    textures: p.textures ?? [],
    thumbnail: input.thumbnail ?? null,
    createdAt: new Date().toISOString(),
    ...(input.customSpec ? { customSpec: input.customSpec } : {}),
  };
}
