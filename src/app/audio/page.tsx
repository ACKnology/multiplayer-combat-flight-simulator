"use client";
// Laboratório de Áudio em tela própria (Chris, 02/01/2027): sai do
// hangar e ganha a tela dele, como o Inspector tem a dele (/aircraft).
// Seletor de aeronave no topo (perfil de som é por aeronave), voltar
// fácil ao hangar; ajustes persistem e valem em voo, como antes.
import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, AudioLines } from "lucide-react";
import { AIRCRAFT, customSpecs } from "@/sim/aircraft";
import AudioLab from "@/components/AudioLab";

export const dynamic = "force-dynamic";

export default function AudioLabPage() {
  const [sel, setSel] = useState(AIRCRAFT[0].id);
  // hangar manda ?a=<id> da aeronave selecionada lá
  useEffect(() => {
    const a = new URLSearchParams(window.location.search).get("a");
    if (a && [...AIRCRAFT, ...customSpecs()].some((s) => s.id === a)) setSel(a);
  }, []);
  const all = [...AIRCRAFT, ...customSpecs()];
  const spec = all.find((s) => s.id === sel) ?? AIRCRAFT[0];

  return (
    <main className="min-h-screen bg-slate-950 text-slate-200">
      <header className="sticky top-0 z-10 border-b border-slate-800 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-3 px-4 py-3">
          <Link href="/"
            className="flex items-center gap-1.5 rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[10px] font-bold tracking-widest text-slate-300 transition hover:border-amber-500/60 hover:text-amber-300">
            <ArrowLeft size={12} /> HANGAR
          </Link>
          <h1 className="flex items-center gap-2 font-display text-sm font-black tracking-[0.25em] text-slate-100">
            <AudioLines size={16} className="text-amber-300" /> LABORATÓRIO DE ÁUDIO
          </h1>
          <label className="ml-auto flex items-center gap-2 text-[10px] font-bold tracking-widest text-slate-500">
            AERONAVE
            <select value={spec.id} onChange={(e) => setSel(e.target.value)}
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-[11px] font-bold text-amber-200 outline-none focus:border-amber-500/60"
              aria-label="Aeronave do perfil de som">
              {all.map((s) => (
                <option key={s.id} value={s.id}>{s.short}</option>
              ))}
            </select>
          </label>
        </div>
      </header>
      <div className="mx-auto max-w-5xl px-4 py-5">
        <p className="mb-4 text-[11px] leading-4 text-slate-500">
          Ouvir e ajustar os loops, volumes, crossfade e pitch, associar o perfil
          de som à aeronave e testar cada som. Ajustes persistem, exportam/importam
          em JSON e valem em voo.
        </p>
        <AudioLab spec={spec} />
      </div>
    </main>
  );
}
