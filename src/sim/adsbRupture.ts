/**
 * RUPTURA ADS-B COM MAYDAY/FANTASMA (Frente 8 — desenho do Chris,
 * 30/12/2026).
 *
 * "Enquanto intacta, a posição segue o dado real (suavizado); ao sofrer
 * dano/colisão local, a cópia local assume a física e diverge da
 * trajetória real — piloto automático levando ao destino ou aeroporto
 * mais próximo em emergência, com rádio Mayday e torre liberando pista.
 * Checkbox ao acompanhar o voo: acompanhar voo simulado (avariado) ou
 * voo real fantasma translúcido (onde o avião de verdade está). Modo paz
 * continua protegendo por padrão."
 *
 * Este módulo é a parte PURA da decisão (sem THREE, testável em node):
 * quando rompe, qual aeroporto serve de alternativa (pista adequada +
 * alcance de planeio quando o motor morre), qual a severidade do dano
 * localizado, o perfil de descida da emergência e o roteiro de rádio
 * (Mayday → torre libera pista → tráfego abre caminho → consequência
 * p/ quem atirou). Quem executa é o liveTraffic.ts: a cópia rompida
 * voa pelo MESMO flightModel + piloto automático NPC da Frente 6, com
 * a saúde por peça da Frente 7 — tanque/motor/fogo conforme o dano,
 * explosão só no fim da cadeia física. O fantasma continua seguindo o
 * feed real (inclusive sumir/voltar o sinal) sem nunca teleportar a
 * cópia rompida.
 */
import { systems, type PartDamageState } from "./partDamage";

export type FollowMode = "simulated" | "ghost";

export interface RuptureGate {
  /** toggle das Opções "Ruptura ADS-B (Mayday/fantasma)" */
  enabled: boolean;
  /** guerra declarada; em paz o tráfego real é protegido (padrão) */
  warDeclared: boolean;
  /** já rompida (dano seguinte só agrava a cópia local) */
  alreadyRuptured: boolean;
  /** dano do acerto (unidades do registry) */
  amount: number;
}

export interface RuptureDecision {
  rupture: boolean;
  reason: "rompe" | "ja-rompida" | "desligado" | "paz" | "sem-dano";
}

/**
 * O portão da ruptura. Em paz NÃO rompe: o acerto nem deveria ter
 * chegado como dano (colisão em paz é só empurrão no engine), e se
 * chegar por arma, a aeronave real segue intacta seguindo o feed —
 * é a proteção padrão que o Chris pediu. Desligado nas Opções volta
 * ao comportamento clássico (hp agregado, some ao zerar) p/ A/B.
 */
export function ruptureDecision(g: RuptureGate): RuptureDecision {
  if (g.alreadyRuptured) return { rupture: false, reason: "ja-rompida" };
  if (!g.enabled) return { rupture: false, reason: "desligado" };
  if (!g.warDeclared) return { rupture: false, reason: "paz" };
  if (!(g.amount > 0)) return { rupture: false, reason: "sem-dano" };
  return { rupture: true, reason: "rompe" };
}

/** Subconjunto da AircraftSpec que a escala da identidade afeta. */
export interface ScalableSpec {
  length: number; span: number; gearHeight: number;
  mass: number; dryMass: number; fuelKg: number;
  wingArea: number; thrust: number; abThrust: number;
  stallSpeed: number; maxSpeed: number;
}

/**
 * A identidade ADS-B mapeia o tipo real numa spec procedural com escala
 * (A388 → b737 ×1,6). A cópia rompida voa com a spec ESCALADA, não com
 * a ficha crua: dimensões ×s, área ×s², massa/empuxo ×s³ (relação
 * empuxo-peso preservada) e velocidade de estol ×√s (carga alar maior
 * no avião maior). Sem isso um widebody voaria com física de 737 e
 * pousaria curto/devagar demais p/ o desenho que se vê.
 */
export function scaledSpecFields<T extends ScalableSpec>(spec: T, scale: number): T {
  const s = Math.max(0.4, Math.min(2.2, scale || 1));
  if (Math.abs(s - 1) < 1e-6) return spec;
  return {
    ...spec,
    length: spec.length * s,
    span: spec.span * s,
    gearHeight: spec.gearHeight * s,
    mass: spec.mass * s ** 3,
    dryMass: spec.dryMass * s ** 3,
    fuelKg: spec.fuelKg * s ** 3,
    wingArea: spec.wingArea * s * s,
    thrust: spec.thrust * s ** 3,
    abThrust: spec.abThrust * s ** 3,
    stallSpeed: spec.stallSpeed * Math.sqrt(s),
    maxSpeed: spec.maxSpeed * Math.min(1.15, Math.sqrt(s)),
  };
}

/**
 * Alcance de planeio estimado (m) a partir da altura AGL: L/D máximo
 * pela polar simples (AR da envergadura/área, eficiência de Oswald
 * 0,8, cd0 da ficha), com desconto de manobra/configuração de dano.
 * É o que decide se, sem motor, o aeroporto "mais próximo" é de fato
 * alcançável ou se o pouso forçado vai ser onde a física acabar.
 */
export function glideReachM(
  aglM: number,
  spec: { span: number; wingArea: number; cd0: number },
): number {
  const ar = (spec.span * spec.span) / Math.max(1, spec.wingArea);
  const ldMax = 0.5 * Math.sqrt((Math.PI * ar * 0.8) / Math.max(0.008, spec.cd0));
  const ld = Math.min(18, Math.max(4, ldMax)) * 0.78; // curva, trem, dano, vento
  return Math.max(0, aglM) * ld;
}

/** Pista mínima (m) p/ a categoria: estol alto = pista longa. */
export function minRunwayM(spec: { stallSpeed: number; span: number }): number {
  return Math.max(700, spec.stallSpeed * 26 + spec.span * 6);
}

export interface DiversionCandidate {
  icao: string;
  /** cabeceira escolhida p/ pouso (ex.: "10L") */
  ident: string;
  distM: number;
  runwayLenM: number;
  /** nível do platô do aeroporto no mundo (y) */
  levelY: number;
}

export interface DiversionChoice<C extends DiversionCandidate> {
  cand: C;
  /** pista comporta a categoria */
  adequate: boolean;
  /** alcançável sem motor (true quando há motor: alcance não limita) */
  reachable: boolean;
}

/**
 * Escolha do aeroporto de emergência: entre os candidatos (ativo +
 * vizinhos do catálogo com pista procedural), prefere pista ADEQUADA
 * à categoria e, sem motor, ALCANÇÁVEL no planeio; dentro disso, o
 * mais próximo. Sem nenhum adequado/alcançável, vai p/ o mais próximo
 * mesmo assim (pouso forçado onde der é melhor que cair longe) — o
 * piloto automático tenta, a física decide o resto.
 */
export function chooseDiversion<C extends DiversionCandidate>(
  cands: C[],
  o: { minRunwayM: number; glideReachM: number | null },
): DiversionChoice<C> | null {
  if (!cands.length) return null;
  const scored = cands.map((cand) => ({
    cand,
    adequate: cand.runwayLenM >= o.minRunwayM,
    reachable: o.glideReachM === null || cand.distM <= o.glideReachM,
  }));
  scored.sort((a, b) => {
    const rank = (x: typeof a) => (x.adequate && x.reachable ? 0 : x.reachable ? 1 : x.adequate ? 2 : 3);
    return rank(a) - rank(b) || a.cand.distM - b.cand.distM;
  });
  return scored[0];
}

export type RuptureSeverity = "leve" | "emergencia" | "critica";

/**
 * Severidade pelo dano localizado (Frente 7): leve = avariada mas
 * estável (o piloto automático estabiliza e segue p/ pousar sem
 * pressa); emergência = sistemas em emergência (fogo, motor morto,
 * controle crítico); crítica = estrutura/comando no fim — descer já.
 */
export function ruptureSeverity(st: PartDamageState): RuptureSeverity {
  const h = st.health;
  const maxFire = Math.max(...Object.values(st.fire));
  if (maxFire > 0.55 || h.wingL < 0.12 || h.wingR < 0.12
    || h.elevator < 0.08 || h.fuselage < 0.18) return "critica";
  if (systems(st).emergency || h.engine < 0.45 || h.tank < 0.35) return "emergencia";
  return "leve";
}

/**
 * Altitude-alvo (y do mundo) da perna de desvio: desce na rampa de
 * ~3° estendida até o fixo final, sem mergulhar atrás dela — longe,
 * segura a altitude atual (ou desce suave se crítica); perto, a rampa
 * manda. `distToThrM` é a distância horizontal até a cabeceira.
 */
export function divertTargetAltY(o: {
  levelY: number; distToThrM: number; currentY: number; severity: RuptureSeverity;
}): number {
  const ramp = o.levelY + Math.tan((3 * Math.PI) / 180) * Math.max(0, o.distToThrM) + 120;
  // acima da rampa estendida: alvo é a rampa (o piloto desce na razão
  // de emergência até interceptar; se não der tempo, entra em espera
  // descendendo — ver liveTraffic). Abaixo dela: segura a altitude,
  // aeronave avariada não sobe atrás de perfil.
  const want = o.severity === "critica" ? ramp : ramp + 250;
  return Math.min(o.currentY, Math.max(o.levelY + 150, want));
}

/** Velocidade-alvo da perna de desvio (m/s), limitada pela categoria. */
export function divertSpeedMs(
  spec: { stallSpeed: number; maxSpeed: number; propeller: boolean; span: number },
  severity: RuptureSeverity,
): number {
  const cap = spec.propeller ? 52 : spec.span > 30 ? 112 : 105;
  const want = severity === "critica" ? spec.stallSpeed * 1.7 : spec.stallSpeed * 2.1;
  return Math.max(spec.stallSpeed * 1.45, Math.min(cap, spec.maxSpeed * 0.72, want));
}

export interface RadioLine {
  who: "pilot" | "atc";
  callsign: string;
  text: string;
  delayMs: number;
}

/**
 * Roteiro de rádio da ruptura (o desenho do Chris): o piloto declara
 * "Mayday, Mayday, Mayday" pedindo direção/alternativa, a torre libera
 * a pista e aciona equipes, manda o tráfego do circuito abrir caminho
 * e — se quem atirou é o jogador — cobra dele na frequência. Dano
 * leve estabilizado vira Pan-Pan (urgência sem Mayday) p/ não banalizar.
 */
export function ruptureRadioScript(o: {
  callsign: string;
  towerName: string; // ex.: "Guarulhos" (sem o prefixo Torre)
  destIcao: string;
  ident: string;
  damageLabel: string; // ex.: "leme" / "fogo no tanque"
  severity: RuptureSeverity;
  shooterCallsign: string | null;
  headingDeg: number; // rumo p/ a alternativa, p/ a torre vetorar
}): RadioLine[] {
  const twr = `TORRE ${o.towerName.toUpperCase()}`;
  const hdg = String(Math.round(((o.headingDeg % 360) + 360) % 360)).padStart(3, "0");
  const lines: RadioLine[] = [];
  if (o.severity === "leve") {
    lines.push({
      who: "pilot", callsign: o.callsign, delayMs: 600,
      text: `Pan-Pan, Pan-Pan, Pan-Pan — ${o.callsign}, fomos atingidos, ${o.damageLabel} avariado. Aeronave controlável, solicito pouso prioritário e vetores p/ ${o.destIcao}.`,
    });
  } else {
    lines.push({
      who: "pilot", callsign: o.callsign, delayMs: 600,
      text: `Mayday, Mayday, Mayday — ${o.callsign}, fomos atingidos, ${o.damageLabel}. Solicito direção e pouso de emergência no aeroporto mais próximo!`,
    });
  }
  lines.push({
    who: "atc", callsign: twr, delayMs: 3400,
    text: `${o.callsign}, ${twr.toLowerCase()} ciente da emergência. Voe rumo ${hdg}, pista ${o.ident} de ${o.destIcao} liberada p/ você, equipes de resgate acionadas. Informe almas a bordo e combustível quando puder.`,
  });
  lines.push({
    who: "atc", callsign: twr, delayMs: 7200,
    text: `Atenção todo o tráfego no circuito: aeronave em emergência a caminho da pista ${o.ident}. Abram caminho, mantenham distância e aguardem instruções.`,
  });
  if (o.shooterCallsign) {
    lines.push({
      who: "atc", callsign: twr, delayMs: 10800,
      text: `${o.shooterCallsign}, aqui é a ${twr.toLowerCase()}: fogo sobre tráfego civil identificado registrado. Cessar fogo imediatamente e afaste-se da rota da emergência — isto será reportado.`,
    });
  }
  return lines;
}

/** Divergência cópia×fantasma (m) — o quanto o simulado já se separou do real. */
export function divergenceM(
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}
