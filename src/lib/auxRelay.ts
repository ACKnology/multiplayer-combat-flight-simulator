import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { and, desc, eq, gt, lt } from "drizzle-orm";
import { db } from "@/db";
import { auxCommands, auxDevices, auxEvents, auxPairAttempts, auxSessions } from "@/db/schema";
import {
  AUX_CODE_TTL_MS, AUX_DEFAULT_PERMISSIONS, AUX_SESSION_TTL_MS,
  auxCodeFromBytes, formatAuxCode, isValidAuxCode, normalizeAuxCode,
  sanitizeAuxCommand, sanitizeAuxKind, sanitizeAuxName, sanitizeAuxPermissions,
  type AuxDeviceInfo, type AuxEventInfo, type AuxPermissions,
} from "@/lib/auxDisplay";

/**
 * Relay do display auxiliar no backend existente (Vercel + Postgres),
 * mesmo padrão do relay MCP: principal e displays conectam PARA FORA.
 *
 * Segurança:
 * - segredos do principal/dispositivo e código só existem como SHA-256;
 * - código de pareamento: 8 caracteres, 5 min, USO ÚNICO (consumido
 *   atomicamente ao reivindicar) + aprovação manual no principal;
 * - sem login obrigatório (conta futura só reforça, nunca substitui
 *   código + aprovação);
 * - comandos: lista branca (selecionar armamento / piloto automático),
 *   permissão conferida aqui e de novo no principal; nada de manche,
 *   manete, motor ou disparo;
 * - revogar corta o dispositivo na próxima leitura; tudo registrado
 *   em aux_events (quem conectou, aprovou, revogou, comandou).
 */

const MAX_STATE_BYTES = 512_000;
const CLAIM_LIMIT = 12; // tentativas por IP em 10 min
const CLAIM_WINDOW_MS = 10 * 60_000;

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const secret = () => randomBytes(32).toString("hex");

function hashEq(a: string, b: string): boolean {
  const ba = Buffer.from(a), bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

async function logEvent(sessionId: string, kind: string, deviceId: string | null, deviceName: string, detail = "") {
  await db.insert(auxEvents).values({ sessionId, kind, deviceId, deviceName, detail }).catch(() => undefined);
}

type SessionRow = typeof auxSessions.$inferSelect;
type DeviceRow = typeof auxDevices.$inferSelect;

function deviceInfo(d: DeviceRow): AuxDeviceInfo {
  return {
    id: d.id, name: d.name,
    kind: sanitizeAuxKind(d.kind),
    status: (["pending", "approved", "denied", "revoked"].includes(d.status) ? d.status : "pending") as AuxDeviceInfo["status"],
    permissions: sanitizeAuxPermissions(d.permissions),
    createdAt: d.createdAt.toISOString(),
    lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
    approvedAt: d.approvedAt?.toISOString() ?? null,
  };
}

async function hostSession(sessionId: string, hostSecret: string): Promise<SessionRow | null> {
  if (!sessionId || !hostSecret) return null;
  const rows = await db.select().from(auxSessions).where(eq(auxSessions.id, sessionId)).limit(1);
  const s = rows[0];
  if (!s || s.expiresAt.getTime() < Date.now() || !hashEq(s.hostSecretHash, hash(hostSecret))) return null;
  return s;
}

async function deviceAuth(deviceId: string, deviceSecret: string): Promise<{ device: DeviceRow; session: SessionRow } | null> {
  if (!deviceId || !deviceSecret) return null;
  const rows = await db.select().from(auxDevices).where(eq(auxDevices.id, deviceId)).limit(1);
  const d = rows[0];
  if (!d || !hashEq(d.secretHash, hash(deviceSecret))) return null;
  const sRows = await db.select().from(auxSessions).where(eq(auxSessions.id, d.sessionId)).limit(1);
  const s = sRows[0];
  if (!s || s.expiresAt.getTime() < Date.now()) return null;
  return { device: d, session: s };
}

async function listDevices(sessionId: string): Promise<AuxDeviceInfo[]> {
  const rows = await db.select().from(auxDevices)
    .where(eq(auxDevices.sessionId, sessionId))
    .orderBy(auxDevices.createdAt);
  return rows.map(deviceInfo);
}

async function listEvents(sessionId: string): Promise<AuxEventInfo[]> {
  const rows = await db.select().from(auxEvents)
    .where(eq(auxEvents.sessionId, sessionId))
    .orderBy(desc(auxEvents.id)).limit(40);
  return rows.map((e: typeof rows[number]) => ({
    id: e.id, kind: e.kind, deviceName: e.deviceName, detail: e.detail,
    createdAt: e.createdAt.toISOString(),
  }));
}

/** Principal cria a sessão (segredo fica no navegador dele) + 1º código. */
export async function auxCreateSession(callsign: string) {
  const id = randomUUID();
  const hostSecret = secret();
  const code = auxCodeFromBytes(randomBytes(16));
  const now = Date.now();
  await db.insert(auxSessions).values({
    id, hostSecretHash: hash(hostSecret),
    codeHash: hash(normalizeAuxCode(code)),
    codeExpiresAt: new Date(now + AUX_CODE_TTL_MS),
    callsign: String(callsign ?? "").slice(0, 40),
    hostSeenAt: new Date(now),
    expiresAt: new Date(now + AUX_SESSION_TTL_MS),
  });
  await logEvent(id, "sessao_criada", null, "Principal", "sessão de display auxiliar criada");
  return {
    sessionId: id, hostSecret,
    code: formatAuxCode(code), codeExpiresAt: new Date(now + AUX_CODE_TTL_MS).toISOString(),
  };
}

/** Principal gera código novo (invalida o anterior; cada um é uso único). */
export async function auxNewCode(sessionId: string, hostSecret: string) {
  const s = await hostSession(sessionId, hostSecret);
  if (!s) return { error: "sessão inválida ou expirada" as const };
  const code = auxCodeFromBytes(randomBytes(16));
  const expires = new Date(Date.now() + AUX_CODE_TTL_MS);
  await db.update(auxSessions)
    .set({ codeHash: hash(normalizeAuxCode(code)), codeExpiresAt: expires, hostSeenAt: new Date() })
    .where(eq(auxSessions.id, s.id));
  await logEvent(s.id, "codigo_gerado", null, "Principal", "código temporário gerado (5 min, uso único)");
  return { code: formatAuxCode(code), codeExpiresAt: expires.toISOString() };
}

/**
 * Dispositivo reivindica o código: consome o código (uso único) e entra
 * PENDENTE — só vê/comanda depois que o principal aprovar.
 */
export async function auxClaim(codeRaw: unknown, nameRaw: unknown, kindRaw: unknown, ip: string) {
  const ipHash = hash(ip || "desconhecido");
  const since = new Date(Date.now() - CLAIM_WINDOW_MS);
  const attempts = await db.select({ id: auxPairAttempts.id }).from(auxPairAttempts)
    .where(and(eq(auxPairAttempts.ipHash, ipHash), gt(auxPairAttempts.createdAt, since)));
  if (attempts.length >= CLAIM_LIMIT) {
    return { error: "muitas tentativas — aguarde alguns minutos e gere um código novo no principal" as const };
  }
  await db.insert(auxPairAttempts).values({ ipHash }).catch(() => undefined);
  if (Math.random() < 0.05) {
    await db.delete(auxPairAttempts).where(lt(auxPairAttempts.createdAt, since)).catch(() => undefined);
  }
  if (!isValidAuxCode(codeRaw)) return { error: "código inválido" as const };
  const codeHash = hash(normalizeAuxCode(codeRaw));
  const now = new Date();
  // consumo atômico: só um dispositivo consegue usar cada código
  const claimed = await db.update(auxSessions)
    .set({ codeHash: null, codeExpiresAt: null })
    .where(and(
      eq(auxSessions.codeHash, codeHash),
      gt(auxSessions.codeExpiresAt, now),
      gt(auxSessions.expiresAt, now),
    ))
    .returning({ id: auxSessions.id, callsign: auxSessions.callsign });
  if (!claimed.length) {
    return { error: "código expirado, já usado ou incorreto — gere um novo no principal" as const };
  }
  const kind = sanitizeAuxKind(kindRaw);
  const name = sanitizeAuxName(nameRaw, kind);
  const deviceId = randomUUID();
  const deviceSecret = secret();
  await db.insert(auxDevices).values({
    id: deviceId, sessionId: claimed[0].id, secretHash: hash(deviceSecret),
    name, kind, status: "pending", permissions: AUX_DEFAULT_PERMISSIONS, lastSeenAt: now,
  });
  await logEvent(claimed[0].id, "pareamento_solicitado", deviceId, name,
    `${kind} pediu pareamento — aguardando aprovação no principal`);
  return { deviceId, deviceSecret, name, kind, status: "pending" as const, callsign: claimed[0].callsign };
}

/**
 * Principal sincroniza: publica estado, recebe dispositivos/eventos e
 * retira comandos pendentes (claim). Também serve de presença.
 */
export async function auxHostSync(sessionId: string, hostSecret: string, state: unknown, callsign: string) {
  const s = await hostSession(sessionId, hostSecret);
  if (!s) return { error: "sessão inválida ou expirada" as const };
  const now = new Date();
  const set: Partial<SessionRow> = { hostSeenAt: now };
  if (callsign) set.callsign = callsign.slice(0, 40);
  if (state !== undefined && state !== null && JSON.stringify(state).length <= MAX_STATE_BYTES) {
    set.state = state as SessionRow["state"];
    set.stateAt = now;
  }
  await db.update(auxSessions).set(set).where(eq(auxSessions.id, s.id));
  const claimed = await db.delete(auxCommands)
    .where(eq(auxCommands.sessionId, s.id))
    .returning();
  const devices = await listDevices(s.id);
  const byId = new Map(devices.map((d) => [d.id, d]));
  // comando de dispositivo revogado/sem permissão morre aqui também
  const commands = claimed
    .sort((a: typeof claimed[number], b: typeof claimed[number]) => a.createdAt.getTime() - b.createdAt.getTime())
    .flatMap((c: typeof claimed[number]) => {
      const dev = byId.get(c.deviceId);
      if (!dev || dev.status !== "approved") return [];
      const clean = sanitizeAuxCommand(c.action, c.args, dev.permissions);
      if ("error" in clean) return [];
      return [{
        id: c.id, deviceId: c.deviceId, deviceName: dev.name,
        action: clean.action, args: clean.args,
        ageMs: Math.max(0, Date.now() - c.createdAt.getTime()),
      }];
    });
  return {
    ok: true as const,
    codeActive: Boolean(s.codeHash && s.codeExpiresAt && s.codeExpiresAt.getTime() > Date.now()),
    codeExpiresAt: s.codeExpiresAt?.toISOString() ?? null,
    devices, events: await listEvents(s.id), commands,
  };
}

/** Principal aprova/recusa/revoga/altera permissões de um dispositivo. */
export async function auxHostDevice(
  sessionId: string, hostSecret: string, deviceId: string,
  action: string, permissionsRaw: unknown,
) {
  const s = await hostSession(sessionId, hostSecret);
  if (!s) return { error: "sessão inválida ou expirada" as const };
  const rows = await db.select().from(auxDevices)
    .where(and(eq(auxDevices.id, deviceId), eq(auxDevices.sessionId, s.id))).limit(1);
  const d = rows[0];
  if (!d) return { error: "dispositivo não encontrado" as const };
  const permissions: AuxPermissions = sanitizeAuxPermissions(permissionsRaw ?? d.permissions);
  if (action === "approve") {
    await db.update(auxDevices)
      .set({ status: "approved", permissions, approvedAt: new Date() })
      .where(eq(auxDevices.id, d.id));
    await logEvent(s.id, "aprovado", d.id, d.name,
      `aprovado: ver${permissions.weapon ? " + selecionar armamento" : ""}${permissions.autopilot ? " + piloto automático" : ""}`);
  } else if (action === "deny") {
    await db.update(auxDevices).set({ status: "denied" }).where(eq(auxDevices.id, d.id));
    await logEvent(s.id, "recusado", d.id, d.name, "pareamento recusado no principal");
  } else if (action === "revoke") {
    await db.update(auxDevices).set({ status: "revoked" }).where(eq(auxDevices.id, d.id));
    await db.delete(auxCommands).where(eq(auxCommands.deviceId, d.id)).catch(() => undefined);
    await logEvent(s.id, "revogado", d.id, d.name, "acesso revogado no principal");
  } else if (action === "permissions") {
    if (d.status !== "approved") return { error: "só dispositivo aprovado muda permissão" as const };
    await db.update(auxDevices).set({ permissions }).where(eq(auxDevices.id, d.id));
    await logEvent(s.id, "permissoes", d.id, d.name,
      `permissões: ver${permissions.weapon ? " + armamento" : ""}${permissions.autopilot ? " + piloto automático" : ""}`);
  } else {
    return { error: "ação desconhecida" as const };
  }
  return { ok: true as const, devices: await listDevices(s.id), events: await listEvents(s.id) };
}

/** Principal encerra a sessão: todos os dispositivos caem. */
export async function auxEndSession(sessionId: string, hostSecret: string) {
  const s = await hostSession(sessionId, hostSecret);
  if (!s) return { error: "sessão inválida ou expirada" as const };
  await db.update(auxDevices).set({ status: "revoked" }).where(eq(auxDevices.sessionId, s.id));
  await db.delete(auxCommands).where(eq(auxCommands.sessionId, s.id)).catch(() => undefined);
  await db.update(auxSessions)
    .set({ codeHash: null, codeExpiresAt: null, expiresAt: new Date(0), state: null })
    .where(eq(auxSessions.id, s.id));
  await logEvent(s.id, "sessao_encerrada", null, "Principal", "sessão encerrada — todos os displays desconectados");
  return { ok: true as const };
}

/** Dispositivo lê estado (só aprovado vê; pendente só sabe que aguarda). */
export async function auxDeviceState(deviceId: string, deviceSecret: string) {
  const auth = await deviceAuth(deviceId, deviceSecret);
  if (!auth) return { error: "dispositivo não reconhecido ou sessão encerrada" as const, status: "revoked" as const };
  const { device: d, session: s } = auth;
  await db.update(auxDevices).set({ lastSeenAt: new Date() }).where(eq(auxDevices.id, d.id))
    .catch(() => undefined);
  const info = deviceInfo(d);
  if (d.status !== "approved") {
    return { status: info.status, name: d.name, permissions: info.permissions, callsign: s.callsign, state: null, hostSeenAt: s.hostSeenAt?.toISOString() ?? null };
  }
  return {
    status: "approved" as const, name: d.name, permissions: info.permissions,
    callsign: s.callsign, state: s.state ?? null,
    stateAt: s.stateAt?.toISOString() ?? null,
    hostSeenAt: s.hostSeenAt?.toISOString() ?? null,
  };
}

/** Dispositivo pede uma ação da lista branca (permissão conferida aqui). */
export async function auxDeviceCommand(deviceId: string, deviceSecret: string, action: unknown, args: unknown) {
  const auth = await deviceAuth(deviceId, deviceSecret);
  if (!auth) return { error: "dispositivo não reconhecido ou sessão encerrada" as const };
  const { device: d, session: s } = auth;
  if (d.status !== "approved") return { error: "dispositivo ainda não aprovado no principal" as const };
  const clean = sanitizeAuxCommand(action, args, sanitizeAuxPermissions(d.permissions));
  if ("error" in clean) return { error: clean.error };
  const id = randomUUID();
  await db.insert(auxCommands).values({
    id, sessionId: s.id, deviceId: d.id, action: clean.action, args: clean.args,
  });
  await db.update(auxDevices).set({ lastSeenAt: new Date() }).where(eq(auxDevices.id, d.id))
    .catch(() => undefined);
  await logEvent(s.id, "comando", d.id, d.name,
    clean.action === "weapon"
      ? `selecionou armamento: ${String(clean.args.weapon)}`
      : `piloto automático: ${JSON.stringify(clean.args)}`);
  return { ok: true as const, id };
}
