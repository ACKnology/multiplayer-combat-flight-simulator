/**
 * Catálogo de ferramentas MCP compartilhado pelo endpoint remoto
 * (/api/mcp). Espelha mcp/server.mjs: cada ferramenta vira um ou mais
 * comandos do engine (mcpControl) ou leitura de estado (__state).
 */

export interface McpToolDef {
  name: string;
  description: string;
  properties: Record<string, unknown>;
  /** comandos do engine a executar, na ordem */
  commands: (args: Record<string, unknown>) => { action: string; args: Record<string, unknown> }[];
  /** quando presente, lê __state e extrai esta parte */
  fromState?: (state: Record<string, any>) => unknown;
}

const pick = (o: Record<string, any> | undefined, keys: string[]) =>
  Object.fromEntries(keys.filter((k) => o !== undefined && k in o).map((k) => [k, o?.[k]]));
const cmd = (action: string) => (args: Record<string, unknown>) => [{ action, args }];
const read = (fromState: (s: Record<string, any>) => unknown): Pick<McpToolDef, "commands" | "fromState"> => ({
  commands: () => [{ action: "__state", args: {} }],
  fromState,
});

export const MCP_TOOLS: McpToolDef[] = [
  { name: "get_telemetry", description: "Telemetria completa da aeronave: velocidade, altitude, proa, atitude, motor, combustível, trem, flaps, dano, G, stall, massa…", properties: {},
    ...read((s) => pick(s.aircraft, ["callsign", "lat", "lon", "posM", "velMs", "controls", "omegaRadS", "windMs", "telemetry", "partDamage", "envDamage", "envHazard", "autopilot", "clearance"])) },
  { name: "get_simulation_state", description: "TUDO da simulação de uma vez (aeronave, guerra, clima, tráfego, aeroportos, eventos). Pesado; prefira as ferramentas específicas.", properties: {},
    ...read((s) => s) },
  { name: "get_war", description: "Guerra em curso: declarada?, armamento, munição, contramedidas, ameaça/lock, projéteis e mísseis em voo (aproximação), bombas, decoys, hostis/SAMs com HP e distância.", properties: {},
    ...read((s) => s.war) },
  { name: "get_weather", description: "Clima completo: vento, temperatura, pressão/QNH, umidade, nuvens, precipitação, visibilidade, trovoada, perfil vertical.", properties: {},
    ...read((s) => s.weather) },
  { name: "get_traffic", description: "Tráfego: NPCs do circuito (fase, posição, velocidade), jogadores multiplayer e voos reais ADS-B.", properties: {},
    ...read((s) => ({ npc: s.trafficNpc, players: s.players, adsb: s.adsb })) },
  { name: "get_airports", description: "Aeroporto atual + aeroportos próximos com distância/proa, pistas, frequências e elevação.", properties: {},
    ...read((s) => ({ current: s.airport, nearby: s.airportsNearby })) },
  { name: "get_events", description: "Eventos/rádio recentes (torre, tráfego, sistema, ameaças).", properties: {},
    ...read((s) => s.events) },
  { name: "get_radar_map", description: "Radar (contatos, células WX, pistas) e mapa (lat/lon, trajeto, ADS-B).", properties: {},
    ...read((s) => ({ radar: s.radar, map: s.map })) },
  { name: "set_stick", description: "Manche direto: pitch -1..1 (+ puxa), roll -1..1 (+ direita), yaw -1..1. Desliga o autopilot.",
    properties: { pitch: { type: "number" }, roll: { type: "number" }, yaw: { type: "number" } }, commands: cmd("stick") },
  { name: "release_stick", description: "Solta o manche virtual.", properties: {}, commands: cmd("release_stick") },
  { name: "set_throttle", description: "Manete 0..1 (null devolve ao teclado).",
    properties: { value: { type: ["number", "null"] } }, commands: cmd("throttle") },
  { name: "set_autopilot", description: "Piloto automático por alvos: headingDeg, altitudeFt, speedKt e/ou waypoint {lat,lon}; on:false desliga. A IA navega mudando os alvos.",
    properties: { on: { type: "boolean" }, headingDeg: { type: "number" }, altitudeFt: { type: "number" }, speedKt: { type: "number" },
      waypoint: { type: ["object", "null"], properties: { lat: { type: "number" }, lon: { type: "number" } } } },
    commands: cmd("autopilot") },
  { name: "set_gear", description: "Trem de pouso: down true/false.", properties: { down: { type: "boolean" } }, commands: cmd("gear") },
  { name: "set_flaps", description: "Flaps 0..1.", properties: { value: { type: "number" } }, commands: cmd("flaps") },
  { name: "set_brake", description: "Freio de estacionamento on/off.", properties: { on: { type: "boolean" } }, commands: cmd("brake") },
  { name: "set_engine", description: "Motor ligado/desligado.", properties: { on: { type: "boolean" } }, commands: cmd("engine") },
  { name: "set_trim", description: "Compensador -1..1.", properties: { value: { type: "number" } }, commands: cmd("trim") },
  { name: "set_spoiler", description: "Spoiler on/off.", properties: { on: { type: "boolean" } }, commands: cmd("spoiler") },
  { name: "set_speed_brake", description: "Freio aerodinâmico on/off.", properties: { on: { type: "boolean" } }, commands: cmd("speed_brake") },
  { name: "select_weapon", description: "Armamento: cannon|bomb|missileIR|missileRAD.", properties: { weapon: { type: "string" } }, commands: cmd("weapon") },
  { name: "fire", description: "Gatilho contínuo (canhão) on/off.", properties: { on: { type: "boolean" } }, commands: cmd("fire") },
  { name: "fire_once", description: "Dispara uma vez o armamento selecionado (bomba/míssil).", properties: {}, commands: cmd("fire_once") },
  { name: "countermeasure", description: "Flare/chaff on/off.",
    properties: { kind: { type: "string", enum: ["flare", "chaff"] }, on: { type: "boolean" } }, commands: cmd("countermeasure") },
  { name: "declare_war", description: "Declara guerra ou cessar-fogo.", properties: { declared: { type: "boolean" } }, commands: cmd("war") },
  { name: "set_camera", description: "Câmera: chase|cockpit|tower|orbit|flyby.", properties: { mode: { type: "string" } }, commands: cmd("camera") },
  { name: "toggle_light", description: "Luz: nav|beacon|strobe|landing|cockpit.", properties: { light: { type: "string" } }, commands: cmd("lights") },
  { name: "respawn", description: "Renasce no aeroporto.", properties: {}, commands: cmd("respawn") },
  { name: "set_pause", description: "Pausa/retoma a simulação.", properties: { on: { type: "boolean" } }, commands: cmd("pause") },
  { name: "set_time", description: "Escala de tempo e/ou deslocar horas.",
    properties: { timeScale: { type: "number" }, shiftHours: { type: "number" } },
    commands: (a) => [
      ...(a.timeScale ? [{ action: "time_scale", args: { value: a.timeScale } }] : []),
      ...(a.shiftHours ? [{ action: "shift_time", args: { hours: a.shiftHours } }] : []),
    ] },
  { name: "set_qnh", description: "QNH do altímetro (hPa).", properties: { hpa: { type: "number" } }, commands: cmd("qnh") },
  { name: "atc_message", description: "ATC: envia mensagem de rádio ao piloto (aparece no painel de rádio). from ex. 'TORRE SANTOS DUMONT', kind atc|pilot|system.",
    properties: { from: { type: "string" }, text: { type: "string" }, kind: { type: "string" } }, commands: cmd("atc_message") },
  { name: "set_clearance", description: "ATC: autorizações do jogador {taxi,takeoff,landing,airspace}.",
    properties: { taxi: { type: "boolean" }, takeoff: { type: "boolean" }, landing: { type: "boolean" }, airspace: { type: "boolean" } },
    commands: cmd("clearance") },
  { name: "traffic_command", description: "ATC: comanda tráfego NPC por id/callsign: go_around | hold (seconds) | release.",
    properties: { id: { type: "string" }, callsign: { type: "string" },
      command: { type: "string", enum: ["go_around", "hold", "release"] }, seconds: { type: "number" } },
    commands: cmd("traffic_command") },
  { name: "adsb_control", description: "Seleciona/acompanha/marca voo ADS-B por hex (null solta).",
    properties: { hex: { type: ["string", "null"] }, follow: { type: "boolean" }, pin: { type: "boolean" } },
    commands: (a) => a.follow
      ? [{ action: "adsb_follow", args: { hex: a.hex } }]
      : a.pin
        ? [{ action: "adsb_pin", args: { hex: a.hex, on: true } }]
        : [{ action: "adsb_select", args: { hex: a.hex } }] },
];

export const MCP_RESOURCES = [
  ["sim://telemetry", "Telemetria da aeronave"], ["sim://war", "Guerra e armamento"],
  ["sim://weather", "Clima"], ["sim://traffic", "Tráfego NPC/multiplayer/ADS-B"],
  ["sim://airports", "Aeroportos"], ["sim://events", "Eventos e rádio"],
] as const;

export function mcpResourceFromState(uri: string, s: Record<string, any>): unknown {
  return {
    "sim://telemetry": s.aircraft, "sim://war": s.war, "sim://weather": s.weather,
    "sim://traffic": { npc: s.trafficNpc, players: s.players, adsb: s.adsb },
    "sim://airports": { current: s.airport, nearby: s.airportsNearby }, "sim://events": s.events,
  }[uri];
}

export const MCP_PROMPTS = [
  ["piloto_automatico", "Atue como piloto automático e navegador do voo do Chris usando as ferramentas MCP: leia telemetria/clima/tráfego, defina alvos com set_autopilot, cuide de trem/flaps/velocidade e avise pelo rádio (atc_message). Nunca dispare armas sem ordem expressa."],
  ["controlador_atc", "Atue como controlador de tráfego aéreo via MCP: acompanhe get_traffic/get_airports/get_weather, autorize com set_clearance, instrua com atc_message e comande o tráfego NPC com traffic_command (arremetida/espera/liberação), mantendo separação e pista livre."],
] as const;
