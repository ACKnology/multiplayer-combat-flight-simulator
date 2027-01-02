import { NextRequest, NextResponse } from "next/server";
import { listPilotSessions, listSimEvents, listWarehouse } from "@/lib/pilotSessions";

export const dynamic = "force-dynamic";

// Consulta do log de pilotos (janela /pilotos). Inclui IP — é a janela do
// Chris, não vai p/ outros pilotos no jogo. Se PILOT_LOG_TOKEN estiver
// configurado na Vercel, exige ?token= igual; sem ele, aberto como o resto
// do preview. Tabela ainda inexistente = lista vazia, nunca erro 500.
export async function GET(req: NextRequest) {
  const token = process.env.PILOT_LOG_TOKEN;
  if (token && req.nextUrl.searchParams.get("token") !== token) {
    return NextResponse.json({ error: "unauthorized", sessions: [] }, { status: 401 });
  }
  const limit = Number(req.nextUrl.searchParams.get("limit")) || 200;
  try {
    const [sessions, events] = await Promise.all([
      listPilotSessions(limit),
      listSimEvents(Number(req.nextUrl.searchParams.get("events")) || 300,
        req.nextUrl.searchParams.get("kind") ?? undefined,
        req.nextUrl.searchParams.get("callsign") ?? undefined),
    ]);
    const warehouse = await listWarehouse().catch(() => null);
    return NextResponse.json({ sessions, events, warehouse });
  } catch {
    return NextResponse.json({ sessions: [], events: [], pending: true });
  }
}
