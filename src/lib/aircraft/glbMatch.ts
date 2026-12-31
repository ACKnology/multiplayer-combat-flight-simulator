/**
 * glbMatch — casa uma aeronave (NPC ou ADS-B) com o melhor GLB do catálogo,
 * SEM código novo quando o Chris carrega modelos novos: o casamento lê o
 * aircraftId + nome + notas do manifesto e reconhece fabricante/família/
 * variante/operador escritos neles (ex.: "custom-airbus-a319-latam",
 * "Embraer E195-E2 Azul", "Boeing 737 MAX 8 Gol", "B38M").
 *
 * Ordem: exato do tipo (pintura do operador desempata) > mesma família,
 * variante mais próxima (A320 p/ um A319) > mesmo fabricante/categoria de
 * tamanho parecido > entrada do spec procedural (b737/c172/caças) > genérico
 * da categoria. Nunca troca de fabricante se houver família no catálogo:
 * A319 não vira B737 havendo Airbus. Sem exato, `approximation=true` p/ a UI
 * indicar "≈" — fallback de família próxima só quando não há o exato.
 */
export interface GlbCandidate {
  aircraftId: string;
  /** nome da entrada + nome/notas do manifesto, concatenados */
  name: string;
  /** dimensões visuais do manifesto (m); 0 = desconhecido */
  wingspan?: number;
  length?: number;
}
export interface GlbTarget {
  /** código ICAO do tipo (B38M, E195, A319…) quando houver */
  icaoType?: string;
  /** descrição ADS-B (ex.: "BOEING 737-8 MAX") */
  description?: string;
  /** operador/livery resolvidos (ex.: "Gol Linhas Aéreas", "gol") */
  operator?: string | null;
  liveryId?: string | null;
  /** spec procedural equivalente (b737/c172/f16…) */
  proceduralSpec?: string;
  category?: string;
}
export interface GlbMatch {
  candidate: GlbCandidate;
  exact: boolean;
  approximation: boolean;
  /** escala a aplicar ao grupo GLB p/ o tamanho do alvo */
  scale: number;
  reason: string;
}
export interface TypeInfo {
  family: string; maker: string; cat: "narrow" | "wide" | "regional" | "turboprop" | "ga" | "bizjet" | "fighter" | "heli" | "cargo";
  span: number; spec: string; scale: number;
}
/** tipo ICAO → família/fabricante/tamanho/spec procedural. Frequentes no
 *  Brasil e no mundo; tipo fora da tabela ainda casa por descrição/nome. */
export const TYPE_INFO: Record<string, TypeInfo> = {};
const T = (types: string, family: string, maker: string, cat: TypeInfo["cat"], span: number, spec: string, scale: number) => {
  for (const t of types.split(" ")) TYPE_INFO[t] = { family, maker, cat, span, spec, scale };
};
T("A318", "a320", "airbus", "narrow", 34.1, "b737", 0.94);
T("A319 A19N", "a320", "airbus", "narrow", 35.8, "b737", 0.96);
T("A320 A20N", "a320", "airbus", "narrow", 35.8, "b737", 1);
T("A321 A21N", "a320", "airbus", "narrow", 35.8, "b737", 1.05);
T("A332 A333 A338 A339", "a330", "airbus", "wide", 60.3, "b737", 1.3);
T("A343 A346", "a340", "airbus", "wide", 63.5, "b737", 1.35);
T("A359", "a350", "airbus", "wide", 64.8, "b737", 1.35);
T("A35K", "a350", "airbus", "wide", 64.8, "b737", 1.4);
T("A388", "a380", "airbus", "wide", 79.8, "b737", 1.6);
T("B731 B732 B733 B734 B735 B736 B737 B738 B739 B73P B37M B38M B39M B3XM", "b737", "boeing", "narrow", 35.9, "b737", 1);
T("B744 B748", "b747", "boeing", "wide", 64.4, "b737", 1.45);
T("B752 B753", "b757", "boeing", "narrow", 38.1, "b737", 1.05);
T("B762 B763 B764", "b767", "boeing", "wide", 47.6, "b737", 1.25);
T("B772 B77L B77W B779", "b777", "boeing", "wide", 64.8, "b737", 1.35);
T("B788 B789 B78X", "b787", "boeing", "wide", 60.1, "b737", 1.3);
T("E170 E75S E75L E190 E195 E290 E295", "ejet", "embraer", "regional", 28.7, "b737", 0.87);
T("E135 E145", "erj", "embraer", "regional", 20.0, "b737", 0.72);
T("AT43 AT45 AT72 AT76", "atr", "atr", "turboprop", 27.1, "b737", 0.85);
T("DH8A DH8B DH8C DH8D", "dash8", "dehavilland", "turboprop", 28.4, "b737", 0.82);
T("C172 C182 C206 C208 P28A SR20 SR22 DA40 DA42 PA34 BE20 BE36", "ga", "cessna", "ga", 11.0, "c172", 1);
T("C25A C25B C25C C510 C525 C56X C68A E50P E55P LJ35 LJ45 LJ60 CL30 CL35 CL60 GLF4 GLF5 GLF6 GLEX FA7X FA8X HDJT", "bizjet", "bizjet", "bizjet", 16.0, "c172", 1.12);
T("F15 F16 F16C F18 FA18 F22 F35 EUFI TYPH RFAL MIR2 GRIP JAS39", "fighter", "fighter", "fighter", 10.0, "f16", 1);
T("A10", "a10", "fairchild", "fighter", 17.5, "a10", 1);
T("SU27 SU30 SU33 SU34 SU35 SU57 MIG29 MIG31", "flanker", "sukhoi", "fighter", 14.7, "su35", 1);
T("C130 C17 A400 KC35 KC46", "cargo", "cargo", "cargo", 40.4, "b737", 1.2);
T("H60 UH60 B06 B407 B412 B429 AS50 AS55 AS65 EC20 EC30 EC35 EC45 EC55 A109 A139 A169 R22 R44 R66 S76 S92 MD52 MD60", "heli", "heli", "heli", 11.0, "c172", 1);

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const compact = (s: string) => norm(s).replace(/ /g, "");

/** identidade reconhecida num texto livre (nome do GLB ou descrição ADS-B) */
export interface ParsedModel { maker: string | null; family: string | null; variant: string | null; icao: string | null }
export function parseModelText(raw: string): ParsedModel {
  const t = " " + norm(raw) + " ";
  const c = compact(raw);
  const has = (...ws: string[]) => ws.some((w) => t.includes(" " + w + " ") || c.includes(w.replace(/ /g, "")));
  let maker: string | null = null, family: string | null = null, variant: string | null = null, icao: string | null = null;
  // código ICAO escrito no nome/id ganha de tudo (B38M, E195, A20N…)
  for (const code of Object.keys(TYPE_INFO)) {
    if (new RegExp(`(^|[^a-z0-9])${code.toLowerCase()}([^a-z0-9]|$)`).test(norm(raw).replace(/ /g, "-")) || c === code.toLowerCase() || c.endsWith(code.toLowerCase())) {
      // evita falso positivo de código curto dentro de palavra (ex.: "a10" em nome qualquer só com fronteira)
      if (code.length >= 4 || new RegExp(`(^|[^a-z0-9])${code.toLowerCase()}([^a-z0-9]|$)`).test(norm(raw))) { icao = code; break; }
    }
  }
  if (has("airbus")) maker = "airbus";
  else if (has("boeing")) maker = "boeing";
  else if (has("embraer")) maker = "embraer";
  else if (has("atr")) maker = "atr";
  else if (has("cessna")) maker = "cessna";
  else if (has("bell")) maker = "heli";
  const fam = (f: string, m: string, ...ws: string[]) => { if (!family && has(...ws)) { family = f; maker = maker ?? m; } };
  fam("a320", "airbus", "a318", "a319", "a320", "a321", "a19n", "a20n", "a21n");
  fam("a330", "airbus", "a330", "a332", "a333", "a339");
  fam("a340", "airbus", "a340", "a343", "a346");
  fam("a350", "airbus", "a350", "a359", "a35k");
  fam("a380", "airbus", "a380", "a388");
  fam("b737", "boeing", "737", "b737", "b738", "b38m", "b39m", "b37m");
  fam("b747", "boeing", "747", "b747", "b744", "b748");
  fam("b757", "boeing", "757", "b757");
  fam("b767", "boeing", "767", "b767");
  fam("b777", "boeing", "777", "b777", "b77w");
  fam("b787", "boeing", "787", "b787", "b789", "dreamliner");
  fam("ejet", "embraer", "e170", "e175", "e190", "e195", "e290", "e295", "e2", "e jet", "ejet");
  fam("erj", "embraer", "e135", "e145", "erj");
  fam("atr", "atr", "atr42", "atr72", "at72", "at76");
  fam("dash8", "dehavilland", "dash8", "dh8d", "q400");
  fam("heli", "heli", "bell206", "bell 206", "jetranger", "helicoptero", "helicopter");
  fam("ga", "cessna", "c172", "cessna172", "skyhawk", "c182", "caravan", "c208");
  fam("fighter", "fighter", "f16", "f 16", "f18", "fa18", "f35", "gripen", "rafale", "typhoon");
  fam("a10", "fairchild", "a10", "a 10", "thunderbolt");
  fam("flanker", "sukhoi", "su27", "su30", "su35", "flanker");
  // variante: número do modelo (319, 738→800, 195, max 8…)
  const vm = norm(raw).match(/\b(a3\d\d|b7\d\d|e\d{3}|737|747|757|767|777|787|320|330|340|350|380)[ -]?(\d{3}|max ?\d|neo|e2)?\b/);
  if (vm) variant = (vm[1] + (vm[2] ?? "")).replace(/ /g, "");
  if (has("max 8", "737 8", "737-8")) { icao = icao ?? "B38M"; variant = "737max8"; }
  if (has("max 9", "737 9")) { icao = icao ?? "B39M"; variant = "737max9"; }
  if (has("737 800")) { icao = icao ?? "B738"; variant = "737800"; }
  if (has("737 700")) { icao = icao ?? "B737"; variant = "737700"; }
  if (has("a320neo", "a320 neo")) icao = icao ?? "A20N";
  if (has("a321neo", "a321 neo")) icao = icao ?? "A21N";
  if (has("e195 e2", "e195-e2", "e195e2")) { icao = "E295"; variant = "e295"; }
  if (has("e190 e2", "e190-e2", "e190e2")) { icao = "E290"; variant = "e290"; }
  return { maker, family, variant, icao };
}

const OPERATOR_TOKENS: Record<string, string[]> = {
  gol: ["gol"], latam: ["latam", "tam"], azul: ["azul"], united: ["united"], american: ["american"],
  delta: ["delta"], british: ["british", "speedbird"], airfrance: ["air france", "airfrance"], klm: ["klm"],
  iberia: ["iberia"], tap: ["tap"], turkish: ["turkish"], qatar: ["qatar"], emirates: ["emirates"],
  ryanair: ["ryanair"], easyjet: ["easyjet"], southwest: ["southwest"], jetblue: ["jetblue"],
  aircanada: ["air canada"], avianca: ["avianca"], aerolineas: ["aerolineas"], copa: ["copa"],
};
function operatorScore(name: string, target: GlbTarget): number {
  const n = " " + norm(name) + " ";
  const keys = [target.liveryId ?? "", norm(target.operator ?? "").split(" ")[0]].filter(Boolean);
  for (const k of keys) for (const tok of OPERATOR_TOKENS[k] ?? [k]) if (n.includes(" " + tok + " ") || n.includes(tok)) return 40;
  return 0;
}

/** melhor GLB do catálogo p/ o alvo, ou null (segue procedural/placeholder) */
export function matchGlb(candidates: GlbCandidate[], target: GlbTarget): GlbMatch | null {
  if (!candidates.length) return null;
  const desc = parseModelText(target.description ?? "");
  const icao = (target.icaoType ?? "").trim().toUpperCase() || desc.icao || "";
  const info = TYPE_INFO[icao];
  const family = info?.family ?? desc.family;
  const maker = info?.maker ?? desc.maker;
  const cat = info?.cat;
  const targetSpan = info?.span ?? 0;
  let best: { c: GlbCandidate; score: number; exact: boolean; reason: string } | null = null;
  for (const c of candidates) {
    const p = parseModelText(`${c.aircraftId} ${c.name}`);
    let score = -1, exact = false, reason = "";
    if (icao && p.icao === icao) { score = 1000; exact = true; reason = `GLB exato do tipo ${icao}`; }
    else if (family && p.family === family) {
      // mesma família: variante mais próxima pelo tamanho quando conhecido
      const sizeDiff = targetSpan && c.wingspan ? Math.abs(c.wingspan - targetSpan) : 6;
      score = 700 - Math.min(120, sizeDiff * 4); reason = `GLB da família ${family} (aproximação)`;
    } else if (target.proceduralSpec && c.aircraftId === target.proceduralSpec && !family) {
      score = 650; exact = true; reason = "GLB do spec da aeronave";
    } else if (maker && p.maker === maker && cat && p.family) {
      const pf = Object.values(TYPE_INFO).find((x) => x.family === p.family);
      if (pf && pf.cat === cat) { score = 420 - Math.min(80, Math.abs(pf.span - targetSpan) * 2); reason = `GLB ${maker} da mesma categoria (aproximação)`; }
    } else if (target.proceduralSpec && c.aircraftId === target.proceduralSpec) {
      // entrada clássica do spec (b737 p/ comercial, c172 p/ pequeno):
      // só vale se nenhum GLB de família/fabricante existir — o score baixo
      // garante isso; A319 com Airbus no catálogo nunca cai aqui.
      score = 200; reason = "GLB genérico do spec (aproximação)";
    } else if (cat && p.family) {
      const pf = Object.values(TYPE_INFO).find((x) => x.family === p.family);
      if (pf && pf.cat === cat && Math.abs(pf.span - targetSpan) < 14) { score = 150; reason = "GLB de categoria/tamanho próximos (aproximação)"; }
    }
    if (score < 0) continue;
    score += operatorScore(`${c.aircraftId} ${c.name}`, target);
    if (!best || score > best.score) best = { c, score, exact, reason };
  }
  if (!best) return null;
  const candSpan = best.c.wingspan && best.c.wingspan > 2 ? best.c.wingspan : 0;
  let scale = 1;
  if (targetSpan && candSpan) scale = Math.max(0.45, Math.min(2.2, targetSpan / candSpan));
  else if (!best.exact && info) scale = info.scale;
  // exato com dimensões reais: escala ~1 (o manifesto já alinha/orienta)
  if (best.exact && candSpan && targetSpan && Math.abs(scale - 1) < 0.12) scale = 1;
  return { candidate: best.c, exact: best.exact, approximation: !best.exact, scale, reason: best.reason };
}

/** spec procedural + escala p/ tipo ICAO (fallback dinâmico/físico) */
export function proceduralForType(icaoType: string): { spec: string; scale: number } | null {
  const i = TYPE_INFO[(icaoType ?? "").trim().toUpperCase()];
  return i ? { spec: i.spec, scale: i.scale } : null;
}
