"use client";
/**
 * LABORATÓRIO DE ANIMAÇÕES (PRD 02)
 * A. Animações incorporadas (AnimationMixer/AnimationClip): lista, reproduzir,
 *    pausar, reiniciar, velocidade, loop, seleção.
 * B. Articulações procedurais: objeto, pai, pivô (auto/manual + centro visível),
 *    eixo, sentido, neutro, mín/máx, atuação, ganho, escala, slider, posições
 *    predefinidas, testes individuais/combinados, presets e persistência.
 * C. Modo SIMPLES (calibração por poses): a pose em que o modelo abre é o
 *    REPOUSO; girar a peça e marcar o ACIONADO (vocabulário genérico,
 *    qualquer veículo); neutro/mín/máx/
 *    ganho/invertido são calculados por poseCalibration.ts. O modo
 *    CLÁSSICO mantém os campos numéricos de sempre, intactos.
 * Nenhuma física nova: apenas calibração visual, usando o MESMO
 * `ArticulationEngine` consumido pela camada visual da simulação.
 */
import { useEffect, useMemo, useState, type DragEvent as ReactDragEvent, type ReactNode } from "react";
import FilterableSelect from "./FilterableSelect";
import type * as THREE from "three";
import {
  Play, Square, Pause, RotateCcw, Repeat, Plus, Trash2, SlidersHorizontal,
  Save, CirclePlay, LocateFixed, ChevronDown, ChevronRight, Wand2, Cpu, Layers3, Gauge, GripVertical,
} from "lucide-react";
import {
  LAB_GROUPS, STATE_CHANNELS, TEST_COMMANDS, presetArticulations, suggestArticulations,
  articulationRange, travelToCmd, moveArticulation, applyTreeCourse,
  type ArticulationDef, type ArticulationEngine, type LabChannel, type LabConfig, type VehicleType,
} from "@/lib/aircraft/articulation";
import {
  REST_LABEL, ACTION_LABEL, calibrationFromPoses, calibrationFromRest,
  posesFromDef, cmdStart, cmdEnd, isBipolar,
} from "@/lib/aircraft/poseCalibration";
import { SIM_METRICS, metricDef, type MetricBindingSpec } from "@/lib/aircraft/metricBinding";
import {
  flattenTree, moveTreeItemBy, removeTreeItem, subtreeIds, treeRootId, type DropZone,
} from "@/lib/aircraft/elementTree";

interface Props {
  lab: ArticulationDef[];
  onChange: (defs: ArticulationDef[]) => void;
  getArt: () => ArticulationEngine | null;
  clips: { name: string; duration: number }[];
  clipIdx: number;
  onSelectClip: (i: number) => void;
  onStopClip: () => void;
  clipPaused: boolean;
  setClipPaused: (v: boolean) => void;
  clipLoop: boolean;
  setClipLoop: (v: boolean) => void;
  speed: number;
  setSpeed: (v: number) => void;
  nodes: { uuid: string; name: string; kind: string; parent: string }[];
  showPivots: boolean;
  setShowPivots: (v: boolean) => void;
  preset: LabConfig["preset"];
  setPreset: (p: LabConfig["preset"]) => void;
  /** tipo de veículo (generalismo); ausente = aeronave */
  vehicleType?: VehicleType;
  setVehicleType?: (v: VehicleType) => void;
  getModel: () => THREE.Object3D | null;
  onSave: (useInSim: boolean) => void;
  onMessage: (s: string) => void;
  /** articulação clicada no cenário 3D: expandir e rolar até o quadrinho dela */
  focusArt?: { id: string; nonce: number } | null;
}

const fmt = (n: number, d = 0) => n.toLocaleString("pt-BR", { maximumFractionDigits: d });
const CH_LABEL: Record<LabChannel, string> = {
  aileron: "Aileron", elevator: "Profundor", rudder: "Leme", flaps: "Flaps", spoiler: "Spoiler",
  gear: "Trem (geral/portas)", gearNose: "Trem bequilha", gearLeft: "Trem principal esq.", gearRight: "Trem principal dir.", throttle: "Potência", afterburner: "Pós-combustão", propeller: "Motor/Hélice",
  reverser: "Reverso", canopy: "Canopy", doors: "Portas", brake: "Freio", custom: "Independente",
  steering: "Direção", wheel: "Roda (giro)", hood: "Capô",
};

const inputCls = "w-full rounded border border-slate-700 bg-slate-950 px-1.5 py-1 font-mono text-[10px] text-slate-200 outline-none focus:border-emerald-500";
const numCls = `${inputCls} text-right`;
const btn = "flex items-center justify-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-[9px] font-bold tracking-wide text-slate-300 transition hover:border-emerald-500 hover:text-emerald-300";
const activeBtn = "border-emerald-400/70 bg-emerald-500/15 text-emerald-200";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-0.5 block text-[8px] font-bold tracking-wider text-slate-500">{label}</span>
      {children}
    </label>
  );
}

/** estado de uma calibração por poses em andamento (por articulação) */
interface CalibState {
  /** def original, restaurada no cancelar e fonte de slew/faixa no aplicar */
  backup: ArticulationDef;
  /** ângulo atual do slider, graus relativos à pose autorada do modelo */
  angleDeg: number;
  startDeg: number | null;
  endDeg: number | null;
  /** REPOUSO (0°) corresponde ao comando inicial ou ao final */
  restPose: "start" | "end" | null;
}

export default function AnimationLab(p: Props) {
  const [openIds, setOpenIds] = useState<Set<string>>(new Set());
  const [manualVals, setManualVals] = useState<Record<string, number>>({});
  const [stickVals, setStickVals] = useState<Record<string, { pitch: number; roll: number }>>({});
  // prévia do curso do acionamento (keyframes): arrastar move TODOS os
  // elementos do canal juntos, cada um só dentro da sua faixa
  const [courseChannel, setCourseChannel] = useState<LabChannel>("gear");
  const [courseT, setCourseT] = useState<number | null>(null);
  const [testKey, setTestKey] = useState<string | null>(null);
  const [showGuide, setShowGuide] = useState(false);
  // SIMPLES = calibração por poses; CLÁSSICO = campos numéricos de sempre
  const [labMode, setLabMode] = useState<"simples" | "classico">(() => {
    try { return localStorage.getItem("sbvs-lab-mode") === "classico" ? "classico" : "simples"; }
    catch { return "simples"; }
  });
  const [calibs, setCalibs] = useState<Record<string, CalibState>>({});
  useEffect(() => {
    try { localStorage.setItem("sbvs-lab-mode", labMode); } catch { /* sem storage */ }
  }, [labMode]);

  // clique na peça no cenário: expande o quadrinho da articulação e rola até ele
  useEffect(() => {
    if (!p.focusArt) return;
    const { id } = p.focusArt;
    setOpenIds((s) => new Set(s).add(id));
    const t = window.setTimeout(() => {
      document.getElementById(`insp-art-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 120);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.focusArt?.id, p.focusArt?.nonce]);

  const flatNodes = useMemo(() => p.nodes, [p.nodes]);
  // árvore de elementos: arrastar pelo handlezinho reordena; soltar SOBRE
  // outro agrupa (mesmo movimento, curso 0–100% dividido pela árvore)
  const [dragArtId, setDragArtId] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<{ id: string; zone: DropZone } | null>(null);
  const [collapsedTree, setCollapsedTree] = useState<Set<string>>(new Set());
  const patch = (id: string, o: Partial<ArticulationDef>) => {
    // trocar o canal de um elemento da árvore troca o movimento inteiro
    const channel = o.channel;
    if (channel) {
      const root = treeRootId(p.lab, id);
      const members = new Set(subtreeIds(p.lab, root));
      if (members.size > 1) {
        p.onChange(applyTreeCourse(
          p.lab.map((d) => (d.id === root ? { ...d, channel } : d)), root));
        return;
      }
    }
    p.onChange(p.lab.map((d) => (d.id === id ? { ...d, ...o } : d)));
  };
  const remove = (id: string) => {
    // filhos são promovidos ao pai; a árvore que ficou redistribui o curso
    const root = treeRootId(p.lab, id);
    let next = removeTreeItem(p.lab, id);
    if (root !== id && next.some((d) => d.id === root)) next = applyTreeCourse(next, root);
    p.onChange(next);
  };
  const dropZoneOf = (e: ReactDragEvent<HTMLDivElement>): DropZone => {
    const r = e.currentTarget.getBoundingClientRect();
    const y = r.height > 0 ? (e.clientY - r.top) / r.height : 0.5;
    return y < 0.25 ? "before" : y > 0.75 ? "after" : "inside";
  };
  const dropArt = (targetId: string, zone: DropZone) => {
    const dragId = dragArtId;
    setDragArtId(null);
    setDropHint(null);
    if (!dragId || dragId === targetId) return;
    const drag = p.lab.find((d) => d.id === dragId);
    const target = p.lab.find((d) => d.id === targetId);
    p.onChange(moveArticulation(p.lab, dragId, targetId, zone));
    if (drag && target) {
      p.onMessage(zone === "inside"
        ? `${drag.label} agrupado na árvore de ${target.label}: mesmo movimento (${CH_LABEL[target.channel]}), curso 0–100% dividido entre os elementos da árvore na ordem dela. Salve a sessão/catálogo para valer no voo; entrou no histórico.`
        : `${drag.label} reordenado ${zone === "before" ? "antes de" : "depois de"} ${target.label}. A ordem fica salva na sessão/catálogo e no histórico.`);
    }
  };
  const dropArtUngroup = (d: ArticulationDef) => {
    if (!d.parentId) return;
    p.onChange(moveArticulation(p.lab, d.id, d.parentId, "after"));
    p.onMessage(`${d.label} saiu do grupo. A árvore que ficou redistribuiu o curso 0–100%; ${d.label} voltou ao curso inteiro.`);
  };
  const moveArtByKey = (id: string, dir: -1 | 1) => {
    const root = treeRootId(p.lab, id);
    let next = moveTreeItemBy(p.lab, id, dir);
    if (subtreeIds(next, root).length > 1) next = applyTreeCourse(next, root);
    p.onChange(next);
  };
  const addCustom = () => {
    const d: ArticulationDef = {
      id: `art-manual-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, label: "Nova articulação", channel: "custom",
      object: flatNodes[1]?.uuid ?? "", objectName: flatNodes[1]?.name ?? "",
      axis: [1, 0, 0], reverse: false, neutral: 0, min: -25, max: 25, slew: 8, gain: 25,
      pivot: null, autoPivot: true, enabled: true, manual: null, confidence: 0, source: "manual",
    };
    p.onChange([...p.lab, d]);
    setOpenIds((s) => new Set(s).add(d.id));
  };

  const vehicleType: VehicleType = p.vehicleType ?? "aircraft";
  const applyPreset = (key: "fighter" | "airliner" | "propeller" | "car" | "generic") => {
    const model = p.getModel();
    if (!model) return p.onMessage("Carregue um modelo antes de aplicar o preset.");
    p.onChange(presetArticulations(model, key));
    p.setPreset(key);
    const names = { fighter: "jato militar", airliner: "jato civil", propeller: "hélice", car: "carro", generic: "genérico" } as const;
    p.onMessage(`Preset ${names[key]} aplicado — revise cada articulação.`);
  };
  const autoDetect = () => {
    const model = p.getModel();
    if (!model) return p.onMessage("Carregue um modelo antes da detecção.");
    const found = suggestArticulations(model);
    p.onChange(found.length ? found : presetArticulations(model, "propeller"));
    p.setPreset("none");
    p.onMessage(`${found.length} articulações sugeridas por nome de nó — confira eixos e sentidos.`);
  };
  const setManual = (d: ArticulationDef, v: number) => {
    setManualVals((s) => ({ ...s, [d.id]: v }));
    p.getArt()?.setManual(d.id, v);
  };
  const clearManual = (d: ArticulationDef) => {
    setManualVals((s) => {
      const n = { ...s };
      delete n[d.id];
      return n;
    });
    p.getArt()?.setManual(d.id, null);
  };

  const setCourse = (channel: LabChannel, t: number) => {
    setCourseChannel(channel);
    setCourseT(t);
    const cmd = travelToCmd(channel, t);
    for (const d of p.lab) {
      if (d.channel !== channel) continue;
      setManualVals((s) => ({ ...s, [d.id]: cmd }));
      p.getArt()?.setManual(d.id, cmd);
    }
  };
  const clearCourse = () => {
    setCourseT(null);
    for (const d of p.lab) if (d.channel === courseChannel) clearManual(d);
  };

  // ---------------- calibração por poses (modo simples) ----------------
  // Durante a calibração a def vira uma "sonda" (neutro 0, ganho 180,
  // mín -180, máx 180, faixa inteira, slew instantâneo): assim o slider
  // manual -1..1 gira a peça de -180° a +180° relativos à pose autorada,
  // sem o clamp/ganho da config atual impedir alcançar a pose. A def
  // original fica em backup e volta no cancelar; no aplicar, só
  // neutro/mín/máx/ganho/invertido mudam (slew e faixa são preservados).
  const startCalib = (d: ArticulationDef) => {
    setCalibs((s) => ({ ...s, [d.id]: { backup: d, angleDeg: 0, startDeg: null, endDeg: null, restPose: null } }));
    patch(d.id, { neutral: 0, min: -180, max: 180, gain: 180, reverse: false, slew: 0, rangeStart: 0, rangeEnd: 1, keyframes: undefined });
    setManual(d, 0);
  };
  const moveCalib = (d: ArticulationDef, deg: number) => {
    setCalibs((s) => (s[d.id] ? { ...s, [d.id]: { ...s[d.id], angleDeg: deg } } : s));
    setManual(d, deg / 180);
  };
  const markRestPose = (d: ArticulationDef, which: "start" | "end") => {
    // a pose autorada do modelo é 0° por definição: marcar sem girar
    setCalibs((s) => (s[d.id]
      ? { ...s, [d.id]: { ...s[d.id], restPose: which, ...(which === "start" ? { startDeg: 0 } : { endDeg: 0 }) } }
      : s));
  };
  const markPose = (d: ArticulationDef, which: "start" | "end") => {
    setCalibs((s) => (s[d.id]
      ? { ...s, [d.id]: { ...s[d.id], ...(which === "start" ? { startDeg: s[d.id].angleDeg } : { endDeg: s[d.id].angleDeg }) } }
      : s));
  };
  const endCalib = (d: ArticulationDef, apply: boolean) => {
    const c = calibs[d.id];
    if (!c) return;
    if (apply && c.startDeg !== null && c.endDeg !== null) {
      patch(d.id, {
        ...(isBipolar(d.channel) || !c.restPose
          ? calibrationFromPoses(d.channel, c.startDeg, c.endDeg)
          : calibrationFromRest(d.channel, c.restPose, c.restPose === "start" ? c.endDeg : c.startDeg)),
        slew: c.backup.slew, rangeStart: c.backup.rangeStart, rangeEnd: c.backup.rangeEnd, keyframes: c.backup.keyframes,
      });
      p.onMessage(isBipolar(d.channel)
        ? `${d.label}: calibrado por poses (${REST_LABEL} no centro · ${ACTION_LABEL} − ${fmt(c.startDeg)}° · ${ACTION_LABEL} + ${fmt(c.endDeg)}°). Confira com as prévias e salve a sessão.`
        : `${d.label}: calibrado por poses (${REST_LABEL} 0° · ${ACTION_LABEL} ${fmt(c.restPose === "start" ? c.endDeg : c.startDeg)}°). Confira com as prévias e salve a sessão.`);
    } else {
      patch(d.id, {
        neutral: c.backup.neutral, min: c.backup.min, max: c.backup.max,
        gain: c.backup.gain, reverse: c.backup.reverse, slew: c.backup.slew,
        rangeStart: c.backup.rangeStart, rangeEnd: c.backup.rangeEnd, keyframes: c.backup.keyframes,
      });
    }
    clearManual(d);
    setCalibs((s) => { const n = { ...s }; delete n[d.id]; return n; });
  };
  const switchMode = (m: "simples" | "classico") => {
    // trocar de modo no meio de calibrações cancela e restaura as defs
    // (um único onChange: patch em loop sobrescreveria as restaurações)
    if (Object.keys(calibs).length) {
      p.onChange(p.lab.map((d) => {
        const c = calibs[d.id];
        if (!c) return d;
        clearManual(d);
        return {
          ...d, neutral: c.backup.neutral, min: c.backup.min, max: c.backup.max,
          gain: c.backup.gain, reverse: c.backup.reverse, slew: c.backup.slew,
          rangeStart: c.backup.rangeStart, rangeEnd: c.backup.rangeEnd, keyframes: c.backup.keyframes,
        };
      }));
      setCalibs({});
    }
    setLabMode(m);
  };

  const runTest = (cmd: (typeof TEST_COMMANDS)[number]) => {
    const art = p.getArt();
    if (!art) return p.onMessage("Carregue um modelo e configure as articulações.");
    p.getArt()?.clearManuals();
    setManualVals({});
    if (testKey === cmd.key) {
      art.stopSequence();
      setTestKey(null);
      return;
    }
    art.playSequence(cmd.channels, cmd.key === "combo" ? 7 : 4.5, cmd.key === "combo");
    setTestKey(cmd.key);
    window.setTimeout(() => setTestKey((k) => (k === cmd.key ? null : k)), (cmd.key === "combo" ? 7 : 4.5) * 1000 + 80);
  };

  const togg = (id: string) =>
    setOpenIds((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  // ---------------- painel do modo simples (calibração por poses) ----------------
  // Vocabulário genérico (generalismo): REPOUSO = pose padrão do modelo, a
  // que aparece quando abre (0°); ACIONADO = posição até onde a peça se move.
  const renderSimple = (d: ArticulationDef) => {
    const c = calibs[d.id];
    const manual = manualVals[d.id];
    const bipolar = isBipolar(d.channel);
    if (d.translate || d.channel === "propeller" || d.channel === "wheel") {
      return (
        <div className="rounded border border-slate-800 bg-slate-950/60 p-2 text-[9px] leading-4 text-slate-500">
          {d.translate
            ? "Esta articulação usa translação linear — calibre no modo CLÁSSICO."
            : "Gira continuamente — não tem pose de repouso/acionado; use o modo CLÁSSICO."}
        </div>
      );
    }
    if (!c) {
      const [a, b] = posesFromDef(d);
      // qual extremo é o repouso (0°), se algum for
      const restAt = a === 0 ? "start" : b === 0 ? "end" : null;
      const labelFor = (which: "start" | "end") =>
        bipolar ? `${ACTION_LABEL} ${which === "start" ? "−" : "+"}`
        : restAt === which ? REST_LABEL : restAt ? ACTION_LABEL : which === "start" ? "COMANDO INICIAL" : "COMANDO FINAL";
      return (
        <div className="space-y-1.5 rounded border border-emerald-800/50 bg-slate-950/60 p-2">
          <div className="flex items-center justify-between font-mono text-[9px]">
            <span className="text-emerald-300">POSES ATUAIS</span>
            <span className="text-slate-400">{labelFor("start")} {fmt(a)}° · {labelFor("end")} {fmt(b)}°</span>
          </div>
          <div className="grid grid-cols-2 gap-1">
            <button onClick={() => setManual(d, cmdStart(d.channel))} className={btn}>PRÉVIA: {labelFor("start")}</button>
            <button onClick={() => setManual(d, cmdEnd(d.channel))} className={btn}>PRÉVIA: {labelFor("end")}</button>
          </div>
          {manual !== undefined && (
            <button onClick={() => clearManual(d)} className={`${btn} w-full`}>VOLTAR AO COMANDO</button>
          )}
          <button onClick={() => startCalib(d)} className={`${btn} ${activeBtn} w-full`}>
            CALIBRAR POR POSES
          </button>
          <p className="text-[8px] leading-3 text-slate-600">
            {REST_LABEL} é a pose em que o modelo abre ({REST_LABEL} = 0°); {ACTION_LABEL} é até onde a peça se move.
          </p>
        </div>
      );
    }
    const bothMarked = c.startDeg !== null && c.endDeg !== null;
    const samePose = bothMarked && c.startDeg === c.endDeg;
    const actionDeg = c.restPose === "start" ? c.endDeg : c.restPose === "end" ? c.startDeg : null;
    return (
      <div className="space-y-2 rounded border border-amber-500/50 bg-amber-500/5 p-2">
        {bipolar ? (
          <p className="text-[9px] leading-4 text-amber-200">
            1 · A POSE ATUAL DO MODELO É O {REST_LABEL} (centro, sem girar). Gire para cada lado e marque os dois {ACTION_LABEL}S.
          </p>
        ) : (
          <div>
            <div className="mb-1 text-[9px] font-bold tracking-wide text-amber-200">
              1 · A POSE ATUAL DO MODELO É O {REST_LABEL}. ELA CORRESPONDE AO COMANDO:
            </div>
            <div className="grid grid-cols-2 gap-1">
              <button onClick={() => markRestPose(d, "start")} className={`${btn} ${c.restPose === "start" ? activeBtn : ""}`}>{REST_LABEL} = INICIAL</button>
              <button onClick={() => markRestPose(d, "end")} className={`${btn} ${c.restPose === "end" ? activeBtn : ""}`}>{REST_LABEL} = FINAL</button>
            </div>
            <p className="mt-1 text-[8px] leading-3 text-slate-500">
              Ex.: trem que nasce baixado e abre baixado no simulador → {REST_LABEL} = FINAL. Porta que abre fechada → {REST_LABEL} = INICIAL.
            </p>
          </div>
        )}
        <div>
          <div className="mb-1 flex items-center justify-between font-mono text-[9px]">
            <span className="font-bold tracking-wide text-amber-200">2 · GIRE A PEÇA ATÉ O {ACTION_LABEL}</span>
            <span className="text-amber-300">{fmt(c.angleDeg)}°</span>
          </div>
          <input type="range" min={-180} max={180} step={1} value={c.angleDeg}
            onChange={(e) => moveCalib(d, Number(e.target.value))}
            className="w-full accent-amber-400" aria-label={`Girar ${d.label} em graus`} />
          {bipolar ? (
            <div className="grid grid-cols-2 gap-1">
              <button onClick={() => markPose(d, "start")} className={`${btn} ${c.startDeg !== null ? activeBtn : ""}`}>
                MARCAR COMO {ACTION_LABEL} −{c.startDeg !== null ? ` (${fmt(c.startDeg)}°)` : ""}
              </button>
              <button onClick={() => markPose(d, "end")} className={`${btn} ${c.endDeg !== null ? activeBtn : ""}`}>
                MARCAR COMO {ACTION_LABEL} +{c.endDeg !== null ? ` (${fmt(c.endDeg)}°)` : ""}
              </button>
            </div>
          ) : (
            <button disabled={!c.restPose}
              onClick={() => c.restPose && markPose(d, c.restPose === "start" ? "end" : "start")}
              className={`${btn} w-full ${actionDeg !== null ? activeBtn : ""} ${!c.restPose ? "opacity-40" : ""}`}>
              MARCAR COMO {ACTION_LABEL}{actionDeg !== null ? ` (${fmt(actionDeg)}°)` : ""}
            </button>
          )}
        </div>
        {bothMarked && (
          <div className="grid grid-cols-2 gap-1">
            <button onClick={() => moveCalib(d, bipolar ? (c.startDeg ?? 0) : 0)} className={btn}>PRÉVIA: {bipolar ? `${ACTION_LABEL} −` : REST_LABEL}</button>
            <button onClick={() => moveCalib(d, bipolar ? (c.endDeg ?? 0) : (actionDeg ?? 0))} className={btn}>PRÉVIA: {bipolar ? `${ACTION_LABEL} +` : ACTION_LABEL}</button>
          </div>
        )}
        {samePose && (
          <p className="text-[8px] leading-3 text-red-300">
            As duas poses estão no mesmo ângulo — gire a peça e marque a outra pose.
          </p>
        )}
        <div className="grid grid-cols-2 gap-1">
          <button onClick={() => endCalib(d, true)} disabled={!bothMarked || samePose}
            className={`${btn} ${bothMarked && !samePose ? activeBtn : "opacity-40"}`}>
            APLICAR CALIBRAÇÃO
          </button>
          <button onClick={() => endCalib(d, false)} className={btn}>CANCELAR</button>
        </div>
        <p className="text-[8px] leading-3 text-slate-500">
          Não salve a sessão durante a calibração. Ao aplicar, neutro/mín/máx/ganho/invertido
          são calculados das poses; faixa de keyframes e atuação são preservadas.
        </p>
      </div>
    );
  };

  // --------------------------- seção A: clips ---------------------------
  const clipSection = (
    <section className="rounded-lg border border-slate-800 bg-slate-900/40 p-2.5">
      <div className="mb-2 flex items-center gap-1.5 text-[10px] font-bold tracking-widest text-sky-300">
        <Cpu size={12} /> A · ANIMAÇÕES INCORPORADAS
        <span className="ml-auto font-mono text-[9px] text-slate-500">{p.clips.length} clip(s)</span>
      </div>
      {p.clips.length === 0 ? (
        <div className="rounded border border-slate-800 bg-slate-950/50 p-2 text-[9px] leading-4 text-slate-500">
          Este GLB não traz AnimationClips. Use as <b className="text-emerald-300">articulações procedurais</b> abaixo — funcionam sem animações originais.
        </div>
      ) : (
        <>
          <div className="space-y-1">
            {p.clips.map((c, i) => (
              <button key={i} onClick={() => p.onSelectClip(i)}
                className={`flex w-full items-center justify-between rounded border px-2 py-1.5 text-left font-mono text-[10px] ${p.clipIdx === i ? "border-emerald-400/70 bg-emerald-500/10 text-emerald-200" : "border-slate-800 bg-slate-950/50 text-slate-300 hover:border-slate-600"}`}>
                <span className="truncate">▶ {c.name}</span><span className="text-slate-500">{fmt(c.duration, 1)}s</span>
              </button>
            ))}
          </div>
          <div className="mt-2 grid grid-cols-4 gap-1">
            <button onClick={() => p.onSelectClip(p.clipIdx < 0 ? 0 : p.clipIdx)} className={btn} title="Reproduzir"><Play size={11} /></button>
            <button onClick={() => p.setClipPaused(!p.clipPaused)} className={`${btn} ${p.clipPaused ? activeBtn : ""}`} title="Pausar/retomar"><Pause size={11} /></button>
            <button onClick={() => { p.onSelectClip(p.clipIdx); }} className={btn} title="Reiniciar"><RotateCcw size={11} /></button>
            <button onClick={() => p.onStopClip()} className={btn} title="Parar"><Square size={11} /></button>
          </div>
          <div className="mt-2 flex items-center gap-2">
            <button onClick={() => p.setClipLoop(!p.clipLoop)} className={`${btn} ${p.clipLoop ? activeBtn : ""}`} title="Loop">
              <Repeat size={11} /> LOOP
            </button>
            <label className="flex flex-1 items-center gap-1.5 font-mono text-[9px] text-slate-400">
              vel.
              <input type="range" min={0.1} max={2} step={0.1} value={p.speed} onChange={(e) => p.setSpeed(Number(e.target.value))} className="flex-1 accent-sky-400" />
              ×{fmt(p.speed, 1)}
            </label>
          </div>
        </>
      )}
    </section>
  );

  // --------------------------- seção B: articulações ---------------------------
  const articulationSection = (
    <section className="rounded-lg border border-slate-800 bg-slate-900/40 p-2.5">
      <div className="mb-2 flex items-center gap-1.5 text-[10px] font-bold tracking-widest text-emerald-300">
        <SlidersHorizontal size={12} /> B · ARTICULAÇÕES PROCEDURAIS
        <span className="ml-auto font-mono text-[9px] text-slate-500">{p.lab.filter((d) => d.enabled && d.object).length}/{p.lab.length} ativas</span>
      </div>

      {/* modo de calibração: poses (simples) ou números (clássico) */}
      <div className="mb-2 grid grid-cols-2 gap-1" role="tablist" aria-label="Modo de calibração">
        <button onClick={() => switchMode("simples")} role="tab" aria-selected={labMode === "simples"}
          className={`${btn} ${labMode === "simples" ? activeBtn : ""}`}>SIMPLES · POR POSES</button>
        <button onClick={() => switchMode("classico")} role="tab" aria-selected={labMode === "classico"}
          className={`${btn} ${labMode === "classico" ? activeBtn : ""}`}>CLÁSSICO · NÚMEROS</button>
      </div>

      {/* tipo de veículo (generalismo): o Inspector não presume só aeronave */}
      <div className="mb-2 grid grid-cols-3 gap-1" role="tablist" aria-label="Tipo de veículo">
        {([["aircraft", "✈ AERONAVE"], ["car", "🚗 CARRO"], ["generic", "◆ GENÉRICO"]] as [VehicleType, string][]).map(([v, label]) => (
          <button key={v} role="tab" aria-selected={vehicleType === v}
            onClick={() => { p.setVehicleType?.(v); if (v === "car") setCourseChannel("steering"); }}
            className={`${btn} ${vehicleType === v ? activeBtn : ""}`}>{label}</button>
        ))}
      </div>

      {/* presets do tipo de veículo */}
      <div className="mb-2 grid grid-cols-2 gap-1">
        {vehicleType === "aircraft" && (<>
          <button onClick={() => applyPreset("fighter")} className={`${btn} ${p.preset === "fighter" ? activeBtn : ""}`}>✈ JATO MILITAR</button>
          <button onClick={() => applyPreset("airliner")} className={`${btn} ${p.preset === "airliner" ? activeBtn : ""}`}>🛫 JATO CIVIL</button>
          <button onClick={() => applyPreset("propeller")} className={`${btn} ${p.preset === "propeller" ? activeBtn : ""}`}>🌀 A HÉLICE</button>
        </>)}
        {vehicleType === "car" && (
          <button onClick={() => applyPreset("car")} className={`${btn} ${p.preset === "car" ? activeBtn : ""}`}>🚗 CARRO (rodas/direção/portas/capô)</button>
        )}
        {vehicleType === "generic" && (
          <button onClick={() => applyPreset("generic")} className={`${btn} ${p.preset === "generic" ? activeBtn : ""}`}>◆ GENÉRICO (portas/rodas)</button>
        )}
        <button onClick={autoDetect} className={btn}><Wand2 size={11} /> AUTO-DETECTAR</button>
      </div>
      <div className="mb-2 flex flex-wrap gap-1">
        <button onClick={addCustom} className={`${btn} flex-1`}><Plus size={11} /> ADICIONAR</button>
        <button onClick={() => { p.onChange([]); p.setPreset("none"); p.getArt()?.stopSequence(); setTestKey(null); }} className={`${btn} flex-1`}><Trash2 size={11} /> LIMPAR</button>
        <button onClick={() => p.setShowPivots(!p.showPivots)} className={`${btn} flex-1 ${p.showPivots ? activeBtn : ""}`} title="Visualizar centro de rotação"><LocateFixed size={11} /> PIVÔS</button>
      </div>

      {/* prévia do curso: arrastar e ver a sequência dos mecanismos dependentes */}
      <div className="mb-2 rounded border border-sky-800/60 bg-sky-950/30 p-1.5">
        <div className="mb-1 flex items-center justify-between font-mono text-[9px]">
          <span className="text-sky-300">CURSO DO ACIONAMENTO (prévia da sequência)</span>
          <span className="text-sky-200">{courseT === null ? "AUTO (comando)" : `${fmt(courseT * 100)}%`}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <FilterableSelect
            value={courseChannel}
            onChange={(v) => setCourse(v as LabChannel, courseT ?? 0)}
            className="shrink-0 rounded border border-slate-700 bg-slate-950 px-1 py-0.5 text-[9px] text-slate-200"
            ariaLabel="Canal do curso do acionamento"
            options={STATE_CHANNELS.map((c) => ({ value: c, label: CH_LABEL[c] }))}
          />
          <input
            type="range" min={0} max={100} step={1} value={Math.round((courseT ?? 0) * 100)}
            onChange={(e) => setCourse(courseChannel, Number(e.target.value) / 100)}
            className="min-w-0 flex-1 accent-sky-400"
            aria-label="Curso do acionamento em porcentagem"
          />
          {courseT !== null && (
            <button onClick={clearCourse} className="shrink-0 rounded border border-slate-700 px-1.5 py-0.5 text-[8px] font-bold text-slate-300 hover:border-sky-400">VOLTAR AO COMANDO</button>
          )}
        </div>
        <p className="mt-1 text-[8px] leading-3 text-slate-500">Arraste o curso: cada elemento do canal só atua dentro da sua faixa (início–fim abaixo), na ordem dos keyframes — igual no voo.</p>
      </div>

      {p.lab.length === 0 && (
        <div className="rounded border border-dashed border-slate-700 bg-slate-950/50 p-3 text-center text-[9px] leading-4 text-slate-500">
          Nenhuma articulação configurada. Aplique um preset, use AUTO-DETECTAR (nomes como <code>Aileron_L</code>, <code>Rudder</code>, <code>Gear_Nose</code>) ou adicione manualmente.
        </div>
      )}

      {p.lab.length > 1 && (
        <p className="mb-1.5 text-[8px] leading-3 text-slate-500">
          Arraste pelo <b className="text-slate-300">handlezinho ⠿</b> para cima/baixo para reordenar (semelhantes juntos).
          Solte <b className="text-emerald-300">sobre</b> outro elemento para agrupar em <b className="text-emerald-300">árvore</b>:
          mesmo movimento, e o curso 0–100% do keyframe é dividido entre os elementos da árvore, na ordem dela.
          Alt+↑/↓ no handle também reordena. Ordem e agrupamento salvam na sessão/catálogo e entram no histórico.
        </p>
      )}
      <div className="space-y-1.5">
        {(() => {
          const flat = flattenTree(p.lab);
          const rows: typeof flat = [];
          let hideBelow = Infinity;
          for (const f of flat) {
            if (f.depth > hideBelow) continue;
            hideBelow = Infinity;
            rows.push(f);
            if (collapsedTree.has(f.item.id)) hideBelow = f.depth;
          }
          return rows;
        })().map(({ item: d, depth, hasChildren }) => {
          const open = openIds.has(d.id);
          const manual = manualVals[d.id];
          const node = flatNodes.find((n) => n.uuid === d.object);
          const treeSize = subtreeIds(p.lab, d.id).length;
          const hint = dropHint?.id === d.id && dragArtId && dragArtId !== d.id ? dropHint.zone : null;
          return (
            <div key={d.id} id={`insp-art-${d.id}`}
              style={{ marginLeft: depth * 16 }}
              onDragOver={(e) => { if (dragArtId && dragArtId !== d.id) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; setDropHint({ id: d.id, zone: dropZoneOf(e) }); } }}
              onDragLeave={() => setDropHint((h) => (h?.id === d.id ? null : h))}
              onDrop={(e) => { e.preventDefault(); dropArt(d.id, dropZoneOf(e)); }}
              className={`rounded-md border transition ${depth > 0 ? "border-l-2 border-l-emerald-700/70" : ""} ${hint === "inside" ? "border-emerald-300 bg-emerald-500/15 ring-2 ring-emerald-400/60" : hint === "before" ? "border-t-2 border-t-amber-300 border-slate-800 bg-slate-950/50" : hint === "after" ? "border-b-2 border-b-amber-300 border-slate-800 bg-slate-950/50" : p.focusArt?.id === d.id ? "border-amber-300 ring-2 ring-amber-400/60" : open ? "border-emerald-500/50 bg-emerald-500/5" : "border-slate-800 bg-slate-950/50"} ${dragArtId === d.id ? "opacity-50" : ""}`}>
              <div className="flex items-center gap-1 px-2 py-1.5">
                <span
                  draggable
                  role="button" tabIndex={0}
                  aria-label={`Arrastar ${d.label} para reordenar ou agrupar em árvore`}
                  title="Arraste para cima/baixo para reordenar · solte SOBRE outro elemento para agrupar em árvore (mesmo movimento) · Alt+↑/↓ reordena pelo teclado"
                  onDragStart={(e) => { setDragArtId(d.id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", d.id); }}
                  onDragEnd={() => { setDragArtId(null); setDropHint(null); }}
                  onKeyDown={(e) => {
                    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
                      e.preventDefault();
                      moveArtByKey(d.id, e.key === "ArrowUp" ? -1 : 1);
                    }
                  }}
                  className="shrink-0 cursor-grab touch-none rounded px-0.5 py-1 text-slate-500 hover:bg-slate-800 hover:text-amber-300 active:cursor-grabbing"
                ><GripVertical size={12} /></span>
                {hasChildren && (
                  <button
                    onClick={() => setCollapsedTree((s) => { const n = new Set(s); if (n.has(d.id)) n.delete(d.id); else n.add(d.id); return n; })}
                    className="shrink-0 rounded bg-emerald-900/50 px-1 font-mono text-[8px] font-bold text-emerald-300 hover:bg-emerald-800/60"
                    title={collapsedTree.has(d.id) ? "Mostrar os elementos da árvore" : "Esconder os elementos da árvore"}
                  >{collapsedTree.has(d.id) ? "▸" : "▾"} árvore · {treeSize}</button>
                )}
                {depth > 0 && (
                  <button
                    onClick={() => { if (d.parentId) dropArtUngroup(d); }}
                    className="shrink-0 rounded border border-slate-700 px-1 py-0.5 font-mono text-[8px] font-bold text-slate-400 hover:border-amber-400 hover:text-amber-300"
                    title="Tirar do grupo (vira elemento solto; a árvore que ficou redistribui o curso 0–100%)"
                  >⤴ desagrupar</button>
                )}
                <button onClick={() => togg(d.id)} className="text-slate-500 hover:text-slate-200">{open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}</button>
                <button onClick={() => patch(d.id, { enabled: !d.enabled })} title={d.enabled ? "Desativar" : "Ativar"}
                  className={`h-2.5 w-2.5 shrink-0 rounded-full ${d.enabled ? "bg-emerald-400" : "bg-slate-600"}`} />
                <button onClick={() => togg(d.id)} title="Expandir / recolher configuração"
                  className="min-w-0 flex-1 truncate text-left font-display text-[10px] font-bold text-slate-200 hover:text-amber-300">{d.label}</button>
                <span className="shrink-0 rounded bg-slate-800 px-1 font-mono text-[8px] text-sky-300">{CH_LABEL[d.channel]}</span>
                <span className={`shrink-0 font-mono text-[8px] ${d.confidence && d.confidence >= 0.9 ? "text-emerald-400" : "text-amber-400"}`}>
                  {d.confidence ? `${Math.round(d.confidence * 100)}%` : "?"}
                </span>
                <button onClick={() => remove(d.id)} className="shrink-0 text-slate-600 hover:text-red-400" title="Remover"><Trash2 size={10} /></button>
              </div>

              {open && (
                <div className="space-y-2 border-t border-slate-800 px-2 py-2">
                  {/* objeto + pai */}
                  <Row label={`OBJETO · PAI: ${node?.parent ?? "—"}`}>
                    <FilterableSelect value={d.object} onChange={(v) => {
                      const n = flatNodes.find((x) => x.uuid === v);
                      patch(d.id, { object: v, objectName: n?.name ?? "" });
                    }} className={inputCls} ariaLabel="Objeto (nó do GLB)" searchPlaceholder="digite parte do nome do nó… (ex.: gear)"
                      options={[{ value: "", label: "— selecione um nó —" }, ...flatNodes.map((n) => ({ value: n.uuid, label: `${n.name} (${n.kind})${n.parent && n.parent !== "scene" ? ` · pai: ${n.parent}` : ""}` }))]} />
                    <input value={d.label} onChange={(e) => patch(d.id, { label: e.target.value })} className={`${inputCls} mt-1`} aria-label="Nome da articulação" />
                  </Row>

                  {/* comando + escala */}
                  <div className={`grid gap-1.5 ${labMode === "classico" ? "grid-cols-2" : "grid-cols-1"}`}>
                    <Row label="COMANDO SBVS">
                      <FilterableSelect value={d.channel} onChange={(v) => patch(d.id, { channel: v as LabChannel })} className={inputCls} ariaLabel="Comando SBVS"
                        options={STATE_CHANNELS.map((c) => ({ value: c, label: CH_LABEL[c] }))} />
                    </Row>
                    {labMode === "classico" && (
                      <Row label="ESCALA (°)">
                        <input type="number" step={1} value={d.gain} onChange={(e) => patch(d.id, { gain: Number(e.target.value) })} className={numCls} />
                      </Row>
                    )}
                  </div>

                  {/* vínculo elemento ↔ métrica da simulação */}
                  <div className="rounded border border-violet-800/50 bg-slate-950/60 p-1.5">
                    <div className="mb-1 flex items-center justify-between font-mono text-[9px]">
                      <span className="text-violet-300">VÍNCULO COM MÉTRICA</span>
                      <span className="text-violet-200">{d.binding ? (d.binding.kind === "stick2d" ? "manche 2 eixos" : metricDef(d.binding.metric)?.label) : "pelo canal"}</span>
                    </div>
                    <FilterableSelect
                      value={d.binding ? (d.binding.kind === "stick2d" ? "__stick2d" : d.binding.metric) : ""}
                      onChange={(v) => {
                        if (!v) patch(d.id, { binding: undefined, manualStick: null });
                        else if (v === "__stick2d") patch(d.id, { binding: { kind: "stick2d", metric: "stickPitch", maxTiltDeg: 22 }, autoPivot: true });
                        else {
                          const m = metricDef(v);
                          patch(d.id, { binding: { kind: "metric", metric: v as MetricBindingSpec["metric"], inputMin: m?.min, inputMax: m?.max } });
                        }
                      }}
                      className={inputCls} ariaLabel="Métrica da simulação vinculada"
                      searchPlaceholder="digite a métrica… (ex.: manete, mistura)"
                      options={[
                        { value: "", label: "— sem vínculo (segue o COMANDO SBVS) —" },
                        { value: "__stick2d", label: "🕹 Manche livre 2 eixos (arfagem + rolagem, diagonal)" },
                        ...SIM_METRICS.map((m) => ({ value: m.id, label: `${m.group} · ${m.label}${m.live ? "" : " (preparada)"}` })),
                      ]} />
                    {d.binding?.kind === "metric" && (
                      <div className="mt-1.5 space-y-1.5">
                        <div className="grid grid-cols-2 gap-1">
                          <Row label={`MÉTRICA MÍN${metricDef(d.binding.metric)?.unit ? ` (${metricDef(d.binding.metric)?.unit})` : ""}`}>
                            <input type="number" step="any" value={d.binding.inputMin ?? metricDef(d.binding.metric)?.min ?? 0}
                              onChange={(e) => patch(d.id, { binding: { ...d.binding!, inputMin: Number(e.target.value) } })} className={numCls} />
                          </Row>
                          <Row label={`MÉTRICA MÁX${metricDef(d.binding.metric)?.unit ? ` (${metricDef(d.binding.metric)?.unit})` : ""}`}>
                            <input type="number" step="any" value={d.binding.inputMax ?? metricDef(d.binding.metric)?.max ?? 1}
                              onChange={(e) => patch(d.id, { binding: { ...d.binding!, inputMax: Number(e.target.value) } })} className={numCls} />
                          </Row>
                        </div>
                        {metricDef(d.binding.metric)?.note && (
                          <p className="text-[8px] leading-3 text-amber-400/90">{metricDef(d.binding.metric)?.note}.</p>
                        )}
                        <p className="text-[8px] leading-3 text-slate-600">
                          Curso da métrica acima → limites de atuação do elemento (neutro/mín/máx/ganho/invertido, eixo e pivô). Repouso = pose autorada; acionado = extremo do curso. Salve no catálogo para valer em voo.
                        </p>
                      </div>
                    )}
                    {d.binding?.kind === "stick2d" && (
                      <div className="mt-1.5 space-y-1.5">
                        <div className="grid grid-cols-3 gap-1">
                          <Row label="CONE MÁX°">
                            <input type="number" min={1} max={60} step={1} value={d.binding.maxTiltDeg ?? 22}
                              onChange={(e) => patch(d.id, { binding: { ...d.binding!, maxTiltDeg: Math.max(1, Math.min(60, Number(e.target.value) || 22)) } })} className={numCls} />
                          </Row>
                          <Row label="ARFAGEM">
                            <button onClick={() => patch(d.id, { binding: { ...d.binding!, invertPitch: !d.binding!.invertPitch } })} className={`${btn} w-full ${d.binding.invertPitch ? activeBtn : ""}`}>{d.binding.invertPitch ? "INVERTIDA" : "NORMAL"}</button>
                          </Row>
                          <Row label="ROLAGEM">
                            <button onClick={() => patch(d.id, { binding: { ...d.binding!, invertRoll: !d.binding!.invertRoll } })} className={`${btn} w-full ${d.binding.invertRoll ? activeBtn : ""}`}>{d.binding.invertRoll ? "INVERTIDA" : "NORMAL"}</button>
                          </Row>
                        </div>
                        {([["pitch", "PRÉVIA ARFAGEM"], ["roll", "PRÉVIA ROLAGEM"]] as const).map(([k, label]) => (
                          <div key={k} className="flex items-center gap-1.5">
                            <span className="w-24 shrink-0 font-mono text-[8px] text-slate-500">{label}</span>
                            <input type="range" min={-1} max={1} step={0.02} value={stickVals[d.id]?.[k] ?? 0}
                              onChange={(e) => {
                                const next = { pitch: stickVals[d.id]?.pitch ?? 0, roll: stickVals[d.id]?.roll ?? 0, [k]: Number(e.target.value) };
                                setStickVals((s) => ({ ...s, [d.id]: next }));
                                p.getArt()?.setManualStick(d.id, next);
                              }} className="min-w-0 flex-1 accent-violet-400" aria-label={`${label} de ${d.label}`} />
                          </div>
                        ))}
                        {stickVals[d.id] && (
                          <button onClick={() => { setStickVals((s) => { const n = { ...s }; delete n[d.id]; return n; }); p.getArt()?.setManualStick(d.id, null); }} className={`${btn} w-full`}>VOLTAR AO COMANDO</button>
                        )}
                        <p className="text-[8px] leading-3 text-slate-600">
                          Manche livre: arfagem + rolagem combinadas (diagonal) com inclinação limitada pelo cone — diagonal cheia inclina o mesmo que um eixo cheio. Pivô na base do manche (AUTO ou manual abaixo); sem torção e sem descolar do pivô. Salve no catálogo para valer em voo.
                        </p>
                      </div>
                    )}
                  </div>

                  {/* eixo + sentido */}
                  <div className={`grid gap-1.5 ${labMode === "classico" ? "grid-cols-2" : "grid-cols-1"}`}>
                    <Row label="EIXO DE ROTAÇÃO">
                      <div className="flex gap-1">
                        {(["X", "Y", "Z"] as const).map((ax, i) => (
                          <button key={ax} onClick={() => {
                            const v: [number, number, number] = [0, 0, 0];
                            v[i] = 1;
                            patch(d.id, { axis: v });
                          }} className={`flex-1 rounded border py-1 font-mono text-[10px] font-bold ${d.axis[i] === 1 ? activeBtn : "border-slate-700 bg-slate-950 text-slate-400"}`}>{ax}</button>
                        ))}
                      </div>
                    </Row>
                    {labMode === "classico" && (
                      <Row label="SENTIDO">
                        <button onClick={() => patch(d.id, { reverse: !d.reverse })} className={`${btn} w-full ${d.reverse ? activeBtn : ""}`}>
                          {d.reverse ? "INVERTIDO" : "POSITIVO"}
                        </button>
                      </Row>
                    )}
                  </div>

                  {/* simples: calibração por poses; clássico: neutro / min / max / slew */}
                  {labMode === "simples" && renderSimple(d)}
                  {labMode === "classico" && (
                  <div className="grid grid-cols-4 gap-1">
                    {(["neutral", "min", "max", "slew"] as const).map((k) => (
                      <Row key={k} label={k === "neutral" ? "NEUTRO°" : k === "slew" ? "ATUAÇÃO/s" : k === "min" ? "MÍN°" : "MÁX°"}>
                        <input type="number" step={k === "slew" ? 1 : 5} value={d[k]} onChange={(e) => patch(d.id, { [k]: Number(e.target.value) })} className={numCls} />
                      </Row>
                    ))}
                  </div>
                  )}

                  {/* pivô */}
                  <div className="rounded border border-slate-800 bg-slate-950/60 p-1.5">
                    <div className="mb-1 flex items-center justify-between">
                      <span className="text-[8px] font-bold tracking-wider text-slate-500">PIVÔ / CENTRO DE ROTAÇÃO</span>
                      <button onClick={() => patch(d.id, { autoPivot: !d.autoPivot, pivot: d.autoPivot ? null : [0, 0, 0] })} className={`rounded border px-1.5 py-0.5 text-[8px] font-bold ${d.autoPivot ? "border-emerald-400/70 bg-emerald-500/15 text-emerald-300" : "border-slate-700 text-slate-400"}`}>
                        {d.autoPivot ? "AUTO (bbox)" : "MANUAL"}
                      </button>
                    </div>
                    {!d.autoPivot && (
                      <div className="grid grid-cols-3 gap-1">
                        {([0, 1, 2] as const).map((i) => (
                          <Row key={i} label={["X", "Y", "Z"][i]}>
                            <input type="number" step={0.1} value={d.pivot?.[i] ?? 0}
                              onChange={(e) => {
                                const v: [number, number, number] = [d.pivot?.[0] ?? 0, d.pivot?.[1] ?? 0, d.pivot?.[2] ?? 0];
                                v[i] = Number(e.target.value);
                                patch(d.id, { pivot: v });
                              }} className={numCls} />
                          </Row>
                        ))}
                      </div>
                    )}
                    <p className="mt-1 text-[8px] leading-3 text-slate-600">
                      Grupo-pivô intermediário criado sem alterar a geometria original; pai preservado. Ative PIVÔS para ver o centro e o eixo no 3D.
                    </p>
                  </div>

                  {/* translação linear (trem) */}
                  {labMode === "classico" && (
                  <label className="flex items-center gap-2 text-[9px] text-slate-400">
                    <input type="checkbox" checked={!!d.translate} onChange={(e) => patch(d.id, { translate: e.target.checked ? { vector: [0, -1, 0], distance: 3 } : undefined })} className="accent-emerald-500" /> translação linear (amortecedor/trem) em vez de rotação
                  </label>
                  )}

                  {/* faixa de atuação no curso (keyframes) — editável nos dois modos:
                      movimento composto (ex.: gira em X e em Y) precisa da faixa
                      também no SIMPLES, como era antes da calibração por poses */}
                  <div className="rounded border border-sky-800/50 bg-slate-950/60 p-1.5">
                    <div className="mb-1 flex items-center justify-between font-mono text-[9px]">
                      <span className="text-sky-300">FAIXA NO CURSO (keyframes)</span>
                      <span className="text-sky-200">{fmt(articulationRange(d).start * 100)}% – {fmt(articulationRange(d).end * 100)}%</span>
                    </div>
                    <div className="relative mb-1.5 h-2 rounded bg-slate-800" aria-hidden>
                      <div
                        className="absolute top-0 h-2 rounded bg-sky-400/80"
                        style={{ left: `${articulationRange(d).start * 100}%`, width: `${(articulationRange(d).end - articulationRange(d).start) * 100}%` }}
                      />
                      {courseT !== null && d.channel === courseChannel && (
                        <div className="absolute top-[-2px] h-3 w-0.5 bg-amber-300" style={{ left: `${courseT * 100}%` }} />
                      )}
                    </div>
                    {([["INÍCIO %", "rangeStart", articulationRange(d).start], ["FIM %", "rangeEnd", articulationRange(d).end]] as const).map(([label, key, val]) => (
                      <div key={key} className="flex items-center gap-1.5">
                        <span className="w-14 shrink-0 font-mono text-[8px] text-slate-500">{label}</span>
                        <input
                          type="range" min={0} max={100} step={1} value={Math.round(val * 100)}
                          onChange={(e) => {
                            const v = Number(e.target.value) / 100;
                            const r = articulationRange(d);
                            patch(d.id, key === "rangeStart"
                              ? { rangeStart: Math.min(v, r.end - 0.01) }
                              : { rangeEnd: Math.max(v, r.start + 0.01) });
                          }}
                          className="min-w-0 flex-1 accent-sky-400"
                          aria-label={`${label} da faixa de ${d.label}`}
                        />
                        <input
                          type="number" min={0} max={100} step={1} value={Math.round(val * 100)}
                          onChange={(e) => {
                            const v = Math.max(0, Math.min(100, Number(e.target.value) || 0)) / 100;
                            const r = articulationRange(d);
                            patch(d.id, key === "rangeStart"
                              ? { rangeStart: Math.min(v, r.end - 0.01) }
                              : { rangeEnd: Math.max(v, r.start + 0.01) });
                          }}
                          className="w-12 shrink-0 rounded border border-sky-800/70 bg-slate-950 px-1 py-0.5 text-[9px] text-sky-100"
                          aria-label={`${label} da faixa de ${d.label} (número)`}
                        />
                      </div>
                    ))}
                    {/* trilha de keyframes do mesmo nó: vários intervalos numa
                        única animação (porta do trem abre/fecha/abre/fecha) */}
                    <div className="mt-1.5 border-t border-sky-900/60 pt-1.5">
                      <div className="mb-1 flex items-center justify-between font-mono text-[9px]">
                        <span className="text-sky-300">KEYFRAMES DO MESMO NÓ</span>
                        <span className="text-sky-200">{d.keyframes?.length ? `${d.keyframes.length} pontos` : "sem trilha"}</span>
                      </div>
                      {(d.keyframes ?? []).map((k, i) => (
                        <div key={i} className="mb-1 flex items-center gap-1.5">
                          <input type="number" min={0} max={100} step={1} value={Math.round(k.at * 100)}
                            onChange={(e) => { const v = Math.max(0, Math.min(100, Number(e.target.value) || 0)) / 100; patch(d.id, { keyframes: (d.keyframes ?? []).map((x, j) => (j === i ? { ...x, at: v } : x)) }); }}
                            className="w-14 shrink-0 rounded border border-sky-800/70 bg-slate-950 px-1 py-0.5 text-[9px] text-sky-100" aria-label={`Curso % do keyframe ${i + 1} de ${d.label}`} />
                          <span className="font-mono text-[8px] text-slate-500">% →</span>
                          <input type="number" min={-360} max={360} step={1} value={Math.round(k.value)}
                            onChange={(e) => { const v = Math.max(-360, Math.min(360, Number(e.target.value) || 0)); patch(d.id, { keyframes: (d.keyframes ?? []).map((x, j) => (j === i ? { ...x, value: v } : x)) }); }}
                            className="w-16 shrink-0 rounded border border-sky-800/70 bg-slate-950 px-1 py-0.5 text-[9px] text-sky-100" aria-label={`Ângulo do keyframe ${i + 1} de ${d.label}`} />
                          <span className="font-mono text-[8px] text-slate-500">°</span>
                          <button onClick={() => patch(d.id, { keyframes: (d.keyframes ?? []).filter((_, j) => j !== i) })}
                            className="shrink-0 rounded border border-slate-700 px-1.5 py-0.5 text-[8px] font-bold text-slate-300 hover:border-red-400 hover:text-red-300" title="Remover este keyframe">×</button>
                        </div>
                      ))}
                      <div className="flex flex-wrap gap-1.5">
                        <button onClick={() => patch(d.id, { keyframes: [...(d.keyframes ?? [{ at: 0, value: 0 }, { at: 1, value: 0 }]), { at: 0.5, value: 0 }] })}
                          className="rounded border border-sky-700 px-1.5 py-1 text-[8px] font-bold text-sky-300 hover:border-sky-400" title="Adicionar um ponto (curso % → ângulo °); interpola linear entre os pontos">+ KEYFRAME</button>
                        <button onClick={() => patch(d.id, { keyframes: [{ at: 0, value: 0 }, { at: 0.2, value: 90 }, { at: 0.45, value: 0 }, { at: 0.55, value: 0 }, { at: 0.8, value: 90 }, { at: 1, value: 0 }] })}
                          className="rounded border border-amber-700 px-1.5 py-1 text-[8px] font-bold text-amber-300 hover:border-amber-400"
                          title="Porta do trem: fechada → abre p/ o trem sair → fecha → abre p/ o trem entrar → fecha, sincronizada ao curso do comando (ajuste os ângulos, ex.: 90 → -90, conforme o lado)">PORTA DO TREM</button>
                        {!!d.keyframes?.length && (
                          <button onClick={() => patch(d.id, { keyframes: undefined })}
                            className="rounded border border-slate-700 px-1.5 py-1 text-[8px] font-bold text-slate-300 hover:border-red-400 hover:text-red-300" title="Apagar a trilha e voltar ao cálculo linear (neutro/ganho)">SEM TRILHA</button>
                        )}
                      </div>
                      <p className="mt-1 text-[8px] leading-3 text-slate-600">Vários intervalos no mesmo nó, numa animação só: cada ponto é curso do comando (%) → ângulo (°), interpolando entre eles. Ex.: porta do trem fechada–aberta–fechada–aberta–fechada no curso do trem. Vale no SIMPLES e no CLÁSSICO e entra no histórico/salvamento.</p>
                    </div>
                    {(() => {
                      const root = treeRootId(p.lab, d.id);
                      const members = subtreeIds(p.lab, root);
                      if (members.length <= 1) return null;
                      const pos = members.indexOf(d.id) + 1;
                      return (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 rounded border border-emerald-800/60 bg-emerald-950/30 px-1.5 py-1">
                          <span className="font-mono text-[8px] text-emerald-300">
                            🌳 elemento {pos} de {members.length} da árvore · fatia {fmt(articulationRange(d).start * 100)}–{fmt(articulationRange(d).end * 100)}% do curso
                          </span>
                          <button
                            onClick={() => { p.onChange(applyTreeCourse(p.lab, root)); p.onMessage(`Curso 0–100% redistribuído entre os ${members.length} elementos da árvore, na ordem dela.`); }}
                            className="rounded border border-emerald-700 px-1.5 py-0.5 text-[8px] font-bold text-emerald-300 hover:border-emerald-400"
                            title="Dividir o curso inteiro (0–100%) em fatias iguais e sequenciais entre os elementos da árvore, na ordem dela"
                          >REDISTRIBUIR 100% PELA ÁRVORE</button>
                        </div>
                      );
                    })()}
                    <p className="mt-1 text-[8px] leading-3 text-slate-600">Este elemento só se move entre início e fim do curso do comando (ex.: portas 0–40%, trem 40–75%, trava 75–100%). 0–100% = curso inteiro, como antes. O MESMO objeto pode ter duas articulações (ADICIONAR, mesmo nó e canal): uma na faixa inicial e outra na final, cada uma com sua pose — os movimentos compõem e interpolam dentro de cada faixa.{calibs[d.id] ? " Durante a calibração por poses a faixa fica em 0–100% e volta à anterior ao aplicar/cancelar — ajuste a faixa fora da calibração." : ""}</p>
                  </div>

                  {/* slider manual — clássico */}
                  {labMode === "classico" && (
                  <div className="rounded border border-slate-800 bg-slate-950/60 p-1.5">
                    <div className="mb-1 flex items-center justify-between font-mono text-[9px]">
                      <span className="text-slate-500">TESTE MANUAL</span>
                      <span className="text-amber-300">{manual === undefined ? "AUTO (comando)" : `${fmt(manual * 100)}%`}</span>
                    </div>
                    <input type="range" min={-1} max={1} step={0.02} value={manual ?? 0}
                      onChange={(e) => setManual(d, Number(e.target.value))} className="w-full accent-amber-400" />
                    <div className="mt-1 grid grid-cols-4 gap-1">
                      {([[-1, "-100%"], [-0.5, "-50%"], [0, "NEUTRO"], [1, "+100%"]] as [number, string][]).map(([v, l]) => (
                        <button key={l} onClick={() => setManual(d, v)} className={btn}>{l}</button>
                      ))}
                    </div>
                    {manual !== undefined && (
                      <button onClick={() => clearManual(d)} className={`${btn} mt-1 w-full`}>VOLTAR AO COMANDO</button>
                    )}
                  </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );

  // --------------------------- seção C: testes ---------------------------
  const testSection = (
    <section className="rounded-lg border border-slate-800 bg-slate-900/40 p-2.5">
      <div className="mb-2 flex items-center gap-1.5 text-[10px] font-bold tracking-widest text-amber-300">
        <CirclePlay size={12} /> C · TESTES DE MOVIMENTO
      </div>
      <div className="grid grid-cols-2 gap-1">
        {TEST_COMMANDS.map((c) => (
          <button key={c.key} onClick={() => runTest(c)}
            className={`${btn} ${testKey === c.key ? "border-amber-400 bg-amber-500/15 text-amber-200" : ""}`}>
            {testKey === c.key ? <Square size={10} /> : <Play size={10} />}{c.label.replace("TESTAR ", "").replace("SEQUÊNCIA ", "")}
          </button>
        ))}
      </div>
      {testKey && (
        <button onClick={() => { p.getArt()?.stopSequence(); setTestKey(null); }} className={`${btn} mt-1 w-full`}>PARAR TESTES</button>
      )}
      <p className="mt-1.5 text-[8px] leading-3.5 text-slate-500">
        Ailerons: esquerdo sobe / direito desce conforme o mapeamento (sentido ajustável). O sistema não assume eixos universais — calibre cada articulação. Movimentos combinados executam todos os canais em sequência.
      </p>
    </section>
  );

  const guide = (
    <section className="rounded-lg border border-slate-800 bg-slate-900/40 p-2.5">
      <button onClick={() => setShowGuide(!showGuide)} className="flex w-full items-center justify-between text-[10px] font-bold tracking-widest text-slate-300">
        <span className="flex items-center gap-1.5"><Layers3 size={12} /> GRUPOS SUPORTADOS ({LAB_GROUPS.length})</span>
        {showGuide ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
      </button>
      {showGuide && (
        <div className="mt-2 flex flex-wrap gap-1">
          {LAB_GROUPS.map((g) => (
            <span key={g.key} className="rounded bg-slate-800 px-1.5 py-0.5 text-[8px] text-slate-300" title={`${g.label} · ${CH_LABEL[g.channel]} · eixo ${g.axis.join(",")}`}>{g.label}</span>
          ))}
        </div>
      )}
    </section>
  );

  return (
    <div className="space-y-2.5">
      {clipSection}
      {articulationSection}
      {testSection}
      {guide}
      <section className="rounded-lg border border-emerald-800/60 bg-emerald-950/30 p-2.5">
        <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold tracking-widest text-emerald-300"><Save size={12} /> CONFIGURAÇÃO DA SESSÃO</div>
        <div className="grid grid-cols-2 gap-1">
          <button onClick={() => p.onSave(false)} className={`${btn} ${activeBtn}`}><Save size={11} /> SALVAR SESSÃO</button>
          <button onClick={() => p.onSave(true)} className={btn}><Gauge size={11} /> USAR NA SIMULAÇÃO</button>
        </div>
        <p className="mt-1.5 text-[8px] leading-3.5 text-slate-500">
          A config fica em sessão/localStorage e é lida por <code>visual.ts</code> — o mesmo <code>ArticulationEngine</code> recebe os estados do motor de voo na simulação. Nenhuma física é criada aqui.
        </p>
      </section>
    </div>
  );
}
