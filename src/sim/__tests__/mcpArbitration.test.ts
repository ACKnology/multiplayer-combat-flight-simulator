import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  createMcpArbitration, decideMcpCommand, localOverride, mcpCommandMode,
  pauseMcp, releaseMcp, spawnBarrier,
} from "../mcpArbitration";

describe("arbitragem local × MCP (prioridade absoluta do jogador)", () => {
  test("motor desligado pelo jogador não é revertido: nem pendente velho, nem comando novo travado", () => {
    const a = createMcpArbitration(); a.bridgeActive = true;
    // MCP enfileira ligar motor em t=1000; jogador desliga em t=2000
    localOverride(a, ["engine", "throttle", "autopilot"], 2000);
    assert.equal(decideMcpCommand(a, "engine", 1000, 2100).allowed, false); // pendente velho
    assert.equal(decideMcpCommand(a, "engine", 3000, 3100).allowed, false); // novo, mas canal travado
    assert.equal(decideMcpCommand(a, "throttle", 3000, 3100).allowed, false);
    assert.equal(decideMcpCommand(a, "autopilot", 3000, 3100).allowed, false);
    // jogador libera (F8/botão): comando NOVO e explícito volta a valer…
    releaseMcp(a, 4000);
    assert.equal(decideMcpCommand(a, "engine", 5000, 5100).allowed, true);
    // …mas o pendente velho continua morto
    assert.equal(decideMcpCommand(a, "engine", 1000, 5100).allowed, false);
  });

  test("spawn limpa pendentes: comando de antes do spawn nunca reaplica", () => {
    const a = createMcpArbitration(); a.bridgeActive = true;
    spawnBarrier(a, 5000);
    assert.equal(decideMcpCommand(a, "engine", 4999, 5100).allowed, false);
    assert.equal(decideMcpCommand(a, "throttle", 1000, 5100).allowed, false);
    assert.equal(decideMcpCommand(a, "stick", 4999, 5100).allowed, false);
    // comando novo depois do spawn (sem trava local) vale
    assert.equal(decideMcpCommand(a, "throttle", 6000, 6100).allowed, true);
  });

  test("spawn não destrava o jogador: trava local sobrevive ao respawn", () => {
    const a = createMcpArbitration(); a.bridgeActive = true;
    localOverride(a, ["engine"], 1000);
    spawnBarrier(a, 2000);
    assert.equal(decideMcpCommand(a, "engine", 3000, 3100).allowed, false);
  });

  test("manche/freio locais travam só o conflito; resto do MCP segue", () => {
    const a = createMcpArbitration(); a.bridgeActive = true;
    localOverride(a, ["stick", "autopilot"], 1000);
    assert.equal(decideMcpCommand(a, "stick", 2000, 2100).allowed, false);
    assert.equal(decideMcpCommand(a, "autopilot", 2000, 2100).allowed, false);
    assert.equal(decideMcpCommand(a, "brake", 2000, 2100).allowed, true);
    localOverride(a, ["brake"], 2200);
    assert.equal(decideMcpCommand(a, "brake", 2300, 2400).allowed, false);
    assert.equal(decideMcpCommand(a, "gear", 2300, 2400).allowed, true);
  });

  test("pausar MCP bloqueia controle, telemetria/ATC continuam", () => {
    const a = createMcpArbitration(); a.bridgeActive = true;
    pauseMcp(a, 1000);
    for (const act of ["stick", "throttle", "engine", "brake", "autopilot", "respawn", "fire", "camera"]) {
      assert.equal(decideMcpCommand(a, act, 2000, 2100).allowed, false);
    }
    for (const act of ["atc_message", "clearance", "traffic_command", "adsb_select"]) {
      assert.equal(decideMcpCommand(a, act, 2000, 2100).allowed, true);
    }
    releaseMcp(a, 3000);
    assert.equal(decideMcpCommand(a, "throttle", 4000, 4100).allowed, true);
    // pendente de antes da pausa continua morto mesmo após liberar
    assert.equal(decideMcpCommand(a, "throttle", 500, 4100).allowed, false);
  });

  test("indicador: quem comanda", () => {
    const a = createMcpArbitration();
    assert.equal(mcpCommandMode(a, false, false), "off");
    a.bridgeActive = true;
    assert.equal(mcpCommandMode(a, true, false), "mcp");
    localOverride(a, ["throttle"], 1000);
    assert.equal(mcpCommandMode(a, true, false), "shared");
    localOverride(a, ["stick", "autopilot"], 1100);
    assert.equal(mcpCommandMode(a, false, false), "local");
    pauseMcp(a, 1200);
    assert.equal(mcpCommandMode(a, false, false), "paused");
  });
});
