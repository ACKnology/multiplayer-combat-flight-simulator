/**
 * Arbitragem de controle local × MCP — o jogador local tem prioridade
 * ABSOLUTA e simultânea, mesmo com o MCP ativo (relato do Chris,
 * 31/12/2026: sem controle local, motor não desligava e o spawn
 * reacendia por comandos pendentes na fila do relay).
 *
 * Regras:
 * - Input local num canal (manche/manete/motor/freio/autopilot/…)
 *   TRAVA esse canal para o MCP e cancela o comando MCP vigente
 *   nele. Só destrava quando o jogador libera (botão/tecla F8).
 * - Comando MCP enfileirado ANTES do input local/spawn/pausa é
 *   pendente velho: nunca reaplica (barreira temporal por canal).
 *   Comando novo e explícito depois da liberação volta a valer.
 * - Motor desligado pelo jogador nunca é revertido por comando
 *   velho nem por comando novo enquanto o canal estiver travado.
 * - Pausar o MCP bloqueia todo controle da aeronave/simulação,
 *   mas a telemetria (__state) e mensagens ATC continuam fluindo.
 * - Spawn limpa comandos MCP vigentes e levanta barreira p/ todos
 *   os canais: pendente de antes do spawn morre no spawn.
 */

export type McpChannel =
  | "stick" | "throttle" | "engine" | "brake" | "autopilot"
  | "gear" | "flaps" | "trim" | "spoiler" | "speedBrake"
  | "weapon" | "fire" | "countermeasure" | "war" | "camera"
  | "lights" | "respawn" | "pause" | "time" | "qnh" | "weather" | "failures" | "traffic";

export const MCP_CHANNELS: McpChannel[] = [
  "stick", "throttle", "engine", "brake", "autopilot",
  "gear", "flaps", "trim", "spoiler", "speedBrake",
  "weapon", "fire", "countermeasure", "war", "camera",
  "lights", "respawn", "pause", "time", "qnh", "weather", "failures", "traffic",
];

/** Canais que cada ação MCP comanda (conflito = mesmo canal). */
export const MCP_ACTION_CHANNELS: Record<string, McpChannel[]> = {
  stick: ["stick", "autopilot"],
  release_stick: ["stick"],
  throttle: ["throttle", "autopilot"],
  autopilot: ["autopilot", "stick", "throttle"],
  gear: ["gear"],
  flaps: ["flaps"],
  brake: ["brake"],
  engine: ["engine", "throttle", "autopilot"],
  trim: ["trim", "autopilot"],
  spoiler: ["spoiler"],
  speed_brake: ["speedBrake"],
  weapon: ["weapon"],
  fire: ["fire"],
  fire_once: ["fire", "weapon"],
  countermeasure: ["countermeasure"],
  war: ["war"],
  camera: ["camera"],
  lights: ["lights"],
  respawn: ["respawn", "engine", "throttle", "stick", "brake", "autopilot"],
  pause: ["pause"],
  time_scale: ["time"],
  shift_time: ["time"],
  qnh: ["qnh"],
  weather: ["weather"],
  inject_failure: ["failures"],
  clear_failures: ["failures"],
  spawn_npc: ["traffic"],
  command_npc: ["traffic"],
  remove_npc: ["traffic"],
  adsb_follow: ["camera"],
};

/** Ações que NÃO comandam a aeronave do jogador: seguem mesmo com
 *  MCP pausado/travado (telemetria é __state, fora daqui). */
export const MCP_ALWAYS_ALLOWED = new Set([
  "atc_message", "speak", "clearance", "traffic_command", "adsb_select", "adsb_pin",
]);

export interface McpArbitration {
  /** ponte MCP ligada no hangar (indicador aparece) */
  bridgeActive: boolean;
  /** jogador pausou o controle MCP (telemetria continua) */
  paused: boolean;
  /** canais travados pelo input local até o jogador liberar */
  latched: Set<McpChannel>;
  /** barreira temporal por canal: comando enfileirado até aqui é velho */
  barrierAt: Partial<Record<McpChannel, number>>;
  /** barreira global do último spawn/pausa (todos os canais) */
  globalBarrierAt: number;
  lastLocalAt: number;
  lastMcpAt: number;
  /** época de controle: muda a cada trava/spawn/pausa/liberação —
   *  a ponte usa p/ descartar lote em voo quando algo muda no meio */
  epoch: number;
}

export function createMcpArbitration(): McpArbitration {
  return {
    bridgeActive: false, paused: false, latched: new Set(),
    barrierAt: {}, globalBarrierAt: 0, lastLocalAt: 0, lastMcpAt: 0, epoch: 0,
  };
}

/** Input local: trava os canais, levanta barreira e cancela o vigente. */
export function localOverride(a: McpArbitration, channels: McpChannel[], nowMs: number): void {
  let changed = false;
  for (const c of channels) {
    if (!a.latched.has(c)) { a.latched.add(c); changed = true; }
    if ((a.barrierAt[c] ?? 0) < nowMs) a.barrierAt[c] = nowMs;
  }
  a.lastLocalAt = nowMs;
  if (changed) a.epoch++;
}

/** Spawn: barreira global — pendente de antes nunca reaplica. As
 *  travas locais sobrevivem (prioridade do jogador não reseta). */
export function spawnBarrier(a: McpArbitration, nowMs: number): void {
  a.globalBarrierAt = Math.max(a.globalBarrierAt, nowMs);
  a.epoch++;
}

/** Pausa do controle MCP pelo jogador (telemetria continua). */
export function pauseMcp(a: McpArbitration, nowMs: number): void {
  if (!a.paused) { a.paused = true; a.epoch++; }
  a.globalBarrierAt = Math.max(a.globalBarrierAt, nowMs);
  a.lastLocalAt = nowMs;
}

/** Jogador libera o MCP: destrava canais e despausa. Comando NOVO
 *  e explícito a partir daqui volta a valer; velho continua morto
 *  (barreiras temporais não são apagadas). */
export function releaseMcp(a: McpArbitration, nowMs: number): void {
  if (a.paused || a.latched.size) a.epoch++;
  a.paused = false;
  a.latched.clear();
  a.lastLocalAt = nowMs;
}

export interface McpDecision { allowed: boolean; reason: string }

/**
 * Decide um comando MCP. `queuedAtMs` = quando ele entrou na fila
 * (relógio do navegador, convertido pela idade na ponte); sem ele,
 * trata como recém-chegado — trava/pausa ainda bloqueiam.
 */
export function decideMcpCommand(
  a: McpArbitration, action: string, queuedAtMs: number | undefined, nowMs: number,
): McpDecision {
  if (MCP_ALWAYS_ALLOWED.has(action)) return { allowed: true, reason: "atc/telemetria" };
  const channels = MCP_ACTION_CHANNELS[action];
  if (!channels) return { allowed: false, reason: `ação desconhecida: ${action}` };
  if (a.paused) {
    return { allowed: false, reason: "controle MCP pausado pelo jogador (telemetria continua) — libere com F8/botão" };
  }
  const queued = typeof queuedAtMs === "number" && Number.isFinite(queuedAtMs) ? queuedAtMs : nowMs;
  if (queued <= a.globalBarrierAt) {
    return { allowed: false, reason: "comando pendente anterior ao spawn/pausa — descartado, envie um novo" };
  }
  for (const c of channels) {
    if (queued <= (a.barrierAt[c] ?? 0)) {
      return { allowed: false, reason: `comando pendente anterior ao input local (${c}) — descartado, envie um novo` };
    }
    if (a.latched.has(c)) {
      return { allowed: false, reason: `jogador local no comando (${c} travado pelo input local) — libere com F8/botão` };
    }
  }
  return { allowed: true, reason: "ok" };
}

export type McpCommandMode = "off" | "mcp" | "local" | "shared" | "paused";

/** Quem está comandando, p/ indicador na tela. */
export function mcpCommandMode(a: McpArbitration, autopilotOn: boolean, mcpStickActive: boolean): McpCommandMode {
  if (!a.bridgeActive && !a.paused && !a.latched.size) return "off";
  if (a.paused) return "paused";
  const localCore = a.latched.has("stick") || a.latched.has("autopilot");
  const mcpFlying = autopilotOn || mcpStickActive;
  if (a.latched.size && mcpFlying && !localCore) return "shared";
  if (a.latched.size) return "local";
  return "mcp";
}
