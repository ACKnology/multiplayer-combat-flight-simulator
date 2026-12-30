import { test } from "node:test";
import assert from "node:assert/strict";
import { altColor } from "../altColor";

test("cor do trajeto por altitude: quente embaixo, azul/roxo/branco no topo", () => {
  assert.equal(altColor(0), "rgb(239,68,68)");
  assert.equal(altColor(26000), "rgb(59,90,246)");
  assert.equal(altColor(34000), "rgb(168,85,247)");
  assert.equal(altColor(60000), "rgb(255,255,255)");
  assert.equal(altColor(-500), altColor(0));
  assert.match(altColor(10000, 0.5), /^rgba\(34,197,94,0\.5\)$/);
});
