/**
 * Detecção de pontos do manifesto (PRD 03 §4, §8, §9) a partir dos NOMES dos nós
 * do modelo carregado no Inspector — sugestão inicial, sempre editável no JSON
 * avançado. Coordenadas no referencial do GLB (raiz importada), como o manifesto exige.
 */
import * as THREE from "three";
import type { AircraftAssetManifest, HardpointKind, LightKind, ManifestCockpit, ManifestHardpoint, ManifestLight, Vec3 } from "./manifest";

type Points = Pick<AircraftAssetManifest, "hardpoints" | "emitters" | "engines" | "lights" | "landingGear" | "lods" | "cockpit" | "materials">;

const HP_RULES: [HardpointKind, RegExp][] = [
  ["missileIR", /(aim[-_ ]?9|sidewinder|r[-_ ]?73|ir[-_ ]?missile|missile[-_ ]?ir|(hp|pylon|station)[-_ ]?ir)/i],
  ["missileRAD", /(aim[-_ ]?120|aim[-_ ]?7|amraam|sparrow|r[-_ ]?77|rad[-_ ]?missile|missile[-_ ]?rad|(hp|pylon|station)[-_ ]?rad)/i],
  ["bomb", /(mk[-_ ]?8\d|gbu|bomb|bomba|(hp|pylon|station)[-_ ]?bomb)/i],
  ["cannon", /(^gun|gun[-_ ]?(port|muzzle)|cannon|canhao|canhão|m61|gau[-_ ]?\d)/i],
  ["countermeasure", /(flare|chaff|cm[-_ ]?disp|dispenser|contramedida)/i],
];
const LIGHT_RULES: [LightKind, RegExp][] = [
  ["nav", /(nav[-_ ]?light|light[-_ ]?nav|^nav[-_ ]?(l|r|left|right|tail))/i],
  ["beacon", /beacon/i],
  ["strobe", /strobe/i],
  ["landing", /(landing[-_ ]?light|light[-_ ]?landing|ldg[-_ ]?light)/i],
  ["taxi", /taxi[-_ ]?light/i],
  ["cockpit", /(cockpit[-_ ]?light|luz[-_ ]?(do[-_ ]?)?cockpit|dome[-_ ]?light|cabin[-_ ]?light)/i],
];
const ENGINE_RE = /(nozzle|exhaust|engine|motor|turbine|bocal|escapamento)/i;
const GEAR_RE = /(gear|wheel|strut|bequilha|trem|roda)/i;
const COCKPIT_RE = /(cockpit|canopy|panel|hud|seat|cabine|painel)/i;
const EYE_RE = /(pilot[-_ ]?eye|eye[-_ ]?point|^eye$|cockpit[-_ ]?cam(era)?|pov)/i;
const LOD_RE = /(?:^|[-_ ])lod[-_ ]?(\d)$/i;

const side = (name: string): "l" | "r" | null => (/(^|[-_ .])(l|left|esq)([-_ .]|$)/i.test(name) ? "l" : /(^|[-_ .])(r|right|dir)([-_ .]|$)/i.test(name) ? "r" : null);

export function detectManifestPoints(root: THREE.Object3D, materialNames: string[] = []): Points {
  root.updateMatrixWorld(true);
  const local = (o: THREE.Object3D): Vec3 => {
    const p = root.worldToLocal(o.getWorldPosition(new THREE.Vector3()));
    return [+p.x.toFixed(4), +p.y.toFixed(4), +p.z.toFixed(4)];
  };
  const nodes: THREE.Object3D[] = [];
  root.traverse((o) => {
    if (o !== root && o.name && !o.name.startsWith("__")) nodes.push(o);
  });
  const hardpoints: ManifestHardpoint[] = [];
  const counters: Record<string, number> = {};
  const used = new Set<THREE.Object3D>();
  for (const o of nodes) {
    for (const [kind, re] of HP_RULES) {
      if (!re.test(o.name)) continue;
      // evita registrar filhos do mesmo hardpoint
      let anc = o.parent;
      let dup = false;
      while (anc) {
        if (used.has(anc)) dup = true;
        anc = anc.parent;
      }
      if (dup) break;
      used.add(o);
      const i = counters[kind] ?? 0;
      counters[kind] = i + 1;
      hardpoints.push({ id: `${kind}-${i}`.slice(0, 80), kind, position: local(o), node: kind === "cannon" || kind === "countermeasure" ? null : o.name, index: i });
      break;
    }
  }
  const engNodes = nodes.filter((o) => ENGINE_RE.test(o.name) && !nodes.some((p) => p !== o && ENGINE_RE.test(p.name) && isAncestor(p, o)));
  const engines = engNodes.slice(0, 8).map((o, i) => ({ id: `eng${i}`, position: local(o), node: o.name, afterburner: true }));
  const emitters = engines.map((e, i) => ({ id: `smoke${i}`, kind: "smoke" as const, position: e.position, node: null }));
  const lights: ManifestLight[] = [];
  for (const o of nodes) {
    for (const [kind, re] of LIGHT_RULES) {
      if (!re.test(o.name)) continue;
      const sd = side(o.name);
      const color = kind === "nav" ? (sd === "l" ? "#ff2a2a" : sd === "r" ? "#22ff55" : "#ffffff") : kind === "beacon" ? "#ff3b1f" : kind === "landing" || kind === "taxi" ? "#fff4e0" : kind === "cockpit" ? "#ffd2a1" : "#ffffff";
      lights.push({ id: `${kind}${lights.length}`, kind, position: local(o), color, node: o.name });
      break;
    }
  }
  const gearNodes = nodes.filter((o) => GEAR_RE.test(o.name) && !nodes.some((p) => p !== o && GEAR_RE.test(p.name) && isAncestor(p, o))).map((o) => o.name);
  const ckNodes = nodes.filter((o) => COCKPIT_RE.test(o.name) && !nodes.some((p) => p !== o && COCKPIT_RE.test(p.name) && isAncestor(p, o)));
  const eyeNode = nodes.find((o) => EYE_RE.test(o.name));
  let eye: Vec3 | null = eyeNode ? local(eyeNode) : null;
  if (!eye && ckNodes.length) {
    // sem nó de olho: centro da canopy/cabine, ligeiramente acima
    const b = new THREE.Box3();
    for (const o of ckNodes) b.expandByObject(o);
    const c = b.getCenter(new THREE.Vector3());
    const top = new THREE.Vector3(c.x, c.y + (b.max.y - c.y) * 0.3, c.z);
    const p = root.worldToLocal(top);
    eye = [+p.x.toFixed(4), +p.y.toFixed(4), +p.z.toFixed(4)];
  }
  const cockpit: ManifestCockpit = { eye, orientation: { pitch: 0, yaw: 0, roll: 0 }, fov: eye ? 70 : null, nodes: eyeNode ? [] : ckNodes.map((o) => o.name).slice(0, 32) };
  const lods = nodes
    .map((o) => ({ o, m: o.name.match(LOD_RE) }))
    .filter((x) => x.m)
    .map((x) => ({ level: Number(x.m![1]), node: x.o.name, distance: [0, 150, 400, 900, 1800, 3500, 6000, 9000][Number(x.m![1])] ?? 9000 }))
    .filter((l, i, arr) => arr.findIndex((y) => y.level === l.level) === i)
    .slice(0, 8);
  return {
    hardpoints,
    emitters,
    engines,
    lights,
    landingGear: { retractable: true, nodes: gearNodes.slice(0, 64) },
    lods: lods.length > 1 ? lods : [],
    cockpit,
    materials: [...new Set(materialNames.filter(Boolean))].slice(0, 128).map((name) => ({ name, texture: null })),
  };
}

function isAncestor(a: THREE.Object3D, b: THREE.Object3D) {
  let p = b.parent;
  while (p) {
    if (p === a) return true;
    p = p.parent;
  }
  return false;
}
