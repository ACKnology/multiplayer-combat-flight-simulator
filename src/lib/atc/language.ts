// Idioma do ATC (Chris, 02/01/2027): Português / English / Español /
// Mixed (misturado). No misturado, cada estação (torre/solo/aproximação
// de cada aeródromo) e cada aeronave tem SEU idioma, consistente —
// derivado por hash estável da identidade, então a mesma estação/
// aeronave nunca troca de idioma no meio da conversa nem entre sessões,
// e o tráfego ao redor alterna pt/en/es como num espaço aéreo
// internacional. A fala dirigida ao jogador vem no idioma da estação
// que fala, que pode ser qualquer um dos três.

export type AtcLanguage = "pt" | "en" | "es";
export type AtcLanguageMode = AtcLanguage | "mixed";

export const ATC_LANGUAGE_MODES: AtcLanguageMode[] = ["pt", "en", "es", "mixed"];

export function normalizeAtcLanguageMode(v: unknown): AtcLanguageMode {
  return v === "en" || v === "es" || v === "mixed" ? v : "pt";
}

/** tag BCP-47 p/ TTS/reconhecimento de voz */
export function atcLangTag(lang: AtcLanguage): string {
  return lang === "en" ? "en-US" : lang === "es" ? "es-ES" : "pt-BR";
}

/** hash estável (FNV-1a) da identidade da estação/aeronave */
export function atcStationHash(key: string): number {
  let h = 0x811c9dc5;
  const s = key.trim().toUpperCase();
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Idioma de quem fala. Fora do misturado é o idioma escolhido; no
 * misturado, o hash da identidade (callsign da aeronave, hex ADS-B ou
 * "ICAO:canal" da estação) fixa pt/en/es p/ aquela estação/aeronave.
 */
export function resolveAtcLanguage(mode: AtcLanguageMode, speakerKey: string): AtcLanguage {
  if (mode !== "mixed") return mode;
  const langs: AtcLanguage[] = ["pt", "en", "es"];
  return langs[atcStationHash(speakerKey) % 3];
}

/** nome da estação no idioma dela (nome próprio do aeródromo não traduz) */
export function atcStationName(channel: string, atcName: string, appName: string, lang: AtcLanguage): string {
  if (channel === "ground") return lang === "en" ? `${atcName} Ground` : lang === "es" ? `Rodaje ${atcName}` : `Solo ${atcName}`;
  if (channel === "approach") return appName;
  return lang === "en" ? `${atcName} Tower` : `Torre ${atcName}`;
}

/** rótulo da estação em caixa alta p/ a lista do rádio */
export function atcStationLabel(channel: string, atcName: string, appName: string, lang: AtcLanguage): string {
  return atcStationName(channel, atcName, appName, lang).toUpperCase();
}

/**
 * Traduz as frases-padrão do tráfego (NPC do circuito, cópia ADS-B
 * rompida, advertências da torre do motor) geradas em pt-BR p/ o idioma
 * de quem fala. Fragmentos conhecidos, do mais longo p/ o mais curto;
 * callsign, pista, frequência e nome próprio passam intactos. Texto
 * livre (chat de outro jogador, mensagem MCP escrita por IA) sem
 * fragmento conhecido sai como veio.
 */
const FRAGMENTS: [string, string, string][] = [
  // [pt, en, es]
  ["no ponto de espera da pista", "holding short of runway", "en el punto de espera de la pista"],
  ["pronto para decolagem", "ready for departure", "listo para despegar"],
  ["autorizado alinhar e decolar", "cleared for takeoff", "autorizado a despegar"],
  ["após a decolagem curva à esquerda, mantenha o circuito de tráfego", "after departure turn left, remain in the traffic pattern", "después del despegue vire a la izquierda, mantenga el circuito de tránsito"],
  ["na perna do vento, trem baixado e travado, pouso completo", "downwind, gear down and locked, full stop", "en viento en cola, tren abajo y asegurado, aterrizaje completo"],
  ["autorizado pouso", "cleared to land", "autorizado a aterrizar"],
  ["livre a próxima à direita, chame o Solo", "vacate at the next right, contact Ground", "libere por la próxima a la derecha, llame a Rodaje"],
  ["Bem-vindo", "Welcome", "Bienvenido"],
  ["mantendo posição, pista livre p/", "holding position, runway clear for", "manteniendo posición, pista libre para"],
  ["ARREMETA! Pista liberada p/", "GO AROUND! Runway cleared for", "¡MOTOR Y AL AIRE! Pista liberada para"],
  ["em emergência", "in emergency", "en emergencia"],
  ["Arremetendo, abrindo caminho p/ a emergência", "Going around, clearing the way for the emergency", "Motor y al aire, abriendo camino para la emergencia"],
  ["ARREMETA! Pista ocupada. Suba e mantenha o circuito", "GO AROUND! Runway occupied. Climb and remain in the pattern", "¡MOTOR Y AL AIRE! Pista ocupada. Suba y mantenga el circuito"],
  ["ARREMETA! Tráfego à frente na final", "GO AROUND! Traffic ahead on final", "¡MOTOR Y AL AIRE! Tránsito adelante en final"],
  ["arremetendo, aproximação instável", "going around, unstable approach", "motor y al aire, aproximación inestable"],
  ["suba e mantenha o circuito", "climb and remain in the pattern", "suba y mantenga el circuito"],
  ["Arremetendo", "Going around", "Motor y al aire"],
  ["no granizo durante a emergência", "in hail during the emergency", "en granizo durante la emergencia"],
  ["no granizo! Saindo da célula", "in hail! Leaving the cell", "¡en granizo! Saliendo de la célula"],
  ["wind shear na final da alternativa", "wind shear on final to the alternate", "wind shear en final del alterno"],
  ["wind shear na final", "wind shear on final", "wind shear en final"],
  ["com gelo severo, anti-gelo ligado, descendo p/ ar quente", "severe icing, anti-ice on, descending to warm air", "hielo severo, antihielo conectado, descendiendo a aire cálido"],
  ["com gelo severo, anti-gelo ligado", "severe icing, anti-ice on", "hielo severo, antihielo conectado"],
  ["atingido por raio, rádio instável", "struck by lightning, radio unstable", "impactado por un rayo, radio inestable"],
  ["no solo, toque firme. Solicito inspeção no pátio", "on the ground, firm touchdown. Requesting inspection on the apron", "en tierra, toque firme. Solicito inspección en la plataforma"],
  ["no solo, toque firme. Solicito inspeção e resgate no pátio", "on the ground, firm touchdown. Requesting inspection and rescue on the apron", "en tierra, toque firme. Solicito inspección y rescate en la plataforma"],
  ["declarando emergência, pouso forçado na pista", "declaring emergency, forced landing on runway", "declarando emergencia, aterrizaje forzoso en la pista"],
  ["liberada, equipes acionadas. Boa sorte", "cleared, emergency crews alerted. Good luck", "liberada, equipos alertados. Buena suerte"],
  ["Atenção todas as estações:", "Attention all stations:", "Atención todas las estaciones:"],
  ["atingido! Emergência no setor, equipes de resgate acionadas", "hit! Emergency in the sector, rescue crews alerted", "¡impactado! Emergencia en el sector, equipos de rescate alertados"],
  ["cessar fogo!", "cease fire!", "¡cese el fuego!"],
  ["é tráfego civil real identificado e estamos em paz. Afaste-se", "is identified real civil traffic and we are at peace. Move away", "es tránsito civil real identificado y estamos en paz. Aléjese"],
  ["você está atirando numa aeronave em emergência declarada. Cessar fogo — última advertência", "you are firing on an aircraft in declared emergency. Cease fire — final warning", "está disparando a una aeronave en emergencia declarada. Cese el fuego — última advertencia"],
  ["CESSAR FOGO IMEDIATAMENTE! Você atingiu", "CEASE FIRE IMMEDIATELY! You hit", "¡CESE EL FUEGO INMEDIATAMENTE! Impactó a"],
  ["Isto será reportado ao comando", "This will be reported to command", "Esto será reportado al comando"],
  ["aeronave sem autorização na zona de controle! Identifique-se e solicite decolagem ou entrada na zona", "aircraft without clearance in the control zone! Identify yourself and request takeoff or zone entry", "¡aeronave sin autorización en la zona de control! Identifíquese y solicite despegue o ingreso a la zona"],
  ["sem motor a alternativa passa a ser", "with engine out the alternate is now", "sin motor el alterno pasa a ser"],
  ["liberada. Planeie direto", "cleared. Glide direct", "liberada. Planee directo"],
  ["torre chamando...", "tower calling...", "torre llamando..."],
  ["responda. Atenção tráfego: perdemos contato com a emergência", "respond. Attention traffic: we have lost contact with the emergency", "responda. Atención tránsito: perdimos contacto con la emergencia"],
  ["aeronave estabilizada, seguindo p/", "aircraft stabilized, proceeding to", "aeronave estabilizada, siguiendo a"],
  ["tentando manter controle, rumo a", "trying to maintain control, heading to", "tratando de mantener el control, rumbo a"],
  ["mantenha espera descendo ao lado do fixo final até interceptar a rampa. Pista continua liberada", "hold descending beside the final fix until intercepting the glidepath. Runway remains cleared", "mantenga espera descendiendo junto al fijo final hasta interceptar la senda. La pista sigue liberada"],
  ["saindo da espera, interceptando a final da pista", "leaving the hold, intercepting final for runway", "saliendo de la espera, interceptando la final de la pista"],
  ["arremetendo, aproximação não estabilizada. Nova tentativa p/ a pista", "going around, unstable approach. Another attempt for runway", "motor y al aire, aproximación no estabilizada. Nuevo intento para la pista"],
  ["no solo, pouso forçado fora de pista. Solicito resgate", "on the ground, forced landing off runway. Requesting rescue", "en tierra, aterrizaje forzoso fuera de pista. Solicito rescate"],
  ["no solo na pista", "on the ground on runway", "en tierra en la pista"],
  ["Obrigado pela prioridade", "Thank you for the priority", "Gracias por la prioridad"],
  ["motores cortando. Equipes podem aproximar", "engines shutting down. Crews may approach", "motores apagándose. Los equipos pueden acercarse"],
  ["sem combustível, motor apagou. Planeando p/", "out of fuel, engine flamed out. Gliding to", "sin combustible, motor apagado. Planeando a"],
  ["com fogo no", "with fire in the", "con fuego en el"],
  ["fogo se espalhando p/ o", "fire spreading to the", "fuego propagándose al"],
  ["perdi o", "I lost the", "perdí el"],
  ["crítico!", "critical!", "¡crítico!"],
  ["no pátio de", "on the apron at", "en la plataforma de"],
  ["pista", "runway", "pista"],
  ["vento", "wind", "viento"],
  ["Torre", "Tower", "Torre"],
  ["TORRE", "TOWER", "TORRE"],
];

export function translateRadioText(text: string, lang: AtcLanguage): string {
  if (lang === "pt" || !text) return text;
  let out = text;
  for (const [pt, en, es] of FRAGMENTS) {
    if (out.includes(pt)) out = out.split(pt).join(lang === "en" ? en : es);
  }
  return out;
}

/**
 * Voz de quem fala (Chris, 02/01/2027): masculino/feminino misturados
 * por controlador e por piloto, consistente por estação/aeronave —
 * cada um com sua voz, como no tráfego real. O hash da identidade fixa
 * gênero e um tom próprio dentro da faixa do gênero; a síntese usa a
 * voz neural do gênero (Azure, se configurado) e o DSP de rádio aplica
 * o pitchFactor sobre qualquer voz, então mesmo na voz fluida de
 * fallback cada estação/aeronave soa distinta — sempre com efeito de
 * rádio por cima.
 */
export interface AtcSpeakerVoice {
  gender: "male" | "female";
  /** multiplicador de tom no DSP (masc. <1 grave, fem. >1 agudo) */
  pitchFactor: number;
}

export function atcSpeakerVoice(speakerKey: string): AtcSpeakerVoice {
  const h = atcStationHash(speakerKey);
  const gender = (h >> 8) & 1 ? "female" : "male";
  // SEM pitch shift (Chris, 02/01/2027: voz de gente normal). O fator
  // antigo (masc. 0,86–0,96 / fem. 1,04–1,14) multiplicava a cadência
  // 2.0× e virava pitch-shift no caminho de buffer — voz fininha.
  return { gender, pitchFactor: 1 };
}
