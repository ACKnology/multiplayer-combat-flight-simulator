import type { FlightEngine } from "@/sim/engine";

/**
 * Ponte MCP no navegador — DUAS opções, escolha no HANGAR:
 *
 * 1) RELAY NA NUVEM (padrão, sem programa local e sem Tailscale):
 *    o navegador não pode SER o servidor MCP (não escuta conexões),
 *    mas conecta PARA FORA no relay deste site (/api/mcp-relay); o
 *    cliente MCP conecta no mesmo relay (/api/mcp) com o token do
 *    hangar. Comandos/telemetria passam pela fila do backend.
 * 2) PONTE LOCAL / TAILSCALE: servidor MCP fora da página
 *    (sbvs-mcp-bridge.exe / Node no PC, ou Joy via Tailscale) em
 *    127.0.0.1:8790 ou endereço tailnet — só https ou http
 *    loopback/tailnet, nunca URL pública. Latência menor no manche.
 *
 * A habilitação/configuração fica no HANGAR e persiste em
 * localStorage; ?mcp=TOKEN continua aceito por compatibilidade.
 */

export type McpMode = "relay" | "local";

export interface McpConfig {
  enabled: boolean;
  token: string;
  /** relay = nuvem deste site (sem programa local); local = ponte/Tailscale */
  mode: McpMode;
  /** endereço da ponte local, ex.: http://127.0.0.1:8790 (modo local) */
  url: string;
}

export const MCP_DEFAULT_URL = "http://127.0.0.1:8790";
const KEY_ENABLED = "sbvs-mcp-enabled";
const KEY_TOKEN = "sbvs-mcp-token";
const KEY_URL = "sbvs-mcp-url";
const KEY_MODE = "sbvs-mcp-mode";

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
  let mode: McpMode = "relay";
  try {
    const params = new URLSearchParams(location.search);
    const qToken = params.get("mcp");
    const qUrl = params.get("mcpUrl");
    token = qToken ?? localStorage.getItem(KEY_TOKEN) ?? "";
    const rawUrl = qUrl ?? localStorage.getItem(KEY_URL) ?? "";
    url = (rawUrl && normalizeMcpUrl(rawUrl)) || MCP_DEFAULT_URL;
    const flag = localStorage.getItem(KEY_ENABLED);
    enabled = flag === "1" || (flag === null && Boolean(token));
    const savedMode = localStorage.getItem(KEY_MODE);
    // quem já usava a ponte local (token/URL salvos, sem modo gravado)
    // continua nela; usuário novo cai no relay sem programa local.
    mode = savedMode === "local" || savedMode === "relay"
      ? savedMode
      : (token || rawUrl ? "local" : "relay");
    if (qUrl) mode = "local";
    if (qToken || qUrl) {
      enabled = true;
      saveMcpConfig({ enabled, token, url, mode });
    }
  } catch { /* storage/URL inválida: fica desligado no padrão local */ }
  return { enabled, token, url, mode };
}

export function saveMcpConfig(cfg: McpConfig): void {
  try {
    localStorage.setItem(KEY_ENABLED, cfg.enabled ? "1" : "0");
    localStorage.setItem(KEY_TOKEN, cfg.token);
    localStorage.setItem(KEY_URL, cfg.url);
    localStorage.setItem(KEY_MODE, cfg.mode);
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

/** Testa a ponte/relay sem roubar comandos do voo. */
export async function probeMcpBridge(cfg: McpConfig): Promise<McpProbe> {
  if (!cfg.token) return { status: "unreachable" };
  if (cfg.mode === "relay" && cfg.token.length < 16) return { status: "unauthorized" };
  const base = cfg.mode === "relay" ? "" : normalizeMcpUrl(cfg.url);
  if (base === null) return { status: "unreachable" };
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 4000);
    const r = cfg.mode === "relay"
      ? await fetch("/api/mcp-relay", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-sim-token": cfg.token },
          body: JSON.stringify({ op: "health" }),
          signal: ctl.signal,
        })
      : await fetch(`${base}/health`, {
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
  engine.setMcpBridgeActive(true);
  const relay = cfg.mode === "relay";
  const base = relay ? "" : (normalizeMcpUrl(cfg.url) ?? MCP_DEFAULT_URL);
  let stopped = false;
  const headers = { "Content-Type": "application/json", "x-sim-token": cfg.token };
  const loop = async () => {
    while (!stopped) {
      const epochAtPoll = engine.mcpControlEpoch;
      try {
        const r = relay
          ? await fetch("/api/mcp-relay", { method: "POST", headers, body: JSON.stringify({ op: "sim-poll" }) })
          : await fetch(`${base}/poll`, { method: "POST", headers, body: JSON.stringify({ state: engine.mcpState() }) });
        if (!r.ok) throw new Error(`ponte respondeu ${r.status}`);
        const data = (await r.json()) as { commands?: { id: string; action: string; args: Record<string, unknown>; ageMs?: number }[] };
        // se o jogador travou/pausou ou houve spawn DURANTE este poll,
        // o lote inteiro é pendente velho p/ controle (telemetria segue)
        const staleBatch = engine.mcpControlEpoch !== epochAtPoll;
        for (const c of data.commands ?? []) {
          let result: unknown;
          try {
            result = c.action === "__state"
              ? engine.mcpState()
              : engine.mcpControl(c.action, c.args ?? {}, {
                  queuedAtMs: staleBatch ? 0 : Date.now() - Math.max(0, c.ageMs ?? 0),
                });
          }
          catch (e) { result = { ok: false, message: String(e) }; }
          await fetch(relay ? "/api/mcp-relay" : `${base}/ack`, {
            method: "POST", headers,
            body: JSON.stringify(relay ? { op: "sim-ack", id: c.id, result } : { id: c.id, result }),
          }).catch(() => {});
        }
        await new Promise((res) => setTimeout(res, relay ? 400 : 200));
      } catch {
        await new Promise((res) => setTimeout(res, 3000)); // servidor MCP fora do ar: tenta de novo
      }
    }
  };
  void loop();
  return () => { stopped = true; engine.setMcpBridgeActive(false); };
}
