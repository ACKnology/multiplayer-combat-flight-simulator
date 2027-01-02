// Alfabeto fonético aeronáutico ICAO + leitura de números por idioma
// (pt/en/es — Chris, 02/01/2027). Usado pelo controlador
// (torre/solo/aproximação) e pela leitura de voz do TTS: os dígitos e
// as palavras de pista/frequência/altitude saem no idioma de quem fala.
import type { AtcLanguage } from "./language";

export const ICAO_ALPHABET: Record<string, string> = {
  A: "Alfa", B: "Bravo", C: "Charlie", D: "Delta", E: "Eco", F: "Foxtrot",
  G: "Golf", H: "Hotel", I: "India", J: "Juliett", K: "Kilo", L: "Lima",
  M: "Mike", N: "November", O: "Oscar", P: "Papa", Q: "Quebec", R: "Romeo",
  S: "Sierra", T: "Tango", U: "Uniform", V: "Victor", W: "Whiskey",
  X: "X-ray", Y: "Yankee", Z: "Zulu",
};

/** Dígitos lidos como palavras (convenção usada pelos controladores brasileiros) */
export const ICAO_DIGITS = ["Zero", "Um", "Dois", "Três", "Quatro", "Cinco", "Seis", "Sete", "Oito", "Nove"];

const DIGIT_WORD: Record<AtcLanguage, string[]> = {
  pt: ["zero", "um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove"],
  // convenção ICAO em inglês: nine vira "niner", three "tree" na fala real;
  // p/ o TTS ler bem, forma escrita comum com niner
  en: ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "niner"],
  es: ["cero", "uno", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve"],
};

/** "49" → "quatro nove" (pt) · "four niner" (en) · "cuatro nueve" (es) */
export function digitsToWords(num: string, lang: AtcLanguage = "pt"): string {
  return num
    .split("")
    .map((d) => DIGIT_WORD[lang][Number(d)] ?? d)
    .join(" ");
}

/** Letras isoladas em sequências: "TAM" → "Tango Alfa Mike" */
export function lettersToPhonetic(seq: string): string {
  return seq
    .split("")
    .map((c) => ICAO_ALPHABET[c.toUpperCase()] ?? c)
    .join(" ");
}

const MIL = 1000;
const numberToWords = (n: number, lang: AtcLanguage): string => {
  const thousand = lang === "en" ? "thousand" : "mil";
  if (n >= MIL && n % MIL === 0) {
    const mil = n / MIL;
    if (lang === "pt") {
      return mil === 1 ? "mil" : mil === 2 ? "dois mil" : mil === 3 ? "três mil" : `${digitsToWords(String(mil), lang)} mil`;
    }
    return `${digitsToWords(String(mil), lang)} ${thousand}`;
  }
  if (n >= 100 && n % 100 === 0) {
    const hundred = lang === "en" ? "hundred" : lang === "es" ? "cientos" : "centos";
    return `${digitsToWords(String(n / 100), lang)} ${hundred}`;
  }
  return digitsToWords(String(n), lang);
};

/**
 * Converte um texto em fala aeronáutica:
 *  - QNH 1013 → "Q N H um zero um três"
 *  - 118.10   → "um um oito ponto um zero"
 *  - 3000     → "três mil"
 *  - TAM3589  → "Tango Alfa Mike três cinco oito nove"
 *  - FALCÃO 49 → "Falcão quatro nove"
 */
export function icaoSpeech(text: string, lang: AtcLanguage = "pt"): string {
  if (!text) return "";
  let out = text;

  // QNH / pressão com dígitos
  out = out.replace(/\bQ\s?N\s?H\s+(\d{3,4})\b/gi, (_m, d: string) => `Q N H ${digitsToWords(d, lang)}`);

  // pista com lado: 10L → "um zero esquerda", 28R → "dois oito direita", 02C → centro
  const sideWord = (side: string) =>
    lang === "en" ? (side === "L" ? "left" : side === "R" ? "right" : "center")
    : lang === "es" ? (side === "L" ? "izquierda" : side === "R" ? "derecha" : "centro")
    : (side === "L" ? "esquerda" : side === "R" ? "direita" : "centro");
  out = out.replace(/\b(\d{2})([LRC])\b/g, (_m, d: string, side: string) =>
    `${digitsToWords(d, lang)} ${sideWord(side)}`);

  // frequências (118.10 / 121.90 / 132.75)
  out = out.replace(/\b(\d{2,3})\.(\d{2})\b/g, (_m, a: string, b: string) => `${digitsToWords(a, lang)} ${lang === "pt" ? "ponto" : "decimal"} ${digitsToWords(b, lang)}`);

  // altitudes e números de milhar (3000 ft, FL250)
  out = out.replace(/\bFL\s?(\d{3})\b/gi, (_m, d: string) => `F L ${digitsToWords(d, lang)}`);
  out = out.replace(/\b(\d{4})\b/g, (m, d: string) => {
    const n = Number(d);
    if (n >= MIL && n % MIL === 0) return numberToWords(n, lang);
    if (n >= 1000) return digitsToWords(d, lang);
    return m;
  });
  // números de 3 dígitos isolados (QNH já tratado; ex.: "FL" não cai aqui)
  out = out.replace(/\b(\d{3})\b/g, (_m, d: string) => digitsToWords(d, lang));
  // números de 1–2 dígitos (pista 27, ALT 49)
  out = out.replace(/\b(\d{1,2})\b/g, (_m, d: string) => digitsToWords(d, lang));

  // palavras já em fonética → forma canônica (TANGO ALFA MIKE → Tango Alfa Mike)
  out = out.replace(/[A-Za-zÀ-ÿ-]+/g, (w) => {
    const canon = CANON.get(w.toLowerCase());
    return canon ?? w;
  });

  // sequências de letras em caixa alta (códigos de companhia): TAM, GOL, LATAM…
  out = out.replace(/\b([A-Z]{2,4})\b/g, (m) => {
    if (CANON.has(m.toLowerCase())) return m;
    return lettersToPhonetic(m);
  });

  return out.replace(/\s{2,}/g, " ").trim();
}

/** mapa canônico (minúsculo → palavra ICAO padronizada) */
const CANON = new Map(Object.values(ICAO_ALPHABET).map((w) => [w.toLowerCase(), w]));

/** Indicativo falado: "FALCÃO 49" → "Falcão quatro nove" · "TAM3589" → "Tango Alfa Mike três cinco oito nove" */
export function icaoCallsign(callsign: string, lang: AtcLanguage = "pt"): string {
  const cs = callsign.trim();
  if (!cs) return "";
  return cs
    .split(/\s+/)
    .map((part) => {
      if (/^\d{1,3}$/.test(part)) return digitsToWords(part, lang);
      // sequências mistas de letras e dígitos (TAM3589) → fonética + dígitos
      const mixed = part.match(/^([A-Za-z]{3,4})(\d{1,4})$/);
      if (mixed) return `${lettersToPhonetic(mixed[1])} ${digitsToWords(mixed[2], lang)}`;
      if (/^[A-Z]{3,4}$/.test(part)) return lettersToPhonetic(part);
      // matrícula: PT-SOL → "Papa Tango Sierra Oscar Lima"
      if (/^[A-Z]{2}-[A-Z]{3}$/.test(part)) return lettersToPhonetic(part.replace("-", ""));
      // palavra comum (com acento ou não) → capitalização natural para a leitura
      return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
    })
    .join(" ");
}
