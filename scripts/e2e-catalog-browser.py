"""E2E de navegador do catálogo (PRD 03): hangar → voo com o GLB importado.

Pré-requisitos: servidor em BASE (padrão http://localhost:3000) com o F-16 já
associado a um modelo ativo (ex.: `node scripts/e2e-catalog-api.mjs upload-v1`).
Uso: python3 scripts/e2e-catalog-browser.py [hangar|flight|fallback] [saida_dir]
Chromium headless com SwiftShader (lento): timeouts generosos.
"""
import json
import os
import sys
import time

from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://localhost:3000")
MODE = sys.argv[1] if len(sys.argv) > 1 else "flight"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/e2e"
EXPECT = os.environ.get("EXPECT", "imported")  # imported | procedural
os.makedirs(OUT, exist_ok=True)
ARGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]
PREFS = {"sel": "f16", "icao": "SBRJ", "provider": "procedural", "quality": "low", "timeMode": "custom", "startHour": 12,
         "liveWx": False, "startFullscreen": False, "spawnLocation": "apron"}

# ângulo (graus) entre a orientação atual de um nó e a orientação na 1ª leitura
NODE_ANGLE = """(name) => {
  const s = window.__sim; let n = null;
  s.model.group.traverse(o => { if (o.name === name) n = o; });
  if (!n) return null;
  const q = n.getWorldQuaternion(n.quaternion.clone()).premultiply(s.model.group.getWorldQuaternion(n.quaternion.clone()).invert());
  const p = n.getWorldPosition(n.position.clone()); s.model.group.worldToLocal(p);
  return { q: [q.x, q.y, q.z, q.w], p: [p.x, p.y, p.z] };
}"""


def ang(a, b):
    d = abs(sum(x * y for x, y in zip(a["q"], b["q"])))
    import math
    return round(math.degrees(2 * math.acos(min(1.0, d))), 2)


def main():
    errors = []
    with sync_playwright() as p:
        b = p.chromium.launch(args=ARGS)
        ctx = b.new_context(viewport={"width": 1280, "height": 800})
        ctx.add_init_script(f"localStorage.setItem('sbvs-prefs', {json.dumps(json.dumps(PREFS))}); localStorage.setItem('sbvs-callsign','TESTE 03');")
        pg = ctx.new_page()
        pg.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        pg.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
        pg.set_default_timeout(120000)
        pg.goto(BASE + "/", wait_until="domcontentloaded")
        pg.wait_for_selector('[data-aircraft="f16"]')
        time.sleep(6)
        f16 = pg.inner_text('[data-aircraft="f16"]')
        print("hangar F-16:", " ".join(f16.split()))
        has_toggle = pg.locator('[data-testid="visual-toggle"]').count() > 0
        print("toggle procedural/importado:", has_toggle)
        if MODE in ("hangar", "flight"):
            assert "GLB v" in f16, "badge GLB ausente no hangar"
            assert has_toggle
            for _ in range(60):
                if pg.locator('[data-testid="visual-diag"]').count() == 0:
                    break
                time.sleep(1)
            diag = pg.locator('[data-testid="visual-diag"]')
            print("diagnóstico do preview:", diag.inner_text() if diag.count() else "(nenhum — modelo importado exibido)")
            pg.screenshot(path=f"{OUT}/hangar-importado.png", timeout=120000)
        if MODE == "fallback":
            time.sleep(10)
            diag = pg.locator('[data-testid="visual-diag"]')
            print("diagnóstico do preview:", diag.inner_text() if diag.count() else "(nenhum)")
            pg.screenshot(path=f"{OUT}/hangar-fallback.png", timeout=120000)
        if MODE == "hangar":
            b.close()
            return
        pg.get_by_text("DECOLAR DE", exact=False).first.click()
        pg.wait_for_function("() => window.__sim && window.__sim.visualDiagnostics !== undefined", timeout=180000)
        t0 = time.time()
        info = None
        while time.time() - t0 < 180:
            info = pg.evaluate("() => window.__sim ? { v: window.__sim.visualInfo, d: window.__sim.visualDiagnostics } : null")
            if info and (info["d"] or (EXPECT == "procedural" and time.time() - t0 > 20)):
                break
            time.sleep(2)
        print("visual em voo:", json.dumps(info, ensure_ascii=False))
        if EXPECT == "procedural":
            assert info["v"]["source"] == "procedural", "deveria ter caído para o procedural"
            time.sleep(8)
            pg.screenshot(path=f"{OUT}/voo-fallback.png", timeout=120000)
            print("simulador seguiu com o procedural:", pg.evaluate("() => window.__sim.model.group.children.length > 0"))
        else:
            assert info["v"]["source"] == "imported", info
            time.sleep(8)
            pg.screenshot(path=f"{OUT}/voo-importado.png", timeout=120000)
            # ---- comandos de voo → articulações (mesmos estados do FlightEngine)
            base = {n: pg.evaluate(NODE_ANGLE, n) for n in ["Aileron_L", "Aileron_R", "Elevator_L", "Rudder", "Flap_L", "LandingGear"]}
            pg.evaluate("() => window.__sim.setVirtualStick(-1, 1)")
            pg.keyboard.down("KeyE")  # leme (yaw)
            time.sleep(3)
            now = {n: pg.evaluate(NODE_ANGLE, n) for n in base}
            print("aileron L/R (graus):", ang(base["Aileron_L"], now["Aileron_L"]), ang(base["Aileron_R"], now["Aileron_R"]),
                  "| profundor:", ang(base["Elevator_L"], now["Elevator_L"]), "| leme:", ang(base["Rudder"], now["Rudder"]))
            ql, qr = now["Aileron_L"]["q"], now["Aileron_R"]["q"]
            print("ailerons em sentidos opostos:", (ql[0] > 0) != (qr[0] > 0), [round(x, 3) for x in ql], [round(x, 3) for x in qr])
            pg.screenshot(path=f"{OUT}/voo-comandos.png", timeout=120000)
            # vista externa limpa (oculta a interface sobre o canvas) para registrar o GLB articulado
            pg.evaluate("""() => { const c = window.__sim.renderer.domElement; let n = c;
              while (n && n.parentElement) { for (const sib of n.parentElement.children) if (sib !== n) sib.dataset.e2eHidden = sib.style.visibility || '_', sib.style.visibility = 'hidden'; n = n.parentElement; }
              window.__sim.cameraMode = 'orbit'; }""")
            time.sleep(4)
            pg.screenshot(path=f"{OUT}/voo-glb-orbita.png", timeout=120000)
            pg.evaluate("""() => { document.querySelectorAll('[data-e2e-hidden]').forEach(e => { e.style.visibility = e.dataset.e2eHidden === '_' ? '' : e.dataset.e2eHidden; delete e.dataset.e2eHidden; }); window.__sim.cameraMode = 'chase'; }""")
            pg.keyboard.up("KeyE")
            pg.evaluate("() => window.__sim.releaseVirtualStick()")
            pg.keyboard.press("KeyF")
            pg.keyboard.press("KeyF")
            time.sleep(4)
            fl = pg.evaluate(NODE_ANGLE, "Flap_L")
            print("flaps (tecla F ×2) → graus:", ang(base["Flap_L"], fl), "| sim.flaps =", pg.evaluate("() => window.__sim.flaps"))
            # trem: decolagem simulada por teleporte (WOW impede recolher no solo) e tecla G
            pg.evaluate("() => { const s = window.__sim; s.pos.y += 400; const f = s.forward(); s.vel.copy(f.multiplyScalar(160)); }")
            time.sleep(1.5)
            pg.keyboard.press("KeyG")
            time.sleep(12)
            gp = pg.evaluate(NODE_ANGLE, "LandingGear")
            dy = round(gp["p"][1] - base["LandingGear"]["p"][1], 3)
            print("trem (tecla G em voo) → gearPos =", round(pg.evaluate("() => window.__sim.gearPos"), 2), "| deslocamento Y do nó:", dy, "m | rotação do nó:", ang(base["LandingGear"], gp), "°")
            # armas: montagem do hardpoint IR usada pelo motor de armas existente
            hp = pg.evaluate("() => { const s = window.__sim; const p = s.mountWorld('missileIR', 1); return p && s.model.group.worldToLocal(p.clone()).toArray().map(v => +v.toFixed(2)); }")
            st = pg.evaluate("() => window.__sim.model.stores.missileIR.map(o => o.name + ':' + o.visible)")
            print("hardpoint IR #1 (aeronave):", hp, "| cargas IR (nós do GLB):", st)
            ck = pg.evaluate("() => { const s = window.__sim; s.cameraMode = 'cockpit'; return true; }")
            time.sleep(3)
            cam = pg.evaluate("() => { const s = window.__sim; const p = s.model.group.worldToLocal(s.camera.position.clone()); return { eye: p.toArray().map(v => +v.toFixed(2)), fov: s.camera.fov }; }")
            print("cabine (manifesto):", cam, ck)
            pg.screenshot(path=f"{OUT}/voo-cabine.png", timeout=120000)
            phys = pg.evaluate("() => { const s = window.__sim.spec; return { mass: s.mass, wingArea: s.wingArea, thrust: s.thrust, stall: s.stallSpeed, g: s.gLimit, length: s.length }; }")
            print("parâmetros físicos preservados:", phys)
        b.close()
    bad = [e for e in errors if "favicon" not in e]
    print("erros de console:", len(bad))
    for e in bad[:15]:
        print("  -", e[:300])


if __name__ == "__main__":
    main()
