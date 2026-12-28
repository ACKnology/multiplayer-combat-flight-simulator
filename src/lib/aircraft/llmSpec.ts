/**
 * EXPORTAR/IMPORTAR DADOS PARA LLM (formulário de aeronave nova do Inspector).
 *
 * Exporta um JSON legível com instruções embutidas + os valores atuais do
 * formulário, para o usuário colar numa LLM qualquer e pedir os dados reais
 * da aeronave. Importa a resposta (arquivo ou texto colado) validando campo a
 * campo: um campo ruim é ignorado com aviso, sem invalidar o resto. Importar
 * só preenche o formulário p/ revisão — nunca salva no catálogo.
 *
 * Módulo puro (sem DOM), testável. Campos cobertos = campos do formulário
 * custom; campos extras já existentes (cd0, cm, colors, cockpit,
 * turnCoupling…) não são exportados nem apagados na importação.
 */
import type { CustomAircraftParams } from "../../sim/aircraft";

export const LLM_SPEC_SCHEMA = "sbvs.aircraft-llm-spec";

type NumField = { key: string; label: string; unit: string; min: number; max: number; int?: boolean };
type StrField = { key: string; label: string; maxLen: number };

const STR_FIELDS: StrField[] = [
  { key: "name", label: "nome", maxLen: 80 },
  { key: "short", label: "modelo (curto)", maxLen: 24 },
  { key: "role", label: "função", maxLen: 60 },
  { key: "nation", label: "nação", maxLen: 60 },
  { key: "desc", label: "descrição", maxLen: 600 },
];

const NUM_FIELDS: NumField[] = [
  { key: "fuelKg", label: "tanque", unit: "kg de combustível", min: 0, max: 200000 },
  { key: "hp", label: "armadura/integridade", unit: "hp (pontos do jogo, 1–5000)", min: 1, max: 5000 },
  { key: "gLimit", label: "limite G", unit: "G", min: 0.5, max: 20 },
  { key: "pitchRate", label: "manobrabilidade: arfagem", unit: "rad/s", min: 0, max: 10 },
  { key: "rollRate", label: "manobrabilidade: rolagem", unit: "rad/s", min: 0, max: 10 },
  { key: "yawRate", label: "manobrabilidade: guinada", unit: "rad/s", min: 0, max: 10 },
  { key: "mass", label: "massa (decolagem)", unit: "kg", min: 10, max: 600000 },
  { key: "dryMass", label: "massa seca", unit: "kg", min: 10, max: 600000 },
  { key: "wingArea", label: "área alar", unit: "m²", min: 0.1, max: 1000 },
  { key: "thrust", label: "empuxo (seco)", unit: "N (total, todos os motores)", min: 0, max: 2000000 },
  { key: "abThrust", label: "empuxo com pós-combustão", unit: "N (total; igual ao seco se não houver)", min: 0, max: 3000000 },
  { key: "maxSpeed", label: "velocidade máxima", unit: "m/s", min: 1, max: 1500 },
  { key: "stallSpeed", label: "velocidade de estol", unit: "m/s", min: 1, max: 400 },
  { key: "length", label: "comprimento", unit: "m", min: 0.1, max: 200 },
  { key: "span", label: "envergadura", unit: "m", min: 0.1, max: 200 },
  { key: "gearHeight", label: "altura do trem de pouso", unit: "m (chão até a fuselagem)", min: 0, max: 20 },
  { key: "ceilingFt", label: "teto de serviço", unit: "ft (pés)", min: 0, max: 100000 },
  { key: "topKmh", label: "velocidade máxima (vitrine)", unit: "km/h", min: 1, max: 5400 },
];

const LOADOUT_FIELDS: NumField[] = [
  { key: "cannon", label: "armamento: tiros de canhão", unit: "unidades", min: 0, max: 100000, int: true },
  { key: "bomb", label: "armamento: bombas", unit: "unidades", min: 0, max: 100, int: true },
  { key: "missileIR", label: "armamento: mísseis IR", unit: "unidades", min: 0, max: 100, int: true },
  { key: "missileRAD", label: "armamento: mísseis de radar", unit: "unidades", min: 0, max: 100, int: true },
];

const STAT_FIELDS: NumField[] = [
  { key: "speed", label: "estatística: velocidade", unit: "0–100 (vitrine do hangar)", min: 0, max: 100 },
  { key: "agility", label: "estatística: agilidade", unit: "0–100 (vitrine do hangar)", min: 0, max: 100 },
  { key: "firepower", label: "estatística: poder de fogo", unit: "0–100 (vitrine do hangar)", min: 0, max: 100 },
  { key: "armor", label: "estatística: resistência", unit: "0–100 (vitrine do hangar)", min: 0, max: 100 },
];

const BOOL_FIELDS: { key: string; label: string }[] = [
  { key: "afterburner", label: "pós-combustão" },
  { key: "fixedGear", label: "trem fixo" },
  { key: "propeller", label: "hélice" },
  { key: "supersonic", label: "supersônico" },
  { key: "gunsight", label: "mira" },
];

const PANEL_VALUES: Record<string, CustomAircraftParams["panel"]> = {
  mfd: "mfd", steam: "steam", glass: "glass",
  analogico: "steam", "analógico": "steam", analog: "steam",
  vidro: "glass", digital: "glass",
};

/** Unidades de cada campo, p/ embutir nas instruções do arquivo exportado. */
function unitsMap(): Record<string, string> {
  const u: Record<string, string> = {};
  for (const f of NUM_FIELDS) u[f.key] = `${f.label} — ${f.unit}`;
  u.loadout = "armamento — quantidades inteiras";
  for (const f of LOADOUT_FIELDS) u[`loadout.${f.key}`] = `${f.label} — ${f.unit}`;
  u.stats = "estatísticas de vitrine — 0 a 100";
  for (const f of STAT_FIELDS) u[`stats.${f.key}`] = `${f.label} — ${f.unit}`;
  u.panel = 'painel — "mfd", "steam" (analógico) ou "glass"';
  for (const f of BOOL_FIELDS) u[f.key] = `${f.label} — true/false`;
  return u;
}

/** Só os campos do formulário, na ordem legível (extras ficam de fora). */
export function llmSpecData(custom: CustomAircraftParams): Record<string, unknown> {
  const d: Record<string, unknown> = {};
  for (const f of STR_FIELDS) if (f.key !== "desc") d[f.key] = (custom as unknown as Record<string, unknown>)[f.key] ?? "";
  for (const f of NUM_FIELDS) d[f.key] = (custom as unknown as Record<string, unknown>)[f.key] ?? null;
  d.loadout = {
    cannon: custom.loadout?.cannon ?? 0,
    bomb: custom.loadout?.bomb ?? 0,
    missileIR: custom.loadout?.missileIR ?? 0,
    missileRAD: custom.loadout?.missileRAD ?? 0,
  };
  d.stats = {
    speed: custom.stats?.speed ?? 50,
    agility: custom.stats?.agility ?? 50,
    firepower: custom.stats?.firepower ?? 50,
    armor: custom.stats?.armor ?? 50,
  };
  d.panel = custom.panel ?? "mfd";
  for (const f of BOOL_FIELDS) d[f.key] = Boolean((custom as unknown as Record<string, unknown>)[f.key]);
  d.desc = custom.desc ?? "";
  return d;
}

/** Documento completo p/ exportar/copiar: instruções + unidades + dados atuais. */
export function buildLlmSpecExport(custom: CustomAircraftParams): Record<string, unknown> {
  const alvo = [custom.name, custom.short].filter(Boolean).join(" / ") || "(preencha name/short com a aeronave desejada)";
  return {
    schema: LLM_SPEC_SCHEMA,
    versao: 1,
    instrucoes: [
      `Pesquise os dados REAIS da aeronave: ${alvo}. Use fontes confiáveis (fabricante, manuais, enciclopédias técnicas).`,
      "Preencha SOMENTE os campos do objeto \"dados\", mantendo exatamente as mesmas chaves (não renomeie, não crie nem apague chaves).",
      "Respeite as unidades de cada campo, listadas em \"unidades\" (ex.: thrust em newtons, maxSpeed em m/s, ceilingFt em pés). Converta se a fonte estiver em outra unidade.",
      "Números devem ser números JSON puros, sem texto nem unidade junto (ex.: 151.5, não \"151,5 m\").",
      "Se não encontrar um dado com confiança, deixe o valor como está ou use null — NÃO invente. Campos de jogo (hp, stats, pitchRate/rollRate/yawRate, gLimit) podem ser estimados de forma coerente com a aeronave real.",
      "A descrição (desc) deve ser um parágrafo curto em português brasileiro, estilo vitrine de hangar.",
      "Responda SOMENTE com o JSON completo e válido (o mesmo documento, com \"dados\" preenchido), sem markdown, sem cercas de código e sem nenhum texto antes ou depois.",
    ],
    unidades: unitsMap(),
    dados: llmSpecData(custom),
  };
}

export interface LlmImportResult {
  /** formulário resultante (extras preservados); igual ao atual se nada aplicou */
  custom: CustomAircraftParams;
  /** rótulos PT dos campos aplicados */
  applied: string[];
  /** campos ignorados, com motivo em PT */
  ignored: { field: string; label: string; reason: string }[];
  /** avisos de coerência (não impedem aplicar) */
  warnings: string[];
  /** erro fatal de leitura (JSON inválido) — nada foi aplicado */
  error?: string;
  /** JSON limpo pelo filtro (p/ substituir o texto colado); ausente se já veio limpo */
  cleanedText?: string;
  /** o que o filtro de limpeza removeu/corrigiu, em PT */
  cleaningNotes: string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Extrai o objeto de dados: envelope exportado, {dados}/{aeronave}/{spec} ou objeto puro. */
function unwrap(raw: unknown): Record<string, unknown> | null {
  if (!isObj(raw)) return null;
  for (const k of ["dados", "aeronave", "spec", "customSpec", "data"]) {
    if (isObj(raw[k])) return raw[k] as Record<string, unknown>;
  }
  return raw;
}

/**
 * FILTRO DE LIMPEZA da resposta colada da LLM.
 *
 * A resposta copiada costuma vir com lixo que invalida o JSON: conversa
 * antes/depois, cercas markdown, BOM, caracteres invisíveis/de controle,
 * mojibake (UTF-8 lido como Latin-1), aspas curvas, entidades HTML,
 * comentários, vírgulas finais e chaves sem aspas. O filtro saneia tudo
 * isso antes da validação campo a campo e conta o que fez, em PT.
 * JSON que já vem limpo passa intacto (sem notas).
 */

const MOJIBAKE: [string, string][] = [
  ["Ã¡", "á"], ["Ã©", "é"], ["Ã­", "í"], ["Ã³", "ó"], ["Ãº", "ú"],
  ["Ã£", "ã"], ["Ãµ", "õ"], ["Ã§", "ç"], ["Ã¢", "â"], ["Ãª", "ê"],
  ["Ã´", "ô"], ["Ã ", "à"], ["Ã€", "À"], ["Ã‰", "É"], ["Ã‡", "Ç"],
  ["Ãƒ", "Ã"], ["Ã•", "Õ"], ["â€œ", "“"], ["â€�", "”"], ["â€™", "’"],
  ["â€“", "–"], ["â€”", "—"], ["Âº", "º"], ["Âª", "ª"], ["Â ", " "],
];

/** Varre o texto fora de strings JSON, aplicando fn só nos trechos de fora. */
function mapOutsideStrings(text: string, fn: (chunk: string) => string): string {
  let out = "";
  let buf = "";
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      out += ch;
      if (ch === "\\") { out += text[i + 1] ?? ""; i++; }
      else if (ch === '"') inStr = false;
    } else if (ch === '"') {
      out += fn(buf); buf = "";
      out += ch; inStr = true;
    } else buf += ch;
  }
  out += fn(buf);
  return out;
}

/** Extrai o maior objeto {...} balanceado (respeitando strings). */
function extractBalancedObject(text: string): string | null {
  let best: string | null = null;
  for (let start = text.indexOf("{"); start >= 0; start = text.indexOf("{", start + 1)) {
    let depth = 0, inStr = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inStr) {
        if (ch === "\\") i++;
        else if (ch === '"') inStr = false;
      } else if (ch === '"') inStr = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          const cand = text.slice(start, i + 1);
          if (!best || cand.length > best.length) best = cand;
          break;
        }
      }
    }
    if (best && start > 0 && best.length >= text.length - start) break;
  }
  return best;
}

export interface LlmCleanResult {
  /** texto saneado (JSON extraído/limpo, ou o original se nada mudou) */
  text: string;
  /** o que foi removido/corrigido, em PT; vazio se já veio limpo */
  notes: string[];
  changed: boolean;
}

export function cleanLlmSpecText(raw: string): LlmCleanResult {
  const original = raw ?? "";
  const notes: string[] = [];
  let t = original;

  // JSON que já vem limpo (parseia como objeto) passa intacto, sem notas —
  // mesmo se tiver \\" legítimo no fim de uma string ou texto tipo &#x20;.
  try {
    const parsed: unknown = JSON.parse(original.trim());
    if (isObj(parsed)) return { text: original.trim(), notes: [], changed: false };
  } catch { /* sujo: segue para a limpeza */ }

  const count = (re: RegExp) => (t.match(re) ?? []).length;

  // entidades HTML de cópia de página/chat: nomeadas e numéricas
  // (&#x20; = espaço, &#32;, &#34; = aspas…), inclusive duplamente codificadas
  let entities = 0;
  for (let pass = 0; pass < 3; pass++) {
    const before = t;
    t = t.replace(/&#(x[0-9a-fA-F]+|\d+);/g, (m, code: string) => {
      const cp = code[0] === "x" || code[0] === "X" ? parseInt(code.slice(1), 16) : parseInt(code, 10);
      if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return m;
      entities++;
      return String.fromCodePoint(cp);
    });
    t = t.replace(/&(?:quot);/gi, () => { entities++; return '"'; })
      .replace(/&(?:apos);/gi, () => { entities++; return "'"; })
      .replace(/&lt;/gi, () => { entities++; return "<"; })
      .replace(/&gt;/gi, () => { entities++; return ">"; })
      .replace(/&nbsp;/gi, () => { entities++; return " "; })
      .replace(/&amp;/gi, () => { entities++; return "&"; });
    if (t === before) break;
  }
  if (entities) notes.push(`entidades HTML convertidas (${entities}, ex.: &#x20; = espaço)`);
  // barra invertida de continuação no fim da linha (cópia de markdown/chat):
  // "campo": valor,\  <quebra>  próximo campo — a barra some, a quebra fica
  const continuations = count(/\\+[ \t]*\r?\n/g);
  if (continuations) {
    t = t.replace(/\\+[ \t]*(\r?\n)/g, "$1");
    notes.push(`${continuations} barra(s) de continuação de linha removida(s)`);
  }
  // aspas escapadas em excesso dentro das strings: \\"dados\\" -> \"dados\"
  const doubleEscaped = count(/\\\\"/g);
  if (doubleEscaped) {
    t = t.replace(/\\\\"/g, '\\"');
    notes.push("aspas escapadas em excesso (\\\\\") corrigidas");
  }
  // JSON inteiro escapado como texto (\"name\": ...): se quase toda aspa
  // vem escapada, desescapa tudo; com poucas escapadas são aspas legítimas
  // dentro de strings e ficam.
  const escapedQuotes = count(/\\"/g);
  const bareQuotes = count(/(?<!\\)"/g);
  if (escapedQuotes > 0 && escapedQuotes >= bareQuotes) {
    t = t.replace(/\\"/g, '"');
    notes.push("aspas escapadas do JSON inteiro corrigidas");
  }
  // BOM, invisíveis, controle, caractere de substituição
  const invis = count(/[\uFEFF\u200B-\u200F\u202A-\u202E\u2060\u00AD\uFFFD]/g);
  if (invis) { t = t.replace(/[\uFEFF\u200B-\u200F\u202A-\u202E\u2060\u00AD\uFFFD]/g, ""); notes.push(`${invis} caractere(s) invisível(is)/BOM removido(s)`); }
  const ctrl = count(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g);
  if (ctrl) { t = t.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ""); notes.push(`${ctrl} caractere(s) de controle removido(s)`); }
  if (/[\u00A0\u2000-\u200A\u202F]/.test(t)) { t = t.replace(/[\u00A0\u2000-\u200A\u202F]/g, " "); notes.push("espaços especiais normalizados"); }
  // mojibake comum (UTF-8 lido como Latin-1)
  let moji = 0;
  for (const [bad, good] of MOJIBAKE) {
    const parts = t.split(bad);
    if (parts.length > 1) { moji += parts.length - 1; t = parts.join(good); }
  }
  if (moji) notes.push(`${moji} trecho(s) de texto corrompido (mojibake) corrigido(s)`);
  // aspas curvas/inteligentes e pontuação fullwidth -> ASCII
  if (/[“”„«»＂]/.test(t)) { t = t.replace(/[“”„«»＂]/g, '"'); notes.push("aspas curvas convertidas para aspas retas"); }
  if (/[‘’‚]/.test(t)) { t = t.replace(/[‘’‚]/g, "'"); notes.push("apóstrofos curvos normalizados"); }
  if (/[：，｛｝［］]/.test(t)) {
    t = t.replace(/：/g, ":").replace(/，/g, ",").replace(/｛/g, "{").replace(/｝/g, "}")
      .replace(/［/g, "[").replace(/］/g, "]");
    notes.push("pontuação fullwidth normalizada");
  }
  // cercas markdown
  const fence = t.match(/```(?:json|javascript|js)?\s*([\s\S]*?)(?:```|$)/i);
  if (fence && t.includes("```")) {
    t = fence[1];
    notes.push("cerca de código markdown removida");
  }
  // extrair o objeto JSON de dentro da conversa
  const extracted = extractBalancedObject(t);
  if (extracted && extracted.trim() !== t.trim()) {
    const removed = t.trim().length - extracted.trim().length;
    if (removed > 0) notes.push("texto fora do JSON (conversa antes/depois) removido");
    t = extracted;
  }
  // comentários // e /* */ fora de strings
  let hadComment = false;
  t = mapOutsideStrings(t, (chunk) => {
    const cleaned = chunk.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, "");
    if (cleaned !== chunk) hadComment = true;
    return cleaned;
  });
  if (hadComment) notes.push("comentários removidos");
  // strings com aspas simples -> aspas duplas (só onde uma string é esperada)
  let singleQuoted = false;
  t = t.replace(/([:[{,]\s*)'((?:[^'\\]|\\.)*)'/g, (_m, pre: string, body: string) => {
    singleQuoted = true;
    return `${pre}"${body.replace(/\\'/g, "'").replace(/"/g, '\\"')}"`;
  });
  if (singleQuoted) notes.push("strings com aspas simples convertidas");
  // chaves sem aspas: { nome: ... } -> { "nome": ... } (fora de strings)
  let unquoted = false;
  t = mapOutsideStrings(t, (chunk) => chunk.replace(/([{,]\s*)([A-Za-z_$][\w$]*)(\s*:)/g, (_m, pre, key, colon) => {
    unquoted = true;
    return `${pre}"${key}"${colon}`;
  }));
  if (unquoted) notes.push("chaves sem aspas corrigidas");
  // vírgulas finais antes de } ou ]
  let trailing = false;
  t = mapOutsideStrings(t, (chunk) => chunk.replace(/,(\s*[}\]])/g, (_m, tail) => { trailing = true; return tail; }));
  if (trailing) notes.push("vírgulas finais removidas");
  // valores Python/JS comuns
  let literals = false;
  t = mapOutsideStrings(t, (chunk) => chunk
    .replace(/\bTrue\b/g, () => { literals = true; return "true"; })
    .replace(/\bFalse\b/g, () => { literals = true; return "false"; })
    .replace(/\bNone\b/g, () => { literals = true; return "null"; })
    .replace(/\bNaN\b|\bInfinity\b/g, () => { literals = true; return "null"; }));
  if (literals) notes.push("valores True/False/None/NaN convertidos para JSON");

  let text = t.trim();
  const tryParse = (s: string): unknown => { try { return JSON.parse(s); } catch { return undefined; } };
  if (notes.length && tryParse(text) === undefined) {
    // reparos finais, só aceitos se o resultado passar a parsear:
    // quebra de linha literal dentro de string (valor partido em duas linhas)
    const joined = text.replace(/\r?\n/g, " ");
    if (tryParse(joined) !== undefined) {
      text = joined;
      notes.push("quebras de linha dentro de textos removidas");
    } else {
      const unescaped = text.replace(/\\"/g, '"');
      if (tryParse(unescaped) !== undefined) {
        text = unescaped;
        notes.push("aspas escapadas em excesso corrigidas");
      }
    }
  }
  // limpo e válido: entrega formatado, p/ a caixa mostrar o JSON legível
  if (notes.length) {
    const parsed = tryParse(text);
    if (isObj(parsed)) text = JSON.stringify(parsed, null, 2);
  }
  return { text, notes, changed: text !== original.trim() };
}

/**
 * Aceita JSON puro, cercado em markdown ou embutido em texto sujo.
 * JSON limpo passa intacto; sujo passa pelo filtro de limpeza.
 */
export function parseLlmSpecText(
  text: string,
): { data: Record<string, unknown>; cleanedText?: string; cleaningNotes: string[] } | { error: string; cleanedText?: string; cleaningNotes: string[] } {
  const t = (text ?? "").trim();
  if (!t) return { error: "texto vazio", cleaningNotes: [] };
  try {
    const data = unwrap(JSON.parse(t));
    if (data) return { data, cleaningNotes: [] };
  } catch { /* cai para o filtro de limpeza */ }

  const clean = cleanLlmSpecText(text);
  try {
    const data = unwrap(JSON.parse(clean.text));
    if (data) {
      return {
        data,
        cleanedText: clean.changed ? clean.text : undefined,
        cleaningNotes: clean.notes,
      };
    }
    return {
      error: "o JSON lido não é um objeto de dados da aeronave (esperado { ... } com os campos)",
      cleanedText: clean.changed ? clean.text : undefined,
      cleaningNotes: clean.notes,
    };
  } catch {
    const opens = (clean.text.match(/\{/g) ?? []).length;
    const closes = (clean.text.match(/\}/g) ?? []).length;
    const hint = opens === 0
      ? "não encontrei nenhum objeto JSON { ... } no texto colado"
      : opens > closes
        ? "o JSON parece cortado/incompleto (faltam chaves de fechamento) — copie a resposta inteira"
        : "mesmo após a limpeza o JSON continua inválido — confira se a resposta foi copiada inteira, sem cortes no meio";
    return {
      error: hint,
      cleanedText: clean.changed && opens > 0 ? clean.text : undefined,
      cleaningNotes: clean.notes,
    };
  }
}

function parseNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const s = v.trim().replace(/\s/g, "").replace(",", ".");
    if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  }
  return null;
}

function parseBool(v: unknown): boolean | null {
  if (typeof v === "boolean") return v;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (["true", "sim", "yes", "1"].includes(s)) return true;
    if (["false", "não", "nao", "no", "0"].includes(s)) return false;
  }
  return null;
}

/**
 * Valida campo a campo e devolve o formulário preenchido p/ revisão.
 * Um campo ruim não invalida os demais; extras do formulário atual ficam.
 */
export function applyLlmSpec(current: CustomAircraftParams, text: string): LlmImportResult {
  const parsed = parseLlmSpecText(text);
  if ("error" in parsed) {
    return {
      custom: current, applied: [], ignored: [],
      warnings: parsed.cleaningNotes.map((n) => `Limpeza: ${n}.`),
      error: parsed.error,
      cleanedText: parsed.cleanedText,
      cleaningNotes: parsed.cleaningNotes,
    };
  }
  const data = parsed.data;
  const next: CustomAircraftParams = {
    ...current,
    loadout: current.loadout ? { ...current.loadout } : undefined,
    stats: current.stats ? { ...current.stats } : undefined,
  };
  const out = next as unknown as Record<string, unknown>;
  const applied: string[] = [];
  const ignored: LlmImportResult["ignored"] = [];
  const warnings: string[] = parsed.cleaningNotes.map((n) => `Limpeza: ${n}.`);
  const known = new Set<string>();

  const ignore = (field: string, label: string, reason: string) => ignored.push({ field, label, reason });

  for (const f of STR_FIELDS) {
    known.add(f.key);
    if (!(f.key in data)) continue;
    const v = data[f.key];
    if (v === null) { ignore(f.key, f.label, "valor nulo — mantido o atual"); continue; }
    if (typeof v !== "string" || !v.trim()) { ignore(f.key, f.label, "esperado texto não vazio"); continue; }
    out[f.key] = v.trim().slice(0, f.maxLen);
    applied.push(f.label);
  }

  const applyNum = (f: NumField, v: unknown, set: (n: number) => void, fieldPath: string) => {
    if (v === null) { ignore(fieldPath, f.label, "valor nulo — mantido o atual"); return; }
    const n = parseNumber(v);
    if (n === null) { ignore(fieldPath, f.label, `valor não numérico (${JSON.stringify(v)?.slice(0, 40)})`); return; }
    if (n < f.min || n > f.max) { ignore(fieldPath, f.label, `${n} fora do intervalo aceito (${f.min}–${f.max} ${f.unit})`); return; }
    set(f.int ? Math.round(n) : n);
    applied.push(f.label);
  };

  for (const f of NUM_FIELDS) {
    known.add(f.key);
    if (f.key in data) applyNum(f, data[f.key], (n) => { out[f.key] = n; }, f.key);
  }

  const applyNested = (group: "loadout" | "stats", fields: NumField[]) => {
    known.add(group);
    if (!(group in data)) return;
    const g = data[group];
    if (!isObj(g)) { ignore(group, group === "loadout" ? "armamento" : "estatísticas", "esperado um objeto"); return; }
    if (!next[group]) {
      if (group === "loadout") next.loadout = { cannon: 0, bomb: 0, missileIR: 0, missileRAD: 0 };
      else next.stats = { speed: 50, agility: 50, firepower: 50, armor: 50 };
    }
    const target = next[group] as unknown as Record<string, number>;
    for (const f of fields) {
      if (f.key in g) applyNum(f, g[f.key], (n) => { target[f.key] = n; }, `${group}.${f.key}`);
    }
    for (const k of Object.keys(g)) {
      if (!fields.some((f) => f.key === k)) ignore(`${group}.${k}`, `${group}.${k}`, "campo desconhecido");
    }
  };
  applyNested("loadout", LOADOUT_FIELDS);
  applyNested("stats", STAT_FIELDS);

  known.add("panel");
  if ("panel" in data) {
    const v = data.panel;
    const mapped = typeof v === "string" ? PANEL_VALUES[v.trim().toLowerCase()] : undefined;
    if (v === null) ignore("panel", "painel", "valor nulo — mantido o atual");
    else if (!mapped) ignore("panel", "painel", `valor inválido (${JSON.stringify(v)?.slice(0, 40)}); use "mfd", "steam" ou "glass"`);
    else { next.panel = mapped; applied.push("painel"); }
  }

  for (const f of BOOL_FIELDS) {
    known.add(f.key);
    if (!(f.key in data)) continue;
    const b = parseBool(data[f.key]);
    if (data[f.key] === null) ignore(f.key, f.label, "valor nulo — mantido o atual");
    else if (b === null) ignore(f.key, f.label, "esperado true/false");
    else { out[f.key] = b; applied.push(f.label); }
  }

  // chaves do envelope devolvidas pela LLM não são erro; o resto desconhecido avisa
  const envelope = new Set(["schema", "versao", "version", "instrucoes", "unidades"]);
  for (const k of Object.keys(data)) {
    if (!known.has(k) && !envelope.has(k)) ignore(k, k, "campo desconhecido — não existe no formulário");
  }

  if (next.dryMass !== undefined && next.mass !== undefined && next.dryMass > next.mass) {
    warnings.push("massa seca maior que a massa de decolagem — confira os valores.");
  }
  if (next.abThrust !== undefined && next.thrust !== undefined && next.abThrust < next.thrust) {
    warnings.push("empuxo com pós-combustão menor que o seco — confira os valores.");
  }
  if (next.stallSpeed !== undefined && next.maxSpeed !== undefined && next.stallSpeed >= next.maxSpeed) {
    warnings.push("velocidade de estol maior ou igual à máxima — confira os valores.");
  }
  if (next.fuelKg !== undefined && next.mass !== undefined && next.dryMass !== undefined && next.dryMass + next.fuelKg > next.mass * 1.15) {
    warnings.push("massa seca + tanque bem acima da massa de decolagem — confira os valores.");
  }

  return {
    custom: next, applied, ignored, warnings,
    cleanedText: parsed.cleanedText,
    cleaningNotes: parsed.cleaningNotes,
  };
}
