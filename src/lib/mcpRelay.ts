import { createHash, randomUUID } from "node:crypto";
import { and, eq, lt } from "drizzle-orm";
import { db } from "@/db";
import { mcpRelayQueue, mcpRelayRooms } from "@/db/schema";

/**
 * Relay MCP na nuvem — por que ele existe:
 * o navegador não pode SER o servidor MCP (ele não escuta conexões de
 * entrada e nenhum cliente MCP alcança uma aba), mas pode conectar
 * PARA FORA. Então navegador e cliente MCP conectam neste backend
 * (Vercel + Postgres já existentes) e comandos/telemetria passam pela
 * fila. Para o piloto: nenhum programa local, sem Tailscale — só ligar
 * o MCP no hangar e passar o token a quem vai conectar.
 *
 * Segurança: a sala é o SHA-256 do token (o token nunca é gravado);
 * token mínimo de 16 caracteres; quem tem o token tem controle total,
 * inclusive armas — tratar como senha. Fila/presença são efêmeras.
 */

export const MCP_RELAY_MIN_TOKEN = 16;
const PRESENCE_MS = 12_000;
const QUEUE_TTL_MS = 120_000;
const MAX_PAYLOAD_BYTES = 4_000_000;

export function mcpRoomFromToken(token: string): string | null {
  const t = token.trim();
  if (t.length < MCP_RELAY_MIN_TOKEN || t.length > 256) return null;
  return createHash("sha256").update(t).digest("hex");
}

export function tokenFromRequest(req: Request): string {
  const auth = req.headers.get("authorization") ?? "";
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  return (req.headers.get("x-sim-token") ?? "").trim();
}

async function touchRoom(room: string, who: "simulator" | "client"): Promise<void> {
  const now = new Date();
  const set = who === "simulator"
    ? { simulatorSeenAt: now, updatedAt: now }
    : { clientSeenAt: now, updatedAt: now };
  await db.insert(mcpRelayRooms).values({ room, ...set })
    .onConflictDoUpdate({ target: mcpRelayRooms.room, set });
}

export async function relayPresence(room: string): Promise<{ simulatorConnected: boolean; clientConnected: boolean }> {
  const rows = await db.select().from(mcpRelayRooms).where(eq(mcpRelayRooms.room, room)).limit(1);
  const r = rows[0];
  const fresh = (d: Date | null | undefined) => Boolean(d && Date.now() - d.getTime() < PRESENCE_MS);
  return { simulatorConnected: fresh(r?.simulatorSeenAt), clientConnected: fresh(r?.clientSeenAt) };
}

async function cleanup(room: string): Promise<void> {
  if (Math.random() > 0.05) return;
  const cutoff = new Date(Date.now() - QUEUE_TTL_MS);
  await db.delete(mcpRelayQueue)
    .where(and(eq(mcpRelayQueue.room, room), lt(mcpRelayQueue.createdAt, cutoff)))
    .catch(() => undefined);
}

/** Navegador: marca presença e retira os comandos pendentes (claim). */
export async function simulatorPoll(room: string): Promise<{ id: string; action: string; args: Record<string, unknown>; ageMs: number }[]> {
  await touchRoom(room, "simulator");
  void cleanup(room);
  const claimed = await db.delete(mcpRelayQueue)
    .where(and(eq(mcpRelayQueue.room, room), eq(mcpRelayQueue.direction, "cmd")))
    .returning({ id: mcpRelayQueue.id, payload: mcpRelayQueue.payload, createdAt: mcpRelayQueue.createdAt });
  return claimed
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .map((r) => {
      const p = (r.payload ?? {}) as { action?: string; args?: Record<string, unknown> };
      // idade na fila: comando pendente de antes de spawn/input local
      // é descartado no navegador (prioridade absoluta do jogador)
      return { id: r.id, action: String(p.action ?? ""), args: p.args ?? {}, ageMs: Math.max(0, Date.now() - r.createdAt.getTime()) };
    })
    .filter((c) => c.action);
}

/** Navegador: devolve o resultado de um comando (telemetria inclusa). */
export async function simulatorAck(room: string, id: string, result: unknown): Promise<boolean> {
  if (!id || JSON.stringify(result ?? null).length > MAX_PAYLOAD_BYTES) return false;
  await touchRoom(room, "simulator");
  await db.insert(mcpRelayQueue)
    .values({ id, room, direction: "ack", payload: { result: result ?? null } })
    .onConflictDoUpdate({ target: mcpRelayQueue.id, set: { payload: { result: result ?? null }, createdAt: new Date() } });
  return true;
}

/** Cliente MCP: enfileira um comando; recusa se o simulador não está ao vivo. */
export async function clientCommand(
  room: string, action: string, args: Record<string, unknown>, id: string = randomUUID(),
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  await touchRoom(room, "client");
  const presence = await relayPresence(room);
  if (!presence.simulatorConnected) {
    return { ok: false, error: "simulador não conectado: ligue o MCP no hangar (modo relay) e entre no voo" };
  }
  if (JSON.stringify(args ?? {}).length > MAX_PAYLOAD_BYTES) return { ok: false, error: "args grandes demais" };
  await db.insert(mcpRelayQueue)
    .values({ id, room, direction: "cmd", payload: { action, args: args ?? {} } })
    .onConflictDoNothing();
  return { ok: true, id };
}

/** Cliente MCP: retira o ack de um comando, se já chegou. */
export async function clientTakeAck(room: string, id: string): Promise<{ found: boolean; result?: unknown }> {
  const rows = await db.delete(mcpRelayQueue)
    .where(and(eq(mcpRelayQueue.id, id), eq(mcpRelayQueue.room, room), eq(mcpRelayQueue.direction, "ack")))
    .returning({ payload: mcpRelayQueue.payload });
  if (!rows.length) return { found: false };
  return { found: true, result: (rows[0].payload as { result?: unknown })?.result };
}

/** Comando completo com espera do ack (endpoint MCP remoto). */
export async function relayCommand(
  room: string, action: string, args: Record<string, unknown> = {}, timeoutMs = 10_000,
): Promise<unknown> {
  const sent = await clientCommand(room, action, args);
  if (!sent.ok) throw new Error(sent.error);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ack = await clientTakeAck(room, sent.id);
    if (ack.found) return ack.result;
    await new Promise((res) => setTimeout(res, 200));
  }
  // comando expira na fila pelo TTL; não deixar ack órfão para depois
  throw new Error("timeout aguardando o simulador (aba aberta e voo ao vivo?)");
}

export async function relayHealth(room: string, who?: "simulator" | "client") {
  if (who) await touchRoom(room, who);
  return { ok: true, relay: true, ...(await relayPresence(room)) };
}

