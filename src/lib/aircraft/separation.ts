/**
 * Separação lógica de elemento/mesh (Inspector, pedido do Chris 31/12/2026).
 *
 * Um mesh (ou vários) que nasceu grudado num nó do GLB ganha um NÓ NOVO,
 * nomeado pelo usuário, sem tocar no arquivo: a separação é uma definição
 * persistida (`LabConfig.separations` — sessão, config exportada e manifesto
 * do catálogo) e aplicada na carga do modelo (reparenting em runtime),
 * ANTES do `ArticulationEngine`, para o nó novo poder ser calibrado/
 * articulado independentemente no LABORATÓRIO e no voo.
 *
 * Endereçamento dos meshes de origem: nome + cadeia de ancestrais (sem os
 * nós sintéticos `__*`) + ocorrência entre homônimos com a mesma cadeia.
 * UUID não serve (muda a cada carga); nome sozinho é ambíguo em GLB com
 * meshes repetidos. Aplicação idempotente: se o nó novo já existe com os
 * meshes dentro, nada acontece (Inspector abrindo um visual que já aplicou).
 */
import * as THREE from "three";
import type { NodeRef, SeparationDef } from "./separationDef";

export type { NodeRef, SeparationDef };
export { sanitizeSeparations, uniqueSeparationName, nextSeparationId, MAX_SEPARATIONS } from "./separationDef";

const isSynthetic = (name: string) => name.startsWith("__");

/** Cadeia de ancestrais nomeados de `obj` até (sem incluir) `root`, sem sintéticos. */
function ancestorNames(root: THREE.Object3D, obj: THREE.Object3D): string[] {
  const names: string[] = [];
  for (let o = obj.parent; o && o !== root; o = o.parent) {
    if (o.name && !isSynthetic(o.name)) names.unshift(o.name);
  }
  return names;
}

function matchesRef(root: THREE.Object3D, obj: THREE.Object3D, ref: NodeRef): boolean {
  if (obj.name !== ref.name) return false;
  const anc = ancestorNames(root, obj);
  // a cadeia gravada precisa ser sufixo da atual: raízes diferentes (visual
  // do Inspector × cena do GLB no voo) acrescentam ancestrais por fora
  if (anc.length < ref.ancestors.length) return false;
  const off = anc.length - ref.ancestors.length;
  return ref.ancestors.every((n, i) => anc[off + i] === n);
}

/** Todos os nós de `root` que casam com a referência, em ordem de travessia. */
function findMatches(root: THREE.Object3D, ref: NodeRef): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  root.traverse((o) => {
    if (o !== root && matchesRef(root, o, ref)) out.push(o);
  });
  return out;
}

export function resolveNodeRef(root: THREE.Object3D, ref: NodeRef): THREE.Object3D | null {
  const matches = findMatches(root, ref);
  return matches[ref.occurrence] ?? matches[0] ?? null;
}

/** Referência estável de um nó vivo (para gravar na definição). */
export function nodeRefOf(root: THREE.Object3D, obj: THREE.Object3D): NodeRef {
  const ancestors = ancestorNames(root, obj);
  const probe: NodeRef = { name: obj.name, ancestors, occurrence: 0 };
  const matches = findMatches(root, probe);
  return { name: obj.name, ancestors, occurrence: Math.max(0, matches.indexOf(obj)) };
}

export function allNodeNames(root: THREE.Object3D): string[] {
  const names: string[] = [];
  root.traverse((o) => { if (o.name) names.push(o.name); });
  return names;
}

/** Nó criado por uma separação (marcado em userData; nome é o dado pelo usuário). */
export function separationIdOf(obj: THREE.Object3D): string | null {
  const v = obj.userData?.separationId;
  return typeof v === "string" && v ? v : null;
}

export interface SeparationOp {
  group: THREE.Group;
  /** desfaz exatamente: meshes de volta ao pai/índice/transformação originais */
  undo: () => void;
}

/**
 * Separa `sources` para dentro de um nó novo chamado `name`, filho de
 * `parent`. Um mesh só, nascendo no mesmo pai: o nó novo herda a
 * transformação local do mesh (mesmo pivô de antes) e o mesh vira filho
 * com transformação identidade. Vários meshes (ou pai diferente): nó novo
 * no centro da caixa conjunta, meshes presos com `attach` (mundo intacto).
 */
export function separateObjects(
  sources: THREE.Object3D[],
  name: string,
  parent: THREE.Object3D,
  separationId: string,
): SeparationOp | null {
  const src = sources.filter((s) => s.parent && s !== parent);
  if (!src.length) return null;
  const saved = src.map((s) => ({
    obj: s,
    parent: s.parent!,
    index: s.parent!.children.indexOf(s),
    pos: s.position.clone(),
    quat: s.quaternion.clone(),
    scale: s.scale.clone(),
  }));
  const group = new THREE.Group();
  group.name = name;
  group.userData.separationId = separationId;
  const single = src.length === 1 && src[0].parent === parent;
  if (single) {
    group.position.copy(src[0].position);
    group.quaternion.copy(src[0].quaternion);
    group.scale.copy(src[0].scale);
    const idx = parent.children.indexOf(src[0]);
    parent.add(group);
    // nó novo ocupa o lugar do mesh na ordem dos irmãos
    parent.children.splice(parent.children.indexOf(group), 1);
    parent.children.splice(idx, 0, group);
    group.add(src[0]);
    src[0].position.set(0, 0, 0);
    src[0].quaternion.identity();
    src[0].scale.set(1, 1, 1);
  } else {
    parent.updateWorldMatrix(true, false);
    const box = new THREE.Box3();
    for (const s of src) box.union(new THREE.Box3().setFromObject(s));
    const center = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
    group.position.copy(parent.worldToLocal(center.clone()));
    parent.add(group);
    group.updateWorldMatrix(true, false);
    for (const s of src) group.attach(s);
  }
  group.updateMatrixWorld(true);
  return {
    group,
    undo: () => {
      for (const s of saved) {
        s.parent.add(s.obj);
        s.parent.children.splice(s.parent.children.indexOf(s.obj), 1);
        s.parent.children.splice(Math.min(s.index, s.parent.children.length), 0, s.obj);
        s.obj.position.copy(s.pos);
        s.obj.quaternion.copy(s.quat);
        s.obj.scale.copy(s.scale);
        s.obj.updateMatrixWorld(true);
      }
      group.removeFromParent();
    },
  };
}

/**
 * Reagrupa: dissolve o nó novo, devolvendo os filhos ao pai dele com a
 * transformação composta (mundo intacto). `undo` reconstrói o nó novo
 * exatamente como estava (cancelar sem salvar).
 */
export function regroupSeparation(group: THREE.Object3D): { undo: () => void } | null {
  const parent = group.parent;
  if (!parent) return null;
  const kids = [...group.children];
  const savedKids = kids.map((k) => ({
    obj: k, pos: k.position.clone(), quat: k.quaternion.clone(), scale: k.scale.clone(),
  }));
  const gPos = group.position.clone();
  const gQuat = group.quaternion.clone();
  const gScale = group.scale.clone();
  const gIndex = parent.children.indexOf(group);
  for (const k of kids) parent.attach(k); // preserva o mundo
  group.removeFromParent();
  return {
    undo: () => {
      group.position.copy(gPos);
      group.quaternion.copy(gQuat);
      group.scale.copy(gScale);
      parent.add(group);
      parent.children.splice(parent.children.indexOf(group), 1);
      parent.children.splice(Math.min(gIndex, parent.children.length), 0, group);
      for (const s of savedKids) {
        group.add(s.obj);
        s.obj.position.copy(s.pos);
        s.obj.quaternion.copy(s.quat);
        s.obj.scale.copy(s.scale);
        s.obj.updateMatrixWorld(true);
      }
      group.updateMatrixWorld(true);
    },
  };
}

/** Acha o nó novo de uma definição já aplicada (por id marcado ou pelo nome). */
export function findSeparatedNode(root: THREE.Object3D, def: SeparationDef): THREE.Object3D | null {
  let byId: THREE.Object3D | null = null;
  root.traverse((o) => { if (!byId && separationIdOf(o) === def.id) byId = o; });
  if (byId) return byId;
  // aplicado por outra instância (ex.: visual do catálogo): nome + contém a origem
  const named = root.getObjectByName(def.name);
  if (named && def.sources.some((s) => named.getObjectByName(s.name))) return named;
  return null;
}

/**
 * Aplica as separações persistidas na carga do modelo. Idempotente e
 * tolerante: origem ausente (GLB trocado) é pulada e reportada, nunca quebra.
 */
export function applySeparations(
  root: THREE.Object3D,
  defs: SeparationDef[] | undefined | null,
): { applied: string[]; skipped: string[] } {
  const applied: string[] = [];
  const skipped: string[] = [];
  for (const def of defs ?? []) {
    if (findSeparatedNode(root, def)) { applied.push(def.id); continue; }
    const sources = def.sources
      .map((s) => resolveNodeRef(root, s))
      .filter((o): o is THREE.Object3D => o !== null);
    if (!sources.length) { skipped.push(def.id); continue; }
    const parent = (def.parent ? resolveNodeRef(root, def.parent) : null) ?? sources[0].parent ?? root;
    const op = separateObjects(sources, def.name, parent, def.id);
    if (op) applied.push(def.id);
    else skipped.push(def.id);
  }
  return { applied, skipped };
}
