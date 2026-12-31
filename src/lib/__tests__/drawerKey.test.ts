import { describe, expect, test } from "bun:test";
import { drawerKeyAction, floatState, type DrawerState } from "../drawer";

const dockedClosed: DrawerState = { dock: "left", drawerOpen: false, x: 0, y: 100 };
const dockedOpen: DrawerState = { dock: "right", drawerOpen: true, x: 0, y: 100 };
const floating = floatState(200, 100);

describe("tecla do item da gaveta (Chris, 31/12/2026)", () => {
  test("gaveta fechada (só lingueta): tecla abre, nunca some", () => {
    expect(drawerKeyAction(dockedClosed, true, false)).toBe("open-drawer");
  });
  test("gaveta aberta: tecla fecha de volta p/ a gaveta", () => {
    expect(drawerKeyAction(dockedOpen, true, false)).toBe("close-drawer");
  });
  test("janela rolada (faixa): tecla desenrola", () => {
    expect(drawerKeyAction(floating, true, true)).toBe("open-drawer");
    expect(drawerKeyAction(dockedOpen, true, true)).toBe("open-drawer");
  });
  test("janela desligada: tecla liga já aberta", () => {
    expect(drawerKeyAction(dockedClosed, false, true)).toBe("open-window");
    expect(drawerKeyAction(floating, false, false)).toBe("open-window");
  });
  test("flutuante visível: tecla desliga a janela", () => {
    expect(drawerKeyAction(floating, true, false)).toBe("close-window");
  });
});
