// Testes da colisão pela geometria (Frente 1 item 4 — etapa 5 de
// 30/12/2026): volumes por peça, asa sobre asa com folga livre, ponta
// de asa na fuselagem com as peças certas, contato varrido sem
// tunelamento, cinemática no ponto e segmento×volumes (Frente 7).
// Executar junto dos demais testes puros (node:test), ex.:
//   node --test src/sim/__tests__/collisionVolumes.test.ts (loader TS)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  boundingRadius, buildAircraftVolumes, buildHelicopterVolumes,
  closestSegmentSegment, contactBetweenVolumes, contactKindForVolume,
  contactKinematics, dimsForSpec, partIdsForVolume, rotateVec,
  segmentVsVolumes, sweptContactVolumes,
  type CapsuleVolume, type Pose, type SpecLike,
} from "../collisionVolumes";

const F16: SpecLike = {
  id: "f16", length: 15.06, span: 9.96, wingArea: 28,
  afterburner: true, cockpit: [0.95, -3.4],
};
const C172: SpecLike = {
  id: "c172", length: 8.28, span: 11.0, wingArea: 16,
  propeller: true, cockpit: [0.55, -0.6],
};
const B737: SpecLike = {
  id: "b737", length: 39.5, span: 35.8, wingArea: 125, cockpit: [1.0, -17.4],
};
const I = { x: 0, y: 0, z: 0, w: 1 };
const pose = (x: number, y: number, z: number): Pose => ({ pos: { x, y, z }, quat: I });
const volsOf = (s: SpecLike, scale = 1) => buildAircraftVolumes(dimsForSpec(s, scale));

test("distância segmento×segmento: cruzados, paralelos e ponta-ponta", () => {
  const cruz = closestSegmentSegment(
    { x: -2, y: 0, z: 0 }, { x: 2, y: 0, z: 0 },
    { x: 0, y: 3, z: -2 }, { x: 0, y: 3, z: 2 },
  );
  assert.ok(Math.abs(cruz.dist - 3) < 1e-9, `dist=${cruz.dist}`);
  const par = closestSegmentSegment(
    { x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 },
    { x: 1, y: 2, z: 0 }, { x: 5, y: 2, z: 0 },
  );
  assert.ok(Math.abs(par.dist - 2) < 1e-9);
  const ponta = closestSegmentSegment(
    { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 },
    { x: 4, y: 0, z: 0 }, { x: 5, y: 0, z: 0 },
  );
  assert.ok(Math.abs(ponta.dist - 3) < 1e-9 && ponta.s === 1 && ponta.t === 0);
});

test("volumes por peça existem e o raio envolvente cobre a aeronave", () => {
  const vols = volsOf(F16);
  const parts = new Set(vols.map((v) => v.part));
  for (const p of ["fuselage", "canopy", "wingL", "wingR", "stabL", "stabR", "fin", "engine"] as const) {
    assert.ok(parts.has(p), `falta ${p}`);
  }
  const r = boundingRadius(vols);
  assert.ok(r > F16.length / 2 && r < F16.length * 0.62, `boundR=${r}`);
  // B737: nacelas sob a asa e deriva alta; C172: hélice vira disco
  assert.ok(volsOf(B737).some((v) => v.part === "nacelleL"));
  assert.ok(volsOf(C172).filter((v) => v.part === "propeller").length === 2);
  assert.ok(buildHelicopterVolumes().some((v) => v.part === "rotor"));
});

test("asa sobre asa com folga vertical passa livre (pátio/formação)", () => {
  const vols = volsOf(F16);
  // centros a 6 m laterais: as asas se sobrepõem em planta (a esfera
  // antiga, raio 0,42×envergadura somado = 8,4 m, acusava colisão)
  const mesmoNivel = contactBetweenVolumes(vols, pose(0, 0, 0), vols, pose(6, 0, 0));
  assert.ok(mesmoNivel && mesmoNivel.touching, "mesmo nível encosta");
  assert.equal(mesmoNivel.partA, "wingR");
  assert.equal(mesmoNivel.partB, "wingL");
  // 0,3 m acima: folga real entre as superfícies das asas
  const folga = contactBetweenVolumes(vols, pose(0, 0, 0), vols, pose(6, 0.3, 0));
  assert.ok(folga && !folga.touching && folga.separation > 0.03,
    `sep=${folga?.separation}`);
  // estacionado asa-sobre-asa com 1,2 m de diferença: livre e longe
  const patio = contactBetweenVolumes(vols, pose(0, 0, 0), vols, pose(6, 1.2, 0));
  assert.ok(patio && !patio.touching && patio.separation > 0.4);
  // C172 (asa alta) ao lado de F16 (asa baixa) no pátio: sem fantasma
  const misto = contactBetweenVolumes(volsOf(C172), pose(0, 0.45, 0), vols, pose(7.5, 1.75, 0));
  assert.ok(misto && !misto.touching, `misto sep=${misto?.separation} ${misto?.partA}x${misto?.partB}`);
});

test("ponta de asa na fuselagem: contato com as peças certas e normal lateral", () => {
  const vols = volsOf(F16);
  const c = contactBetweenVolumes(vols, pose(0, 0, 0), vols, pose(5.6, 0, 1.5));
  assert.ok(c && c.touching && c.depth > 0.1);
  assert.equal(c.partA, "wingR");
  assert.equal(c.partB, "fuselage");
  // normal empurra A para longe de B (B está à direita de A: normal −x)
  assert.ok(c.normal.x < -0.8, `normal=${JSON.stringify(c.normal)}`);
  assert.deepEqual(partIdsForVolume(c.partA), ["wingR", "flapR"]);
  assert.equal(contactKindForVolume("wingR", { x: 4.6, y: 0, z: 2 }, F16.length), "wingtipR");
  assert.equal(contactKindForVolume("fin", { x: 0, y: 2, z: 6 }, F16.length), "tail");
});

test("frontal e traseira: nariz e motor são os volumes do toque", () => {
  const vols = volsOf(F16);
  // A atrás de B, mesmo rumo, centros a 14 m (< comprimento): encosta
  const tras = contactBetweenVolumes(vols, pose(0, 0, 0), vols, pose(0, 0, -14));
  assert.ok(tras && tras.touching);
  assert.equal(tras.partA, "fuselage"); // nariz de A
  assert.equal(tras.partB, "engine"); // exaustão de B
  const livre = contactBetweenVolumes(vols, pose(0, 0, 0), vols, pose(0, 0, -17));
  assert.ok(livre && !livre.touching && livre.separation > 0.5);
});

test("contato varrido não tunela em fechamento rápido", () => {
  const vols = volsOf(F16);
  // A cruza a asa de B de cima p/ baixo num passo de 8 m (frontal rápido):
  // nas poses inicial/final está livre, no meio atravessa a asa
  const hit = sweptContactVolumes(
    vols, pose(3.5, 4, 2.2), pose(3.5, -4, 2.2),
    vols, pose(0, 0, 0), pose(0, 0, 0), 8,
  );
  assert.ok(hit && hit.contact.touching, "varredura acha o toque");
  assert.ok(hit.t > 0.1 && hit.t < 0.6, `t=${hit.t}`); // asa esq. de A cruza a deriva de B
  const livre = sweptContactVolumes(
    vols, pose(11, 4, 2.2), pose(11, -4, 2.2), // lateralmente fora das pontas
    vols, pose(0, 0, 0), pose(0, 0, 0), 8,
  );
  assert.equal(livre, null);
});

test("cinemática no ponto: fechamento normal x deslizamento tangencial", () => {
  const vols = volsOf(F16);
  const c = contactBetweenVolumes(vols, pose(0, 0, 0), vols, pose(5.6, 0, 1.5))!;
  // A avança p/ a direita (+x, contra a normal −x): fechamento ~10 m/s
  const frontal = contactKinematics(c,
    { x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 0, y: 0, z: 0 },
    { x: 5.6, y: 0, z: 1.5 }, { x: 0, y: 0, z: 0 });
  assert.ok(frontal.closing > 9 && frontal.tangential < 3,
    `closing=${frontal.closing} tang=${frontal.tangential}`);
  // A desliza p/ frente (−z) raspando: fechamento ~0, tangencial alta
  const raspo = contactKinematics(c,
    { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -30 }, { x: 0, y: 0, z: 0 },
    { x: 5.6, y: 0, z: 1.5 }, { x: 0, y: 0, z: 0 });
  assert.ok(Math.abs(raspo.closing) < 1 && raspo.tangential > 29,
    `closing=${raspo.closing} tang=${raspo.tangential}`);
  // rotação conta no ponto: guinada leva a ponta da asa contra B
  const giro = contactKinematics(c,
    { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: -0.5, z: 0 },
    { x: 5.6, y: 0, z: 1.5 }, { x: 0, y: 0, z: 0 });
  assert.ok(giro.relSpeed > 1, `relSpeed giro=${giro.relSpeed}`);
});

test("segmento×volumes: tiro acerta a peça real e passa entre as asas", () => {
  const vols = volsOf(F16);
  const tiro = (x: number, z: number, pad = 0.1) =>
    segmentVsVolumes({ x, y: 6, z }, { x, y: -6, z }, vols, pose(0, 0, 0), pad);
  assert.equal(tiro(0, 0)?.part, "fuselage");
  assert.equal(tiro(0, -3.3)?.part, "canopy"); // sobre o canopy
  assert.equal(tiro(3.5, 2.6)?.part, "wingR"); // corda da asa direita
  assert.equal(tiro(-3.5, 2.6)?.part, "wingL");
  assert.equal(tiro(0, 6.2)?.part, "fin"); // deriva (tiro de cima no leme)
  assert.equal(tiro(3.5, -2), null); // à frente do bordo de ataque: livre
  assert.equal(tiro(8, 0), null); // fora da envergadura: livre
  // tiro lateral na altura da asa, entre fuselagem e ponta, ao longo de x
  const lateral = segmentVsVolumes(
    { x: -12, y: 2.2, z: 5.6 }, { x: 12, y: 2.2, z: 5.6 }, vols, pose(0, 0, 0), 0.05,
  );
  assert.equal(lateral?.part, "fin");
});

test("pose rotacionada: volumes acompanham a atitude", () => {
  const vols = volsOf(F16);
  // guinada de 90° (nariz p/ +x): ponta da asa direita aponta p/ +z
  const q = { x: 0, y: -Math.SQRT1_2, z: 0, w: Math.SQRT1_2 };
  const tip = rotateVec({ x: 4.98, y: 0, z: 0 }, q);
  assert.ok(Math.abs(tip.z - 4.98) < 0.01 && Math.abs(tip.x) < 0.01, JSON.stringify(tip));
  const c = contactBetweenVolumes(
    vols, { pos: { x: 0, y: 0, z: 0 }, quat: q },
    vols, pose(0, 0, 5.6),
  );
  assert.ok(c && c.touching, `sep=${c?.separation} ${c?.partA}x${c?.partB}`);
});

test("escala ADS-B e tipo desconhecido geram volumes coerentes", () => {
  const grande = volsOf(B737, 1.4); // 747-ish a partir do 737 escalado
  assert.ok(boundingRadius(grande) > boundingRadius(volsOf(B737)) * 1.3);
  const custom: SpecLike = {
    id: "custom-1", length: 12, span: 10, wingArea: 24, cockpit: [0.8, -3],
  };
  const vols: CapsuleVolume[] = volsOf(custom);
  assert.ok(vols.length >= 11);
  const c = contactBetweenVolumes(vols, pose(0, 0, 0), vols, pose(0, 4, 0));
  assert.ok(c && !c.touching, "4 m acima não encosta");
});

test("solo: jato taxiando por cima do caça parado encosta na geometria", () => {
  // alturas reais de trem: F-16 origem a 1,75 m, B737/A320 a ~2,8 m
  const f16 = volsOf(F16);
  const a320 = volsOf(B737, 0.95);
  let hit = null;
  for (let z = 40; z >= -40 && !hit; z -= 1) {
    const c = contactBetweenVolumes(f16, pose(0, 1.75, 0), a320, pose(0, 2.8, z));
    if (c?.touching) hit = c;
  }
  assert.ok(hit, "fuselagem do jato tem que encostar no caça no solo");
});
