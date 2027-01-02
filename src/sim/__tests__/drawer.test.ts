// Gavetinhas laterais: ímã das bordas, deslizar, destacar e persistência.
// Executar: node scripts/test-flight.mjs (inclui src/sim/__tests__)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  clampFloatPos, dockPos, drawerOffsetPx, floatState, releaseDrag,
  moveTabY, sanitizeDrawer, shouldUndock, snapSide, tabGesture, toggleDrawer,
} from "../../lib/drawer";

const VW = 1600, VH = 900, W = 300;

test("ímã: soltar perto da borda esquerda/direita encaixa; no meio não", () => {
  assert.equal(snapSide(0, W, VW), "left");
  assert.equal(snapSide(64, W, VW), "left");
  assert.equal(snapSide(65, W, VW), null);
  assert.equal(snapSide(VW - W, W, VW), "right");
  assert.equal(snapSide(VW - W - 64, W, VW), "right");
  assert.equal(snapSide(VW - W - 65, W, VW), null);
  assert.equal(snapSide(600, W, VW), null);
});

test("ímã em tela estreita: vale a borda mais perto", () => {
  // tela de 420px, painel de 300: os dois ímãs alcançam o meio
  assert.equal(snapSide(10, W, 420), "left");
  assert.equal(snapSide(110, W, 420), "right");
});

test("soltar perto da borda vira gavetinha aberta encostada nela", () => {
  const left = releaseDrag(floatState(500, 200), 20, 240, W, VW, VH);
  assert.deepEqual(left, { dock: "left", drawerOpen: true, x: 0, y: 240 });
  const right = releaseDrag(floatState(500, 200), VW - W - 10, 240, W, VW, VH);
  assert.deepEqual(right, { dock: "right", drawerOpen: true, x: VW - W, y: 240 });
});

test("soltar no meio fica flutuante onde soltou (preso à tela)", () => {
  const mid = releaseDrag(floatState(0, 0), 600, 300, W, VW, VH);
  assert.deepEqual(mid, { dock: null, drawerOpen: true, x: 600, y: 300 });
  const fora = releaseDrag(floatState(0, 0), 900, VH + 500, W, VW, VH);
  assert.equal(fora.y, VH - 44);
});

test("gaveta recolhida desliza para fora; lingueta alterna", () => {
  const open = { dock: "left" as const, drawerOpen: true, x: 0, y: 100 };
  assert.equal(drawerOffsetPx(open, W), 0);
  const closed = toggleDrawer(open);
  assert.equal(closed.drawerOpen, false);
  assert.equal(drawerOffsetPx(closed, W), -W);
  assert.equal(toggleDrawer(closed).drawerOpen, true);
  const rightClosed = { dock: "right" as const, drawerOpen: false, x: VW - W, y: 100 };
  assert.equal(drawerOffsetPx(rightClosed, W), W);
  // flutuante não desliza nem alterna
  assert.equal(drawerOffsetPx(floatState(10, 10), W), 0);
  assert.deepEqual(toggleDrawer(floatState(10, 10)), floatState(10, 10));
});

test("destacar: puxar gaveta aberta para longe da borda solta o ímã", () => {
  assert.equal(shouldUndock("left", 80), true);
  assert.equal(shouldUndock("left", 20), false);
  assert.equal(shouldUndock("left", -80), false);
  assert.equal(shouldUndock("right", -80), true);
  assert.equal(shouldUndock("right", 80), false);
});

test("mover gaveta de um lado para o outro: soltar na outra borda reencaixa", () => {
  const fromLeft = { dock: "left" as const, drawerOpen: true, x: 0, y: 100 };
  const toRight = releaseDrag(fromLeft, VW - W - 5, 150, W, VW, VH);
  assert.equal(toRight.dock, "right");
  assert.equal(toRight.y, 150);
  const toMiddle = releaseDrag(fromLeft, 650, 150, W, VW, VH);
  assert.equal(toMiddle.dock, null);
});

test("posições presas à tela e saneamento do persistido", () => {
  assert.deepEqual(clampFloatPos(-50, -50, W, VW, VH), { x: 2, y: 2 });
  assert.deepEqual(dockPos("right", VH, W, VW, VH), { x: VW - W, y: VH - 44 });
  const fb = floatState(12, 56);
  assert.deepEqual(sanitizeDrawer(null, fb), fb);
  assert.deepEqual(sanitizeDrawer({ x: 5, y: 6 }, fb), { dock: null, drawerOpen: true, x: 5, y: 6 });
  assert.deepEqual(
    sanitizeDrawer({ dock: "right", drawerOpen: false, x: 1, y: 2 }, fb),
    { dock: "right", drawerOpen: false, x: 1, y: 2 },
  );
  assert.deepEqual(sanitizeDrawer({ dock: "topo", x: "a" }, fb), { dock: null, drawerOpen: true, x: 12, y: 56 });
});

test("alça da linguetinha move a gaveta na lateral, presa à tela", () => {
  const docked = { dock: "right" as const, drawerOpen: false, x: VW - W, y: 100 };
  assert.equal(moveTabY(docked, 300, VH).y, 300);
  assert.equal(moveTabY(docked, -50, VH).y, 2);
  assert.equal(moveTabY(docked, VH + 500, VH).y, VH - 64);
  assert.deepEqual(moveTabY(floatState(10, 10), 300, VH), floatState(10, 10));
});

test("gesto na linguetinha: clique com tremida alterna, puxar abre, empurrar fecha, vertical move", () => {
  // clique de verdade anda alguns px: continua alternando (bug ADS-B)
  assert.equal(tabGesture("right", false, 6, 5), "toggle");
  assert.equal(tabGesture("left", true, -8, 3), "toggle");
  assert.equal(tabGesture("right", false, 0, 0), "toggle");
  // puxar para dentro abre; empurrar para fora fecha
  assert.equal(tabGesture("right", false, -40, 4), "open");
  assert.equal(tabGesture("left", false, 40, -4), "open");
  assert.equal(tabGesture("right", true, 40, 0), "close");
  assert.equal(tabGesture("left", true, -40, 0), "close");
  // já no estado pedido: nada (não alterna por engano)
  assert.equal(tabGesture("right", true, -40, 0), "none");
  assert.equal(tabGesture("right", false, 40, 0), "none");
  // puxão curto demais não decide; vertical predominante move na lateral
  assert.equal(tabGesture("right", false, -16, 2), "none");
  assert.equal(tabGesture("right", false, 3, 60), "move");
  assert.equal(tabGesture("left", true, -5, -60), "move");
  assert.equal(tabGesture("right", false, Number.NaN, 0), "none");
});
