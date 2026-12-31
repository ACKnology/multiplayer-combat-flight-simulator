"use client";
import type { FlightEngine } from "@/sim/engine";
import {
  buildAuxState, emptyAuxState, sanitizeAuxCommand,
  type AuxCommand, type AuxDeviceInfo, type AuxEventInfo, type AuxPermissions,
} from "@/lib/auxDisplay";

/**
 * Lado do computador PRINCIPAL do display auxiliar.
 * - Sessão/segredo ficam neste navegador (localStorage); código de
 *   pareamento é temporário e de uso único, aprovação é manual aqui.
 * - Loop único publica o estado enxuto e retira comandos; comando de
 *   display só entra pela lista branca (armamento/autopilot) e atrás
 *   da arbitragem local do motor (jogador principal sempre vence).
 * - Vários displays ao mesmo tempo (celular + tablet + outro PC).
 */

const KEY = "sbvs-aux-host";

export interface AuxHostSession {
  sessionId: string;
  hostSecret: string;
  code: string;
  codeExpiresAt: string;
}

export interface AuxHostView {
  session: AuxHostSession | null;
  devices: AuxDeviceInfo[];
  events: AuxEventInfo[];
  codeActive: boolean;
  online: boolean;
  inFlight: boolean;
}

let view: AuxHostView = {
  session: null, devices: [], events: [], codeActive: false, online: false, inFlight: false,
};
const listeners = new Set<(v: AuxHostView) => void>();
let engine: FlightEngine | null = null;
let fallback = { callsign: "", aircraft: "", airport: "" };
let loopStarted = false;
let stopped = false;

function emit(patch: Partial<AuxHostView>) {
  view = { ...view, ...patch };
  for (const fn of listeners) fn(view);
}

export function auxHostView(): AuxHostView { return view; }

export function subscribeAuxHost(fn: (v: AuxHostView) => void): () => void {
  listeners.add(fn);
  fn(view);
  return () => { listeners.delete(fn); };
}

function loadSession(): AuxHostSession | null {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as AuxHostSession | null;
    return raw?.sessionId && raw?.hostSecret ? raw : null;
  } catch { return null; }
}

function saveSession(session: AuxHostSession | null) {
  try {
    if (session) localStorage.setItem(KEY, JSON.stringify(session));
    else localStorage.removeItem(KEY);
  } catch { /* storage bloqueado */ }
  emit({ session });
}

async function api(body: Record<string, unknown>): Promise<Record<string, any>> {
  const r = await fetch("/api/aux", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await r.json().catch(() => ({}))) as Record<string, any>;
  if (!r.ok && !data.status) throw new Error(String(data.error ?? `aux respondeu ${r.status}`));
  return data;
}

export async function auxCreateSession(): Promise<void> {
  const data = await api({ op: "create-session", callsign: fallback.callsign });
  saveSession({
    sessionId: data.sessionId, hostSecret: data.hostSecret,
    code: data.code, codeExpiresAt: data.codeExpiresAt,
  });
  emit({ codeActive: true, online: true });
  startLoop();
}

export async function auxNewCode(): Promise<void> {
  const s = view.session ?? loadSession();
  if (!s) return auxCreateSession();
  const data = await api({ op: "new-code", sessionId: s.sessionId, hostSecret: s.hostSecret });
  saveSession({ ...s, code: data.code, codeExpiresAt: data.codeExpiresAt });
  emit({ codeActive: true, online: true });
}

export async function auxHostDeviceAction(
  deviceId: string, action: "approve" | "deny" | "revoke" | "permissions",
  permissions?: AuxPermissions,
): Promise<void> {
  const s = view.session ?? loadSession();
  if (!s) return;
  const data = await api({
    op: "host-device", sessionId: s.sessionId, hostSecret: s.hostSecret,
    deviceId, action, permissions,
  });
  emit({ devices: data.devices ?? view.devices, events: data.events ?? view.events, online: true });
}

export async function auxEndSession(): Promise<void> {
  const s = view.session ?? loadSession();
  if (s) await api({ op: "end-session", sessionId: s.sessionId, hostSecret: s.hostSecret }).catch(() => undefined);
  saveSession(null);
  emit({ devices: [], events: [], codeActive: false, online: false });
}

function applyCommands(commands: AuxCommand[]) {
  if (!engine) return;
  for (const c of commands) {
    const dev = view.devices.find((d) => d.id === c.deviceId);
    if (!dev || dev.status !== "approved") continue;
    // revalida permissão + lista branca aqui também (defesa em profundidade)
    const clean = sanitizeAuxCommand(c.action, c.args, dev.permissions);
    if ("error" in clean) continue;
    // idade na fila: comando velho (antes de input local/spawn) morre
    // na arbitragem do motor, igual ao MCP.
    engine.mcpControl(clean.action, clean.args, {
      queuedAtMs: Date.now() - Math.max(0, c.ageMs ?? 0),
    });
  }
}

async function tick() {
  const s = view.session ?? loadSession();
  if (!s) { emit({ session: null, online: false }); return; }
  if (!view.session) emit({ session: s });
  let state;
  try {
    state = engine ? buildAuxState(engine.mcpState(), fallback) : emptyAuxState(fallback);
  } catch {
    state = emptyAuxState(fallback);
  }
  const data = await api({
    op: "host-sync", sessionId: s.sessionId, hostSecret: s.hostSecret,
    state, callsign: fallback.callsign,
  });
  emit({
    devices: data.devices ?? [], events: data.events ?? [],
    codeActive: Boolean(data.codeActive), online: true, inFlight: state.inFlight,
  });
  applyCommands((data.commands ?? []) as AuxCommand[]);
}

function startLoop() {
  if (loopStarted) return;
  loopStarted = true;
  stopped = false;
  void (async () => {
    while (!stopped) {
      try {
        if (view.session || loadSession()) await tick();
      } catch {
        emit({ online: false });
      }
      await new Promise((res) => setTimeout(res, 450));
    }
  })();
}

/**
 * Liga o principal: no hangar (engine null) e no voo (engine vivo).
 * Retorna função p/ desligar o registro do motor ao sair do voo —
 * a sessão/dispositivos continuam valendo no hangar.
 */
export function startAuxHost(
  eng: FlightEngine | null,
  fb: { callsign: string; aircraft: string; airport: string },
): () => void {
  engine = eng;
  fallback = fb;
  const saved = loadSession();
  if (saved && !view.session) emit({ session: saved });
  startLoop();
  return () => { if (engine === eng) engine = null; };
}
