import { describe, expect, test } from "bun:test";
import { classifyCameraDragTarget, decideCameraDrag } from "../cameraDrag";

const base = {
  button: 0, shiftKey: false, pointerType: "mouse",
  interactive: false, canvas: false, scrollable: false,
  mouseMode: false, wreckCam: false, followOrExternal: true, slew: false,
};

describe("arrasto de câmera em qualquer lugar da tela de voo", () => {
  test("fundo de painel/gaveta/janela orbita o objeto observado", () => {
    expect(decideCameraDrag(base)).toBe("orbit");
    expect(decideCameraDrag({ ...base, pointerType: "touch" })).toBe("orbit");
  });
  test("interativo e canvas não orbitam (clique/mapa/radar/seleção intactos)", () => {
    expect(decideCameraDrag({ ...base, interactive: true })).toBe("ignore");
    expect(decideCameraDrag({ ...base, canvas: true })).toBe("ignore");
  });
  test("área rolável: toque rola a lista, mouse arrasta a câmera", () => {
    expect(decideCameraDrag({ ...base, scrollable: true, pointerType: "touch" })).toBe("ignore");
    expect(decideCameraDrag({ ...base, scrollable: true })).toBe("orbit");
  });
  test("mouse-controle, SLEW e sem vista externa não arrastam", () => {
    expect(decideCameraDrag({ ...base, mouseMode: true })).toBe("ignore");
    expect(decideCameraDrag({ ...base, slew: true })).toBe("ignore");
    expect(decideCameraDrag({ ...base, followOrExternal: false })).toBe("ignore");
    expect(decideCameraDrag({ ...base, button: 2 })).toBe("ignore");
    expect(decideCameraDrag({ ...base, button: 1 })).toBe("ignore");
  });
  test("destroços: esquerdo orbita, meio/Shift faz pan, em qualquer lugar", () => {
    expect(decideCameraDrag({ ...base, wreckCam: true, followOrExternal: false })).toBe("wreck-orbit");
    expect(decideCameraDrag({ ...base, wreckCam: true, button: 1 })).toBe("wreck-pan");
    expect(decideCameraDrag({ ...base, wreckCam: true, shiftKey: true })).toBe("wreck-pan");
    expect(decideCameraDrag({ ...base, wreckCam: true, interactive: true })).toBe("ignore");
  });
  test("classifica alvo interativo/canvas/rolável", () => {
    expect(classifyCameraDragTarget({ tagName: "BUTTON" }).interactive).toBe(true);
    expect(classifyCameraDragTarget({ tagName: "CANVAS" }).canvas).toBe(true);
    expect(classifyCameraDragTarget({
      tagName: "SPAN",
      closest: (s: string) => (s.includes("overflow") ? {} : null),
    })).toEqual({ interactive: false, canvas: false, scrollable: true });
    expect(classifyCameraDragTarget({ tagName: "DIV" }))
      .toEqual({ interactive: false, canvas: false, scrollable: false });
    expect(classifyCameraDragTarget(null))
      .toEqual({ interactive: false, canvas: false, scrollable: false });
  });
});
