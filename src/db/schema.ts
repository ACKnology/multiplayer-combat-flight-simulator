import { pgTable, text, real, serial, timestamp, boolean, index, integer, jsonb, uniqueIndex, primaryKey, customType } from "drizzle-orm/pg-core";

export const players = pgTable("players", {
  id: text("id").primaryKey(),
  callsign: text("callsign").notNull(),
  aircraft: text("aircraft").notNull(),
  airport: text("airport").notNull().default("SBGR"),
  x: real("x").notNull().default(0),
  y: real("y").notNull().default(0),
  z: real("z").notNull().default(0),
  qx: real("qx").notNull().default(0),
  qy: real("qy").notNull().default(0),
  qz: real("qz").notNull().default(0),
  qw: real("qw").notNull().default(1),
  vx: real("vx").notNull().default(0),
  vy: real("vy").notNull().default(0),
  vz: real("vz").notNull().default(0),
  speed: real("speed").notNull().default(0),
  gear: boolean("gear").notNull().default(true),
  hp: real("hp").notNull().default(100),
  alive: boolean("alive").notNull().default(true),
  flares: integer("flares").notNull().default(0),
  chaff: integer("chaff").notNull().default(0),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const messages = pgTable(
  "messages",
  {
    id: serial("id").primaryKey(),
    playerId: text("player_id").notNull().default(""),
    callsign: text("callsign").notNull(),
    channel: text("channel").notNull(),
    text: text("text").notNull(),
    kind: text("kind").notNull().default("pilot"), // pilot | atc | system
    airport: text("airport").notNull().default(""),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("messages_airport_idx").on(t.airport, t.id)]
);

// Eventos de dano multiplayer (tiros, mísseis, colisões entre jogadores)
export const events = pgTable(
  "events",
  {
    id: serial("id").primaryKey(),
    targetId: text("target_id").notNull(),
    fromId: text("from_id").notNull(),
    fromCallsign: text("from_callsign").notNull(),
    dmg: real("dmg").notNull(),
    weapon: text("weapon").notNull().default(""),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("events_target_idx").on(t.targetId, t.id)]
);

// ============================================================================
// PRD 03 — catálogo persistente de modelos visuais importados (GLB)
// ============================================================================
// `aircraft_id` referencia as aeronaves físicas EXISTENTES de src/sim/aircraft.ts
// (f16, a10, su35, fa18, c172, b737). Nenhum dado físico/aerodinâmico é
// duplicado aqui: estas tabelas guardam apenas a representação visual.

/** bytea ⇄ Buffer (node-postgres devolve Buffer para bytea). */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

/** Um registro por aeronave física que possui modelo importado; aponta para a versão ativa. */
export const aircraftAssets = pgTable(
  "aircraft_assets",
  {
    id: serial("id").primaryKey(),
    aircraftId: text("aircraft_id").notNull(),
    name: text("name").notNull(),
    format: text("format").notNull().default("glb"),
    /** versão ativa (null = nenhuma ativa → hangar usa o procedural) */
    activeVersion: integer("active_version"),
    /** chaves lógicas da versão ativa (denormalizadas para leitura rápida) */
    storageKey: text("storage_key"),
    thumbnailKey: text("thumbnail_key"),
    manifestKey: text("manifest_key"),
    /** número da última versão criada (sequência por aeronave) */
    version: integer("version").notNull().default(0),
    fileSize: integer("file_size").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("aircraft_assets_aircraft_idx").on(t.aircraftId)]
);

/** Histórico imutável de versões. status: draft | validated | active | invalid */
export const aircraftAssetVersions = pgTable(
  "aircraft_asset_versions",
  {
    id: serial("id").primaryKey(),
    assetId: integer("asset_id").notNull().references(() => aircraftAssets.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    status: text("status").notNull().default("draft"),
    storageKey: text("storage_key").notNull(),
    manifestKey: text("manifest_key").notNull(),
    thumbnailKey: text("thumbnail_key"),
    /** sha256 hex do model.glb */
    checksum: text("checksum").notNull(),
    fileSize: integer("file_size").notNull(),
    manifest: jsonb("manifest").notNull(),
    /** resultado da última validação { errors: [], warnings: [] } */
    validation: jsonb("validation").notNull().default({}),
    /** texturas externas armazenadas em textures/ */
    textures: jsonb("textures").notNull().default([]),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    validatedAt: timestamp("validated_at"),
    /** última vez em que esta versão foi ativada (base do rollback) */
    activatedAt: timestamp("activated_at"),
  },
  (t) => [uniqueIndex("aircraft_asset_versions_asset_version_idx").on(t.assetId, t.version)]
);

/** Driver de armazenamento PostgreSQL: metadados do objeto (chave lógica). */
export const storageObjects = pgTable("storage_objects", {
  key: text("key").primaryKey(),
  contentType: text("content_type").notNull(),
  size: integer("size").notNull(),
  sha256: text("sha256"),
  chunks: integer("chunks").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/** Conteúdo binário em blocos (bytea) para arquivos grandes. */
export const storageChunks = pgTable(
  "storage_chunks",
  {
    key: text("key").notNull(),
    seq: integer("seq").notNull(),
    data: bytea("data").notNull(),
  },
  (t) => [primaryKey({ columns: [t.key, t.seq] })]
);

/**
 * Aeronaves NOVAS criadas no Inspector (sem correspondente procedural):
 * parâmetros de voo configurados pelo usuário. O modelo visual continua em
 * aircraft_assets/aircraft_asset_versions com aircraft_id = id custom-*.
 */
export const customAircraft = pgTable("custom_aircraft", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** CustomAircraftParams (src/sim/aircraft.ts) */
  params: jsonb("params").notNull().default({}),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/**
 * Relay MCP na nuvem (sem programa local): o navegador do piloto e o
 * cliente MCP conectam PARA FORA neste backend; comandos/telemetria
 * passam pela fila. A "sala" é o SHA-256 do token do hangar — o token
 * em si nunca é gravado. Linhas são efêmeras (presença + fila com TTL).
 */
export const mcpRelayRooms = pgTable("mcp_relay_rooms", {
  room: text("room").primaryKey(),
  simulatorSeenAt: timestamp("simulator_seen_at"),
  clientSeenAt: timestamp("client_seen_at"),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const mcpRelayQueue = pgTable(
  "mcp_relay_queue",
  {
    id: text("id").primaryKey(),
    room: text("room").notNull(),
    /** cmd = cliente MCP -> simulador; ack = simulador -> cliente MCP */
    direction: text("direction").notNull(),
    payload: jsonb("payload").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("mcp_relay_queue_room_idx").on(t.room, t.direction, t.createdAt)],
);

/**
 * Histórico completo de alterações do Inspector por modelo (log no banco,
 * não só na sessão local): cada alteração (separar/cortar/renomear, poses,
 * câmera do cockpit, luzes, escala…) grava uma linha com data/hora,
 * descrição e o snapshot completo da configuração. Restaurar um ponto cria
 * uma NOVA linha — o histórico nunca é apagado nem reescrito.
 */
export const inspectorHistory = pgTable(
  "inspector_history",
  {
    id: serial("id").primaryKey(),
    aircraftId: text("aircraft_id").notNull(),
    /** chave do modelo no Inspector (id da sessão; imported:<nome> p/ arquivo local) */
    modelKey: text("model_key").notNull(),
    kind: text("kind").notNull().default("alteracao"),
    description: text("description").notNull(),
    /** snapshot completo da configuração do Inspector naquele ponto */
    snapshot: jsonb("snapshot").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("inspector_history_aircraft_idx").on(t.aircraftId, t.id),
    index("inspector_history_model_idx").on(t.modelKey, t.id),
  ],
);

// ============================================================================
// Display auxiliar (celular/tablet/outro computador) da mesma sessão.
// Pareamento sem login: código temporário de uso único + aprovação no
// principal. Só hashes de segredos/código são gravados. Permissões por
// dispositivo (ver / selecionar armamento / piloto automático); revogar
// a qualquer momento. aux_events é o registro de quem conectou/fez o quê.
// ============================================================================

export const auxSessions = pgTable("aux_sessions", {
  id: text("id").primaryKey(),
  hostSecretHash: text("host_secret_hash").notNull(),
  /** hash do código de pareamento vigente (null = nenhum / já usado) */
  codeHash: text("code_hash"),
  codeExpiresAt: timestamp("code_expires_at"),
  callsign: text("callsign").notNull().default(""),
  /** último estado publicado pelo principal (telemetria/radar/mapa) */
  state: jsonb("state"),
  stateAt: timestamp("state_at"),
  hostSeenAt: timestamp("host_seen_at"),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const auxDevices = pgTable(
  "aux_devices",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id").notNull(),
    secretHash: text("secret_hash").notNull(),
    name: text("name").notNull(),
    kind: text("kind").notNull().default("outro"),
    /** pending | approved | denied | revoked */
    status: text("status").notNull().default("pending"),
    permissions: jsonb("permissions").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    approvedAt: timestamp("approved_at"),
    lastSeenAt: timestamp("last_seen_at"),
  },
  (t) => [index("aux_devices_session_idx").on(t.sessionId, t.status)],
);

export const auxCommands = pgTable(
  "aux_commands",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id").notNull(),
    deviceId: text("device_id").notNull(),
    action: text("action").notNull(),
    args: jsonb("args").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("aux_commands_session_idx").on(t.sessionId, t.createdAt)],
);

export const auxEvents = pgTable(
  "aux_events",
  {
    id: serial("id").primaryKey(),
    sessionId: text("session_id").notNull(),
    deviceId: text("device_id"),
    deviceName: text("device_name").notNull().default(""),
    kind: text("kind").notNull(),
    detail: text("detail").notNull().default(""),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("aux_events_session_idx").on(t.sessionId, t.id)],
);

/** Tentativas de reivindicar código (rate-limit por IP hasheado). */
export const auxPairAttempts = pgTable(
  "aux_pair_attempts",
  {
    id: serial("id").primaryKey(),
    ipHash: text("ip_hash").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("aux_pair_attempts_ip_idx").on(t.ipHash, t.createdAt)],
);

// Log de conexão de pilotos (Chris, 02/01/2027): uma linha por sessão de
// voo — entrou/saiu, callsign, aeronave, aeroporto, IP, configuração do
// voo e clima (real ou simulado, preset/parâmetros). Tabela aditiva; o
// código que grava/lê tolera a tabela ainda não existir (preview não cai).
// IP fica só aqui e na janela /pilotos — nunca vai p/ outros pilotos.
export const pilotSessions = pgTable(
  "pilot_sessions",
  {
    id: serial("id").primaryKey(),
    playerId: text("player_id").notNull(),
    callsign: text("callsign").notNull(),
    aircraft: text("aircraft").notNull().default(""),
    airport: text("airport").notNull().default(""),
    ip: text("ip").notNull().default(""),
    config: jsonb("config").notNull().default({}),
    weather: jsonb("weather").notNull().default({}),
    connectedAt: timestamp("connected_at").notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at").notNull().defaultNow(),
    disconnectedAt: timestamp("disconnected_at"),
    durationSec: integer("duration_sec"),
    maxSpeedKt: real("max_speed_kt").notNull().default(0),
    speedSamples: integer("speed_samples").notNull().default(0),
    speedSumKt: real("speed_sum_kt").notNull().default(0),
  },
  (t) => [
    index("pilot_sessions_connected_idx").on(t.connectedAt),
    index("pilot_sessions_player_idx").on(t.playerId, t.disconnectedAt),
  ]
);

// Linha do tempo de eventos da simulação (Chris, 02/01/2027): conexões,
// tiros, explosões, crashes, splash, kills — dashboard em /pilotos.
// Aditiva e tolerante a ausência, como pilot_sessions.
export const simEvents = pgTable(
  "sim_events",
  {
    id: serial("id").primaryKey(),
    kind: text("kind").notNull(), // connect|disconnect|shot|hit|explosion|crash|splash|kill|death|war|peace|help|radio|clearance_*|protocol
    playerId: text("player_id").notNull().default(""),
    callsign: text("callsign").notNull().default(""),
    aircraft: text("aircraft").notNull().default(""),
    airport: text("airport").notNull().default(""),
    detail: jsonb("detail").notNull().default({}),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("sim_events_created_idx").on(t.createdAt),
    index("sim_events_kind_idx").on(t.kind, t.id),
    index("sim_events_callsign_idx").on(t.callsign, t.id),
  ]
);

// ============================================================================
// Modelo de dados do log/dashboard (Chris, 02/01/2027) — espírito data
// warehouse, leve: dimensões pequenas + fato de tentativas de pouso +
// agregado diário por piloto mantido incrementalmente (dashboard lê o
// agregado, sem varrer evento cru). Documentação: docs/log-modelo-dados.md
// ============================================================================

/** Dimensão piloto (chave natural: callsign, como ele se mostra no jogo). */
export const dimPilot = pgTable("dim_pilot", {
  callsign: text("callsign").primaryKey(),
  firstSeenAt: timestamp("first_seen_at").notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at").notNull().defaultNow(),
  sessions: integer("sessions").notNull().default(0),
  totalDurationSec: integer("total_duration_sec").notNull().default(0),
});

/** Dimensão aeronave (id do catálogo) com contadores de uso. */
export const dimAircraft = pgTable("dim_aircraft", {
  aircraft: text("aircraft").primaryKey(),
  sessions: integer("sessions").notNull().default(0),
  takeoffs: integer("takeoffs").notNull().default(0),
  landings: integer("landings").notNull().default(0),
  lastSeenAt: timestamp("last_seen_at").notNull().defaultNow(),
});

/** Dimensão aeroporto (ICAO de decolagem/pouso) com contadores. */
export const dimAirport = pgTable("dim_airport", {
  airport: text("airport").primaryKey(),
  sessions: integer("sessions").notNull().default(0),
  takeoffs: integer("takeoffs").notNull().default(0),
  landings: integer("landings").notNull().default(0),
  goArounds: integer("go_arounds").notNull().default(0),
  lastSeenAt: timestamp("last_seen_at").notNull().defaultNow(),
});

/** Fato: cada tentativa de pouso (toque, arremetida, sucesso, crash, splash). */
export const factLandingAttempt = pgTable(
  "fact_landing_attempt",
  {
    id: serial("id").primaryKey(),
    playerId: text("player_id").notNull().default(""),
    callsign: text("callsign").notNull().default(""),
    aircraft: text("aircraft").notNull().default(""),
    airport: text("airport").notNull().default(""),
    outcome: text("outcome").notNull(), // touchdown|go_around|success|crash|splash
    speedKt: real("speed_kt"),
    vsFpm: real("vs_fpm"),
    authorized: boolean("authorized"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("fact_landing_created_idx").on(t.createdAt),
    index("fact_landing_pilot_idx").on(t.callsign, t.id),
  ]
);

/** Agregado diário por piloto — dashboard lê daqui, não do evento cru. */
export const aggPilotDaily = pgTable(
  "agg_pilot_daily",
  {
    day: text("day").notNull(), // YYYY-MM-DD (UTC)
    callsign: text("callsign").notNull(),
    sessions: integer("sessions").notNull().default(0),
    durationSec: integer("duration_sec").notNull().default(0),
    shots: integer("shots").notNull().default(0),
    hits: integer("hits").notNull().default(0),
    kills: integer("kills").notNull().default(0),
    deaths: integer("deaths").notNull().default(0),
    crashes: integer("crashes").notNull().default(0),
    explosions: integer("explosions").notNull().default(0),
    takeoffs: integer("takeoffs").notNull().default(0),
    landings: integer("landings").notNull().default(0),
    goArounds: integer("go_arounds").notNull().default(0),
    unauthorized: integer("unauthorized").notNull().default(0),
    radioCalls: integer("radio_calls").notNull().default(0),
    maxSpeedKt: real("max_speed_kt").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.callsign] })]
);

/**
 * Histórico de sons aprovados no Laboratório de Áudio (Chris,
 * 02/01/2027), no espírito do Inspector: cada corte salvo p/ uma
 * aeronave/canal é uma versão imutável com o WAV do loop; reativar
 * uma anterior cria NOVA versão ativa (histórico nunca reescrito);
 * apagar remove só aquela versão. Aditiva e tolerante a ausência.
 */
export const audioSampleVersions = pgTable(
  "audio_sample_versions",
  {
    id: serial("id").primaryKey(),
    aircraftId: text("aircraft_id").notNull(),
    /** canal/alvo: engine-idle|engine-military|engine-ab|env:wind|…|event:chirp|event:impact */
    channel: text("channel").notNull(),
    name: text("name").notNull().default(""),
    /** meta do corte (trecho, crossfade, duração do loop) */
    meta: jsonb("meta").notNull().default({}),
    wav: bytea("wav").notNull(),
    bytes: integer("bytes").notNull().default(0),
    active: boolean("active").notNull().default(true),
    /** versão de origem quando nasceu de um "reativar" */
    restoredFrom: integer("restored_from"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("audio_sample_versions_aircraft_channel_idx").on(t.aircraftId, t.channel, t.id)],
);
