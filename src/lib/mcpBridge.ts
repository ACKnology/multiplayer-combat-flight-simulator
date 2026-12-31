import type { FlightEngine } from "@/sim/engine";

/**
 * Ponte MCP no navegador: conecta o simulador ao servidor MCP
 * (mcp/server.mjs ou sbvs-mcp-bridge.exe). A habilitação e a
 * configuração ficam no HANGAR (ligar/desligar, token, endereço da
 * ponte, status) e persistem em localStorage — não precisa mais abrir
 * com ?mcp=TOKEN (a URL continua aceita por compatibilidade e grava a
 * mesma configuração). A página não inicia o servidor local sozinha:
 * quem roda a ponte é o Chris (executável/Node) ou a Joy via Tailscale.
 * Padrão local 127.0.0.1:8790; via Tailscale, endereço
 * https://maquina.tailnet.ts.net:8443 (tailscale serve) ou
 * http://100.x.y.z:8790 (bind na tailnet) — só https ou http
 * loopback/tailnet, nunca URL pública.
 */

export interface McpConfig {
  enabled: boolean;
  token: string;
  /** endereço da ponte, ex.: http://127.0.0.1:8790 */
  url: string;
}

export const MCP_DEFAULT_URL = "http://127.0.0.1:8790";
const KEY_ENABLED = "sbvs-mcp-enabled";
const KEY_TOKEN = "sbvs-mcp-token";
const KEY_URL = "sbvs-mcp-url";

/** Só https ou http em loopback/tailnet — nada de URL pública. */
export function normalizeMcpUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    const host = u.hostname;
    const tailnet = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)
      || host.endsWith(".ts.net");
    const loop = host === "127.0.0.1" || host === "localhost";
    if (u.protocol === "https:" || (u.protocol === "http:" && (loop || tailnet))) return u.origin;
    return null;
  } catch {
    return null;
  }
}

/**
 * Lê a configuração salva. Compatibilidade: ?mcp=TOKEN / ?mcpUrl=URL na
 * abertura gravam token/endereço e ligam o MCP (comportamento antigo);
 * token salvo sem a chave de ligado/desligado (usuário antigo) conta
 * como ligado.
 */
export function loadMcpConfig(): McpConfig {
  let enabled = false;
  let token = "";
  let url = MCP_DEFAULT_URL;
  try {
    const params = new URLSearchParams(location.search);
    const qToken = params.get("mcp");
    const qUrl = params.get("mcpUrl");
    token = qToken ?? localStorage.getItem(KEY_TOKEN) ?? "";
    const rawUrl = qUrl ?? localStorage.getItem(KEY_URL) ?? "";
    url = (rawUrl && normalizeMcpUrl(rawUrl)) || MCP_DEFAULT_URL;
    const flag = localStorage.getItem(KEY_ENABLED);
    enabled = flag === "1" || (flag === null && Boolean(token));
    if (qToken || qUrl) {
      enabled = true;
      saveMcpConfig({ enabled, token, url });
    }
  } catch { /* storage/URL inválida: fica desligado no padrão local */ }
  return { enabled, token, url };
}

export function saveMcpConfig(cfg: McpConfig): void {
  try {
    localStorage.setItem(KEY_ENABLED, cfg.enabled ? "1" : "0");
    localStorage.setItem(KEY_TOKEN, cfg.token);
    localStorage.setItem(KEY_URL, cfg.url);
  } catch { /* storage bloqueado */ }
}

/** Token forte p/ o botão GERAR do hangar (24 hex = 96 bits). */
export function generateMcpToken(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type McpProbe =
  | { status: "connected"; simulatorConnected: boolean }
  | { status: "unauthorized" }
  | { status: "unreachable" };

/** Testa a ponte (GET /health com token) sem roubar comandos do voo. */
export async function probeMcpBridge(cfg: McpConfig): Promise<McpProbe> {
  const base = normalizeMcpUrl(cfg.url);
  if (!base || !cfg.token) return { status: "unreachable" };
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 4000);
    const r = await fetch(`${base}/health`, {
      headers: { "x-sim-token": cfg.token },
      signal: ctl.signal,
    });
    clearTimeout(timer);
    if (r.status === 401) return { status: "unauthorized" };
    if (!r.ok) return { status: "unreachable" };
    const data = (await r.json().catch(() => ({}))) as { simulatorConnected?: boolean };
    return { status: "connected", simulatorConnected: Boolean(data.simulatorConnected) };
  } catch {
    return { status: "unreachable" };
  }
}

export function startMcpBridge(engine: FlightEngine): () => void {
  const cfg = loadMcpConfig();
  if (!cfg.enabled || !cfg.token) return () => {};
  const base = normalizeMcpUrl(cfg.url) ?? MCP_DEFAULT_URL;
  let stopped = false;
  const headers = { "Content-Type": "application/json", "x-sim-token": cfg.token };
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
