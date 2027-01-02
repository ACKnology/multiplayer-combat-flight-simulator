/**
 * Mecanismo CANÔNICO de articulações visuais (PRD 02).
 *
 * Usado tanto pelo LABORATÓRIO do Inspector quanto pela camada visual da simulação
 * (`visual.ts` → `buildGlbVisual`), garantindo que não existam duas implementações
 * incompatíveis. Não implementa física: apenas converte estados/comandos
 * normalizados ( vindos do motor de voo ou dos controles do laboratório ) em
 * rotações/translações de nós do modelo.
 *
 * Características:
 *  - grupo-pivô intermediário (`attach`) sem alterar a geometria original;
 *  - eixo arbitrário, neutro/min/máx em graus, inversão, ganho e slew;
 *  - um comando → múltiplos objetos; objetos independentes por articulação;
 *  - restauração completa da hierarquia no dispose;
 *  - serialize/deserialize para config de sessão e exportação.
 */
import * as THREE from "three";
import { sanitizeSeparations, type SeparationDef } from "./separationDef";
import { normalizeMetric, sanitizeBinding, stickTilt, type MetricBindingSpec } from "./metricBinding";
export type { MetricBindingSpec };
import {
  distributeCourseRanges, moveTreeItem, normalizeTreeOrder, sanitizeTree,
  subtreeIds, treeRootId, type DropZone,
} from "./elementTree";

export type { SeparationDef };

export type LabChannel =
  | "aileron" | "elevator" | "rudder" | "flaps" | "spoiler" | "gear"
  | "gearNose" | "gearLeft" | "gearRight"
  | "throttle" | "afterburner" | "propeller" | "reverser"
  | "canopy" | "doors" | "brake" | "custom"
  // veículos em geral (generalismo do Inspector, 31/12/2026): carro e outros
  | "steering" | "wheel" | "hood";

/** Tipo de veículo do modelo no Inspector/catálogo. Ausente = "aircraft" (registros antigos). */
export type VehicleType = "aircraft" | "car" | "generic";

/** Estado normalizado que o motor de voo / laboratório envia. Todos 0..1 salvo aileron/elevator/rudder (-1..1). */
export interface ArticulationState {
  aileron?: number;
  elevator?: number;
  rudder?: number;
  flaps?: number;
  spoiler?: number;
  gear?: number; // 1 = baixado (comando geral / portas)
  /** posição por perna (trem por perna, gearLegs.ts); ausente = usa `gear` */
  gearNose?: number;
  gearLeft?: number;
  gearRight?: number;
  throttle?: number;
  afterburner?: number;
  propeller?: number; // rotação acumulada em radianos
  reverser?: number;
  canopy?: number;
  doors?: number;
  brake?: number;
  /** direção/esterçamento -1..1 (carro) */
  steering?: number;
  /** giro das rodas, rotação acumulada em radianos (carro) */
  wheel?: number;
  /** capô 0..1 (carro) */
  hood?: number;
  /** métricas da simulação p/ vínculos elemento↔métrica (metricBinding.ts) */
  metrics?: Record<string, number | undefined>;
}

export interface ArticulationDef {
  id: string;
  label: string;
  channel: LabChannel;
  /** uuid do nó (preferido) ou nome (fallback) */
  object: string;
  objectName: string;
  axis: [number, number, number];
  reverse: boolean;
  neutral: number; // graus
  min: number;
  max: number;
  slew: number; // 1/s (0 = instantâneo)
  gain: number; // multiplicador do comando
  /** translação linear (trem) em vez de rotação */
  translate?: { vector: [number, number, number]; distance: number };
  /** pivô manual em coordenadas locais do pai; null = usa o próprio nó */
  pivot: [number, number, number] | null;
  /** cria grupo-pivô automaticamente na base geométrica do nó */
  autoPivot: boolean;
  enabled: boolean;
  /** valor manual -1..1 (modo laboratório) */
  manual: number | null;
  /**
   * Faixa de atuação dentro do curso do acionamento (keyframes de mecanismos
   * dependentes): frações 0..1 do curso em que ESTE elemento atua. Ex.:
   * portas 0–40%, trem 40–75%, trava 75–100%. Fora da faixa o elemento fica
   * parado no extremo correspondente. Ausente = 0–100% (comportamento atual).
   */
  rangeStart?: number;
  rangeEnd?: number;
  /**
   * Trilha de keyframes do MESMO nó numa única animação: ângulo (graus) em
   * frações do curso do comando, interpolação linear entre pontos.
   * Ex.: porta do trem fechada→aberta→fechada→aberta→fechada sincronizada
   * ao curso do trem: [{0,0},{0.2,90},{0.45,0},{0.55,0},{0.8,90},{1,0}].
   * Presente (≥2 pontos), manda no ângulo (neutro/ganho viram referência).
   */
  keyframes?: { at: number; value: number }[];
  /**
   * Agrupamento em árvore no Laboratório: id da articulação-pai na mesma
   * lista (arrastar sobre outra agrupa). A ORDEM é a ordem do array.
   * Elementos da mesma árvore fazem parte do mesmo movimento: mesmo canal
   * e o curso 0–100% distribuído em fatias sequenciais entre eles
   * (ver applyTreeCourse). Ausente/null = raiz (configs antigas).
   */
  parentId?: string | null;
  confidence?: number;
  source?: "alias" | "manual" | "preset";
  /**
   * Vínculo elemento↔métrica da simulação (metricBinding.ts): presente, o
   * comando vem da métrica (ou do manche 2 eixos) em vez do canal; limites
   * de atuação continuam em neutral/min/max/gain/reverse/axis/pivot.
   */
  binding?: MetricBindingSpec;
  /** prévia manual do manche 2 eixos (não persiste) */
  manualStick?: { pitch: number; roll: number } | null;
}

/** Estado bruto do motor de voo (mesma forma de `AircraftState` do controller). */
export interface FlightVisualState {
  rollIn: number; pitchIn: number; yawIn: number;
  flaps: number; spoilerPos: number; gearPos: number; gearDown: boolean;
  /** posição de cada perna do trem; ausente = todas seguem gearPos */
  gearLegPos?: { nose: number; left: number; right: number };
  eng: number; propAngle?: number; mainRotorAngle?: number; tailRotorAngle?: number;
  reverser?: number; door?: number;
  /** métricas extras do voo (manete, N1, instrumentos…) p/ os vínculos */
  metrics?: Record<string, number | undefined>;
}

/** Conversão ÚNICA dos estados físicos do simulador → canais de articulação visual.
 *  Usada pelo laboratório E pela camada visual da simulação (sem duas implementações). */
export function toArticulationState(s: FlightVisualState, dt = 0): ArticulationState {
  return {
    aileron: s.rollIn,
    elevator: s.pitchIn,
    rudder: s.yawIn,
    flaps: s.flaps,
    spoiler: s.spoilerPos,
    gear: s.gearPos,
    gearNose: s.gearLegPos?.nose ?? s.gearPos,
    gearLeft: s.gearLegPos?.left ?? s.gearPos,
    gearRight: s.gearLegPos?.right ?? s.gearPos,
    throttle: s.eng,
    afterburner: s.eng > 0.9 ? 1 : 0,
    propeller: s.propAngle ?? s.mainRotorAngle ?? s.eng * Math.max(dt, 0) * 20,
    reverser: s.reverser ?? 0,
    canopy: s.door ?? 0,
    doors: s.door ?? 0,
    brake: s.spoilerPos,
    metrics: {
      stickPitch: s.pitchIn, stickRoll: s.rollIn, rudderPedals: s.yawIn,
      throttleLever: s.eng, n1: s.eng, propRpm: s.eng,
      flaps: s.flaps, gear: s.gearPos, spoiler: s.spoilerPos, brake: s.spoilerPos,
      canopy: s.door ?? 0, reverser: s.reverser ?? 0,
      ...(s.metrics ?? {}),
    },
  };
}

export interface LabConfig {
  version: 1;
  aircraftId: string;
  name: string;
  preset: "none" | "fighter" | "airliner" | "propeller" | "car" | "generic";
  /** tipo de veículo; ausente em configs antigas = "aircraft" */
  vehicleType?: VehicleType;
  articulations: ArticulationDef[];
  /** elementos separados pelo usuário (nós novos nomeados); ausente = nenhum (configs antigas) */
  separations?: SeparationDef[];
  clip: { idx: number; speed: number; loop: boolean };
  updatedAt: number;
}

/** Catálogo de componentes aeronáuticos suportados (todos opcionais). */
export const LAB_GROUPS: {
  key: string; label: string; channel: LabChannel; aliases: RegExp; axis: [number, number, number];
  min: number; max: number; gain: number; group: string;
  /** vínculo elemento↔métrica sugerido junto (manche/manete/controles de motor) */
  binding?: MetricBindingSpec;
}[] = [
  { key: "stick", label: "Manche (2 eixos)", channel: "custom", aliases: /^(stick|manche|control[_.\- ]?stick|joystick|yoke|sidestick)$/i, axis: [1, 0, 0], min: -22, max: 22, gain: 22, group: "Cabine", binding: { kind: "stick2d", metric: "stickPitch", maxTiltDeg: 22 } },
  { key: "throttleLever", label: "Manete de potência", channel: "throttle", aliases: /^(throttle[_.\- ]?lever|manete|power[_.\- ]?lever|throttle[_.\- ]?quadrant)$/i, axis: [1, 0, 0], min: 0, max: 40, gain: 40, group: "Cabine", binding: { kind: "metric", metric: "throttleLever", inputMin: 0, inputMax: 1 } },
  { key: "mixtureLever", label: "Manete de mistura", channel: "custom", aliases: /^(mixture[_.\- ]?lever|mistura)$/i, axis: [1, 0, 0], min: 0, max: 40, gain: 40, group: "Cabine", binding: { kind: "metric", metric: "mixture", inputMin: 0, inputMax: 1 } },
  { key: "carbHeatLever", label: "Aquecimento do carburador", channel: "custom", aliases: /^(carb[_.\- ]?heat|carburador)$/i, axis: [1, 0, 0], min: 0, max: 40, gain: 40, group: "Cabine", binding: { kind: "metric", metric: "carbHeat", inputMin: 0, inputMax: 1 } },
  { key: "chokeLever", label: "Afogador", channel: "custom", aliases: /^(choke|afogador)$/i, axis: [1, 0, 0], min: 0, max: 40, gain: 40, group: "Cabine", binding: { kind: "metric", metric: "choke", inputMin: 0, inputMax: 1 } },
  { key: "propPitchLever", label: "Manete de passo da hélice", channel: "custom", aliases: /^(prop[_.\- ]?pitch[_.\- ]?lever|passo[_.\- ]?helice)$/i, axis: [1, 0, 0], min: 0, max: 40, gain: 40, group: "Cabine", binding: { kind: "metric", metric: "propPitch", inputMin: 0, inputMax: 1 } },
  { key: "rudderPedals", label: "Pedais do leme", channel: "rudder", aliases: /^(rudder[_.\- ]?pedals?|pedais)$/i, axis: [1, 0, 0], min: -20, max: 20, gain: 20, group: "Cabine", binding: { kind: "metric", metric: "rudderPedals", inputMin: -1, inputMax: 1 } },
  { key: "aileronLeft", label: "Aileron esquerdo", channel: "aileron", aliases: /^(aileron[_\-.]?l(eft)?|l(eft)[_\-.]?aileron|ail[_\-.]?l|esq[_\-.]?aileron)$/i, axis: [1, 0, 0], min: -20, max: 20, gain: 20, group: "Superfícies" },
  { key: "aileronRight", label: "Aileron direito", channel: "aileron", aliases: /^(aileron[_\-.]?r(ight)?|r(ight)[_\-.]?aileron|ail[_\-.]?r|dir[_\-.]?aileron)$/i, axis: [1, 0, 0], min: -20, max: 20, gain: 20, group: "Superfícies" },
  { key: "elevatorLeft", label: "Profundor esquerdo", channel: "elevator", aliases: /^(elevator[_\-.]?l(eft)?|elev[_\-.]?l|l(eft)[_\-.]?elevator)$/i, axis: [1, 0, 0], min: -25, max: 25, gain: 25, group: "Superfícies" },
  { key: "elevatorRight", label: "Profundor direito", channel: "elevator", aliases: /^(elevator[_\-.]?r(ight)?|elev[_\-.]?r|r(ight)[_\-.]?elevator)$/i, axis: [1, 0, 0], min: -25, max: 25, gain: 25, group: "Superfícies" },
  { key: "elevator", label: "Profundor", channel: "elevator", aliases: /^(elevator|elev|profundor|horizontal[_\-.]?stab[_\-.]?elev)$/i, axis: [1, 0, 0], min: -25, max: 25, gain: 25, group: "Superfícies" },
  { key: "rudder", label: "Leme", channel: "rudder", aliases: /^(rudder|leme|vertical[_\-.]?rudder|fin[_\-.]?rudder|rud)$/i, axis: [0, 1, 0], min: -25, max: 25, gain: 25, group: "Superfícies" },
  { key: "flapLeft", label: "Flap esquerdo", channel: "flaps", aliases: /^(flap[_\-.]?l(eft)?|l(eft)[_\-.]?flap|flaps?[_\-.]?l)$/i, axis: [1, 0, 0], min: 0, max: -35, gain: 35, group: "Superfícies" },
  { key: "flapRight", label: "Flap direito", channel: "flaps", aliases: /^(flap[_\-.]?r(ight)?|r(ight)[_\-.]?flap|flaps?[_\-.]?r)$/i, axis: [1, 0, 0], min: 0, max: -35, gain: 35, group: "Superfícies" },
  { key: "flap", label: "Flaps", channel: "flaps", aliases: /^(flaps?|flap[_\-.]?surface)$/i, axis: [1, 0, 0], min: 0, max: -35, gain: 35, group: "Superfícies" },
  { key: "spoilerLeft", label: "Spoiler esquerdo", channel: "spoiler", aliases: /^(spoiler[_\-.]?l(eft)?|speed[_\-.]?brake[_\-.]?l|airbrake[_\-.]?l|l(eft)[_\-.]?spoiler)$/i, axis: [1, 0, 0], min: 0, max: 55, gain: 55, group: "Superfícies / freios" },
  { key: "spoilerRight", label: "Spoiler direito", channel: "spoiler", aliases: /^(spoiler[_\-.]?r(ight)?|speed[_\-.]?brake[_\-.]?r|airbrake[_\-.]?r|r(ight)[_\-.]?spoiler)$/i, axis: [1, 0, 0], min: 0, max: 55, gain: 55, group: "Superfícies / freios" },
  { key: "spoiler", label: "Spoilers / freio aerodinâmico", channel: "spoiler", aliases: /^(spoilers?|speed[_\-.]?brakes?|airbrakes?)$/i, axis: [1, 0, 0], min: 0, max: 55, gain: 55, group: "Superfícies / freios" },
  { key: "gearNose", label: "Trem dianteiro", channel: "gearNose", aliases: /^(nose[_\-.]?gear|gear[_\-.]?nose|front[_\-.]?gear|bequilha)$/i, axis: [1, 0, 0], min: 0, max: 90, gain: 90, group: "Trem de pouso" },
  { key: "gearLeft", label: "Trem principal esquerdo", channel: "gearLeft", aliases: /^(main[_\-.]?gear[_\-.]?l(eft)?|gear[_\-.]?l|l(eft)[_\-.]?gear)$/i, axis: [1, 0, 0], min: 0, max: 90, gain: 90, group: "Trem de pouso" },
  { key: "gearRight", label: "Trem principal direito", channel: "gearRight", aliases: /^(main[_\-.]?gear[_\-.]?r(ight)?|gear[_\-.]?r|r(ight)[_\-.]?gear)$/i, axis: [1, 0, 0], min: 0, max: 90, gain: 90, group: "Trem de pouso" },
  { key: "gear", label: "Trem de pouso", channel: "gear", aliases: /^(gear|landing[_\-.]?gear|trem)$/i, axis: [1, 0, 0], min: 0, max: 90, gain: 90, group: "Trem de pouso" },
  { key: "gearDoor", label: "Portas do trem", channel: "gear", aliases: /^(gear[_\-.]?doors?|doors?[_\-.]?gear|gear[_\-.]?bay)$/i, axis: [1, 0, 0], min: 0, max: 75, gain: 75, group: "Trem de pouso" },
  { key: "steeringWheel", label: "Volante / direção", channel: "steering", aliases: /^(steering[_\-.]?wheel|steering|volante|direcao)$/i, axis: [0, 0, 1], min: -35, max: 35, gain: 35, group: "Carro" },
  { key: "wheelFL", label: "Roda dianteira esquerda", channel: "wheel", aliases: /^(wheel[_\-.]?(fl|front[_\-.]?left)|roda[_\-.]?(de|dianteira[_\-.]?esq))$/i, axis: [1, 0, 0], min: 0, max: 360, gain: 1, group: "Carro" },
  { key: "wheelFR", label: "Roda dianteira direita", channel: "wheel", aliases: /^(wheel[_\-.]?(fr|front[_\-.]?right)|roda[_\-.]?(dd|dianteira[_\-.]?dir))$/i, axis: [1, 0, 0], min: 0, max: 360, gain: 1, group: "Carro" },
  { key: "wheelRL", label: "Roda traseira esquerda", channel: "wheel", aliases: /^(wheel[_\-.]?(rl|rear[_\-.]?left)|roda[_\-.]?(te|traseira[_\-.]?esq))$/i, axis: [1, 0, 0], min: 0, max: 360, gain: 1, group: "Carro" },
  { key: "wheelRR", label: "Roda traseira direita", channel: "wheel", aliases: /^(wheel[_\-.]?(rr|rear[_\-.]?right)|roda[_\-.]?(td|traseira[_\-.]?dir))$/i, axis: [1, 0, 0], min: 0, max: 360, gain: 1, group: "Carro" },
  { key: "carDoorLeft", label: "Porta esquerda (carro)", channel: "doors", aliases: /^(door[_\-.]?(l|left|driver)|porta[_\-.]?(esq|motorista))$/i, axis: [0, 1, 0], min: 0, max: 70, gain: 70, group: "Carro" },
  { key: "carDoorRight", label: "Porta direita (carro)", channel: "doors", aliases: /^(door[_\-.]?(r|right|passenger)|porta[_\-.]?(dir|passageiro))$/i, axis: [0, 1, 0], min: 0, max: 70, gain: 70, group: "Carro" },
  { key: "hood", label: "Capô", channel: "hood", aliases: /^(hood|bonnet|capo)$/i, axis: [1, 0, 0], min: 0, max: 55, gain: 55, group: "Carro" },
  { key: "trunk", label: "Porta-malas", channel: "doors", aliases: /^(trunk|boot|porta[_\-.]?malas|tampa[_\-.]?traseira)$/i, axis: [1, 0, 0], min: 0, max: 70, gain: 70, group: "Carro" },
  { key: "wheel", label: "Rodas", channel: "custom", aliases: /^(wheels?|rodas?|tire|tyre)$/i, axis: [0, 0, 1], min: 0, max: 360, gain: 360, group: "Trem de pouso" },
  { key: "strut", label: "Amortecedores", channel: "custom", aliases: /^(struts?|amort[_\-.]?ecedores?|oleo|shock)$/i, axis: [0, 1, 0], min: 0, max: 10, gain: 10, group: "Trem de pouso" },
  { key: "propeller", label: "Hélice", channel: "propeller", aliases: /^(prop(eller)?|helice|prop[_\-.]?blade|helix)$/i, axis: [0, 0, 1], min: 0, max: 360, gain: 1, group: "Motor" },
  { key: "fan", label: "Fan / compressor", channel: "propeller", aliases: /^(fan|compressor|n1|turbina)$/i, axis: [0, 0, 1], min: 0, max: 360, gain: 1, group: "Motor" },
  { key: "exhaust", label: "Escapamento", channel: "throttle", aliases: /^(exhaust|escapamento|nozzle|bocal)$/i, axis: [1, 0, 0], min: 0, max: 15, gain: 15, group: "Motor" },
  { key: "afterburner", label: "Pós-combustão", channel: "afterburner", aliases: /^(afterburner|ab|pos[_\-.]?combustao|reheat|chama)$/i, axis: [1, 0, 0], min: 0, max: 100, gain: 100, group: "Motor" },
  { key: "smoke", label: "Emissores de fumaça", channel: "throttle", aliases: /^(smoke|fumaca|smoke[_\-.]?emitter|exhaust[_\-.]?smoke)$/i, axis: [1, 0, 0], min: 0, max: 100, gain: 100, group: "Motor" },
  { key: "canopy", label: "Canopy", channel: "canopy", aliases: /^(canopy|cupula|cobertura|cockpit[_\-.]?glass)$/i, axis: [1, 0, 0], min: 0, max: 65, gain: 65, group: "Outros" },
  { key: "door", label: "Portas / compartimentos", channel: "doors", aliases: /^(doors?|hatch|compartimento|bay|escotilha|weapon[_\-.]?bay)$/i, axis: [0, 1, 0], min: 0, max: 90, gain: 90, group: "Outros" },
  { key: "brake", label: "Freio aerodinâmico", channel: "brake", aliases: /^(brakes?|freio|airbrake|speedbrake)$/i, axis: [1, 0, 0], min: 0, max: 45, gain: 45, group: "Outros" },
  { key: "reverser", label: "Reversores", channel: "reverser", aliases: /^(reverser|reverse[_\-.]?thrust|reverso)$/i, axis: [1, 0, 0], min: 0, max: 60, gain: 60, group: "Outros" },
];

export const STATE_CHANNELS: LabChannel[] = [
  "aileron", "elevator", "rudder", "flaps", "spoiler", "gear", "gearNose", "gearLeft", "gearRight", "throttle", "afterburner", "propeller", "reverser", "canopy", "doors", "brake", "custom", "steering", "wheel", "hood",
];

const clamp = THREE.MathUtils.clamp;

let uid = 0;
const nextId = () => `art-${++uid}-${Math.random().toString(36).slice(2, 8)}`;

function defFromGroup(
  g: (typeof LAB_GROUPS)[number],
  obj: THREE.Object3D,
  source: ArticulationDef["source"],
  confidence: number
): ArticulationDef {
  // ailerons/flaps/spoilers/gear em lados opostos: sentido invertido por padrão no lado direito
  const rightSide = /(Right|_R$|r$)/i.test(g.key);
  return {
    id: nextId(), label: g.label, channel: g.channel,
    object: obj.uuid, objectName: obj.name || "(sem nome)",
    axis: [...g.axis] as [number, number, number],
    // grupos com deflexão no sentido negativo (ex.: flaps min 0 / máx −35°): o comando positivo
    // precisa ser invertido, senão o clamp [máx, mín] zera a deflexão (correção PRD 03)
    reverse: (rightSide && ["aileron", "spoiler"].includes(g.channel)) || g.max < g.min,
    neutral: 0, min: g.min, max: g.max, gain: g.gain, slew: 8,
    pivot: null, autoPivot: source !== "manual", enabled: true, manual: null,
    confidence, source,
    ...(g.binding ? { binding: { ...g.binding } } : {}),
  };
}

const canon = (s: string) => s.toLowerCase().replace(/[\s\-_.]/g, "");

/** Descoberta automática de articulações por nome de nó (confiança informada). */
export function suggestArticulations(root: THREE.Object3D): ArticulationDef[] {
  const out: ArticulationDef[] = [];
  const used = new Set<string>();
  root.traverse((o) => {
    // nós sintéticos do visual (__afterburner, __light_*, __gear_proxy…) não
    // existem no arquivo GLB: nunca viram articulação (senão o manifesto salvo
    // referencia um nó inexistente e a versão nasce inválida no catálogo)
    if (!o.name || o.name.startsWith("__")) return;
    for (const g of LAB_GROUPS) {
      if (used.has(o.uuid)) break;
      const nm = canon(o.name);
      const exact = g.aliases.test(o.name) || g.aliases.test(nm);
      const loose = !exact && nm.length >= 4 && canon(g.key).startsWith(nm);
      if (!exact && !loose) continue;
      out.push(defFromGroup(g, o, "alias", exact ? 0.95 : 0.55));

      used.add(o.uuid);
      break;
    }
  });
  return out;
}

/** Presets iniciais — nunca impositivos: geram defs só para os nós encontrados. */
export const PRESETS: Record<"fighter" | "airliner" | "propeller" | "car" | "generic", string[]> = {
  car: ["steeringWheel", "wheelFL", "wheelFR", "wheelRL", "wheelRR", "carDoorLeft", "carDoorRight", "hood", "trunk"],
  generic: ["door", "wheel"],
  fighter: ["aileronLeft", "aileronRight", "elevatorLeft", "elevatorRight", "rudder", "flapLeft", "flapRight", "spoiler", "gearNose", "gearLeft", "gearRight", "gearDoor", "afterburner", "canopy"],
  airliner: ["aileronLeft", "aileronRight", "elevatorLeft", "elevatorRight", "rudder", "flapLeft", "flapRight", "spoiler", "gearNose", "gearLeft", "gearRight", "gearDoor", "reverser", "fan"],
  propeller: ["aileronLeft", "aileronRight", "elevator", "rudder", "flapLeft", "flapRight", "gear", "gearNose", "propeller", "door", "canopy"],
};

export function presetArticulations(root: THREE.Object3D, preset: "fighter" | "airliner" | "propeller" | "car" | "generic"): ArticulationDef[] {
  const keys = PRESETS[preset];
  const out: ArticulationDef[] = [];
  const byKey = new Map(LAB_GROUPS.map((g) => [g.key, g]));
  const nodes: THREE.Object3D[] = [];
  root.traverse((o) => { if (!o.name.startsWith("__")) nodes.push(o); });
  for (const k of keys) {
    const g = byKey.get(k);
    if (!g) continue;
    // correspondência por chave ("Aileron_L" etc.), senão deixa espaço em branco (manual)
    const rx = new RegExp(g.aliases.source.replace(/^\^|\$$/g, ""), "i");
    const obj = nodes.find((o) => o.name && (g.aliases.test(o.name) || rx.test(o.name)));
    if (obj) out.push(defFromGroup(g, obj, "preset", 0.8));
    else {
      out.push({
        ...defFromGroup(g, root, "preset", 0),
        object: "", objectName: "(selecione o objeto)", enabled: false, confidence: 0,
      });
    }
  }
  return out;
}

/** canais bipolares (-1..1); os demais são curso 0..1 */
const BIPOLAR_CHANNELS: LabChannel[] = ["aileron", "elevator", "rudder", "steering"];

/** faixa de atuação saneada (0..1, fim > início); ausente = curso inteiro */
export function articulationRange(d: Pick<ArticulationDef, "rangeStart" | "rangeEnd">): { start: number; end: number } {
  const start = typeof d.rangeStart === "number" && Number.isFinite(d.rangeStart)
    ? Math.min(0.99, Math.max(0, d.rangeStart)) : 0;
  const end = typeof d.rangeEnd === "number" && Number.isFinite(d.rangeEnd)
    ? Math.min(1, Math.max(start + 0.01, d.rangeEnd)) : 1;
  return { start, end };
}

/** progresso 0..1 do elemento dentro da sua faixa, dado o curso t (0..1) do acionamento */
export function rangeProgress(d: Pick<ArticulationDef, "rangeStart" | "rangeEnd">, t: number): number {
  const { start, end } = articulationRange(d);
  return clamp((clamp(t, 0, 1) - start) / (end - start), 0, 1);
}

/** keyframes saneados: ordenados, at em 0..1 sem duplicar, ângulo limitado */
export function sanitizeKeyframes(raw: unknown): { at: number; value: number }[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const pts = raw
    .filter((k): k is { at: number; value: number } =>
      !!k && typeof k === "object" && Number.isFinite((k as { at?: unknown }).at) && Number.isFinite((k as { value?: unknown }).value))
    .map((k) => ({ at: clamp(k.at, 0, 1), value: clamp(k.value, -360, 360) }))
    .sort((a, b) => a.at - b.at)
    .filter((k, i, arr) => i === 0 || k.at > arr[i - 1].at + 1e-6)
    .slice(0, 24);
  return pts.length >= 2 ? pts : undefined;
}

/** ângulo da trilha de keyframes no curso t (0..1), interpolação linear */
export function keyframeValue(d: Pick<ArticulationDef, "keyframes">, t: number): number | null {
  const pts = sanitizeKeyframes(d.keyframes);
  if (!pts) return null;
  const x = clamp(t, 0, 1);
  if (x <= pts[0].at) return pts[0].value;
  for (let i = 1; i < pts.length; i++) {
    if (x <= pts[i].at) {
      const a = pts[i - 1], b = pts[i];
      return a.value + ((b.value - a.value) * (x - a.at)) / (b.at - a.at);
    }
  }
  return pts[pts.length - 1].value;
}


/**
 * Movimento agrupado em árvore: todos os elementos da árvore do `rootId`
 * passam ao canal da raiz e o curso inteiro (0–100%) é distribuído em
 * fatias sequenciais na ordem da árvore — 100% do keyframe/curso é a soma
 * dos elementos dela (ex.: porta 0–33%, trem 33–66%, trava 66–100%).
 * A trilha de keyframes de cada um continua valendo dentro da sua fatia.
 */
export function applyTreeCourse(defs: ArticulationDef[], rootId: string): ArticulationDef[] {
  const flat = normalizeTreeOrder(defs);
  const root = flat.find((d) => d.id === rootId);
  if (!root) return flat;
  const members = subtreeIds(flat, rootId);
  if (members.length <= 1) {
    return flat.map((d) => (d.id === rootId ? { ...d, rangeStart: 0, rangeEnd: 1 } : d));
  }
  const ranges = distributeCourseRanges(members);
  const memberSet = new Set(members);
  return flat.map((d) => (memberSet.has(d.id)
    ? { ...d, channel: root.channel, ...ranges.get(d.id) }
    : d));
}

/**
 * Arrastar uma articulação: antes/depois reordena entre irmãos; DENTRO de
 * outra agrupa em árvore (mesmo movimento) e redistribui o curso 0–100%
 * pelos elementos da árvore resultante. Sair de uma árvore redistribui a
 * que ficou e devolve o curso inteiro ao elemento que saiu (se virar raiz
 * sozinho).
 */
export function moveArticulation(
  defs: ArticulationDef[], dragId: string, targetId: string, zone: DropZone,
): ArticulationDef[] {
  const before = normalizeTreeOrder(defs);
  const oldRoot = treeRootId(before, dragId);
  let next = moveTreeItem(before, dragId, targetId, zone);
  const newRoot = treeRootId(next, dragId);
  if (oldRoot !== newRoot && before.some((d) => d.id === oldRoot)) {
    next = applyTreeCourse(next, oldRoot);
  }
  if (subtreeIds(next, newRoot).length > 1) next = applyTreeCourse(next, newRoot);
  else if (newRoot === dragId && oldRoot !== dragId) {
    next = next.map((d) => (d.id === dragId ? { ...d, rangeStart: 0, rangeEnd: 1 } : d));
  }
  return next;
}

/** comando do canal → curso 0..1 do acionamento */
export function cmdToTravel(channel: LabChannel, cmd: number): number {
  return BIPOLAR_CHANNELS.includes(channel) ? clamp((cmd + 1) / 2, 0, 1) : clamp(cmd, 0, 1);
}

/** curso 0..1 → comando do canal */
export function travelToCmd(channel: LabChannel, t: number): number {
  return BIPOLAR_CHANNELS.includes(channel) ? clamp(t, 0, 1) * 2 - 1 : clamp(t, 0, 1);
}

function stateValue(ch: LabChannel, s: ArticulationState): number {
  const rec = s as Record<string, number | undefined>;
  // canal por perna sem valor próprio (laboratório/Inspector) segue o geral
  if ((ch === "gearNose" || ch === "gearLeft" || ch === "gearRight") && rec[ch] === undefined) {
    return rec.gear ?? 0;
  }
  return rec[ch] ?? 0;
}

interface Bound {
  def: ArticulationDef;
  /** alvo que recebe a rotação/translação: o nó (def única sem pivô) ou o grupo-pivô da def */
  node: THREE.Object3D;
  pivotGroup: THREE.Group | null;
  /** uuid do nó original (chave do grupo de defs que compartilham o mesmo nó) */
  groupKey: string;
  baseQuat: THREE.Quaternion;
  basePos: THREE.Vector3;
  q: THREE.Quaternion;
  value: number; // graus atuais
  stickPitch: number; // manche 2 eixos suavizado
  stickRoll: number;
}

interface NodeGroup {
  node: THREE.Object3D;
  origParent: THREE.Object3D | null;
  origPos: THREE.Vector3;
  origQuat: THREE.Quaternion;
  origScale: THREE.Vector3;
  wraps: THREE.Group[];
}

const cloneDef = (d: ArticulationDef): ArticulationDef => ({
  ...d,
  axis: [...d.axis] as [number, number, number],
  pivot: d.pivot ? [...d.pivot] as [number, number, number] : null,
  translate: d.translate
    ? { vector: [...d.translate.vector] as [number, number, number], distance: d.translate.distance }
    : undefined,
  keyframes: d.keyframes ? d.keyframes.map((k) => ({ ...k })) : undefined,
  binding: d.binding ? { ...d.binding } : undefined,
  manualStick: d.manualStick ? { ...d.manualStick } : d.manualStick,
});

/**
 * Motor de articulações. Construído sobre a árvore carregada; `dispose()` restaura
 * pais/quaternions/posições — nenhuma alteração destrutiva na geometria.
 *
 * Várias defs podem apontar para o MESMO nó (ex.: trem traseiro do F-15: uma
 * girando no próprio eixo para guardar o pneu de lado, outra no movimento
 * longitudinal). Nesse caso cada def ganha seu próprio grupo-pivô, encadeados
 * na ordem das defs (a primeira é a mais externa), e os movimentos compõem em
 * vez de se sobrescreverem. Editar uma def reconstrói só a cadeia daquele nó,
 * preservando valores e as demais defs.
 */
export class ArticulationEngine {
  root: THREE.Object3D;
  defs: ArticulationDef[] = [];
  private bounds = new Map<string, Bound>();
  private groups = new Map<string, NodeGroup>();
  private pivotMarkers: THREE.Object3D[] = [];
  private seq: { channels: LabChannel[]; t: number; dur: number; combo: boolean } | null = null;

  constructor(root: THREE.Object3D) {
    this.root = root;
  }

  setDefs(defs: ArticulationDef[]) {
    this.unbindAll();
    this.defs = defs.map(cloneDef);
    this.rebind();
  }

  private resolve(d: ArticulationDef): THREE.Object3D | null {
    if (!d.object) return null;
    return this.root.getObjectByProperty("uuid", d.object) ?? this.root.getObjectByName(d.objectName) ?? null;
  }

  /** (re)constrói as cadeias dos nós indicados (ou de todos, sem argumento) */
  private rebind(onlyKeys?: Set<string>, savedValues?: Map<string, number>) {
    const byNode = new Map<string, { node: THREE.Object3D; defs: ArticulationDef[] }>();
    for (const d of this.defs) {
      if (!d.enabled || !d.object) continue;
      const node = this.resolve(d);
      if (!node) continue;
      if (onlyKeys && !onlyKeys.has(node.uuid)) continue;
      const g = byNode.get(node.uuid) ?? { node, defs: [] };
      g.defs.push(d);
      byNode.set(node.uuid, g);
    }
    for (const { node, defs } of byNode.values()) this.bindGroup(node, defs, savedValues);
  }

  private bindGroup(node: THREE.Object3D, defs: ArticulationDef[], savedValues?: Map<string, number>) {
    const origParent = node.parent;
    const group: NodeGroup = {
      node, origParent,
      origPos: node.position.clone(),
      origQuat: node.quaternion.clone(),
      origScale: node.scale.clone(),
      wraps: [],
    };
    this.groups.set(node.uuid, group);
    const parent = origParent ?? this.root;
    const multi = defs.length > 1;

    // def única sem pivô: gira o próprio nó (comportamento histórico)
    if (!multi && !defs[0].pivot && !defs[0].autoPivot) {
      const d = defs[0];
      this.bounds.set(d.id, {
        def: d, node, pivotGroup: null, groupKey: node.uuid,
        baseQuat: node.quaternion.clone(), basePos: node.position.clone(),
        q: new THREE.Quaternion(), value: savedValues?.get(d.id) ?? 0, stickPitch: 0, stickRoll: 0,
      });
      return;
    }

    // Transformação desejada de cada grupo-pivô no espaço do pai original, em
    // repouso: pivô manual/auto = posição do pivô com orientação neutra (eixo
    // no espaço do pai); sem pivô = a própria transformação do nó (eixo local).
    parent.updateWorldMatrix(true, false);
    const desired = defs.map((d) => {
      if (d.pivot) {
        return new THREE.Matrix4().compose(
          new THREE.Vector3(...d.pivot), new THREE.Quaternion(), new THREE.Vector3(1, 1, 1));
      }
      if (d.autoPivot) {
        const c = new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3());
        parent.worldToLocal(c);
        return new THREE.Matrix4().compose(c, new THREE.Quaternion(), new THREE.Vector3(1, 1, 1));
      }
      return new THREE.Matrix4().compose(group.origPos, group.origQuat, new THREE.Vector3(1, 1, 1));
    });

    // encadeia os grupos-pivô: local de cada um = inv(desejado anterior) · desejado
    let prev = new THREE.Matrix4();
    let container: THREE.Object3D = parent;
    defs.forEach((d, i) => {
      const wrap = new THREE.Group();
      wrap.name = `__lab_pivot_${d.objectName}`;
      const local = prev.clone().invert().multiply(desired[i]);
      local.decompose(wrap.position, wrap.quaternion, wrap.scale);
      container.add(wrap);
      group.wraps.push(wrap);
      this.bounds.set(d.id, {
        def: d, node: wrap, pivotGroup: wrap, groupKey: node.uuid,
        baseQuat: wrap.quaternion.clone(), basePos: wrap.position.clone(),
        q: new THREE.Quaternion(), value: savedValues?.get(d.id) ?? 0, stickPitch: 0, stickRoll: 0,
      });
      prev = desired[i];
      container = wrap;
    });
    container.updateWorldMatrix(true, false);
    container.attach(node); // preserva a transformação mundial do nó
  }

  /** atualiza uma def sem reconstruir tudo (slider em tempo real) */
  patch(id: string, patch: Partial<ArticulationDef>) {
    const d = this.defs.find((x) => x.id === id);
    if (!d) return;
    const structural =
      (patch.object !== undefined && patch.object !== d.object) ||
      (patch.objectName !== undefined && patch.objectName !== d.objectName) ||
      (patch.pivot !== undefined && JSON.stringify(patch.pivot) !== JSON.stringify(d.pivot)) ||
      (patch.autoPivot !== undefined && patch.autoPivot !== d.autoPivot) ||
      (patch.enabled !== undefined && patch.enabled !== d.enabled);
    // nós afetados ANTES de aplicar: o grupo atual da def e o grupo de destino
    const affected = new Set<string>();
    if (structural) {
      const cur = this.bounds.get(id);
      if (cur) affected.add(cur.groupKey);
      const before = this.resolve(d);
      if (before) affected.add(before.uuid);
    }
    const prevManual = d.manual;
    Object.assign(d, patch);
    if (patch.axis) d.axis = [...patch.axis] as [number, number, number];
    if (patch.pivot) d.pivot = [...patch.pivot] as [number, number, number];
    if (patch.translate) d.translate = { vector: [...patch.translate.vector] as [number, number, number], distance: patch.translate.distance };
    d.manual = patch.manual !== undefined ? patch.manual : prevManual;
    if (structural) {
      const dest = this.resolve(d);
      if (dest) affected.add(dest.uuid);
      const saved = new Map<string, number>();
      for (const key of affected) {
        for (const [bid, b] of this.bounds) if (b.groupKey === key) saved.set(bid, b.value);
        this.unbindGroup(key);
      }
      this.rebind(affected, saved);
    }
  }

  /** desfaz a cadeia de um nó, devolvendo-o ao pai/transformação originais */
  private unbindGroup(key: string) {
    const group = this.groups.get(key);
    if (!group) return;
    const { node, origParent } = group;
    if (group.wraps.length && origParent) {
      origParent.attach(node); // sai da cadeia preservando o mundo…
      group.wraps[0].removeFromParent();
    }
    // …e volta exatamente aos valores locais originais
    node.position.copy(group.origPos);
    node.quaternion.copy(group.origQuat);
    node.scale.copy(group.origScale);
    for (const [bid, b] of [...this.bounds]) if (b.groupKey === key) this.bounds.delete(bid);
    this.groups.delete(key);
  }

  private unbindAll() {
    for (const key of [...this.groups.keys()]) this.unbindGroup(key);
    this.bounds.clear();
    this.clearMarkers();
  }

  /** marcadores visuais do centro de rotação */
  showPivots(on: boolean, scene: THREE.Scene) {
    this.clearMarkers();
    if (!on) return;
    for (const b of this.bounds.values()) {
      if (!b.pivotGroup || !(b.def.pivot || b.def.autoPivot)) continue;
      const m = new THREE.Mesh(
        new THREE.SphereGeometry(0.06, 10, 8),
        new THREE.MeshBasicMaterial({ color: 0xfbbf24, depthTest: false })
      );
      b.pivotGroup.getWorldPosition(m.position);
      m.renderOrder = 999;
      scene.add(m);
      this.pivotMarkers.push(m);
      const axes = new THREE.AxesHelper(0.35);
      b.pivotGroup.getWorldPosition(axes.position);
      axes.renderOrder = 999;
      scene.add(axes);
      this.pivotMarkers.push(axes);
      const q = b.def.axis;
      const dir = new THREE.Vector3(...q).normalize();
      const arrow = new THREE.ArrowHelper(dir, m.position, 0.6, 0x38bdf8);
      arrow.renderOrder = 999;
      scene.add(arrow);
      this.pivotMarkers.push(arrow);
      void b;
    }
  }

  private clearMarkers() {
    for (const m of this.pivotMarkers) {
      m.removeFromParent();
      const mesh = m as THREE.Mesh;
      mesh.geometry?.dispose?.();
      const mm = mesh.material as THREE.Material | undefined;
      mm?.dispose?.();
    }
    this.pivotMarkers = [];
  }

  /** valor manual -1..1 (sobrescreve o estado do comando no laboratório) */
  setManual(id: string, v: number | null) {
    const d = this.defs.find((x) => x.id === id);
    if (d) d.manual = v === null ? null : clamp(v, -1, 1);
  }
  clearManuals() {
    for (const d of this.defs) { d.manual = null; d.manualStick = null; }
  }
  /** prévia manual do manche 2 eixos (diagonal) no laboratório */
  setManualStick(id: string, v: { pitch: number; roll: number } | null) {
    const d = this.defs.find((x) => x.id === id);
    if (d) d.manualStick = v ? { pitch: clamp(v.pitch, -1, 1), roll: clamp(v.roll, -1, 1) } : null;
  }

  /** sequência automática de teste (seno) sobre um ou mais canais */
  playSequence(channels: LabChannel[], dur = 4, combo = false) {
    this.seq = { channels, dur, t: 0, combo };
  }
  stopSequence() {
    this.seq = null;
  }
  get sequencing() {
    return this.seq !== null;
  }

  /** aplica estado + testes; dt em segundos */
  update(dt: number, state: ArticulationState) {
    let testState: ArticulationState = state;
    if (this.seq) {
      this.seq.t += dt;
      const v = Math.sin((this.seq.t / this.seq.dur) * Math.PI * 4);
      const s: ArticulationState = { ...state };
      for (const ch of this.seq.channels) {
        if (ch === "aileron" || ch === "elevator" || ch === "rudder") (s as Record<string, number>)[ch] = v;
        else if (ch === "propeller") (s as Record<string, number>).propeller = (state.propeller ?? 0) + dt * 8;
        else if (ch === "gear" || ch === "gearNose" || ch === "gearLeft" || ch === "gearRight") (s as Record<string, number>)[ch] = (v + 1) / 2;
        else (s as Record<string, number>)[ch] = (v + 1) / 2;
      }
      testState = s;
      if (this.seq.t >= this.seq.dur) this.seq = null;
    }

    for (const b of this.bounds.values()) {
      const d = b.def;
      // manche livre 2 eixos: inclinação composta no cone, pivô na base
      if (d.binding?.kind === "stick2d") {
        const m = testState.metrics ?? {};
        const tp = d.manualStick ? d.manualStick.pitch : (m.stickPitch ?? testState.elevator ?? 0);
        const tr = d.manualStick ? d.manualStick.roll : (m.stickRoll ?? testState.aileron ?? 0);
        const k = d.slew > 0 ? 1 - Math.exp(-d.slew * dt) : 1;
        b.stickPitch = THREE.MathUtils.lerp(b.stickPitch, clamp(tp, -1, 1), k);
        b.stickRoll = THREE.MathUtils.lerp(b.stickRoll, clamp(tr, -1, 1), k);
        const tilt = stickTilt(
          d.binding.invertPitch ? -b.stickPitch : b.stickPitch,
          d.binding.invertRoll ? -b.stickRoll : b.stickRoll,
          d.binding.maxTiltDeg,
        );
        b.value = tilt.tiltDeg;
        const axis = new THREE.Vector3(...tilt.axis).normalize();
        b.q.setFromAxisAngle(axis, (tilt.tiltDeg * Math.PI) / 180);
        b.node.quaternion.copy(b.baseQuat).multiply(b.q);
        b.node.position.copy(b.basePos);
        continue;
      }
      // manual (-1..1) → graus; estado do comando (-1..1 ou 0..1) → graus via gain
      // vínculo com métrica: comando vem da métrica normalizada (sem fonte =
      // repouso, métrica preparada); manual da prévia continua mandando
      let cmd = d.manual !== null ? d.manual
        : d.binding ? normalizeMetric(d.binding, testState.metrics?.[d.binding.metric] ?? NaN)
        : stateValue(d.channel, testState);
      // faixa de atuação (keyframes): o elemento só se move dentro da sua
      // janela do curso; fora dela fica no extremo. Faixa 0–100% = identidade
      // exata (elementos existentes não mudam nada).
      const range = articulationRange(d);
      if (range.start > 0 || range.end < 1) {
        cmd = travelToCmd(d.channel, rangeProgress(d, cmdToTravel(d.channel, cmd)));
      }
      const raw = (d.reverse ? -cmd : cmd) * d.gain + d.neutral;
      const lo = Math.min(d.min, d.max) + d.neutral;
      const hi = Math.max(d.min, d.max) + d.neutral;
      // trilha de keyframes (porta do trem etc.): ângulo direto do curso,
      // interpolado entre os pontos; sem trilha, o cálculo linear de sempre
      const kf = keyframeValue(d, cmdToTravel(d.channel, cmd));
      const desired = kf !== null ? clamp(kf, -360, 360) : clamp(raw, lo, hi);
      const k = d.slew > 0 ? 1 - Math.exp(-d.slew * dt) : 1;
      b.value = THREE.MathUtils.lerp(b.value, desired, k);
      this.applyValue(b, b.value);
    }
  }

  /** aplica um valor (graus) a uma articulação ligada, sem mexer no valor guardado */
  private applyValue(b: Bound, value: number) {
    const d = b.def;
    if (d.translate) {
      const off = new THREE.Vector3(...d.translate.vector).normalize().multiplyScalar((value / 100) * d.translate.distance);
      b.node.position.copy(b.basePos).add(off);
      b.node.quaternion.copy(b.baseQuat);
    } else {
      const axis = new THREE.Vector3(...d.axis).normalize();
      b.q.setFromAxisAngle(axis, (value * Math.PI) / 180);
      b.node.quaternion.copy(b.baseQuat).multiply(b.q);
      b.node.position.copy(b.basePos);
    }
  }

  /**
   * Quaternion de MUNDO do nó na pose de REPOUSO (modelo como autorado, todas
   * as articulações zeradas), independente da pose atual. É a referência
   * correta para girar feixe de luz/chama presos ao nó: capturar a pose do
   * instante (ex.: prévia remontada com o trem recolhido) fazia a direção
   * configurada girar junto ao baixar o trem de novo. Não altera a pose
   * atual: zera, captura e reaplica os valores guardados.
   */
  restWorldQuaternion(node: THREE.Object3D): THREE.Quaternion {
    for (const b of this.bounds.values()) this.applyValue(b, 0);
    node.updateWorldMatrix(true, false);
    const q = node.getWorldQuaternion(new THREE.Quaternion());
    for (const b of this.bounds.values()) this.applyValue(b, b.value);
    node.updateWorldMatrix(true, false);
    return q;
  }

  /** estado atual por articulação (para o slider refletir) */
  valueOf(id: string) {
    return this.bounds.get(id)?.value ?? 0;
  }

  serialize(aircraftId: string, name: string, clip: LabConfig["clip"], preset: LabConfig["preset"], vehicleType: VehicleType = "aircraft", separations: SeparationDef[] = []): LabConfig {
    return {
      version: 1, aircraftId, name, preset, vehicleType,
      articulations: this.defs.map((d) => ({ ...d, manual: null, manualStick: null })),
      separations: separations.map((d) => ({
        ...d,
        sources: d.sources.map((x) => ({ ...x, ancestors: [...x.ancestors] })),
        parent: d.parent ? { ...d.parent, ancestors: [...d.parent.ancestors] } : null,
        cut: d.cut ? { ...d.cut, normal: [...d.cut.normal] as [number, number, number] } : undefined,
        region: d.region ? { ...d.region, origin: [...d.region.origin] as [number, number, number], u: [...d.region.u] as [number, number, number], v: [...d.region.v] as [number, number, number], polygon: d.region.polygon.map((pt) => [...pt] as [number, number]) } : undefined,
        restTarget: d.restTarget ? { ...d.restTarget, ancestors: [...d.restTarget.ancestors] } : d.restTarget,
      })),
      clip, updatedAt: Date.now(),
    };
  }

  dispose() {
    this.unbindAll();
    this.clearMarkers();
    this.bounds.clear();
    this.seq = null;
  }
}

// ---------------- persistência de sessão ----------------
const KEY = (id: string) => `sbvs-lab:${id}`;
/** fallback em memória para ambientes sem Web Storage (Node, modo privado, iframe restrito) */
const mem = new Map<string, string>();

const stores = (): { get(k: string): string | null; set(k: string, v: string): void; del(k: string): void }[] => [
  {
    get: (k) => { try { return sessionStorage.getItem(k); } catch { return mem.get(k) ?? null; } },
    set: (k, v) => { try { sessionStorage.setItem(k, v); } catch { mem.set(k, v); } },
    del: (k) => { try { sessionStorage.removeItem(k); } catch { mem.delete(k); } },
  },
  {
    get: (k) => { try { return localStorage.getItem(k); } catch { return mem.get(k) ?? null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { mem.set(k, v); } },
    del: (k) => { try { localStorage.removeItem(k); } catch { mem.delete(k); } },
  },
];

// Histórico da sessão salva: cada salvamento que muda a configuração guarda
// a anterior (até 15), para voltar atrás DEPOIS de salvar. Restaurar também
// guarda a atual no histórico — nada se perde.
const HISTORY_KEY = (id: string) => `sbvs-lab-history:${id}`;
const HISTORY_MAX = 15;
export interface LabHistoryEntry { savedAt: number; cfg: LabConfig }

function parseLabConfig(raw: string | null): LabConfig | null {
  if (!raw) return null;
  try {
    const c = JSON.parse(raw) as LabConfig;
    return c.version === 1 && Array.isArray(c.articulations)
      ? { ...c, articulations: normalizeTreeOrder(sanitizeTree(c.articulations)).map((d) => ({ ...d, binding: sanitizeBinding(d.binding), manualStick: null })), separations: sanitizeSeparations(c.separations) }
      : null;
  } catch { return null; }
}
const sameLabConfig = (a: LabConfig, b: LabConfig) =>
  JSON.stringify({ ...a, updatedAt: 0 }) === JSON.stringify({ ...b, updatedAt: 0 });

export function listLabSessionHistory(id: string): LabHistoryEntry[] {
  const raw = stores().map((s) => s.get(HISTORY_KEY(id))).find((x) => x !== null) ?? mem.get(HISTORY_KEY(id)) ?? null;
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw) as LabHistoryEntry[];
    return Array.isArray(arr)
      ? arr.filter((e) => e && typeof e.savedAt === "number" && parseLabConfig(JSON.stringify(e.cfg))).slice(0, HISTORY_MAX)
      : [];
  } catch { return []; }
}

function writeLabHistory(id: string, entries: LabHistoryEntry[]) {
  const raw = JSON.stringify(entries.slice(0, HISTORY_MAX));
  for (const s of stores()) s.set(HISTORY_KEY(id), raw);
  mem.set(HISTORY_KEY(id), raw);
}

function writeLabSession(cfg: LabConfig) {
  const raw = JSON.stringify(cfg);
  for (const s of stores()) s.set(KEY(cfg.aircraftId), raw);
  mem.set(KEY(cfg.aircraftId), raw);
}

export function saveLabSession(cfg: LabConfig) {
  const prev = loadLabSession(cfg.aircraftId);
  if (prev && !sameLabConfig(prev, cfg)) {
    const entries = listLabSessionHistory(cfg.aircraftId)
      .filter((e) => !(e.savedAt === (prev.updatedAt || 0) && sameLabConfig(e.cfg, prev)));
    writeLabHistory(cfg.aircraftId, [{ savedAt: prev.updatedAt || Date.now(), cfg: prev }, ...entries]);
  }
  writeLabSession(cfg);
}

/** Restaura uma versão anterior da sessão; a atual entra no histórico. */
export function restoreLabSessionHistory(id: string, savedAt: number): LabConfig | null {
  const entries = listLabSessionHistory(id);
  const entry = entries.find((e) => e.savedAt === savedAt);
  if (!entry) return null;
  const current = loadLabSession(id);
  const rest = entries.filter((e) => e !== entry);
  if (current && !sameLabConfig(current, entry.cfg)) {
    writeLabHistory(id, [{ savedAt: current.updatedAt || Date.now(), cfg: current }, ...rest]);
  } else {
    writeLabHistory(id, rest);
  }
  const restored = { ...entry.cfg, aircraftId: id, updatedAt: Date.now() };
  writeLabSession(restored);
  return restored;
}

export function loadLabSession(id: string): LabConfig | null {
  const raw = stores().map((s) => s.get(KEY(id))).find((x) => x !== null) ?? mem.get(KEY(id)) ?? null;
  return parseLabConfig(raw);
}

export function clearLabSession(id: string) {
  for (const s of stores()) s.del(KEY(id));
  mem.delete(KEY(id));
}

/** Comandos de teste disponíveis no laboratório. */
export const TEST_COMMANDS: { key: string; label: string; channels: LabChannel[] }[] = [
  { key: "ailerons", label: "TESTAR AILERONS", channels: ["aileron"] },
  { key: "elevator", label: "TESTAR PROFUNDOR", channels: ["elevator"] },
  { key: "rudder", label: "TESTAR LEME", channels: ["rudder"] },
  { key: "flaps", label: "TESTAR FLAPS", channels: ["flaps"] },
  { key: "spoilers", label: "TESTAR SPOILERS", channels: ["spoiler"] },
  { key: "gear", label: "TESTAR TREM DE POUSO", channels: ["gear"] },
  { key: "engine", label: "TESTAR MOTOR", channels: ["propeller", "throttle"] },
  { key: "afterburner", label: "TESTAR PÓS-COMBUSTÃO", channels: ["afterburner"] },
  { key: "combo", label: "SEQUÊNCIA COMBINADA", channels: ["aileron", "elevator", "rudder", "flaps", "spoiler", "gear"] },
];
