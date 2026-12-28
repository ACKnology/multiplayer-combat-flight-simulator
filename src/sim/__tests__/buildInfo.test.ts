// Identificador de versao da tela de abertura.
// Executar: node scripts/test-flight.mjs (inclui src/sim/__tests__)
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatBuildInfo } from "../../lib/buildInfo";

test("commit publicado vira rotulo curto com branch", () => {
  const info = formatBuildInfo(
    "722514dea82e0f5f10158f888f7acb8946db33f0",
    "teste",
    "preview",
  );
  assert.equal(info.label, "v.722514d · teste");
  assert.match(info.title, /722514dea82e0f5f10158f888f7acb8946db33f0/);
  assert.match(info.title, /branch teste/);
  assert.match(info.title, /ambiente preview/);
});

test("sem SHA (dev local) mostra v.dev", () => {
  assert.equal(formatBuildInfo(undefined, undefined, undefined).label, "v.dev");
  assert.equal(formatBuildInfo("", "teste", "preview").label, "v.dev");
  assert.equal(formatBuildInfo("  ", undefined, undefined).label, "v.dev");
});

test("SHA sem branch mostra so o hash curto", () => {
  assert.equal(
    formatBuildInfo("abcdef1234567890", undefined, undefined).label,
    "v.abcdef1",
  );
});
