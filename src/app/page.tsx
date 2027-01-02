"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  Plane, Radio, Crosshair, Users, Sun, Sunset, Moon, Gamepad2, Gauge, Shield, Zap, Flame, Rocket, Bomb, LogOut,
  Keyboard, X, TowerControl, Map as MapIcon, Search, PanelBottomClose, PanelBottomOpen, Radar, Tag, Cpu, MapPin, Mountain, Pause, Play, Volume2, VolumeX, Eraser, Eye, EyeOff, RotateCcw, Maximize, Minimize,
  Clock, Wind, Smartphone, Thermometer, RadioTower, CloudSun, Navigation, SatelliteDish, Headphones, SunMedium, Share2, Check, Copy, AlertCircle, Settings, Trash2, AudioLines, ScrollText } from "lucide-react";
import { AIRCRAFT, byId, registerCustomSpecs, type AircraftSpec } from "@/sim/aircraft";
import { AIRPORTS, airportByIcao, runwayEnds, runwayOf, windFor, tzOf, type Airport } from "@/sim/airports";
import { MAP_PROVIDERS, tileOf, type MapProvider } from "@/sim/geo";
import type { Snapshot, FlightEngine, RemoteState } from "@/sim/engine";
import {
  bestRunway, fetchWeather, fmtLocal, phaseOfDay, solarPosition, startEpoch, windComponents, windKt, windText, type Weather,
} from "@/sim/weather";
import ClockWeather from "@/components/ClockWeather";
import FilterableSelect from "@/components/FilterableSelect";
import {
  SIM_PRESETS, applySimPreset, editSimWeather, normalizeSimWeather,
  type SimCloudKind, type SimWeatherSettings,
} from "@/sim/climate";
import LiveTrafficPanel from "@/components/LiveTrafficPanel";
import LiveAtcPanel, { type AtcTarget } from "@/components/LiveAtcPanel";
import { AtcAudioMixer } from "@/lib/atc/audioMixer";
import { BUILD_INFO } from "@/lib/buildInfo";
import AuxHostPanel from "@/components/AuxHostPanel";
import { startAuxHost } from "@/lib/auxHost";
import { startMcpBridge, loadMcpConfig, saveMcpConfig, generateMcpToken, normalizeMcpUrl, probeMcpBridge, MCP_DEFAULT_URL, type McpConfig, type McpProbe } from "@/lib/mcpBridge";
import { classifyPhase } from "@/lib/atc/phase";
import type { AtcAircraft } from "@/lib/atc/types";
import type { Quality } from "@/sim/terrain";
import { labelModeLabel, nextLabelMode, normalizeLabelMode } from "@/sim/labelMode";
import Cockpit from "@/components/Cockpit";
import RadioPanel, { DEFAULT_VOICE, type RadioMsg, type VoiceSettings } from "@/components/RadioPanel";
import RadarView from "@/components/RadarView";
import MapView from "@/components/MapView";
import AdsbFollowOverlay from "@/components/AdsbFollowOverlay";
import FollowObjectPanel from "@/components/FollowObjectPanel";
import TopMenuWindow from "@/components/TopMenuWindow";
import VirtualControls from "@/components/VirtualControls";
import OptionsPanel, { DEFAULT_OPTIONS, type SimOptions } from "@/components/OptionsPanel";
import HeadTrackingController from "@/components/HeadTrackingController";
import {
  sanitizeHeadTrackingSettings,
  type HeadTrackingStatus,
} from "@/sim/headTracking";
import { toggleDrawerWindow } from "@/components/DrawerPanel";
import type { FlightRouteInfo } from "@/app/api/adsb/route/route";
import { RadioAudioProcessor } from "@/lib/radio/RadioAudioProcessor";
import { RadioCommunicationManager } from "@/lib/radio/RadioCommunicationManager";
import { cleanForTts, speechUrgency } from "@/lib/radio/text";
import { icaoSpeech } from "@/lib/atc/phonetic";
import { deleteAircraftRemote, loadCatalog, refFromEntry, setVisualSource, visualSourceFor, type CatalogDto, type ImportedModelRef, type VisualSource } from "@/lib/aircraft/catalog/client";
import type { VisualDiagnostics } from "@/lib/aircraft/factory";
import { profileForMessage } from "@/lib/radio/profiles";
import { DEFAULT_RADIO_FX, normalizeRadioFx } from "@/lib/radio/settings";
import { AdsbTowerDirector } from "@/lib/atc/adsbTower";
import { RadioQueue, clampVoiceRate, pilotVoiceProfile } from "@/lib/atc/radioQueue";
import { playFluentRadioVoice, stopPilotAudio } from "@/lib/atc/pilotAudio";
import {
  atcLangTag, atcStationLabel, atcStationName, normalizeAtcLanguageMode,
  atcSpeakerVoice, resolveAtcLanguage, translateRadioText, type AtcLanguage,
} from "@/lib/atc/language";

const HangarPreview = dynamic(() => import("@/components/HangarPreview"), { ssr: false });
// Log de atualizacoes: painel + dados carregados sob demanda, fora do
// carregamento inicial do hangar.
const ChangelogPanel = dynamic(() => import("@/components/ChangelogPanel"), { ssr: false });

interface FlightConfig {
  aircraftId: string;
  callsign: string;
  timeMode: "real" | "custom";
  startHour: number;
  liveWeather: boolean;
  simWeather?: SimWeatherSettings | null;
  glare: number;
  rudderCoupled: boolean;
  /** local de nascimento: pátio (padrão) ou pista */
  spawnLocation: "apron" | "runway";
  /** abrir a simulação em tela cheia (padrão) */
  startFullscreen: boolean;
  arcade: boolean;
  playerId: string;
  icao: string;
  runway: string;
  mapProvider: MapProvider;
  quality: Quality;
  /** PRD 03: modelo visual importado escolhido no hangar (física continua a do aircraftId) */
  importedVisual?: ImportedModelRef | null;
}

const norm = (s: string) => s.toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

// ============================= MINIATURA DE SATÉLITE =============================
function AirportThumb({ ap }: { ap: Airport }) {
  const z = 13;
  const t = tileOf(ap.lat, ap.lon, z);
  const bx = t.fx < 0.5 ? t.x - 1 : t.x, by = t.fy < 0.5 ? t.y - 1 : t.y;
  const px = ((t.x - bx + t.fx) / 2) * 100, py = ((t.y - by + t.fy) / 2) * 100;
  return (
    <div className="relative aspect-square w-full overflow-hidden rounded-lg border border-slate-700 bg-slate-900">
      <div className="grid h-full w-full grid-cols-2 grid-rows-2">
        {[[0, 0], [1, 0], [0, 1], [1, 1]].map(([dx, dy]) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={`${dx}${dy}`} alt="" className="h-full w-full object-cover" src={`https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${by + dy}/${bx + dx}`} />
        ))}
      </div>
      <div className="pointer-events-none absolute" style={{ left: `${px}%`, top: `${py}%` }}>
        <div className="-translate-x-1/2 -translate-y-1/2">
          <div className="h-10 w-10 animate-ping rounded-full border-2 border-amber-300/70" />
        </div>
      </div>
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-3 pb-2 pt-8">
        <div className="font-display text-lg font-bold tracking-wider text-white">{ap.flag} {ap.icao} {ap.iata && <span className="text-slate-300">/ {ap.iata}</span>}</div>
        <div className="text-[10px] text-slate-300">{ap.lat.toFixed(4)}°, {ap.lon.toFixed(4)}° · elev. {ap.elevFt.toLocaleString("pt-BR")} ft</div>
      </div>
    </div>
  );
}


// ============================= MCP NO HANGAR =============================
// Habilitação/configuração do MCP sem depender de ?mcp=TOKEN na URL:
// ligar/desligar, token (campo + gerador), endereço da ponte, status e
// instruções curtas. Persiste em localStorage (ver lib/mcpBridge.ts).
// DUAS opções: relay na nuvem deste site (padrão — sem programa
// local, sem Tailscale; o navegador conecta para fora e o cliente MCP
// conecta em /api/mcp com o token) ou ponte local/Tailscale
// (sbvs-mcp-bridge.exe / Node, latência menor no manche).
function McpHangarPanel() {
  const [cfg, setCfg] = useState<McpConfig>({ enabled: false, token: "", url: MCP_DEFAULT_URL, mode: "relay" });
  const [showToken, setShowToken] = useState(false);
  const [probe, setProbe] = useState<McpProbe | null>(null);
  const [checking, setChecking] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => { setCfg(loadMcpConfig()); }, []);
  const update = (patch: Partial<McpConfig>) => {
    setCfg((cur) => {
      const next = { ...cur, ...patch };
      saveMcpConfig(next);
      return next;
    });
    setProbe(null);
  };
  const check = async () => {
    setChecking(true);
    setProbe(await probeMcpBridge(cfg));
    setChecking(false);
  };
  // status automático ao ligar / trocar token ou endereço (com debounce)
  useEffect(() => {
    if (!cfg.enabled || !cfg.token) { setProbe(null); return; }
    const t = setTimeout(() => { void check(); }, 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg.enabled, cfg.token, cfg.url, cfg.mode]);
  const urlOk = cfg.mode === "relay" || normalizeMcpUrl(cfg.url) !== null;
  const status = !cfg.enabled
    ? { dot: "bg-slate-600", text: "desligado", cls: "text-slate-500" }
    : checking
      ? { dot: "bg-amber-400 animate-pulse", text: "testando a ponte…", cls: "text-amber-300" }
      : probe?.status === "connected"
        ? { dot: "bg-emerald-400", text: probe.simulatorConnected ? "conectado (voo ao vivo)" : cfg.mode === "relay" ? "relay pronto — entra no voo p/ ligar" : "ponte conectada — entra no voo p/ ligar", cls: "text-emerald-300" }
        : probe?.status === "unauthorized"
          ? { dot: "bg-red-400", text: cfg.mode === "relay" ? "token curto demais p/ o relay (16+ caracteres)" : "ponte respondeu, token recusado", cls: "text-red-300" }
          : { dot: "bg-red-400", text: cfg.mode === "relay" ? "relay não respondeu" : "não conectado (ponte fora do ar?)", cls: "text-red-300" };
  return (
    <div className={`mt-3 rounded border px-3 py-2.5 transition ${cfg.enabled ? "border-violet-500/60 bg-violet-500/10" : "border-slate-700 bg-slate-900"}`}>
      <button onClick={() => update({ enabled: !cfg.enabled })} className="flex w-full items-center justify-between">
        <span className="flex items-center gap-2 text-[11px] font-bold tracking-wide text-slate-300">
          <SatelliteDish size={15} className={cfg.enabled ? "text-violet-400" : "text-slate-500"} /> MCP — CONTROLE EXTERNO (IA / ATC)
        </span>
        <span className={`relative h-5 w-9 shrink-0 rounded-full transition ${cfg.enabled ? "bg-violet-500" : "bg-slate-700"}`}>
          <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${cfg.enabled ? "left-[18px]" : "left-0.5"}`} />
        </span>
      </button>
      <div className="mt-1.5 flex items-center gap-1.5 text-[10px] font-bold">
        <span className={`h-2 w-2 rounded-full ${status.dot}`} />
        <span className={status.cls}>{status.text}</span>
        {cfg.enabled && (
          <button onClick={() => void check()} className="ml-auto rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[9px] font-bold text-slate-400 transition hover:text-slate-200">
            TESTAR
          </button>
        )}
      </div>
      {cfg.enabled && (
        <div className="mt-2 space-y-2">
          <div className="grid grid-cols-2 gap-1.5">
            <button onClick={() => update({ mode: "relay" })} className={`rounded border px-2 py-1.5 text-left transition ${cfg.mode === "relay" ? "border-violet-500 bg-violet-500/20" : "border-slate-700 bg-slate-950 hover:border-slate-500"}`}>
              <span className="block text-[10px] font-bold text-slate-200">RELAY NA NUVEM</span>
              <span className="block text-[9px] leading-3 text-slate-500">sem programa local, sem Tailscale</span>
            </button>
            <button onClick={() => update({ mode: "local" })} className={`rounded border px-2 py-1.5 text-left transition ${cfg.mode === "local" ? "border-violet-500 bg-violet-500/20" : "border-slate-700 bg-slate-950 hover:border-slate-500"}`}>
              <span className="block text-[10px] font-bold text-slate-200">PONTE LOCAL / TAILSCALE</span>
              <span className="block text-[9px] leading-3 text-slate-500">sbvs-mcp-bridge.exe, manche mais rápido</span>
            </button>
          </div>
          <label className="block">
            <span className="text-[9px] font-bold tracking-widest text-slate-500">TOKEN (MESMO DA PONTE — TRATE COMO SENHA)</span>
            <span className="mt-1 flex gap-1.5">
              <input
                type={showToken ? "text" : "password"}
                value={cfg.token}
                onChange={(e) => update({ token: e.target.value.trim() })}
                placeholder="cole o token ou gere um"
                className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-[11px] text-slate-200 outline-none focus:border-violet-500"
              />
              <button onClick={() => setShowToken(!showToken)} title={showToken ? "Ocultar token" : "Mostrar token"} className="rounded border border-slate-700 bg-slate-900 px-2 text-slate-400 transition hover:text-slate-200">
                {showToken ? <EyeOff size={13} /> : <Eye size={13} />}
              </button>
              <button
                onClick={() => { void navigator.clipboard?.writeText(cfg.token).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => undefined); }}
                title="Copiar token"
                className="rounded border border-slate-700 bg-slate-900 px-2 text-slate-400 transition hover:text-slate-200"
              >
                {copied ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
              </button>
              <button onClick={() => update({ token: generateMcpToken() })} className="shrink-0 rounded border border-violet-700 bg-violet-950/60 px-2 text-[9px] font-bold text-violet-300 transition hover:border-violet-500">
                GERAR
              </button>
            </span>
            {cfg.token.length > 0 && cfg.token.length < 16 && (
              <span className="mt-1 block text-[9px] text-amber-400">Token curto: o relay (e a ponte via Tailscale) exige 16+ caracteres — use o GERAR.</span>
            )}
          </label>
          {cfg.mode === "local" && (<label className="block">
            <span className="text-[9px] font-bold tracking-widest text-slate-500">ENDEREÇO DA PONTE</span>
            <input
              type="text"
              value={cfg.url}
              onChange={(e) => update({ url: e.target.value })}
              placeholder={MCP_DEFAULT_URL}
              className={`mt-1 w-full rounded border bg-slate-950 px-2 py-1.5 font-mono text-[11px] text-slate-200 outline-none focus:border-violet-500 ${urlOk ? "border-slate-700" : "border-red-700"}`}
            />
            {!urlOk && <span className="mt-1 block text-[9px] text-red-400">Endereço recusado: só https ou http local/Tailscale (nada de internet pública).</span>}
          </label>)}
          {cfg.mode === "relay" ? (
            <p className="text-[9px] leading-3.5 text-slate-500">
              <b className="text-slate-400">Nenhum programa no seu PC:</b> o navegador conecta para fora no relay deste site e quem
              for pilotar/comandar conecta o cliente MCP em <b className="text-slate-400 font-mono">/api/mcp</b> deste mesmo endereço,
              com este token (Authorization: Bearer). Ligado aqui, vale já no voo que você iniciar; a aba precisa ficar aberta.
            </p>
          ) : (
            <p className="text-[9px] leading-3.5 text-slate-500">
              A página não liga o servidor sozinha: rode a ponte fora dela — <b className="text-slate-400">sbvs-mcp-bridge.exe</b> no seu PC
              (ou a Joy via Tailscale) — com o <b className="text-slate-400">mesmo token</b> e o endereço acima. Ligado aqui, vale já no voo
              que você iniciar; quem conecta pelo MCP lê tudo e pode pilotar/comandar o tráfego.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// ============================= HANGAR =============================
function Hangar({ onStart }: { onStart: (c: FlightConfig) => void }) {
  useEffect(() => startAuxHost(null, { callsign: "", aircraft: "", airport: "" }), []);
  const [sel, setSel] = useState("f16");
  const [callsign, setCallsign] = useState("");
  const [timeMode, setTimeMode] = useState<"real" | "custom">("real");
  const [startHour, setStartHour] = useState(8);
  const [liveWx, setLiveWx] = useState(true); // padrão: clima REAL
  const [simWx, setSimWx] = useState<SimWeatherSettings>(() => applySimPreset("limpo"));
  const [hwx, setHwx] = useState<Weather | null>(null);
  const [tick, setTick] = useState(0);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const [arcade, setArcade] = useState(false);
  const [icao, setIcao] = useState("SBRJ");
  const [runway, setRunway] = useState(airportByIcao("SBRJ").active);
  const [provider, setProvider] = useState<MapProvider>("esri");
  const [quality, setQuality] = useState<Quality>("medium");
  const [glare, setGlare] = useState(0.5);
  const [rudderCoupled, setRudderCoupled] = useState(false);
  const [spawnLocation, setSpawnLocation] = useState<"apron" | "runway">("apron");
  const [startFullscreen, setStartFullscreen] = useState(true);
  const [logDepth, setLogDepth] = useState(false);
  const [query, setQuery] = useState("");
  const [google, setGoogle] = useState(false);
  const [online, setOnline] = useState<{ id: string; callsign: string; aircraft: string; airport: string }[]>([]);
  const spec = byId(sel);
  const ap = airportByIcao(icao);
  // ---- PRD 03: catálogo persistente de modelos importados (falha → procedural, nunca bloqueia)
  const [catalog, setCatalog] = useState<CatalogDto | null>(null);
  const [visualPick, setVisualPick] = useState<Record<string, VisualSource>>({});
  const [visualDiag, setVisualDiag] = useState<{ d: VisualDiagnostics | null; loading: boolean }>({ d: null, loading: false });
  const [customSpecs, setCustomSpecs] = useState<AircraftSpec[]>([]);
  const [deleteMsg, setDeleteMsg] = useState<string | null>(null);
  const [showChangelog, setShowChangelog] = useState(false);
  const reloadCatalog = useCallback(async (force = true) => {
    const c = await loadCatalog(force);
    // Aeronaves novas (custom-*) entram na lista do hangar mesmo se o campo
    // customSpec vier ausente: cai p/ o customSpec do manifesto ativo ou,
    // em último caso, monta spec mínima com o nome da entrada do catálogo.
    const customs = c.aircraft
      .filter((a) => a.aircraftId.startsWith("custom-"))
      .map((a) => ({
        id: a.aircraftId,
        params: a.customSpec ?? a.active?.manifest?.customSpec ?? { name: a.name || a.aircraftId, short: a.name || a.aircraftId },
      }));
    setCustomSpecs(registerCustomSpecs(customs));
    setCatalog(c);
    return c;
  }, []);
  useEffect(() => {
    // relê o catálogo ao abrir o hangar e ao voltar p/ a aba/janela (ex.:
    // depois de criar uma aeronave nova no Inspector) — sem cache velho
    void Promise.resolve().then(() => reloadCatalog(true));
    const onFocus = () => void reloadCatalog(true);
    const onVis = () => { if (document.visibilityState === "visible") void reloadCatalog(true); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [reloadCatalog]);
  const hangarAircraft = [...AIRCRAFT, ...customSpecs];
  const deleteFromCatalog = async (a: AircraftSpec) => {
    const isCustom = a.id.startsWith("custom-");
    const ok = window.confirm(
      isCustom
        ? `Excluir a aeronave nova "${a.name}" do catálogo/banco? O GLB e os parâmetros serão apagados e ela sai do hangar.`
        : `Excluir o modelo GLB de "${a.name}" do catálogo/banco? A aeronave procedural continua no simulador.`
    );
    if (!ok) return;
    try {
      await deleteAircraftRemote(a.id);
      if (sel === a.id && isCustom) setSel("f16");
      await reloadCatalog(true);
      setDeleteMsg(`"${a.name}" excluída do catálogo.`);
    } catch (e) {
      setDeleteMsg(`Não foi possível excluir: ${e instanceof Error ? e.message : String(e)} (o token de admin fica na aba CATÁLOGO do Inspector)`);
    }
  };
  const importedRef = refFromEntry(catalog?.aircraft.find((a) => a.aircraftId === sel));
  const visualSrc: VisualSource = visualPick[sel] ?? (mounted ? visualSourceFor(sel, Boolean(importedRef)) : "procedural");
  const useImported = Boolean(importedRef) && (visualSrc === "imported" || sel.startsWith("custom-"));
  const pickVisual = (src: VisualSource) => {
    setVisualSource(sel, src);
    setVisualPick((p) => ({ ...p, [sel]: src }));
  };
  const onPreviewDiag = useCallback((d: VisualDiagnostics | null, loading: boolean) => setVisualDiag({ d, loading }), []);

  useEffect(() => {
    let cancel = false;
    setHwx(null);
    fetchWeather(ap.lat, ap.lon, 8000).then((w) => {
      if (!cancel) setHwx(w);
    });
    return () => {
      cancel = true;
    };
  }, [ap.lat, ap.lon]);
  useEffect(() => {
    const t = setInterval(() => setTick((v) => v + 1), 15000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    try {
      const p = JSON.parse(localStorage.getItem("sbvs-prefs") ?? "null");
      if (p) {
        if (p.sel) setSel(p.sel);
        if (p.icao) setIcao(p.icao);
        if (p.runway) setRunway(p.runway);
        if (p.provider) setProvider(p.provider);
        if (p.quality) setQuality(p.quality);
        if (p.timeMode) setTimeMode(p.timeMode);
        if (typeof p.startHour === "number") setStartHour(p.startHour);
        if (typeof p.liveWx === "boolean") setLiveWx(p.liveWx);
        if (p.simWx) setSimWx(normalizeSimWeather(p.simWx));
        if (typeof p.glare === "number") setGlare(Math.min(1, Math.max(0, p.glare)));
        if (p.spawnLocation === "runway" || p.spawnLocation === "apron") setSpawnLocation(p.spawnLocation);
        if (typeof p.startFullscreen === "boolean") setStartFullscreen(p.startFullscreen);
        if (typeof p.rudderCoupled === "boolean") setRudderCoupled(p.rudderCoupled);
        if (typeof p.arcade === "boolean") setArcade(p.arcade);
        try { setLogDepth(Boolean(JSON.parse(localStorage.getItem("sbvs-options") ?? "null")?.logDepthBuffer)); } catch { /* ignore */ }
      }
    } catch {
      /* ignore */
    }
    setCallsign(localStorage.getItem("sbvs-callsign") || `FALCÃO ${Math.floor(10 + Math.random() * 89)}`);
    fetch("/api/tiles/config").then((r) => r.json()).then((j) => setGoogle(Boolean(j.google))).catch(() => undefined);
    const poll = async () => {
      try {
        const r = await fetch("/api/players");
        const j = await r.json();
        setOnline(j.players ?? []);
      } catch {
        /* offline */
      }
    };
    void poll();
    const t = setInterval(poll, 3000);
    return () => clearInterval(t);
  }, []);

  const pickAirport = (a: Airport) => {
    setIcao(a.icao);
    setRunway(a.active);
  };

  const start = () => {
    const cs = callsign.trim().toUpperCase() || "PILOTO 01";
    localStorage.setItem("sbvs-callsign", cs);
    // A tela cheia é pedida AGORA (dentro do gesto do usuário), ao iniciar a simulação —
    // o hangar em si permanece em janela normal.
    if (startFullscreen && !document.fullscreenElement) {
      try {
        void document.documentElement.requestFullscreen().catch(() => undefined);
      } catch {
        /* navegador sem suporte/negação: segue em janela */
      }
    }
    const mp = provider === "google" && !google ? "esri" : provider;
    localStorage.setItem("sbvs-prefs", JSON.stringify({ sel, icao, runway, provider: mp, quality, timeMode, startHour, liveWx, simWx, glare, rudderCoupled, spawnLocation, startFullscreen, arcade }));
    onStart({ aircraftId: sel, callsign: cs, timeMode, startHour, liveWeather: liveWx, simWeather: liveWx ? null : simWx, glare, rudderCoupled, spawnLocation, startFullscreen, arcade, playerId: crypto.randomUUID(), icao, runway: runwayEnds(ap).includes(runway) ? runway : ap.active, mapProvider: mp, quality, importedVisual: useImported ? importedRef : null });
  };

  const filtered = AIRPORTS.filter((a) => norm(`${a.icao} ${a.iata} ${a.name} ${a.city} ${a.country}`).includes(norm(query)));
  void tick;
  const tz = tzOf(ap);
  const epoch = startEpoch(tz, timeMode, startHour);
  const sunP = solarPosition(new Date(epoch), ap.lat, ap.lon);
  const hh = (h: number) => `${String(Math.floor(h)).padStart(2, "0")}:${String(Math.round((h % 1) * 60)).padStart(2, "0")}`;
  const wc = hwx ? windComponents(hwx, runway) : null;

  const statBar = (label: string, v: number, icon: React.ReactNode, color: string) => (
    <div className="flex items-center gap-2">
      <span className="flex w-28 items-center gap-1.5 text-[10px] font-bold tracking-widest text-slate-400">{icon}{label}</span>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-800">
        <div className="h-full rounded-full transition-all duration-500" style={{ width: `${v}%`, background: color }} />
      </div>
      <span className="w-7 text-right font-mono text-[10px] text-slate-500">{v}</span>
    </div>
  );
  const seg = <T extends string>(value: T, set: (v: T) => void, items: [T, string, React.ReactNode][], cols = 3) => (
    <div className={`mt-1 grid gap-1.5 ${cols === 4 ? "grid-cols-4" : "grid-cols-3"}`}>
      {items.map(([v, label, icon]) => (
        <button key={v} onClick={() => set(v)} className={`flex flex-col items-center gap-1 rounded border py-2 text-[9px] font-bold tracking-wide transition ${value === v ? "border-amber-400/70 bg-amber-400/10 text-amber-300" : "border-slate-700 bg-slate-900 text-slate-500 hover:text-slate-300"}`}>
          {icon}{label}
        </button>
      ))}
    </div>
  );

  // Compartilhamento com cadeia de fallbacks — nunca falha em silêncio.
  // 1) navigator.share (celular/folha nativa) 2) navigator.clipboard (contexto seguro)
  // 3) document.execCommand (contexto inseguro / HTTP) 4) painel manual com o link
  const [shareState, setShareState] = useState<"idle" | "shared" | "copied" | "error">("idle");
  const [shareUrl, setShareUrl] = useState("");
  const share = useCallback(async () => {
    const url = typeof window !== "undefined" ? window.location.href : "";
    const title = "Vale do Sol SBVS — Simulador de Voo Tático";
    const text = "Voa comigo? Simulador de voo multiplayer com ATC ao vivo e tráfego aéreo real.";
    if (!url) return;

    // 1) folha de compartilhamento nativa
    try {
      if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
        await navigator.share({ title, text, url });
        setShareState("shared");
        return;
      }
    } catch (err) {
      // AbortError = usuário fechou a folha: não é falha, apenas encerra
      if (err instanceof Error && err.name === "AbortError") return;
    }

    // 2) API de área de transferência (só em contexto seguro)
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(url);
        setShareState("copied");
        return;
      }
    } catch {
      /* segue para o fallback */
    }

    // 3) execCommand — funciona em HTTP inseguro e navegadores antigos
    try {
      const ta = document.createElement("textarea");
      ta.value = url;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-1000px";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, url.length);
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      if (ok) {
        setShareState("copied");
        return;
      }
    } catch {
      /* segue para o fallback final */
    }

    // 4) falhou tudo: mostra o link para cópia manual (nunca silencioso)
    setShareUrl(url);
    setShareState("error");
  }, []);

  useEffect(() => {
    if (shareState === "idle" || shareState === "error") return;
    const t = setTimeout(() => setShareState("idle"), 2200);
    return () => clearTimeout(t);
  }, [shareState]);

  return (
    <div className="hangar-bg relative min-h-screen overflow-hidden text-slate-200">
      <header className="relative z-10 flex items-center justify-between border-b border-slate-800/80 bg-slate-950/60 px-6 py-3 backdrop-blur">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded bg-amber-400/15 ring-1 ring-amber-400/50">
            <TowerControl size={18} className="text-amber-300" />
          </div>
          <div>
            <div className="font-display text-lg font-bold leading-5 tracking-[0.2em] text-slate-100">SBVS <span className="text-amber-300">FLIGHT</span> OPS <span title={BUILD_INFO.title} className="align-middle font-mono text-[11px] font-normal tracking-normal text-slate-400">{BUILD_INFO.label}</span></div>
            <div className="text-[10px] tracking-[0.3em] text-slate-500">SIMULADOR TÁTICO · AEROPORTOS REAIS · MULTIPLAYER</div>
          </div>
        </div>
        <div className="flex items-center gap-4 text-[11px] text-slate-400">
          <span className="hidden items-center gap-1.5 md:flex">
            <Radio size={13} className="text-emerald-400" /> ATIS {ap.icao}: pista {runway}
            {mounted ? ` · vento ${hwx ? windText(hwx) : windFor(runway)}${hwx ? ` · QNH ${Math.round(hwx.pressureHpa)} · ${hwx.summary}` : ""}` : " · …"}
          </span>
          <span className="flex items-center gap-1.5 rounded-full border border-sky-800 bg-sky-950/60 px-3 py-1 text-sky-300"><Users size={13} /> {online.length} piloto{online.length === 1 ? "" : "s"} online</span>
          <button
            onClick={() => void share()}
            title={shareState === "idle" ? "Compartilhar o link do jogo" : shareState === "error" ? "Toque para tentar novamente" : "Link copiado / compartilhado"}
            className={`flex items-center gap-1.5 rounded-full border px-3 py-1 font-semibold transition ${
              shareState === "error"
                ? "border-amber-500 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30"
                : shareState === "idle"
                  ? "border-emerald-700 bg-emerald-950/60 text-emerald-300 hover:border-emerald-500 hover:bg-emerald-900/60"
                  : "border-emerald-400 bg-emerald-500/20 text-emerald-200"
            }`}
          >
            {shareState === "idle" ? <Share2 size={13} /> : shareState === "error" ? <AlertCircle size={13} /> : <Check size={13} />}
            {shareState === "idle"
              ? "Compartilhar"
              : shareState === "shared"
                ? "Compartilhado"
                : shareState === "error"
                  ? "Copiar manualmente"
                  : "Link copiado"}
          </button>
        </div>
      </header>

      <main className="relative z-10 mx-auto grid max-w-[1400px] gap-4 px-4 py-5 lg:grid-cols-[270px_1fr_330px]">
        {/* aeronaves */}
        <section>
          <h2 className="mb-2 flex items-center gap-2 font-display text-xs font-bold tracking-[0.25em] text-slate-400"><Plane size={14} className="text-amber-300" /> HANGAR — {hangarAircraft.length} AERONAVES</h2>
          <div className="space-y-2">
            {hangarAircraft.map((a) => {
              const imp = refFromEntry(catalog?.aircraft.find((x) => x.aircraftId === a.id));
              const inCatalog = Boolean(catalog?.aircraft.find((x) => x.aircraftId === a.id && (x.versions.length || x.customSpec)));
              return (
              <div key={a.id} className="relative">
              <button data-aircraft={a.id} onClick={() => setSel(a.id)} className={`group w-full rounded-lg border px-3 py-2.5 text-left transition-all duration-200 ${sel === a.id ? "border-amber-400/70 bg-amber-400/10 shadow-[0_0_24px_rgba(251,191,36,0.12)]" : "border-slate-800 bg-slate-900/50 hover:border-slate-600 hover:bg-slate-900"}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2">
                    {imp?.thumbnailUrl && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={imp.thumbnailUrl} alt="" loading="lazy" className="h-7 w-11 shrink-0 rounded border border-slate-700 bg-slate-950 object-cover" onError={(e) => ((e.target as HTMLImageElement).style.display = "none")} />
                    )}
                    <span className={`font-display text-sm font-bold tracking-wide ${sel === a.id ? "text-amber-300" : "text-slate-200"}`}>{a.short}</span>
                    {imp && <span className="rounded bg-fuchsia-500/15 px-1 py-0.5 font-mono text-[8px] font-bold text-fuchsia-300" title="Modelo 3D importado disponível">GLB v{imp.version}</span>}
                  </span>
                  <span className="text-[9px] tracking-widest text-slate-500">{a.nation}</span>
                </div>
                <div className="mt-0.5 text-[10px] text-slate-400">{a.name}</div>
                <div className="mt-1 flex items-center gap-2 text-[9px] text-slate-500">
                  <span className={`rounded px-1.5 py-0.5 ${a.loadout.cannon > 0 ? "bg-red-950/70 text-red-300" : "bg-sky-950/70 text-sky-300"}`}>{a.role}</span>
                  <span>{a.length.toFixed(1)} m · {a.topKmh.toLocaleString("pt-BR")} km/h</span>
                </div>
              </button>
              {inCatalog && (
                <button
                  onClick={() => void deleteFromCatalog(a)}
                  title={a.id.startsWith("custom-") ? "Excluir aeronave nova do catálogo" : "Excluir GLB do catálogo"}
                  className="absolute right-1.5 top-1.5 rounded p-1 text-slate-600 transition hover:bg-red-950/70 hover:text-red-300"
                >
                  <Trash2 size={12} />
                </button>
              )}
              </div>
              );
            })}
            {deleteMsg && <div className="rounded border border-slate-700 bg-slate-900/70 px-2 py-1.5 text-[10px] leading-4 text-slate-300">{deleteMsg}</div>}
          </div>
          {online.length > 0 && (
            <div className="mt-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
              <h3 className="mb-2 flex items-center gap-2 font-display text-xs font-bold tracking-[0.25em] text-slate-400"><Users size={13} className="text-sky-400" /> VOANDO AGORA</h3>
              <div className="space-y-1">
                {online.map((p) => (
                  <div key={p.id} className="flex items-center justify-between rounded bg-slate-900/70 px-2 py-1 text-[11px]">
                    <span className="font-display font-bold text-sky-300">✈ {p.callsign}</span>
                    <span className="font-mono text-[9px] text-slate-500">{byId(p.aircraft).short} · {p.airport}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* aeronave + aeroporto */}
        <section className="space-y-4">
          <div className="flex flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-950/50">
            <div className="relative h-[300px] shrink-0 md:h-[340px]">
              <HangarPreview aircraftId={sel} imported={useImported ? importedRef : null} onDiagnostics={onPreviewDiag} />
              {importedRef && (
                <div className="absolute right-3 top-3 flex overflow-hidden rounded border border-slate-700 bg-slate-950/80 text-[9px] font-bold tracking-widest backdrop-blur" data-testid="visual-toggle">
                  {(["procedural", "imported"] as const).map((k) => (
                    <button key={k} onClick={() => pickVisual(k)} className={`px-2 py-1 transition ${visualSrc === k ? "bg-amber-400/20 text-amber-300" : "text-slate-400 hover:text-slate-200"}`}>
                      {k === "procedural" ? "PROCEDURAL" : `IMPORTADO v${importedRef.version}`}
                    </button>
                  ))}
                </div>
              )}
              {(visualDiag.loading || visualDiag.d?.error || (catalog && !catalog.ok)) && (
                <div className="pointer-events-none absolute bottom-3 left-4 max-w-[60%] rounded border border-slate-700 bg-slate-950/80 px-2 py-1 text-[10px] leading-4 text-slate-300 backdrop-blur" data-testid="visual-diag">
                  {visualDiag.loading
                    ? "Carregando modelo 3D importado…"
                    : visualDiag.d?.error
                      ? <span className="text-amber-300">⚠ Modelo importado indisponível ({visualDiag.d.error}). Exibindo o procedural.</span>
                      : <span className="text-slate-400">Catálogo de modelos indisponível — usando modelos procedurais.</span>}
                </div>
              )}
              <div className="pointer-events-none absolute left-4 top-3">
                <div className="font-display text-4xl font-black tracking-wide text-slate-100/95 md:text-5xl">{spec.short}</div>
                <div className="mt-0.5 text-xs tracking-[0.25em] text-amber-300/90">{spec.role.toUpperCase()}</div>
              </div>
              <div className="pointer-events-none absolute bottom-3 right-4 text-right font-mono text-[10px] leading-4 text-slate-500">
                <div>COMPR. {spec.length} m · ENV. {spec.span} m</div>
                <div>TETO {spec.ceilingFt.toLocaleString("pt-BR")} FT · VMAX {spec.topKmh.toLocaleString("pt-BR")} KM/H</div>
                <div>LIMITE {spec.gLimit}G · INTEGRIDADE {spec.hp}</div>
              </div>
            </div>
            <div className="border-t border-slate-800 p-4">
              <p className="text-[13px] leading-relaxed text-slate-300">{spec.desc}</p>
              <div className="mt-3 grid gap-1.5 md:grid-cols-2 md:gap-x-6">
                {statBar("VELOCIDADE", spec.stats.speed, <Zap size={11} />, "#38bdf8")}
                {statBar("AGILIDADE", spec.stats.agility, <Gauge size={11} />, "#4ade80")}
                {statBar("PODER DE FOGO", spec.stats.firepower, <Crosshair size={11} />, "#f87171")}
                {statBar("RESISTÊNCIA", spec.stats.armor, <Shield size={11} />, "#fbbf24")}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-800/70 pt-3">
                <span className="text-[9px] font-bold tracking-[0.25em] text-slate-500">ARMAMENTO:</span>
                {spec.loadout.cannon > 0 ? (
                  <>
                    <span className="flex items-center gap-1 rounded bg-slate-800/80 px-2 py-1 text-[10px] text-slate-300"><Crosshair size={11} className="text-amber-300" /> Canhão {spec.loadout.cannon}</span>
                    <span className="flex items-center gap-1 rounded bg-slate-800/80 px-2 py-1 text-[10px] text-slate-300"><Bomb size={11} className="text-orange-300" /> MK-82 ×{spec.loadout.bomb}</span>
                    <span className="flex items-center gap-1 rounded bg-slate-800/80 px-2 py-1 text-[10px] text-slate-300"><Flame size={11} className="text-red-400" /> IR ×{spec.loadout.missileIR}</span>
                    <span className="flex items-center gap-1 rounded bg-slate-800/80 px-2 py-1 text-[10px] text-slate-300"><Rocket size={11} className="text-sky-300" /> Rádio ×{spec.loadout.missileRAD}</span>
                  </>
                ) : (
                  <span className="rounded bg-sky-950/70 px-2 py-1 text-[10px] text-sky-300">Aeronave civil — voo por procedimentos, sem armamento</span>
                )}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-4">
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 className="flex items-center gap-2 font-display text-xs font-bold tracking-[0.25em] text-slate-400"><MapPin size={14} className="text-amber-300" /> AEROPORTOS REAIS — {AIRPORTS.length}</h2>
              <div className="flex items-center gap-1.5 rounded border border-slate-700 bg-slate-900 px-2 py-1">
                <Search size={12} className="text-slate-500" />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="ICAO, cidade, país…" className="w-40 bg-transparent text-[11px] text-slate-200 outline-none placeholder:text-slate-600" />
              </div>
            </div>
            <div className="grid gap-4 md:grid-cols-[1fr_250px]">
              <div className="max-h-[420px] space-y-1.5 overflow-y-auto pr-1">
                {filtered.map((a) => (
                  <button key={a.icao} onClick={() => pickAirport(a)} className={`w-full rounded-lg border px-3 py-2 text-left transition ${icao === a.icao ? "border-amber-400/70 bg-amber-400/10" : "border-slate-800 bg-slate-900/50 hover:border-slate-600"}`}>
                    <div className="flex items-center justify-between">
                      <span className={`font-display text-sm font-bold tracking-wider ${icao === a.icao ? "text-amber-300" : "text-slate-200"}`}>{a.flag} {a.icao}</span>
                      <span className="flex items-center gap-1.5">
                        {a.military && <span className="rounded bg-red-950/70 px-1.5 py-0.5 text-[8px] font-bold tracking-widest text-red-300">MILITAR</span>}
                        <span className="font-mono text-[9px] text-slate-500">{a.elevFt.toLocaleString("pt-BR")} ft</span>
                      </span>
                    </div>
                    <div className="truncate text-[10px] text-slate-400">{a.name} — {a.city}, {a.country}</div>
                    <div className="mt-0.5 font-mono text-[9px] text-slate-500">{a.runways.map((r) => `${r.le.ident}/${r.he.ident} ${Math.round(r.lengthM)}m`).join(" · ")}</div>
                  </button>
                ))}
              </div>
              <div className="space-y-2">
                <AirportThumb ap={ap} />
                <p className="text-[11px] leading-relaxed text-slate-300">{ap.blurb}</p>
                <div className="grid grid-cols-2 gap-1 font-mono text-[9px]">
                  {[["TWR", ap.freqs.twr], ["GND", ap.freqs.gnd], ["APP", ap.freqs.app], ["ATIS", ap.freqs.atis]].map(([k, v]) => (
                    <div key={k} className="flex justify-between rounded bg-slate-900/80 px-1.5 py-1"><span className="text-emerald-400">{k}</span><span className="text-slate-300">{v}</span></div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* plano de voo */}
        <section className="space-y-3">
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
            <h3 className="mb-3 font-display text-xs font-bold tracking-[0.25em] text-slate-400">PLANO DE VOO</h3>
            <label className="text-[10px] font-bold tracking-widest text-slate-500">INDICATIVO (CALLSIGN)</label>
            <input value={callsign} onChange={(e) => setCallsign(e.target.value.toUpperCase().slice(0, 16))} className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-3 py-2 font-display text-sm font-bold tracking-widest text-amber-300 outline-none focus:border-amber-400" placeholder="FALCÃO 01" />

            <label className="mt-3 block text-[10px] font-bold tracking-widest text-slate-500">PISTA EM USO — {ap.icao}</label>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {runwayEnds(ap).map((r) => {
                const rr = runwayOf(ap, r);
                return (
                  <button key={r} onClick={() => setRunway(r)} title={rr ? `${Math.round(rr.lengthM)} × ${Math.round(rr.widthM)} m` : ""} className={`rounded border px-2.5 py-1 font-mono text-[11px] font-bold transition ${runway === r ? "border-amber-400/70 bg-amber-400/15 text-amber-300" : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"}`}>
                    {r}
                  </button>
                );
              })}
            </div>

            <label className="mt-3 block text-[10px] font-bold tracking-widest text-slate-500">TEXTURA DO SOLO / MAPA</label>
            <div className="mt-1 space-y-1.5">
              {MAP_PROVIDERS.map((p) => {
                const disabled = p.needsKey && !google;
                return (
                  <button key={p.id} disabled={disabled} onClick={() => setProvider(p.id)} className={`flex w-full items-start gap-2 rounded border px-2.5 py-2 text-left transition ${provider === p.id && !disabled ? "border-amber-400/70 bg-amber-400/10" : "border-slate-700 bg-slate-900"} ${disabled ? "cursor-not-allowed opacity-50" : "hover:border-slate-500"}`}>
                    {p.id === "procedural" ? <Mountain size={14} className="mt-0.5 text-emerald-400" /> : <MapIcon size={14} className="mt-0.5 text-sky-400" />}
                    <span>
                      <span className={`block text-[11px] font-bold ${provider === p.id && !disabled ? "text-amber-300" : "text-slate-300"}`}>{p.name}</span>
                      <span className="block text-[9px] leading-3 text-slate-500">{disabled ? "Configure GOOGLE_MAPS_API_KEY no servidor para habilitar" : p.desc}</span>
                    </span>
                  </button>
                );
              })}
            </div>

            <label className="mt-3 flex items-center gap-1.5 text-[10px] font-bold tracking-widest text-slate-500"><Clock size={11} /> RELÓGIO DA SIMULAÇÃO — {ap.icao}</label>
            <div className="mt-1 grid grid-cols-2 gap-1.5">
              {([["real", "Tempo real"], ["custom", "Ajustar hora"]] as const).map(([v, l]) => (
                <button key={v} onClick={() => setTimeMode(v)} className={`rounded border py-1.5 text-[10px] font-bold tracking-wide transition ${timeMode === v ? "border-amber-400/70 bg-amber-400/10 text-amber-300" : "border-slate-700 bg-slate-900 text-slate-500 hover:text-slate-300"}`}>{l}</button>
              ))}
            </div>
            <div className="mt-1.5 flex items-center justify-between rounded border border-slate-800 bg-slate-900/70 px-2.5 py-1.5">
              {mounted ? (
                <>
                  <span className="flex items-center gap-1.5 font-mono text-sm font-bold text-slate-100">
                    {sunP.elev > 8 ? <Sun size={14} className="text-amber-300" /> : sunP.elev > -6 ? <Sunset size={14} className="text-orange-300" /> : <Moon size={14} className="text-sky-300" />}
                    {fmtLocal(tz, epoch, false)}
                  </span>
                  <span className="text-right text-[9px] leading-3 text-slate-400">{phaseOfDay(sunP.elev)}<br />Sol a {sunP.elev.toFixed(0)}° · hora local</span>
                </>
              ) : (
                <span className="font-mono text-sm font-bold text-slate-500">--:--</span>
              )}
            </div>
            {timeMode === "custom" && (
              <div className="mt-1.5">
                <input type="range" min={0} max={23.75} step={0.25} value={startHour} onChange={(e) => setStartHour(Number(e.target.value))} className="w-full accent-amber-400" />
                <div className="flex items-center justify-between gap-1 text-[9px]">
                  {([["Madrugada", 3], ["Amanhecer", 6], ["Manhã", 9], ["Meio-dia", 12], ["Pôr do sol", 17.5], ["Noite", 22]] as const).map(([l, h]) => (
                    <button key={l} onClick={() => setStartHour(h)} className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300 hover:bg-slate-700">{l}</button>
                  ))}
                </div>
                <div className="mt-0.5 text-center font-mono text-[10px] text-amber-300">{hh(startHour)} (hora local)</div>
              </div>
            )}

            <label className="mt-3 flex items-center gap-1.5 text-[10px] font-bold tracking-widest text-slate-500"><CloudSun size={11} /> CLIMA</label>
            <div className="mt-1 grid grid-cols-2 gap-1.5">
              {([[true, "Real (ao vivo)"], [false, "Simulado"]] as const).map(([v, l]) => (
                <button key={l} onClick={() => setLiveWx(v)} className={`rounded border py-1.5 text-[10px] font-bold tracking-wide transition ${liveWx === v ? "border-sky-400/70 bg-sky-400/10 text-sky-300" : "border-slate-700 bg-slate-900 text-slate-500 hover:text-slate-300"}`}>{l}</button>
              ))}
            </div>
            {liveWx ? (
            <div className="mt-1.5 rounded border border-slate-800 bg-slate-900/70 px-2.5 py-2 text-[10px] text-slate-300">
              {!hwx ? <span className="text-slate-500">Consultando meteorologia de {ap.icao}…</span> : (
                <>
                  <div className="flex items-center justify-between">
                    <b className="text-sky-300">{hwx.summary}</b>
                    <span className={`rounded px-1.5 text-[8px] font-bold ${hwx.source === "live" ? "bg-emerald-500/20 text-emerald-300" : "bg-slate-700 text-slate-400"}`}>{hwx.source === "live" ? "AO VIVO" : "PADRÃO"}</span>
                  </div>
                  <div className="mt-1 grid grid-cols-2 gap-x-2 gap-y-0.5 font-mono text-[9px]">
                    <span className="flex items-center gap-1"><Thermometer size={10} className="text-orange-300" />{hwx.tempC.toFixed(0)}°C · {Math.round(hwx.cloud * 100)}% nuv.</span>
                    <span className="flex items-center gap-1"><Wind size={10} className="text-emerald-300" />{windText(hwx)}{hwx.gustMs - hwx.windMs > 3 ? ` G${Math.round(hwx.gustMs * 1.94)}` : ""}</span>
                    <span className="flex items-center gap-1"><Eye size={10} className="text-slate-400" />{hwx.visM >= 10000 ? ">10" : (hwx.visM / 1000).toFixed(1)} km</span>
                    <span>QNH {Math.round(hwx.pressureHpa)} · {windKt(hwx)} kt</span>
                  </div>
                  {wc && (
                    <div className="mt-1.5 flex items-center justify-between border-t border-slate-800 pt-1.5 text-[9px]">
                      <span className="flex items-center gap-1">
                        <Navigation size={10} className="text-amber-300" /> Pista {runway}: <b className={wc.head >= 0 ? "text-emerald-300" : "text-red-300"}>{wc.head >= 0 ? "proa" : "cauda"} {Math.abs(Math.round(wc.head))} kt</b> · cruzado {Math.abs(Math.round(wc.cross))} kt
                      </span>
                      <button onClick={() => setRunway(bestRunway(runwayEnds(ap), hwx))} className="rounded bg-amber-500/20 px-1.5 py-0.5 font-bold text-amber-300 hover:bg-amber-500/30">PISTA IDEAL</button>
                    </div>
                  )}
                </>
              )}
            </div>
            ) : (
            <div className="mt-1.5 rounded border border-sky-900/70 bg-slate-900/70 px-2.5 py-2 text-[10px] text-slate-300">
              <div className="flex items-center justify-between">
                <b className="text-sky-300">{simWx.preset === "custom" ? "Personalizado" : SIM_PRESETS.find((p) => p.id === simWx.preset)?.label}</b>
                <span className="rounded bg-sky-500/20 px-1.5 text-[8px] font-bold text-sky-300">SIMULADO</span>
              </div>
              <div className="mt-1.5 grid grid-cols-4 gap-1">
                {SIM_PRESETS.map((p) => (
                  <button key={p.id} onClick={() => setSimWx(applySimPreset(p.id))}
                    className={`rounded border px-1 py-1 text-[8px] font-bold leading-tight transition ${simWx.preset === p.id ? "border-sky-400/70 bg-sky-400/10 text-sky-300" : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"}`}>
                    {p.label}
                  </button>
                ))}
              </div>
              <p className="mt-1 text-[8px] leading-3 text-slate-500">Preset pronto ou ajuste manual abaixo — mexer em qualquer parâmetro vira “Personalizado”. Tudo reflete no voo: visual, vento/turbulência na física e som de chuva/vento/trovão.</p>
              {(() => {
                const edit = (patch: Partial<SimWeatherSettings>) => setSimWx((cur) => editSimWeather(cur, patch));
                const slider = (label: string, value: number, min: number, max: number, step: number, fmt: string, on: (v: number) => void) => (
                  <label key={label} className="flex items-center gap-1.5 font-mono text-[8px] text-slate-400">
                    <span className="w-24 shrink-0 font-bold tracking-wide">{label}</span>
                    <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => on(Number(e.target.value))} className="min-w-0 flex-1 accent-sky-400" aria-label={label} />
                    <span className="w-14 shrink-0 text-right text-sky-200">{fmt}</span>
                  </label>
                );
                return (
                  <div className="mt-1.5 space-y-1">
                    {slider("VENTO", simWx.windKt, 0, 90, 1, `${simWx.windKt} kt`, (v) => edit({ windKt: v }))}
                    {slider("DIREÇÃO VENTO", simWx.windDir, 0, 359, 5, `${String(simWx.windDir).padStart(3, "0")}°`, (v) => edit({ windDir: v }))}
                    {slider("RAJADA", simWx.gustKt, 0, 120, 1, `${simWx.gustKt} kt`, (v) => edit({ gustKt: v }))}
                    {slider("TURBULÊNCIA", Math.round(simWx.turbulence * 100), 0, 100, 5, `${Math.round(simWx.turbulence * 100)}%`, (v) => edit({ turbulence: v / 100 }))}
                    <label className="flex items-center gap-1.5 font-mono text-[8px] text-slate-400">
                      <span className="w-24 shrink-0 font-bold tracking-wide">TIPO DE NUVEM</span>
                      <FilterableSelect value={simWx.cloudKind} onChange={(v) => edit({ cloudKind: v as SimCloudKind })}
                        className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-1 py-0.5 text-[9px] text-slate-200" ariaLabel="Tipo de nuvem"
                        options={[
                          { value: "none", label: "nenhuma" },
                          { value: "cumulus", label: "cumulus" },
                          { value: "stratus", label: "stratus (camada)" },
                          { value: "cirrus", label: "cirrus (alta)" },
                          { value: "cb", label: "cumulonimbus (CB)" },
                          { value: "mixed", label: "misturada (auto)" },
                        ]} />
                    </label>
                    {slider("COBERTURA", Math.round(simWx.cloudCover * 100), 0, 100, 1, `${Math.round(simWx.cloudCover * 100)}%`, (v) => edit({ cloudCover: v / 100 }))}
                    {slider("BASE NUVEM", simWx.cloudBaseM, 60, 4500, 20, `${simWx.cloudBaseM} m`, (v) => edit({ cloudBaseM: v }))}
                    {slider("TOPO NUVEM", simWx.cloudTopM, 200, 12000, 100, `${simWx.cloudTopM} m`, (v) => edit({ cloudTopM: v }))}
                    {slider("CHUVA", simWx.rainMmH, 0, 60, 0.5, `${simWx.rainMmH} mm/h`, (v) => edit({ rainMmH: v }))}
                    {slider("GRANIZO", Math.round(simWx.hail * 100), 0, 100, 5, `${Math.round(simWx.hail * 100)}%`, (v) => edit({ hail: v / 100 }))}
                    {slider("NEVE", simWx.snowCmH, 0, 8, 0.25, `${simWx.snowCmH} cm/h`, (v) => edit({ snowCmH: v }))}
                    <label className="flex items-center gap-1.5 font-mono text-[8px] text-slate-400">
                      <span className="w-24 shrink-0 font-bold tracking-wide">RAIOS</span>
                      <input type="checkbox" checked={simWx.lightning} onChange={(e) => edit({ lightning: e.target.checked, lightningPerMin: e.target.checked ? Math.max(1, simWx.lightningPerMin) : simWx.lightningPerMin })} className="accent-amber-400" aria-label="Raios ligados" />
                      <span>{simWx.lightning ? "ligados" : "desligados"}</span>
                    </label>
                    {slider("RAIOS/MIN", simWx.lightningPerMin, 0, 20, 0.5, `${simWx.lightningPerMin}/min`, (v) => edit({ lightningPerMin: v, lightning: v > 0 ? true : simWx.lightning }))}
                    {slider("VISIBILIDADE", simWx.visKm, 0.2, 50, 0.1, `${simWx.visKm.toFixed(1)} km`, (v) => edit({ visKm: v }))}
                    {slider("TEMPERATURA", simWx.tempC, -25, 42, 1, `${simWx.tempC}°C`, (v) => edit({ tempC: v }))}
                    {slider("UMIDADE", simWx.humidity, 0, 100, 1, `${simWx.humidity}%`, (v) => edit({ humidity: v }))}
                    {slider("QNH", simWx.qnh, 940, 1050, 1, `${simWx.qnh} hPa`, (v) => edit({ qnh: v }))}
                  </div>
                );
              })()}
            </div>
            )}

            <label className="mt-3 block text-[10px] font-bold tracking-widest text-slate-500">QUALIDADE GRÁFICA</label>
            {seg(quality, setQuality, [["low", "Baixa", <Cpu key="l" size={14} />], ["medium", "Média", <Cpu key="m" size={14} />], ["high", "Alta + Bloom", <Cpu key="h" size={14} />]])}

            <label className="mt-3 flex items-center justify-between text-[10px] font-bold tracking-widest text-slate-500">
              <span className="flex items-center gap-1.5"><SunMedium size={11} /> BRILHO DO SOL (GLARE)</span>
              <span className="font-mono text-sun-300 text-amber-300">{Math.round(glare * 100)}%</span>
            </label>
            <input
              type="range" min={0} max={1} step={0.05} value={glare}
              onChange={(e) => setGlare(Number(e.target.value))}
              className="mt-1 w-full accent-amber-400"
              title="Ajuste o intensidade do sol e do brilho na cena (0% = sem brilho)"
            />
            <div className="flex justify-between text-[8px] text-slate-600">
              <span>suave / nublado</span><span>padrão</span><span>forte</span>
            </div>

            <button onClick={() => { const next = !logDepth; setLogDepth(next); try { const o = JSON.parse(localStorage.getItem("sbvs-options") ?? "{}"); localStorage.setItem("sbvs-options", JSON.stringify({ ...o, logDepthBuffer: next })); } catch { /* storage bloqueado */ } }} className={`mt-3 flex w-full items-center justify-between rounded border px-3 py-2 transition ${logDepth ? "border-sky-500/60 bg-sky-500/10" : "border-slate-700 bg-slate-900"}`}>
              <span className="text-[11px] font-bold tracking-wide text-slate-300">LOGARITHMIC DEPTH BUFFER</span>
              <span className={`relative h-5 w-9 rounded-full transition ${logDepth ? "bg-sky-500" : "bg-slate-700"}`}>
                <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${logDepth ? "left-[18px]" : "left-0.5"}`} />
              </span>
            </button>
            <p className="mt-1 text-[9px] leading-3.5 text-slate-500">Profundidade logarítmica contra o flickering da água; vale já no voo que você iniciar daqui.</p>

            <label className="mt-3 block text-[10px] font-bold tracking-widest text-slate-500">LOCAL DE INÍCIO</label>
            <div className="mt-1 grid grid-cols-2 gap-1.5">
              {([["apron", "Pátio (padrão)"], ["runway", "Pista"]] as const).map(([v, l]) => (
                <button key={v} onClick={() => setSpawnLocation(v)}
                  className={`rounded border py-2 text-[10px] font-bold tracking-wide transition ${spawnLocation === v ? "border-amber-400/70 bg-amber-400/10 text-amber-300" : "border-slate-700 bg-slate-900 text-slate-500 hover:text-slate-300"}`}>
                  {l}
                </button>
              ))}
            </div>
            <p className="mt-1 text-[9px] leading-3.5 text-slate-500">
              No multiplayer cada piloto nasce numa vaga espaçada — sem sobrepor outra aeronave (pista: fila no eixo; pátio: malha ao lado das aeronaves estacionadas).
            </p>

            <button
              onClick={() => {
                const next = !startFullscreen;
                setStartFullscreen(next);
                // grava imediatamente: a preferência vale já nesta sessão
                try {
                  const p = JSON.parse(localStorage.getItem("sbvs-prefs") ?? "{}");
                  localStorage.setItem("sbvs-prefs", JSON.stringify({ ...p, startFullscreen: next }));
                } catch {
                  /* storage bloqueado */
                }
              }}
              className={`mt-3 flex w-full items-center justify-between rounded border px-3 py-2 transition ${startFullscreen ? "border-sky-500/60 bg-sky-500/10" : "border-slate-700 bg-slate-900"}`}>
              <span className="flex items-center gap-2 text-[11px] font-bold tracking-wide text-slate-300">
                <Maximize size={15} className={startFullscreen ? "text-sky-400" : "text-slate-500"} /> ABRIR EM TELA CHEIA
              </span>
              <span className={`relative h-5 w-9 rounded-full transition ${startFullscreen ? "bg-sky-500" : "bg-slate-700"}`}>
                <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${startFullscreen ? "left-[18px]" : "left-0.5"}`} />
              </span>
            </button>
            <p className="mt-1 text-[9px] leading-3.5 text-slate-500">
              {startFullscreen
                ? "A simulação abre em tela cheia no instante do DECOLAR; o hangar permanece em janela. Alt+Enter/F11 alternam durante o voo."
                : "A simulação abrirá em janela normal. Alt+Enter ou F11 alternam a qualquer momento."}
            </p>

            <button onClick={() => setRudderCoupled(!rudderCoupled)} className={`mt-3 flex w-full items-center justify-between rounded border px-3 py-2 transition ${rudderCoupled ? "border-sky-500/60 bg-sky-500/10" : "border-emerald-500/50 bg-emerald-500/5"}`}>
              <span className="flex flex-col text-left">
                <span className="text-[11px] font-bold tracking-wide text-slate-300">LEME E AILERONS</span>
                <span className="text-[9px] text-slate-500">{rudderCoupled ? "Acoplados (curva coordenada automática)" : "Independentes (leme em < > ou Q E · TAB alterna)"}</span>
              </span>
              <span className={`rounded px-2 py-0.5 font-mono text-[9px] font-bold ${rudderCoupled ? "bg-sky-500/25 text-sky-300" : "bg-emerald-500/25 text-emerald-300"}`}>
                {rudderCoupled ? "JUNTOS" : "SEPARADOS"}
              </span>
            </button>

            <button onClick={() => setArcade(!arcade)} className={`mt-2.5 flex w-full items-center justify-between rounded border px-3 py-2.5 transition ${arcade ? "border-emerald-500/60 bg-emerald-500/10" : "border-slate-700 bg-slate-900"}`}>
              <span className="flex items-center gap-2 text-[11px] font-bold tracking-wide text-slate-300"><Gamepad2 size={15} className={arcade ? "text-emerald-400" : "text-slate-500"} /> MODO ARCADE</span>
              <span className={`relative h-5 w-9 rounded-full transition ${arcade ? "bg-emerald-500" : "bg-slate-700"}`}>
                <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${arcade ? "left-[18px]" : "left-0.5"}`} />
              </span>
            </button>
            <p className="mt-1.5 text-[10px] leading-4 text-slate-500">{arcade ? "Física assistida, pousos tolerantes, auto-nivelamento e consumo de combustível rápido (gameplay)." : "Física realista: estol, fator G, peso de combustível/armas, amortecedores, torre cobrando autorizações e consumo de combustível realista (autonomia de horas em cruzeiro)."}</p>

            <McpHangarPanel />

            <AuxHostPanel />

            <button onClick={start} className="mt-4 w-full rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 py-3.5 font-display text-base font-black tracking-[0.25em] text-slate-950 shadow-[0_8px_30px_rgba(245,158,11,0.35)] transition hover:brightness-110 active:scale-[0.98]">
              ▶ DECOLAR DE {ap.icao}
            </button>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-[10px] leading-4 text-slate-500">
            🎙 Rádio por <b className="text-slate-300">voz em pt-BR</b> (segure <kbd className="rounded bg-slate-800 px-1">V</kbd>) com resposta falada da torre — velocidade da voz ajustável — ou chat (<kbd className="rounded bg-slate-800 px-1">Enter</kbd>). Jogadores no mesmo aeroporto se veem, conversam e combatem em tempo real.
          </div>
          <Link
            href="/aircraft"
            className="mt-3 flex items-center justify-center gap-2 rounded border border-sky-800 bg-sky-950/40 py-2.5 text-[10px] font-bold tracking-widest text-sky-300 transition hover:border-sky-500 hover:bg-sky-950/70"
          >
            <Plane size={13} /> CATÁLOGO DE AERONAVES (GLB) — INSPECTOR
          </Link>
          <Link
            href={`/audio?a=${spec.id}`}
            className="mt-3 flex items-center justify-center gap-2 rounded border border-amber-800 bg-amber-950/40 py-2.5 text-[10px] font-bold tracking-widest text-amber-300 transition hover:border-amber-500 hover:bg-amber-950/70"
          >
            <AudioLines size={13} /> LABORATÓRIO DE ÁUDIO
          </Link>
          <Link
            href="/pilotos"
            className="mt-3 flex items-center justify-center gap-2 rounded border border-slate-700 bg-slate-900/60 py-2.5 text-[10px] font-bold tracking-widest text-slate-300 transition hover:border-amber-500/60 hover:text-amber-300"
          >
            <ScrollText size={13} /> LOG DE PILOTOS E EVENTOS
          </Link>
          <button
            onClick={() => setShowChangelog(true)}
            className="mt-3 flex w-full items-center justify-center gap-2 rounded border border-slate-700 bg-slate-900/60 py-2.5 text-[10px] font-bold tracking-widest text-slate-300 transition hover:border-amber-500/60 hover:text-amber-300"
          >
            <ScrollText size={13} /> LOG DE ATUALIZAÇÕES
          </button>
        </section>
      </main>

      {showChangelog && <ChangelogPanel onClose={() => setShowChangelog(false)} />}

      {/* fallback manual de compartilhamento (quando o navegador bloqueia cópia automática) */}
      {shareState === "error" && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm" onClick={() => setShareState("idle")}>
          <div className="w-full max-w-md rounded-xl border border-amber-700/60 bg-slate-900 p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start gap-3">
              <AlertCircle size={18} className="mt-0.5 shrink-0 text-amber-400" />
              <div className="min-w-0">
                <div className="font-display text-sm font-bold tracking-wide text-amber-200">Copie o link para convidar</div>
                <p className="mt-1 text-[11px] leading-4 text-slate-400">
                  Seu navegador bloqueou a cópia automática (acesso por HTTP, sem conexão segura). Selecione o endereço abaixo e copie manualmente.
                </p>
              </div>
            </div>
            <div className="mt-3 flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2">
              <input
                readOnly
                value={shareUrl}
                autoFocus
                onFocus={(e) => e.currentTarget.select()}
                className="min-w-0 flex-1 bg-transparent font-mono text-[11px] text-emerald-300 outline-none"
              />
              <button
                onClick={() => {
                  const el = document.querySelector<HTMLInputElement>("input[readonly]");
                  el?.select();
                }}
                className="shrink-0 rounded bg-emerald-600 px-2 py-1 text-[10px] font-bold text-white hover:bg-emerald-500"
              >
                Selecionar
              </button>
            </div>
            <button onClick={() => setShareState("idle")}
              className="mt-3 w-full rounded bg-slate-800 py-1.5 text-xs font-bold text-slate-200 hover:bg-slate-700">
              Fechar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ============================= SIMULAÇÃO =============================
function SimView({ config, onExit }: { config: FlightConfig; onExit: () => void }) {
  const ap = airportByIcao(config.icao);
  const spec = byId(config.aircraftId);
  const containerRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<FlightEngine | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [auxOpen, setAuxOpen] = useState(false);
  const [loading, setLoading] = useState({ text: "Iniciando sistemas…", pct: 0 });
  const [ready, setReady] = useState(false);
  const [msgs, setMsgs] = useState<RadioMsg[]>([]);
  const [online, setOnline] = useState<{ id: string; callsign: string; aircraft: string }[]>([]);
  const [ttsOn, setTtsOnState] = useState(false); // padrão: sintetização ligada, TTS desligado
  const [voice, setVoiceState] = useState<VoiceSettings>(DEFAULT_VOICE);
  const [panelHidden, setPanelHidden] = useState(true); // painel começa oculto (desktop e mobile); P/botão PAINEL mostra
  // HUD (simbologia verde): tecla 0 ou botão HUD; persistente, padrão ligado.
  // Todas as letras já têm função, por isso o 0 (livre, ao lado do 9/spoiler).
  const [hudOn, setHudOn] = useState(true);
  useEffect(() => {
    try {
      if (localStorage.getItem("sbvs-hud-on") === "0") setHudOn(false);
    } catch { /* storage bloqueado */ }
  }, []);
  const hudTabDownRef = useRef<{ x: number; y: number } | null>(null);
  const toggleHud = useCallback(() => {
    setHudOn((v) => {
      try { localStorage.setItem("sbvs-hud-on", v ? "0" : "1"); } catch { /* storage bloqueado */ }
      return !v;
    });
  }, []);
  const [radioOpen, setRadioOpen] = useState(true);
  const [radarOpen, setRadarOpen] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const [atcOpen, setAtcOpen] = useState(false);
  const [atcTarget, setAtcTarget] = useState<AtcTarget | null>(null);
  const [selectedHex, setSelectedHex] = useState<string | null>(null);
  const [routeInfo, setRouteInfo] = useState<FlightRouteInfo | null>(null);
  const mixerRef = useRef<AtcAudioMixer | null>(null);
  // fila única de rádio: jogador > torre do jogador > ADS-B, sem sobrepor
  const radioQueueRef = useRef(new RadioQueue<RadioMsg>());
  const speakingRef = useRef(false);
  const pttOpenRef = useRef(false);
  const adsbDirectorRef = useRef(new AdsbTowerDirector());
  const getMixer = () => {
    if (!mixerRef.current) {
      mixerRef.current = new AtcAudioMixer();
      // nasce já respeitando mute global / só-rádio persistido
      mixerRef.current.setMuted(mutedRef.current || radioMutedRef.current);
    }
    return mixerRef.current;
  };
  const selectedHexRef = useRef<string | null>(null);
  const dismissedAtcRef = useRef(new Set<string>());
  const lastAutoIcaoRef = useRef("");
  // ---------------- opções de interface (persistidas) ----------------
  const setOptions = useCallback((o: SimOptions) => {
    setOptionsState(o);
    if (!o.liveAtc) {
      // ATC ao vivo desligado: fecha a janela e para qualquer áudio do serviço
      setAtcOpen(false);
      mixerRef.current?.stop();
    }
    engineRef.current?.setOceanOffset(o.oceanOffset);
    engineRef.current?.setOceanMode(o.oceanMode ?? "realista");
    engineRef.current?.setDepthOptions(o);
    engineRef.current?.setLightBrightness(o.lightBrightness ?? 1);
    engineRef.current?.setFlybySeconds(o.flybySeconds ?? 3);
    engineRef.current?.setShapePhysics(o.shapePhysics ?? true);
    engineRef.current?.setGearLegsOn(o.gearLegsPhysics ?? true);
    engineRef.current?.setCalculatedEffects(o.calculatedEffects ?? true);
    engineRef.current?.setPhysicalAtmosphere(o.physicalAtmosphere ?? true);
    engineRef.current?.setGeometryCollision(o.geometryCollision ?? true);
    engineRef.current?.setOsmBuildings(o.osmBuildings ?? true);
    engineRef.current?.setLivingSky(o.livingSky ?? true);
    engineRef.current?.setRealSatellites(o.realSatellites ?? true);
    engineRef.current?.setMeteors(o.meteors ?? true, o.meteorIntensity ?? 1);
    engineRef.current?.setRainbowGain(o.rainbowIntensity ?? 1);
    engineRef.current?.setHorizonCurvature(o.horizonCurvature ?? true);
    engineRef.current?.setPrecipOptics(o.precipOptics ?? true);
    engineRef.current?.setWxRadarOrganic(o.wxRadarOrganic ?? true);
    engineRef.current?.setCloudShadowRain(o.cloudShadowRain ?? true);
    engineRef.current?.setWakeTurbulence(o.wakeTurbulence ?? true);
    engineRef.current?.setContrail(o.contrail ?? true);
    engineRef.current?.setOtherAircraftSound(o.otherAircraftSound ?? true);
    engineRef.current?.setNpcs(o.npcs ?? true);
    engineRef.current?.setNpcPhysics(o.npcPhysics ?? true);
    engineRef.current?.setImpactSound(o.impactSound ?? true);
    engineRef.current?.setLocalizedDamage(o.localizedDamage ?? true);
    engineRef.current?.setAdsbRupture(o.adsbRupture ?? true);
    engineRef.current?.setShips(o.ships ?? true);
    engineRef.current?.setAutoRespawn(o.autoRespawn ?? true);
    engineRef.current?.setAtcLanguageMode(normalizeAtcLanguageMode(o.atcLanguage));
    engineRef.current?.setAdsbKeepMinutes(o.adsbKeepMinutes ?? 3);
    engineRef.current?.setAdsbListRadiusKm(o.adsbListRadiusKm ?? 56);
    engineRef.current?.setEnvDamage(o.envDamage ?? true);
    engineRef.current?.setLongFlight(o.longFlight ?? true);
    engineRef.current?.setHybridSound(o.hybridSound ?? true);
    engineRef.current?.setDynamicResolution(o.dynamicResolution ?? true);
    engineRef.current?.setLabelMode(normalizeLabelMode(o.labels3dMode));
    try {
      localStorage.setItem("sbvs-options", JSON.stringify(o));
    } catch {
      /* storage bloqueado */
    }
    window.dispatchEvent(new Event("sbvs-options-changed"));
  }, []);
  const setGlare = useCallback((v: number) => {
    const g = Math.min(1, Math.max(0, v));
    setGlareState(g);
    engineRef.current?.setGlare(g);
    try {
      localStorage.setItem("sbvs-glare", String(g));
    } catch {
      /* noop */
    }
  }, []);

  useEffect(() => {
    try {
      const o = JSON.parse(localStorage.getItem("sbvs-options") ?? "null") as (Partial<SimOptions> & { coastV?: number }) | null;
      // costa v2 (máscara de oceano + rampa): nível da água e offset antigos
      // salvos deixam de valer; volta uma vez para os novos padrões
      if (o && o.coastV !== 2) {
        o.oceanOffset = DEFAULT_OPTIONS.oceanOffset;
        o.waterPolygonOffset = DEFAULT_OPTIONS.waterPolygonOffset;
        o.coastV = 2;
        localStorage.setItem("sbvs-options", JSON.stringify(o));
      }
      let next: SimOptions = { ...DEFAULT_OPTIONS, ...(o ?? {}) };
      // em telas de toque, os manches já vêm habilitados
      if (!o) next = { ...next, showVirtualControls: window.matchMedia("(pointer: coarse)").matches };
      setOptionsState(next);
      engineRef.current?.setOceanOffset(next.oceanOffset);
      engineRef.current?.setOceanMode(next.oceanMode ?? "realista");
      engineRef.current?.setDepthOptions(next);
      engineRef.current?.setLightBrightness(next.lightBrightness ?? 1);
      engineRef.current?.setFlybySeconds(next.flybySeconds ?? 3);
      engineRef.current?.setShapePhysics(next.shapePhysics ?? true);
      engineRef.current?.setGearLegsOn(next.gearLegsPhysics ?? true);
      engineRef.current?.setCalculatedEffects(next.calculatedEffects ?? true);
      engineRef.current?.setPhysicalAtmosphere(next.physicalAtmosphere ?? true);
      engineRef.current?.setGeometryCollision(next.geometryCollision ?? true);
      engineRef.current?.setOsmBuildings(next.osmBuildings ?? true);
      engineRef.current?.setLivingSky(next.livingSky ?? true);
      engineRef.current?.setRealSatellites(next.realSatellites ?? true);
      engineRef.current?.setMeteors(next.meteors ?? true, next.meteorIntensity ?? 1);
      engineRef.current?.setRainbowGain(next.rainbowIntensity ?? 1);
      engineRef.current?.setHorizonCurvature(next.horizonCurvature ?? true);
      engineRef.current?.setPrecipOptics(next.precipOptics ?? true);
      engineRef.current?.setWxRadarOrganic(next.wxRadarOrganic ?? true);
      engineRef.current?.setCloudShadowRain(next.cloudShadowRain ?? true);
      engineRef.current?.setWakeTurbulence(next.wakeTurbulence ?? true);
      engineRef.current?.setContrail(next.contrail ?? true);
      engineRef.current?.setOtherAircraftSound(next.otherAircraftSound ?? true);
      engineRef.current?.setNpcs(next.npcs ?? true);
      engineRef.current?.setNpcPhysics(next.npcPhysics ?? true);
      engineRef.current?.setImpactSound(next.impactSound ?? true);
      engineRef.current?.setLocalizedDamage(next.localizedDamage ?? true);
      engineRef.current?.setAdsbRupture(next.adsbRupture ?? true);
      engineRef.current?.setShips(next.ships ?? true);
      engineRef.current?.setAutoRespawn(next.autoRespawn ?? true);
      engineRef.current?.setAdsbKeepMinutes(next.adsbKeepMinutes ?? 3);
      engineRef.current?.setAdsbListRadiusKm(next.adsbListRadiusKm ?? 56);
      engineRef.current?.setEnvDamage(next.envDamage ?? true);
      engineRef.current?.setLongFlight(next.longFlight ?? true);
      engineRef.current?.setHybridSound(next.hybridSound ?? true);
      engineRef.current?.setDynamicResolution(next.dynamicResolution ?? true);
      engineRef.current?.setLabelMode(normalizeLabelMode(next.labels3dMode));
      const g = Number(localStorage.getItem("sbvs-glare"));
      if (Number.isFinite(g) && localStorage.getItem("sbvs-glare")) {
        setGlareState(g);
        engineRef.current?.setGlare(g);
      }
    } catch {
      /* noop */
    }
  }, []);

  const [labelsRadar, setLabelsRadar] = useState(true);
  const [labelsMap, setLabelsMap] = useState(true);
  const [showHelp, setShowHelp] = useState(false);
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(false);
  /** só o canal de rádio/voz ATC silenciado (F7); motor/ambiente seguem */
  const [radioMuted, setRadioMuted] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return localStorage.getItem("sbvs-radio-muted") === "1";
    } catch {
      return false;
    }
  });
  const [adsbPanelOpen, setAdsbPanelOpen] = useState(true);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [options, setOptionsState] = useState<SimOptions>(DEFAULT_OPTIONS);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [headTrackingArmed, setHeadTrackingArmed] = useState(false);
  const [headTrackingCalibrateNonce, setHeadTrackingCalibrateNonce] = useState(0);
  const [headTrackingStatus, setHeadTrackingStatus] = useState<HeadTrackingStatus>({
    kind: "off", message: "Head tracking desligado.",
  });
  const [glare, setGlareState] = useState(config.glare ?? 0.5);
  /** barra superior como gavetinha: abre/fecha só por CLIQUE na linguetinha
      (hover no topo atrapalhava: ao aproximar o mouse p/ clicar em outra
      janela, o menu aparecia na frente — pedido do Chris) */
  const [toolbarOpen, setToolbarOpen] = useState(false);
  /** recolhimento automático (opção, gavetinha desligada): mouse perto
      do topo/menu mantém aberto; afastou, recolhe após uma folga */
  const [toolbarHover, setToolbarHover] = useState(false);
  const toolbarHoverTimer = useRef<number | null>(null);
  /** Visibilidade geral das janelas flutuantes (VIEWS) e da barra superior (tecla \\) */
  const [windowsVisible, setWindowsVisible] = useState(true);
  const [toolbarVisible, setToolbarVisible] = useState(true);
  /** incrementado pelo RESET para remontar as janelas nas posições de fábrica */
  const [windowGen, setWindowGen] = useState(0);
  /** estado real da tela cheia do navegador (sincronizado com o evento fullscreenchange) */
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const h = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", h);
    return () => document.removeEventListener("fullscreenchange", h);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      /* navegador bloqueou a tela cheia */
    }
  }, []);

  const windowsVisibleRef = useRef(true);
  const toolbarVisibleRef = useRef(true);
  const ttsRef = useRef(ttsOn);
  ttsRef.current = ttsOn;
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const radioMutedRef = useRef(radioMuted);
  radioMutedRef.current = radioMuted;
  const snapRef = useRef<Snapshot | null>(null);
  const [radioStatus, setRadioStatus] = useState<string>("idle");
  const radioMgrRef = useRef<RadioCommunicationManager | null>(null);
  const radioProcRef = useRef<RadioAudioProcessor | null>(null);
  /** Um único AudioContext/processador por sessão de voo (PRD §8). */
  const getRadioManager = useCallback(() => {
    if (!radioMgrRef.current) {
      const proc = new RadioAudioProcessor();
      proc.setMuted(mutedRef.current || radioMutedRef.current);
      radioProcRef.current = proc;
      const mgr = new RadioCommunicationManager({ processor: proc });
      mgr.onStatus = (st) => setRadioStatus((prev) => (prev === st ? prev : st));
      mgr.configure(voiceRef.current.radioFx ?? DEFAULT_RADIO_FX);
      radioMgrRef.current = mgr;
      // gancho de diagnóstico (não expõe segredos: só estado e contadores)
      (window as unknown as { __radio?: unknown }).__radio = { manager: mgr, processor: proc };
    }
    return radioMgrRef.current;
  }, []);
  const lastMsg = useRef(0);
  const lastEvent = useRef(0);
  const pendingHits = useRef<{ target: string; dmg: number; weapon: string }[]>([]);
  const pendingLogEvents = useRef<{ kind: string; detail: Record<string, unknown>; at: number }[]>([]);
  const logEvent = useCallback((kind: string, detail: Record<string, unknown>) => {
    if (pendingLogEvents.current.length < 120)
      pendingLogEvents.current.push({ kind, detail, at: Date.now() });
  }, []);
  const clearanceRef = useRef({ taxi: false, takeoff: false, landing: false, airspace: false });
  const lastAtcToMeRef = useRef(0);
  const prevOnGroundRef = useRef<boolean | null>(null);
  const approachRef = useRef<{ armed: boolean; touchedAt: number }>({ armed: false, touchedAt: 0 });
  const localId = useRef(-1);
  const onlineKey = useRef("");

  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem("sbvs-voice") ?? "null");
      if (v) {
        const fx = normalizeRadioFx(v?.radioFx);
        // exclusividade: preferência antiga com os dois ligados normaliza para
        // sintetização ligada + TTS desligado; escolha já exclusiva é preservada
        const savedTts = fx.enabled ? false : typeof v.ttsOn === "boolean" ? v.ttsOn : true;
        setVoiceState({ ...DEFAULT_VOICE, ...v, rate: clampVoiceRate(v.rate), pitch: 1, radioFx: fx, ttsOn: savedTts });
        setTtsOnState(savedTts);
        voiceRef.current = { ...DEFAULT_VOICE, ...v, rate: clampVoiceRate(v.rate), pitch: 1, radioFx: fx, ttsOn: savedTts };
      }
      const ui = JSON.parse(localStorage.getItem("sbvs-ui") ?? "null");
      if (ui) {
        // painel sempre começa oculto, mesmo com preferência antiga salva
        setRadarOpen(Boolean(ui.radarOpen));
        setMapOpen(Boolean(ui.mapOpen));
      }
    } catch {
      /* ignore */
    }
  }, []);
  useEffect(() => {
    localStorage.setItem("sbvs-ui", JSON.stringify({ radarOpen, mapOpen }));
  }, [radarOpen, mapOpen]);
  const setVoice = (v: VoiceSettings) => {
    const fx = normalizeRadioFx(v.radioFx);
    // mutuamente exclusivas: sintetização ligada => TTS desligado
    const nextTts = fx.enabled ? false : typeof v.ttsOn === "boolean" ? v.ttsOn : ttsRef.current;
    if (fx.enabled) window.speechSynthesis?.cancel();
    const normalized: VoiceSettings = { ...v, rate: clampVoiceRate(v.rate), pitch: 1, radioFx: fx, ttsOn: nextTts };
    setTtsOnState(nextTts);
    setVoiceState(normalized);
    localStorage.setItem("sbvs-voice", JSON.stringify(normalized));
    voiceRef.current = normalized;
    // efeito imediato: ligar/desligar processamento e/ou trocar perfil
    radioMgrRef.current?.configure(normalized.radioFx);
    if (!normalized.radioFx.enabled) setRadioStatus("disabled");
  };
  /** Ligar o TTS desliga a sintetização (e para qualquer fala em andamento). */
  const setTtsOn = (on: boolean) => {
    window.speechSynthesis?.cancel();
    radioProcRef.current?.stopAll();
    const cur = voiceRef.current;
    if (on) {
      setVoice({ ...cur, ttsOn: true, radioFx: { ...(cur.radioFx ?? DEFAULT_RADIO_FX), enabled: false } });
    } else {
      setVoice({ ...cur, ttsOn: false });
    }
  };
  /** Tecla T / botão TAGS: cicla as etiquetas do cenário 3D
      (desligadas → ambos → aviões → navios), persistindo a escolha.
      Mapa e radar continuam com os toggles próprios. */
  const cycleLabels3d = useCallback(() => {
    const next = nextLabelMode(normalizeLabelMode(optionsRef.current.labels3dMode));
    setOptions({ ...optionsRef.current, labels3dMode: next });
  }, [setOptions]);

  const pausedRef = useRef(false);
  const togglePause = useCallback(() => {
    const next = !pausedRef.current;
    pausedRef.current = next;
    setPaused(next);
    engineRef.current?.setPaused(next);
  }, []);

  const mutedRef2 = useRef(false);
  const toggleMute = useCallback(() => {
    const next = !mutedRef2.current;
    mutedRef2.current = next;
    setMuted(next);
    engineRef.current?.setMuted(next);
    // mixer/processador são só do canal de rádio/ATC: mudo se qualquer
    // um dos dois mutes (global ou só-rádio) estiver ligado
    mixerRef.current?.setMuted(next || radioMutedRef.current);
    radioProcRef.current?.setMuted(next || radioMutedRef.current);
    if (next) {
      radioQueueRef.current.clear({ priority: "adsb" });
      stopPilotAudio();
      try {
        window.speechSynthesis?.cancel();
      } catch {
        /* noop */
      }
    }
  }, []);

  /**
   * F7 — silencia SÓ o rádio/voz ATC (torre, pilotos, Live ATC), sem
   * tocar no som do motor/ambiente/armas. Persistido entre voos.
   */
  const toggleRadioMute = useCallback(() => {
    const next = !radioMutedRef.current;
    radioMutedRef.current = next;
    setRadioMuted(next);
    try {
      localStorage.setItem("sbvs-radio-muted", next ? "1" : "0");
    } catch {
      /* storage bloqueado */
    }
    mixerRef.current?.setMuted(next || mutedRef2.current);
    radioProcRef.current?.setMuted(next || mutedRef2.current);
    if (next) {
      radioQueueRef.current.clear();
      stopPilotAudio();
      radioProcRef.current?.stopAll();
      try {
        window.speechSynthesis?.cancel();
      } catch {
        /* noop */
      }
    }
  }, []);

  /**
   * VIEWS — comutador de visibilidade das janelas flutuantes.
   * Ao ocultar, o estado aberto/fechado de cada janela é preservado e apenas a
   * renderização é suspensa; ao tornar visível, tudo volta exatamente como estava.
   */
  const toggleViews = useCallback(() => {
    const next = !windowsVisibleRef.current;
    windowsVisibleRef.current = next;
    setWindowsVisible(next);
    if (!next) mixerRef.current?.stop();
  }, []);

  /** Comuta a barra superior de botões (tecla \\). */
  const toggleToolbar = useCallback(() => {
    const next = !toolbarVisibleRef.current;
    toolbarVisibleRef.current = next;
    setToolbarVisible(next);
  }, []);

  /** RESET — devolve todas as janelas às posições/estado originais de fábrica. */
  const resetWindows = useCallback(() => {
    for (const key of ["radio", "adsb", "liveatc", "clock", "lights", "radar", "map", "follow-object"]) {
      try {
        localStorage.removeItem(`sbvs-panel:${key}`);
        localStorage.removeItem(`sbvs-drawer:panel:${key}`);
      } catch {
        /* storage bloqueado */
      }
    }
    try {
      localStorage.removeItem("sbvs-radar");
      localStorage.removeItem("sbvs-map");
      // gavetinhas voltam a flutuar nas posições de fábrica
      for (const key of ["radar", "map", "status", "adsb-follow", "options"]) {
        localStorage.removeItem(`sbvs-drawer:${key}`);
      }
      localStorage.removeItem("sbvs-hud-status-pos");
      localStorage.removeItem("sbvs-hud-on"); // HUD volta ligado no reset
      localStorage.removeItem("sbvs-hud-adsb-follow");
      localStorage.removeItem("sbvs-hud-adsb-follow-open");
      // controles de tela também voltam (Chris, 02/01/2027): limpa as
      // posições salvas do stick/manete/PTT/gavetas — posição inválida
      // ou fora da tela fazia os controles sumirem sem volta pelo reset
      localStorage.removeItem("sbvs-mobile-ctl-v2");
      localStorage.removeItem("sbvs-follow-object-width");
      localStorage.removeItem("sbvs-top-menu");
    } catch {
      /* noop */
    }
    setRadioOpen(true);
    setRadarOpen(false);
    setMapOpen(false);
    setAtcOpen(false);
    setAdsbPanelOpen(true);
    setShowHelp(false);
    setPanelHidden(true); // padrão de fábrica: painel oculto
    setHudOn(true); // padrão de fábrica: HUD ligado
    // controles de tela visíveis de novo (o resetGen remonta/abre o
    // VirtualControls nas posições padrão, dentro do viewport)
    if (!optionsRef.current.showVirtualControls) setOptions({ ...optionsRef.current, showVirtualControls: true });
    windowsVisibleRef.current = true;
    setWindowsVisible(true);
    setWindowGen((g) => g + 1); // remonta todas as janelas com as posições padrão
    engineRef.current?.setFollowAdsb(null);
    engineRef.current?.setSelectedAdsb(null);
    selectedHexRef.current = null;
    setSelectedHex(null);
    setRouteInfo(null);
    mixerRef.current?.stop();
  }, []);

  /**
   * TTS nativo do navegador em cadência normal (1,15×), pitch 1 sempre.
   * Resolve quando a fala termina —
   * é isso que permite à fila nunca sobrepor duas vozes.
   */
  const speakNative = useCallback((text: string, isAtc: boolean, pilot?: { voiceURI: string | null; pitch: number }, lang: AtcLanguage = "pt", speaker?: { gender: "male" | "female"; pitchFactor: number; urgency: "urgent" | "calm" }) => {
    return new Promise<void>((resolve) => {
      if (typeof window === "undefined" || !window.speechSynthesis) { resolve(); return; }
      const v = voiceRef.current;
      const u = new SpeechSynthesisUtterance(text);
      u.lang = atcLangTag(lang);
      u.rate = clampVoiceRate(v.rate);
      const muteK = mutedRef.current || radioMutedRef.current ? 0 : 1;
      u.volume = Math.min(1, Math.max(0, v.volume * (mixerRef.current?.simEffectiveVolume() ?? 1) * muteK));
      // SEM pitch shift nenhum (Chris, 02/01/2027: voz de gente
      // normal). Masc./fem. vem da voz escolhida; urgência só acelera
      // um pouco a cadência, nunca o tom.
      void pilot; void isAtc;
      u.pitch = 1;
      if (speaker?.urgency === "urgent") u.rate = Math.min(1.35, u.rate * 1.08);
      const voices = window.speechSynthesis.getVoices();
      // voz no idioma de quem fala; a voz escolhida pelo usuário só vale
      // se for daquele idioma (senão uma voz pt leria inglês com sotaque)
      const pts = voices.filter((x) => x.lang.toLowerCase().replace("_", "-").startsWith(lang));
      const userVoice = voices.find((x) => x.voiceURI === v.voiceURI);
      // fallback nativo: voz neural/natural do navegador (Edge) no idioma
      // e gênero de quem fala, antes de qualquer voz robótica do sistema
      const natural = pts.filter((x) => /natural|neural|online|premium|enhanced|google/i.test(x.name));
      const gendered = speaker
        ? natural.filter((x) => speaker.gender === "male"
            ? /antonio|antônio|daniel|felipe|guy|christopher|eric|alvaro|álvaro|jorge|raul|raúl/i.test(x.name)
            : /francisca|thalita|jenny|aria|elvira|dalia|paulina/i.test(x.name))
        : [];
      const chosen = (userVoice && pts.includes(userVoice) ? userVoice : undefined)
        ?? gendered[0] ?? natural[0] ?? pts[0] ?? null;
      u.voice = pilot?.voiceURI
        ? voices.find((x) => x.voiceURI === pilot.voiceURI) ?? chosen
        : isAtc ? chosen : pts.find((x) => x !== chosen) ?? chosen;
      let done = false;
      const finish = () => { if (!done) { done = true; if (v.squelch) engineRef.current?.squelch(); resolve(); } };
      u.onstart = () => { if (v.squelch) engineRef.current?.squelch(); };
      u.onend = finish;
      u.onerror = finish;
      // teto de segurança: utterance perdida não trava a fila
      window.setTimeout(finish, Math.max(4000, text.length * 90));
      window.speechSynthesis.speak(u);
    });
  }, []);

  /** Fala UMA mensagem (a fila garante exclusividade). */
  const speakOne = useCallback(async (m: RadioMsg) => {
    if (typeof window === "undefined" || mutedRef.current || radioMutedRef.current) return;
    const v = voiceRef.current;
    const fx = v.radioFx ?? DEFAULT_RADIO_FX;
    if (!fx.enabled && !ttsRef.current) return;
    const isAtc = m.kind === "atc";
    if (!isAtc && !(v.pilots && m.kind === "pilot" && m.playerId !== config.playerId)) return;
    // idioma de quem fala: vem na mensagem (geradores) ou resolve pela
    // estação/aeronave; piloto humano de outro jogador fica em pt
    const lang: AtcLanguage = m.lang
      ?? (m.kind === "atc" || m.adsbHex
        ? resolveAtcLanguage(normalizeAtcLanguageMode(optionsRef.current.atcLanguage), m.callsign)
        : "pt");
    const clean = cleanForTts(m.text, lang);
    const spoken = icaoSpeech(clean, lang);
    const text = isAtc || m.adsbHex ? spoken : `${icaoSpeech(m.callsign, lang)}: ${spoken}`;
    const gain = Math.min(1, Math.max(0, v.volume * (mixerRef.current?.simEffectiveVolume() ?? 1)));
    // voz de quem fala: masc./fem. + tom próprio, consistente por
    // estação/aeronave; urgência vira emoção na prosódia
    const hashSpeaker = atcSpeakerVoice(m.adsbHex ?? m.callsign);
    // gênero explícito (MCP speak) prevalece; tom seguro, SEM
    // pitch-shift (preservesPitch sempre — lição da voz de formiguinha)
    const speaker = m.voiceGender
      ? { gender: m.voiceGender, pitchFactor: 1 }
      : hashSpeaker;
    const urgency = speechUrgency(m.text);

    // TODA fala de ATC/piloto passa pelo efeito de rádio (Chris,
    // 02/01/2027): voz neural/fluida (/api/tts no idioma, gênero e
    // urgência de quem fala) sob bandpass/compressão/squelch do DSP.
    // O TTS nativo do navegador não entra no Web Audio, então ele é só
    // fallback quando a voz fluida falha — preferindo voz Natural.
    if (m.adsbHex) {
      const band = isAtc ? { hp: 180, lp: 4200 } : { hp: 200, lp: 3800 };
      if (await playFluentRadioVoice(text, gain, band, lang, urgency, speaker, v.rate)) return;
      const voices = window.speechSynthesis?.getVoices() ?? [];
      const profile = pilotVoiceProfile(m.callsign, voices, lang);
      await speakNative(text, isAtc, m.kind === "pilot" ? profile : undefined, lang, { ...speaker, urgency });
      return;
    }
    const mgr = getRadioManager();
    mgr.configure({ ...fx, enabled: true });
    const res = await mgr.transmit({
      text,
      lang,
      urgency,
      voiceGender: speaker.gender,
      pitchFactor: speaker.pitchFactor,
      rate: v.rate, // slider VELOCIDADE DA VOZ vale também aqui
      profile: profileForMessage(isAtc ? "atc" : "pilot", fx.profile),
      gain,
      staticIntensity: fx.staticIntensity,
      interference: fx.interference,
      pttSound: fx.pttSound,
      endSound: fx.endSound,
      label: m.callsign,
    }).catch(() => ({ ok: false as const }));
    if (!res.ok) {
      radioProcRef.current?.stopAll();
      await speakNative(text, isAtc, undefined, lang, { ...speaker, urgency });
    }
  }, [config.playerId, speakNative]);

  /** Drena a fila: um por vez, prioridade jogador > torre > ADS-B, pausa no PTT. */
  const drainRadio = useCallback(() => {
    if (speakingRef.current || pttOpenRef.current) return;
    const item = radioQueueRef.current.next(Date.now(), { pttOpen: pttOpenRef.current });
    if (!item) return;
    speakingRef.current = true;
    void speakOne(item.payload).finally(() => {
      speakingRef.current = false;
      window.setTimeout(drainRadio, 350); // respiro entre transmissões
    });
  }, [speakOne]);

  const speak = useCallback((m: RadioMsg) => {
    if (typeof window === "undefined") return;
    const priority = m.prio ?? (m.kind === "atc" ? "tower" : "tower");
    radioQueueRef.current.enqueue({
      id: `msg-${m.id}-${m.callsign}`,
      priority,
      payload: m,
      expiresAt: Date.now() + (priority === "adsb" ? 45000 : 120000),
      tag: m.adsbHex ? "adsb" : ap.icao,
    });
    drainRadio();
  }, [ap.icao, drainRadio]);

  // PTT do jogador segura a fila (tecla V, botão mobile e painel)
  useEffect(() => {
    const open = () => { pttOpenRef.current = true; };
    const close = () => { pttOpenRef.current = false; drainRadio(); };
    const down = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (e.code === "KeyV" && !e.repeat && tag !== "INPUT" && tag !== "TEXTAREA") open();
    };
    const up = (e: KeyboardEvent) => { if (e.code === "KeyV") close(); };
    window.addEventListener("sbvs-ptt-start", open);
    window.addEventListener("sbvs-ptt-end", close);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("sbvs-ptt-start", open);
      window.removeEventListener("sbvs-ptt-end", close);
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [drainRadio]);

  const addMsgs = useCallback((incoming: RadioMsg[], silent = false) => {
    setMsgs((prev) => {
      const ids = new Set(prev.map((m) => m.id));
      const fresh = incoming.filter((m) => !ids.has(m.id));
      if (!fresh.length) return prev;
      for (const m of fresh) {
        // ATC vindo do sync (gerado p/ outro jogador) sem idioma:
        // resolve pela estação e traduz as frases-padrão p/ exibição/voz
        if (m.kind === "atc" && !m.lang) {
          m.lang = resolveAtcLanguage(normalizeAtcLanguageMode(optionsRef.current.atcLanguage), m.callsign);
          m.text = translateRadioText(m.text, m.lang);
          m.callsign = translateRadioText(m.callsign, m.lang);
        }
        if (!silent) speak(m);
        const eng = engineRef.current;
        const t = norm(m.text);
        if (eng && m.kind === "atc" && !m.adsbHex && t.includes(norm(config.callsign))) {
          lastAtcToMeRef.current = Date.now();
          const granted = /AUTORIZADO DECOLAR|CLEARED FOR TAKEOFF|AUTORIZADO A DESPEGAR/.test(t) ? "decolagem"
            : /AUTORIZADO POUSO|CLEARED TO LAND|AUTORIZADO A ATERRIZAR|TOQUE E ARREMETIDA|CLEARED TOUCH AND GO/.test(t) ? "pouso"
            : /AUTORIZADO TAXI|TAXI TO HOLDING|RUEDE AL PUNTO/.test(t) ? "taxi" : null;
          if (granted) logEvent("clearance_granted", { clearance: granted, text: m.text.slice(0, 120) });
          if (["AUTORIZADO DECOLAR", "CLEARED FOR TAKEOFF", "AUTORIZADO A DESPEGAR"].some((k) => t.includes(k))) eng.setClearance({ takeoff: true, airspace: true }); clearanceRef.current = { ...clearanceRef.current, takeoff: true, airspace: true };
          if (["AUTORIZADO TAXI", "TAXI TO HOLDING POINT", "RUEDE AL PUNTO DE ESPERA"].some((k) => t.includes(k))) eng.setClearance({ taxi: true }); clearanceRef.current = { ...clearanceRef.current, taxi: true };
          if (["AUTORIZADO POUSO", "TOQUE E ARREMETIDA", "CLEARED TO LAND", "CLEARED TOUCH AND GO", "AUTORIZADO A ATERRIZAR", "AUTORIZADO TOMA Y DESPEGUE"].some((k) => t.includes(k))) eng.setClearance({ landing: true, airspace: true }); clearanceRef.current = { ...clearanceRef.current, landing: true, airspace: true };
          if (["INGRESSO NA ZONA", "IDENTIFICADO RADAR", "CONTATO RADAR", "PASSAGEM BAIXA", "MAYDAY", "CLEARED INTO THE CONTROL ZONE", "RADAR IDENTIFIED", "RADAR CONTACT", "LOW PASS", "INGRESO A LA ZONA", "IDENTIFICADO RADAR", "CONTACTO RADAR", "PASADA BAJA"].some((k) => t.includes(k))) eng.setClearance({ airspace: true }); clearanceRef.current = { ...clearanceRef.current, airspace: true };
        }
      }
      return [...prev, ...fresh].slice(-300);
    });
  }, [config.callsign, speak, logEvent]);

  const addLocal = useCallback((callsign: string, text: string, kind: "pilot" | "atc" | "system", lang?: AtcLanguage, voiceGender?: "male" | "female") => {
    addMsgs([{ id: localId.current--, callsign, channel: kind === "system" ? "local" : "tower", text, kind, lang, voiceGender }]);
  }, [addMsgs]);

  const sendChat = useCallback(async (channel: string, text: string, kind: "pilot" | "system" = "pilot") => {
    radioQueueRef.current.clear({ priority: "adsb" });
    if (kind === "pilot") {
      // comportamento no log: help, pedido de autorização, rádio, resposta ao ATC
      const t = norm(text);
      const req = /PRONTO PARA DECOLAGEM|READY FOR TAKEOFF|LISTO PARA DESPEGAR/.test(t) ? "decolagem"
        : /SOLICITO POUSO|REQUEST LANDING|SOLICITO ATERRIZAJE|TOQUE E ARREMETIDA|TOUCH AND GO/.test(t) ? "pouso"
        : /PASSAGEM BAIXA|LOW PASS|PASADA BAJA/.test(t) ? "passagem_baixa"
        : /INGRESSO|INGRESO|ENTER|TAXI|TAXEIO|RODAJE/.test(t) ? "ingresso_taxi" : null;
      if (/MAYDAY|EMERGENCIA|EMERGENCY|SOCORRO|HELP/.test(t)) logEvent("help", { text: text.slice(0, 120), channel });
      else if (req) logEvent("clearance_request", { request: req, text: text.slice(0, 120), channel });
      else logEvent("radio", { text: text.slice(0, 120), channel });
      if (Date.now() - lastAtcToMeRef.current < 90000)
        logEvent("protocol", { action: "respondeu_atc", text: text.slice(0, 120) });
    }
    try {
      const r = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          playerId: config.playerId, callsign: config.callsign, channel, text, kind,
          airport: ap.icao, runway: config.runway, noAtc: snapRef.current ? !snapRef.current.towerAlive : false,
          wind: snapRef.current?.wx.wind, qnh: snapRef.current?.wx.qnh,
          atcLang: normalizeAtcLanguageMode(optionsRef.current.atcLanguage),
        }),
      });
      const j = await r.json();
      if (Array.isArray(j.messages)) addMsgs(j.messages as RadioMsg[]);
    } catch {
      addLocal("SISTEMA", "Falha de comunicação com o servidor de rádio.", "system");
    }
  }, [config.playerId, config.callsign, config.runway, ap.icao, addMsgs, addLocal, logEvent]);

  // Torre do simulador controlando o tráfego ADS-B em aproximação (item 16).
  // Módulo distinto do ATC ao vivo: desligar o ATC ao vivo não desliga isto;
  // respeita mute, pausa, PTT, volume e o liga/desliga de voz/pilotos.
  useEffect(() => {
    if (!ready) return;
    const director = adsbDirectorRef.current;
    director.reset();
    const timer = window.setInterval(() => {
      const eng = engineRef.current;
      const v = voiceRef.current;
      if (!eng?.ready || mutedRef.current || pausedRef.current || pttOpenRef.current) return;
      if (document.hidden) return;
      if (!v.pilots || (!(v.radioFx ?? DEFAULT_RADIO_FX).enabled && !ttsRef.current)) return;
      const data = eng.adsbTowerData();
      if (!data.contacts.length) return;
      const [ex] = director.tick(data.contacts, {
        towerName: ap.atcName,
        runway: config.runway,
        wind: snapRef.current?.wx.wind ?? windFor(config.runway),
        appName: ap.appName,
        appFreq: ap.freqs.app,
        groundFreq: ap.freqs.gnd,
        elevFt: ap.elevFt,
        playerOnRunway: data.playerOnRunway,
        playerCallsign: config.callsign,
        langMode: normalizeAtcLanguageMode(optionsRef.current.atcLanguage),
      }, Date.now());
      if (!ex) return;
      const towerMsg: RadioMsg = {
        id: localId.current--, callsign: atcStationLabel("tower", ap.atcName, ap.appName, ex.towerLang),
        channel: "tower", text: ex.towerText, kind: "atc", prio: "adsb", adsbHex: ex.hex, lang: ex.towerLang,
      };
      const pilotMsg = (text: string): RadioMsg => ({
        id: localId.current--, callsign: ex.callsign,
        channel: "tower", text, kind: "pilot", prio: "adsb", adsbHex: ex.hex, lang: ex.pilotLang,
      });
      addMsgs(ex.first === "pilot"
        ? [pilotMsg(ex.pilotText), towerMsg]
        : [towerMsg, ...(ex.readbackText ? [pilotMsg(ex.readbackText)] : [])]);
    }, 2500);
    return () => {
      window.clearInterval(timer);
      director.reset();
      radioQueueRef.current.clear({ tag: "adsb" });
      stopPilotAudio();
    };
  }, [ready, ap, config.runway, config.callsign, addMsgs]);

  // motor 3D
  useEffect(() => {
    let engine: FlightEngine | null = null;
    let stopMcp: (() => void) | null = null;
    let stopAux: (() => void) | null = null;
    let cancelled = false;
    (async () => {
      const { FlightEngine } = await import("@/sim/engine");
      if (cancelled || !containerRef.current) return;
      engine = new FlightEngine(containerRef.current, {
        aircraftId: config.aircraftId, callsign: config.callsign, airport: ap, runway: config.runway,
        mapProvider: config.mapProvider, quality: config.quality, timeMode: config.timeMode, startHour: config.startHour,
        liveWeather: config.liveWeather, simWeather: config.simWeather ?? null, glare: config.glare, rudderCoupled: config.rudderCoupled, spawnLocation: config.spawnLocation, arcade: config.arcade,
        importedVisual: config.importedVisual ?? null,
        onSnapshot: (s) => {
          snapRef.current = s;
          setSnap(s);
          // protocolo: decolou/pousou com ou sem autorização da torre
          const prev = prevOnGroundRef.current;
          if (prev !== null && prev !== s.onGround && !s.crashed) {
            if (prev && !s.onGround)
              logEvent("protocol", { action: clearanceRef.current.takeoff ? "decolou_autorizado" : "decolou_sem_autorizacao" });
            if (!prev && s.onGround && s.speedKt > 20)
              logEvent("protocol", { action: clearanceRef.current.landing ? "pousou_autorizado" : "pousou_sem_autorizacao" });
          }
          prevOnGroundRef.current = s.onGround;
          // fato: tentativa de pouso — aproximação baixa descendo arma;
          // toque, arremetida (sobe sem tocar) e sucesso (rolou e parou)
          const ap2 = approachRef.current;
          if (!s.onGround && !s.crashed && s.aglFt < 600 && s.vsFpm < -200 && s.speedKt > 40)
            ap2.armed = true;
          if (ap2.armed && !s.onGround && s.vsFpm > 500 && s.aglFt > 900) {
            ap2.armed = false;
            logEvent("landing_attempt", { outcome: "go_around", speedKt: Math.round(s.speedKt),
              vsFpm: Math.round(s.vsFpm), authorized: clearanceRef.current.landing });
          }
          if (ap2.armed && s.onGround && !s.crashed) {
            ap2.armed = false;
            ap2.touchedAt = Date.now();
            logEvent("landing_attempt", { outcome: "touchdown", speedKt: Math.round(s.speedKt),
              vsFpm: Math.round(s.vsFpm), authorized: clearanceRef.current.landing });
          }
          if (ap2.touchedAt && s.onGround && !s.crashed && s.speedKt < 25
            && Date.now() - ap2.touchedAt > 3000) {
            ap2.touchedAt = 0;
            logEvent("landing_attempt", { outcome: "success", speedKt: Math.round(s.speedKt),
              authorized: clearanceRef.current.landing });
          }
          if (s.crashed) { ap2.armed = false; ap2.touchedAt = 0; }
        },
        onRadio: addLocal,
        onLoading: (text, pct) => setLoading({ text, pct }),
        onReady: () => {
          setReady(true);
          engineRef.current?.setLabelMode(normalizeLabelMode(optionsRef.current.labels3dMode));
          engineRef.current?.setDynamicResolution(optionsRef.current.dynamicResolution ?? true);
          engineRef.current?.setOceanOffset(optionsRef.current.oceanOffset);
          engineRef.current?.setOceanMode(optionsRef.current.oceanMode ?? "realista");
          engineRef.current?.setDepthOptions(optionsRef.current);
          engineRef.current?.setLightBrightness(optionsRef.current.lightBrightness ?? 1);
          engineRef.current?.setFlybySeconds(optionsRef.current.flybySeconds ?? 3);
          engineRef.current?.setShapePhysics(optionsRef.current.shapePhysics ?? true);
          engineRef.current?.setGearLegsOn(optionsRef.current.gearLegsPhysics ?? true);
          engineRef.current?.setCalculatedEffects(optionsRef.current.calculatedEffects ?? true);
          engineRef.current?.setPhysicalAtmosphere(optionsRef.current.physicalAtmosphere ?? true);
          engineRef.current?.setGeometryCollision(optionsRef.current.geometryCollision ?? true);
          engineRef.current?.setOsmBuildings(optionsRef.current.osmBuildings ?? true);
          engineRef.current?.setLivingSky(optionsRef.current.livingSky ?? true);
          engineRef.current?.setRealSatellites(optionsRef.current.realSatellites ?? true);
          engineRef.current?.setMeteors(optionsRef.current.meteors ?? true, optionsRef.current.meteorIntensity ?? 1);
          engineRef.current?.setRainbowGain(optionsRef.current.rainbowIntensity ?? 1);
          engineRef.current?.setHorizonCurvature(optionsRef.current.horizonCurvature ?? true);
          engineRef.current?.setPrecipOptics(optionsRef.current.precipOptics ?? true);
          engineRef.current?.setWxRadarOrganic(optionsRef.current.wxRadarOrganic ?? true);
          engineRef.current?.setCloudShadowRain(optionsRef.current.cloudShadowRain ?? true);
          engineRef.current?.setWakeTurbulence(optionsRef.current.wakeTurbulence ?? true);
          engineRef.current?.setContrail(optionsRef.current.contrail ?? true);
          engineRef.current?.setOtherAircraftSound(optionsRef.current.otherAircraftSound ?? true);
          engineRef.current?.setNpcs(optionsRef.current.npcs ?? true);
          engineRef.current?.setNpcPhysics(optionsRef.current.npcPhysics ?? true);
          engineRef.current?.setImpactSound(optionsRef.current.impactSound ?? true);
          engineRef.current?.setLocalizedDamage(optionsRef.current.localizedDamage ?? true);
          engineRef.current?.setAdsbRupture(optionsRef.current.adsbRupture ?? true);
          engineRef.current?.setShips(optionsRef.current.ships ?? true);
          engineRef.current?.setAtcLanguageMode(normalizeAtcLanguageMode(optionsRef.current.atcLanguage));
          engineRef.current?.setAdsbKeepMinutes(optionsRef.current.adsbKeepMinutes ?? 3);
          engineRef.current?.setAdsbListRadiusKm(optionsRef.current.adsbListRadiusKm ?? 56);
          engineRef.current?.setEnvDamage(optionsRef.current.envDamage ?? true);
          engineRef.current?.setLongFlight(optionsRef.current.longFlight ?? true);
          engineRef.current?.setHybridSound(optionsRef.current.hybridSound ?? true);
        },
        onRemoteHit: (target, dmg, weapon) => {
          pendingHits.current.push({ target, dmg, weapon });
          logEvent("hit", { target, dmg: Math.round(dmg), weapon });
        },
        onEvent: (kind, detail) => {
          // tiros agregados: rajada de canhão vira 1 evento c/ contagem
          const q = pendingLogEvents.current;
          const last = q[q.length - 1];
          if (kind === "shot" && last?.kind === "shot" && last.detail.weapon === detail.weapon
            && Date.now() - last.at < 2000) {
            last.detail = { ...last.detail, count: Number(last.detail.count ?? 1) + 1 };
            last.at = Date.now();
          } else if (q.length < 120) q.push({ kind, detail, at: Date.now() });
        },
        onKilled: (by, cause) => {
          pendingLogEvents.current.push({ kind: "death", detail: { by, cause }, at: Date.now() });
          void sendChat("global", by ? `💥 ${config.callsign} (${spec.short}) foi abatido por ${by} em ${ap.icao}` : `💥 ${config.callsign}: ${cause} (${ap.icao})`, "system");
        },
      });
      engineRef.current = engine;
      (window as unknown as { __sim?: FlightEngine }).__sim = engine; // gancho de depuração/testes
      stopMcp = startMcpBridge(engine); // MCP: configuração do hangar (ligar/token/endereço; ?mcp=TOKEN legado)
      stopAux = startAuxHost(engine, { callsign: config.callsign, aircraft: spec.name, airport: ap.icao }); // display auxiliar: mesma sessão, sem outro jogador
    })();
    return () => {
      cancelled = true;
      stopMcp?.();
      stopAux?.();
      engine?.dispose();
      engineRef.current = null;
      mixerRef.current?.dispose();
      mixerRef.current = null;
      radioMgrRef.current?.dispose();
      radioMgrRef.current = null;
      radioProcRef.current = null;
      window.speechSynthesis?.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // sincronização multiplayer (estado + danos + rádio)
  useEffect(() => {
    let busy = false, first = true;
    const tick = async () => {
      const eng = engineRef.current;
      if (busy || !eng || !eng.ready) return;
      busy = true;
      const hits = pendingHits.current.splice(0, 60);
      const logEvents = pendingLogEvents.current.splice(0, 60).map(({ kind, detail }) => ({ kind, detail }));
      try {
        const r = await fetch("/api/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: config.playerId, callsign: config.callsign, aircraft: config.aircraftId, airport: ap.icao,
            state: eng.getNetState(), hits, logEvents, lastEvent: lastEvent.current, lastMsg: lastMsg.current,
            // log de pilotos (banco): configuração do voo + clima real/simulado
            session: {
              config: {
                aircraft: config.aircraftId, airport: ap.icao, runway: config.runway,
                spawn: config.spawnLocation, arcade: config.arcade,
                timeMode: config.timeMode, startHour: config.startHour,
                quality: config.quality, mapProvider: config.mapProvider,
                rudderCoupled: config.rudderCoupled, glare: config.glare,
                importedVisual: config.importedVisual?.aircraftId ?? null,
              },
              weather: { live: config.liveWeather, sim: config.liveWeather ? null : (config.simWeather ?? null) },
            },
          }),
        });
        const j = await r.json();
        const list = (j.players ?? []) as RemoteState[];
        eng.updateRemotes(list, config.playerId);
        const key = list.map((p) => p.id + p.callsign).join("|");
        if (key !== onlineKey.current) {
          onlineKey.current = key;
          setOnline(list.map((p) => ({ id: p.id, callsign: p.callsign, aircraft: p.aircraft })));
        }
        for (const ev of (j.events ?? []) as { id: number; targetId?: string; dmg: number; fromCallsign: string; weapon: string }[]) {
          lastEvent.current = Math.max(lastEvent.current, ev.id);
          // prédio do OSM (etapa 6): dano de outro jogador no prédio
          // local de mesmo id; na 1ª sincronização é histórico (replay)
          if (ev.targetId?.startsWith("osm-")) eng.applyBuildingEvent(ev.targetId, ev.dmg, ev.weapon, first);
          else eng.applyExternalDamage(ev.dmg, ev.fromCallsign, ev.weapon);
        }
        const ms = (j.messages ?? []) as RadioMsg[];
        if (ms.length) {
          lastMsg.current = Math.max(lastMsg.current, ...ms.map((m) => m.id));
          addMsgs(ms, first);
        }
        first = false;
      } catch {
        pendingHits.current.unshift(...hits);
        pendingLogEvents.current.unshift(...logEvents.map((e) => ({ ...e, at: Date.now() })));
      } finally {
        busy = false;
      }
    };
    const t = setInterval(tick, 300);
    return () => {
      clearInterval(t);
      fetch(`/api/players?id=${config.playerId}`, { method: "DELETE", keepalive: true }).catch(() => undefined);
    };
  }, [config.playerId, config.callsign, config.aircraftId, ap.icao, addMsgs]);

  // ---------------- Live ATC: detecção automática de aeroporto + seleção de voo ----------------
  const closeAtc = useCallback(() => {
    setAtcOpen(false);
    const t = atcTarget;
    if (t && t.source === "auto") dismissedAtcRef.current.add(t.airport.icao);
    mixerRef.current?.stop();
  }, [atcTarget]);

  useEffect(() => {
    if (!ready || !options.liveAtc) return; // ATC desligado: sem polling/chamadas ao serviço
    let cancel = false;
    const detect = async () => {
      const eng = engineRef.current;
      if (!eng || selectedHexRef.current) return;
      const [lat, lon] = eng.frame.toLatLon(eng.pos.x, eng.pos.z);
      try {
        const r = await fetch(`/api/atc/airports/nearest?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`);
        const j = await r.json();
        if (cancel || !j.airport || selectedHexRef.current) return;
        const s = snapRef.current;
        const phase = classifyPhase(
          { callsign: config.callsign, latitude: lat, longitude: lon, altitudeFt: s?.altFt, groundSpeedKts: s?.speedKt, verticalFpm: s?.vsFpm, onGround: s?.onGround },
          j.airport
        );
        if (lastAutoIcaoRef.current !== j.airport.icao) {
          lastAutoIcaoRef.current = j.airport.icao;
          if (!dismissedAtcRef.current.has(j.airport.icao)) setAtcOpen(true);
        }
        setAtcTarget({ airport: j.airport, distanceNm: j.distanceNm ?? 0, phase, source: "auto" });
      } catch {
        /* a detecção nunca bloqueia o simulador */
      }
    };
    void detect();
    const t = setInterval(detect, 5000);
    return () => { cancel = true; clearInterval(t); };
  }, [ready, config.callsign, options.liveAtc]);

  const fetchRouteFor = useCallback(async (hex: string, callsign: string) => {
    try {
      const r = await fetch(`/api/adsb/route?callsign=${encodeURIComponent(callsign)}&hex=${encodeURIComponent(hex)}`);
      if (!r.ok) return;
      const data = (await r.json()) as FlightRouteInfo;
      if (selectedHexRef.current === hex) setRouteInfo(data);
    } catch {
      /* rota opcional */
    }
  }, []);

  const onListenAtc = useCallback(async (hex: string) => {
    if (!optionsRef.current.liveAtc) return;
    const eng = engineRef.current;
    if (!eng) return;
    const f = eng.live.getFlight(hex);
    if (!f) return;
    selectedHexRef.current = hex;
    setSelectedHex(hex);
    eng.setSelectedAdsb(hex);
    setAtcOpen(true);
    try {
      const qs = new URLSearchParams({
        callsign: f.cs, icao24: hex, lat: String(f.lat), lon: String(f.lon),
        altFt: String(f.altFt), gsKt: String(f.gsKt), vsFpm: String(f.vsFpm), onGround: f.onGround ? "1" : "0",
      });
      const j = await (await fetch(`/api/atc/recommend?${qs}`)).json();
      if (selectedHexRef.current !== hex || !j.airport) return;
      const aircraft: AtcAircraft = {
        callsign: f.cs, icao24: hex, latitude: f.lat, longitude: f.lon, altitudeFt: f.altFt,
        groundSpeedKts: f.gsKt, verticalFpm: f.vsFpm, onGround: f.onGround, heading: f.trackDeg,
      };
      setAtcTarget({
        airport: j.airport, distanceNm: j.distanceNm ?? 0, phase: j.phase ?? "enroute",
        aircraft, route: j.route, source: "flight", autoPlay: true,
      });
    } catch {
      /* sem rede: mantém apenas o TTS do simulador */
    }
  }, []);

  /** Seleciona um voo ADS-B para destacar no radar/mapa e mostrar ações (Ouvir ATC / Acompanhar 3D) */
  const onSelectFlight = useCallback((hex: string) => {
    const eng = engineRef.current;
    if (!eng) return;
    if (selectedHexRef.current === hex) {
      selectedHexRef.current = null;
      setSelectedHex(null);
      setRouteInfo(null);
      eng.setSelectedAdsb(null);
      eng.setFollowAdsb(null);
      lastAutoIcaoRef.current = "";
      return;
    }
    const f = eng.live.getFlight(hex);
    if (!f) return;
    selectedHexRef.current = hex;
    setSelectedHex(hex);
    setRouteInfo(null);
    eng.setSelectedAdsb(hex);
    void fetchRouteFor(hex, f.cs);
  }, [fetchRouteFor]);

  const onFollow3d = useCallback((hex: string) => {
    const eng = engineRef.current;
    if (!eng) return;
    if (eng.followHex === hex) {
      eng.setFollowAdsb(null);
      return;
    }
    const f = eng.live.getFlight(hex);
    if (!f) return;
    selectedHexRef.current = hex;
    setSelectedHex(hex);
    eng.setFollowAdsb(hex);
    if (!routeInfo || routeInfo.callsign !== f.cs) void fetchRouteFor(hex, f.cs);
  }, [fetchRouteFor, routeInfo]);

  const deselectFlight = useCallback(() => {
    selectedHexRef.current = null;
    setSelectedHex(null);
    setRouteInfo(null);
    engineRef.current?.setSelectedAdsb(null);
    engineRef.current?.setFollowAdsb(null);
    lastAutoIcaoRef.current = "";
    mixerRef.current?.stop();
    setAtcTarget((prev) => (prev ? { ...prev, aircraft: undefined, route: undefined, source: "auto", autoPlay: false } : prev));
  }, []);

  // menu superior, três modos (Chris, 31/12/2026):
  // 1) gavetinha (autoHideToolbar): sem hover — só o puxador clicável;
  // 2) aparecimento/recolhimento automático (autoRetractToolbar, gavetinha
  //    desligada): os botões SÓ aparecem com o puxador ABERTO e o mouse
  //    perto do topo/menu (regra do Chris: puxador fechado, os botões não
  //    aparecem nem com o automático habilitado — hover sozinho não abre);
  //    clicar no puxador desce a barra, afastar o mouse recolhe, aproximar
  //    do topo mostra de novo enquanto o puxador seguir aberto;
  // 3) nenhum dos dois: menu sempre visível (opção preservada).
  const toolbarAutoRetract = !options.autoHideToolbar && (options.autoRetractToolbar ?? false);
  const toolbarShown = options.autoHideToolbar
    ? toolbarOpen
    : toolbarAutoRetract
      ? toolbarOpen && toolbarHover
      : toolbarOpen;
  const toggleToolbarOpen = useCallback(() => {
    const next = !toolbarOpen;
    // abrir pelo clique já desce a barra (inclusive no toque, sem hover);
    // fechar cancela qualquer hover pendente p/ não reaparecer sozinha
    if (toolbarHoverTimer.current !== null) {
      window.clearTimeout(toolbarHoverTimer.current);
      toolbarHoverTimer.current = null;
    }
    setToolbarHover(next);
    setToolbarOpen(next);
  }, [toolbarOpen]);
  useEffect(() => {
    // trocar de modo solta a fixação: gavetinha/automático começam
    // recolhidos; sem nenhum, o menu fica sempre à mostra
    setToolbarOpen(!(options.autoHideToolbar || options.autoRetractToolbar));
    setToolbarHover(false);
  }, [options.autoHideToolbar, options.autoRetractToolbar]);
  const toolbarHoverIn = useCallback(() => {
    if (toolbarHoverTimer.current !== null) {
      window.clearTimeout(toolbarHoverTimer.current);
      toolbarHoverTimer.current = null;
    }
    setToolbarHover(true);
  }, []);
  const toolbarHoverOut = useCallback(() => {
    if (toolbarHoverTimer.current !== null) window.clearTimeout(toolbarHoverTimer.current);
    toolbarHoverTimer.current = window.setTimeout(() => setToolbarHover(false), 700);
  }, []);

  // atalhos de interface: R Radar · M Mapa · T Tags/rótulos · L luz do cockpit (motor) · J Rádio · Y Live ATC · Enter chat
  // R/M/J/Y alternam pelo estado VISÍVEL da gaveta (toggleDrawerWindow):
  // gaveta fechada a tecla abre; aberta, fecha de volta p/ a lingueta
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "KeyH") setShowHelp((v) => !v);
      if (e.code === "KeyP") setPanelHidden((v) => !v);
      if ((e.code === "Digit0" || e.code === "Numpad0") && !e.repeat) toggleHud();
      if (e.code === "KeyR") toggleDrawerWindow("radar", radarOpen, setRadarOpen);
      if (e.code === "KeyM") toggleDrawerWindow("map", mapOpen, setMapOpen);
      if (e.code === "KeyJ") toggleDrawerWindow("panel:radio", radioOpen, setRadioOpen);
      if (e.code === "KeyY" && optionsRef.current.liveAtc) toggleDrawerWindow("panel:liveatc", atcOpen, setAtcOpen);
      if (e.code === "KeyT") cycleLabels3d();
      if (e.code === "Pause" || e.code === "ScrollLock") { e.preventDefault(); togglePause(); }
      if (e.code === "Backquote") { e.preventDefault(); toggleMute(); }
      if (e.code === "F7") { e.preventDefault(); toggleRadioMute(); }
      if (e.code === "Delete") { e.preventDefault(); toggleViews(); }
      if (e.key === "\\" || e.key === "|" || e.code === "Backslash" || e.code === "IntlBackslash") { e.preventDefault(); toggleToolbar(); }
      if (e.code === "End") { e.preventDefault(); resetWindows(); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [cycleLabels3d, togglePause, toggleMute, toggleRadioMute, toggleViews, toggleToolbar, resetWindows, toggleFullscreen, toggleHud, radarOpen, mapOpen, radioOpen, atcOpen]);

  const testVoice = () => {
    window.speechSynthesis?.cancel();
    const lang = resolveAtcLanguage(normalizeAtcLanguageMode(optionsRef.current.atcLanguage), `${ap.icao}:tower`);
    const twr = atcStationName("tower", ap.atcName, ap.appName, lang);
    const text = lang === "en"
      ? `${config.callsign}, ${twr}, voice test. Wind ${windFor(config.runway)}, runway ${config.runway}, cleared for takeoff.`
      : lang === "es"
        ? `${config.callsign}, ${twr}, prueba de voz. Viento ${windFor(config.runway)}, pista ${config.runway}, autorizado a despegar.`
        : `${config.callsign}, ${twr}, teste de voz. Vento ${windFor(config.runway)}, pista ${config.runway}, autorizado decolar.`;
    speak({ id: 0, callsign: atcStationLabel("tower", ap.atcName, ap.appName, lang), channel: "tower", kind: "atc", text, lang });
  };

  // botões sobre a caixa fumê: ativado = verde-claro cheio c/ texto escuro
  // (legível contra céu claro); desativado = fumê escuro c/ texto claro
  const topBtn = (active: boolean) => `flex min-h-[32px] shrink-0 touch-manipulation items-center gap-1 whitespace-nowrap rounded border px-2 py-1 text-[10px] font-bold tracking-wide transition active:scale-[0.97] ${active ? "border-emerald-500/70 bg-emerald-500/25 text-emerald-300 ring-1 ring-emerald-500/60" : "border-slate-700/70 bg-slate-900/80 text-slate-200 hover:bg-slate-800 hover:text-emerald-200"}`;

  return (
    <div className="fixed inset-0 overflow-hidden bg-slate-950">
      <div ref={containerRef} className="absolute inset-0" />

      {!ready && (
        <div className="absolute inset-0 z-40 flex flex-col items-center justify-center bg-slate-950">
          <div className="radar-loader mb-5 h-16 w-16 rounded-full border-2 border-emerald-500/30" />
          <div className="px-4 text-center font-display text-base font-bold tracking-[0.18em] text-emerald-300 sm:text-xl sm:tracking-[0.3em]">{ap.flag} {ap.icao} — {ap.city.toUpperCase()}</div>
          <div className="mt-1 max-w-[92vw] px-2 text-center text-xs text-slate-500">{spec.name} · pista {config.runway} · {MAP_PROVIDERS.find((p) => p.id === config.mapProvider)?.name}</div>
          <div className="mt-5 h-1.5 w-[min(320px,86vw)] overflow-hidden rounded-full bg-slate-800">
            <div className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-sky-400 transition-all duration-300" style={{ width: `${Math.round(loading.pct * 100)}%` }} />
          </div>
          <div className="mt-2 font-mono text-[11px] text-slate-400">{loading.text}</div>
          <button onClick={onExit} className="mt-6 text-[10px] tracking-widest text-slate-600 hover:text-slate-300">CANCELAR</button>
        </div>
      )}

      {paused && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-slate-950/55 backdrop-blur-[2px]">
          <div className="mx-3 max-w-[94vw] rounded-xl border-2 border-amber-400/70 bg-slate-950/90 px-6 py-8 text-center shadow-2xl sm:px-12">
            <Pause size={40} className="mx-auto text-amber-300" />
            <div className="mt-2 font-display text-2xl font-black tracking-[0.2em] text-amber-300 sm:text-4xl sm:tracking-[0.3em]">PAUSADO</div>
            <div className="mt-1 font-mono text-xs text-slate-400">Simulação congelada · tecla Pause ou botão RETOMAR</div>
          </div>
        </div>
      )}

      {snap && (
        <Cockpit
          key={`cockpit-${windowGen}`}
          snap={snap}
          spec={spec}
          panelHidden={panelHidden}
          hudOn={hudOn}
          gEffects={options.gEffects ?? true}
          showDashboard={options.showDashboard ?? true}
          showWeaponsList={options.showWeaponsList ?? true}
          onToggleLight={(key) => engineRef.current?.toggleLight(key)}
          onToggleSpoiler={() => engineRef.current?.toggleSpoiler()}
          onToggleRudder={() => engineRef.current?.toggleRudderCoupled()}
          onToggleWar={() => engineRef.current?.toggleWar()}
          onRespawn={() => engineRef.current?.respawn()}
        />
      )}

      {/* botão HUD discreto na borda: continua visível com o HUD desligado
          (e com o menu recolhido) p/ religar; só em aeronave com HUD */}
      {ready && spec.gunsight && (
        <button
          // Alterna no pointerup (como as linguetas das gavetas): o
          // clique comum era engolido — trilho de armas dos controles
          // de tela e gavetas da direita (z-30) cobriam esta lingueta
          // (z-20) na mesma borda, e tremida no clique também matava.
          // z-40 fica acima deles e abaixo dos modais; continua visível
          // com o HUD desligado p/ religar.
          onPointerDown={(e) => {
            if (e.button !== 0) return; // botão direito é mouse-controle
            e.stopPropagation();
            hudTabDownRef.current = { x: e.clientX, y: e.clientY };
            try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* mouse sem captura */ }
          }}
          onPointerUp={(e) => {
            const d = hudTabDownRef.current;
            hudTabDownRef.current = null;
            if (!d) return;
            e.stopPropagation();
            if (Math.hypot(e.clientX - d.x, e.clientY - d.y) <= 12) toggleHud();
          }}
          onPointerCancel={() => { hudTabDownRef.current = null; }}
          onClick={(e) => { if (e.detail === 0) toggleHud(); }}
          aria-pressed={hudOn}
          title={hudOn ? "Desligar o HUD (tecla 0) — avisos críticos continuam" : "Ligar o HUD (tecla 0)"}
          className={`absolute right-0 top-[38%] z-40 flex min-h-[44px] touch-manipulation items-center gap-1 rounded-l-md border border-r-0 px-1.5 py-2 font-mono text-[9px] font-black tracking-[0.18em] backdrop-blur-sm transition active:scale-95 ${hudOn ? "border-emerald-500/40 bg-slate-950/45 text-emerald-300/80 hover:text-emerald-200" : "border-slate-600/60 bg-slate-950/70 text-slate-300 hover:text-emerald-200"}`}
          style={{ writingMode: "vertical-rl" }}
        >
          <Crosshair size={11} /> HUD {hudOn ? "ON" : "OFF"} · 0
        </button>
      )}

      {ready && snap?.audioLocked && (
        <button
          onClick={() => engineRef.current?.unlockAudio()}
          title="O navegador bloqueou o som ate uma interacao"
          className="absolute bottom-24 left-1/2 z-30 -translate-x-1/2 rounded-full border border-slate-500/50 bg-slate-950/70 px-3 py-1 font-mono text-[10px] font-bold tracking-wider text-slate-200 backdrop-blur-sm transition hover:text-emerald-200 active:scale-95"
        >
          🔇 CLIQUE OU TECLE PARA ATIVAR O SOM
        </button>
      )}

      {snap?.slew?.on && (
        <div className="absolute left-1/2 top-14 z-30 flex max-w-[94vw] -translate-x-1/2 flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-xl border border-amber-400/70 bg-slate-950/85 px-4 py-2 text-center shadow-2xl backdrop-blur-md">
          <span className="font-display text-[11px] font-black tracking-[0.25em] text-amber-300">🧭 SLEW</span>
          <span className="font-mono text-[11px] text-amber-100">
            {snap.slew.speedKt} kt · {snap.slew.altFt.toLocaleString("pt-BR")} ft · rumo {String(snap.slew.headingDeg).padStart(3, "0")}°
          </span>
          <span className="text-[10px] text-slate-300">Mapa (M) + clique posiciona · PgUp/PgDn sobe/desce · setas deslocam · Q/E rumo</span>
          <button
            onClick={() => engineRef.current?.setSlew(false)}
            className="rounded bg-amber-400 px-2 py-1 text-[10px] font-black tracking-wider text-amber-950 transition hover:bg-amber-300"
          >
            SAIR VOANDO (F9)
          </button>
        </div>
      )}

      {snap?.followed && (
        <AdsbFollowOverlay
          key={`follow-${windowGen}`}
          flight={snap.followed}
          route={routeInfo}
          followMode={snap.followMode}
          onFollowMode={(m) => engineRef.current?.setFollowMode(m)}
          onExit={() => engineRef.current?.setFollowAdsb(null)}
        />
      )}

      {windowsVisible && snap?.followObject && (
        <FollowObjectPanel
          key={`follow-object-${windowGen}-${snap.followObject.kind}-${snap.followObject.id}`}
          info={snap.followObject}
          myCallsign={config.callsign}
          onExit={() => engineRef.current?.clearFollowObject()}
        />
      )}
      {snap?.followObject && (
        <div className="absolute left-1/2 top-14 z-40 flex max-w-[94vw] -translate-x-1/2 items-center gap-2 rounded-lg border border-sky-700/70 bg-slate-950/85 px-2.5 py-1.5 text-[11px] text-sky-100 shadow-[0_6px_30px_rgba(0,0,0,0.45)] backdrop-blur-md">
          <span className="min-w-0 truncate">
            🎥 Seguindo <b>{snap.followObject.name}</b> — controle na sua aeronave ({config.callsign})
          </span>
          <button
            onClick={() => engineRef.current?.clearFollowObject()}
            className="shrink-0 rounded bg-sky-600/80 px-2 py-0.5 text-[10px] font-bold tracking-wider text-white transition hover:bg-sky-500"
          >
            VOLTAR (ESC)
          </button>
        </div>
      )}

      {windowsVisible && (
      <div className={radioOpen ? "" : "hidden"}>
      <RadioPanel
        key={`radio-${windowGen}`}
        messages={msgs} onSend={(c, t) => void sendChat(c, t)} ttsOn={ttsOn} setTtsOn={setTtsOn}
        voice={voice} setVoice={setVoice} onTestVoice={testVoice} online={online} myId={config.playerId} freqs={ap.freqs}
        open={radioOpen} setOpen={setRadioOpen}
        radioMuted={radioMuted} onToggleRadioMute={toggleRadioMute}
        radioStatus={radioStatus}
        onPtt={(o) => { pttOpenRef.current = o; engineRef.current?.pttClick(o); if (!o) drainRadio(); }}
        crashed={snap?.crashed ?? false}
        atcLanguage={normalizeAtcLanguageMode(options.atcLanguage)}
      />
      </div>
      )}

      {windowsVisible && snap && ready && snap.adsb.on && adsbPanelOpen && (
        <LiveTrafficPanel
          key={`adsb-${windowGen}`}
          adsb={snap.adsb}
          onSelect={onSelectFlight}
          onListenAtc={options.liveAtc ? (h) => void onListenAtc(h) : undefined}
          onFollow3d={onFollow3d}
          onTogglePin={(hex, on) => engineRef.current?.setAdsbPinned(hex, on)}
          selectedHex={selectedHex}
          followHex={snap.followHex}
          routeInfo={routeInfo}
        />
      )}

      {windowsVisible && ready && options.liveAtc && atcOpen && atcTarget && (
        <LiveAtcPanel key={`atc-${windowGen}`} target={atcTarget} mixer={getMixer()} onClose={closeAtc} onDeselect={selectedHex ? deselectFlight : undefined} />
      )}

      {windowsVisible && snap && ready && (
        <ClockWeather
          key={`clock-${windowGen}`}
          snap={snap} tz={tzOf(ap)}
          onShift={(h) => engineRef.current?.shiftTime(h)}
          onSync={() => engineRef.current?.syncRealTime()}
          onScale={(n) => engineRef.current?.setTimeScale(n)}
        />
      )}

      <RadarView key={`radar-${windowGen}`} engineRef={engineRef} open={windowsVisible && radarOpen && ready} onClose={() => setRadarOpen(false)} labels={labelsRadar} setLabels={setLabelsRadar} />

      <MapView
        key={`map-${windowGen}`}
        engineRef={engineRef}
        open={windowsVisible && mapOpen && ready}
        onClose={() => setMapOpen(false)}
        labels={labelsMap}
        setLabels={setLabelsMap}
        onSelectFlight={onSelectFlight}
        onFollowObject={(kind, id, name) => engineRef.current?.setFollowObject(kind, id, name)}
        onFollowSelf={() => engineRef.current?.clearFollowObject()}
      />

      {toolbarVisible ? (
      <TopMenuWindow
        key={`top-menu-${windowGen}`}
        open={toolbarOpen}
        shown={toolbarShown}
        autoRetract={toolbarAutoRetract}
        onToggleOpen={toggleToolbarOpen}
        onHoverIn={toolbarHoverIn}
        onHoverOut={toolbarHoverOut}
        badge={(
          <span className="ml-auto whitespace-nowrap rounded bg-slate-800/80 px-1.5 py-0.5 font-display text-[10px] font-bold tracking-widest text-amber-200">
            {config.callsign} · {ap.icao} RWY {config.runway}
          </span>
        )}
      >
        <button onClick={onExit} className={`${topBtn(false)} hover:!border-red-500 hover:!text-red-400`}><LogOut size={12} /> HANGAR</button>
        <button onClick={() => setPanelHidden((v) => !v)} className={topBtn(!panelHidden)} title="Mostrar/ocultar painel (P)">
          {panelHidden ? <PanelBottomOpen size={12} /> : <PanelBottomClose size={12} />} PAINEL (P)
        </button>
        {spec.gunsight && (
          <button onClick={toggleHud} className={topBtn(hudOn)} aria-pressed={hudOn} title="Ligar/desligar a simbologia do HUD (tecla 0) — avisos críticos continuam">
            <Crosshair size={12} /> HUD (0)
          </button>
        )}
        <button onClick={togglePause} className={topBtn(paused)} title="Pausar / retomar a simulação (tecla Pause)">
          {paused ? <Play size={12} /> : <Pause size={12} />} {paused ? "RETOMAR" : "PAUSA"}
        </button>
        <button onClick={toggleMute} className={topBtn(muted)} title="Mutar todos os áudios do simulador (tecla `)">
          {muted ? <VolumeX size={12} /> : <Volume2 size={12} />} {muted ? "MUDO" : "SOM"}
        </button>
        <button onClick={toggleViews} className={topBtn(windowsVisible)} title="Comutar visibilidade das janelas (tecla Delete)">
          {windowsVisible ? <Eye size={12} /> : <EyeOff size={12} />} VIEWS
        </button>
        <button onClick={() => void toggleFullscreen()} className={topBtn(isFullscreen)} title="Alternar tela cheia (Alt+Enter)">
          {isFullscreen ? <Minimize size={12} /> : <Maximize size={12} />} {isFullscreen ? "SAIR DA TELA CHEIA" : "TELA CHEIA"}
        </button>
        <button onClick={resetWindows} className={topBtn(false)} title="Restaurar posições e estado original das janelas (tecla End)">
          <RotateCcw size={12} /> RESET
        </button>
        <button onClick={() => toggleDrawerWindow("radar", radarOpen, setRadarOpen)} className={topBtn(radarOpen)} title="Janela do Radar + Radar Meteorológico (R)"><Radar size={12} /> RADAR (R)</button>
        <button onClick={() => toggleDrawerWindow("map", mapOpen, setMapOpen)} className={topBtn(mapOpen)} title="Janela do Mapa Real: Satélite / Ruas (M)"><MapIcon size={12} /> MAPA (M)</button>
        <button
          onClick={() => {
            if (!snap?.adsb?.on) {
              engineRef.current?.toggleLiveTraffic();
              toggleDrawerWindow("panel:adsb", false, setAdsbPanelOpen);
            } else {
              toggleDrawerWindow("panel:adsb", adsbPanelOpen, setAdsbPanelOpen);
            }
          }}
          className={topBtn(!!snap?.adsb?.on && adsbPanelOpen)}
          title="Tráfego aéreo real via ADS-B, como no FlightRadar24 (U)"
        >
          <SatelliteDish size={12} /> ADS-B (U){snap?.adsb?.on && snap.adsb.status === "live" ? ` · ${snap.adsb.count}` : ""}
        </button>
        {options.liveAtc && (
          <button onClick={() => toggleDrawerWindow("panel:liveatc", atcOpen, setAtcOpen)} className={topBtn(atcOpen)} title="ATC ao vivo do aeroporto (Broadcastify) — Y">
            <Headphones size={12} /> LIVE ATC (Y)
          </button>
        )}
        <button onClick={() => toggleDrawerWindow("panel:radio", radioOpen, setRadioOpen)} className={topBtn(radioOpen)} title="Janela do rádio (J)"><RadioTower size={12} /> RÁDIO (J)</button>
        <button onClick={toggleRadioMute} className={topBtn(radioMuted)} title="Silenciar só o rádio/voz ATC (F7) — motor e ambiente continuam">
          {radioMuted ? <VolumeX size={12} /> : <Volume2 size={12} />} {radioMuted ? "RÁDIO MUDO (F7)" : "RÁDIO SOM (F7)"}
        </button>
        <button onClick={cycleLabels3d} className={topBtn(normalizeLabelMode(options.labels3dMode) !== "off")} title={`Etiquetas no cenário 3D: ${labelModeLabel(normalizeLabelMode(options.labels3dMode))} — T cicla desligadas → ambos → aviões → navios (mapa/radar têm toggles próprios)`}><Tag size={12} /> TAGS{normalizeLabelMode(options.labels3dMode) !== "off" ? `: ${labelModeLabel(normalizeLabelMode(options.labels3dMode))}` : ""} (T)</button>
        <button onClick={() => toggleDrawerWindow("options", optionsOpen, setOptionsOpen)} className={topBtn(optionsOpen)} title="Opções: hora, brilho, barra e controles virtuais">
          <Settings size={12} /> OPÇÕES
        </button>
        <button
          onClick={() => setOptions({ ...options, showVirtualControls: !options.showVirtualControls })}
          className={topBtn(options.showVirtualControls)}
          title="Mostrar/ocultar os controles de tela do celular (manches virtuais) — fica salvo"
          aria-pressed={options.showVirtualControls}
          data-testid="toolbar-virtual-controls-btn"
        >
          <Smartphone size={13} /> CONTROLES DE TELA
        </button>
        <button
          onClick={() => setAuxOpen((v) => !v)}
          className={topBtn(auxOpen)}
          title="Display auxiliar: celular/tablet/outro PC na mesma sessão (radar, mapa, telemetria) — código temporário + sua aprovação"
          aria-pressed={auxOpen}
          data-testid="toolbar-aux-display-btn"
        >
          <Smartphone size={13} /> DISPLAY AUXILIAR
        </button>
        {snap?.mcpControl && snap.mcpControl.mode !== "off" && (
          <>
            <div
              data-testid="mcp-command-indicator"
              title={snap.mcpControl.latched.length
                ? `Canais travados pelo seu input local: ${snap.mcpControl.latched.join(", ")}. F8 libera o MCP.`
                : "Quem está comandando a aeronave agora. Seu input local sempre vence o MCP."}
              className={`flex min-h-[32px] shrink-0 items-center whitespace-nowrap rounded border px-2 py-1 font-display text-[10px] font-bold tracking-widest ${
                snap.mcpControl.mode === "mcp"
                  ? "border-violet-300/50 bg-violet-950/45 text-violet-100"
                  : snap.mcpControl.mode === "paused"
                    ? "border-amber-300/60 bg-amber-950/50 text-amber-100"
                    : "border-emerald-300/50 bg-emerald-950/45 text-emerald-100"
              }`}
            >
              COMANDO: {snap.mcpControl.mode === "mcp" ? "MCP"
                : snap.mcpControl.mode === "paused" ? "VOCÊ · MCP PAUSADO"
                : snap.mcpControl.mode === "shared" ? "VOCÊ + MCP" : "VOCÊ"}
            </div>
            <button
              onClick={() => engineRef.current?.toggleMcpControl()}
              className={topBtn(snap.mcpControl.mode === "paused" || snap.mcpControl.latched.length > 0)}
              title={snap.mcpControl.mode === "mcp"
                ? "Retomar o controle: pausa o controle MCP sem desconectar a telemetria (F8)"
                : "Liberar o MCP: comandos novos voltam a valer (F8)"}
              data-testid="mcp-toggle-control-btn"
            >
              <SatelliteDish size={12} /> {snap.mcpControl.mode === "mcp" ? "RETOMAR CONTROLE (F8)" : "LIBERAR MCP (F8)"}
            </button>
          </>
        )}
        <button onClick={() => setShowHelp((v) => !v)} className={topBtn(showHelp)}><Keyboard size={12} /> AJUDA (H)</button>
      </TopMenuWindow>
      ) : (
        <button
          onClick={toggleToolbar}
          title="Mostrar o menu (tecla \\)"
          aria-label="Mostrar o menu"
          className="absolute left-1/2 top-0 z-50 flex h-[30px] w-[92px] -translate-x-1/2 touch-manipulation items-center justify-center gap-1 rounded-b-lg border border-t-0 border-slate-600/80 bg-slate-900/95 text-slate-200 shadow-[0_6px_24px_rgba(0,0,0,0.5)] backdrop-blur-md transition hover:bg-slate-800 hover:text-emerald-300"
        >
          <EyeOff size={13} />
        </button>
      )}


      {auxOpen && (
        <div className="absolute inset-x-2 top-14 z-40 max-h-[calc(100dvh-72px)] overflow-y-auto overscroll-contain rounded-xl bg-slate-950/95 p-2 shadow-2xl backdrop-blur sm:left-auto sm:right-2 sm:w-[520px] sm:max-w-[94vw]">
          <AuxHostPanel compact onClose={() => setAuxOpen(false)} />
        </div>
      )}

      {windowsVisible && showHelp && (
        <div className="absolute left-1/2 top-14 z-30 flex max-h-[calc(100dvh-72px)] w-[600px] max-w-[94vw] -translate-x-1/2 flex-col overflow-hidden rounded-lg border border-slate-700 bg-slate-950/95 shadow-2xl backdrop-blur">
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 [scrollbar-gutter:stable] sm:px-5 sm:py-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="font-display text-sm font-bold tracking-[0.25em] text-amber-300">CARTÃO DE CONTROLES</h3>
            <button onClick={() => setShowHelp(false)} className="text-slate-500 hover:text-slate-200"><X size={16} /></button>
          </div>
          <div className="grid grid-cols-1 gap-x-6 gap-y-1.5 text-[11px] text-slate-300 sm:grid-cols-2">
            {([
              ["↑ / ↓", "Profundor (como no avião): ↓ sobe · ↑ desce"], ["← / →", "Rolar esquerda / direita"],
              ["Q / E · < / >", "Leme independente (guinada)"], ["* (asterisco)", "Declarar guerra / cessar-fogo — em paz os SAMs não atiram"],
              ["TAB", "Leme + ailerons: acoplados vs. separados"],
              ["SHIFT / CTRL", "Potência + / −"], ["F2 ou Ç", "Partida / corte do motor (spool gradual)"], ["G / F / B", "Trem · Flaps · Freio estacionário"],
              ["C", "Câmera: perseguição · cabine · torre · órbita · passagem (flyby: tempo nas Opções, vê vir e espera ir igual)"], ["Mouse + Roda (ext.)", "Arrastar gira câmera 360° · roda = zoom · 2× clique centraliza"],
              ["1 · 2 · 3 · 4", "Canhão · Bomba · Míssil IR · Míssil rádio"], ["ESPAÇO", "Disparar arma selecionada"],
              ["5 · 6 · 7 · 8", "Luzes: NAV · BEACON · STROBE · POUSO/TÁXI"], ["/ ou 9 · N", "SPOILER (mata sustentação) · FREIO AERODINÂMICO (arrasto forte)"],
              ["P", "Mostrar / ocultar painel"], ["R", "Janela do Radar (+ camada meteorológica WX)"],
              ["M", "Janela do Mapa Real (Satélite / Ruas + zoom + ADS-B)"], ["T", "Etiquetas no cenário 3D: cicla desligadas → ambos → aviões → navios (padrão desligadas; mapa/radar têm toggles próprios)"],
              ["L", "Luz do cockpit (interna)"], ["F3 / F4", "QNH do altímetro −/+ 1 hPa (Shift = ±10)"],
              ["[ / ]", "Alcance do radar"], ["V (segurar) / Enter", "Falar no rádio (voz pt-BR) / Chat (Enter envia e fecha; vazio fecha)"],
              ["J / Y / U", "Janela do rádio / Live ATC (se ligado nas Opções) / Tráfego ADS-B"], ["Botão direito / O", "Alterna mouse-controle ⇄ mouse normal em qualquer lugar da tela de voo (zero do manche onde o cursor está; nos destroços o botão direito é pan da câmera)"], ["0", "Liga/desliga o HUD (simbologia verde; avisos críticos, painel e armamento continuam) — botão HUD na borda direita também"], ["W / S / A / D (cabine)", "Cabeça do piloto: W olhar p/ cima · S chegar a cabeça p/ frente (aproximar do painel) · A/D olhar p/ esquerda/direita (combináveis; soltar volta)"], ["I", "Inverter profundor"], ["Insert / Home", "TRIM de arfagem: Insert cabra · Home pica (PgUp/PgDn idem; segurar ajusta, Shift+Insert/Home zera) — mãos fora o FBW segura a trajetória compensada"],
              ["Z / X (segurar)", "Flares (engana IR) / Chaff (engana radar)"], ["; (segurar) · Backspace", "Freio progressivo: segurar aperta, soltar alivia · Backspace freio total"],
              ["ENTER", "Renascer após queda"], ["F6", "Anti-gelo (bordos aquecidos: corta formação de gelo e derrete o acumulado)"], ["H", "Esta ajuda"],
              ["Clique num voo", "ADS-B: escolher Acompanhar 3D (ESC sai) ou Ouvir ATC (se ligado nas Opções)"],
              ["Clique no mapa", "Navio/avião/NPC/jogador/aeroporto: a câmera segue o objeto (fichinha ao vivo; controle continua na sua aeronave); clicar na sua aeronave ou ESC volta"],
              ["Pause", "Pausar / retomar a simulação"],
              ["Head tracking", "Opções → Head tracking no cockpit: câmera frontal local (sem identificar, gravar ou enviar imagem), calibração pelo botão CENTRAR; virar a cabeça olha p/ lados/cima/baixo e chegar p/ frente aproxima do painel/vidro, só na vista cockpit"],
              ["F9 · SLEW", "Modo SLEW: posicionar a aeronave onde quiser — abra o mapa (M), clique na posição, ajuste velocidade/altitude/rumo (controles só aparecem com o slew ativado); PgUp/PgDn sobe/desce, setas deslocam, Q/E gira o rumo, Shift rápido; F9 de novo sai voando nesse estado"],
              ["F8", "MCP: retomar o controle (pausa o MCP, telemetria continua) / liberar o MCP — seu input local sempre vence o MCP na hora"],
              ["` (backquote)", "Mutar todos os áudios do simulador"],
              ["F7", "Silenciar SÓ o rádio/voz ATC (motor e ambiente continuam)"],
              ["Gavetinhas", "Arraste qualquer painel até a borda esquerda/direita: encaixa como gaveta com linguetinha; aperte a lingueta p/ deslizar, arraste p/ longe da borda p/ destacar/flutuar"],
              ["Alt+Enter", "Alternar TELA CHEIA (F11 do navegador também funciona)"],
              ["Delete", "VIEWS — comuta a visibilidade das janelas"],
              ["\\ / | (contrabarra)", "Comuta a barra de botões superior"],
              ["End", "RESET — restaura posições e estado original das janelas"],
            ] as const).map(([k, d]) => (
              <div key={k} className="flex items-center justify-between gap-2 border-b border-slate-800/60 pb-1">
                <kbd className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">{k}</kbd>
                <span className="text-right text-slate-400">{d}</span>
              </div>
            ))}
          </div>
          <p className="mt-3 text-[10px] leading-4 text-slate-500">
            ✈ <b className="text-slate-300">Decolagem:</b> chame o Solo (táxi) e a Torre (decolagem), solte o freio (B), flaps 15° (F), potência máxima (SHIFT) e cabre (↓) a ~{Math.round(spec.stallSpeed * 1.94 * 1.25)} kt.
            🎯 <b className="text-slate-300">Alvos hostis</b> a ~7 km à direita do eixo da pista. Tudo é destrutível — prédios, tanques, aeronaves e a própria torre (fogo amigo tira pontos!).
            🔧 Pare no pátio com freio aplicado para reabastecer, rearmar e reparar.
          </p>
          </div>
        </div>
      )}
      <HeadTrackingController
        settings={sanitizeHeadTrackingSettings({
          enabled: options.headTracking ?? false,
          sensitivity: options.headTrackingSensitivity,
          smoothing: options.headTrackingSmoothing,
          invertX: options.headTrackingInvertX,
          invertY: options.headTrackingInvertY,
          yawLimitDeg: options.headTrackingYawLimitDeg,
          pitchLimitDeg: options.headTrackingPitchLimitDeg,
          zoom: options.headTrackingZoom,
        })}
        armed={headTrackingArmed}
        calibrateNonce={headTrackingCalibrateNonce}
        onPose={(target) => engineRef.current?.setHeadTrackingPose(target)}
        onStatus={setHeadTrackingStatus}
      />
      <OptionsPanel
        open={optionsOpen}
        onClose={() => setOptionsOpen(false)}
        snap={snap}
        glare={glare}
        setGlare={setGlare}
        options={options}
        setOptions={setOptions}
        onShift={(h) => engineRef.current?.shiftTime(h)}
        onWeatherLocal={(choice) => engineRef.current?.setWeatherLocal(choice)}
        onClearFailures={() => engineRef.current?.clearFailuresLocal()}
        onSync={() => engineRef.current?.syncRealTime()}
        onScale={(n) => engineRef.current?.setTimeScale(n)}
        headTrackingStatus={headTrackingStatus}
        onHeadTrackingArm={() => setHeadTrackingArmed(true)}
        onHeadTrackingCalibrate={() => {
          setHeadTrackingArmed(true);
          setHeadTrackingCalibrateNonce((n) => n + 1);
        }}
      />

      {ready && !optionsOpen && (
        <VirtualControls
          engineRef={engineRef}
          snap={snap}
          spec={spec}
          settings={{ show: options.showVirtualControls, invertSides: options.invertHands, mode: options.controlMode }}
          paused={paused}
          resetGen={windowGen}
          onPause={togglePause}
          onCamera={() => engineRef.current?.cycleCamera?.()}
        />
      )}
    </div>
  );
}

// ============================= TELA CHEIA AUTOMÁTICA =============================
/**
 * Entra em tela cheia no primeiro gesto do usuário, em qualquer tela (hangar ou voo).
 * Os navegadores exigem um gesto (clique/toque/tecla) para `requestFullscreen()`,
 * portanto não é possível forçar durante o carregamento da página.
 */
function AutoFullscreen({ enabled }: { enabled: boolean }) {
  const done = useRef(false);
  const enter = useCallback(() => {
    if (done.current) return;
    if (document.fullscreenElement) {
      done.current = true;
      return;
    }
    done.current = true;
    void document.documentElement.requestFullscreen().catch(() => {
      done.current = false; // permite nova tentativa no próximo gesto
    });
  }, []);

  useEffect(() => {
    if (!enabled) return; // preferência desligada: não interfere em nada
    if (document.fullscreenElement) done.current = true;
    const opts = { capture: true, passive: true } as AddEventListenerOptions;
    // se o usuário sai da tela cheia (Esc/F11), a flag é liberada para que o
    // próximo gesto retorne a ela — mas sem reentrar imediatamente na saída.
    const onExit = () => { done.current = true; window.setTimeout(() => { done.current = false; }, 400); };
    const onChange = () => { if (!document.fullscreenElement) onExit(); };
    document.addEventListener("fullscreenchange", onChange);
    window.addEventListener("pointerdown", enter, opts);
    window.addEventListener("keydown", enter, { capture: true });
    window.addEventListener("touchstart", enter, opts);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      window.removeEventListener("pointerdown", enter, { capture: true });
      window.removeEventListener("keydown", enter, { capture: true });
      window.removeEventListener("touchstart", enter, { capture: true });
    };
  }, [enter, enabled]);

  return null;
}

// ============================= RAIZ =============================
export default function Page() {
  const [config, setConfig] = useState<FlightConfig | null>(null);
  const [fsEnabled, setFsEnabled] = useState(true);

  // Alt+Enter / F11 funcionam em qualquer tela (hangar ou simulação)
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Enter" && e.altKey) {
        e.preventDefault();
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen().catch(() => undefined);
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  useEffect(() => {
    try {
      const p = JSON.parse(localStorage.getItem("sbvs-prefs") ?? "null");
      // padrão: ligado
      setFsEnabled(p && typeof p.startFullscreen === "boolean" ? p.startFullscreen : true);
    } catch {
      setFsEnabled(true);
    }
  }, [config]);
  return (
    <>
      {/* rede de segurança DENTRO da simulação (ex.: voltar de Esc/F11); o hangar nunca é forçado */}
      {config && <AutoFullscreen enabled={fsEnabled} />}
      {config ? <SimView config={config} onExit={() => setConfig(null)} /> : <Hangar onStart={setConfig} />}
    </>
  );
}