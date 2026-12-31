import type { FlightEngine } from "@/sim/engine";

/**
 * Ponte MCP no navegador: conecta o simulador ao servidor MCP local
 * (mcp/server.mjs, 127.0.0.1:8790). Só liga com token: abra o simulador
 * uma vez com ?mcp=SEU_TOKEN (fica salvo) — sem token, nada conecta.
 * Segurança: servidor local + token; nenhum site aleatório controla o voo.
 */
export function startMcpBridge(engine: FlightEngine): () => void {
  let token = "";
  try {
    const q = new URLSearchParams(location.search).get("mcp");
    if (q) { localStorage.setItem("sbvs-mcp-token", q); token = q; }
    else token = localStorage.getItem("sbvs-mcp-token") ?? "";
  } catch { /* storage bloqueado */ }
  if (!token) return () => {};
  const base = "http://127.0.0.1:8790";
  let stopped = false;
  const headers = { "Content-Type": "application/json", "x-sim-token": token };
  const loop = async () => {
    while (!stopped) {
      try {
        const r = await fetch(`${base}/poll`, { method: "POST", headers, body: JSON.stringify({ state: engine.mcpState() }) });
        const data = (await r.json()) as { commands?: { id: string; action: string; args: Record<string, unknown> }[] };
        for (const c of data.commands ?? []) {
          let result: unknown;
          try { result = c.action === "__state" ? engine.mcpState() : engine.mcpControl(c.action, c.args ?? {}); }
          catch (e) { result = { ok: false, message: String(e) }; }
          await fetch(`${base}/ack`, { method: "POST", headers, body: JSON.stringify({ id: c.id, result }) }).catch(() => {});
        }
        await new Promise((res) => setTimeout(res, 200));
      } catch {
        await new Promise((res) => setTimeout(res, 3000)); // servidor MCP fora do ar: tenta de novo
      }
    }
  };
  void loop();
  return () => { stopped = true; };
}
