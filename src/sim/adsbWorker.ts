// Carregamento paralelo do ADS-B (Chris, 02/01/2027): o fetch, o
// parse do JSON (~900 aeronaves) e a ordenação por distância rodam
// numa Web Worker, fora da thread da janela — a lista próxima e a
// manipulação das janelas não esperam o conjunto de 500 km ser
// baixado/parseado/ordenado. A thread principal só ingere (modelos
// perto, contato só-dado longe), que é trabalho de cena.
//
// Worker inline via Blob: sem arquivo separado nem configuração de
// build; se o navegador/CSP bloquear, o chamador cai p/ o fetch na
// thread principal (mesmo comportamento de antes, sem quebrar nada).

export interface AdsbFetchRequest {
  /** URL absoluta de /api/adsb já montada pelo chamador */
  url: string;
  /** posição do jogador p/ ordenar por distância na worker */
  playerLat: number;
  playerLon: number;
}

export interface AdsbFetchResult {
  ok: boolean;
  status: number;
  /** payload já parseado, com aircraft ordenado por distância */
  payload: unknown;
}

const WORKER_SRC = `
self.onmessage = async (e) => {
  const { id, url, playerLat, playerLon } = e.data;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) { self.postMessage({ id, ok: false, status: r.status, payload: null }); return; }
    const j = await r.json();
    if (j && Array.isArray(j.aircraft)) {
      const kx = Math.cos((playerLat * Math.PI) / 180);
      j.aircraft.sort((a, b) =>
        ((a.lat - playerLat) ** 2 + ((a.lon - playerLon) * kx) ** 2) -
        ((b.lat - playerLat) ** 2 + ((b.lon - playerLon) * kx) ** 2));
    }
    self.postMessage({ id, ok: true, status: r.status, payload: j });
  } catch (err) {
    self.postMessage({ id, ok: false, status: 0, payload: null });
  }
};
`;

/** Ordenação pura (mesma conta da worker) p/ o caminho de fallback. */
export function sortByDistance<T extends { lat: number; lon: number }>(
  list: T[], playerLat: number, playerLon: number,
): T[] {
  const kx = Math.cos((playerLat * Math.PI) / 180);
  return [...list].sort((a, b) =>
    ((a.lat - playerLat) ** 2 + ((a.lon - playerLon) * kx) ** 2) -
    ((b.lat - playerLat) ** 2 + ((b.lon - playerLon) * kx) ** 2));
}

export class AdsbFetchWorker {
  private worker: Worker | null = null;
  private seq = 0;
  private pending = new Map<number, (r: AdsbFetchResult | null) => void>();
  private broken = false;

  private ensure(): Worker | null {
    if (this.broken || typeof window === "undefined" || typeof Worker === "undefined") return null;
    if (this.worker) return this.worker;
    try {
      const url = URL.createObjectURL(new Blob([WORKER_SRC], { type: "text/javascript" }));
      const w = new Worker(url);
      URL.revokeObjectURL(url);
      w.onmessage = (e: MessageEvent) => {
        const { id, ok, status, payload } = e.data as { id: number } & AdsbFetchResult;
        const resolve = this.pending.get(id);
        if (resolve) {
          this.pending.delete(id);
          resolve({ ok, status, payload });
        }
      };
      w.onerror = () => {
        // worker quebrou: marca e resolve tudo como null (fallback)
        this.broken = true;
        for (const resolve of this.pending.values()) resolve(null);
        this.pending.clear();
        try { w.terminate(); } catch { /* noop */ }
        this.worker = null;
      };
      this.worker = w;
      return w;
    } catch {
      this.broken = true;
      return null;
    }
  }

  /**
   * Busca na worker. Retorna null quando a worker não está disponível
   * (chamador faz o fetch na thread principal); resultado ok:false é
   * resposta de verdade da rede (status HTTP ou falha), sem fallback
   * duplicado p/ não gastar rate limit da fonte duas vezes.
   */
  fetch(req: AdsbFetchRequest): Promise<AdsbFetchResult | null> {
    const w = this.ensure();
    if (!w) return Promise.resolve(null);
    const id = ++this.seq;
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        // worker travada: desiste dela p/ sempre e cai p/ o fallback
        if (this.pending.delete(id)) {
          this.broken = true;
          try { this.worker?.terminate(); } catch { /* noop */ }
          this.worker = null;
          resolve(null);
        }
      }, 20000);
      this.pending.set(id, (r) => {
        window.clearTimeout(timer);
        resolve(r);
      });
      try {
        w.postMessage({ id, ...req });
      } catch {
        this.pending.delete(id);
        window.clearTimeout(timer);
        resolve(null);
      }
    });
  }

  dispose() {
    for (const resolve of this.pending.values()) resolve(null);
    this.pending.clear();
    try { this.worker?.terminate(); } catch { /* noop */ }
    this.worker = null;
  }
}
