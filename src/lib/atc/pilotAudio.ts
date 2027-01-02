// Voz fluida já existente do simulador (/api/tts no idioma de quem fala, sem custo/chave nova)
// para os pilotos ADS-B quando o navegador não tem voz pt natural masculina.
// Acelera para rate 2.0 preservando o tom (preservesPitch) e aplica um efeito
// de rádio LEVE (passa-faixa) sem robotizar. Uma fala por vez; stop() corta.

import { RADIO_RATE, clampVoiceRate } from "./radioQueue";
import type { AtcLanguage } from "./language";

let ctx: AudioContext | null = null;
let current: { stop: () => void } | null = null;

export function stopPilotAudio() {
  current?.stop();
  current = null;
}

/**
 * Fala o texto e resolve quando termina (ou falha — chamador decide fallback).
 * Retorna false se não conseguiu tocar nada.
 */
export async function playFluentRadioVoice(text: string, volume: number, band: { hp: number; lp: number } = { hp: 180, lp: 4200 }, lang: AtcLanguage = "pt", urgency: "urgent" | "calm" = "calm", voice: { gender: "male" | "female"; pitchFactor: number } = { gender: "female", pitchFactor: 1 }, rate: number = RADIO_RATE): Promise<boolean> {
  if (typeof window === "undefined") return false;
  stopPilotAudio();
  let url: string;
  try {
    const r = await fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: text.slice(0, 220), lang, urgency, voice: voice.gender }),
    });
    if (!r.ok) return false;
    const buf = await r.arrayBuffer();
    if (buf.byteLength < 512) return false;
    url = URL.createObjectURL(new Blob([buf], { type: "audio/mpeg" }));
  } catch {
    return false;
  }

  return new Promise<boolean>((resolve) => {
    const el = new Audio();
    el.preload = "auto";
    el.src = url;
    let settled = false;
    let nodes: AudioNode[] = [];
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (current?.stop === stop) current = null;
      try { el.pause(); el.removeAttribute("src"); el.load(); } catch { /* noop */ }
      for (const n of nodes) { try { n.disconnect(); } catch { /* noop */ } }
      URL.revokeObjectURL(url);
      resolve(ok);
    };
    const stop = () => done(true);
    current = { stop };
    const timer = window.setTimeout(() => done(true), 30000);

    const start = () => {
      // SEMPRE preservesPitch: sem ele o rate 2.0 dobra o tom e a voz
      // vira bonequinho fininho ininteligível (bug 02/01/2027).
      // Masc./fem. vem da voz; aqui só cadência leve por quem fala.
      try { el.preservesPitch = true; } catch { /* navegador antigo */ }
      // velocidade do slider do usuário (antes era RADIO_RATE fixo e
      // o controle não mudava nada neste caminho); urgência acelera
      // um pouco, nunca o tom (preservesPitch sempre)
      const chosenRate = Math.min(1.35, clampVoiceRate(rate) * (urgency === "urgent" ? 1.08 : 1));
      el.defaultPlaybackRate = chosenRate;
      el.playbackRate = chosenRate;
      // efeito de rádio leve via Web Audio; sem ele, volume direto no elemento
      try {
        ctx ??= new AudioContext();
        void ctx.resume();
        const src = ctx.createMediaElementSource(el);
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass"; hp.frequency.value = band.hp; hp.Q.value = 0.6;
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass"; lp.frequency.value = band.lp; lp.Q.value = 0.6;
        const gain = ctx.createGain();
        gain.gain.value = Math.min(1, Math.max(0, volume));
        src.connect(hp); hp.connect(lp); lp.connect(gain); gain.connect(ctx.destination);
        nodes = [src, hp, lp, gain];
        el.volume = 1;
      } catch {
        el.volume = Math.min(1, Math.max(0, volume));
      }
      el.addEventListener("ended", () => { window.clearTimeout(timer); done(true); }, { once: true });
      el.addEventListener("error", () => { window.clearTimeout(timer); done(false); }, { once: true });
      void el.play().catch(() => { window.clearTimeout(timer); done(false); });
    };
    if (el.readyState >= 1) start();
    else {
      el.addEventListener("loadedmetadata", start, { once: true });
      el.addEventListener("error", () => { window.clearTimeout(timer); done(false); }, { once: true });
    }
  });
}
