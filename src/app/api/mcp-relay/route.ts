import { NextRequest, NextResponse } from "next/server";
import {
  clientCommand, clientTakeAck, mcpRoomFromToken, relayHealth,
  simulatorAck, simulatorPoll, tokenFromRequest,
} from "@/lib/mcpRelay";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Relay MCP (sem programa local): navegador e cliente MCP conectam
 * para fora aqui; comandos/telemetria passam pela fila no Postgres.
 * Autenticação: token do hangar em Authorization: Bearer ou
 * x-sim-token (16+ caracteres; só o SHA-256 vira "sala").
 *
 * ops: health | sim-poll | sim-ack | client-command | client-ack
 */
export async function POST(req: NextRequest) {
  const room = mcpRoomFromToken(tokenFromRequest(req));
  if (!room) {
    return NextResponse.json(
      { error: "token ausente ou curto demais (mínimo 16 caracteres — gere um no hangar)" },
      { status: 401 },
    );
  }
  const body = await req.json().catch(() => null) as Record<string, any> | null;
  if (!body?.op) return NextResponse.json({ error: "op ausente" }, { status: 400 });
  try {
    switch (body.op) {
      case "health":
        return NextResponse.json(await relayHealth(room, body.who === "client" ? "client" : undefined));
      case "sim-poll":
        return NextResponse.json({ commands: await simulatorPoll(room) });
      case "sim-ack": {
        const ok = await simulatorAck(room, String(body.id ?? ""), body.result);
        return NextResponse.json({ ok }, { status: ok ? 200 : 413 });
      }
      case "client-command": {
        const sent = await clientCommand(
          room, String(body.action ?? ""), (body.args ?? {}) as Record<string, unknown>,
          body.id ? String(body.id) : undefined,
        );
        return NextResponse.json(sent, { status: sent.ok ? 200 : 409 });
      }
      case "client-ack":
        return NextResponse.json(await clientTakeAck(room, String(body.id ?? "")));
      default:
        return NextResponse.json({ error: `op desconhecida: ${body.op}` }, { status: 400 });
    }
  } catch (e) {
    return NextResponse.json({ error: String(e instanceof Error ? e.message : e) }, { status: 500 });
  }
}
