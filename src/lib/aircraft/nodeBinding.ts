/**
 * Vínculo de ponto (luz/exaustão) a um nó do GLB COM OFFSET local.
 *
 * Antes: vincular jogava o ponto na origem do nó e ajustar X/Y/Z desvinculava
 * — mover o trem deixava a luz parada. Agora o ponto guarda `nodeOffset`, o
 * deslocamento nas coordenadas LOCAIS do nó/pivô:
 *
 *   posição final (mundo) = node.localToWorld(nodeOffset)
 *
 * então acompanha translação E rotação (e escala) do pivô, no Inspector e no
 * voo, na posição exata ajustada. Ajustar X/Y/Z (referencial do GLB)
 * recalcula o offset MANTENDO o vínculo; desvincular só pelo botão explícito
 * de soltar. Manifesto antigo sem `nodeOffset` = offset zero = comportamento
 * anterior (ponto na origem do nó). `position` (referencial do GLB) é sempre
 * mantida em sincronia como reserva, caso o nó suma do modelo.
 */
import * as THREE from "three";
import type { Vec3 } from "./catalog/manifest";

export interface BoundPoint {
  /** posição no referencial do arquivo GLB (reserva/ponto livre) */
  position: Vec3;
  node?: string | null;
  /** deslocamento local em relação ao nó vinculado; ausente = zero */
  nodeOffset?: Vec3;
}

const round = (v: THREE.Vector3, d: number): Vec3 => {
  const f = 10 ** d;
  return [Math.round(v.x * f) / f + 0, Math.round(v.y * f) / f + 0, Math.round(v.z * f) / f + 0];
};

/** Posição final no mundo: origem do nó + offset local (segue o pivô). */
export function boundWorldPosition(node: THREE.Object3D, nodeOffset?: Vec3 | null): THREE.Vector3 {
  node.updateWorldMatrix(true, false);
  const off = nodeOffset ?? [0, 0, 0];
  return node.localToWorld(new THREE.Vector3(off[0], off[1], off[2]));
}

/** Posição atual do ponto vinculado, no referencial do GLB (p/ os campos X/Y/Z). */
export function glbPositionOfBound(node: THREE.Object3D, glbRoot: THREE.Object3D, nodeOffset?: Vec3 | null): Vec3 {
  glbRoot.updateWorldMatrix(true, false);
  return round(glbRoot.worldToLocal(boundWorldPosition(node, nodeOffset)), 4);
}

/** Offset local que coloca o ponto exatamente em `position` (referencial do GLB). */
export function offsetForGlbPosition(node: THREE.Object3D, glbRoot: THREE.Object3D, position: Vec3): Vec3 {
  glbRoot.updateWorldMatrix(true, false);
  node.updateWorldMatrix(true, false);
  const world = glbRoot.localToWorld(new THREE.Vector3(position[0], position[1], position[2]));
  return round(node.worldToLocal(world), 6);
}

/**
 * Ajusta um eixo X/Y/Z (referencial do GLB) SEM desvincular: se há nó, o
 * offset é recalculado a partir da posição viva atual (outros eixos não
 * pulam mesmo se o pivô já se moveu). Sem nó, é só a posição livre.
 */
export function adjustBoundPointAxis<T extends BoundPoint>(
  point: T,
  axis: number,
  value: number,
  node: THREE.Object3D | null,
  glbRoot: THREE.Object3D | null
): T {
  const base: Vec3 = point.node && node && glbRoot
    ? glbPositionOfBound(node, glbRoot, point.nodeOffset)
    : [...point.position] as Vec3;
  base[axis] = Number.isFinite(value) ? value : 0;
  if (point.node && node && glbRoot) {
    return { ...point, position: base, nodeOffset: offsetForGlbPosition(node, glbRoot, base) };
  }
  return { ...point, position: base };
}

/**
 * Vincula ao nó. Ponto já posicionado (≠ origem) MANTÉM a posição exata — o
 * offset nasce da diferença para o pivô. Ponto novo na origem [0,0,0] pula
 * para o nó (offset zero), como antes, para então ser ajustado.
 */
export function bindPoint<T extends BoundPoint>(
  point: T,
  nodeName: string,
  node: THREE.Object3D | null,
  glbRoot: THREE.Object3D | null,
  nodeGlbPos: Vec3 | null
): T {
  const placed = point.position.some((v) => Math.abs(v) > 1e-9);
  if (placed && node && glbRoot) {
    return { ...point, node: nodeName, nodeOffset: offsetForGlbPosition(node, glbRoot, point.position) };
  }
  return { ...point, node: nodeName, nodeOffset: undefined, ...(nodeGlbPos ? { position: nodeGlbPos } : {}) };
}

/**
 * Solta do nó (só pelo botão explícito): vira ponto livre EXATAMENTE onde
 * está agora (posição viva com offset), sem pular de volta.
 */
export function unbindPoint<T extends BoundPoint>(
  point: T,
  node: THREE.Object3D | null,
  glbRoot: THREE.Object3D | null
): T {
  const position = point.node && node && glbRoot
    ? glbPositionOfBound(node, glbRoot, point.nodeOffset)
    : point.position;
  return { ...point, position, node: null, nodeOffset: undefined };
}

/**
 * Rotação que o pivô sofreu desde a pose de referência (quaternion de mundo
 * capturado na montagem): Δ = qAtual · qReferência⁻¹. Serve para girar junto
 * o feixe da luz de pouso/táxi e a chama da exaustão presas ao nó.
 *
 * ATENÇÃO à referência: ela tem de ser a pose de REPOUSO do nó (modelo como
 * autorado, articulações zeradas — ver ArticulationEngine.restWorldQuaternion),
 * nunca a pose do instante em que a prévia/teste montou. Capturar com o trem
 * recolhido e depois baixar aplicava o delta recolhido→baixado sobre a
 * direção configurada: a luz de pouso que apontava para a frente passava a
 * apontar para baixo (relato do Chris).
 */
export function nodeDeltaQuaternion(node: THREE.Object3D, referenceWorldQuat: THREE.Quaternion): THREE.Quaternion {
  node.updateWorldMatrix(true, false);
  const q = node.getWorldQuaternion(new THREE.Quaternion());
  return q.multiply(referenceWorldQuat.clone().invert());
}

/** Quaternion do nó no referencial de `root` (aeronave/modelo), sem a rotação do root no mundo. */
export function nodeLocalQuaternion(node: THREE.Object3D, root: THREE.Object3D): THREE.Quaternion {
  node.updateWorldMatrix(true, false);
  root.updateWorldMatrix(true, false);
  const rootQ = root.getWorldQuaternion(new THREE.Quaternion());
  return rootQ.invert().multiply(node.getWorldQuaternion(new THREE.Quaternion()));
}

/**
 * Delta de rotação do nó desde a pose de repouso, NO REFERENCIAL DA
 * AERONAVE: Δ = qLocalAtual · qLocalRepouso⁻¹. É o que gira o feixe/chama
 * (direção configurada no referencial da aeronave) sem vazar a rotação da
 * aeronave no mundo (proa/arfagem/rolagem) para dentro da direção — e,
 * quando o nó volta à pose de repouso, Δ = identidade e a direção volta
 * EXATAMENTE à configurada.
 */
export function nodeLocalDeltaQuaternion(
  node: THREE.Object3D,
  root: THREE.Object3D,
  referenceLocalQuat: THREE.Quaternion
): THREE.Quaternion {
  return nodeLocalQuaternion(node, root).multiply(referenceLocalQuat.clone().invert());
}
