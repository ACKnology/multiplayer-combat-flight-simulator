// Gelo VISUAL nas asas (pedido do Chris, 31/12/2026): a formação de
// gelo aparece no modelo, crescendo gradualmente conforme o gelo físico
// (envDamage ice01) se forma — não só número/efeito aerodinâmico.
//
// Realismo do acréscimo (accretion):
//  - nasce no BORDO DE ATAQUE (onde a gota super-resfriada bate), asas,
//    estabilizador, deriva e nariz/spinner;
//  - começa como película translúcida e brilhante (clear ice) e vira
//    camada branca, fosca e irregular (rime) conforme engrossa;
//  - cada grumo tem limiar próprio: a cobertura se espalha aos poucos,
//    primeiro perto da raiz/centro, depois até as pontas;
//  - geada fina se espalha pela superfície superior atrás do bordo;
//  - derrete na mesma ordem inversa quando ice01 cai (anti-gelo/ar quente).
// Geometria criada uma vez; por quadro só escala/opacidade (barato).

import * as THREE from "three";
import { blobScale, iceVisualParams } from "./iceGrowth";

// pseudo-aleatório determinístico (mesma aeronave, mesmo desenho)
function rand(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

interface Blob { mesh: THREE.Mesh; base: THREE.Vector3; threshold: number }

export class IceVisual {
  group = new THREE.Group();
  private blobs: Blob[] = [];
  private frost: Blob[] = [];
  private mat: THREE.MeshStandardMaterial;
  private frostMat: THREE.MeshStandardMaterial;

  /**
   * @param span envergadura (m)  @param length comprimento (m)
   * @param wingY altura da asa   @param wingZ z do centro da asa
   * @param chord corda média da asa
   */
  constructor(span: number, length: number, wingY: number, wingZ: number, chord: number) {
    this.group.name = "__ice_visual";
    this.mat = new THREE.MeshStandardMaterial({
      color: 0xdfeef8, roughness: 0.22, metalness: 0,
      transparent: true, opacity: 0, depthWrite: false,
    });
    this.frostMat = new THREE.MeshStandardMaterial({
      color: 0xf4f9fd, roughness: 0.9, metalness: 0,
      transparent: true, opacity: 0, depthWrite: false,
    });
    const geo = new THREE.IcosahedronGeometry(1, 1);
    let seed = 1;
    const addBlob = (
      x: number, y: number, z: number, sx: number, sy: number, sz: number,
      threshold: number, frost = false,
    ) => {
      const mesh = new THREE.Mesh(geo, frost ? this.frostMat : this.mat);
      mesh.position.set(x, y, z);
      mesh.rotation.set(rand(seed) * 3, rand(seed + 1) * 3, rand(seed + 2) * 3);
      seed += 3;
      mesh.renderOrder = 8;
      mesh.visible = false;
      this.group.add(mesh);
      (frost ? this.frost : this.blobs).push({
        mesh, base: new THREE.Vector3(sx, sy, sz), threshold,
      });
    };

    // bordo de ataque das asas: fileira de grumos irregulares raiz->ponta,
    // levemente enrolando p/ cima/baixo do bordo (chifre de gelo)
    const leZ = wingZ - chord * 0.5;
    for (const side of [-1, 1]) {
      const n = 26;
      for (let i = 0; i < n; i++) {
        const f = i / (n - 1); // 0 raiz, 1 ponta
        const x = side * (span * 0.06 + f * span * 0.43);
        const sweep = f * chord * 0.55; // enflechamento aprox. do bordo
        const taper = 1 - f * 0.45;
        const jitter = (rand(seed) - 0.5) * chord * 0.08;
        addBlob(
          x, wingY + (rand(seed + 5) - 0.5) * 0.06, leZ + sweep + jitter,
          span * 0.02 * taper + 0.05, 0.055 * taper + 0.02, chord * 0.16 * taper,
          f * 0.55 + rand(seed + 9) * 0.12,
        );
        // chifre superior: segundo grumo menor acima do bordo
        if (i % 2 === 0) {
          addBlob(
            x, wingY + 0.07 * taper, leZ + sweep + chord * 0.05,
            span * 0.014 * taper + 0.03, 0.04 * taper + 0.015, chord * 0.1 * taper,
            0.18 + f * 0.55 + rand(seed + 13) * 0.12,
          );
        }
        // geada na superfície superior, atrás do bordo
        if (i % 2 === 1) {
          addBlob(
            x, wingY + 0.045, leZ + sweep + chord * (0.22 + rand(seed + 17) * 0.3),
            span * 0.028, 0.012, chord * 0.2,
            0.1 + f * 0.6 + rand(seed + 19) * 0.15, true,
          );
        }
      }
    }
    // estabilizador horizontal (bordo de ataque, menor e mais fino:
    // congela antes da asa — limiares menores)
    const tailZ = length * 0.44, tailSpan = span * 0.36;
    for (const side of [-1, 1]) {
      for (let i = 0; i < 10; i++) {
        const f = i / 9;
        addBlob(
          side * (0.3 + f * tailSpan * 0.5), 0.25, tailZ - chord * 0.22 + f * chord * 0.2,
          span * 0.012 + 0.03, 0.035, chord * 0.09,
          f * 0.4 + rand(seed + 23) * 0.1,
        );
      }
    }
    // deriva (bordo de ataque vertical) e nariz
    for (let i = 0; i < 8; i++) {
      const f = i / 7;
      addBlob(0, 0.5 + f * length * 0.09, length * 0.4 + f * length * 0.05,
        0.035, length * 0.016, chord * 0.08, f * 0.45 + rand(seed + 29) * 0.1);
    }
    addBlob(0, 0.05, -length * 0.48, 0.09, 0.09, 0.16, 0.05);
    addBlob(0, 0.18, -length * 0.36, 0.14, 0.05, 0.2, 0.22, true); // geada no nariz/canopy
    this.group.visible = false;
  }

  /** Atualiza pelo gelo físico; chamar por quadro (barato). */
  update(ice01: number) {
    const p = iceVisualParams(ice01);
    this.group.visible = p.visible;
    if (!p.visible) return;
    this.mat.opacity = p.opacity;
    this.mat.roughness = 0.15 + 0.75 * p.rime01;
    this.mat.color.setHSL(0.56, 0.35 - 0.25 * p.rime01, 0.82 + 0.13 * p.rime01);
    this.frostMat.opacity = 0.55 * p.opacity * p.rime01 + 0.12 * p.opacity;
    for (const b of this.blobs) {
      const s = blobScale(ice01, b.threshold) * (0.25 + 0.95 * p.thickness);
      b.mesh.visible = s > 0.01;
      if (b.mesh.visible) b.mesh.scale.set(b.base.x * s, b.base.y * (0.4 + s), b.base.z * s);
    }
    for (const b of this.frost) {
      const s = blobScale(ice01, b.threshold);
      b.mesh.visible = s > 0.01;
      if (b.mesh.visible) b.mesh.scale.set(b.base.x * (0.4 + s), b.base.y, b.base.z * (0.4 + s));
    }
  }

  dispose() {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    this.mat.dispose();
    this.frostMat.dispose();
  }
}
