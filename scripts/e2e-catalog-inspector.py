"""E2E do Inspector → CATÁLOGO (PRD 03): importar GLB, auto-detectar articulações,
SALVAR NO CATÁLOGO (miniatura + manifesto + upload + validação), TESTAR, ATIVAR e
VOLTAR À VERSÃO ANTERIOR.

Uso: BASE=http://localhost:3000 python3 scripts/e2e-catalog-inspector.py <arquivo.glb> [saida_dir] [save|activate|rollback|all]
"""
import os
import sys
import time

from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://localhost:3000")
GLB = sys.argv[1]
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/e2e"
STEP = sys.argv[3] if len(sys.argv) > 3 else "all"
os.makedirs(OUT, exist_ok=True)
ARGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]


def versions(pg):
    return pg.eval_on_selector_all('[data-testid="catalog-versions"] [data-version]', "els => els.map(e => 'v' + e.dataset.version + ':' + e.dataset.status)")


def wait_msg(pg, timeout=120):
    t0 = time.time()
    while time.time() - t0 < timeout:
        if pg.locator('[data-testid="catalog-busy"]').count() == 0 and pg.locator('[data-testid="catalog-msg"]').count():
            return pg.inner_text('[data-testid="catalog-msg"]')
        time.sleep(1)
    return "(sem mensagem)"


def main():
    errors = []
    with sync_playwright() as p:
        b = p.chromium.launch(args=ARGS)
        pg = b.new_page(viewport={"width": 1440, "height": 900})
        pg.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        pg.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
        pg.set_default_timeout(120000)
        pg.goto(BASE + "/aircraft", wait_until="domcontentloaded")
        pg.get_by_text("IMPORTAR AERONAVE").first.click()
        time.sleep(3)
        pg.locator('input[type="file"]').first.set_input_files(GLB)
        pg.wait_for_function("() => document.body.innerText.includes('LABORATÓRIO (')", timeout=120000)
        time.sleep(4)
        lab = pg.get_by_text("LABORATÓRIO (", exact=False).first.inner_text()
        print("aba do laboratório:", lab)
        pg.get_by_text("CATÁLOGO", exact=True).first.click()
        pg.wait_for_selector('[data-testid="catalog-panel"]')
        pg.select_option('[data-testid="catalog-aircraft"]', "f16")
        time.sleep(2)
        print("versões antes:", versions(pg))
        if STEP in ("save", "all"):
            pg.click('[data-testid="catalog-save"]')
            print("salvar:", wait_msg(pg, 180))
            time.sleep(2)
            print("versões depois de salvar:", versions(pg))
            pg.screenshot(path=f"{OUT}/inspector-catalogo.png", timeout=120000)
            # TESTAR VERSÃO (a mais nova)
            pg.locator('[data-testid="catalog-versions"] [data-version]').first.get_by_text("TESTAR").click()
            pg.wait_for_selector('[data-testid="catalog-test"]')
            t0 = time.time()
            diag = ""
            while time.time() - t0 < 90:
                diag = pg.inner_text('[data-testid="catalog-test-diag"]')
                if diag and "Carregando" not in diag:
                    break
                time.sleep(1)
            print("testar versão:", diag)
            time.sleep(3)
            pg.screenshot(path=f"{OUT}/inspector-testar-versao.png", timeout=120000)
            pg.locator('[data-testid="catalog-test"] button').last.click()
        if STEP in ("activate", "all"):
            row = pg.locator('[data-testid="catalog-versions"] [data-status="validated"]').first
            v = row.get_attribute("data-version")
            row.get_by_text("ATIVAR").click()
            print(f"ativar v{v}:", wait_msg(pg))
            time.sleep(2)
            print("versões:", versions(pg))
        if STEP in ("rollback", "all"):
            pg.click('[data-testid="catalog-rollback"]')
            print("voltar:", wait_msg(pg))
            time.sleep(2)
            print("versões:", versions(pg))
            pg.screenshot(path=f"{OUT}/inspector-rollback.png", timeout=120000)
        b.close()
    bad = [e for e in errors if "favicon" not in e and "407" not in e and "ERR_TUNNEL" not in e]
    print("erros de console (exceto rede externa bloqueada no sandbox):", len(bad))
    for e in bad[:10]:
        print("  -", e[:300])


if __name__ == "__main__":
    main()
