import { describe, expect, test } from "bun:test";
import { allowContextMenu, classifyPointerTarget, decideRightClick } from "../rightClick";

const base = { button: 2, editable: false, link: false, wreckCam: false, slew: false };

describe("botão direito na tela de voo", () => {
  test("em qualquer lugar alterna mouse-controle", () => {
    expect(decideRightClick(base)).toBe("toggle-mouse");
  });
  test("outros botões não fazem nada", () => {
    expect(decideRightClick({ ...base, button: 0 })).toBe("ignore");
    expect(decideRightClick({ ...base, button: 1 })).toBe("ignore");
  });
  test("campo editável e link mantêm o menu do navegador", () => {
    expect(decideRightClick({ ...base, editable: true })).toBe("browser-menu");
    expect(decideRightClick({ ...base, link: true })).toBe("browser-menu");
    expect(allowContextMenu({ editable: true, link: false })).toBe(true);
    expect(allowContextMenu({ editable: false, link: false })).toBe(false);
  });
  test("destroços: botão direito continua pan, nunca alterna", () => {
    expect(decideRightClick({ ...base, wreckCam: true })).toBe("wreck-pan");
  });
  test("SLEW ativo: não alterna mouse-controle", () => {
    expect(decideRightClick({ ...base, slew: true })).toBe("ignore");
  });
  test("classifica alvo editável/link por tag e ancestral", () => {
    expect(classifyPointerTarget({ tagName: "INPUT" }).editable).toBe(true);
    expect(classifyPointerTarget({ tagName: "DIV", isContentEditable: true }).editable).toBe(true);
    expect(classifyPointerTarget({ tagName: "SPAN", closest: (s: string) => (s.includes("a[href]") ? {} : null) }).link).toBe(true);
    expect(classifyPointerTarget({ tagName: "CANVAS" })).toEqual({ editable: false, link: false });
    expect(classifyPointerTarget(null)).toEqual({ editable: false, link: false });
  });
});
