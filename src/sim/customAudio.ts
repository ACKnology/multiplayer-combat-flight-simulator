// Áudio próprio do Chris no Laboratório (02/01/2027): importar
// arquivo, desenhar waveform, marcar início/fim, cortar o loop com
// crossfade assado (emenda inaudível) e associar a canal/evento/
// perfil. O corte vive no IndexedDB (sobrevive a recarregar) e o
// export JSON do laboratório leva o áudio junto em base64 — decisão:
// portabilidade vale mais que JSON pequeno; trecho tem teto de 30 s.
//
// É áudio do próprio Chris, para uso dele: nada sai do navegador.

export type CustomTarget =
  | `engine:${string}:idle` | `engine:${string}:military` | `engine:${string}:ab`
  | `env:${string}` | `event:${string}`;

export interface CustomSampleMeta {
  /** chave = alvo (um corte por alvo; salvar de novo substitui) */
  target: CustomTarget;
  name: string;
  /** trecho no arquivo original (s) */
  startSec: number;
  endSec: number;
  /** crossfade do loop assado no corte (s) */
  crossfadeSec: number;
  /** duração final do loop guardado (s) */
  loopSec: number;
  bytes: number;
  updatedAt: number;
}

export const MAX_IMPORT_BYTES = 50 * 1024 * 1024;
export const MAX_LOOP_SEC = 30;
export const MIN_LOOP_SEC = 0.05;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** saneia seleção início/fim dentro da duração, com mínimo audível */
export function clampSelection(start: number, end: number, duration: number): { start: number; end: number } {
  const dur = Math.max(0, duration);
  let s = clamp(Number.isFinite(start) ? start : 0, 0, dur);
  let e = clamp(Number.isFinite(end) ? end : dur, 0, dur);
  if (e - s < MIN_LOOP_SEC) {
    e = Math.min(dur, s + MIN_LOOP_SEC);
    s = Math.max(0, e - MIN_LOOP_SEC);
  }
  if (e - s > MAX_LOOP_SEC) e = s + MAX_LOOP_SEC;
  return { start: s, end: e };
}

/** picos min/max por coluna p/ desenhar a waveform */
export function waveformPeaks(channels: Float32Array[], columns: number): { min: number; max: number }[] {
  const cols = Math.max(1, Math.floor(columns));
  const len = channels[0]?.length ?? 0;
  const out: { min: number; max: number }[] = [];
  for (let c = 0; c < cols; c++) {
    const a = Math.floor((c / cols) * len);
    const b = Math.max(a + 1, Math.floor(((c + 1) / cols) * len));
    let min = 0, max = 0;
    for (const ch of channels) {
      for (let i = a; i < Math.min(b, ch.length); i++) {
        if (ch[i] < min) min = ch[i];
        if (ch[i] > max) max = ch[i];
      }
    }
    out.push({ min, max });
  }
  return out;
}

/**
 * Corta [start,end) e assa o crossfade do loop: os últimos `fade`
 * segundos misturam (equal-power) sobre os primeiros e somem do fim —
 * o loop resultante emenda sem clique em qualquer player.
 */
export function renderLoopChannels(
  channels: Float32Array[], sampleRate: number,
  startSec: number, endSec: number, crossfadeSec: number,
): Float32Array[] {
  const sel = clampSelection(startSec, endSec, (channels[0]?.length ?? 0) / sampleRate);
  const a = Math.floor(sel.start * sampleRate);
  const b = Math.floor(sel.end * sampleRate);
  const segLen = Math.max(1, b - a);
  const fade = Math.min(
    Math.floor(clamp(crossfadeSec, 0, 2) * sampleRate),
    Math.floor(segLen / 2),
  );
  const outLen = Math.max(1, segLen - fade);
  return channels.slice(0, 2).map((ch) => {
    const out = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) out[i] = ch[a + i] ?? 0;
    for (let i = 0; i < fade; i++) {
      const t = fade <= 1 ? 1 : i / (fade - 1);
      const tail = ch[a + outLen + i] ?? 0;
      out[i] = out[i] * Math.sin(t * Math.PI / 2) + tail * Math.cos(t * Math.PI / 2);
    }
    return out;
  });
}

/** WAV PCM 16-bit intercalado (formato que decodeAudioData sempre lê) */
export function encodeWav(channels: Float32Array[], sampleRate: number): ArrayBuffer {
  const nCh = Math.max(1, Math.min(2, channels.length));
  const frames = channels[0]?.length ?? 0;
  const buf = new ArrayBuffer(44 + frames * nCh * 2);
  const v = new DataView(buf);
  const str = (off: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + frames * nCh * 2, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, nCh, true); v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * nCh * 2, true); v.setUint16(32, nCh * 2, true);
  v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, frames * nCh * 2, true);
  let off = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < nCh; c++) {
      const s = clamp(channels[c]?.[i] ?? 0, -1, 1);
      v.setInt16(off, Math.round(s * 32767), true);
      off += 2;
    }
  }
  return buf;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CH));
  }
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ---- IndexedDB: um corte por alvo --------------------------------

const DB_NAME = "sbvs-audio-lab";
const STORE = "custom-samples";

interface StoredSample { target: CustomTarget; meta: CustomSampleMeta; blob: Blob }

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE, { keyPath: "target" }); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally { db.close(); }
}

export async function saveCustomSample(meta: CustomSampleMeta, wav: ArrayBuffer): Promise<void> {
  const rec: StoredSample = { target: meta.target, meta, blob: new Blob([wav], { type: "audio/wav" }) };
  await tx("readwrite", (s) => s.put(rec));
  window.dispatchEvent(new Event("sbvs-audio-lab-changed"));
}

export async function deleteCustomSample(target: CustomTarget): Promise<void> {
  await tx("readwrite", (s) => s.delete(target));
  window.dispatchEvent(new Event("sbvs-audio-lab-changed"));
}

export async function listCustomSamples(): Promise<{ meta: CustomSampleMeta; blob: Blob }[]> {
  try {
    const all = await tx<StoredSample[]>("readonly", (s) => s.getAll() as IDBRequest<StoredSample[]>);
    return all.map((r) => ({ meta: r.meta, blob: r.blob }))
      .sort((a, b) => a.meta.target.localeCompare(b.meta.target));
  } catch { return []; }
}

/** export: metas + WAV em base64 (o JSON leva o áudio junto) */
export async function exportCustomSamples(): Promise<unknown[]> {
  const list = await listCustomSamples();
  const out: unknown[] = [];
  for (const { meta, blob } of list) {
    out.push({ ...meta, wavBase64: bytesToBase64(new Uint8Array(await blob.arrayBuffer())) });
  }
  return out;
}

/** import: restaura cortes vindos do export (ignora entrada inválida) */
export async function importCustomSamples(raw: unknown): Promise<number> {
  if (!Array.isArray(raw)) return 0;
  let n = 0;
  for (const item of raw) {
    const r = item as Partial<CustomSampleMeta> & { wavBase64?: string };
    if (!r || typeof r.target !== "string" || typeof r.wavBase64 !== "string") continue;
    try {
      const bytes = base64ToBytes(r.wavBase64);
      if (bytes.length === 0 || bytes.length > MAX_IMPORT_BYTES) continue;
      const meta: CustomSampleMeta = {
        target: r.target as CustomTarget,
        name: typeof r.name === "string" ? r.name : "importado",
        startSec: r.startSec ?? 0, endSec: r.endSec ?? 0,
        crossfadeSec: r.crossfadeSec ?? 0, loopSec: r.loopSec ?? 0,
        bytes: bytes.length, updatedAt: Date.now(),
      };
      await saveCustomSample(meta, bytes.buffer as ArrayBuffer);
      n++;
    } catch { /* entrada inválida não derruba o resto */ }
  }
  return n;
}

// ---- Histórico no banco (por aeronave/canal, espírito Inspector) --

export interface AudioVersionEntry {
  id: number;
  aircraftId: string;
  channel: string;
  name: string;
  meta: Record<string, unknown>;
  bytes: number;
  active: boolean;
  restoredFrom: number | null;
  createdAt: string;
  wavBase64?: string;
}

/** alvo local (perfil) -> canal do histórico (aeronave) e vice-versa */
export function channelKeyForTarget(target: CustomTarget): string {
  const [kind, , regime] = target.split(":");
  return kind === "engine" ? `engine-${regime}` : target;
}
export function targetForChannelKey(channel: string, profile: string): CustomTarget | null {
  if (channel.startsWith("engine-")) return `engine:${profile}:${channel.slice(7)}` as CustomTarget;
  if (channel.startsWith("env:") || channel.startsWith("event:")) return channel as CustomTarget;
  return null;
}

async function audioApi(path: string, init?: RequestInit, token = ""): Promise<unknown> {
  const r = await fetch(path, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(token ? { "x-aircraft-admin-token": token } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const data = (await r.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
  if (!r.ok || !data?.ok) throw new Error(data?.error ?? `HTTP ${r.status}`);
  return data;
}

export async function listAudioVersions(aircraftId: string): Promise<AudioVersionEntry[]> {
  const d = await audioApi(`/api/audio-samples?aircraftId=${encodeURIComponent(aircraftId)}`) as { entries: AudioVersionEntry[] };
  return d.entries;
}

/** sons ativos da aeronave no banco (p/ voo); falha = lista vazia */
export async function activeAudioVersions(aircraftId: string): Promise<AudioVersionEntry[]> {
  try {
    const d = await audioApi(`/api/audio-samples?aircraftId=${encodeURIComponent(aircraftId)}&active=1`) as { entries: AudioVersionEntry[] };
    return d.entries;
  } catch { return []; }
}

export async function saveAudioVersion(
  aircraftId: string, channel: string, name: string,
  meta: Record<string, unknown>, wav: ArrayBuffer, token: string,
): Promise<AudioVersionEntry> {
  const d = await audioApi("/api/audio-samples", {
    method: "POST",
    body: JSON.stringify({
      aircraftId, channel, name, meta,
      wavBase64: bytesToBase64(new Uint8Array(wav)),
    }),
  }, token) as { entry: AudioVersionEntry };
  window.dispatchEvent(new Event("sbvs-audio-lab-changed"));
  return d.entry;
}

/** reativar = nova versão ativa copiada da antiga (histórico intacto) */
export async function restoreAudioVersion(id: number, token: string): Promise<AudioVersionEntry> {
  const d = await audioApi("/api/audio-samples", {
    method: "POST", body: JSON.stringify({ action: "restore", id }),
  }, token) as { entry: AudioVersionEntry };
  window.dispatchEvent(new Event("sbvs-audio-lab-changed"));
  return d.entry;
}

export async function deleteAudioVersion(id: number, token: string): Promise<void> {
  await audioApi(`/api/audio-samples?id=${id}`, { method: "DELETE" }, token);
  window.dispatchEvent(new Event("sbvs-audio-lab-changed"));
}
