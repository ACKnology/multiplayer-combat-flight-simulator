// Controle de tráfego aéreo — respostas com dados reais do aeródromo no
// idioma da estação (pt/en/es ou misturado — Chris, 02/01/2027). No
// misturado cada estação (aeródromo+canal) tem seu idioma consistente;
// a fala dirigida ao jogador vem nesse idioma. Nome próprio de
// aeródromo/callsign não traduz; intenção do jogador é reconhecida nos
// três idiomas (ele pode pedir em qualquer um).
import { qnhNow, windFor, type Airport } from "@/sim/airports";
import { icaoCallsign } from "@/lib/atc/phonetic";
import {
  atcStationLabel, atcStationName, normalizeAtcLanguageMode, resolveAtcLanguage,
  type AtcLanguage, type AtcLanguageMode,
} from "@/lib/atc/language";

type Clearance = { taxi: boolean; takeoff: boolean; landing: boolean; airspace: boolean };
const state = new Map<string, Clearance>();

function clearanceOf(id: string): Clearance {
  let c = state.get(id);
  if (!c) {
    c = { taxi: false, takeoff: false, landing: false, airspace: false };
    state.set(id, c);
    if (state.size > 5000) state.delete(state.keys().next().value as string);
  }
  return c;
}

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

function squawk(id: string) {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `4${(h % 8)}${((h >> 3) % 8)}${((h >> 6) % 8)}`;
}

export function atcName(channel: string, ap: Airport, lang: AtcLanguage = "pt") {
  return atcStationLabel(channel, ap.atcName, ap.appName, lang);
}

export function atcReply(
  playerId: string, callsign: string, channel: string, raw: string, ap: Airport, runway: string,
  wx?: { wind?: string; qnh?: number },
  langMode: AtcLanguageMode = "pt"
): { text: string; lang: AtcLanguage } | null {
  const mode = normalizeAtcLanguageMode(langMode);
  const lang = resolveAtcLanguage(mode, `${ap.icao}:${channel}`);
  const t = norm(raw);
  const c = clearanceOf(playerId);
  const cs = callsign.toUpperCase();
  // o controlador fala o indicativo no dialeto aeronáutico (ICAO)
  const spoken = icaoCallsign(callsign, lang);
  const w = wx?.wind ?? windFor(runway);
  const q = wx?.qnh ?? qnhNow();
  const sq = squawk(playerId);
  const twr = atcStationName("tower", ap.atcName, ap.appName, lang);
  const gnd = atcStationName("ground", ap.atcName, ap.appName, lang);
  const rwy = lang === "en" ? `runway ${runway}` : `pista ${runway}`;
  const wind = lang === "en" ? `wind ${w}` : lang === "es" ? `viento ${w}` : `vento ${w}`;
  const reply = (text: string) => ({ text, lang });
  const pick = (pt: string, en: string, es: string) => (lang === "en" ? en : lang === "es" ? es : pt);

  if (channel === "ground") {
    if (/(taxi|tax[ie]ar|taxiamento|rolar|pronto para decolagem|rodaje|listo para despegar|ready for departure)/.test(t)) {
      c.taxi = true;
      return reply(pick(
        `${spoken}, ${gnd}, autorizado táxi para o ponto de espera da pista ${runway} via taxiway paralela. QNH ${q}, vento ${w}. Chame a ${twr} em ${ap.freqs.twr} quando pronto.`,
        `${spoken}, ${gnd}, taxi to holding point ${rwy} via parallel taxiway. QNH ${q}, ${wind}. Contact ${twr} on ${ap.freqs.twr} when ready.`,
        `${spoken}, ${gnd}, ruede al punto de espera de la pista ${runway} por la calle de rodaje paralela. QNH ${q}, viento ${w}. Llame a ${twr} en ${ap.freqs.twr} cuando esté listo.`,
      ));
    }
    if (/(acion|partida|ligar|motor|startup|push|puesta en marcha|arranque|encendido)/.test(t)) {
      return reply(pick(
        `${spoken}, ${gnd}, acionamento autorizado, transponder ${sq}. Informe pronto para o táxi.`,
        `${spoken}, ${gnd}, start up approved, squawk ${sq}. Report ready for taxi.`,
        `${spoken}, ${gnd}, puesta en marcha autorizada, transpondedor ${sq}. Informe listo para rodar.`,
      ));
    }
    if (/(rearm|reabastec|combustivel|munic|rearm|refuel|repost)/.test(t)) {
      return reply(pick(
        `${spoken}, ${gnd}, taxie para o pátio e aplique o freio de estacionamento; a equipe de solo fará reabastecimento e rearme.`,
        `${spoken}, ${gnd}, taxi to the apron and set parking brake; ground crew will refuel and rearm.`,
        `${spoken}, ${gnd}, ruede a la plataforma y ponga el freno de estacionamiento; el equipo de tierra repostará y rearmará.`,
      ));
    }
    return reply(pick(
      `${spoken}, ${gnd}, prossiga. Para sair, solicite "táxi pista ${runway}". QNH ${q}, vento ${w}.`,
      `${spoken}, ${gnd}, go ahead. To depart, request "taxi ${rwy}". QNH ${q}, ${wind}.`,
      `${spoken}, ${gnd}, prosiga. Para salir, solicite "rodaje pista ${runway}". QNH ${q}, viento ${w}.`,
    ));
  }

  if (channel === "tower") {
    if (/(mayday|emergencia|pan pan|fogo a bordo|pane|falha|fire on board|fuego a bordo|emergency)/.test(t)) {
      c.landing = true;
      return reply(pick(
        `MAYDAY recebido, ${cs}. ${twr}: todas as pistas livres para você, pista ${runway} preferencial, vento ${w}. Bombeiros e resgate em prontidão. Informe combustível e pessoas a bordo.`,
        `MAYDAY received, ${cs}. ${twr}: all runways are clear for you, ${rwy} preferred, ${wind}. Fire and rescue standing by. Report fuel and souls on board.`,
        `MAYDAY recibido, ${cs}. ${twr}: todas las pistas libres para usted, pista ${runway} preferente, viento ${w}. Bomberos y rescate en alerta. Informe combustible y personas a bordo.`,
      ));
    }
    if (/(toque e arremetida|touch|toque|toma y despegue)/.test(t)) {
      c.landing = true;
      return reply(pick(
        `${spoken}, ${twr}, pista ${runway}, vento ${w}, autorizado toque e arremetida. Mantenha o circuito pela esquerda.`,
        `${spoken}, ${twr}, ${rwy}, ${wind}, cleared touch and go. Remain in left traffic.`,
        `${spoken}, ${twr}, pista ${runway}, viento ${w}, autorizado toma y despegue. Mantenga el circuito por la izquierda.`,
      ));
    }
    if (/(passagem baixa|rasante|low pass|fly ?by|pasada baja)/.test(t)) {
      c.airspace = true;
      return reply(pick(
        `${spoken}, ${twr}, autorizado passagem baixa sobre a pista ${runway}, mínimo 300 pés, após a passagem curva à esquerda. Show liberado!`,
        `${spoken}, ${twr}, cleared low pass over ${rwy}, minimum 300 feet, after the pass turn left. Show approved!`,
        `${spoken}, ${twr}, autorizada pasada baja sobre la pista ${runway}, mínimo 300 pies, después de la pasada vire a la izquierda. ¡Espectáculo autorizado!`,
      ));
    }
    if (/(decol|decolar|takeoff|alinhar|pronto|despeg|ready)/.test(t)) {
      if (!c.taxi) return reply(pick(
        `${spoken}, ${twr}, negativo. Solicite primeiro o táxi com o ${gnd} em ${ap.freqs.gnd}.`,
        `${spoken}, ${twr}, negative. Request taxi first with ${gnd} on ${ap.freqs.gnd}.`,
        `${spoken}, ${twr}, negativo. Solicite primero el rodaje con ${gnd} en ${ap.freqs.gnd}.`,
      ));
      c.takeoff = true;
      c.airspace = true;
      return reply(pick(
        `${spoken}, ${twr}, vento ${w}, pista ${runway}, AUTORIZADO DECOLAR. Após a decolagem, contate ${ap.appName} em ${ap.freqs.app}.`,
        `${spoken}, ${twr}, ${wind}, ${rwy}, CLEARED FOR TAKEOFF. After departure, contact ${ap.appName} on ${ap.freqs.app}.`,
        `${spoken}, ${twr}, viento ${w}, pista ${runway}, AUTORIZADO A DESPEGAR. Después del despegue, contacte ${ap.appName} en ${ap.freqs.app}.`,
      ));
    }
    if (/(pouso|pousar|final|aterr|landing|aterriz)/.test(t)) {
      c.landing = true;
      return reply(pick(
        `${spoken}, ${twr}, pista ${runway}, vento ${w}, AUTORIZADO POUSO. Reporte trem baixado e travado. QNH ${q}.`,
        `${spoken}, ${twr}, ${rwy}, ${wind}, CLEARED TO LAND. Report gear down and locked. QNH ${q}.`,
        `${spoken}, ${twr}, pista ${runway}, viento ${w}, AUTORIZADO A ATERRIZAR. Informe tren abajo y asegurado. QNH ${q}.`,
      ));
    }
    if (/(zona|entrada|ingresso|espaco|transito|cruz|ingreso|zone|entry)/.test(t)) {
      c.airspace = true;
      return reply(pick(
        `${spoken}, ${twr}, autorizado ingresso na zona de controle, mantenha 2.500 pés ou abaixo até avistar o aeródromo, transponder ${sq}.`,
        `${spoken}, ${twr}, cleared into the control zone, maintain 2500 feet or below until the airfield is in sight, squawk ${sq}.`,
        `${spoken}, ${twr}, autorizado ingreso a la zona de control, mantenga 2500 pies o menos hasta avistar el aeródromo, transpondedor ${sq}.`,
      ));
    }
    if (/(area de tiro|tiro|armas|bomba|missil|alvo|engaj|firing|weapons|armas|blanco)/.test(t)) {
      return reply(pick(
        `${spoken}, ${twr}, área de tiro ATIVA a 7 km à direita do eixo da pista ${runway}. Armamento livre somente além de 5 km do aeródromo — cuidado com o tráfego civil no circuito.`,
        `${spoken}, ${twr}, firing range ACTIVE 7 km right of the ${rwy} centerline. Weapons free only beyond 5 km from the airfield — watch civil traffic in the pattern.`,
        `${spoken}, ${twr}, zona de tiro ACTIVA a 7 km a la derecha del eje de la pista ${runway}. Armamento libre solo más allá de 5 km del aeródromo — cuidado con el tránsito civil en el circuito.`,
      ));
    }
    if (/(radio|checagem|check|copia|escuta|qsl|radio check|prueba de radio)/.test(t)) return reply(pick(
      `${spoken}, ${twr}, copiando 5 por 5.`,
      `${spoken}, ${twr}, reading you five by five.`,
      `${spoken}, ${twr}, copiando cinco por cinco.`,
    ));
    return reply(pick(
      `${spoken}, ${twr}, prossiga. Disponível: decolagem, pouso, toque e arremetida, passagem baixa, ingresso na zona, área de tiro. Vento ${w}, QNH ${q}.`,
      `${spoken}, ${twr}, go ahead. Available: takeoff, landing, touch and go, low pass, zone entry, firing range. Wind ${w}, QNH ${q}.`,
      `${spoken}, ${twr}, prosiga. Disponible: despegue, aterrizaje, toma y despegue, pasada baja, ingreso a la zona, zona de tiro. Viento ${w}, QNH ${q}.`,
    ));
  }

  if (channel === "approach") {
    if (/(vetor|ils|aproxima|descida|descer|radar|rnav|vectors|descenso|descender)/.test(t)) {
      c.landing = true;
      c.airspace = true;
      return reply(pick(
        `${spoken}, ${ap.appName}, contato radar. Vetores para ILS pista ${runway}: desça e mantenha 3.000 pés, reduza 180 nós, curso de aproximação final. Chame a ${twr} em ${ap.freqs.twr} estabelecido no localizador.`,
        `${spoken}, ${ap.appName}, radar contact. Vectors for ILS ${rwy}: descend and maintain 3000 feet, reduce speed 180 knots, final approach course. Contact ${twr} on ${ap.freqs.twr} established on the localizer.`,
        `${spoken}, ${ap.appName}, contacto radar. Vectores para ILS pista ${runway}: descienda y mantenga 3000 pies, reduzca a 180 nudos, rumbo de aproximación final. Llame a ${twr} en ${ap.freqs.twr} establecido en el localizador.`,
      ));
    }
    c.airspace = true;
    return reply(pick(
      `${spoken}, ${ap.appName}, identificado radar, transponder ${sq}, QNH ${q}. Informe intenções ou solicite vetores ILS.`,
      `${spoken}, ${ap.appName}, radar identified, squawk ${sq}, QNH ${q}. Report intentions or request ILS vectors.`,
      `${spoken}, ${ap.appName}, identificado radar, transpondedor ${sq}, QNH ${q}. Informe intenciones o solicite vectores ILS.`,
    ));
  }

  return null;
}
