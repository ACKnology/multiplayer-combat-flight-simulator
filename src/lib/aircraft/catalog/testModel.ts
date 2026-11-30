/**
 * GLB SINTÉTICO de referência (testes e validação E2E do PRD 03).
 * Não é um F-16 real: são caixas com os nós nomeados que um modelo real deveria
 * ter (Aileron_L/R, Elevator_L/R, Rudder, Flap_L/R, LandingGear, pilones…).
 * Nariz para +Z (convenção glTF) → o manifesto usa orientação y = 180°.
 */
import { buildGlb } from "./files";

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
