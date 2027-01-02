// Fila única de rádio (pura e testável) + perfil de voz dos pilotos ADS-B.
//
// Prioridade: jogador (PTT/transmissão) > torre falando com o jogador >
// tráfego ADS-B. Nada se sobrepõe: quem drena a fila fala um item por vez e
// só começa o próximo quando o anterior termina; durante o PTT do jogador a
// fila segura (não atropela). Itens velhos expiram em vez de tagarelar atrasado.
//
// Voz do piloto ADS-B: masculina, variando por aeronave de forma ESTÁVEL
// (hash do indicativo), sempre em rate 2.0 (pedido do Chris: velocidade
// máxima consistente na torre e nos pilotos; variação só no pitch).
// Preferência por voz pt-BR natural do navegador/sistema; sem ela, o
// chamador usa a voz fluida já existente (/api/tts) acelerada — nunca uma
// voz robótica do sistema só por ser masculina.

export type RadioPriority = "player" | "tower" | "adsb";
const PRIO: Record<RadioPriority, number> = { player: 0, tower: 1, adsb: 2 };

export interface QueuedRadio<T> {
  id: string;
  priority: RadioPriority;
  payload: T;
  enqueuedAt: number;
  /** descarta se não falar até aqui (frase velha não serve) */
  expiresAt: number;
  /** grupo p/ limpar em bloco (ex.: "adsb", icao do aeroporto) */
  tag?: string;
}

export class RadioQueue<T> {
  private items: QueuedRadio<T>[] = [];
  private seq = 0;
  constructor(private maxItems = 12) {}

  get size() { return this.items.length; }

  /** Retorna false se já existe item com o mesmo id (dedupe). */
  enqueue(item: Omit<QueuedRadio<T>, "enqueuedAt"> & { enqueuedAt?: number }): boolean {
    if (this.items.some((i) => i.id === item.id)) return false;
    this.items.push({ ...item, enqueuedAt: item.enqueuedAt ?? Date.now() });
    // teto: descarta primeiro o ADS-B mais antigo, nunca torre/jogador
    while (this.items.length > this.maxItems) {
      const idx = this.items.findIndex((i) => i.priority === "adsb");
      if (idx < 0) break;
      this.items.splice(idx, 1);
    }
    return true;
  }

  /**
   * Próximo item a falar, ou null se a fila deve segurar:
   * - PTT do jogador aberto: segura tudo (não atropela o jogador);
   * - itens expirados são descartados silenciosamente.
   * Dentro da mesma prioridade vale a ordem de chegada; uma troca ADS-B
   * (piloto→torre) entra como dois itens adsb em sequência e não é cortada
   * por outra troca adsb, mas a torre do jogador passa na frente dela.
   */
  next(now: number, opts: { pttOpen?: boolean } = {}): QueuedRadio<T> | null {
    this.items = this.items.filter((i) => i.expiresAt > now);
    if (opts.pttOpen || !this.items.length) return null;
    let best = 0;
    for (let i = 1; i < this.items.length; i++) {
      if (PRIO[this.items[i].priority] < PRIO[this.items[best].priority]) best = i;
    }
    return this.items.splice(best, 1)[0];
  }

  /** Limpa por tag e/ou prioridade (mute, troca de aeroporto, desligar). */
  clear(filter?: { tag?: string; priority?: RadioPriority }): number {
    const before = this.items.length;
    this.items = filter
      ? this.items.filter((i) =>
          (filter.tag == null || i.tag !== filter.tag) &&
          (filter.priority == null || i.priority !== filter.priority))
      : [];
    return before - this.items.length;
  }

  peek(): readonly QueuedRadio<T>[] { return this.items; }
  get seqNext() { return ++this.seq; }
}

// ------------------------------------------------------------------ voz piloto

/** Cadência normal de pessoa (Chris, 02/01/2027: voz de gente normal,
 * sem pitch shift). O antigo 2.0× deixava a voz fininha mesmo com
 * preservesPitch — time-stretch forte afina o timbre. */
export const RADIO_RATE = 1.15;

/** Faixa do controle VELOCIDADE DA VOZ (slider do painel de rádio). */
export const VOICE_RATE_MIN = 0.8;
export const VOICE_RATE_MAX = 1.35;

/**
 * Normaliza a velocidade da voz escolhida pelo usuário. Valor salvo
 * antigo fora da faixa (o 2.0 da era da voz fininha) volta p/ a
 * cadência normal em vez de ficar preso no teto; dentro da faixa,
 * respeita o slider. Vale p/ TODOS os caminhos de fala (fluida,
 * processador de rádio e TTS nativo) — antes só o fallback nativo
 * lia o slider e o controle parecia não funcionar (Chris, 02/01/2027).
 */
export function clampVoiceRate(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n) || n > VOICE_RATE_MAX) return RADIO_RATE;
  return Math.min(VOICE_RATE_MAX, Math.max(VOICE_RATE_MIN, n));
}

export interface VoiceLike {
  name: string;
  lang: string;
  voiceURI: string;
}

export interface PilotVoiceProfile {
  /** voz do navegador escolhida (null = usar a voz fluida existente) */
  voiceURI: string | null;
  /** sempre 1: sem pitch shift nenhum (Chris, 02/01/2027) */
  pitch: number;
  /** cadência normal (RADIO_RATE) */
  rate: number;
  source: "natural-masculina" | "natural-pt" | "fluida-existente";
}

const MALE_NAMES = /\b(ant[oô]nio|daniel|felipe|ricardo|jorge|paulo|carlos|fernando|roberto|marcos|andré|andre|thiago|bruno|rafael|lucas|pedro|joão|joao|miguel|davi|gabriel|henrique|leonardo|fábio|fabio|rodrigo|alexandre|eduardo|gustavo|vitor|victor|hugo|otávio|otavio|donato|nicolau|valter|walter)\b/i;
const FEMALE_NAMES = /\b(francisca|thalita|maria|ana|luciana|fernanda|camila|juliana|patrícia|patricia|aline|bruna|carla|débora|debora|elaine|fabiana|gabriela|helena|isabela|joana|karina|larissa|mariana|natália|natalia|paula|renata|sandra|tatiana|vanessa|vitória|vitoria|yara|letícia|leticia|raquel|simone|cláudia|claudia|mônica|monica|cristina|adriana|beatriz|daniela|eduarda|flávia|flavia|giovana|heloísa|heloisa|ingrid|jaqueline|kelly|luana|michele|nádia|nadia|olívia|olivia|priscila|rosana|silvana|tânia|tania|ursula|vera|wanda|xuxa|yasmin|zelia|zélia)\b/i;
/** vozes neurais/naturais conhecidas (Edge/Chrome/sistema moderno) */
const NATURAL = /natural|neural|online|premium|enhanced|google/i;
/** vozes sabidamente robóticas/antigas — evitar mesmo sendo masculinas */
const ROBOTIC = /espeak|festival|flite|pico|sapi|desktop|compact|eloquence/i;

export const isPtVoice = (v: VoiceLike) => v.lang.toLowerCase().replace("_", "-").startsWith("pt");
export const isMaleVoice = (v: VoiceLike) => MALE_NAMES.test(v.name) && !FEMALE_NAMES.test(v.name);
export const isNaturalVoice = (v: VoiceLike) => NATURAL.test(v.name) && !ROBOTIC.test(v.name);

/** hash estável do indicativo (mesma aeronave = mesma voz sempre) */
export function callsignHash(callsign: string): number {
  let h = 2166136261;
  for (const ch of callsign.toUpperCase().trim()) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Perfil de voz do piloto de uma aeronave ADS-B.
 * 1) voz pt natural masculina do navegador (varia entre as disponíveis);
 * 2) voz pt natural qualquer, pitch mais baixo p/ soar masculina;
 * 3) nenhuma natural: voiceURI null → chamador usa a voz fluida já
 *    existente (/api/tts + efeito de rádio leve) em rate 2.0, em vez de
 *    uma voz robótica do sistema.
 * Pitch varia por indicativo; rate é sempre 2.0.
 */
export function pilotVoiceProfile(callsign: string, voices: VoiceLike[], lang: "pt" | "en" | "es" = "pt"): PilotVoiceProfile {
  const h = callsignHash(callsign);
  const pitch = 1; // sem pitch shift: masc./fem. vem da voz escolhida
  // voz no idioma de quem fala (ATC pt/en/es/misturado)
  const pt = voices.filter((v) => v.lang.toLowerCase().replace("_", "-").startsWith(lang));
  const naturalMale = pt.filter((v) => isNaturalVoice(v) && isMaleVoice(v));
  if (naturalMale.length) {
    return { voiceURI: naturalMale[h % naturalMale.length].voiceURI, pitch, rate: RADIO_RATE, source: "natural-masculina" };
  }
  const naturalPt = pt.filter((v) => isNaturalVoice(v));
  if (naturalPt.length) {
    return { voiceURI: naturalPt[h % naturalPt.length].voiceURI, pitch, rate: RADIO_RATE, source: "natural-pt" };
  }
  return { voiceURI: null, pitch, rate: RADIO_RATE, source: "fluida-existente" };
}
