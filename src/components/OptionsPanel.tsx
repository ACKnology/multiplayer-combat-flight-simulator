"use client";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { Snapshot } from "@/sim/engine";
import { X, Settings, Clock, SunMedium, Rows3, Smartphone, Hand, Sparkles, Waves, Lightbulb, GripVertical, PanelLeft, PictureInPicture2, Info } from "lucide-react";
import DrawerPanel, { RollToggle, RollUp, useDrawer, useRolled } from "./DrawerPanel";
import type { OceanMode } from "@/sim/ocean";
import type { AtcLanguageMode } from "@/lib/atc/language";
import type { HeadTrackingStatus } from "@/sim/headTracking";
import { labelModeLabel, normalizeLabelMode, type LabelMode } from "@/sim/labelMode";

export interface SimOptions {
  autoHideToolbar: boolean;
  /** aparecimento/recolhimento automático do menu superior: com a
      gavetinha por clique DESABILITADA, os botões só aparecem com o
      puxador MENU aberto E o mouse perto do topo/menu — puxador fechado,
      não aparecem nem com o automático habilitado. Padrão desligado. */
  autoRetractToolbar?: boolean;
  showVirtualControls: boolean;
  invertHands: boolean;
  controlMode: "stick" | "tilt";
  /** altura do plano do oceano acima de seaY, em metros (ajuste fino anti-flickering/alagamento) */
  oceanOffset: number;
  /** oceano A/B: realista (padrão — fosco, cor por costa, glint
      espalhado, céu só de raspão) / fosco (etapa 8) / espelho
      (clássico polido) / satelite (sem plano, textura dos tiles é a
      água). Trocável em voo p/ comparar na mesma cena. */
  oceanMode: OceanMode;
  waterPolygonOffset: boolean;
  dynamicNearFar: boolean;
  logDepthBuffer: boolean;
  /** ATC ao vivo de torre real (Broadcastify): serviço externo, exige chave de API
      e cobre pouquíssimas torres; desligado por padrão, sem chamadas nem áudio. */
  liveAtc: boolean;
  /** brilho das luzes das aeronaves (nav/beacon/strobe/pouso): 1 = forte atual
      das procedurais/NPCs; vale procedural, GLB/custom e NPCs no voo */
  lightBrightness: number;
  /** tempo da câmera flyby (s, 2–10, padrão 3): vê vir e espera ir igual */
  flybySeconds: number;
  /** física pelo formato da malha 3D (CG/sustentação/empenagem medidos);
      nesta branch de experimento nasce LIGADA, desligar compara com a ficha */
  shapePhysics: boolean;
  /** trem por perna + apoio em qualquer atitude (Frente 1 itens 1–3):
      cada perna com posição/trava/saúde, contato só da perna travada,
      dorso/canopy/deriva apoiam com resistência própria. Nasce LIGADO
      nesta branch de teste; desligado = trem clássico (gearPos único). */
  gearLegsPhysics: boolean;
  /** efeitos calculados (Frente 3, itens 1–2): exaustão dinâmica pela
      temperatura da turbina/regime misturando com o ar ambiente real +
      condensação unificada pelo ponto de orvalho (cone Mach 1, pontas de
      asa e névoa sobre a asa; dia seco = nada aparece). Nasce LIGADO
      nesta branch de teste; desligado volta às constantes atuais. */
  calculatedEffects: boolean;
  /** atmosfera física (Frente 2, fase 1): cor do Sol calculada por
      Rayleigh/Mie/ozônio, céu/airlight por espalhamento, extinção de
      aeronaves/luzes/estrelas distantes e meteorologia seguindo o
      observador. Nasce LIGADA nesta branch; desligado = céu/fog atuais. */
  physicalAtmosphere: boolean;
  /** colisão pela geometria (Frente 1 item 4): volumes por peça
      (fuselagem/asa/estabilizador/deriva/nacelas), esfera só como
      filtro — asa sobre asa com folga não é toque, impulso e dano
      nascem do ponto/peça reais, tiro acerta a peça onde pegou.
      Nasce LIGADA nesta branch; desligado = esfera clássica exata. */
  geometryCollision: boolean;
  /** prédios destrutíveis do OpenStreetMap (Frente 4 item 1): pegadas
      reais extrudadas em voo baixo sobre a cidade, fachada procedural,
      saúde/entulho próprios, dano como evento no multiplayer. Nasce
      LIGADO nesta branch; desligado = mundo atual exato (A/B de FPS). */
  osmBuildings: boolean;
  /** céu vivo (Frente 2, fases 2–3): relógio astronômico (data/hora UTC
      da simulação) + posição do observador como âncora única de Sol,
      Lua, planetas e estrelas, e Lua física (posição com paralaxe,
      fase/terminador desenhados pela geometria, luar por fase/altura,
      extinção avermelhando a Lua baixa). Nasce LIGADO nesta branch;
      desligado = céu clássico (aeroporto + Lua cheia fictícia). */
  livingSky: boolean;
  /** satélites reais (Frente 2, fase 4): TLE públicos do CelesTrak via
      rota própria com cache no servidor, propagação Kepler+J2 própria,
      brilho por distância/fase/extinção, some na sombra da Terra.
      Busca preguiçosa só à noite/crepúsculo. Nasce LIGADO nesta
      branch; desligado = sem busca e sem pontos (A/B de FPS). */
  realSatellites: boolean;
  /** meteoros (efemérides): chuvas anuais nas datas reais pelo
      radiante/altura, esporádicos e bólido verde-azulado c/ rastro
      persistente; taxa visível por escuridão/nuvens/Lua/poluíção.
      Nasce LIGADO; desligado = sem pontos (A/B de FPS). */
  meteors?: boolean;
  /** intensidade dos meteoros: multiplica a taxa real (1 = efeméride) */
  meteorIntensity?: number;
  /** intensidade do arco-íris 0–2 (1 = cálculo da dispersão:
      vermelho fora, violeta dentro, secundário invertido/fraco) */
  rainbowIntensity?: number;
  /** curvatura real do horizonte (Frente 2, fase 5): terreno/oceano/
      nuvens/prédios descem d²/2R no render (física local plana) e o
      horizonte distante fecha até ~420 km com o mergulho real da
      altitude. Nasce LIGADA nesta branch; desligado = plano clássico. */
  horizonCurvature: boolean;
  /** ótica da precipitação (Frente 2, fase 6): arco-íris primário/
      secundário, banda de Alexandre, glória na sombra, fogbow e halo
      de gelo pela geometria Sol/antissolar + meteorologia/células.
      Nasce LIGADA nesta branch; desligado = sem domo (A/B de FPS). */
  precipOptics: boolean;
  /** radar WX orgânico (etapa 9): mancha contínua em dBZ do mesmo
      campo de células que gera nuvem/chuva na cena, varredura em
      leque à frente, tilt/ganho no próprio radar, atenuação atrás
      de célula forte e eco de solo. Nasce LIGADO nesta branch;
      desligado = bolotinhas clássicas (A/B). */
  wxRadarOrganic: boolean;
  /** sombra de nuvem + chuva localizada (etapa 9): sombra projetada
      no solo ao longo do Sol e cortina de precipitação por célula
      (virga, cisalhamento, tipo); dentro da cortina a chuva em
      partículas liga forte, fora é zero. Nasce LIGADO nesta branch;
      desligado = sem sombra/cortina e chuva regional clássica. */
  cloudShadowRain: boolean;
  /** esteira de turbulência (etapa 10): vórtices de ponta pela
      sustentação real de cada aeronave, descendo/derivando/decaindo;
      quem cruza atrás recebe o tranco de rolagem/arfagem, cordas
      brancas só quando o núcleo condensa (dia úmido). Nasce LIGADA
      nesta branch; desligada = sem segmentos nem tranco (A/B). */
  wakeTurbulence: boolean;
  /** esteira de condensação (etapa 10): Schmidt–Appleman decide a
      formação no nível de voo, supersaturação de gelo da camada
      decide persistência/espalhamento até virar cirrus. Nasce
      LIGADA nesta branch; desligada = sem fitas (A/B). */
  contrail: boolean;
  /** som das outras aeronaves (Frente 5): pool das mais audíveis
      (NPC/multiplayer/ADS-B) com Doppler, distância, diretividade
      frente/trás e absorção por umidade. Nasce LIGADO nesta branch;
      desligado = só a própria aeronave (antes era assim). */
  otherAircraftSound: boolean;
  /** NPC com física e inteligência (Frente 6): o tráfego do circuito voa
      pelo MESMO flightModel do jogador, pilotado por piloto automático
      (circuito, separação, arremetida se pista ocupada, táxi com
      freio/curvas por física, LOD por distância). Nasce LIGADO nesta
      branch; desligado = NPC cinemático clássico por waypoints. */
  npcPhysics: boolean;
  /** NPCs do circuito ligados (Chris, 02/01/2027): nasce LIGADO.
      Desligado, o tráfego IA do circuito some de verdade (modelo,
      física, som, radar/mapa, colisão, rádio) e para de custar
      performance; ADS-B real, multiplayer, navios e NPC criado via
      MCP não são afetados. Religar retoma de onde parou. */
  npcs?: boolean;
  /** som de impacto (Frente 5/7): tiro no casco no cockpit, estalo
      espacializado na outra aeronave, crack do projétil que passa
      perto. Nasce LIGADO nesta branch. */
  impactSound: boolean;
  /** dano localizado completo (Frente 7): saúde contínua por peça —
   *  tiro no leme destrói o leme, eficiência interpola, fogo/vazamento/
   *  sistemas emergem, explosão só no fim da cadeia. Nasce LIGADO;
   *  desligado = estágios clássicos de hp. */
  localizedDamage: boolean;
  /** ruptura ADS-B com Mayday/fantasma (Frente 8): tráfego real atingido
      em guerra vira cópia local com física+piloto automático divergindo
      do fantasma translúcido do voo real. Em paz, protegido. Nasce
      LIGADA; desligada = tráfego real clássico (hp agregado). */
  adsbRupture: boolean;
  /** navios: AIS real (Open Waters, anônimo) identificado como REAL +
   *  sintético de porto onde não há cobertura, como SIMULAÇÃO.
   *  Nasce LIGADO; desligado = sem busca nem modelos (A/B FPS). */
  ships?: boolean;
  /** minutos que um voo ADS-B continua existindo após parar de acompanhar
      (Chris, 31/12/2026). Acompanhado ou marcado p/ permanecer nunca some.
      Padrão 3. */
  adsbKeepMinutes?: number;
  /** raio (km) da lista "tráfego real próximo" da janela ADS-B:
      padrão 56 (o antigo 30 NM); captação/mapa seguem 500 km */
  adsbListRadiusKm?: number;
  /** danos ambientais (Frente 9): granizo/turbulência CB/gelo/raio/
      wind shear localizados na célula, cobrando por peça. Nasce
      LIGADO; desligado = clima só visual/clássico p/ A/B. */
  envDamage: boolean;
  /** voo longo (Frente 10): antimeridiano sem quebra, reancoragem
   *  geográfica por latitude, origem flutuante de render e destino do
   *  catálogo (ex.: Haneda RJTT) com platô+pista ao se aproximar. Nasce
   *  LIGADO nesta branch; desligado = escala fixa da partida e render
   *  clássico p/ A/B (o wrap do Pacífico fica sempre). */
  longFlight: boolean;
  /** som híbrido (Frente 5): amostras reais em loop por regime
      (idle/militar/AB/partida/corte) com crossfade/pitch pelo RPM +
      camada procedural física por cima. Sem amostras de licença livre
      no repositório, o procedural melhorado assume até colocarem
      arquivos em public/audio/engine (ver README lá). Desligado =
      procedural puro. Nasce LIGADO (armado). */
  hybridSound: boolean;
  /** nomes escritos nas abinhas das gavetinhas laterais. Padrão
      DESLIGADO (Chris, 31/12/2026): só o puxadorzinho, nome aparece
      no hover; gaveta aberta nunca mostra nome na aba. */
  drawerTabNames?: boolean;
  /** tráfego (NPC + ADS-B) só com GLB do catálogo: procedural vira
      placeholder invisível enquanto carrega. Desligado (padrão), o
      procedural aparece e troca pelo GLB quando ele chega. Ligar
      quando o catálogo de GLBs estiver completo. */
  trafficGlbOnly?: boolean;
  /** efeito visual de G no piloto (Chris, 02/01/2027): grey-out/
   *  blackout em +G e red-out em -G escurecendo/avermelhando as
   *  bordas da tela. Nasce LIGADO (comportamento atual); desligado
   *  = tela limpa em qualquer manobra — física e dano estrutural
   *  por G não mudam. */
  gEffects?: boolean;
  /** dashboard compacto (IAS, altitude, QNH, V/S etc.) quando o painel
   *  está oculto: nasce LIGADO; desligado some só a faixa — avisos
   *  críticos continuam */
  showDashboard?: boolean;
  /** listagem de armamentos embaixo (canhão, bomba, mísseis, flare/chaff):
   *  nasce LIGADA; desligada some só a faixa */
  showWeaponsList?: boolean;
  /** idioma do ATC (Chris, 02/01/2027): pt (padrão) / en / es /
   *  mixed — no misturado cada estação e aeronave tem seu idioma
   *  consistente e o tráfego alterna pt/en/es; a fala ao jogador vem
   *  no idioma da estação. Fraseologia, texto e voz acompanham. */
  atcLanguage?: AtcLanguageMode;
  /** respawn automático ao morrer/explodir (Chris, 02/01/2027):
   *  nasce LIGADO (comportamento atual). Desligado, fica nos
   *  destroços com câmera livre orbit/zoom/pan, sem timer, até
   *  respawnar manualmente (ENTER/botão). */
  autoRespawn?: boolean;
  /** head tracking da câmera do cockpit (Chris, 02/01/2027): nasce
   *  DESLIGADO e só pede câmera ao habilitar. Processamento local,
   *  sem identificar a pessoa, sem gravar nem enviar imagem. */
  headTracking?: boolean;
  headTrackingSensitivity?: number;
  headTrackingSmoothing?: number;
  headTrackingInvertX?: boolean;
  headTrackingInvertY?: boolean;
  headTrackingYawLimitDeg?: number;
  headTrackingPitchLimitDeg?: number;
  headTrackingZoom?: number;
  /** escala dinâmica de resolução (Chris, 02/01/2027): nasce LIGADA.
      Só o canvas 3D escala pelo tempo de quadro, entre o piso de
      qualidade (50% do teto do preset) e o teto do preset; HUD,
      painéis e textos ficam nítidos na resolução nativa. Desligado =
      resolução fixa do preset. */
  dynamicResolution?: boolean;
  /** etiquetas/tags no cenário 3D (Chris, 02/01/2027): padrão
      DESLIGADO, opção navios/aviões/ambos. Só cenário 3D; mapa e
      radar continuam com os toggles próprios. Antes o estado não era
      persistido, então ninguém tem escolha salva p/ preservar. */
  labels3dMode?: LabelMode;
}

export const DEFAULT_OPTIONS: SimOptions = {
  autoHideToolbar: false,
  autoRetractToolbar: false,
  showVirtualControls: false,
  invertHands: false,
  controlMode: "stick",
  oceanOffset: 0.3,
  oceanMode: "realista",
  waterPolygonOffset: false,
  dynamicNearFar: false,
  logDepthBuffer: false,
  liveAtc: false,
  lightBrightness: 1,
  flybySeconds: 3,
  shapePhysics: true,
  gearLegsPhysics: true,
  calculatedEffects: true,
  physicalAtmosphere: true,
  geometryCollision: true,
  osmBuildings: true,
  livingSky: true,
  realSatellites: true,
  meteors: true,
  meteorIntensity: 1,
  rainbowIntensity: 1,
  horizonCurvature: true,
  precipOptics: true,
  wxRadarOrganic: true,
  cloudShadowRain: true,
  wakeTurbulence: true,
  contrail: true,
  otherAircraftSound: true,
  npcPhysics: true,
  npcs: true,
  impactSound: true,
  localizedDamage: true,
  adsbRupture: true,
  ships: true,
  adsbKeepMinutes: 3,
  envDamage: true,
  longFlight: true,
  hybridSound: true,
  drawerTabNames: false,
  trafficGlbOnly: false,
  gEffects: true,
  showDashboard: true,
  showWeaponsList: true,
  atcLanguage: "pt",
  autoRespawn: true,
  headTracking: false,
  headTrackingSensitivity: 1.35,
  headTrackingSmoothing: 0.55,
  headTrackingInvertX: false,
  headTrackingInvertY: false,
  headTrackingYawLimitDeg: 64,
  headTrackingPitchLimitDeg: 43,
  headTrackingZoom: 1,
  dynamicResolution: true,
  labels3dMode: "off",
};

interface Props {
  open: boolean;
  onClose: () => void;
  snap: Snapshot | null;
  glare: number;
  setGlare: (v: number) => void;
  options: SimOptions;
  setOptions: (o: SimOptions) => void;
  onShift: (h: number) => void;
  /** clima local do Chris (prevalece sobre MCP até F8) + reparar defeitos */
  onWeatherLocal?: (choice: "live" | "limpo" | "nublado" | "chuva" | "tempestade" | "granizo" | "furacao" | "neve" | "neblina") => void;
  onClearFailures?: () => void;
  headTrackingStatus?: HeadTrackingStatus;
  onHeadTrackingArm?: () => void;
  onHeadTrackingCalibrate?: () => void;
  onSync: () => void;
  onScale: (n: number) => void;
}

/** descrições das opções ligadas/desligadas pelo ícone (i) no título
    (Chris, 31/12/2026): desligado, o texto some da lista e o detalhe
    aparece só no tooltip ao passar o mouse sobre o item */
const ShowHintsContext = createContext(true);

function Toggle({ on, onClick, label, hint }: { on: boolean; onClick: () => void; label: string; hint?: string }) {
  const showHints = useContext(ShowHintsContext);
  return (
    <button onClick={onClick} title={!showHints && hint ? hint : undefined} className="flex w-full items-center justify-between gap-3 rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-2 text-left transition hover:border-slate-500">
      <span className="min-w-0">
        <span className="block text-[11px] font-bold tracking-wide text-slate-200">{label}</span>
        {showHints && hint && <span className="block text-[9px] leading-3 text-slate-500">{hint}</span>}
      </span>
      <span className={`relative h-5 w-9 shrink-0 rounded-full transition ${on ? "bg-emerald-500" : "bg-slate-700"}`}>
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
      </span>
    </button>
  );
}

export default function OptionsPanel({ open, onClose, snap, glare, setGlare, options, setOptions, onShift, onSync, onScale, onWeatherLocal, onClearFailures, headTrackingStatus, onHeadTrackingArm, onHeadTrackingCalibrate }: Props) {
  const [hour, setHour] = useState(12);
  // opções também são gavetinha: arrastar p/ borda encaixa, lingueta reabre
  const drawer = useDrawer("options", {
    x: typeof window !== "undefined" ? Math.max(8, window.innerWidth / 2 - 330) : 400,
    y: 56,
  });
  const [rolled, setRolled] = useRolled("options");
  /** janela redimensionável (Chris, 31/12/2026): largura padrão dobrada
      (660) e alça no canto inferior p/ arrastar largura/altura; o
      tamanho fica gravado entre sessões */
  const [panelSize, setPanelSize] = useState<{ w: number; h: number }>(() => {
    if (typeof window === "undefined") return { w: 660, h: 0 };
    try {
      const raw = JSON.parse(localStorage.getItem("sbvs-options-size") ?? "null") as { w?: number; h?: number } | null;
      return {
        w: Math.min(1200, Math.max(330, raw?.w ?? 660)),
        h: Math.min(2000, Math.max(0, raw?.h ?? 0)),
      };
    } catch {
      return { w: 660, h: 0 };
    }
  });
  /** descrições visíveis (ícone i no título); preferência gravada */
  const [showHints, setShowHints] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    try { return localStorage.getItem("sbvs-options-show-hints") !== "0"; } catch { return true; }
  });
  const toggleHints = () => {
    setShowHints((v) => {
      try { localStorage.setItem("sbvs-options-show-hints", v ? "0" : "1"); } catch { /* storage bloqueado */ }
      return !v;
    });
  };
  const resizeDrag = useRef<{ sx: number; sy: number; w: number; h: number; sign: number } | null>(null);
  useEffect(() => {
    if (!open || !snap) return;
    const d = new Date(snap.simMs);
    setHour(d.getUTCHours() + d.getUTCMinutes() / 60);
  }, [open, snap]);

  if (!open) return null;
  const set = (o: Partial<SimOptions>) => setOptions({ ...options, ...o });
  const fmtHour = `${String(Math.floor(hour)).padStart(2, "0")}:${String(Math.round((hour % 1) * 60)).padStart(2, "0")}`;

  return (
    <DrawerPanel
      title="OPÇÕES"
      width={panelSize.w}
      drawer={drawer}
      zIndex={50}
      className="pointer-events-auto relative rounded-xl border border-slate-700 bg-slate-950/96 shadow-2xl backdrop-blur-md"
      onOpenDrawer={() => setRolled(false)}
      rolled={rolled}
    >
      {(api) => (
      <ShowHintsContext.Provider value={showHints}>
      <>
      <div className="flex flex-wrap items-center justify-between gap-1 border-b border-slate-800 bg-slate-900/70 px-3 py-2">
        <span className="flex items-center gap-1.5 font-display text-[11px] font-bold tracking-[0.2em] text-amber-300">
          <span {...api.dragProps} title="Arraste para mover · solte perto da borda p/ virar gavetinha lateral"
            className="flex h-6 w-4 shrink-0 cursor-grab touch-none items-center justify-center rounded text-slate-500 transition hover:bg-white/10 hover:text-slate-200 active:cursor-grabbing">
            <GripVertical size={13} />
          </span>
          <Settings size={14} /> OPÇÕES
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          <button onClick={toggleHints} aria-pressed={showHints}
            title={showHints ? "Descrições ligadas — clique p/ esconder (detalhe fica no tooltip de cada item)" : "Descrições desligadas — detalhe no tooltip de cada item; clique p/ mostrar"}
            className={`rounded p-1 transition hover:bg-slate-800 ${showHints ? "text-sky-300 hover:text-sky-200" : "text-slate-600 hover:text-slate-300"}`}>
            <Info size={14} />
          </button>
          <button onClick={api.toggleDock} title={api.docked ? "Destacar da lateral e flutuar" : "Encaixar como gavetinha na lateral"}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100">
            {api.docked ? <PictureInPicture2 size={14} /> : <PanelLeft size={14} />}
          </button>
          <RollToggle api={api} rolled={rolled} onToggleRolled={() => setRolled(!rolled)} size={14} className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100" />
          <button onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100" aria-label="Fechar opções"><X size={15} /></button>
        </span>
      </div>

      <RollUp rolled={rolled}>
      <div className="space-y-2.5 overflow-y-auto overscroll-contain p-3" style={{ maxHeight: panelSize.h > 0 ? `min(${panelSize.h}px, calc(100dvh - 120px))` : "min(78dvh, calc(100dvh - 120px))" }}>
        {/* hora da simulação */}
        <div className="rounded-lg border border-slate-700 bg-slate-900/70 p-2.5">
          <div className="mb-1 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-[10px] font-bold tracking-widest text-slate-400"><Clock size={11} /> HORA DA SIMULAÇÃO</span>
            <span className="font-mono text-[11px] font-bold text-amber-300">{fmtHour}</span>
          </div>
          <input
            type="range" min={0} max={23.75} step={0.25} value={hour}
            onChange={(e) => {
              const v = Number(e.target.value);
              setHour(v);
              if (!snap) return;
              const cur = new Date(snap.simMs);
              const curH = cur.getUTCHours() + cur.getUTCMinutes() / 60;
              let delta = v - curH;
              if (delta > 12) delta -= 24;
              if (delta < -12) delta += 24;
              onShift(delta);
            }}
            className="w-full accent-amber-400"
            aria-label="Hora da simulação"
          />
          <div className="mt-1 flex gap-1.5">
            <button onClick={() => onShift(-1)} className="flex-1 rounded border border-slate-700 bg-slate-800 py-1 text-[9px] font-bold text-slate-300">−1h</button>
            <button onClick={() => onShift(1)} className="flex-1 rounded border border-slate-700 bg-slate-800 py-1 text-[9px] font-bold text-slate-300">+1h</button>
            <button onClick={onSync} className="flex-1 rounded border border-emerald-700 bg-emerald-900/50 py-1 text-[9px] font-bold text-emerald-300">AGORA</button>
          </div>
          <div className="mt-1 flex gap-1.5">
            {[1, 60, 600].map((n) => (
              <button key={n} onClick={() => onScale(n)}
                className={`flex-1 rounded border py-1 text-[9px] font-bold ${snap?.timeScale === n ? "border-amber-400/70 bg-amber-400/10 text-amber-300" : "border-slate-700 bg-slate-800 text-slate-400"}`}>
                {n}×
              </button>
            ))}
          </div>
        </div>

        {/* clima (local prevalece sobre MCP até F8) + defeitos injetados */}
        <div className="rounded-lg border border-slate-700 bg-slate-900/70 p-2.5">
          <div className="mb-1 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-[10px] font-bold tracking-widest text-slate-400">🌦 CLIMA</span>
            <span className="font-mono text-[10px] text-sky-300">{snap ? `${snap.wx.mode === "live" ? "REAL" : `MANUAL${snap.wx.preset ? ` · ${snap.wx.preset}` : ""}`} · ${snap.wx.wind} · QNH ${snap.wx.qnh}` : "—"}</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {([["live", "REAL"], ["limpo", "Limpo"], ["nublado", "Nublado"], ["chuva", "Chuva"], ["tempestade", "Tempestade"], ["granizo", "Granizo"], ["furacao", "Furacão"], ["neve", "Neve"], ["neblina", "Neblina"]] as const).map(([id, label]) => (
              <button key={id} onClick={() => onWeatherLocal?.(id)}
                className={`rounded border px-2 py-1 text-[9px] font-bold ${(id === "live" ? snap?.wx.mode === "live" : snap?.wx.mode === "manual" && snap?.wx.preset === id) ? "border-sky-400/70 bg-sky-400/10 text-sky-300" : "border-slate-700 bg-slate-800 text-slate-400"}`}>
                {label}
              </button>
            ))}
          </div>
          <p className="mt-1 text-[8px] leading-3 text-slate-500">Ajuste seu aqui prevalece sobre o MCP (set_weather) até liberar com F8. Detalhe fino (vento, nuvens, precipitação…) também pelo MCP.</p>
          {(snap?.failures?.length ?? 0) > 0 && (
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <span className="text-[9px] font-bold text-red-300">⚠ {snap!.failures.map((f) => `${f.label} ${Math.round(f.intensity * 100)}%`).join(" · ")}</span>
              <button onClick={() => onClearFailures?.()} className="shrink-0 rounded border border-emerald-700 bg-emerald-900/50 px-2 py-1 text-[9px] font-bold text-emerald-300">REPARAR</button>
            </div>
          )}
        </div>

        {/* glare */}
        <div className="rounded-lg border border-slate-700 bg-slate-900/70 p-2.5">
          <div className="mb-1 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-[10px] font-bold tracking-widest text-slate-400"><SunMedium size={11} /> BRILHO DO SOL (GLARE)</span>
            <span className="font-mono text-[10px] text-amber-300">{Math.round(glare * 100)}%</span>
          </div>
          <input type="range" min={0} max={1} step={0.05} value={glare} onChange={(e) => setGlare(Number(e.target.value))} className="w-full accent-amber-400" aria-label="Brilho do sol" />
        </div>

        {/* brilho das luzes das aeronaves */}
        <div title={!showHints ? "Navegação, beacon, strobe e pouso/táxi — sua aeronave (procedural ou GLB) e as outras (NPCs). 100% é o brilho forte atual." : undefined} className="rounded-lg border border-slate-700 bg-slate-900/70 p-2.5">
          <div className="mb-1 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-[10px] font-bold tracking-widest text-slate-400"><Lightbulb size={11} /> BRILHO DAS LUZES DAS AERONAVES</span>
            <span className="font-mono text-[10px] text-amber-300">{Math.round((options.lightBrightness ?? 1) * 100)}%</span>
          </div>
          <input type="range" min={0.1} max={2} step={0.05} value={options.lightBrightness ?? 1} onChange={(e) => set({ lightBrightness: Number(e.target.value) })} className="w-full accent-amber-400" aria-label="Brilho das luzes das aeronaves" />
          {showHints && <p className="mt-1 text-[9px] leading-3.5 text-slate-500">Navegação, beacon, strobe e pouso/táxi — sua aeronave (procedural ou GLB) e as outras (NPCs). 100% é o brilho forte atual.</p>}
        </div>

        {/* tempo de flyby */}
        <div title={!showHints ? "A câmera fica à frente a velocidade × esse tempo: vê a aeronave vir por esse tempo e espera ir pelo mesmo tempo antes de reposicionar." : undefined} className="rounded-lg border border-slate-700 bg-slate-900/70 p-2.5">
          <div className="mb-1 flex items-center justify-between">
            <span className="text-[10px] font-bold tracking-widest text-slate-400">TEMPO DE FLYBY (CÂMERA DE PASSAGEM)</span>
            <span className="font-mono text-[10px] text-amber-300">{(options.flybySeconds ?? 3).toFixed(1)} s</span>
          </div>
          <input type="range" min={2} max={10} step={0.5} value={options.flybySeconds ?? 3} onChange={(e) => set({ flybySeconds: Number(e.target.value) })} className="w-full accent-amber-400" aria-label="Tempo de flyby em segundos" />
          {showHints && <p className="mt-1 text-[9px] leading-3.5 text-slate-500">A câmera fica à frente a velocidade × esse tempo: vê a aeronave vir por esse tempo e espera ir pelo mesmo tempo antes de reposicionar.</p>}
        </div>

        {/* nível do oceano */}
        <div title={!showHints ? "Altura do plano do mar em relação ao nível zero. Diminua se parecer alagado; aumente se a água voltar a piscar." : undefined} className="rounded-lg border border-slate-700 bg-slate-900/70 p-2.5">
          <div className="mb-1 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-[10px] font-bold tracking-widest text-slate-400"><Waves size={11} /> NÍVEL DO OCEANO</span>
            <span className="font-mono text-[10px] text-amber-300">{options.oceanOffset.toFixed(1)} m</span>
          </div>
          <input type="range" min={-100} max={100} step={0.1} value={options.oceanOffset} onChange={(e) => set({ oceanOffset: Number(e.target.value) })} className="w-full accent-sky-400" aria-label="Nível do oceano" />
          {showHints && <p className="mt-1 text-[9px] leading-3.5 text-slate-500">Altura do plano do mar em relação ao nível zero. Diminua se parecer alagado; aumente se a água voltar a piscar.</p>}
        </div>

        {/* oceano A/B: realista / fosco / espelho / sem plano */}
        <div title={!showHints ? "REALISTA: mar fosco, cor pela costa, espuma na praia, glint espalhado. FOSCO: plano uniforme. ESPELHO: placa polida clássica. SATÉLITE: sem plano, água da textura. Compare o FPS na mesma cena." : undefined} className="rounded-lg border border-slate-700 bg-slate-900/70 p-2.5">
          <div className="mb-1 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-[10px] font-bold tracking-widest text-slate-400"><Waves size={11} /> OCEANO (A/B)</span>
            <span className="font-mono text-[10px] text-amber-300">{snap ? `${snap.fps} FPS` : ""}</span>
          </div>
          <div className="grid grid-cols-2 gap-1.5 min-[560px]:grid-cols-4">
            {([
              ["realista", "REALISTA"],
              ["fosco", "FOSCO"],
              ["espelho", "ESPELHO"],
              ["satelite", "SATÉLITE"],
            ] as const).map(([mode, label]) => (
              <button key={mode} onClick={() => set({ oceanMode: mode })}
                className={`rounded-lg border py-2 text-[9px] font-bold ${(options.oceanMode ?? "realista") === mode ? "border-sky-400/70 bg-sky-500/15 text-sky-200" : "border-slate-700 bg-slate-900 text-slate-400"}`}>
                {label}
              </button>
            ))}
          </div>
          {showHints && <p className="mt-1 text-[9px] leading-3.5 text-slate-500">
            {(options.oceanMode ?? "realista") === "realista"
              ? "Novo padrão: mar fosco visto de aeronave — sem reflexo de céu olhando p/ baixo (só de raspão, perto do horizonte), cor/alfa pela distância da costa (raso claro mostrando a areia, fundo escuro), espuma fina na linha da praia e brilho do Sol espalhado pelas ondulações. Troque p/ FOSCO/ESPELHO/SATÉLITE sem mover a câmera e compare o FPS acima na mesma cena."
              : (options.oceanMode ?? "realista") === "fosco"
                ? "Plano fosco da etapa 8 (roughness 0,45, opacidade 0,42): cor uniforme, sem espuma nem cor por profundidade. Compare com REALISTA na mesma costa/altitude/Sol."
                : (options.oceanMode ?? "realista") === "espelho"
                  ? "Clássico pré-etapa 8 (roughness 0,07): a placa polida que refletia o céu — referência do problema. Compare com REALISTA na mesma cena."
                  : "Sem plano do mar: a água é a própria textura de satélite dos tiles, com a cor real do lugar (o horizonte distante continua fechando o fundo). Deve ser o modo mais leve — confira o FPS."}
          </p>}
        </div>

        <Toggle on={options.shapePhysics ?? true} onClick={() => set({ shapePhysics: !(options.shapePhysics ?? true) })}
          label="Física pelo formato da aeronave" hint={snap?.shapeGeo
            ? `CG a ${snap.shapeGeo.cgStationPct}% do comprimento · asa ${snap.shapeGeo.wingArea} m² · empenagem ${snap.shapeGeo.tailArea} m² a ${snap.shapeGeo.tailArmM} m do CG · sustentação ${snap.shapeGeo.wingArmM} m atrás do CG (${snap.shapeGeo.source}). Desligado = física só pela ficha, p/ comparar no mesmo voo`
            : "Mede CG, asa, empenagem e linha de empuxo na malha 3D (GLB/procedural). Desligado = física só pela ficha"} />
        <Toggle on={options.gearLegsPhysics ?? true} onClick={() => set({ gearLegsPhysics: !(options.gearLegsPhysics ?? true) })}
          label="Trem por perna + apoio em qualquer atitude" hint="Bequilha e principais com posição/trava/saúde próprios (três verdes no painel): perna danificada pode não travar ou colapsar sob o peso, e só perna travada apoia no solo — sem bequilha embica, sem um principal tomba p/ a ponta da asa. Dorso, canopy e deriva também apoiam, cada peça com sua resistência. Desligado = trem clássico de posição única" />
        <Toggle on={options.calculatedEffects ?? true} onClick={() => set({ calculatedEffects: !(options.calculatedEffects ?? true) })}
          label="Efeitos calculados (exaustão + condensação)" hint="Heat haze pela temperatura da turbina no regime (marcha lenta/militar/pós-combustão) misturando com o ar ambiente real: dia frio contrasta mais, altitude enfraquece, motor desligado some. Condensação pelo ponto de orvalho: cone de Mach 1, fitas de ponta de asa e névoa sobre a asa em curva forte — dia seco não aparece nada, nem a 7G. Desligado = constantes atuais, p/ comparar FPS no mesmo cenário" />
        <Toggle on={options.physicalAtmosphere ?? true} onClick={() => set({ physicalAtmosphere: !(options.physicalAtmosphere ?? true) })}
          label="Atmosfera física (Sol/céu/extinção)" hint="Uma atmosfera calculada p/ tudo: disco do Sol avermelha no amanhecer/entardecer pela extinção Rayleigh/Mie/ozônio (e clareia em altitude), zênite escurece p/ azul profundo acima da camada, horizonte vira airlight no lugar do fog, aeronaves/luzes/estrelas distantes esmaecem pela transmitância do caminho. A meteorologia segue o observador (sua aeronave ou o ADS-B acompanhado), com transição suave. Desligado = céu/fog atuais, p/ comparar FPS no mesmo cenário" />
        <Toggle on={options.geometryCollision ?? true} onClick={() => set({ geometryCollision: !(options.geometryCollision ?? true) })}
          label="Colisão pela geometria (volumes por peça)" hint="Cada aeronave vira cápsulas por peça (fuselagem, semiasas, estabilizador, deriva, nacelas): estacionar asa sobre asa no pátio ou passar em formação com folga vertical NÃO é colisão; encostar ponta de asa na fuselagem do outro empurra/gira pelo ponto real e quebra a peça que encostou, raspão solta faísca com dano progressivo. Em paz há empurrão sem dano; em guerra o dano vale. Tiro também acerta a peça real (passar entre as asas não acerta). Desligado = esfera clássica, p/ comparar FPS/sensação no mesmo cenário" />
        <Toggle on={options.osmBuildings ?? true} onClick={() => set({ osmBuildings: !(options.osmBuildings ?? true) })}
          label="Prédios destrutíveis (OSM)" hint={snap ? `Pegadas reais do OpenStreetMap extrudadas ao redor da aeronave em voo baixo (${snap.osmBuildingsActive} ativos agora): fachada com janelas, acesas à noite, sombra do Sol; em altitude somem e o satélite basta. Cada prédio tem saúde própria — canhão avaria (fumaça), míssil/bomba/colisão derrubam p/ entulho, recompõe em 150 s (pausa em guerra) e o dano é evento no multiplayer (todos veem o mesmo entulho). Desligado = mundo atual, p/ comparar FPS no mesmo cenário. Dados © OpenStreetMap contributors (ODbL)` : "Pegadas reais do OpenStreetMap em voo baixo, destrutíveis. Desligado = mundo atual"} />
        <Toggle on={options.livingSky ?? true} onClick={() => set({ livingSky: !(options.livingSky ?? true) })}
          label="Céu vivo (relógio astronômico + Lua física)" hint={snap ? `Sol, Lua, planetas e estrelas calculados p/ a data/hora UTC da simulação e p/ onde você está (aeronave, ADS-B acompanhado ou torre) — voar p/ leste/oeste muda o céu, e mudar a hora nas Opções muda a data junto ao cruzar a meia-noite. Lua de verdade: ${snap.moonPhase.toLowerCase()}, ${snap.moonIllumPct}% iluminada, terminador e luar pela geometria Sol–Terra–Lua, avermelhando baixa pela atmosfera; de dia ela aparece pálida, como na vida real. Desligado = céu clássico ancorado no aeroporto com Lua cheia fictícia oposta ao Sol, p/ comparar FPS no mesmo cenário` : "Sol/Lua/estrelas pela data/hora e posição do observador, Lua com fase e luar reais. Desligado = céu clássico"} />
        <Toggle on={options.realSatellites ?? true} onClick={() => set({ realSatellites: !(options.realSatellites ?? true) })}
          label="Satélites reais (CelesTrak)" hint={snap ? `ISS, estação chinesa, Hubble e dezenas de objetos brilhantes com elementos orbitais públicos do CelesTrak (cache no servidor, busca só à noite/crepúsculo): cruzam o céu no passe real, brilham por distância e fase, esmaecem perto do horizonte e somem ao entrar na sombra da Terra — ${snap.satellitesVisible} visíveis agora. No crepúsculo aparecem os brilhantes primeiro. Desligado = sem busca e sem pontos, p/ comparar FPS no mesmo cenário` : "ISS/estação chinesa/Hubble e objetos brilhantes reais cruzando o céu à noite. Desligado = sem busca"} />
        <Toggle on={options.meteors ?? true} onClick={() => set({ meteors: !(options.meteors ?? true) })}
          label="Meteoros (chuvas reais + bólido)" hint={snap ? `Efemérides de verdade: Perseidas em agosto, Geminídeas em dezembro, Quadrántídeas, Eta Aquarídeas, Leonídeas e as outras chuvas nas datas reais, voando p/ longe do radiante na posição certa do céu p/ onde você está — radiante baixo rende pouco, alto rende muito. Entre elas, meteoros esporádicos aleatórios (mais depois da meia-noite) e, raramente, um bólido bem mais brilhante, verde-azulado como o de verdade (magnésio/oxigênio do vapor + ar ionizado; velocidade e composição mudam o tom, nunca branco genérico), deixando rastro que fica segundos no céu. A taxa visível cai com crepúsculo, nuvens, Lua cheia e poluição luminosa da cidade — suba acima das nuvens e da camada urbana e eles voltam. Agora: ${snap.meteorSummary}. Desligado = sem pontos, p/ comparar FPS na mesma cena` : "Chuvas de meteoros nas datas reais pelo radiante, esporádicos e bólido verde-azulado. Desligado = sem pontos"} />
        <div className="rounded border border-slate-800 bg-slate-900/50 px-2.5 py-2">
          <div className="flex items-center justify-between text-[11px] font-bold text-slate-200">
            <span>Intensidade dos meteoros</span>
            <span className="font-mono text-amber-300">{Math.round((options.meteorIntensity ?? 1) * 100)}%</span>
          </div>
          <input type="range" min={0.1} max={4} step={0.1} value={options.meteorIntensity ?? 1}
            onChange={(e) => set({ meteorIntensity: Number(e.target.value) })}
            className="w-full accent-amber-400" aria-label="Intensidade dos meteoros" />
          <div className="text-[10px] leading-snug text-slate-500">100% é a taxa real das efemérides (ZHR × altura do radiante × céu limpo/Lua/poluíção). Aumente p/ ver chuva fora de época ou testar o bólido.</div>
        </div>
        <div className="rounded border border-slate-800 bg-slate-900/50 px-2.5 py-2">
          <div className="flex items-center justify-between text-[11px] font-bold text-slate-200">
            <span>Intensidade do arco-íris</span>
            <span className="font-mono text-amber-300">{Math.round((options.rainbowIntensity ?? 1) * 100)}%</span>
          </div>
          <input type="range" min={0} max={2} step={0.05} value={options.rainbowIntensity ?? 1}
            onChange={(e) => set({ rainbowIntensity: Number(e.target.value) })}
            className="w-full accent-amber-400" aria-label="Intensidade do arco-íris" />
          <div className="text-[10px] leading-snug text-slate-500">A ordem das cores é cálculo (dispersão na gota): primário vermelho por fora, laranja, amarelo, verde, azul, anil, violeta por dentro; secundário invertido e bem mais fraco, c/ a banda escura de Alexandre entre eles. Este slider só regula a força.</div>
        </div>
        <Toggle on={options.horizonCurvature ?? true} onClick={() => set({ horizonCurvature: !(options.horizonCurvature ?? true) })}
          label="Curvatura real do horizonte" hint={snap ? `A Terra curva no render (a física local continua plana p/ pouso/colisão): terreno, oceano fosco, nuvens e prédios descem com a distância pela fórmula real d²/2R — 50 km caem ~196 m, 100 km ~785 m — e o horizonte distante fecha até ~420 km. Agora ele está a ~${Math.round(snap.horizonDistanceKm)} km, mergulhando ${snap.horizonDipDeg.toFixed(1)}° abaixo da horizontal (suba a 10 km sobre o mar: ~357 km e 3,2°, e compare ligando/desligando na mesma cena). Objetos distantes somem de baixo p/ cima, como na vida real. Desligado = plano clássico, p/ comparar FPS no mesmo cenário` : "Terreno/oceano descem d²/2R e o horizonte mergulha com a altitude. Desligado = plano clássico"} />
        <Toggle on={options.precipOptics ?? true} onClick={() => set({ precipOptics: !(options.precipOptics ?? true) })}
          label="Ótica da precipitação (arco-íris/glória/fogbow/halo)" hint={snap ? `Fenômenos pela geometria, sem desenho colado: com chuva na direção oposta ao Sol e Sol baixo atrás nasce o arco primário a 42° do ponto antissolar (violeta dentro, vermelho fora), o secundário invertido a ~51° e a banda escura de Alexandre entre eles — de altitude olhando p/ baixo o círculo fecha inteiro. Acima da nuvem, glória em anéis ao redor da sombra da aeronave; na névoa com Sol baixo, fogbow branco e largo; no cirrus, halo de 22° ao redor do Sol. Agora: arco ${Math.round(snap.opticsPrimary * 100)}% · glória ${Math.round(snap.opticsGlory * 100)}% · fogbow ${Math.round(snap.opticsFogbow * 100)}% · halo ${Math.round(snap.opticsHalo * 100)}%. Desligado = sem domo, p/ comparar FPS no mesmo cenário` : "Arco-íris, glória, fogbow e halo pela geometria Sol/antissolar. Desligado = sem domo"} />
        <Toggle on={options.wxRadarOrganic ?? true} onClick={() => set({ wxRadarOrganic: !(options.wxRadarOrganic ?? true) })}
          label="Radar WX orgânico (mancha em dBZ)" hint="Fim das bolotinhas: o radar amostra o mesmo campo de células que gera as nuvens e a chuva da cena e desenha mancha contínua com degradê por refletividade — verde nas bordas, amarelo no meio, vermelho/magenta no núcleo do CB. Varredura em leque à frente da proa, alcance nos botões do radar, tilt e ganho ajustáveis na própria janela (tilt alto passa por cima da chuva baixa; tilt baixo traz eco de solo perto do relevo). Atrás de célula muito forte forma área cega por atenuação, e nuvem sem precipitação quase não aparece — radar vê chuva, não nuvem. Célula vermelha no radar é a célula de chuva que você vê na cena. Desligado = bolotinhas clássicas, p/ comparar FPS na mesma cena" />
        <Toggle on={options.cloudShadowRain ?? true} onClick={() => set({ cloudShadowRain: !(options.cloudShadowRain ?? true) })}
          label="Sombra de nuvem + chuva localizada" hint={snap ? `Cada nuvem projeta a sombra no solo ao longo do Sol (Sol baixo = sombra longa e difusa, à noite some; cirrus quase nada, CB escurece forte — ${snap.cloudShadows} sombras agora) e cada célula que precipita ganha cortina da base ao solo, inclinada pelo cisalhamento, com estrias descendentes: prateada com o Sol atrás (é onde o arco-íris nasce), escura contra o Sol. Ar seco abaixo = virga, a chuva evapora antes do solo. Vale p/ chuva, neve, granizo e chuva congelante conforme a célula. Dentro da cortina a precipitação em partículas liga forte e sacode (${snap.precipCurtains} cortinas agora; em você: ${Math.round(snap.localPrecip01 * 100)}%); fora dela não chove, mesmo com tempo regional chuvoso — atravesse a borda e veja ligar/desligar. Desligado = sem sombra/cortina e chuva regional em todo lugar, p/ comparar FPS na mesma cena` : "Sombra projetada no solo + cortina de precipitação por célula (virga/cisalhamento). Desligado = chuva regional clássica"} />
        <Toggle on={options.wakeTurbulence ?? true} onClick={() => set({ wakeTurbulence: !(options.wakeTurbulence ?? true) })}
          label="Esteira de turbulência (vórtices)" hint={snap ? `Cada aeronave deixa o par de vórtices de ponta com força da sustentação do momento: pesado, lento e com flap (aproximação do 737, Γ≈320 m²/s) é o perigo; leve e rápido quase nada — as categorias emergem da conta. Os vórtices descem ~2 m/s, derivam com o vento (vento cruzado limpa a pista), afastam-se perto do solo e decaem em 1–3 min. Pouse de Cessna logo atrás do 737 do circuito e sinta o tranco de rolagem; em dia úmido as cordas brancas dos núcleos aparecem e dá p/ desviar, em dia seco a esteira é invisível. Vale p/ NPC, multiplayer e ADS-B próximo (${snap.wakeSegments} trechos vivos; induzido em você agora: ${snap.wakeInducedMs.toFixed(1)} m/s). Desligado = sem esteira nem tranco, p/ comparar FPS/sensação na mesma cena` : "Vórtices de ponta pela sustentação real; cruzar atrás dá tranco de rolagem. Desligado = sem esteira"} />
        <Toggle on={options.contrail ?? true} onClick={() => set({ contrail: !(options.contrail ?? true) })}
          label="Esteira de condensação (contrail)" hint={snap ? `Risco no céu só quando a física manda: o critério de Schmidt–Appleman (temperatura/pressão/umidade no nível de voo + eficiência do motor) decide se forma — no FL350 forma abaixo de ≈−48 °C, no FL300 normalmente não, com pós-combustão precisa de ar mais frio. Se a camada estiver supersaturada de gelo, o risco persiste, alarga com o cisalhamento e vira cirrus; ar seco = risco curto ou nenhum. Vale p/ você, NPC e ADS-B em cruzeiro (${snap.contrailSegments} trechos vivos). No seu nível agora: ${snap.contrailForms ? `formando (margem ${snap.contrailMarginC.toFixed(1)} °C)` : `sem formar (margem ${snap.contrailMarginC.toFixed(1)} °C)`}, umidade de gelo estimada ${snap.contrailRhIcePct}%${snap.contrailPersistent ? " — camada supersaturada, risco persistente" : ""}. Perfil vertical estimado da meteorologia de superfície (sem sondagem real). Desligado = sem fitas, p/ comparar FPS na mesma cena` : "Contrail por Schmidt–Appleman + supersaturação de gelo. Desligado = sem fitas"} />
        <Toggle on={options.otherAircraftSound ?? true} onClick={() => set({ otherAircraftSound: !(options.otherAircraftSound ?? true) })}
          label="Som das outras aeronaves" hint={snap ? `Quem está perto soa de verdade: pool das aeronaves mais audíveis (NPC do circuito, multiplayer e ADS-B — ${snap.emittersActive} soando agora${snap.emittersLabel ? `: ${snap.emittersLabel}` : ""}) com Doppler de quem passa, distância, direção (escape atrás é rugido, frente é assovio do fan; hélice é pulsação), absorção atmosférica pela umidade (longe perde o agudo primeiro) e cone de Mach. Parado na torre ou no pátio você ouve quem passa, o toque e o chiado de quem pousa, o reverso no rollout e a corrida de quem decola. Desligado = só a sua aeronave, como antes (A/B na mesma cena)` : "NPC/multiplayer/ADS-B próximos soam com Doppler e distância. Desligado = só a sua aeronave"} />
        <Toggle on={options.npcs ?? true} onClick={() => set({ npcs: !(options.npcs ?? true) })}
          label="NPCs (tráfego IA do circuito)" hint="Ligado (padrão): o tráfego IA do aeroporto voa o circuito com física, rádio, som, radar e colisão. Desligado: os NPCs do circuito somem de verdade — sem modelo, etiqueta, física, som, radar/mapa, colisão, armas nem rádio — e param de custar performance; religar traz cada um de volta de onde parou, sem teleporte. Não afeta o tráfego real ADS-B, multiplayer, navios nem NPC criado via MCP (esse continua ativo mesmo com a opção desligada). Guerra declarada não quebra: o alvo some e volta ao religar" />
        <Toggle on={options.npcPhysics ?? true} onClick={() => set({ npcPhysics: !(options.npcPhysics ?? true) })}
          label="NPC com física e inteligência" hint={snap ? `O tráfego do circuito não salta mais de ponto a ponto: cada NPC voa pelo mesmo modelo físico seu, pilotado por piloto automático que comanda pitch/roll/manete/freio — inércia, vento cruzado (ele craba na final), esteira, trem, dano e som do motor emergem das mesmas contas. Ele voa o circuito retangular na velocidade da categoria, mantém separação de quem vai à frente, desvia de conflito, arremete se a pista estiver ocupada ou a aproximação instável (a torre avisa), e taxia com freio e curvas por física, parando atrás de quem está à frente. LOD por distância (${snap.npcPhysicsLabel}): perto física completa a 240 Hz, longe passo maior sem teleporte ao aproximar. Desligado = NPC cinemático clássico, p/ comparar na mesma cena` : "NPC voa pelo mesmo flightModel, com piloto automático, separação, arremetida e LOD. Desligado = cinemático clássico"} />
        <Toggle on={options.impactSound ?? true} onClick={() => set({ impactSound: !(options.impactSound ?? true) })}
          label="Som de impacto (tiro no casco + crack)" hint="Toda aeronave atingida soa: no seu cockpit, tiro batendo na estrutura por condução pelo casco, com timbre da peça (canopy estilhaça agudo, asa ressoa, fuselagem é baque surdo); de fora, estalos espacializados na outra aeronave, chegando atrasados pela distância. Projétil supersônico passando perto sem acertar faz o crack seco. Desligado = impactos mudos, como antes" />
        <Toggle on={options.localizedDamage ?? true} onClick={() => set({ localizedDamage: !(options.localizedDamage ?? true) })}
          label="Dano localizado completo (por peça)" hint={snap ? `O tiro pega onde pega: leme, profundor, semiasas/flaps, fuselagem, motor, tanque, trem e canopy têm saúde contínua própria — tiro no leme tira a guinada aos poucos (você compensa com o que restou ou perde o eixo pela física), asa furada rola p/ o lado avariado e vaza combustível em fita do furo até o tanque esvaziar, motor furado perde empuxo e solta óleo, fogo localizado se espalha p/ as peças vizinhas se houver combustível, estrutura enfraquecida cede se você puxar G, e rádio/hidráulica/trem falham conforme a peça. Furo fica marcado onde pegou e a peça só desprende no fim da saúde. Explosão é só o fim da cadeia (tanque em chamas ou velocidade × combustível no impacto) — hp zerado por tiros cai despedaçando. Vale p/ você, NPC (piloto automático compensa e declara Mayday p/ pouso forçado) e multiplayer (a peça vai no evento). Sua aeronave agora: ${snap.damageSummary}. Desligado = estágios clássicos de hp (55%/30% arrancam peça da lista fixa), p/ comparar na mesma cena` : "Saúde contínua por peça, fogo/vazamento/sistemas. Desligado = estágios clássicos"} />
        <Toggle on={options.trafficGlbOnly ?? false} onClick={() => set({ trafficGlbOnly: !(options.trafficGlbOnly ?? false) })}
          label="Tráfego só com GLB (NPC + ADS-B)" hint="Desligado (padrão): NPC e tráfego real nascem no modelo procedural e trocam pelo GLB do catálogo assim que ele carrega — exato do tipo quando houver (A319 não vira B737 havendo Airbus; B38M/E195 casam pelo código ICAO e pela pintura do operador), família próxima como aproximação indicada com ≈. Ligado: o procedural vira placeholder invisível e só GLB aparece — para quando o catálogo estiver completo. Modelo novo carregado no catálogo entra automaticamente, sem código novo" />
        <Toggle on={options.adsbRupture ?? true} onClick={() => set({ adsbRupture: !(options.adsbRupture ?? true) })}
          label="Ruptura ADS-B (Mayday + fantasma)" hint={snap ? `Tráfego real intacto segue o dado ADS-B suavizado. Se for atingido EM GUERRA (em paz é protegido: a torre cobra quem atirou), a cópia local assume a física pelo mesmo modelo seu + piloto automático, com o dano localizado da peça que pegou, e DIVERGE do voo real — que continua como fantasma translúcido onde o avião de verdade está. O piloto declara Mayday (Pan-Pan se leve e estabilizado) pedindo direção, a torre libera a pista do aeroporto adequado mais próximo (sem motor, o alcançável no planeio), o tráfego do circuito abre caminho e quem atirou é cobrado na frequência. Dano leve estabiliza e pousa sem pressa; tanque/motor/fogo seguem o dano, explosão só no fim da cadeia. Se o sinal real sumir/voltar, só o fantasma some/reacende — a cópia nunca teleporta. Ao acompanhar um voo rompido, o checkbox no cartão alterna entre simulado avariado e fantasma real. Agora: ${snap.adsbRuptureLabel}. Desligado = tráfego real clássico (hp agregado, some ao zerar), p/ comparar na mesma cena` : "Atingido em guerra vira cópia com física + Mayday; voo real vira fantasma. Em paz, protegido. Desligado = clássico"} />
        <div className="rounded border border-slate-800 bg-slate-900/50 px-2.5 py-2">
          <div className="flex items-center justify-between text-[11px] font-bold text-slate-200">
            <span>Permanência do voo ADS-B após acompanhar</span>
            <span className="font-mono text-amber-300">{options.adsbKeepMinutes ?? 3} min</span>
          </div>
          <input type="range" min={0} max={30} step={1} value={options.adsbKeepMinutes ?? 3}
            onChange={(e) => set({ adsbKeepMinutes: Number(e.target.value) })}
            className="w-full accent-amber-400" aria-label="Minutos de permanência do voo ADS-B após parar de acompanhar" />
          <div className="text-[10px] leading-snug text-slate-500">Voo acompanhado nunca some (sem sinal, a posição é extrapolada). Ao parar de acompanhar, ele continua existindo por este tempo; marcado PERMANECER na janela de tráfego real, fica até desmarcar.</div>
        </div>
        <div className="rounded border border-slate-800 bg-slate-900/50 px-2.5 py-2">
          <div className="flex items-center justify-between text-[11px] font-bold text-slate-200">
            <span>Raio da lista de tráfego real próximo</span>
            <span className="font-mono text-amber-300">{options.adsbListRadiusKm ?? 56} km</span>
          </div>
          <input type="range" min={10} max={500} step={2} value={options.adsbListRadiusKm ?? 56}
            onChange={(e) => set({ adsbListRadiusKm: Number(e.target.value) })}
            className="w-full accent-amber-400" aria-label="Raio em km da lista de tráfego real próximo" />
          <div className="text-[10px] leading-snug text-slate-500">Só a lista da janela ADS-B (padrão 56 km, o raio próximo de antes). A captação e o mapa continuam mostrando tudo até 500 km, sem mudar com esta opção. Voo acompanhado ou marcado PERMANECER aparece na lista mesmo fora do raio.</div>
        </div>
        <Toggle on={options.gEffects ?? true} onClick={() => set({ gEffects: !(options.gEffects ?? true) })}
          label="Efeito de G no piloto (blackout · red-out)" hint="Ligado (padrão): manobra forte escurece as bordas da tela até o blackout em +G e avermelha no red-out em −G, como o corpo sente. Desligado: nem blackout nem red-out — a tela fica limpa em qualquer manobra. Só o efeito visual muda; física, limite estrutural e dano por excesso de G continuam iguais" />
        <Toggle on={options.showDashboard ?? true} onClick={() => set({ showDashboard: !(options.showDashboard ?? true) })}
          label="Dashboard compacto (IAS · altitude · QNH · V/S)" hint="Ligado (padrão): com o painel de instrumentos oculto (P), a faixa compacta embaixo mostra IAS, Mach, altitude, QNH, velocidade vertical, proa, motor, G, trem, flap e o resto. Desligado: a faixa some e a tela fica limpa — avisos críticos (estol, pull up, míssil, fogo) continuam aparecendo" />
        <Toggle on={options.showWeaponsList ?? true} onClick={() => set({ showWeaponsList: !(options.showWeaponsList ?? true) })}
          label="Listagem de armamentos embaixo" hint="Ligado (padrão): a faixa embaixo lista canhão, bomba, míssil IR, míssil radar, flare/chaff e pontos, com a arma selecionada destacada. Desligado: a faixa some — seleção e disparo pelas teclas/botões continuam iguais, e avisos críticos não somem" />
        <Toggle on={options.dynamicResolution ?? true} onClick={() => set({ dynamicResolution: !(options.dynamicResolution ?? true) })}
          label="Escala dinâmica de resolução" hint={snap ? `Ligada (padrão): se o quadro estourar o orçamento de 60 fps, a resolução do cenário 3D desce em degraus até o piso de qualidade (50% do teto do preset: high até 1,0, medium até 0,75, low até 0,5 de pixelRatio) e volta a subir com folga sustentada, sem oscilar. Só o canvas 3D escala — HUD, painéis, janelas e textos ficam nítidos na resolução nativa. Agora: ${snap.renderScalePct}% do teto (pixelRatio ${snap.renderPixelRatio.toFixed(2)}), ${snap.fps} fps. Desligada: resolução fixa do preset de qualidade, como antes` : "Ligada (padrão): o cenário 3D desce de resolução se o quadro estourar e volta com folga; a interface fica nítida. Desligada = resolução fixa do preset"} />
        <div title={!showHints ? "Etiquetas sobre navios e/ou aviões no cenário 3D. Padrão desligado. Mapa e radar continuam como estão, com os toggles próprios. Tecla T cicla os modos" : undefined} className="rounded-lg border border-slate-700 bg-slate-900/70 p-2.5">
          <div className="mb-1 flex items-center justify-between">
            <span className="text-[10px] font-bold tracking-widest text-slate-400">ETIQUETAS 3D (TAGS)</span>
            <span className="font-mono text-[10px] text-amber-300">{labelModeLabel(normalizeLabelMode(options.labels3dMode))}</span>
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {([
              ["off", "DESLIG."],
              ["ships", "NAVIOS"],
              ["planes", "AVIÕES"],
              ["both", "AMBOS"],
            ] as const).map(([mode, label]) => (
              <button key={mode} onClick={() => set({ labels3dMode: mode })}
                className={`rounded-lg border py-2 text-[9px] font-bold ${normalizeLabelMode(options.labels3dMode) === mode ? "border-sky-400/70 bg-sky-500/15 text-sky-200" : "border-slate-700 bg-slate-900 text-slate-400"}`}>
                {label}
              </button>
            ))}
          </div>
          {showHints && <div className="mt-1.5 text-[10px] leading-snug text-slate-500">Etiquetas sobre navios e/ou aviões no cenário 3D, desligadas por padrão. Mapa e radar continuam como estão, com os toggles próprios deles. Tecla T (ou botão TAGS) cicla: desligadas → ambos → aviões → navios.</div>}
        </div>
        <Toggle on={options.autoRespawn ?? true} onClick={() => set({ autoRespawn: !(options.autoRespawn ?? true) })}
          label="Respawn automático ao morrer" hint="Ligado (padrão): ao morrer/explodir, renasce sozinho após alguns segundos (ENTER renasce antes). Desligado: a aeronave fica onde caiu, sem timer forçando, e a câmera fica livre em torno dos destroços — arrastar orbita, roda do mouse/pinch dá zoom, botão direito/meio ou Shift+arrastar faz pan, clique duplo reenquadra. Explore a cena o tempo que quiser e respawne manualmente com ENTER ou o botão RENASCER AGORA na tarja" />
        <Toggle on={options.ships ?? true} onClick={() => set({ ships: !(options.ships ?? true) })}
          label="Navios (AIS real + sintético de porto)" hint={snap ? `O mar ganha tráfego: navios REAIS pelo AIS (Open Waters AIS, leitura anônima sem conta — o aisstream.io encerrou em 31/12/2026) num raio de ~150 km ao redor da sua aeronave, com nome, tipo e tamanho de verdade, etiqueta verde AIS REAL, modelo procedural por tipo (carga com contêineres, tanque, passageiros, pesca, rebocador, veleiro), esteira de espuma em movimento e extrapolação por rumo/velocidade entre reportes. Cobertura AIS é costeira (receptor voluntário/autoridade): onde não houver navio real e houver porto perto, entra tráfego SINTÉTICO de porto (ancorado no fundeio, entrando/saindo pelo canal), etiqueta âmbar SIMULAÇÃO p/ nunca confundir. Oceano aberto sem cobertura fica vazio, honesto. Modelo perto, longe só contato no mapa. Agora: ${snap.shipsLabel}. Desligado = sem busca nem modelos, p/ comparar FPS na mesma cena` : "AIS real identificado + sintético de porto sem cobertura. Desligado = sem navios"} />
        <Toggle on={options.envDamage ?? true} onClick={() => set({ envDamage: !(options.envDamage ?? true) })}
          label="Danos ambientais (granizo · CB · gelo · raio · wind shear)" hint={snap ? `O perigo mora onde a célula está (a mesma do radar WX/cortina): dentro do núcleo de granizo, bordos de ataque, canopy e superfícies apanham por peça — intensidade × velocidade² × exposição, desacelerar e sair salva. Turbulência de CB cobra estresse estrutural crescente com a velocidade (reduza p/ penetração). Em nuvem úmida perto do nível de congelamento o gelo acumula nos bordos: sustentação cai, arrasto e velocidade de estol sobem até sair da nuvem, descer p/ ar quente ou ligar o anti-gelo (F6). Raio derruba rádio/sistemas por um tempo, sem explodir ninguém. Célula convectiva perto do solo gera outflow + downdraft: wind shear/microburst na final como vento de verdade — arremeta. Vale p/ você, NPC do circuito e cópia ADS-B rompida. Clima real usa o perfil Open-Meteo (freezing level, CAPE/LI/CIN, níveis de pressão); sem perfil, estimativa por lapse rate declarada. Agora em você: ${snap.envSummary}. Desligado = clima só visual, p/ comparar na mesma cena` : "Granizo/CB/gelo/raio/wind shear localizados na célula, por peça. Desligado = clima só visual"} />
        <Toggle on={options.longFlight ?? true} onClick={() => set({ longFlight: !(options.longFlight ?? true) })}
          label="Voo longo (antimeridiano · escala · destino)" hint={snap ? `O mundo não acaba no aeroporto de partida: cruzar o Pacífico (Rio→Tóquio) não quebra mais tiles/relevo/meteorologia/ADS-B no antimeridiano, a escala geográfica é corrigida por reancoragem ao mudar de latitude (sem teleporte e sem quebrar multiplayer), a origem de render flutua com você p/ a imagem não tremer a milhões de metros, e aeroporto do catálogo vira destino de verdade ao se aproximar — Haneda (RJTT) entrou no catálogo p/ isso, com platô achatado e pista desenhada. Agora: ${snap.longFlightSummary}. Desligado = escala fixa da partida (~12% de erro Rio→Tóquio) e render clássico, p/ comparar na mesma cena; o wrap do antimeridiano fica sempre, é correção` : "Pacífico sem quebra, escala corrigida por latitude, render sem tremor longe da origem e destino do catálogo utilizável (Haneda RJTT). Desligado = clássico"} />
        <Toggle on={options.hybridSound ?? true} onClick={() => set({ hybridSound: !(options.hybridSound ?? true) })}
          label="Som híbrido (amostras + procedural)" hint={snap ? `Corpo da turbina por amostras reais em loop por regime (idle/militar/pós-combustão, partida e corte) com crossfade e pitch pelo RPM, e a camada procedural por cima p/ o que varia com a física (vento, buffet, Doppler, absorção). Estado agora: ${snap.sampleBankStatus}. Ainda não há amostras de licença livre verificável no repositório — nada foi baixado nem pago; o carregamento está pronto (public/audio/engine/manifest.json, ver README lá) e até lá o procedural melhorado assume. Desligado = procedural puro, p/ comparar na mesma cena` : "Amostras por regime + procedural; sem amostras, procedural melhorado. Desligado = procedural puro"} />
        <Toggle on={options.waterPolygonOffset} onClick={() => set({ waterPolygonOffset: !options.waterPolygonOffset })}
          label="PolygonOffset na água" hint="Faz a água vencer o empate de profundidade com os tiles" />
        <Toggle on={options.dynamicNearFar} onClick={() => set({ dynamicNearFar: !options.dynamicNearFar })}
          label="Near/Far dinâmico da câmera" hint="Ajusta a precisão de profundidade conforme a altitude" />

        {/* idioma do ATC: pt / en / es / misturado */}
        <div title={!showHints ? "Fraseologia, texto do rádio e voz do controlador e do tráfego no idioma escolhido. Misturado: cada estação e aeronave com seu idioma consistente, alternando pt/en/es como num espaço aéreo internacional" : undefined} className="rounded-lg border border-slate-700 bg-slate-900/70 p-2.5">
          <div className="mb-1 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-[10px] font-bold tracking-widest text-slate-400">IDIOMA DO ATC</span>
          </div>
          <div className="grid grid-cols-2 gap-1.5 min-[560px]:grid-cols-4">
            {([
              ["pt", "PORTUGUÊS"],
              ["en", "ENGLISH"],
              ["es", "ESPAÑOL"],
              ["mixed", "MIXED"],
            ] as const).map(([mode, label]) => (
              <button key={mode} onClick={() => set({ atcLanguage: mode })}
                className={`rounded-lg border py-2 text-[9px] font-bold ${(options.atcLanguage ?? "pt") === mode ? "border-sky-400/70 bg-sky-500/15 text-sky-200" : "border-slate-700 bg-slate-900 text-slate-400"}`}>
                {label}
              </button>
            ))}
          </div>
          {showHints && <p className="mt-1 text-[9px] leading-3.5 text-slate-500">
            {(options.atcLanguage ?? "pt") === "mixed"
              ? "Misturado: torre, solo, aproximação e cada aeronave com seu idioma (pt/en/es), consistente por estação/aeronave — ninguém troca no meio da conversa, e a fala dirigida a você pode vir em qualquer um dos três. Voz acompanha o idioma de cada fala."
              : "Fraseologia, texto do rádio e voz do controlador e do tráfego neste idioma. Você pode pedir em português, inglês ou espanhol que a torre entende."}
          </p>}
        </div>

        {/* ATC ao vivo (torre real, serviço externo) */}
        <Toggle on={options.liveAtc} onClick={() => set({ liveAtc: !options.liveAtc })}
          label="ATC ao vivo (torre real)" hint="Ouvir torre real via Broadcastify: exige chave de API e cobre poucas torres. Desligado, não chama o serviço nem toca áudio; o rádio/PTT do simulador não muda" />

        {/* interface */}
        <Toggle on={options.autoHideToolbar} onClick={() => set({ autoHideToolbar: !options.autoHideToolbar })}
          label="Menu superior em gavetinha" hint="Recolhe o menu de botões; abre/fecha só clicando na linguetinha MENU no topo (sem abrir ao aproximar o mouse)" />
        <Toggle on={options.autoRetractToolbar ?? false} onClick={() => set({ autoRetractToolbar: !(options.autoRetractToolbar ?? false) })}
          label="Recolhimento automático do menu superior" hint="Com a gavetinha acima desabilitada: clique no puxador MENU p/ descer a barra; com o puxador aberto, ela aparece ao aproximar o mouse do topo e recolhe ao afastar. Puxador fechado, os botões não aparecem nem com o automático habilitado. Com a gavetinha habilitada, vale só o clique no puxador" />
        <Toggle on={options.drawerTabNames ?? false} onClick={() => set({ drawerTabNames: !(options.drawerTabNames ?? false) })}
          label="Nomes nas abinhas das gavetinhas" hint="Desligado (padrão): na lateral fica só o puxadorzinho e o nome da gaveta aparece ao passar o mouse. Ligado: nome escrito na aba fechada. Gaveta aberta nunca mostra nome na aba — só o puxador com a setinha p/ recolher" />

        {/* head tracking: câmera frontal local, só na vista cockpit */}
        <Toggle on={options.headTracking ?? false} onClick={() => {
            const next = !(options.headTracking ?? false);
            set({ headTracking: next });
            if (next) onHeadTrackingArm?.();
          }}
          label="Head tracking no cockpit (câmera frontal)" hint="Desligado por padrão e só pede permissão de câmera ao ligar. A imagem é processada localmente no seu navegador para estimar só a posição/direção da cabeça: não identifica você, não grava e não envia imagem. Na vista cockpit, virar a cabeça olha p/ os lados/cima/baixo e chegar p/ frente aproxima do painel/vidro. Desligar apaga a câmera na hora; aba oculta também pausa e desliga" />
        {(options.headTracking ?? false) && (
          <div className="space-y-2 rounded-lg border border-sky-800/70 bg-sky-950/30 p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[10px] font-bold tracking-widest text-sky-300">🎥 CALIBRAÇÃO DA CABEÇA</span>
              <span className="font-mono text-[10px] text-slate-300">
                {headTrackingStatus?.kind === "tracking"
                  ? `${headTrackingStatus.yawDeg ?? 0}° · ${headTrackingStatus.pitchDeg ?? 0}° · zoom ${Math.round((headTrackingStatus.lean ?? 0) * 100)}%`
                  : headTrackingStatus?.kind ?? "off"}
              </span>
            </div>
            <p className="text-[9px] leading-3.5 text-slate-400">
              {headTrackingStatus?.message ?? "Ative a câmera e olhe para o centro da tela."}
            </p>
            <div className="flex gap-1.5">
              <button onClick={() => { onHeadTrackingArm?.(); onHeadTrackingCalibrate?.(); }}
                className="flex-1 rounded border border-sky-500/70 bg-sky-500/15 px-2 py-1.5 text-[10px] font-black tracking-wide text-sky-200">
                {headTrackingStatus?.kind === "needs-gesture" || headTrackingStatus?.kind === "denied" ? "ATIVAR CÂMERA" : "CENTRAR / CALIBRAR"}
              </button>
              <button onClick={() => set({
                  headTrackingSensitivity: 1.35, headTrackingSmoothing: 0.55,
                  headTrackingInvertX: false, headTrackingInvertY: false,
                  headTrackingYawLimitDeg: 64, headTrackingPitchLimitDeg: 43,
                  headTrackingZoom: 1,
                })}
                className="rounded border border-slate-700 bg-slate-800 px-2 py-1.5 text-[10px] font-bold text-slate-300">
                PADRÃO
              </button>
            </div>
            {([
              ["Sensibilidade do giro", "headTrackingSensitivity", 0.4, 2.2, 0.05, `${Math.round((options.headTrackingSensitivity ?? 1.35) * 100)}%`],
              ["Suavização", "headTrackingSmoothing", 0, 1, 0.05, `${Math.round((options.headTrackingSmoothing ?? 0.55) * 100)}%`],
              ["Limite esquerda/direita", "headTrackingYawLimitDeg", 20, 80, 1, `${Math.round(options.headTrackingYawLimitDeg ?? 64)}°`],
              ["Limite cima/baixo", "headTrackingPitchLimitDeg", 15, 55, 1, `${Math.round(options.headTrackingPitchLimitDeg ?? 43)}°`],
              ["Aproximação / zoom ao chegar p/ frente", "headTrackingZoom", 0, 2, 0.05, `${Math.round((options.headTrackingZoom ?? 1) * 100)}%`],
            ] as const).map(([label, key, min, max, step, value]) => (
              <label key={key} className="block">
                <span className="flex items-center justify-between text-[10px] font-bold text-slate-300">
                  <span>{label}</span><span className="font-mono text-sky-300">{value}</span>
                </span>
                <input type="range" min={min} max={max} step={step}
                  value={options[key] ?? (key === "headTrackingSensitivity" ? 1.35 : key === "headTrackingSmoothing" ? 0.55 : key === "headTrackingYawLimitDeg" ? 64 : key === "headTrackingPitchLimitDeg" ? 43 : 1)}
                  onChange={(e) => set({ [key]: Number(e.target.value) } as Partial<SimOptions>)}
                  className="w-full accent-sky-400" aria-label={label} />
              </label>
            ))}
            <div className="grid grid-cols-2 gap-1.5">
              <button onClick={() => set({ headTrackingInvertX: !(options.headTrackingInvertX ?? false) })}
                aria-pressed={options.headTrackingInvertX ?? false}
                className={`rounded border py-1.5 text-[9px] font-bold ${(options.headTrackingInvertX ?? false) ? "border-sky-400/70 bg-sky-500/15 text-sky-200" : "border-slate-700 bg-slate-900 text-slate-400"}`}>
                INVERTER ESQ/DIR
              </button>
              <button onClick={() => set({ headTrackingInvertY: !(options.headTrackingInvertY ?? false) })}
                aria-pressed={options.headTrackingInvertY ?? false}
                className={`rounded border py-1.5 text-[9px] font-bold ${(options.headTrackingInvertY ?? false) ? "border-sky-400/70 bg-sky-500/15 text-sky-200" : "border-slate-700 bg-slate-900 text-slate-400"}`}>
                INVERTER CIMA/BAIXO
              </button>
            </div>
            <p className="text-[8px] leading-3 text-slate-500">
              Funciona no celular e no desktop, só na vista cockpit. W/S/A/D continuam valendo e somam com a cabeça; mouse-piloto/orbit não são afetados.
            </p>
          </div>
        )}

        {/* controles virtuais */}
        <Toggle on={options.showVirtualControls} onClick={() => set({ showVirtualControls: !options.showVirtualControls })}
          label="Manches virtuais na tela" hint="Manete + manche + botões de armas (mobile)" />

        {options.showVirtualControls && (
          <>
            <div className="grid grid-cols-2 gap-1.5">
              <button onClick={() => set({ invertHands: false })}
                className={`flex items-center justify-center gap-1 rounded-lg border py-2 text-[10px] font-bold ${!options.invertHands ? "border-sky-400/70 bg-sky-500/15 text-sky-200" : "border-slate-700 bg-slate-900 text-slate-400"}`}>
                <Hand size={12} /> DIREITO
              </button>
              <button onClick={() => set({ invertHands: true })}
                className={`flex items-center justify-center gap-1 rounded-lg border py-2 text-[10px] font-bold ${options.invertHands ? "border-sky-400/70 bg-sky-500/15 text-sky-200" : "border-slate-700 bg-slate-900 text-slate-400"}`}>
                <Hand size={12} className="-scale-x-100" /> CANHOTO
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button onClick={() => set({ controlMode: "stick" })}
                className={`flex items-center justify-center gap-1 rounded-lg border py-2 text-[10px] font-bold ${options.controlMode === "stick" ? "border-emerald-400/70 bg-emerald-500/15 text-emerald-200" : "border-slate-700 bg-slate-900 text-slate-400"}`}>
                <Hand size={12} /> MANCHE 3D
              </button>
              <button onClick={() => set({ controlMode: "tilt" })}
                className={`flex items-center justify-center gap-1 rounded-lg border py-2 text-[10px] font-bold ${options.controlMode === "tilt" ? "border-emerald-400/70 bg-emerald-500/15 text-emerald-200" : "border-slate-700 bg-slate-900 text-slate-400"}`}>
                <Smartphone size={12} /> ACELERÔMETRO
              </button>
            </div>
            {showHints && <p className="text-[9px] leading-3.5 text-slate-500">
              {options.controlMode === "tilt"
                ? "Inclinação do aparelho controla a aeronave (iOS pede permissão ao ativar)."
                : "Manche tridimensional no canto inferior: arraste para comandar arfagem e rolagem."}
            </p>}
          </>
        )}

        {showHints && <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-2 text-[9px] leading-4 text-slate-500">
          <span className="flex items-center gap-1 font-bold text-slate-400"><Sparkles size={10} /> Dica</span>
          O manche virtual envia exatamente os mesmos comandos do teclado (setas ↑↓←→), sem interferir na câmera.
          No desktop, tudo continua funcionando pelas teclas.
        </div>}
      </div>
      </RollUp>
      {/* alça de redimensionar: arrastar o canto ajusta largura/altura */}
      {!rolled && (
        <div
          role="separator"
          aria-label="Redimensionar janela de opções"
          title="Arraste para redimensionar a janela de opções"
          onPointerDown={(e) => {
            resizeDrag.current = {
              sx: e.clientX, sy: e.clientY,
              w: panelSize.w,
              h: panelSize.h > 0 ? panelSize.h : Math.round(window.innerHeight * 0.78),
              sign: api.state.dock === "right" ? -1 : 1,
            };
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            e.preventDefault();
            e.stopPropagation();
          }}
          onPointerMove={(e) => {
            const d = resizeDrag.current;
            if (!d) return;
            const next = {
              w: Math.min(1200, Math.max(330, Math.round(d.w + d.sign * (e.clientX - d.sx)))),
              h: Math.min(Math.round(window.innerHeight * 0.92), Math.max(240, Math.round(d.h + (e.clientY - d.sy)))),
            };
            setPanelSize(next);
            try { localStorage.setItem("sbvs-options-size", JSON.stringify(next)); } catch { /* storage bloqueado */ }
          }}
          onPointerUp={() => { resizeDrag.current = null; }}
          onPointerCancel={() => { resizeDrag.current = null; }}
          onDoubleClick={() => {
            const next = { w: 660, h: 0 };
            setPanelSize(next);
            try { localStorage.setItem("sbvs-options-size", JSON.stringify(next)); } catch { /* storage bloqueado */ }
          }}
          className="absolute bottom-0 right-0 z-10 flex h-5 w-5 cursor-nwse-resize touch-none items-end justify-end p-0.5 text-slate-500 transition hover:text-emerald-300"
        >
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
            <path d="M11 5 L5 11 M11 9 L9 11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" />
          </svg>
        </div>
      )}
      </>
      </ShowHintsContext.Provider>
      )}
    </DrawerPanel>
  );
}
