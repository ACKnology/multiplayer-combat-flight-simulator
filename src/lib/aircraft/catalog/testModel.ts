/**
 * GLB SINTÉTICO de referência (testes e validação E2E do PRD 03).
 * Não é um F-16 real: são caixas com os nós nomeados que um modelo real deveria
 * ter (Aileron_L/R, Elevator_L/R, Rudder, Flap_L/R, LandingGear, pilones…).
 * Nariz para +Z (convenção glTF) → o manifesto usa orientação y = 180°.
 */
import type { ArticulationDef, LabConfig } from "../articulation";
import { buildGlb } from "./files";
import { manifestFromLab, type AircraftAssetManifest } from "./manifest";

function cube(): { pos: Float32Array; nrm: Float32Array; idx: Uint16Array } {
  const faces: [number[], number[]][] = [
    [[1, 0, 0], [1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1]],
    [[-1, 0, 0], [-1, -1, 1, -1, 1, 1, -1, 1, -1, -1, -1, -1]],
    [[0, 1, 0], [-1, 1, -1, -1, 1, 1, 1, 1, 1, 1, 1, -1]],
    [[0, -1, 0], [-1, -1, 1, -1, -1, -1, 1, -1, -1, 1, -1, 1]],
    [[0, 0, 1], [1, -1, 1, 1, 1, 1, -1, 1, 1, -1, -1, 1]],
    [[0, 0, -1], [-1, -1, -1, -1, 1, -1, 1, 1, -1, 1, -1, -1]],
  ];
  const pos: number[] = [];
  const nrm: number[] = [];
  const idx: number[] = [];
  faces.forEach(([n, v], f) => {
    for (let i = 0; i < 4; i++) {
      pos.push(v[i * 3] * 0.5, v[i * 3 + 1] * 0.5, v[i * 3 + 2] * 0.5);
      nrm.push(...n);
    }
    const b = f * 4;
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  });
  return { pos: new Float32Array(pos), nrm: new Float32Array(nrm), idx: new Uint16Array(idx) };
}

export const SYNTHETIC_NODES = [
  "Fuselage", "Wing_L", "Wing_R", "Aileron_L", "Aileron_R", "Elevator_L", "Elevator_R", "Rudder",
  "Flap_L", "Flap_R", "LandingGear", "Pylon_IR_L", "Pylon_IR_R", "Nozzle", "Canopy",
] as const;

/** Gera o GLB sintético (≈ 3 KB). `tag` muda a cor da fuselagem (distingue v1/v2). */
export function syntheticAircraftGlb(tag: "v1" | "v2" = "v1"): Uint8Array {
  const c = cube();
  const bin = new Uint8Array(c.pos.byteLength + c.nrm.byteLength + c.idx.byteLength);
  bin.set(new Uint8Array(c.pos.buffer), 0);
  bin.set(new Uint8Array(c.nrm.buffer), c.pos.byteLength);
  bin.set(new Uint8Array(c.idx.buffer), c.pos.byteLength + c.nrm.byteLength);
  // [nome, translação, escala, material]
  const parts: [string, number[], number[], number][] = [
    ["Fuselage", [0, 0, 0], [1.3, 1.4, 15], 0],
    ["Wing_L", [-2.6, 0, -0.5], [4.2, 0.25, 3.2], 0],
    ["Wing_R", [2.6, 0, -0.5], [4.2, 0.25, 3.2], 0],
    ["Aileron_L", [-3.6, 0, -2.6], [2.0, 0.2, 0.9], 1],
    ["Aileron_R", [3.6, 0, -2.6], [2.0, 0.2, 0.9], 1],
    ["Flap_L", [-1.5, 0, -2.6], [1.8, 0.2, 0.9], 1],
    ["Flap_R", [1.5, 0, -2.6], [1.8, 0.2, 0.9], 1],
    ["Elevator_L", [-1.8, 0, -7.2], [2.4, 0.2, 1.2], 1],
    ["Elevator_R", [1.8, 0, -7.2], [2.4, 0.2, 1.2], 1],
    ["Rudder", [0, 2.0, -7.0], [0.25, 2.6, 1.4], 1],
    ["LandingGear", [0, -1.3, 0.5], [2.4, 1.0, 0.4], 2],
    ["Pylon_IR_L", [-4.6, -0.3, -0.5], [0.2, 0.2, 2.6], 2],
    ["Pylon_IR_R", [4.6, -0.3, -0.5], [0.2, 0.2, 2.6], 2],
    ["Nozzle", [0, 0, -7.9], [0.9, 0.9, 0.6], 2],
    ["Canopy", [0, 0.9, 4.5], [0.9, 0.6, 2.4], 3],
  ];
  const json = {
    asset: { version: "2.0", generator: "SBVS PRD03 synthetic" },
    scene: 0,
    scenes: [{ name: "SBVS_Synthetic", nodes: [0] }],
    nodes: [
      { name: `Aircraft_${tag}`, children: parts.map((_, i) => i + 1) },
      ...parts.map(([name, t, s, m]) => ({ name, translation: t, scale: s, mesh: m })),
    ],
    meshes: [0, 1, 2, 3].map((m) => ({ name: `Box_${m}`, primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: m }] })),
    materials: [
      { name: "Paint", pbrMetallicRoughness: { baseColorFactor: tag === "v1" ? [0.55, 0.6, 0.66, 1] : [0.85, 0.45, 0.12, 1], metallicFactor: 0.3, roughnessFactor: 0.5 } },
      { name: "Surfaces", pbrMetallicRoughness: { baseColorFactor: [0.95, 0.85, 0.2, 1], metallicFactor: 0.1, roughnessFactor: 0.6 } },
      { name: "Dark", pbrMetallicRoughness: { baseColorFactor: [0.15, 0.16, 0.18, 1], metallicFactor: 0.5, roughnessFactor: 0.5 } },
      { name: "Glass", pbrMetallicRoughness: { baseColorFactor: [0.2, 0.5, 0.7, 1], metallicFactor: 0.8, roughnessFactor: 0.1 } },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 24, type: "VEC3", min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
      { bufferView: 1, componentType: 5126, count: 24, type: "VEC3" },
      { bufferView: 2, componentType: 5123, count: 36, type: "SCALAR" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: c.pos.byteLength, target: 34962 },
      { buffer: 0, byteOffset: c.pos.byteLength, byteLength: c.nrm.byteLength, target: 34962 },
      { buffer: 0, byteOffset: c.pos.byteLength + c.nrm.byteLength, byteLength: c.idx.byteLength, target: 34963 },
    ],
    buffers: [{ byteLength: bin.byteLength }],
  };
  return buildGlb(json, bin);
}

function art(id: string, label: string, channel: ArticulationDef["channel"], objectName: string, extra: Partial<ArticulationDef> = {}): ArticulationDef {
  return {
    id, label, channel, object: `uuid-${id}`, objectName, axis: [1, 0, 0], reverse: false, neutral: 0,
    min: -20, max: 20, slew: 8, gain: 20, pivot: null, autoPivot: true, enabled: true, manual: null, source: "alias", ...extra,
  };
}

/** LabConfig equivalente ao que o laboratório (PRD 02) produz para o GLB sintético. */
export const SYNTHETIC_LAB: LabConfig = {
  version: 1, aircraftId: "imported:sintetico", name: "Sintético", preset: "fighter",
  articulations: [
    art("a1", "Aileron esquerdo", "aileron", "Aileron_L"),
    art("a2", "Aileron direito", "aileron", "Aileron_R", { reverse: true }),
    art("e1", "Profundor esquerdo", "elevator", "Elevator_L", { min: -25, max: 25, gain: 25 }),
    art("e2", "Profundor direito", "elevator", "Elevator_R", { min: -25, max: 25, gain: 25 }),
    art("r", "Leme", "rudder", "Rudder", { axis: [0, 1, 0], min: -25, max: 25, gain: 25 }),
    art("f1", "Flap esquerdo", "flaps", "Flap_L", { min: 0, max: -35, gain: 35, reverse: true }),
    art("f2", "Flap direito", "flaps", "Flap_R", { min: 0, max: -35, gain: 35, reverse: true }),
    // trem: translação (recolhe 1,2 m para dentro da fuselagem quando gearPos → 0)
    art("g", "Trem de pouso", "gear", "LandingGear", { translate: { vector: [0, 1, 0], distance: 1.2 }, min: -100, max: 0, gain: 100, reverse: true, neutral: 100 }),
  ],
  clip: { idx: -1, speed: 1, loop: true }, updatedAt: 0,
};

/** Manifesto completo do F-16C sintético (coordenadas no referencial do GLB, nariz +Z). */
export function syntheticF16Manifest(name = "F-16C (modelo sintético de teste)"): AircraftAssetManifest {
  return manifestFromLab({
    aircraftId: "f16", name, lab: SYNTHETIC_LAB, scale: 1, orientation: { x: 0, y: 180, z: 0 },
    dimensions: { length: 15.9, wingspan: 10.2, height: 4.9 },
    points: {
      hardpoints: [
        { id: "ir-l", kind: "missileIR", position: [-4.6, -0.5, -0.5], node: "Pylon_IR_L", index: 0 },
        { id: "ir-r", kind: "missileIR", position: [4.6, -0.5, -0.5], node: "Pylon_IR_R", index: 1 },
        { id: "rad-c", kind: "missileRAD", position: [0, -0.9, 1], node: null, index: 0 },
        { id: "bomb-c", kind: "bomb", position: [0, -1, -1.5], node: null, index: 0 },
        { id: "gun", kind: "cannon", position: [-0.8, 0.3, 5.5], node: null },
        { id: "cm", kind: "countermeasure", position: [0, -0.4, -6.5], node: null },
      ],
      engines: [{ id: "eng1", position: [0, 0, -8.2], node: "Nozzle", afterburner: true, radius: 0.45 }],
      emitters: [
        { id: "smk", kind: "smoke", position: [0, 0, -8.4] },
        { id: "ab", kind: "afterburner", position: [0, 0, -8.3], scale: 1 },
        { id: "boom", kind: "explosion", position: [0, 0, 0] },
      ],
      lights: [
        { id: "nav-l", kind: "nav", position: [-4.8, 0, -0.5], color: "#ff2a2a" },
        { id: "nav-r", kind: "nav", position: [4.8, 0, -0.5], color: "#22ff55" },
        { id: "beacon", kind: "beacon", position: [0, 3.4, -7.2], color: "#ff3b1f" },
        { id: "strobe", kind: "strobe", position: [0, -0.8, -7.6], color: "#ffffff" },
        { id: "land", kind: "landing", position: [0, -1.1, 1.2], color: "#fff4e0" },
      ],
      landingGear: { retractable: true, nodes: ["LandingGear"] },
      materials: [{ name: "Paint", texture: null }, { name: "Surfaces", texture: null }],
      cockpit: { eye: [0, 1.15, 4.6], orientation: { pitch: -2, yaw: 0, roll: 0 }, fov: 70, nodes: ["Canopy"] },
    },
  });
}
