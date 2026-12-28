"use client";
import { useEffect, useRef } from "react";
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { byId } from "@/sim/aircraft";
import { buildAircraft } from "@/sim/models";
import { createAircraftVisual, type FactoryVisual, type VisualDiagnostics } from "@/lib/aircraft/factory";
import type { ImportedModelRef } from "@/lib/aircraft/catalog/client";

/**
 * Preview do hangar. Procedural (padrão) ou modelo importado do catálogo (PRD 03),
 * carregado pelo AircraftFactory — falha do GLB mantém o procedural na tela.
 * `demo`: movimenta superfícies/trem do GLB pelo mesmo caminho de estados do voo.
 */
export default function HangarPreview({
  aircraftId,
  imported = null,
  demo = true,
  onDiagnostics,
}: {
  aircraftId: string;
  imported?: ImportedModelRef | null;
  demo?: boolean;
  onDiagnostics?: (d: VisualDiagnostics | null, loading: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const diagRef = useRef(onDiagnostics);
  useEffect(() => {
    diagRef.current = onDiagnostics;
  }, [onDiagnostics]);
  const importedKey = imported ? `${imported.aircraftId}:${imported.version}:${imported.checksum}` : "";

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let disposed = false;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(el.clientWidth, el.clientHeight);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.65;
    pmrem.dispose();
    const camera = new THREE.PerspectiveCamera(40, el.clientWidth / el.clientHeight, 0.1, 500);
    const spec = byId(aircraftId);
    const model = buildAircraft(spec);
    model.gear.visible = false;
    scene.add(model.group);
    let glb: FactoryVisual | null = null;

    if (imported) {
      diagRef.current?.(null, true);
      void createAircraftVisual({ specId: spec.id, imported }).then((v) => {
        if (disposed) {
          v.dispose();
          return;
        }
        diagRef.current?.(v.diagnostics, false);
        if (!v.imported) return; // fallback: o procedural continua em exibição
        glb = v;
        scene.remove(model.group);
        scene.add(v.group);
      });
    } else diagRef.current?.(null, false);

    scene.add(new THREE.HemisphereLight(0xbfd8ff, 0x2a3324, 1.1));
    const key = new THREE.DirectionalLight(0xfff0d8, 2.4);
    key.position.set(12, 18, 8);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0x5ac8ff, 1.4);
    rim.position.set(-14, 6, -10);
    scene.add(rim);

    // pedestal
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(14 * spec.scale, 0.12, 8, 64),
      new THREE.MeshBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.5 })
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = -4 * spec.scale;
    scene.add(ring);

    // órbita manual (arrastar) + zoom (roda/pinça); a rotação automática de
    // exibição pausa ao interagir e retoma após alguns segundos parado.
    const baseR = 30 * spec.scale;
    let ang = 0.6;
    let polar = Math.acos(Math.min(0.95, (7 * spec.scale) / baseR)); // altura inicial
    let radius = baseR;
    let dragging = false;
    let lastInteract = -Infinity;
    const pointers = new Map<number, { x: number; y: number }>();
    let pinchDist = 0;
    const dom = renderer.domElement;
    dom.style.cursor = "grab";
    dom.style.touchAction = "none";
    const onPointerDown = (ev: PointerEvent) => {
      pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      dragging = true;
      lastInteract = performance.now();
      dom.setPointerCapture(ev.pointerId);
      dom.style.cursor = "grabbing";
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      }
    };
    const onPointerMove = (ev: PointerEvent) => {
      const prev = pointers.get(ev.pointerId);
      if (!prev) return;
      pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      lastInteract = performance.now();
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinchDist > 0 && d > 0) radius = THREE.MathUtils.clamp(radius * (pinchDist / d), baseR * 0.25, baseR * 2.5);
        pinchDist = d;
        return;
      }
      ang -= (ev.clientX - prev.x) * 0.008;
      polar = THREE.MathUtils.clamp(polar - (ev.clientY - prev.y) * 0.008, 0.12, Math.PI - 0.12);
    };
    const onPointerUp = (ev: PointerEvent) => {
      pointers.delete(ev.pointerId);
      if (!pointers.size) {
        dragging = false;
        dom.style.cursor = "grab";
      }
      lastInteract = performance.now();
    };
    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault(); // zoom sem rolar a página por trás
      lastInteract = performance.now();
      radius = THREE.MathUtils.clamp(radius * Math.exp(ev.deltaY * 0.0012), baseR * 0.25, baseR * 2.5);
    };
    dom.addEventListener("pointerdown", onPointerDown);
    dom.addEventListener("pointermove", onPointerMove);
    dom.addEventListener("pointerup", onPointerUp);
    dom.addEventListener("pointercancel", onPointerUp);
    dom.addEventListener("wheel", onWheel, { passive: false });

    let raf = 0;
    let last = performance.now();
    let t = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const now = performance.now();
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      t += dt;
      if (!dragging && now - lastInteract > 3000) ang += dt * 0.24; // exibição girando
      camera.position.set(
        Math.sin(polar) * Math.cos(ang) * radius,
        Math.cos(polar) * radius,
        Math.sin(polar) * Math.sin(ang) * radius
      );
      camera.lookAt(0, 0, 0);
      const target = glb ? glb.group : model.group;
      target.rotation.z = Math.sin(ang * 2) * 0.06;
      target.position.y = Math.sin(ang * 1.6) * 0.6;
      if (!glb) {
        if (model.prop) model.prop.rotation.z += 0.4;
      } else if (demo) {
        // mesmos estados que o motor de voo produz (sem física): comandos em seno, trem/flaps em ciclo
        const w = Math.sin(t * 1.3);
        const cyc = (Math.sin(t * 0.35) + 1) / 2;
        glb.update(dt, { rollIn: w, pitchIn: Math.sin(t * 0.9) * 0.8, yawIn: Math.sin(t * 0.7) * 0.6, flaps: cyc, spoilerPos: 0, gearPos: cyc > 0.5 ? 1 : 0, gearMoving: false, gearDown: cyc > 0.5, eng: 0.6 });
      }
      renderer.render(scene, camera);
    };
    loop();

    const onResize = () => {
      renderer.setSize(el.clientWidth, el.clientHeight);
      camera.aspect = el.clientWidth / el.clientHeight;
      camera.updateProjectionMatrix();
    };
    window.addEventListener("resize", onResize);
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      dom.removeEventListener("pointerdown", onPointerDown);
      dom.removeEventListener("pointermove", onPointerMove);
      dom.removeEventListener("pointerup", onPointerUp);
      dom.removeEventListener("pointercancel", onPointerUp);
      dom.removeEventListener("wheel", onWheel);
      (glb as FactoryVisual | null)?.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
    // importedKey identifica a versão; o objeto `imported` pode mudar de identidade sem mudar de conteúdo
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aircraftId, importedKey, demo]);

  return <div ref={ref} className="h-full w-full" title="Arraste para girar a aeronave · roda do mouse para zoom" />;
}
