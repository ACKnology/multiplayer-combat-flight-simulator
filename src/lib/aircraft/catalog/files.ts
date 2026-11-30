/**
 * Validação de arquivos do catálogo (PRD 03 §11) — sem dependências de Node/DOM,
 * testável em `node --test`. Não executa nada do arquivo importado: apenas lê o
 * cabeçalho binário e o chunk JSON do GLB.
 */

export const MODEL_EXT = ".glb";
export const TEXTURE_EXTS = [".png", ".jpg", ".jpeg", ".webp"] as const;
export const THUMB_EXTS = [".webp", ".png"] as const;

/** Extensões glTF que o loader do SBVS consegue decodificar sem arquivos externos. */
export const SUPPORTED_GLTF_EXTENSIONS = new Set([
  "KHR_materials_pbrSpecularGlossiness", "KHR_materials_unlit", "KHR_materials_emissive_strength",
  "KHR_materials_clearcoat", "KHR_materials_transmission", "KHR_materials_ior", "KHR_materials_specular",
  "KHR_materials_sheen", "KHR_materials_volume", "KHR_materials_iridescence", "KHR_materials_anisotropy",
  "KHR_materials_dispersion", "KHR_materials_variants", "KHR_texture_transform", "KHR_mesh_quantization",
  "KHR_lights_punctual", "EXT_meshopt_compression", "EXT_texture_webp", "EXT_mesh_gpu_instancing",
]);

/**
 * Nome de arquivo seguro: sem diretórios, sem `..`, sem caracteres de controle,
 * minúsculo, ASCII `[a-z0-9._-]`, sem ponto inicial, extensão preservada.
 * Retorna null quando nada utilizável sobra.
 */
export function sanitizeFilename(name: string, maxLen = 96): string | null {
  if (typeof name !== "string") return null;
  let s = name.replace(/\\/g, "/");
  s = s.slice(s.lastIndexOf("/") + 1);
  s = s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  s = s.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
  s = s.replace(/[-.]*\.[-.]*/g, ".").replace(/-+/g, "-").replace(/^[.-]+/, "").replace(/[.-]+$/, "");
  if (!s) return null;
  if (s.length > maxLen) {
    const dot = s.lastIndexOf(".");
    const ext = dot > 0 ? s.slice(dot) : "";
    s = s.slice(0, maxLen - ext.length) + ext;
  }
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/.test(s)) s = `f-${s}`;
  return s;
}

export function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i).toLowerCase() : "";
}

/** Identifica imagens pelos bytes mágicos (nunca pelo Content-Type do cliente). */
export function sniffImage(b: Uint8Array): "png" | "jpeg" | "webp" | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "webp";
  return null;
}

export const IMAGE_MIME: Record<"png" | "jpeg" | "webp", string> = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };

export interface GlbReport {
  ok: boolean;
  errors: string[];
  warnings: string[];
  /** nomes de nós presentes no GLB */
  nodeNames: string[];
  clipNames: string[];
  materialNames: string[];
  meshCount: number;
  extensionsUsed: string[];
  externalImageUris: string[];
  generator: string | null;
}

const MAGIC_GLTF = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

/**
 * Valida estrutura do GLB 2.0: cabeçalho de 12 bytes, comprimento declarado,
 * chunks alinhados a 4 bytes, primeiro chunk JSON válido, BIN opcional.
 * Rejeita buffers externos e data URIs com tipos ativos (html/js/svg…).
 */
export function inspectGlb(bytes: Uint8Array): GlbReport {
  const r: GlbReport = { ok: false, errors: [], warnings: [], nodeNames: [], clipNames: [], materialNames: [], meshCount: 0, extensionsUsed: [], externalImageUris: [], generator: null };
  if (bytes.byteLength < 20) {
    r.errors.push("arquivo pequeno demais para ser GLB");
    return r;
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== MAGIC_GLTF) {
    r.errors.push('assinatura inválida (esperado "glTF" — o arquivo não é GLB binário)');
    return r;
  }
  const version = dv.getUint32(4, true);
  if (version !== 2) {
    r.errors.push(`versão de contêiner GLB ${version} não suportada (somente 2)`);
    return r;
  }
  const declared = dv.getUint32(8, true);
  if (declared !== bytes.byteLength) {
    r.errors.push(`comprimento declarado (${declared}) difere do arquivo (${bytes.byteLength}) — arquivo truncado ou corrompido`);
    return r;
  }
  let off = 12;
  let json: Record<string, unknown> | null = null;
  let binLen = -1;
  let idx = 0;
  while (off < bytes.byteLength) {
    if (off + 8 > bytes.byteLength) {
      r.errors.push("cabeçalho de chunk truncado");
      return r;
    }
    const len = dv.getUint32(off, true);
    const type = dv.getUint32(off + 4, true);
    const start = off + 8;
    if (len % 4 !== 0) r.warnings.push(`chunk ${idx} não alinhado a 4 bytes`);
    if (start + len > bytes.byteLength) {
      r.errors.push(`chunk ${idx} ultrapassa o fim do arquivo`);
      return r;
    }
    if (idx === 0) {
      if (type !== CHUNK_JSON) {
        r.errors.push("o primeiro chunk deve ser JSON");
        return r;
      }
      try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(start, start + len));
        const parsed = JSON.parse(text.replace(/[\u0020]+$/, ""));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("raiz não é objeto");
        json = parsed as Record<string, unknown>;
      } catch (e) {
        r.errors.push(`chunk JSON ilegível: ${e instanceof Error ? e.message : String(e)}`);
        return r;
      }
    } else if (type === CHUNK_BIN) {
      if (binLen >= 0) r.errors.push("mais de um chunk BIN");
      binLen = len;
    } else {
      r.warnings.push(`chunk desconhecido 0x${type.toString(16)} ignorado`);
    }
    off = start + len;
    idx++;
  }
  if (!json) {
    r.errors.push("GLB sem chunk JSON");
    return r;
  }
  const asset = json.asset as { version?: unknown; generator?: unknown } | undefined;
  if (!asset || typeof asset.version !== "string" || !asset.version.startsWith("2.")) r.errors.push("asset.version deve ser 2.x");
  r.generator = typeof asset?.generator === "string" ? asset.generator.slice(0, 120) : null;

  const arr = (k: string) => (Array.isArray(json![k]) ? (json![k] as Record<string, unknown>[]) : []);
  r.nodeNames = arr("nodes").map((n) => (typeof n?.name === "string" ? n.name : "")).filter(Boolean);
  r.clipNames = arr("animations").map((a) => (typeof a?.name === "string" ? a.name : "")).filter(Boolean);
  r.materialNames = arr("materials").map((m) => (typeof m?.name === "string" ? m.name : "")).filter(Boolean);
  r.meshCount = arr("meshes").length;
  if (r.meshCount === 0) r.errors.push("o GLB não contém malhas (meshes)");
  r.extensionsUsed = Array.isArray(json.extensionsUsed) ? (json.extensionsUsed as unknown[]).filter((x): x is string => typeof x === "string") : [];
  const required = Array.isArray(json.extensionsRequired) ? (json.extensionsRequired as unknown[]).filter((x): x is string => typeof x === "string") : [];
  for (const ext of required) {
    if (!SUPPORTED_GLTF_EXTENSIONS.has(ext)) r.errors.push(`extensão obrigatória não suportada pelo loader do SBVS: ${ext}`);
  }
  for (const ext of r.extensionsUsed) {
    if (!SUPPORTED_GLTF_EXTENSIONS.has(ext) && !required.includes(ext)) r.warnings.push(`extensão opcional ignorada: ${ext}`);
  }

  const buffers = arr("buffers");
  buffers.forEach((b, i) => {
    if (typeof b?.uri === "string") {
      if (b.uri.startsWith("data:application/octet-stream;base64,") || b.uri.startsWith("data:application/gltf-buffer;base64,")) return;
      r.errors.push(`buffer ${i} referencia arquivo externo ou URI não permitido — empacote tudo no GLB`);
    } else if (i === 0 && binLen < 0) r.errors.push("buffer 0 sem URI exige chunk BIN");
  });
  if (buffers.length === 0 && binLen >= 0) r.warnings.push("chunk BIN presente sem buffers declarados");
  arr("images").forEach((im, i) => {
    if (typeof im?.uri !== "string") return;
    if (im.uri.startsWith("data:")) {
      if (!/^data:image\/(png|jpeg|webp);base64,/i.test(im.uri)) r.errors.push(`imagem ${i}: data URI com tipo não permitido (somente png/jpeg/webp)`);
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(im.uri) || im.uri.includes("..") || im.uri.startsWith("/")) {
      r.errors.push(`imagem ${i}: URI externo/absoluto não permitido (${im.uri.slice(0, 60)})`);
    } else {
      r.externalImageUris.push(im.uri);
    }
  });
  if (r.externalImageUris.length) r.warnings.push(`${r.externalImageUris.length} textura(s) referenciada(s) por nome — precisam ser enviadas em textures/`);
  r.ok = r.errors.length === 0;
  return r;
}

/** Monta um GLB mínimo válido (usado em testes e no E2E sintético). */
export function buildGlb(json: Record<string, unknown>, bin?: Uint8Array): Uint8Array {
  const enc = new TextEncoder();
  let jsonBytes = enc.encode(JSON.stringify(json));
  const jpad = (4 - (jsonBytes.length % 4)) % 4;
  if (jpad) {
    const p = new Uint8Array(jsonBytes.length + jpad);
    p.set(jsonBytes);
    p.fill(0x20, jsonBytes.length);
    jsonBytes = p;
  }
  let binBytes = bin ?? null;
  if (binBytes) {
    const bpad = (4 - (binBytes.length % 4)) % 4;
    if (bpad) {
      const p = new Uint8Array(binBytes.length + bpad);
      p.set(binBytes);
      binBytes = p;
    }
  }
  const total = 12 + 8 + jsonBytes.length + (binBytes ? 8 + binBytes.length : 0);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, MAGIC_GLTF, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonBytes.length, true);
  dv.setUint32(16, CHUNK_JSON, true);
  out.set(jsonBytes, 20);
  if (binBytes) {
    const o = 20 + jsonBytes.length;
    dv.setUint32(o, binBytes.length, true);
    dv.setUint32(o + 4, CHUNK_BIN, true);
    out.set(binBytes, o + 8);
  }
  return out;
}
