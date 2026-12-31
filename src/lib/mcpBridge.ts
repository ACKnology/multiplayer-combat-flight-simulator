import type { FlightEngine } from "@/sim/engine";

/**
 * Ponte MCP no navegador: conecta o simulador ao servidor MCP
 * (mcp/server.mjs). Padrão local 127.0.0.1:8790; via Tailscale,
 * ?mcpUrl=https://maquina.tailnet.ts.net:8443 (tailscale serve na
 * máquina da Joy) — só https ou http loopback/tailnet. Só liga com
 * token: abra uma vez com ?mcp=SEU_TOKEN (fica salvo).
 */
export function startMcpBridge(engine: FlightEngine): () => void {
  let token = "";
  let base = "http://127.0.0.1:8790";
  try {
    const params = new URLSearchParams(location.search);
    const q = params.get("mcp");
    if (q) { localStorage.setItem("sbvs-mcp-token", q); token = q; }
    else token = localStorage.getItem("sbvs-mcp-token") ?? "";
    // Ponte remota via Tailscale: ?mcpUrl=https://maquina.tailnet.ts.net:8443
    // (tailscale serve) ou http://100.x.y.z:8790 (bind na tailnet).
    // Só aceita https ou http em loopback/tailnet — nada de URL pública.
    const saved = localStorage.getItem("sbvs-mcp-url") ?? "";
    const raw = params.get("mcpUrl") ?? saved;
    if (raw) {
      const u = new URL(raw);
      const host = u.hostname;
      const tailnet = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)
        || host.endsWith(".ts.net");
      const loop = host === "127.0.0.1" || host === "localhost";
      if (u.protocol === "https:" || (u.protocol === "http:" && (loop || tailnet))) {
        base = u.origin;
        if (params.get("mcpUrl")) localStorage.setItem("sbvs-mcp-url", base);
      }
    }
  } catch { /* storage/URL inválida: fica no padrão local */ }
  if (!token) return () => {};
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
