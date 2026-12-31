import { NextRequest, NextResponse } from "next/server";
import { mcpRoomFromToken, relayCommand, tokenFromRequest } from "@/lib/mcpRelay";
import { MCP_PROMPTS, MCP_RESOURCES, MCP_TOOLS, mcpResourceFromState } from "@/lib/mcpRelayTools";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * MCP remoto (Streamable HTTP, JSON-RPC): o cliente MCP conecta direto
 * aqui com o token do hangar (Authorization: Bearer <token>) — sem
 * programa local no PC do piloto e sem Tailscale. O navegador, ligado
 * no hangar em modo relay, recebe os comandos via /api/mcp-relay e
 * devolve telemetria/resultados pela mesma fila.
 *
 * Limites honestos: latência de ida e volta ~0,5–1,5 s (fila + polling
 * do navegador) — ótimo p/ piloto automático/ATC, manche direto fica
 * lento; a aba precisa estar aberta e no voo; token = controle total.
 */
export async function POST(req: NextRequest) {
  const room = mcpRoomFromToken(tokenFromRequest(req));
  if (!room) {
    return NextResponse.json(
      { jsonrpc: "2.0", id: null, error: { code: -32001, message: "token ausente ou curto demais (mínimo 16 caracteres — gere um no hangar e use Authorization: Bearer <token>)" } },
      { status: 401 },
    );
  }
  const m = await req.json().catch(() => null) as Record<string, any> | null;
  if (!m?.method) return NextResponse.json({ error: "JSON-RPC inválido" }, { status: 400 });
  const reply = (result: unknown) => NextResponse.json({ jsonrpc: "2.0", id: m.id, result });
  const fail = (code: number, message: string) =>
    NextResponse.json({ jsonrpc: "2.0", id: m.id, error: { code, message } });
  try {
    switch (m.method) {
      case "initialize":
        return reply({
          protocolVersion: m.params?.protocolVersion || "2025-03-26",
          capabilities: { tools: {}, resources: {}, prompts: {} },
          serverInfo: { name: "simulador-voo-mcp-relay", version: "1.0.0" },
        });
      case "tools/list":
        return reply({ tools: MCP_TOOLS.map((t) => ({
          name: t.name, description: t.description,
          inputSchema: { type: "object", properties: t.properties },
        })) });
      case "tools/call": {
        const tool = MCP_TOOLS.find((t) => t.name === m.params?.name);
        if (!tool) return fail(-32602, `ferramenta desconhecida: ${m.params?.name}`);
        const args = (m.params?.arguments ?? {}) as Record<string, unknown>;
        let out: unknown = { ok: true };
        for (const c of tool.commands(args)) {
          const result = await relayCommand(room, c.action, c.args);
          out = tool.fromState && c.action === "__state"
            ? tool.fromState(result as Record<string, any>)
            : result;
        }
        return reply({ content: [{ type: "text", text: JSON.stringify(out, null, 1) }] });
      }
      case "resources/list":
        return reply({ resources: MCP_RESOURCES.map(([uri, name]) => ({ uri, name, mimeType: "application/json" })) });
      case "resources/read": {
        const state = await relayCommand(room, "__state") as Record<string, any>;
        return reply({ contents: [{
          uri: m.params.uri, mimeType: "application/json",
          text: JSON.stringify(mcpResourceFromState(m.params.uri, state), null, 1),
        }] });
      }
      case "prompts/list":
        return reply({ prompts: MCP_PROMPTS.map(([name, description]) => ({ name, description })) });
      case "prompts/get": {
        const p = MCP_PROMPTS.find(([n]) => n === m.params?.name);
        return reply({ messages: [{ role: "user", content: { type: "text", text: p ? p[1] : "" } }] });
      }
      case "ping":
        return reply({});
      default:
        if (m.id === undefined || String(m.method).startsWith("notifications/")) {
          return new NextResponse(null, { status: 202 });
        }
        return fail(-32601, `método não suportado: ${m.method}`);
    }
  } catch (e) {
    return fail(-32000, String(e instanceof Error ? e.message : e));
  }
}

export async function GET() {
  return NextResponse.json({
    name: "simulador-voo-mcp-relay",
    transport: "streamable-http (POST JSON-RPC)",
    auth: "Authorization: Bearer <token do hangar, 16+ caracteres>",
    note: "Ligue o MCP no hangar em modo relay e entre no voo; sem programa local e sem Tailscale.",
  });
}
