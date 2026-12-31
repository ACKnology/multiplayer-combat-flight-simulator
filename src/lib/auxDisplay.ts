/**
 * Display auxiliar (celular / tablet / outro computador) da MESMA sessão.
 *
 * Segurança por desenho (pedido do Chris, 31/12/2026):
 * - Ninguém controla a aeronave pelo display: não existe manche, manete,
 *   motor, freio, disparo nem respawn aqui — só as ações da lista abaixo.
 * - Pareamento SEM login obrigatório: código temporário de uso único
 *   (expira em minutos) + aprovação manual no computador principal.
 *   Se um dia houver conta/login, ele só REFORÇA: código + aprovação
 *   continuam obrigatórios. Login/paywall/armamentos comercializáveis
 *   são roadmap futuro e NÃO bloqueiam este display.
 * - Permissões por dispositivo: só ver (padrão), selecionar armamento
 *   (sem disparar) e piloto automático (alvos, atrás da arbitragem
 *   local — o jogador no principal sempre vence).
 * - Revogar a qualquer momento no principal; registro de quem conectou.
 */

export interface AuxPermissions {
  view: boolean;
  weapon: boolean;
  autopilot: boolean;
}

export const AUX_DEFAULT_PERMISSIONS: AuxPermissions = {
  view: true,
  weapon: false,
  autopilot: false,
};

export type AuxDeviceStatus = "pending" | "approved" | "denied" | "revoked";
export type AuxDeviceKind = "celular" | "tablet" | "computador" | "outro";

export interface AuxDeviceInfo {
  id: string;
  name: string;
  kind: AuxDeviceKind;
  status: AuxDeviceStatus;
  permissions: AuxPermissions;
  createdAt: string;
  lastSeenAt: string | null;
  approvedAt: string | null;
}

export interface AuxEventInfo {
  id: number;
  kind: string;
  deviceName: string;
  detail: string;
  createdAt: string;
}

/** Código de pareamento: 5 minutos, uso único (consumido ao reivindicar). */
export const AUX_CODE_TTL_MS = 5 * 60_000;
/** Sessão do principal: dispositivos aprovados vivem até revogar/encerrar. */
export const AUX_SESSION_TTL_MS = 12 * 60 * 60_000;

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // sem 0/O/1/I/L

export function formatAuxCode(raw: string): string {
  const clean = normalizeAuxCode(raw);
  return clean.length === 8 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
}

export function normalizeAuxCode(raw: unknown): string {
  return String(raw ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function isValidAuxCode(raw: unknown): boolean {
  const clean = normalizeAuxCode(raw);
  return clean.length === 8 && [...clean].every((c) => CODE_ALPHABET.includes(c));
}

export function auxCodeFromBytes(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < 8; i++) out += CODE_ALPHABET[bytes[i % bytes.length] % CODE_ALPHABET.length];
  return out;
}

export function sanitizeAuxPermissions(raw: unknown): AuxPermissions {
  const p = (raw ?? {}) as Partial<AuxPermissions>;
  return {
    // "só ver" é a base: sem view não há display; revogar é o caminho p/ cortar
    view: true,
    weapon: p.weapon === true,
    autopilot: p.autopilot === true,
  };
}

export function sanitizeAuxName(raw: unknown, kind: AuxDeviceKind): string {
  const name = String(raw ?? "").replace(/[^\p{L}\p{N} ._-]/gu, "").trim().slice(0, 40);
  if (name) return name;
  return kind === "celular" ? "Celular" : kind === "tablet" ? "Tablet"
    : kind === "computador" ? "Computador" : "Dispositivo";
}

export function sanitizeAuxKind(raw: unknown): AuxDeviceKind {
  return raw === "celular" || raw === "tablet" || raw === "computador" ? raw : "outro";
}

export const AUX_WEAPONS = ["cannon", "missileIR", "missileRAD", "bomb"] as const;
export type AuxWeapon = (typeof AUX_WEAPONS)[number];

export interface AuxCommand {
  id: string;
  deviceId: string;
  deviceName: string;
  action: "weapon" | "autopilot";
  args: Record<string, unknown>;
  ageMs: number;
}

/**
 * ÚNICAS ações que um display auxiliar pode pedir — validadas no servidor
 * (permissão do dispositivo) e de novo no principal antes de aplicar.
 * Qualquer outra coisa (stick, throttle, engine, fire…) é recusada aqui,
 * mesmo que alguém monte a requisição na mão.
 */
export function sanitizeAuxCommand(
  action: unknown,
  argsRaw: unknown,
  permissions: AuxPermissions,
): { action: "weapon" | "autopilot"; args: Record<string, unknown> } | { error: string } {
  const args = (argsRaw ?? {}) as Record<string, unknown>;
  if (action === "weapon") {
    if (!permissions.weapon) return { error: "sem permissão para selecionar armamento" };
    const weapon = String(args.weapon ?? "");
    if (!(AUX_WEAPONS as readonly string[]).includes(weapon)) {
      return { error: "armamento inválido" };
    }
    return { action: "weapon", args: { weapon } };
  }
  if (action === "autopilot") {
    if (!permissions.autopilot) return { error: "sem permissão para piloto automático" };
    const out: Record<string, unknown> = { on: args.on !== false };
    const num = (k: string, min: number, max: number) => {
      const v = args[k];
      if (typeof v === "number" && Number.isFinite(v)) out[k] = Math.min(max, Math.max(min, v));
    };
    num("headingDeg", 0, 359.9);
    num("altitudeFt", 0, 60000);
    num("speedKt", 40, 1200);
    if (out.on && out.headingDeg === undefined && out.altitudeFt === undefined && out.speedKt === undefined) {
      return { error: "informe proa, altitude ou velocidade do piloto automático" };
    }
    return { action: "autopilot", args: out };
  }
  return { error: "ação não permitida para display auxiliar" };
}

/** Estado enxuto publicado pelo principal (~2-3×/s) p/ os displays. */
export interface AuxState {
  at: number;
  inFlight: boolean;
  callsign: string;
  aircraft: string;
  airport: string;
  telemetry: {
    iasKt: number; gsKt: number; mach: number;
    altFt: number; aglFt: number; vsFpm: number;
    headingDeg: number; pitchDeg: number; rollDeg: number;
    throttle: number; rpm: number; engineOn: boolean; afterburner: boolean;
    fuelPct: number; fuelKg: number | null;
    gear: boolean; gearPos: number; flaps: number; brake: boolean;
    gForce: number; stall: boolean; onGround: boolean; crashed: boolean;
    hp: number; hpMax: number; qnh: number; wind: string;
    lat: number | null; lon: number | null;
  } | null;
  weapons: {
    selected: string;
    ammo: { cannon: number; bomb: number; missileIR: number; missileRAD: number };
    cm: { flare: number; chaff: number };
    warDeclared: boolean;
    lock: { name: string; dist: number } | null;
    threat: string | null;
  } | null;
  autopilot: {
    on: boolean; headingDeg: number | null; altitudeFt: number | null; speedKt: number | null;
    /** jogador local travou/pausou: comando auxiliar é recusado até liberar (F8) */
    localOverride: boolean;
  } | null;
  radar: {
    selfHdg: number;
    contacts: { id: string; dxNm: number; dyNm: number; altFt: number; gsKt: number; hdg: number; callsign: string; type: string; kind: string }[];
  } | null;
  map: {
    lat: number; lon: number; hdg: number;
    trail: { lat: number; lon: number }[];
    traffic: { id: string; cs: string; lat: number; lon: number; hdg: number; altFt?: number }[];
    runways: { lat1: number; lon1: number; lat2: number; lon2: number; id1: string; id2: string; active: boolean }[];
    icao: string;
  } | null;
}

const r1 = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 10) / 10 : 0);
const r0 = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : 0);

/** Monta o AuxState a partir do mcpState() do motor (sem importar o motor). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function buildAuxState(raw: any, fallback: { callsign: string; aircraft: string; airport: string }): AuxState {
  const snap = raw?.aircraft?.telemetry ?? null;
  const radar = raw?.radar ?? null;
  const map = raw?.map ?? null;
  const NM = 1852;
  const contacts = radar?.self && Array.isArray(radar.contacts)
    ? radar.contacts
        .map((c: any) => ({
          id: String(c.id), dxNm: r1((c.x - radar.self.x) / NM), dyNm: r1(-(c.z - radar.self.z) / NM),
          altFt: r0(c.altFt), gsKt: r0(c.gsKt), hdg: r0(c.hdg),
          callsign: String(c.callsign ?? ""), type: String(c.type ?? ""), kind: String(c.kind ?? "traffic"),
          _d: Math.hypot(c.x - radar.self.x, c.z - radar.self.z),
        }))
        .sort((a: any, b: any) => a._d - b._d)
        .slice(0, 80)
        .map(({ _d, ...c }: any) => c)
    : [];
  return {
    at: Date.now(),
    inFlight: Boolean(raw?.ready && snap),
    callsign: String(raw?.aircraft?.callsign ?? fallback.callsign),
    aircraft: String(raw?.aircraft?.spec?.name ?? raw?.aircraft?.spec?.short ?? fallback.aircraft),
    airport: String(raw?.airport?.icao ?? fallback.airport),
    telemetry: snap ? {
      iasKt: r0(snap.ias), gsKt: r0(snap.speedKt), mach: Math.round((snap.mach ?? 0) * 100) / 100,
      altFt: r0(snap.altFt), aglFt: r0(snap.aglFt), vsFpm: r0(snap.vsFpm),
      headingDeg: r0(snap.headingDeg), pitchDeg: r1(snap.pitchDeg), rollDeg: r1(snap.rollDeg),
      throttle: r1(snap.throttle), rpm: r0(snap.rpm), engineOn: Boolean(snap.engineOn),
      afterburner: Boolean(snap.afterburner),
      fuelPct: r0(snap.fuelPct), fuelKg: typeof snap.fuelKg === "number" ? r0(snap.fuelKg) : null,
      gear: Boolean(snap.gear), gearPos: r1(snap.gearPos), flaps: r1(snap.flaps), brake: Boolean(snap.brake),
      gForce: r1(snap.gForce), stall: Boolean(snap.stall), onGround: Boolean(snap.onGround),
      crashed: Boolean(snap.crashed), hp: r0(snap.hp), hpMax: r0(snap.hpMax),
      qnh: r0(snap.qnhSet), wind: String(snap.wx?.wind ?? ""),
      lat: typeof raw?.aircraft?.lat === "number" ? raw.aircraft.lat : null,
      lon: typeof raw?.aircraft?.lon === "number" ? raw.aircraft.lon : null,
    } : null,
    weapons: raw?.war ? {
      selected: String(raw.war.weapon ?? "cannon"),
      ammo: {
        cannon: r0(raw.war.ammo?.cannon), bomb: r0(raw.war.ammo?.bomb),
        missileIR: r0(raw.war.ammo?.missileIR), missileRAD: r0(raw.war.ammo?.missileRAD),
      },
      cm: { flare: r0(raw.war.countermeasures?.flare), chaff: r0(raw.war.countermeasures?.chaff) },
      warDeclared: Boolean(raw.war.declared),
      lock: raw.war.lock ? { name: String(raw.war.lock.name), dist: r0(raw.war.lock.dist) } : null,
      threat: raw.war.threat ? String(raw.war.threat.kind ?? raw.war.threat) : null,
    } : null,
    autopilot: raw?.aircraft ? {
      on: Boolean(raw.aircraft.autopilot?.on),
      headingDeg: typeof raw.aircraft.autopilot?.headingDeg === "number" ? r0(raw.aircraft.autopilot.headingDeg) : null,
      altitudeFt: typeof raw.aircraft.autopilot?.altitudeFt === "number" ? r0(raw.aircraft.autopilot.altitudeFt) : null,
      speedKt: typeof raw.aircraft.autopilot?.speedKt === "number" ? r0(raw.aircraft.autopilot.speedKt) : null,
      localOverride: Boolean(raw.aircraft.control?.paused)
        || (Array.isArray(raw.aircraft.control?.latched) && raw.aircraft.control.latched.length > 0),
    } : null,
    radar: radar?.self ? { selfHdg: r0(radar.self.hdg), contacts } : null,
    map: map?.self ? {
      lat: map.self.lat, lon: map.self.lon, hdg: r0(map.self.hdg),
      trail: Array.isArray(map.trail) ? map.trail.slice(-120).map((p: any) => ({ lat: p.lat, lon: p.lon })) : [],
      traffic: [
        ...(Array.isArray(map.adsb) ? map.adsb.slice(0, 60).map((c: any) => ({
          id: `adsb-${c.hex}`, cs: String(c.cs ?? ""), lat: c.lat, lon: c.lon, hdg: r0(c.trackDeg), altFt: r0(c.altFt),
        })) : []),
        ...(Array.isArray(map.traffic) ? map.traffic.slice(0, 40).map((c: any) => ({
          id: String(c.id), cs: String(c.cs ?? ""), lat: c.lat, lon: c.lon, hdg: r0(c.hdg),
        })) : []),
        ...(Array.isArray(map.players) ? map.players.map((c: any) => ({
          id: String(c.id), cs: String(c.cs ?? ""), lat: c.lat, lon: c.lon, hdg: r0(c.hdg),
        })) : []),
      ],
      runways: Array.isArray(map.runways) ? map.runways.map((r: any) => ({
        lat1: r.lat1, lon1: r.lon1, lat2: r.lat2, lon2: r.lon2,
        id1: String(r.id1), id2: String(r.id2), active: Boolean(r.active),
      })) : [],
      icao: String(map.icao ?? fallback.airport),
    } : null,
  };
}

export function emptyAuxState(fallback: { callsign: string; aircraft: string; airport: string }): AuxState {
  return buildAuxState(null, fallback);
}
