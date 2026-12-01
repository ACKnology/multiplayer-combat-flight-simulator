/**
 * Driver S3-compatível OPCIONAL (AWS S3, Cloudflare R2, MinIO…), habilitado
 * SOMENTE quando AIRCRAFT_STORAGE_DRIVER=s3 e as variáveis AIRCRAFT_S3_* estão
 * definidas. Nenhuma credencial é presumida. Implementado com `fetch` + AWS
 * Signature V4 (node:crypto) — sem dependências novas.
 *
 * Limitação honesta: validado por vetor de teste oficial de assinatura SigV4;
 * não foi executado contra um bucket real neste ambiente.
 */
import { createHash, createHmac } from "node:crypto";
import type { ObjectInfo, RangeRead, StorageDriver, StoredObject } from "./types";
import { StorageUnavailableError } from "./types";

export interface S3Config {
  endpoint: string; // ex.: https://s3.us-east-1.amazonaws.com  |  https://<conta>.r2.cloudflarestorage.com
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** prefixo opcional dentro do bucket */
  prefix?: string;
  /** true (padrão) = https://endpoint/bucket/key ; false = https://bucket.endpoint/key */
  pathStyle?: boolean;
}

const sha256hex = (d: string | Uint8Array) => createHash("sha256").update(d).digest("hex");
const hmac = (k: Buffer | string, d: string) => createHmac("sha256", k).update(d).digest();

/** RFC 3986 (S3): codifica tudo exceto A-Z a-z 0-9 - _ . ~ (e "/" em caminhos). */
export function uriEncode(s: string, keepSlash: boolean): string {
  let out = "";
  for (const ch of Buffer.from(s, "utf8")) {
    const c = String.fromCharCode(ch);
    if (/[A-Za-z0-9\-_.~]/.test(c) || (keepSlash && c === "/")) out += c;
    else out += `%${ch.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

export interface SignInput {
  method: string;
  url: URL;
  headers: Record<string, string>; // devem incluir host, x-amz-date e x-amz-content-sha256
  payloadHash: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  service?: string;
}

/** Assinatura AWS SigV4 pura (testável com os vetores oficiais). */
export function signV4(i: SignInput): { authorization: string; signature: string; canonicalRequest: string } {
  const service = i.service ?? "s3";
  const amzDate = i.headers["x-amz-date"];
  const date = amzDate.slice(0, 8);
  const hdrs = Object.entries(i.headers)
    .map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, " ")] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const canonicalHeaders = hdrs.map(([k, v]) => `${k}:${v}\n`).join("");
  const signedHeaders = hdrs.map(([k]) => k).join(";");
  const q = [...i.url.searchParams.entries()]
    .map(([k, v]) => [uriEncode(k, false), uriEncode(v, false)] as const)
    .sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const path = uriEncode(decodeURIComponent(i.url.pathname), true) || "/";
  const canonicalRequest = [i.method, path, q, canonicalHeaders, signedHeaders, i.payloadHash].join("\n");
  const scope = `${date}/${i.region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256hex(canonicalRequest)].join("\n");
  const kDate = hmac(`AWS4${i.secretAccessKey}`, date);
  const kRegion = hmac(kDate, i.region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");
  return {
    signature,
    canonicalRequest,
    authorization: `AWS4-HMAC-SHA256 Credential=${i.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

export class S3Storage implements StorageDriver {
  readonly name = "s3";
  readonly persistent = true;
  constructor(private c: S3Config, private fetchImpl: typeof fetch = fetch) {}

  private url(key: string, query?: Record<string, string>) {
    const base = new URL(this.c.endpoint);
    const full = `${this.c.prefix ? `${this.c.prefix.replace(/\/+$/, "")}/` : ""}${key}`;
    let u: URL;
    if (this.c.pathStyle === false) u = new URL(`${base.protocol}//${this.c.bucket}.${base.host}/${uriEncode(full, true)}`);
    else u = new URL(`${base.protocol}//${base.host}${base.pathname.replace(/\/+$/, "")}/${this.c.bucket}/${uriEncode(full, true)}`);
    if (query) for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
    return u;
  }

  private async req(method: string, url: URL, body?: Uint8Array, extra: Record<string, string> = {}) {
    const amzDate = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const payloadHash = body ? sha256hex(body) : sha256hex("");
    const headers: Record<string, string> = { host: url.host, "x-amz-date": amzDate, "x-amz-content-sha256": payloadHash, ...extra };
    const { authorization } = signV4({ method, url, headers, payloadHash, accessKeyId: this.c.accessKeyId, secretAccessKey: this.c.secretAccessKey, region: this.c.region });
    const sendHeaders: Record<string, string> = { ...headers, authorization };
    delete sendHeaders.host;
    try {
      return await this.fetchImpl(url, { method, headers: sendHeaders, body: body ? Buffer.from(body) : undefined, signal: AbortSignal.timeout(60_000) });
    } catch (e) {
      throw new StorageUnavailableError(`S3: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async put(key: string, data: Uint8Array, contentType: string, sha256: string | null = null) {
    const extra: Record<string, string> = { "content-type": contentType };
    if (sha256) extra["x-amz-meta-sha256"] = sha256;
    const r = await this.req("PUT", this.url(key), data, extra);
    if (!r.ok) throw new StorageUnavailableError(`S3 PUT ${r.status}`);
  }
  async get(key: string): Promise<StoredObject | null> {
    const r = await this.req("GET", this.url(key));
    if (r.status === 404) return null;
    if (!r.ok) throw new StorageUnavailableError(`S3 GET ${r.status}`);
    const data = new Uint8Array(await r.arrayBuffer());
    return { key, data, contentType: r.headers.get("content-type") ?? "application/octet-stream", size: data.byteLength, sha256: r.headers.get("x-amz-meta-sha256") };
  }
  async getRange(key: string, start: number, end: number): Promise<RangeRead | null> {
    const info = await this.head(key);
    if (!info) return null;
    const s = Math.max(0, Math.min(start, info.size));
    const e = Math.max(s, Math.min(end, info.size));
    if (e === s) return { data: new Uint8Array(0), size: info.size, contentType: info.contentType, sha256: info.sha256 };
    const r = await this.req("GET", this.url(key), undefined, { range: `bytes=${s}-${e - 1}` });
    if (r.status === 404) return null;
    if (!r.ok) throw new StorageUnavailableError(`S3 GET(range) ${r.status}`);
    let data = new Uint8Array(await r.arrayBuffer());
    if (r.status === 200) data = data.slice(s, e); // servidor ignorou Range
    return { data, size: info.size, contentType: info.contentType, sha256: info.sha256 };
  }
  async head(key: string): Promise<ObjectInfo | null> {
    const r = await this.req("HEAD", this.url(key));
    if (r.status === 404) return null;
    if (!r.ok) throw new StorageUnavailableError(`S3 HEAD ${r.status}`);
    return { key, contentType: r.headers.get("content-type") ?? "application/octet-stream", size: Number(r.headers.get("content-length") ?? 0), sha256: r.headers.get("x-amz-meta-sha256") };
  }
  async delete(key: string) {
    const r = await this.req("DELETE", this.url(key));
    if (!r.ok && r.status !== 404) throw new StorageUnavailableError(`S3 DELETE ${r.status}`);
  }
  async list(prefix: string) {
    const full = `${this.c.prefix ? `${this.c.prefix.replace(/\/+$/, "")}/` : ""}${prefix}`;
    const out: string[] = [];
    let token: string | null = null;
    do {
      const q: Record<string, string> = { "list-type": "2", prefix: full };
      if (token) q["continuation-token"] = token;
      const u = this.url("", q);
      u.pathname = u.pathname.replace(/\/$/, "");
      const r = await this.req("GET", u);
      if (!r.ok) throw new StorageUnavailableError(`S3 LIST ${r.status}`);
      const xml = await r.text();
      for (const m of xml.matchAll(/<Key>([^<]+)<\/Key>/g)) {
        const k = m[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
        out.push(this.c.prefix ? k.slice(full.length - prefix.length) : k);
      }
      token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? (xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/)?.[1] ?? null) : null;
    } while (token);
    return out.sort();
  }
  async health() {
    try {
      await this.list("aircraft/__health__");
      return { ok: true };
    } catch (e) {
      return { ok: false, detail: e instanceof Error ? e.message : String(e) };
    }
  }
}
