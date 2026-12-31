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
import type { NodeRef, SeparationDef, MeshCutDef } from "./separationDef";

export type { NodeRef, SeparationDef, MeshCutDef };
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

/** Nó de uma parte pelo id marcado (`def.id` = A/nó novo, `${def.id}:b` = parte B do corte). */
export function findSeparationNodeById(root: THREE.Object3D, separationId: string): THREE.Object3D | null {
  let found: THREE.Object3D | null = null;
  root.traverse((o) => { if (!found && separationIdOf(o) === separationId) found = o; });
  return found;
}

/**
 * Resolve uma referência mesmo depois que separações moveram o nó (a cadeia
 * de ancestrais ganhou o nó novo no meio): tenta a referência exata e, se
 * falhar, o nome original na mesma ocorrência entre homônimos.
 */
function resolveNodeRefFlexible(root: THREE.Object3D, ref: NodeRef): THREE.Object3D | null {
  const exact = resolveNodeRef(root, ref);
  if (exact) return exact;
  const byName: THREE.Object3D[] = [];
  root.traverse((o) => { if (o !== root && o.name === ref.name && !separationIdOf(o)) byName.push(o); });
  return byName[ref.occurrence] ?? byName[0] ?? null;
}

/** Renomeia um nó (e o mesh filho homônimo das partes de corte) preservando o resto. */
export function renameSeparationNode(node: THREE.Object3D, name: string) {
  const old = node.name;
  node.name = name;
  for (const c of node.children) if (c.name === old) c.name = name;
}

/** Aplica o nome do objeto que fica (restante), se a definição tiver um. */
function applyRestName(root: THREE.Object3D, def: SeparationDef) {
  if (!def.restName || !def.restTarget) return;
  const target = resolveNodeRefFlexible(root, def.restTarget);
  if (target && target.name !== def.restName) renameSeparationNode(target, def.restName);
}

/**
 * Aplica as separações persistidas na carga do modelo. Idempotente e
 * tolerante: origem ausente (GLB trocado) é pulada e reportada, nunca quebra.
 * Separar/cortar primeiro; renomear (restante e renameOnly) depois, para as
 * referências com nome original resolverem antes de qualquer nome mudar —
 * é isso que faz os DOIS nomes persistirem ao recarregar.
 */
export function applySeparations(
  root: THREE.Object3D,
  defs: SeparationDef[] | undefined | null,
): { applied: string[]; skipped: string[] } {
  const applied: string[] = [];
  const skipped: string[] = [];
  const list = defs ?? [];
  // 1ª passada: separar/cortar (referências ainda com os nomes originais)
  for (const def of list) {
    if (def.renameOnly) continue;
    const existing = findSeparatedNode(root, def);
    if (existing) {
      // já aplicado (visual do catálogo/Inspector): sincroniza os nomes A/B
      if (existing.name !== def.name) renameSeparationNode(existing, def.name);
      if (def.cut) {
        const partB = findSeparationNodeById(root, `${def.id}:b`);
        if (partB && partB.name !== def.cut.nameB) renameSeparationNode(partB, def.cut.nameB);
      }
      applied.push(def.id);
      continue;
    }
    const sources = def.sources
      .map((s) => resolveNodeRefFlexible(root, s))
      .filter((o): o is THREE.Object3D => o !== null);
    if (!sources.length) { skipped.push(def.id); continue; }
    if (def.cut) {
      const mesh = sources[0] as THREE.Mesh;
      const plane = new THREE.Plane(
        new THREE.Vector3(def.cut.normal[0], def.cut.normal[1], def.cut.normal[2]),
        def.cut.constant,
      );
      const cut = mesh.isMesh ? cutMeshByPlane(mesh, plane, def.name, def.cut.nameB, def.id) : null;
      if (cut) applied.push(def.id); else skipped.push(def.id);
      continue;
    }
    const parent = (def.parent ? resolveNodeRefFlexible(root, def.parent) : null) ?? sources[0].parent ?? root;
    const op = separateObjects(sources, def.name, parent, def.id);
    if (op) applied.push(def.id);
    else skipped.push(def.id);
  }
  // 2ª passada: nomes do restante + renomear qualquer nó (renameOnly)
  for (const def of list) {
    applyRestName(root, def);
    if (!def.renameOnly) continue;
    const target = def.sources[0] ? resolveNodeRefFlexible(root, def.sources[0]) : null;
    if (target) {
      if (target.name !== def.name) renameSeparationNode(target, def.name);
      applied.push(def.id);
    } else if (root.getObjectByName(def.name)) {
      applied.push(def.id); // já renomeado numa aplicação anterior
    } else {
      skipped.push(def.id);
    }
  }
  return { applied, skipped };
}

// ---------------- corte geométrico do mesh por plano ----------------
// Recorta os triângulos da malha (Sutherland–Hodgman por triângulo) nos
// dois lados do plano, interpolando TODOS os atributos (posição, normal,
// UV, cor...) nos vértices novos da linha de corte. A superfície cortada
// fica aberta (sem tampa): é o comportamento de "separar em duas partes"
// para articular/mover cada parte; fechar o sólido exigiria triangulação
// do contorno, fora do escopo.

type ClipVert = { attrs: Map<string, number[]>; d: number };

function clipSide(
  geo: THREE.BufferGeometry,
  plane: THREE.Plane,
  keepPositive: boolean,
): THREE.BufferGeometry | null {
  const pos = geo.getAttribute("position");
  if (!pos) return null;
  const attrNames = Object.keys(geo.attributes);
  const index = geo.getIndex();
  const triCount = Math.floor((index ? index.count : pos.count) / 3);
  const groups = geo.groups.length ? geo.groups : [{ start: 0, count: triCount * 3, materialIndex: 0 }];
  const matOfTri = (t: number) => {
    for (const g of groups) if (t * 3 >= g.start && t * 3 < g.start + g.count) return g.materialIndex ?? 0;
    return 0;
  };
  const vertAt = (vi: number): ClipVert => {
    const attrs = new Map<string, number[]>();
    for (const name of attrNames) {
      const a = geo.getAttribute(name);
      const arr: number[] = [];
      for (let k = 0; k < a.itemSize; k++) arr.push(a.getComponent(vi, k));
      attrs.set(name, arr);
    }
    const p = attrs.get("position")!;
    return { attrs, d: plane.normal.x * p[0] + plane.normal.y * p[1] + plane.normal.z * p[2] + plane.constant };
  };
  const lerpVert = (a: ClipVert, b: ClipVert, t: number): ClipVert => {
    const attrs = new Map<string, number[]>();
    for (const name of attrNames) {
      const av = a.attrs.get(name)!; const bv = b.attrs.get(name)!;
      attrs.set(name, av.map((v, k) => v + (bv[k] - v) * t));
    }
    return { attrs, d: 0 };
  };
  const out: { mat: number; verts: ClipVert[] }[] = [];
  for (let t = 0; t < triCount; t++) {
    const idx = [0, 1, 2].map((k) => (index ? index.getX(t * 3 + k) : t * 3 + k));
    let poly = idx.map(vertAt);
    const clipped: ClipVert[] = [];
    for (let i = 0; i < poly.length; i++) {
      const cur = poly[i]; const prev = poly[(i + poly.length - 1) % poly.length];
      const curIn = keepPositive ? cur.d >= -1e-9 : cur.d <= 1e-9;
      const prevIn = keepPositive ? prev.d >= -1e-9 : prev.d <= 1e-9;
      if (curIn !== prevIn) {
        const tt = prev.d / (prev.d - cur.d);
        clipped.push(lerpVert(prev, cur, tt));
      }
      if (curIn) clipped.push(cur);
    }
    poly = clipped;
    for (let i = 1; i + 1 < poly.length; i++) {
      out.push({ mat: matOfTri(t), verts: [poly[0], poly[i], poly[i + 1]] });
    }
  }
  if (!out.length) return null;
  out.sort((a, b) => a.mat - b.mat);
  const result = new THREE.BufferGeometry();
  for (const name of attrNames) {
    const src = geo.getAttribute(name);
    const arr = new Float32Array(out.length * 3 * src.itemSize);
    out.forEach((tri, ti) => tri.verts.forEach((v, vi) => {
      const vals = v.attrs.get(name)!;
      for (let k = 0; k < src.itemSize; k++) arr[(ti * 3 + vi) * src.itemSize + k] = vals[k];
    }));
    result.setAttribute(name, new THREE.BufferAttribute(arr, src.itemSize, src.normalized));
  }
  let start = 0;
  for (let i = 1; i <= out.length; i++) {
    if (i === out.length || out[i].mat !== out[start].mat) {
      result.addGroup(start * 3, (i - start) * 3, out[start].mat);
      start = i;
    }
  }
  result.computeBoundingBox();
  result.computeBoundingSphere();
  return result;
}

/** As duas metades da geometria cortada pelo plano (null se um lado fica vazio). */
export function clipGeometryByPlane(
  geo: THREE.BufferGeometry,
  plane: THREE.Plane,
): [THREE.BufferGeometry, THREE.BufferGeometry] | null {
  const a = clipSide(geo, plane, false);
  const b = clipSide(geo, plane, true);
  if (!a || !b) { a?.dispose(); b?.dispose(); return null; }
  return [a, b];
}

export interface MeshCutOp {
  groupA: THREE.Group;
  groupB: THREE.Group;
  undo: () => void;
}

/**
 * Corta o mesh de verdade em duas partes: o mesh original sai de cena e
 * nascem dois nós nomeados (mesmo pai/pivô do original), cada um com a sua
 * metade da malha e o mesmo material. `undo` restaura o mesh original.
 */
export function cutMeshByPlane(
  mesh: THREE.Mesh,
  plane: THREE.Plane,
  nameA: string,
  nameB: string,
  separationId: string,
): MeshCutOp | null {
  const parent = mesh.parent;
  if (!parent || !mesh.geometry) return null;
  const halves = clipGeometryByPlane(mesh.geometry, plane);
  if (!halves) return null;
  const index = parent.children.indexOf(mesh);
  const mk = (geo: THREE.BufferGeometry, name: string, id: string) => {
    const g = new THREE.Group();
    g.name = name;
    g.userData.separationId = id;
    g.position.copy(mesh.position);
    g.quaternion.copy(mesh.quaternion);
    g.scale.copy(mesh.scale);
    const m = new THREE.Mesh(geo, mesh.material);
    m.name = name;
    m.castShadow = mesh.castShadow;
    m.receiveShadow = mesh.receiveShadow;
    g.add(m);
    return g;
  };
  const groupA = mk(halves[0], nameA, separationId);
  const groupB = mk(halves[1], nameB, `${separationId}:b`);
  parent.remove(mesh);
  parent.add(groupA, groupB);
  parent.children.splice(parent.children.indexOf(groupA), 1);
  parent.children.splice(parent.children.indexOf(groupB), 1);
  parent.children.splice(index, 0, groupA, groupB);
  parent.updateMatrixWorld(true);
  return {
    groupA, groupB,
    undo: () => {
      groupA.removeFromParent();
      groupB.removeFromParent();
      halves[0].dispose(); halves[1].dispose();
      parent.add(mesh);
      parent.children.splice(parent.children.indexOf(mesh), 1);
      parent.children.splice(Math.min(index, parent.children.length), 0, mesh);
      parent.updateMatrixWorld(true);
    },
  };
}
