#!/usr/bin/env node
// MCP do simulador de voo — sem dependências (Node >= 18).
// Transporte MCP: stdio (JSON-RPC). DUAS opções de ponte:
// 1) RELAY NA NUVEM (sem programa no PC do piloto, sem Tailscale):
//    SIM_MCP_RELAY_URL=https://sbvs-teste.vercel.app SIM_MCP_TOKEN=...
//    — este servidor conecta para fora no relay; o navegador também.
//    (Cliente MCP com suporte a remoto pode pular este arquivo e
//    conectar direto em <site>/api/mcp com Authorization: Bearer.)
// 2) PONTE LOCAL/TAILSCALE: HTTP com token (SIM_MCP_TOKEN), bind em
//    127.0.0.1 por padrão ou no endereço da tailnet
//    (SIM_MCP_HOST=100.x.y.z). Ver mcp/README.md.
import http from "node:http";
import readline from "node:readline";
import crypto from "node:crypto";

const RELAY_URL = (process.env.SIM_MCP_RELAY_URL || (process.env.SIM_MCP_MODE === "relay" ? "https://sbvs-teste.vercel.app" : "")).replace(/\/$/, "");
const HOST = process.env.SIM_MCP_HOST || "127.0.0.1";
const PORT = Number(process.env.SIM_MCP_PORT || 8790);
// Segurança (Tailscale): bind só em loopback ou endereço da tailnet
// (100.64.0.0/10 ou fd7a:115c:a1e0::/48). 0.0.0.0/internet pública é
// recusado — quem tem o token tem controle total, inclusive armas.
const isLoopback = HOST === "127.0.0.1" || HOST === "::1" || HOST === "localhost";
const isTailnet = (() => {
  const m = HOST.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) return Number(m[1]) === 100 && Number(m[2]) >= 64 && Number(m[2]) <= 127;
  return HOST.toLowerCase().startsWith("fd7a:115c:a1e0:");
})();
if (!RELAY_URL && !isLoopback && !isTailnet) {
  console.error(`[sim-mcp] SIM_MCP_HOST=${HOST} recusado: use 127.0.0.1 (local) ou o IP da tailnet (100.x.y.z). Nada de internet pública.`);
  process.exit(1);
}
if ((RELAY_URL || !isLoopback) && (!process.env.SIM_MCP_TOKEN || process.env.SIM_MCP_TOKEN.length < 16)) {
  console.error("[sim-mcp] no relay/fora do loopback o token é obrigatório: defina SIM_MCP_TOKEN com 16+ caracteres (o mesmo do hangar).");
  process.exit(1);
}
const TOKEN = process.env.SIM_MCP_TOKEN || crypto.randomBytes(12).toString("hex");
let lastState = null, lastSeen = 0;
const queue = [], waiters = new Map();

const server = http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "content-type,x-sim-token");
  res.setHeader("Access-Control-Allow-Private-Network", "true");
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  const given = Buffer.from(String(req.headers["x-sim-token"] ?? ""));
  const want = Buffer.from(TOKEN);
  if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
    res.writeHead(401); return res.end("{}");
  }
  let body = "";
  req.on("data", (c) => { body += c; if (body.length > 8e6) req.destroy(); });
  req.on("end", () => {
    let data = {}; try { data = JSON.parse(body || "{}"); } catch {}
    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: true, simulatorConnected: Date.now() - lastSeen < 10000 }));
    }
    if (req.url === "/poll") {
      lastState = data.state; lastSeen = Date.now();
      const now = Date.now();
      const commands = queue.splice(0, queue.length)
        .map((c) => ({ ...c, ageMs: Math.max(0, now - (c.queuedAtMs ?? now)) }));
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ commands }));
    }
    if (req.url === "/ack") {
      const w = waiters.get(data.id);
      if (w) { waiters.delete(data.id); w(data.result); }
      res.writeHead(200); return res.end("{}");
    }
    res.writeHead(404); res.end("{}");
  });
});
if (RELAY_URL) {
  console.error(`[sim-mcp] modo RELAY em ${RELAY_URL} — no hangar, ligue o MCP em RELAY NA NUVEM com o mesmo token e entre no voo. Nenhum programa no PC do piloto.`);
} else {
  server.listen(PORT, HOST, () =>
    console.error(`[sim-mcp] ponte em http://${HOST}:${PORT} — no hangar do simulador, ligue o MCP e cole o mesmo token (SIM_MCP_TOKEN) e este endereco.`));
}

async function relayPost(op, extra = {}) {
  const r = await fetch(`${RELAY_URL}/api/mcp-relay`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-sim-token": TOKEN },
    body: JSON.stringify({ op, ...extra }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `relay respondeu ${r.status}`);
  return data;
}

async function command(action, args = {}, timeoutMs = 10000) {
  if (RELAY_URL) {
    const id = crypto.randomUUID();
    await relayPost("client-command", { id, action, args });
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const ack = await relayPost("client-ack", { id });
      if (ack.found) return ack.result;
      await new Promise((res) => setTimeout(res, 200));
    }
    throw new Error("timeout aguardando o simulador (aba aberta, MCP relay ligado e voo ao vivo?)");
  }
  if (Date.now() - lastSeen > 10000)
    return Promise.reject(new Error("simulador não conectado: ligue o MCP no hangar (mesmo token/endereco da ponte) e entre no voo"));
  const id = crypto.randomUUID();
  queue.push({ id, action, args, queuedAtMs: Date.now() });
  return new Promise((resolve, reject) => {
    waiters.set(id, resolve);
    setTimeout(() => { if (waiters.delete(id)) reject(new Error("timeout aguardando o simulador")); }, timeoutMs);
  });
}
async function freshState() { return command("__state"); }
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => k in (o ?? {})).map((k) => [k, o[k]]));

const TOOLS = [
  ["get_telemetry", "Telemetria completa da aeronave: velocidade, altitude, proa, atitude, motor, combustível, trem, flaps, dano, G, stall, massa…", {}, async () => pick((await freshState()).aircraft, ["callsign","lat","lon","posM","velMs","controls","omegaRadS","windMs","telemetry","partDamage","envDamage","envHazard","autopilot","clearance"])],
  ["get_simulation_state", "TUDO da simulação de uma vez (aeronave, guerra, clima, tráfego, aeroportos, eventos). Pesado; prefira as ferramentas específicas.", {}, async () => freshState()],
  ["get_war", "Guerra em curso: declarada?, armamento, munição, contramedidas, ameaça/lock, projéteis e mísseis em voo (aproximação), bombas, decoys, hostis/SAMs com HP e distância.", {}, async () => (await freshState()).war],
  ["get_weather", "Clima completo detalhado: modo live/manual + preset, vento (direção/kt/rajada), temperatura, QNH, umidade, nuvens (cobertura/tipo/base/topo), precipitação, visibilidade, trovoada/raios, turbulência, nível de congelamento, controlLatched.", {}, async () => (await freshState()).weather],
  ["get_traffic", "TODO o tráfego: NPCs (posição/altitude/velocidade/rumo/fase/mcpCreated), multiplayer, ADS-B real, navios AIS/sintético e limites.", {}, async () => { const s = await freshState(); return { npc: s.trafficNpc, players: s.players, adsb: s.adsb, ships: s.ships, limits: s.trafficLimits }; }],
  ["get_failures", "Defeitos injetados via MCP ativos + fatores. Camada separada do dano de colisão/guerra.", {}, async () => (await freshState()).failures],
  ["get_airports", "Aeroporto atual + aeroportos próximos com distância/proa, pistas, frequências e elevação.", {}, async () => { const s = await freshState(); return { current: s.airport, nearby: s.airportsNearby }; }],
  ["get_events", "Eventos/rádio recentes (torre, tráfego, sistema, ameaças).", {}, async () => (await freshState()).events],
  ["get_radar_map", "Radar (contatos, células WX, pistas) e mapa (lat/lon, trajeto, ADS-B).", {}, async () => { const s = await freshState(); return { radar: s.radar, map: s.map }; }],
  ["set_stick", "Manche direto: pitch -1..1 (+ puxa), roll -1..1 (+ direita), yaw -1..1. Desliga o autopilot.", { pitch:{type:"number"}, roll:{type:"number"}, yaw:{type:"number"} }, (a) => command("stick", a)],
  ["release_stick", "Solta o manche virtual.", {}, () => command("release_stick")],
  ["set_throttle", "Manete 0..1 (null devolve ao teclado).", { value:{type:["number","null"]} }, (a) => command("throttle", a)],
  ["set_autopilot", "Piloto automático por alvos: headingDeg, altitudeFt, speedKt e/ou waypoint {lat,lon}; on:false desliga. A IA navega mudando os alvos.", { on:{type:"boolean"}, headingDeg:{type:"number"}, altitudeFt:{type:"number"}, speedKt:{type:"number"}, waypoint:{type:["object","null"],properties:{lat:{type:"number"},lon:{type:"number"}}} }, (a) => command("autopilot", a)],
  ["set_gear", "Trem de pouso: down true/false.", { down:{type:"boolean"} }, (a) => command("gear", a)],
  ["set_flaps", "Flaps 0..1.", { value:{type:"number"} }, (a) => command("flaps", a)],
  ["set_brake", "Freio de estacionamento on/off.", { on:{type:"boolean"} }, (a) => command("brake", a)],
  ["set_engine", "Motor ligado/desligado.", { on:{type:"boolean"} }, (a) => command("engine", a)],
  ["set_trim", "Compensador -1..1.", { value:{type:"number"} }, (a) => command("trim", a)],
  ["set_spoiler", "Spoiler on/off.", { on:{type:"boolean"} }, (a) => command("spoiler", a)],
  ["set_speed_brake", "Freio aerodinâmico on/off.", { on:{type:"boolean"} }, (a) => command("speed_brake", a)],
  ["select_weapon", "Armamento: cannon|bomb|missileIR|missileRAD.", { weapon:{type:"string"} }, (a) => command("weapon", a)],
  ["fire", "Gatilho contínuo (canhão) on/off.", { on:{type:"boolean"} }, (a) => command("fire", a)],
  ["fire_once", "Dispara uma vez o armamento selecionado (bomba/míssil).", {}, () => command("fire_once")],
  ["countermeasure", "Flare/chaff on/off.", { kind:{type:"string",enum:["flare","chaff"]}, on:{type:"boolean"} }, (a) => command("countermeasure", a)],
  ["declare_war", "Declara guerra ou cessar-fogo.", { declared:{type:"boolean"} }, (a) => command("war", a)],
  ["set_camera", "Câmera: chase|cockpit|tower|orbit|flyby.", { mode:{type:"string"} }, (a) => command("camera", a)],
  ["toggle_light", "Luz: nav|beacon|strobe|landing|cockpit.", { light:{type:"string"} }, (a) => command("lights", a)],
  ["respawn", "Renasce no aeroporto.", {}, () => command("respawn")],
  ["set_pause", "Pausa/retoma a simulação.", { on:{type:"boolean"} }, (a) => command("pause", a)],
  ["set_time", "Escala de tempo e/ou deslocar horas.", { timeScale:{type:"number"}, shiftHours:{type:"number"} }, async (a) => { if (a.timeScale) await command("time_scale",{value:a.timeScale}); if (a.shiftHours) await command("shift_time",{hours:a.shiftHours}); return {ok:true}; }],
  ["set_qnh", "QNH do altímetro (hPa).", { hpa:{type:"number"} }, (a) => command("qnh", a)],
  ["atc_message", "ATC: mensagem de rádio ao piloto (painel + voz com efeito de rádio). from ex. 'TORRE SANTOS DUMONT', kind atc|pilot|system; language pt|en|es e gender male|female opcionais.", { from:{type:"string"}, text:{type:"string"}, kind:{type:"string"}, language:{type:"string",enum:["pt","en","es"]}, gender:{type:"string",enum:["male","female"]} }, (a) => command("atc_message", a)],
  ["set_weather", "CONTROLE TOTAL do clima (manual, transição suave): preset limpo|nublado|chuva|tempestade|granizo|furacao|neve|neblina (ou clear|overcast|rain|storm|hail|hurricane|snow|fog), live:true volta ao real (live:false congela manual), windKt/windDirDeg/gustKt, tempC, qnhHpa, humidityPct, cloudCover 0..1/cloudCoverPct, cloudBaseM/Ft, cloudTopM/Ft, cloudKind, precipType none|rain|drizzle|snow|hail|freezing_rain + precipIntensity 0..1, rainMmH, snowCmH, hail, thunder, lightningPerMin, visibilityKm/M, turbulence 0..1/turbulencePct, transitionSec. Parcial edita o atual. Reflete em nuvens/precipitação/oceano/turbulência/gelo/ATC/WX radar. Clima do Chris nas Opções prevalece até F8.", { preset:{type:"string"}, live:{type:"boolean"}, windKt:{type:"number"}, windDirDeg:{type:"number"}, gustKt:{type:"number"}, tempC:{type:"number"}, qnhHpa:{type:"number"}, humidityPct:{type:"number"}, cloudCover:{type:"number"}, cloudCoverPct:{type:"number"}, cloudBaseM:{type:"number"}, cloudBaseFt:{type:"number"}, cloudTopM:{type:"number"}, cloudTopFt:{type:"number"}, cloudKind:{type:"string",enum:["none","cumulus","stratus","nimbostratus","cumulonimbus","cirrus","mixed"]}, precipType:{type:"string",enum:["none","rain","drizzle","snow","hail","freezing_rain"]}, precipIntensity:{type:"number"}, rainMmH:{type:"number"}, snowCmH:{type:"number"}, hail:{type:"number"}, thunder:{type:"boolean"}, lightningPerMin:{type:"number"}, visibilityKm:{type:"number"}, visibilityM:{type:"number"}, turbulence:{type:"number"}, turbulencePct:{type:"number"}, transitionSec:{type:"number"} }, (a) => command("weather", a)],
  ["inject_failure", "Injeta defeito em tempo real, intensidade 0..1: engine|engine_fire|gear_jammed|flap_asymmetry|fuel_leak|electrical|hydraulic|radio|icing|pitot|brake|trim_runaway. Física/painel/som/visual; não mexe no dano de colisão/guerra.", { kind:{type:"string",enum:["engine","engine_fire","gear_jammed","flap_asymmetry","fuel_leak","electrical","hydraulic","radio","icing","pitot","brake","trim_runaway"]}, intensity:{type:"number"} }, (a) => command("inject_failure", a)],
  ["clear_failures", "Repara defeitos injetados: kind específico ou todos sem kind. Não repara dano de colisão/guerra.", { kind:{type:"string"} }, (a) => command("clear_failures", a)],
  ["spawn_npc", "Cria NPC: aircraft f16|a10|su35|fa18|c172|b737, callsign, mode circuit|takeoff|position|route, lat/lon (sem posição: 15 km do jogador), altitudeFt, speedKt, headingDeg, route até 12 {lat,lon,altitudeFt?,speedKt?}, land, loop. Limites 12 total / 8 MCP.", { aircraft:{type:"string"}, callsign:{type:"string"}, mode:{type:"string",enum:["circuit","takeoff","position","route"]}, lat:{type:"number"}, lon:{type:"number"}, altitudeFt:{type:"number"}, speedKt:{type:"number"}, headingDeg:{type:"number"}, route:{type:"array",items:{type:"object",properties:{lat:{type:"number"},lon:{type:"number"},altitudeFt:{type:"number"},speedKt:{type:"number"}}}}, land:{type:"boolean"}, loop:{type:"boolean"} }, (a) => command("spawn_npc", a)],
  ["command_npc", "Comanda NPC id/callsign: go_around|hold|release|land|takeoff|circuit|route|heading|altitude|speed (headingDeg/altitudeFt/speedKt/route/land).", { id:{type:"string"}, callsign:{type:"string"}, command:{type:"string",enum:["go_around","hold","release","land","takeoff","circuit","route","heading","altitude","speed"]}, seconds:{type:"number"}, headingDeg:{type:"number"}, altitudeFt:{type:"number"}, speedKt:{type:"number"}, route:{type:"array",items:{type:"object",properties:{lat:{type:"number"},lon:{type:"number"},altitudeFt:{type:"number"},speedKt:{type:"number"}}}}, land:{type:"boolean"}, loop:{type:"boolean"} }, (a) => command("command_npc", a)],
  ["remove_npc", "Remove NPC criado via MCP (id/callsign).", { id:{type:"string"}, callsign:{type:"string"} }, (a) => command("remove_npc", a)],
  ["speak", "Fala texto com voz sintetizada + efeito de rádio, ATC ou piloto: from, text, role atc|pilot, language pt|en|es, gender male|female (sem gender: timbre consistente da estação/aeronave).", { from:{type:"string"}, text:{type:"string"}, role:{type:"string",enum:["atc","pilot"]}, language:{type:"string",enum:["pt","en","es"]}, gender:{type:"string",enum:["male","female"]} }, (a) => command("speak", a)],
  ["set_clearance", "ATC: autorizações do jogador {taxi,takeoff,landing,airspace}.", { taxi:{type:"boolean"}, takeoff:{type:"boolean"}, landing:{type:"boolean"}, airspace:{type:"boolean"} }, (a) => command("clearance", a)],
  ["traffic_command", "ATC: comanda tráfego NPC por id/callsign: go_around | hold (seconds) | release.", { id:{type:"string"}, callsign:{type:"string"}, command:{type:"string",enum:["go_around","hold","release"]}, seconds:{type:"number"} }, (a) => command("traffic_command", a)],
  ["adsb_control", "Seleciona/acompanha/marca voo ADS-B por hex (null solta).", { hex:{type:["string","null"]}, follow:{type:"boolean"}, pin:{type:"boolean"} }, async (a) => {
    if (a.follow) return command("adsb_follow", { hex: a.hex });
    if (a.pin) return command("adsb_pin", { hex: a.hex, on: true });
    return command("adsb_select", { hex: a.hex });
  }],
];
const toolMap = new Map(TOOLS.map(([n, d, p, f]) => [n, { d, p, f }]));
const RESOURCES = [
  ["sim://telemetry", "Telemetria da aeronave"], ["sim://war", "Guerra e armamento"],
  ["sim://weather", "Clima"], ["sim://traffic", "Tráfego NPC/multiplayer/ADS-B/navios"],
  ["sim://failures", "Defeitos injetados via MCP"],
  ["sim://airports", "Aeroportos"], ["sim://events", "Eventos e rádio"],
];
async function resource(uri) {
  const s = await freshState();
  return { "sim://telemetry": s.aircraft, "sim://war": s.war, "sim://weather": s.weather,
    "sim://traffic": { npc: s.trafficNpc, players: s.players, adsb: s.adsb, ships: s.ships, limits: s.trafficLimits },
    "sim://failures": s.failures,
    "sim://airports": { current: s.airport, nearby: s.airportsNearby }, "sim://events": s.events }[uri];
}
const PROMPTS = [
  ["piloto_automatico", "Atue como piloto automático e navegador do voo do Chris usando as ferramentas MCP: leia telemetria/clima/tráfego, defina alvos com set_autopilot, cuide de trem/flaps/velocidade e avise pelo rádio (atc_message). Nunca dispare armas sem ordem expressa."],
  ["controlador_atc", "Atue como controlador de tráfego aéreo via MCP: acompanhe get_traffic/get_airports/get_weather, autorize com set_clearance, instrua com atc_message e comande o tráfego NPC com traffic_command/command_npc, crie tráfego com spawn_npc, fale com speak (ATC/piloto, pt/en/es, masc./fem.) e ajuste o cenário com set_weather/inject_failure quando pedido, mantendo separação e pista livre."],
];

const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\n");
rl.on("line", async (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  const reply = (result) => m.id !== undefined && send({ jsonrpc: "2.0", id: m.id, result });
  const fail = (code, message) => m.id !== undefined && send({ jsonrpc: "2.0", id: m.id, error: { code, message } });
  try {
    if (m.method === "initialize") reply({ protocolVersion: m.params?.protocolVersion || "2025-03-26",
      capabilities: { tools: {}, resources: {}, prompts: {} },
      serverInfo: { name: "simulador-voo-mcp", version: "1.0.0" } });
    else if (m.method === "tools/list") reply({ tools: TOOLS.map(([name, description, props]) =>
      ({ name, description, inputSchema: { type: "object", properties: props } })) });
    else if (m.method === "tools/call") {
      const t = toolMap.get(m.params?.name);
      if (!t) return fail(-32602, `ferramenta desconhecida: ${m.params?.name}`);
      const out = await t.f(m.params?.arguments ?? {});
      reply({ content: [{ type: "text", text: JSON.stringify(out, null, 1) }] });
    }
    else if (m.method === "resources/list") reply({ resources: RESOURCES.map(([uri, name]) => ({ uri, name, mimeType: "application/json" })) });
    else if (m.method === "resources/read") reply({ contents: [{ uri: m.params.uri, mimeType: "application/json", text: JSON.stringify(await resource(m.params.uri), null, 1) }] });
    else if (m.method === "prompts/list") reply({ prompts: PROMPTS.map(([name, description]) => ({ name, description })) });
    else if (m.method === "prompts/get") { const p = PROMPTS.find(([n]) => n === m.params?.name);
      reply({ messages: [{ role: "user", content: { type: "text", text: p ? p[1] : "" } }] }); }
    else if (m.method === "ping") reply({});
    else if (m.id !== undefined && !String(m.method).startsWith("notifications/")) fail(-32601, `método não suportado: ${m.method}`);
  } catch (e) { fail(-32000, String(e?.message ?? e)); }
});
