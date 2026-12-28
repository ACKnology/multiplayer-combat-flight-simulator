/**
 * Geometria grosseira da aeronave extraída das malhas 3D (GLB importado ou
 * procedural), para a física pelo formato (branch fisica-formato).
 *
 * Não é túnel de vento: classifica triângulos pela orientação e posição —
 * superfícies horizontais laterais viram asa/empenagem horizontal,
 * superfícies verticais traseiras viram deriva, a caixa envolvente dá
 * comprimento/envergadura/altura e o centróide ponderado por área aproxima
 * a distribuição de massa (inércia). Daí derivam CG, centro de sustentação,
 * braços da empenagem e linha de empuxo usados por flightModel.
 *
 * Convenções: x = direita, y = cima, z = para trás (nariz em −z), metros,
 * no referencial local do modelo. Módulo puro (sem THREE), testável em node.
 */

export interface GeometrySpec {
  length: number;
  span: number;
  wingArea: number;
}

export interface AircraftGeometry {
  source: "glb" | "procedural" | "sintetica";
  /** dimensões medidas na malha (m) */
  length: number;
  span: number;
  height: number;
  /** estação do CG a partir do nariz, fração do comprimento (0..1) */
  cgStation: number;
  /** área de asa projetada medida (m²) e a efetiva após sanidade vs ficha */
  wingAreaMeasured: number;
  wingArea: number;
  tailArea: number;
  finArea: number;
  /** posições relativas ao CG (m, z+ para trás) */
  wingZ: number; // centro aerodinâmico da asa (atrás do CG = estável)
  wingY: number;
  wingX: number; // ponto de aplicação de cada semiasa
  tailZ: number; // braço da empenagem horizontal
  tailY: number;
  finZ: number;
  finY: number;
  thrustY: number; // linha de empuxo vs CG
  thrustZ: number;
  /** corda média aerodinâmica aproximada (m) */
  mac: number;
  /** raios de giração por eixo (m), p/ inércia I = m·k² */
  gyro: { x: number; y: number; z: number };
  /** área frontal projetada (m²), p/ arrasto parasita */
  frontalArea: number;
  triangles: number;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

interface Acc { area: number; x: number; y: number; z: number }
const acc = (): Acc => ({ area: 0, x: 0, y: 0, z: 0 });
const add = (a: Acc, area: number, x: number, y: number, z: number) => {
  a.area += area; a.x += area * x; a.y += area * y; a.z += area * z;
};
const centroid = (a: Acc) => a.area > 0
  ? { x: a.x / a.area, y: a.y / a.area, z: a.z / a.area }
  : { x: 0, y: 0, z: 0 };

/**
 * Extrai a geometria de uma sopa de triângulos (9 números por triângulo).
 * `exhausts` são os pontos de exaustão/motor no mesmo referencial.
 * Devolve null se a malha for degenerada (aí vale a ficha).
 */
export function geometryFromTriangles(
  tris: ArrayLike<number>,
  spec: GeometrySpec,
  exhausts: { x: number; y: number; z: number }[] = [],
  source: AircraftGeometry["source"] = "glb",
): AircraftGeometry | null {
  const nTri = Math.floor(tris.length / 9);
  if (nTri < 24 || spec.length <= 0 || spec.span <= 0) return null;

  // caixa envolvente + centróide de superfície (proxy de distribuição)
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < nTri * 9; i += 3) {
    const x = tris[i], y = tris[i + 1], z = tris[i + 2];
    if (!Number.isFinite(x + y + z)) continue;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const rawLen = maxZ - minZ, rawSpan = maxX - minX, rawH = maxY - minY;
  if (!(rawLen > 0.5 && rawSpan > 0.5 && rawH > 0.1)) return null;

  // Escala para as dimensões da ficha: o GLB já deveria estar em metros da
  // aeronave, mas modelo fora de escala não pode quebrar a física — o
  // FORMATO (proporções/posições relativas) é o que entra no cálculo.
  const sz = spec.length / rawLen;
  const sx = spec.span / rawSpan;
  const sy = (sz + sx) / 2;
  const cx = (minX + maxX) / 2;
  // estações longitudinais normalizadas: 0 = nariz, 1 = cauda
  const station = (z: number) => (z - minZ) / rawLen;

  const surf = acc(); // toda a superfície (massa/inércia)
  const wing = acc(), tail = acc(), fin = acc();
  let frontal = 0;
  // meia-largura típica da fuselagem: superfícies além disso são asa/empenagem
  const fuseHalf = 0.075 * rawSpan;

  for (let t = 0; t < nTri; t++) {
    const i = t * 9;
    const ax = tris[i], ay = tris[i + 1], az = tris[i + 2];
    const bx = tris[i + 3], by = tris[i + 4], bz = tris[i + 5];
    const cxv = tris[i + 6], cyv = tris[i + 7], czv = tris[i + 8];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cxv - ax, vy = cyv - ay, vz = czv - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nLen = Math.hypot(nx, ny, nz);
    if (!(nLen > 1e-9)) continue;
    const area = nLen / 2;
    const gx = (ax + bx + cxv) / 3, gy = (ay + by + cyv) / 3, gz = (az + bz + czv) / 3;
    add(surf, area, gx, gy, gz);
    const lateral = Math.abs(gx - cx);
    if (lateral <= fuseHalf * 1.35) frontal += Math.abs(nz) / 2; // só fuselagem (frente+trás)
    const horiz = Math.abs(ny) / nLen; // 1 = superfície horizontal
    const vert = Math.abs(nx) / nLen; // 1 = superfície vertical longitudinal
    const st = station(gz);
    if (horiz > 0.55 && lateral > fuseHalf) {
      // área projetada vista de cima; malha fechada conta topo+fundo,
      // corrigido dividindo por 2 no fechamento
      const proj = Math.abs(ny) / 2;
      if (st > 0.72) add(tail, proj, gx, gy, gz);
      else if (st > 0.18) add(wing, proj, gx, gy, gz);
      // st<=0,18 lateral horizontal = canard/strake dianteiro: entra na asa
      else add(wing, proj * 0.7, gx, gy, gz);
    } else if (vert > 0.55 && st > 0.62 && gy > (minY + maxY) / 2 - 0.1 * rawH) {
      add(fin, Math.abs(nx) / 2, gx, gy, gz);
    }
  }
  if (surf.area <= 0 || wing.area <= 0) return null;

  const wingC = centroid(wing), tailC = centroid(tail), finC = centroid(fin), surfC = centroid(surf);
  const areaScale = sx * sz;
  const wingAreaMeasured = (wing.area / 2) * areaScale;
  // Sanidade vs ficha: formato manda, mas malha absurda (asa dobrada,
  // modelo com hangar junto etc.) não derruba a aeronave — faixa larga.
  const wingArea = clamp(wingAreaMeasured, spec.wingArea * 0.45, spec.wingArea * 1.9);
  const mac = clamp(wingArea / spec.span, 0.5, spec.length * 0.45);

  // CG: um pouco à frente do centro aerodinâmico da asa (margem estática
  // ~6% da corda média), puxado de leve pelo centróide da superfície e
  // limitado a estações plausíveis de aeronave.
  // centro aerodinâmico ≈ 25% da corda média; o centróide da área fica
  // perto do meio da corda, então o AC está à frente dele
  const wingAcZraw = wingC.z - (0.25 * mac) / sz;
  const wingStation = station(wingAcZraw);
  const surfStation = station(surfC.z);
  let cgStation = wingStation - (0.06 * mac) / spec.length;
  cgStation = cgStation * 0.8 + clamp(surfStation, 0.3, 0.62) * 0.2;
  cgStation = clamp(Math.min(cgStation, wingStation - 0.008), 0.34, 0.56); // CG sempre à frente do AC
  const cgZraw = minZ + cgStation * rawLen;
  const cgYraw = clamp(surfC.y, minY + 0.25 * rawH, minY + 0.75 * rawH);
  const relZ = (z: number) => (z - cgZraw) * sz;
  const relY = (y: number) => (y - cgYraw) * sy;

  const tailArea = tail.area > 0
    ? clamp((tail.area / 2) * areaScale, wingArea * 0.07, wingArea * 0.5)
    : wingArea * 0.22;
  const finArea = fin.area > 0
    ? clamp((fin.area / 2) * sy * sz, wingArea * 0.035, wingArea * 0.25)
    : wingArea * 0.13;
  const tailZ = tail.area > 0 ? clamp(relZ(tailC.z), spec.length * 0.22, spec.length * 0.55) : spec.length * 0.4;
  const finZ = fin.area > 0 ? clamp(relZ(finC.z), spec.length * 0.18, spec.length * 0.55) : tailZ;
  // centro aerodinâmico da asa atrás do CG (estabilidade), sem exagero:
  // caça FBW fica perto do neutro, aeronave convencional mais atrás
  const wingZ = clamp(relZ(wingAcZraw), mac * 0.02, mac * 0.55);
  const wingX = clamp(Math.abs(wingC.x - cx) * sx, spec.span * 0.16, spec.span * 0.42);

  // inércia: RMS das distâncias dos centróides ao CG, ponderado por área
  let ix = 0, iy = 0, iz = 0, wSum = 0;
  const stride = Math.max(1, Math.floor(nTri / 20000));
  for (let t = 0; t < nTri; t += stride) {
    const i = t * 9;
    const gx = (tris[i] + tris[i + 3] + tris[i + 6]) / 3;
    const gy = (tris[i + 1] + tris[i + 4] + tris[i + 7]) / 3;
    const gz = (tris[i + 2] + tris[i + 5] + tris[i + 8]) / 3;
    const dx = (gx - cx) * sx, dy = relY(gy), dz = relZ(gz);
    ix += dy * dy + dz * dz;
    iy += dx * dx + dz * dz;
    iz += dx * dx + dy * dy;
    wSum += 1;
  }
  const rms = (v: number) => Math.sqrt(Math.max(0, v / Math.max(1, wSum)));
  // superfície concentra massa nas extremidades: fator 0,82 aproxima o
  // volume interno; limites evitam pena e tijolo
  const gyro = {
    x: clamp(rms(ix) * 0.82, spec.length * 0.08, spec.length * 0.26),
    y: clamp(rms(iy) * 0.82, spec.length * 0.09, spec.length * 0.28),
    z: clamp(rms(iz) * 0.82, spec.span * 0.07, spec.span * 0.24),
  };

  const ex = exhausts.filter((e) => Number.isFinite(e.x + e.y + e.z));
  const thrustY = ex.length ? clamp(ex.reduce((s, e) => s + e.y, 0) / ex.length - cgYraw, -spec.length * 0.12, spec.length * 0.12) * sy : -0.1;
  const thrustZ = ex.length ? clamp(relZ(ex.reduce((s, e) => s + e.z, 0) / ex.length), spec.length * 0.05, spec.length * 0.55) : spec.length * 0.2;

  return {
    source,
    length: spec.length,
    span: spec.span,
    height: rawH * sy,
    cgStation,
    wingAreaMeasured,
    wingArea,
    tailArea,
    finArea,
    wingZ,
    wingY: clamp(relY(wingC.y), -spec.length * 0.1, spec.length * 0.12),
    wingX,
    tailZ,
    tailY: tail.area > 0 ? clamp(relY(tailC.y), -spec.length * 0.08, spec.length * 0.16) : spec.length * 0.04,
    finZ,
    finY: fin.area > 0 ? clamp(relY(finC.y), 0, spec.length * 0.22) : spec.length * 0.09,
    thrustY,
    thrustZ,
    mac,
    gyro,
    frontalArea: clamp((frontal / 2) * sx * sy, wingArea * 0.02, wingArea * 0.6),
    triangles: nTri,
  };
}
