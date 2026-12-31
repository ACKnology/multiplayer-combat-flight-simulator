// Versao semantica + identificador de publicacao da tela de abertura.
// Executar: node scripts/test-flight.mjs (inclui src/sim/__tests__)
import { test } from "node:test";
import assert from "node:assert/strict";
import { APP_VERSION, formatBuildInfo } from "../../lib/buildInfo";

test("APP_VERSION e semver major.minor.patch", () => {
  assert.match(APP_VERSION, /^\d+\.\d+\.\d+$/);
  // sem travar a versao atual: bump de etapa nao pode quebrar o teste
  const [maj, min] = APP_VERSION.split(".").map(Number);
  assert.ok(maj > 2 || (maj === 2 && min >= 4), APP_VERSION);
});

test("commit publicado vira versao + hash curto + branch", () => {
  const info = formatBuildInfo(
    "722514dea82e0f5f10158f888f7acb8946db33f0",
    "teste",
    "preview",
  );
  assert.equal(info.label, `v${APP_VERSION} · 722514d · teste`);
  assert.ok(info.title.startsWith(`Versao ${APP_VERSION}`));
  assert.match(info.title, /722514dea82e0f5f10158f888f7acb8946db33f0/);
  assert.match(info.title, /branch teste/);
  assert.match(info.title, /ambiente preview/);
});

test("sem SHA (dev local) mostra versao + dev", () => {
  assert.equal(
    formatBuildInfo(undefined, undefined, undefined).label,
    `v${APP_VERSION} · dev`,
  );
  assert.equal(formatBuildInfo("", "teste", "preview").label, `v${APP_VERSION} · dev`);
  assert.equal(formatBuildInfo("  ", undefined, undefined).label, `v${APP_VERSION} · dev`);
});

test("SHA sem branch mostra versao + hash curto", () => {
  assert.equal(
    formatBuildInfo("abcdef1234567890", undefined, undefined).label,
    `v${APP_VERSION} · abcdef1`,
  );
});
