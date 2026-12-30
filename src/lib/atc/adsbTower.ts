// Torre do simulador controlando também o tráfego ADS-B real que se aproxima
// do aeroporto ativo. Módulo PURO e testável: recebe contatos já normalizados
// (liveTraffic.approachContacts) e decide, com histerese + cooldown, quando a
// torre fala e o piloto responde (readback curto). Não inventa fase: cada
// frase exige dados que sustentam a fase (distância, altura sobre o campo,
// razão vertical, rumo em relação ao aeroporto/pista, solo).
//
// Isto NÃO é a torre conversacional com LLM (guardada) nem o ATC ao vivo
// (Broadcastify): é o ATC do simulador, módulo distinto.

export interface AdsbTowerContact {
  hex: string;
  callsign: string;
  altFt: number;
  gsKt: number;
  vsFpm: number;
  trackDeg: number;
  onGround: boolean;
  /** distância horizontal ao aeroporto ativo (km) */
  distAirportKm: number;
  /** rumo do avião para o aeroporto (graus) */
  bearingToAirportDeg: number;
  /** sobre a pista ativa (dentro do retângulo da pista) */
  onRunway?: boolean;
  /** rumo da cabeceira ativa (graus) */
  runwayHeadingDeg?: number;
  /** já esteve voando nesta sessão (distingue pouso de saída) */
  wasAirborne?: boolean;
  /** idade do último fix ADS-B (s); sintético = continuação do simulador */
  ageSec?: number;
  synthetic?: boolean;
}

export type AdsbTowerPhase = "approach" | "final" | "rollout" | "takeoff" | "climb";

export interface AdsbTowerContext {
  /** nome falado da torre, ex.: "Guarulhos" */
  towerName: string;
  runway: string;
  wind: string;
  appName: string;
  appFreq: string;
  groundFreq: string;
  elevFt: number;
  /** jogador ocupando a pista ativa (torre manda liberar) */
  playerOnRunway?: boolean;
  playerCallsign?: string;
}

export interface TowerExchange {
  hex: string;
  callsign: string;
  phase: AdsbTowerPhase;
  sequence?: number;
  /** quem fala primeiro: na final é o piloto que chama */
  first: "pilot" | "tower";
  pilotText: string;
  towerText: string;
  /** readback do piloto após a instrução (quando a torre fala primeiro) */
  readbackText?: string;
}

const angDiff = (a: number, b: number) => {
  const d = Math.abs(((a - b) % 360 + 360) % 360);
  return d > 180 ? 360 - d : d;
};

/**
 * Glide slope só é afirmado quando alinhamento, descida e distância sustentam:
 * rumo para o aeroporto (±25°), 4–14 km, altura compatível com rampa de ~3°
 * (172 ft/km) dentro de 0,55–1,6×, descendo entre 300 e 1.400 fpm.
 */
export function onGlideSlope(c: AdsbTowerContact, elevFt: number): boolean {
  if (c.onGround) return false;
  const agl = c.altFt - elevFt;
  const expected = c.distAirportKm * 172;
  return (
    c.distAirportKm >= 4 && c.distAirportKm <= 14 &&
    angDiff(c.trackDeg, c.bearingToAirportDeg) <= 25 &&
    c.vsFpm <= -300 && c.vsFpm >= -1400 &&
    c.gsKt >= 80 && c.gsKt <= 220 &&
    agl >= expected * 0.55 && agl <= expected * 1.6 + 200
  );
}

/**
 * Fase detectável do contato, ou null quando o dado não sustenta nenhuma.
 * `prev` aplica histerese: quem já estava em aproximação continua até sair
 * bem da faixa, em vez de piscar entre fases a cada fix.
 */
export function detectPhase(
  c: AdsbTowerContact,
  elevFt: number,
  prev?: AdsbTowerPhase | null
): AdsbTowerPhase | null {
  if (!c.callsign || c.distAirportKm > 40) return null;
  if ((c.ageSec ?? 0) > 25 && !c.synthetic) return null; // fix velho: não afirmar
  const agl = c.altFt - elevFt;
  const toAirport = angDiff(c.trackDeg, c.bearingToAirportDeg);
  const rwyAlign = c.runwayHeadingDeg != null ? angDiff(c.trackDeg, c.runwayHeadingDeg) : null;

  if (c.onGround) {
    // pousou e está desacelerando na pista / saindo dela
    if (c.wasAirborne && c.gsKt >= 20 && c.gsKt <= 170 && c.distAirportKm <= 4) return "rollout";
    // alinhado na pista ativa, parado ou iniciando a corrida
    if (c.onRunway && !c.wasAirborne && c.gsKt <= 130 && (rwyAlign == null || rwyAlign <= 30)) return "takeoff";
    return null;
  }
  if (c.gsKt < 45) return null; // helicóptero parado no ar / dado fraco: não inventar

  // reta final: perto, baixo, descendo e rumo ao aeroporto
  const finalMaxDist = prev === "final" ? 13 : 11;
  const finalMaxAgl = prev === "final" ? 2400 : 2000;
  if (
    c.distAirportKm <= finalMaxDist && c.distAirportKm >= 0.8 &&
    agl <= finalMaxAgl && agl >= -100 &&
    toAirport <= 40 && c.gsKt <= 230 &&
    (c.vsFpm < -80 || agl < 700)
  ) return "final";

  // subida após decolagem: baixo, subindo forte e afastando do aeroporto
  if (agl <= 3500 && agl >= 150 && c.vsFpm >= 450 && c.distAirportKm <= 22 && toAirport >= 100) return "climb";

  // aproximação: descendo (ou já baixo) em direção ao aeroporto
  const appMaxDist = prev === "approach" || prev === "final" ? 36 : 30;
  const appMaxAgl = prev === "approach" ? 7500 : 6500;
  if (
    c.distAirportKm <= appMaxDist && c.distAirportKm > 6 &&
    agl <= appMaxAgl && agl >= 300 &&
    toAirport <= 70 && c.gsKt <= 300 &&
    (c.vsFpm <= -150 || agl <= 3000)
  ) return "approach";

  return null;
}

interface HexState {
  candidate: AdsbTowerPhase | null;
  candidateCount: number;
  announced: Map<string, number>;
  lastExchangeAt: number;
  lastSeenAt: number;
}

export interface AdsbTowerOptions {
  /** intervalo mínimo entre trocas com ADS-B (anti-tagarelice) */
  minIntervalMs?: number;
  /** intervalo mínimo para o mesmo avião */
  perAircraftMs?: number;
  /** cooldown por avião+fase */
  phaseCooldownMs?: number;
  /** ticks seguidos na mesma fase antes de falar (histerese temporal) */
  confirmTicks?: number;
}

const PHASE_PRIORITY: Record<AdsbTowerPhase, number> = {
  final: 0, rollout: 1, takeoff: 2, approach: 3, climb: 4,
};

/**
 * Diretor da torre ADS-B: a cada tick devolve NO MÁXIMO uma troca
 * (piloto↔torre), respeitando confirmação de fase, cooldowns e sequência
 * por distância entre quem está em aproximação/final para a mesma pista.
 */
export class AdsbTowerDirector {
  private state = new Map<string, HexState>();
  private lastExchangeAt = -Infinity;
  private readonly minIntervalMs: number;
  private readonly perAircraftMs: number;
  private readonly phaseCooldownMs: number;
  private readonly confirmTicks: number;

  constructor(opts: AdsbTowerOptions = {}) {
    this.minIntervalMs = opts.minIntervalMs ?? 20000;
    this.perAircraftMs = opts.perAircraftMs ?? 45000;
    this.phaseCooldownMs = opts.phaseCooldownMs ?? 300000;
    this.confirmTicks = opts.confirmTicks ?? 2;
  }

  reset() {
    this.state.clear();
    this.lastExchangeAt = -Infinity;
  }

  tick(contacts: AdsbTowerContact[], ctx: AdsbTowerContext, now: number): TowerExchange[] {
    // limpa quem sumiu há mais de 3 min
    for (const [hex, st] of this.state) {
      if (now - st.lastSeenAt > 180000) this.state.delete(hex);
    }
    const phases = new Map<string, AdsbTowerPhase>();
    for (const c of contacts) {
      let st = this.state.get(c.hex);
      if (!st) {
        st = { candidate: null, candidateCount: 0, announced: new Map(), lastExchangeAt: -Infinity, lastSeenAt: now };
        this.state.set(c.hex, st);
      }
      st.lastSeenAt = now;
      const phase = detectPhase(c, ctx.elevFt, st.candidate);
      if (phase && phase === st.candidate) st.candidateCount++;
      else { st.candidate = phase; st.candidateCount = phase ? 1 : 0; }
      if (phase) phases.set(c.hex, phase);
    }

    // sequência de pouso: aproximação+final ordenados por distância
    const landing = contacts
      .filter((c) => phases.get(c.hex) === "approach" || phases.get(c.hex) === "final")
      .sort((a, b) => a.distAirportKm - b.distAirportKm);
    const sequenceOf = new Map(landing.map((c, i) => [c.hex, i + 1]));

    if (now - this.lastExchangeAt < this.minIntervalMs) return [];

    const candidates = contacts
      .filter((c) => {
        const phase = phases.get(c.hex);
        if (!phase) return false;
        const st = this.state.get(c.hex)!;
        if (st.candidateCount < this.confirmTicks) return false;
        if (now - st.lastExchangeAt < this.perAircraftMs) return false;
        const key = announceKey(phase, sequenceOf.get(c.hex));
        if (now - (st.announced.get(key) ?? -Infinity) < this.phaseCooldownMs) return false;
        return true;
      })
      .sort((a, b) =>
        PHASE_PRIORITY[phases.get(a.hex)!] - PHASE_PRIORITY[phases.get(b.hex)!] ||
        a.distAirportKm - b.distAirportKm
      );
    const c = candidates[0];
    if (!c) return [];
    const phase = phases.get(c.hex)!;
    const sequence = sequenceOf.get(c.hex);
    const st = this.state.get(c.hex)!;
    st.announced.set(announceKey(phase, sequence), now);
    st.lastExchangeAt = now;
    this.lastExchangeAt = now;

    const occupant = contacts.find(
      (o) => o.hex !== c.hex && o.onGround && o.onRunway && o.gsKt <= 90
    );
    return [buildExchange(c, phase, sequence, ctx, occupant?.callsign)];
  }
}

/** final liberado e final em sequência são anúncios distintos (libera depois) */
function announceKey(phase: AdsbTowerPhase, sequence?: number): string {
  if (phase === "final") return sequence === 1 ? "final-clear" : "final-seq";
  return phase;
}

function buildExchange(
  c: AdsbTowerContact,
  phase: AdsbTowerPhase,
  sequence: number | undefined,
  ctx: AdsbTowerContext,
  occupantCallsign?: string
): TowerExchange {
  const cs = c.callsign.toUpperCase();
  const twr = `Torre ${ctx.towerName}`;
  const rwy = `pista ${ctx.runway}`;
  switch (phase) {
    case "approach": {
      const seq = sequence && sequence > 1 ? ` Número ${sequence} na sequência.` : "";
      return {
        hex: c.hex, callsign: cs, phase, sequence, first: "tower",
        towerText: `${cs}, ${twr}, continue aproximação ${rwy}, vento ${ctx.wind}.${seq}`,
        pilotText: "",
        readbackText: `Continue aproximação ${rwy}, ${cs}.`,
      };
    }
    case "final": {
      // piloto chama na reta final; glide slope só se o dado sustenta
      const glide = onGlideSlope(c, ctx.elevFt) ? ", no glide slope" : "";
      const pilotText = `${twr}, ${cs}, reta final ${rwy}${glide}.`;
      if (sequence && sequence > 1) {
        return {
          hex: c.hex, callsign: cs, phase, sequence, first: "pilot", pilotText,
          towerText: `${cs}, ${twr}, continue aproximação, número ${sequence} na sequência, ${rwy}, vento ${ctx.wind}.`,
        };
      }
      // pouso liberado; se há aeronave na pista (ADS-B ou jogador), manda liberar
      const clear = occupantCallsign
        ? ` ${occupantCallsign.toUpperCase()}, livre a pista imediatamente, tráfego em reta final.`
        : ctx.playerOnRunway
          ? ` ${ctx.playerCallsign ?? "Aeronave na pista"}, livre a pista imediatamente, tráfego em reta final.`
          : "";
      return {
        hex: c.hex, callsign: cs, phase, sequence, first: "pilot", pilotText,
        towerText: `${cs}, ${twr}, vento ${ctx.wind}, ${rwy}, autorizado pouso.${clear}`,
      };
    }
    case "rollout":
      return {
        hex: c.hex, callsign: cs, phase, first: "tower",
        towerText: `${cs}, ${twr}, bem-vindo. Livre a pista pela primeira saída disponível e chame o Solo em ${ctx.groundFreq}.`,
        pilotText: "",
        readbackText: `Livre a pista, chamando o Solo, ${cs}.`,
      };
    case "takeoff":
      return {
        hex: c.hex, callsign: cs, phase, first: "tower",
        towerText: `${cs}, ${twr}, vento ${ctx.wind}, ${rwy}, autorizado decolar.`,
        pilotText: "",
        readbackText: `Autorizado decolar ${rwy}, ${cs}.`,
      };
    case "climb":
      return {
        hex: c.hex, callsign: cs, phase, first: "tower",
        towerText: `${cs}, ${twr}, subida autorizada. Contate ${ctx.appName} em ${ctx.appFreq}, boa subida.`,
        pilotText: "",
        readbackText: `Chamando ${ctx.appName}, ${cs}.`,
      };
  }
}
