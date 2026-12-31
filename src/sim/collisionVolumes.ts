/**
 * Colisão pela GEOMETRIA (Frente 1 item 4 — etapa 5 de 30/12/2026).
 *
 * Antes, aeronave×aeronave era uma esfera de raio ~0,42×envergadura:
 * asa sobre asa em altura diferente (estacionar no pátio, formação com
 * folga vertical) gerava colisão fantasma, e a peça que quebrava vinha
 * de um palpite pelo lado do centro, não do ponto do toque.
 *
 * Agora cada aeronave é um conjunto de CÁPSULAS por peça (fuselagem em
 * dois trechos afunilados, canopy, três longarinas por semiasa, p/ cobrir a corda —, estabilizador E/D, deriva(s),
 * nacelas/motor, hélice/rotor). As dimensões vêm da ficha e, nos tipos
 * conhecidos, das posições reais do modelo procedural (models.ts); na
 * aeronave do jogador, a geometria medida da malha (aircraftGeometry)
 * pode corrigir asa/empenagem/deriva. A esfera antiga vira só o filtro
 * barato (broad phase): longe = nem testa; perto = distância mínima
 * cápsula×cápsula devolve ponto, normal, profundidade e o par de peças.
 *
 * O mesmo sistema serve às frentes seguintes:
 *  - Frente 7 (dano localizado): `segmentVsVolumes` testa o projétil
 *    contra as cápsulas e devolve a PEÇA atingida (tiro no leme acerta
 *    o leme) — já ligado nas armas via DamageRegistry.segmentHit.
 *  - Frente 4 (prédios destrutíveis): um prédio é só outro conjunto de
 *    volumes (cápsulas verticais por seção) testado com as mesmas
 *    funções de contato/segmento.
 *
 * Convenções: x = direita, y = cima, z = para trás (nariz em −z),
 * metros, referencial local do modelo (origem = centro da aeronave).
 * Módulo puro (sem THREE), testável em node.
 */
import type { ContactKind, PartId } from "./damageModel";

export interface Vec3 { x: number; y: number; z: number }
export interface Quat { x: number; y: number; z: number; w: number }
export interface Pose { pos: Vec3; quat: Quat }

export type VolumePart =
  | "fuselage" | "canopy"
  | "wingL" | "wingR"
  | "stabL" | "stabR"
  | "fin" | "finL" | "finR"
  | "nacelleL" | "nacelleR"
  | "engine" | "propeller"
  | "rotor" | "tailBoom"
  | "building"; // prédio destrutível do OSM (etapa 6): colunas da pegada

/** cápsula no referencial local da aeronave: segmento a→b com raio */
export interface CapsuleVolume {
  part: VolumePart;
  a: Vec3;
  b: Vec3;
  radius: number;
}

export const VOLUME_PART_LABEL: Record<VolumePart, string> = {
  fuselage: "fuselagem", canopy: "canopy",
  wingL: "asa esquerda", wingR: "asa direita",
  stabL: "estabilizador esquerdo", stabR: "estabilizador direito",
  fin: "deriva", finL: "deriva esquerda", finR: "deriva direita",
  nacelleL: "motor esquerdo", nacelleR: "motor direito",
  engine: "motor", propeller: "hélice",
  rotor: "rotor principal", tailBoom: "cone de cauda",
  building: "prédio",
};

/** peça desprendível (damageModel) associada ao volume atingido, da
 *  mais provável p/ a menos — é o que quebra num impacto moderado. */
export function partIdsForVolume(part: VolumePart): PartId[] {
  switch (part) {
    case "wingL": return ["wingL", "flapL"];
    case "wingR": return ["wingR", "flapR"];
    case "stabL": case "stabR": return ["elevator"];
    case "fin": case "finL": case "finR": case "tailBoom": return ["rudder", "elevator"];
    case "canopy": return ["cockpit"];
    case "nacelleL": return ["flapL", "wingL"];
    case "nacelleR": return ["flapR", "wingR"];
    case "engine": return ["elevator", "rudder"];
    case "propeller": case "rotor": case "building": return [];
    case "fuselage": return ["fuselage", "cockpit"];
  }
}

/** ContactKind (damageModel) a partir da peça e do ponto local do toque */
export function contactKindForVolume(part: VolumePart, local: Vec3, length: number): ContactKind {
  switch (part) {
    case "wingL": case "nacelleL": return Math.abs(local.x) > length * 0.18 ? "wingtipL" : "sideL";
    case "wingR": case "nacelleR": return Math.abs(local.x) > length * 0.18 ? "wingtipR" : "sideR";
    case "stabL": case "stabR": case "fin": case "finL": case "finR": case "tailBoom": case "engine": return "tail";
    case "canopy": return "top";
    case "propeller": case "rotor": return "nose";
    case "building": return "sideL"; // contato com estrutura: lado genérico
    case "fuselage":
      if (local.z < -length * 0.22) return "nose";
      if (local.z > length * 0.28) return "tail";
      return local.x < 0 ? "sideL" : "sideR";
  }
}

// ------------------------------------------------------------ vetores
export const vec = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });
const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const scale = (a: Vec3, k: number): Vec3 => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
export const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x,
});
const len = (a: Vec3) => Math.hypot(a.x, a.y, a.z);
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** rotaciona v pelo quatérnio q (convenção THREE: q * v * q⁻¹) */
export function rotateVec(v: Vec3, q: Quat): Vec3 {
  const { x, y, z, w } = q;
  // v' = v + 2w(q×v) + 2(q×(q×v))
  const cx = y * v.z - z * v.y, cy = z * v.x - x * v.z, cz = x * v.y - y * v.x;
  const dx = y * cz - z * cy, dy = z * cx - x * cz, dz = x * cy - y * cx;
  return {
    x: v.x + 2 * (w * cx + dx),
    y: v.y + 2 * (w * cy + dy),
    z: v.z + 2 * (w * cz + dz),
  };
}

export function localToWorld(p: Vec3, pose: Pose): Vec3 {
  return add(rotateVec(p, pose.quat), pose.pos);
}
export function worldToLocal(p: Vec3, pose: Pose): Vec3 {
  const q = pose.quat;
  return rotateVec(sub(p, pose.pos), { x: -q.x, y: -q.y, z: -q.z, w: q.w });
}

function nlerpQuat(a: Quat, b: Quat, t: number): Quat {
  const s = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w < 0 ? -1 : 1;
  const q = {
    x: a.x + (s * b.x - a.x) * t, y: a.y + (s * b.y - a.y) * t,
    z: a.z + (s * b.z - a.z) * t, w: a.w + (s * b.w - a.w) * t,
  };
  const n = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  return { x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n };
}
const lerpPose = (a: Pose, b: Pose, t: number): Pose => ({
  pos: {
    x: a.pos.x + (b.pos.x - a.pos.x) * t,
    y: a.pos.y + (b.pos.y - a.pos.y) * t,
    z: a.pos.z + (b.pos.z - a.pos.z) * t,
  },
  quat: nlerpQuat(a.quat, b.quat, t),
});

// ---------------------------------------------- distância segmento×segmento
export interface SegSegClosest {
  dist: number;
  /** parâmetros 0..1 nos segmentos p1→q1 e p2→q2 */
  s: number; t: number;
  c1: Vec3; c2: Vec3;
}

/** pontos mais próximos entre dois segmentos (Ericson, RTCD §5.1.9) */
export function closestSegmentSegment(p1: Vec3, q1: Vec3, p2: Vec3, q2: Vec3): SegSegClosest {
  const d1 = sub(q1, p1), d2 = sub(q2, p2), r = sub(p1, p2);
  const a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r);
  let s: number, t: number;
  if (a <= 1e-12 && e <= 1e-12) { s = 0; t = 0; }
  else if (a <= 1e-12) { s = 0; t = clamp(f / e, 0, 1); }
  else {
    const c = dot(d1, r);
    if (e <= 1e-12) { t = 0; s = clamp(-c / a, 0, 1); }
    else {
      const b = dot(d1, d2), denom = a * e - b * b;
      s = denom > 1e-12 ? clamp((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = clamp(-c / a, 0, 1); }
      else if (t > 1) { t = 1; s = clamp((b - c) / a, 0, 1); }
    }
  }
  const c1 = add(p1, scale(d1, s)), c2 = add(p2, scale(d2, t));
  return { dist: len(sub(c1, c2)), s, t, c1, c2 };
}

// ------------------------------------------------------------ dimensões
export interface AircraftDims {
  length: number;
  span: number;
  /** raio típico da fuselagem */
  fuseRadius: number;
  /** asa: raiz (x0), semienvergadura do painel, altura, bordo de ataque
   *  da raiz (z), cordas raiz/ponta, enflechamento, diedro, espessura */
  wing: { x0: number; half: number; y: number; z: number; rootChord: number; tipChord: number; sweep: number; dihedral: number; thick: number };
  stab: { x0: number; half: number; y: number; z: number; rootChord: number; tipChord: number; sweep: number; thick: number };
  /** deriva(s): x de cada uma (0 = única central), base y/z, altura, corda */
  fins: { x: number; y: number; z: number; height: number; chord: number }[];
  canopy: { y: number; z: number; radius: number; halfLen: number };
  /** nacelas/motor(es): eixo longitudinal em (x, y), de z0 a z1 */
  engines: { part: VolumePart; x: number; y: number; z0: number; z1: number; radius: number }[];
  propeller?: { y: number; z: number; diameter: number };
}

/** ficha mínima p/ derivar dimensões (AircraftSpec satisfaz) */
export interface SpecLike {
  id: string;
  length: number;
  span: number;
  wingArea?: number;
  propeller?: boolean;
  afterburner?: boolean;
  cockpit?: [number, number];
}

/** correções da geometria medida da malha (aircraftGeometry), opcionais */
export interface MeasuredGeo {
  wingY?: number; wingZ?: number; mac?: number;
  tailY?: number; tailZ?: number; finY?: number; height?: number;
}

/**
 * Dimensões por tipo. Nos seis tipos procedurais os números são as
 * posições reais das peças em models.ts (asa/deriva/nacela onde o
 * modelo as desenha); `scale` acompanha o modelo escalado (ADS-B).
 * Tipo desconhecido/custom: proporções genéricas da ficha.
 */
export function dimsForSpec(spec: SpecLike, scale = 1, geo?: MeasuredGeo): AircraftDims {
  const L = spec.length * scale, S = spec.span * scale;
  const k = scale;
  let d: AircraftDims;
  switch (spec.id) {
    case "f16":
      d = {
        length: L, span: S, fuseRadius: 0.84 * k,
        wing: { x0: 0.83 * k, half: 4.15 * k, y: -0.05 * k, z: -0.6 * k, rootChord: 3.9 * k, tipChord: 1.0 * k, sweep: 3.5 * k, dihedral: 0, thick: 0.2 * k },
        stab: { x0: 0.75 * k, half: 2.05 * k, y: -0.1 * k, z: 5.3 * k, rootChord: 2.0 * k, tipChord: 0.8 * k, sweep: 1.4 * k, thick: 0.14 * k },
        fins: [{ x: 0, y: 0.5 * k, z: 3.6 * k, height: 2.75 * k, chord: 3.2 * k }],
        canopy: { y: 0.72 * k, z: -3.3 * k, radius: 0.42 * k, halfLen: 1.1 * k },
        engines: [{ part: "engine", x: 0, y: -0.05 * k, z0: 3.4 * k, z1: 7.4 * k, radius: 0.52 * k }],
      };
      break;
    case "a10":
      d = {
        length: L, span: S, fuseRadius: 0.9 * k,
        wing: { x0: 0.85 * k, half: 7.9 * k, y: -0.38 * k, z: -0.9 * k, rootChord: 3.0 * k, tipChord: 1.7 * k, sweep: 0.5 * k, dihedral: 0.04, thick: 0.3 * k },
        stab: { x0: 0, half: 2.95 * k, y: 0.3 * k, z: 6.4 * k, rootChord: 1.8 * k, tipChord: 1.45 * k, sweep: 0.25 * k, thick: 0.18 * k },
        fins: [-2.95, 2.95].map((x) => ({ x: x * k, y: -0.55 * k, z: 6.25 * k, height: 2.6 * k, chord: 1.85 * k })),
        canopy: { y: 0.85 * k, z: -5.2 * k, radius: 0.45 * k, halfLen: 1.1 * k },
        engines: [-1.45, 1.45].map((x, i) => ({
          part: (i === 0 ? "nacelleL" : "nacelleR") as VolumePart,
          x: x * k, y: 1.05 * k, z0: 1.7 * k, z1: 5.1 * k, radius: 0.64 * k,
        })),
      };
      break;
    case "su35":
      d = {
        length: L, span: S, fuseRadius: 0.95 * k,
        wing: { x0: 2.15 * k, half: 5.5 * k, y: -0.15 * k, z: -1.2 * k, rootChord: 6.0 * k, tipChord: 1.6 * k, sweep: 4.6 * k, dihedral: 0, thick: 0.24 * k },
        stab: { x0: 2.4 * k, half: 3.0 * k, y: -0.3 * k, z: 6.8 * k, rootChord: 3.0 * k, tipChord: 1.2 * k, sweep: 2.2 * k, thick: 0.16 * k },
        fins: [-2.0, 2.0].map((x) => ({ x: x * k, y: 0.3 * k, z: 4.8 * k, height: 3.6 * k, chord: 3.4 * k })),
        canopy: { y: 0.92 * k, z: -6.0 * k, radius: 0.48 * k, halfLen: 1.3 * k },
        engines: [-1.1, 1.1].map((x, i) => ({
          part: (i === 0 ? "nacelleL" : "nacelleR") as VolumePart,
          x: x * k, y: -0.45 * k, z0: -5.6 * k, z1: 10.0 * k, radius: 0.78 * k,
        })),
      };
      break;
    case "fa18":
      d = {
        length: L, span: S, fuseRadius: 0.94 * k,
        wing: { x0: 1.1 * k, half: 5.7 * k, y: 0, z: -1.2 * k, rootChord: 4.8 * k, tipChord: 1.6 * k, sweep: 2.6 * k, dihedral: 0, thick: 0.22 * k },
        stab: { x0: 1.0 * k, half: 2.9 * k, y: -0.05 * k, z: 6.6 * k, rootChord: 2.4 * k, tipChord: 1.0 * k, sweep: 1.6 * k, thick: 0.16 * k },
        fins: [-1.15, 1.15].map((x) => ({ x: x * k, y: 0.5 * k, z: 4.6 * k, height: 3.1 * k, chord: 2.9 * k })),
        canopy: { y: 0.85 * k, z: -5.0 * k, radius: 0.46 * k, halfLen: 1.2 * k },
        engines: [-0.56, 0.56].map((x, i) => ({
          part: (i === 0 ? "nacelleL" : "nacelleR") as VolumePart,
          x: x * k, y: -0.15 * k, z0: 1.0 * k, z1: 9.0 * k, radius: 0.55 * k,
        })),
      };
      break;
    case "c172":
      d = {
        length: L, span: S, fuseRadius: 0.6 * k,
        wing: { x0: 0, half: 5.5 * k, y: 0.98 * k, z: -1.5 * k, rootChord: 1.62 * k, tipChord: 1.15 * k, sweep: 0.1 * k, dihedral: 0.03, thick: 0.22 * k },
        stab: { x0: 0, half: 1.75 * k, y: 0.12 * k, z: 3.15 * k, rootChord: 1.05 * k, tipChord: 0.7 * k, sweep: 0.2 * k, thick: 0.12 * k },
        fins: [{ x: 0, y: 0.2 * k, z: 2.9 * k, height: 1.55 * k, chord: 1.5 * k }],
        canopy: { y: 0.46 * k, z: -0.9 * k, radius: 0.42 * k, halfLen: 0.8 * k },
        engines: [{ part: "engine", x: 0, y: -0.05 * k, z0: -3.7 * k, z1: -2.2 * k, radius: 0.45 * k }],
        propeller: { y: 0, z: -3.92 * k, diameter: 1.9 * k },
      };
      break;
    case "b737":
      d = {
        length: L, span: S, fuseRadius: 1.9 * k,
        wing: { x0: 1.9 * k, half: 16.0 * k, y: -1.05 * k, z: -3.2 * k, rootChord: 7.2 * k, tipChord: 1.3 * k, sweep: 9.0 * k, dihedral: 0.1, thick: 0.55 * k },
        stab: { x0: 0.6 * k, half: 6.4 * k, y: 0.95 * k, z: 15.0 * k, rootChord: 3.8 * k, tipChord: 1.2 * k, sweep: 3.4 * k, thick: 0.28 * k },
        fins: [{ x: 0, y: 1.4 * k, z: 13.2 * k, height: 7.2 * k, chord: 6.2 * k }],
        canopy: { y: 0.98 * k, z: -17.4 * k, radius: 0.8 * k, halfLen: 1.4 * k },
        engines: [-5.6, 5.6].map((x, i) => ({
          part: (i === 0 ? "nacelleL" : "nacelleR") as VolumePart,
          x: x * k, y: -1.95 * k, z0: -5.8 * k, z1: -1.4 * k, radius: 1.02 * k,
        })),
      };
      break;
    default: {
      // genérico/custom: proporções típicas a partir da ficha
      const mac = spec.wingArea && spec.span > 0 ? (spec.wingArea / spec.span) * k : S * 0.16;
      const fuseR = clamp(Math.min(L * 0.055, S * 0.075), 0.32, 2.1);
      const highWing = !!spec.propeller;
      d = {
        length: L, span: S, fuseRadius: fuseR,
        wing: {
          x0: fuseR * 0.7, half: Math.max(0.5, S / 2 - fuseR * 0.7),
          y: highWing ? fuseR * 1.15 : -fuseR * 0.25,
          z: -mac * 0.55, rootChord: mac * 1.35, tipChord: mac * 0.55,
          sweep: L * 0.1, dihedral: 0.04, thick: clamp(mac * 0.09, 0.1, 0.5),
        },
        stab: {
          x0: fuseR * 0.4, half: S * 0.17, y: fuseR * 0.35, z: L * 0.38,
          rootChord: mac * 0.7, tipChord: mac * 0.4, sweep: L * 0.05, thick: clamp(mac * 0.05, 0.07, 0.3),
        },
        fins: [{ x: 0, y: fuseR * 0.5, z: L * 0.34, height: L * 0.17, chord: L * 0.16 }],
        canopy: {
          y: fuseR * 0.8, z: spec.cockpit ? spec.cockpit[1] * k : -L * 0.28,
          radius: fuseR * 0.55, halfLen: L * 0.07,
        },
        engines: spec.propeller
          ? [{ part: "engine", x: 0, y: 0, z0: -L * 0.48, z1: -L * 0.3, radius: fuseR * 0.75 }]
          : [-1, 1].map((sd, i) => ({
              part: (i === 0 ? "nacelleL" : "nacelleR") as VolumePart,
              x: sd * fuseR * 0.85, y: -fuseR * 0.2, z0: L * 0.05, z1: L * 0.46, radius: fuseR * 0.58,
            })),
        propeller: spec.propeller ? { y: 0, z: -L * 0.5, diameter: S * 0.18 } : undefined,
      };
    }
  }
  // geometria medida da malha corrige as estações principais (jogador)
  if (geo) {
    if (geo.wingY !== undefined && Number.isFinite(geo.wingY)) d.wing.y = geo.wingY;
    if (geo.wingZ !== undefined && geo.mac) d.wing.z = geo.wingZ - geo.mac * 0.3;
    if (geo.tailZ !== undefined && Number.isFinite(geo.tailZ)) {
      const dz = geo.tailZ - (d.stab.z + d.stab.rootChord * 0.4);
      d.stab.z += dz;
      for (const f of d.fins) f.z += dz * 0.7;
    }
    if (geo.tailY !== undefined && Number.isFinite(geo.tailY)) d.stab.y = geo.tailY;
    if (geo.finY !== undefined && geo.height) {
      for (const f of d.fins) f.height = Math.max(f.height * 0.6, geo.finY + geo.height * 0.22);
    }
  }
  return d;
}

/** cápsulas por peça a partir das dimensões (referencial local) */
export function buildAircraftVolumes(d: AircraftDims): CapsuleVolume[] {
  const vols: CapsuleVolume[] = [];
  const L = d.length, fr = d.fuseRadius;
  // fuselagem em dois trechos: nariz afunilado + corpo/cauda
  vols.push({ part: "fuselage", a: vec(0, fr * 0.08, -L * 0.44), b: vec(0, 0, -L * 0.08), radius: fr * 0.68 });
  vols.push({ part: "fuselage", a: vec(0, 0, -L * 0.12), b: vec(0, fr * 0.18, L * 0.46), radius: fr * 0.94 });
  // canopy
  vols.push({
    part: "canopy",
    a: vec(0, d.canopy.y, d.canopy.z - d.canopy.halfLen),
    b: vec(0, d.canopy.y, d.canopy.z + d.canopy.halfLen),
    radius: d.canopy.radius,
  });
  // semiasas: duas longarinas (25% e 68% da corda) p/ cobrir a corda
  // sem inflar a espessura — asa sobre asa com folga passa livre
  for (const sd of [-1, 1] as const) {
    const part: VolumePart = sd < 0 ? "wingL" : "wingR";
    for (const frac of [0.22, 0.46, 0.7]) {
      vols.push({
        part,
        a: vec(sd * d.wing.x0, d.wing.y, d.wing.z + d.wing.rootChord * frac),
        b: vec(
          sd * (d.wing.x0 + d.wing.half),
          d.wing.y + d.wing.dihedral * d.wing.half,
          d.wing.z + d.wing.sweep + d.wing.tipChord * frac,
        ),
        radius: Math.max(0.055, d.wing.thick * 0.62),
      });
    }
    // estabilizador (uma longarina por lado basta: corda menor)
    vols.push({
      part: sd < 0 ? "stabL" : "stabR",
      a: vec(sd * d.stab.x0, d.stab.y, d.stab.z + d.stab.rootChord * 0.42),
      b: vec(sd * (d.stab.x0 + d.stab.half), d.stab.y, d.stab.z + d.stab.sweep + d.stab.tipChord * 0.42),
      radius: Math.max(0.045, d.stab.thick * 0.62),
    });
  }
  // deriva(s): cápsula inclinada da base ao topo (bordo de ataque varrido)
  for (const f of d.fins) {
    vols.push({
      part: d.fins.length > 1 ? (f.x < 0 ? "finL" : "finR") : "fin",
      a: vec(f.x, f.y, f.z + f.chord * 0.45),
      b: vec(f.x, f.y + f.height, f.z + f.chord * 0.72),
      radius: clamp(f.chord * 0.09, 0.06, 0.34),
    });
  }
  // nacelas/motor(es)
  for (const e of d.engines) {
    vols.push({ part: e.part, a: vec(e.x, e.y, e.z0), b: vec(e.x, e.y, e.z1), radius: e.radius });
  }
  // hélice girando = disco: duas cápsulas cruzadas no plano do disco
  if (d.propeller) {
    const r = d.propeller.diameter / 2;
    vols.push({ part: "propeller", a: vec(0, d.propeller.y - r, d.propeller.z), b: vec(0, d.propeller.y + r, d.propeller.z), radius: 0.05 });
    vols.push({ part: "propeller", a: vec(-r, d.propeller.y, d.propeller.z), b: vec(r, d.propeller.y, d.propeller.z), radius: 0.05 });
  }
  return vols;
}

/** helicóptero ADS-B (modelo procedural de liveTraffic): fuselagem,
 *  cone de cauda, deriva e disco do rotor */
export function buildHelicopterVolumes(span = 11.5): CapsuleVolume[] {
  const k = span / 11.5;
  return [
    { part: "fuselage", a: vec(0, 1.6 * k, -2.6 * k), b: vec(0, 1.7 * k, 1.6 * k), radius: 1.3 * k },
    { part: "canopy", a: vec(0, 1.75 * k, -2.4 * k), b: vec(0, 1.75 * k, -1.2 * k), radius: 0.85 * k },
    { part: "tailBoom", a: vec(0, 1.9 * k, 1.4 * k), b: vec(0, 2.0 * k, 7.0 * k), radius: 0.34 * k },
    { part: "fin", a: vec(0, 1.9 * k, 6.9 * k), b: vec(0, 3.4 * k, 7.1 * k), radius: 0.16 * k },
    { part: "rotor", a: vec(-5.4 * k, 3.45 * k, 0.3 * k), b: vec(5.4 * k, 3.45 * k, 0.3 * k), radius: 0.06 },
    { part: "rotor", a: vec(0, 3.45 * k, -5.1 * k), b: vec(0, 3.45 * k, 5.7 * k), radius: 0.06 },
  ];
}

/** raio envolvente (broad phase): maior distância origem→superfície */
export function boundingRadius(vols: CapsuleVolume[]): number {
  let r = 0;
  for (const v of vols) r = Math.max(r, len(v.a) + v.radius, len(v.b) + v.radius);
  return r;
}

// ------------------------------------------------------------ contato
export interface VolumeContact {
  /** separação mínima entre superfícies (m); negativa = penetração */
  separation: number;
  depth: number;
  touching: boolean;
  /** ponto médio do toque (mundo) e pontos em cada aeronave */
  point: Vec3;
  pointA: Vec3;
  pointB: Vec3;
  /** normal unitária apontando de B para A (empurra A p/ fora de B) */
  normal: Vec3;
  partA: VolumePart;
  partB: VolumePart;
}

interface WorldCapsule { part: VolumePart; a: Vec3; b: Vec3; radius: number }
const toWorld = (vols: CapsuleVolume[], pose: Pose): WorldCapsule[] =>
  vols.map((v) => ({ part: v.part, a: localToWorld(v.a, pose), b: localToWorld(v.b, pose), radius: v.radius }));

/**
 * Contato mais próximo/profundo entre os volumes de duas aeronaves.
 * Devolve sempre o par de menor separação (quem chama decide se
 * `touching`); null só se algum conjunto estiver vazio.
 */
export function contactBetweenVolumes(
  volsA: CapsuleVolume[], poseA: Pose,
  volsB: CapsuleVolume[], poseB: Pose,
): VolumeContact | null {
  if (!volsA.length || !volsB.length) return null;
  const wa = toWorld(volsA, poseA), wb = toWorld(volsB, poseB);
  let best: VolumeContact | null = null;
  for (const ca of wa) {
    for (const cb of wb) {
      const cc = closestSegmentSegment(ca.a, ca.b, cb.a, cb.b);
      const separation = cc.dist - ca.radius - cb.radius;
      if (best && separation >= best.separation) continue;
      // normal de B para A; eixos coincidentes (penetração total) caem
      // p/ a direção entre centros, e por fim p/ cima
      let n = sub(cc.c1, cc.c2);
      if (len(n) < 1e-6) n = sub(poseA.pos, poseB.pos);
      if (len(n) < 1e-6) n = vec(0, 1, 0);
      n = scale(n, 1 / len(n));
      best = {
        separation,
        depth: Math.max(0, -separation),
        touching: separation <= 0,
        point: scale(add(cc.c1, cc.c2), 0.5),
        pointA: cc.c1, pointB: cc.c2,
        normal: n,
        partA: ca.part, partB: cb.part,
      };
    }
  }
  return best;
}

/**
 * Contato varrido no passo: interpola as poses (anterior→atual) em
 * `steps` amostras e devolve o PRIMEIRO toque (sem tunelamento em
 * fechamento rápido: frontal a 500 m/s anda ~8 m por quadro).
 * Null se nunca tocar no passo.
 */
export function sweptContactVolumes(
  volsA: CapsuleVolume[], poseAPrev: Pose, poseANow: Pose,
  volsB: CapsuleVolume[], poseBPrev: Pose, poseBNow: Pose,
  steps = 4,
): { contact: VolumeContact; t: number } | null {
  const n = clamp(Math.round(steps), 1, 10);
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const c = contactBetweenVolumes(
      volsA, lerpPose(poseAPrev, poseANow, t),
      volsB, lerpPose(poseBPrev, poseBNow, t),
    );
    if (c && c.touching) return { contact: c, t };
  }
  return null;
}

/** velocidade de um ponto rígido: v + ω × r (ω em mundo, rad/s) */
export function velocityAtPoint(vel: Vec3, omegaWorld: Vec3, r: Vec3): Vec3 {
  return add(vel, cross(omegaWorld, r));
}

export interface ContactKinematics {
  /** velocidade de fechamento ao longo da normal (m/s, + = aproximando) */
  closing: number;
  /** velocidade de deslizamento tangencial no ponto (m/s) */
  tangential: number;
  /** velocidade relativa total no ponto (m/s) */
  relSpeed: number;
  relVel: Vec3;
}

/** cinemática do toque NO PONTO de contato (não no centro): é ela que
 *  classifica o dano — ponta de asa raspando ≠ frontal no nariz. */
export function contactKinematics(
  contact: VolumeContact,
  posA: Vec3, velA: Vec3, omegaAWorld: Vec3,
  posB: Vec3, velB: Vec3, omegaBWorld: Vec3 = vec(),
): ContactKinematics {
  const vpA = velocityAtPoint(velA, omegaAWorld, sub(contact.point, posA));
  const vpB = velocityAtPoint(velB, omegaBWorld, sub(contact.point, posB));
  const relVel = sub(vpA, vpB);
  const vn = dot(relVel, contact.normal);
  const tang = sub(relVel, scale(contact.normal, vn));
  return { closing: -vn, tangential: len(tang), relSpeed: len(relVel), relVel };
}

// ------------------------------------------- segmento × volumes (Frente 7/4)
export interface SegmentVolumeHit {
  /** parâmetro 0..1 ao longo do segmento a→b */
  t: number;
  point: Vec3;
  part: VolumePart;
  /** normal da superfície no ponto (p/ fora da cápsula) */
  normal: Vec3;
  /** distância do segmento ao eixo da cápsula atingida */
  dist: number;
}

/**
 * Primeiro volume atingido pelo segmento a→b (projétil, raio, prédio):
 * devolve a PEÇA real do acerto. `pad` engorda as cápsulas (calibre/
 * espoleta de proximidade). Null se passar livre — inclusive entre as
 * asas, onde a esfera antiga registrava acerto fantasma.
 */
export function segmentVsVolumes(
  a: Vec3, b: Vec3,
  vols: CapsuleVolume[], pose: Pose,
  pad = 0,
): SegmentVolumeHit | null {
  let best: SegmentVolumeHit | null = null;
  const dir = sub(b, a);
  for (const v of toWorld(vols, pose)) {
    const cc = closestSegmentSegment(a, b, v.a, v.b);
    if (cc.dist > v.radius + pad) continue;
    // recua o parâmetro até a superfície da cápsula ao longo do tiro
    const segLen = len(dir) || 1;
    const back = Math.sqrt(Math.max(0, (v.radius + pad) ** 2 - cc.dist ** 2)) / segLen;
    const t = clamp(cc.s - back, 0, 1);
    if (best && t >= best.t) continue;
    const point = add(a, scale(dir, t));
    let n = sub(point, cc.c2);
    if (len(n) < 1e-6) n = scale(dir, -1 / segLen);
    else n = scale(n, 1 / len(n));
    best = { t, point, part: v.part, normal: n, dist: cc.dist };
  }
  return best;
}
