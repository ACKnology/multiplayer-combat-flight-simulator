"use client";
import { useEffect, useMemo, useState } from "react";
import { MonitorSmartphone, ShieldCheck, ShieldOff, RefreshCw, Copy, Check, X } from "lucide-react";
import {
  auxCreateSession, auxEndSession, auxHostDeviceAction, auxNewCode,
  subscribeAuxHost, type AuxHostView,
} from "@/lib/auxHost";
import { AUX_DEFAULT_PERMISSIONS, type AuxDeviceInfo, type AuxPermissions } from "@/lib/auxDisplay";
import { qrSvg } from "@/lib/qrCode";

/**
 * Painel do PRINCIPAL: parear celular/tablet/outro computador como
 * display auxiliar da mesma sessão. Sem login: código temporário de
 * uso único (QR ou digitar) + aprovação manual aqui, com permissões
 * por dispositivo e revogação a qualquer momento.
 */
export default function AuxHostPanel({ compact = false, onClose }: { compact?: boolean; onClose?: () => void }) {
  const [view, setView] = useState<AuxHostView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [draftPerms, setDraftPerms] = useState<Record<string, AuxPermissions>>({});

  useEffect(() => subscribeAuxHost(setView), []);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const session = view?.session ?? null;
  const pending = (view?.devices ?? []).filter((d) => d.status === "pending");
  const approved = (view?.devices ?? []).filter((d) => d.status === "approved");
  const past = (view?.devices ?? []).filter((d) => d.status === "revoked" || d.status === "denied");

  const pairUrl = useMemo(() => {
    if (!session || typeof location === "undefined") return "";
    return `${location.origin}/aux?code=${encodeURIComponent(session.code)}`;
  }, [session]);
  const qr = useMemo(() => (pairUrl && view?.codeActive ? qrSvg(pairUrl) : ""), [pairUrl, view?.codeActive]);
  const codeSecsLeft = session
    ? Math.max(0, Math.round((new Date(session.codeExpiresAt).getTime() - now) / 1000))
    : 0;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await fn(); } catch (e) { setError(String(e instanceof Error ? e.message : e)); }
    setBusy(false);
  };

  const permsOf = (d: AuxDeviceInfo): AuxPermissions =>
    draftPerms[d.id] ?? d.permissions ?? AUX_DEFAULT_PERMISSIONS;
  const setPerm = (d: AuxDeviceInfo, patch: Partial<AuxPermissions>) =>
    setDraftPerms((cur) => ({ ...cur, [d.id]: { ...permsOf(d), ...patch, view: true } }));

  const permToggles = (d: AuxDeviceInfo) => {
    const p = permsOf(d);
    const btn = (on: boolean) =>
      `rounded border px-2 py-1 text-[9px] font-bold transition ${on ? "border-sky-500 bg-sky-500/20 text-sky-200" : "border-slate-700 bg-slate-950 text-slate-500 hover:border-slate-500"}`;
    return (
      <span className="flex flex-wrap gap-1">
        <span className={btn(true)} title="Sempre: radar, mapa, telemetria">SÓ VER ✓</span>
        <button className={btn(p.weapon)} onClick={() => setPerm(d, { weapon: !p.weapon })}
          title="Selecionar armamento (nunca disparar)">
          ARMAMENTO {p.weapon ? "✓" : ""}
        </button>
        <button className={btn(p.autopilot)} onClick={() => setPerm(d, { autopilot: !p.autopilot })}
          title="Alvos do piloto automático (jogador local sempre vence)">
          PILOTO AUTOMÁTICO {p.autopilot ? "✓" : ""}
        </button>
      </span>
    );
  };

  const deviceRow = (d: AuxDeviceInfo) => (
    <div key={d.id} className="rounded border border-slate-800 bg-slate-950/70 px-2.5 py-2">
      <div className="flex items-center gap-2">
        <span className={`h-2 w-2 shrink-0 rounded-full ${d.status === "approved" ? "bg-emerald-400" : d.status === "pending" ? "bg-amber-400 animate-pulse" : "bg-slate-600"}`} />
        <span className="min-w-0 flex-1 truncate text-[11px] font-bold text-slate-200">
          {d.name} <span className="font-normal text-slate-500">· {d.kind}</span>
        </span>
        <span className="shrink-0 text-[9px] text-slate-500">
          {d.status === "pending" ? "aguardando aprovação"
            : d.status === "approved" ? "conectado"
            : d.status === "revoked" ? "revogado" : "recusado"}
          {d.lastSeenAt ? ` · ${new Date(d.lastSeenAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}` : ""}
        </span>
      </div>
      {(d.status === "pending" || d.status === "approved") && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {permToggles(d)}
          <span className="ml-auto flex gap-1">
            {d.status === "pending" ? (
              <>
                <button disabled={busy} onClick={() => void run(() => auxHostDeviceAction(d.id, "approve", permsOf(d)))}
                  className="flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-[9px] font-black text-white transition hover:bg-emerald-500 disabled:opacity-50">
                  <ShieldCheck size={11} /> APROVAR
                </button>
                <button disabled={busy} onClick={() => void run(() => auxHostDeviceAction(d.id, "deny"))}
                  className="rounded border border-slate-700 px-2 py-1 text-[9px] font-bold text-slate-400 transition hover:text-slate-200 disabled:opacity-50">
                  RECUSAR
                </button>
              </>
            ) : (
              <>
                <button disabled={busy} onClick={() => void run(() => auxHostDeviceAction(d.id, "permissions", permsOf(d)))}
                  className="rounded border border-sky-800 bg-sky-950/50 px-2 py-1 text-[9px] font-bold text-sky-300 transition hover:border-sky-500 disabled:opacity-50">
                  SALVAR PERMISSÕES
                </button>
                <button disabled={busy} onClick={() => void run(() => auxHostDeviceAction(d.id, "revoke"))}
                  className="flex items-center gap-1 rounded border border-red-900 bg-red-950/50 px-2 py-1 text-[9px] font-black text-red-300 transition hover:border-red-500 disabled:opacity-50">
                  <ShieldOff size={11} /> REVOGAR
                </button>
              </>
            )}
          </span>
        </div>
      )}
    </div>
  );

  return (
    <div className={`rounded border px-3 py-2.5 ${session ? "border-sky-500/60 bg-sky-500/10" : "border-slate-700 bg-slate-900"} ${compact ? "" : "mt-3"}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-[11px] font-bold tracking-wide text-slate-300">
          <MonitorSmartphone size={15} className={session ? "text-sky-400" : "text-slate-500"} />
          DISPLAY AUXILIAR — CELULAR / TABLET / OUTRO PC
        </span>
        <span className="flex shrink-0 items-center gap-2">
        <span className="text-[9px] font-bold text-slate-500">
          {!session ? "desligado"
            : view?.online ? `${approved.length} conectado${approved.length === 1 ? "" : "s"}${pending.length ? ` · ${pending.length} aguardando` : ""}`
            : "reconectando…"}
        </span>
        {onClose && (
          <button onClick={onClose} aria-label="Fechar display auxiliar" title="Fechar"
            className="flex h-6 w-6 items-center justify-center rounded border border-slate-700 text-slate-400 transition hover:border-red-500 hover:text-red-300">
            <X size={13} />
          </button>
        )}
        </span>
      </div>
      <p className="mt-1 text-[9px] leading-3.5 text-slate-500">
        Mesma sessão, sem virar outro jogador e <b className="text-slate-400">sem login</b>: radar, mapa,
        telemetria, horizonte, combustível e armamento na outra tela (vários ao mesmo tempo).
        Ninguém pilota pelo display — no máximo, se você permitir, selecionar armamento (sem disparar)
        e alvos do piloto automático. Você aprova cada aparelho aqui e revoga quando quiser.
      </p>

      {!session ? (
        <button disabled={busy} onClick={() => void run(auxCreateSession)}
          className="mt-2 w-full rounded bg-sky-600 py-2 text-[11px] font-black tracking-widest text-white transition hover:bg-sky-500 disabled:opacity-50">
          LIGAR E GERAR CÓDIGO DE PAREAMENTO
        </button>
      ) : (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap gap-3">
            {qr ? (
              <div className="h-28 w-28 shrink-0 overflow-hidden rounded bg-white p-1"
                dangerouslySetInnerHTML={{ __html: qr }} />
            ) : (
              <div className="flex h-28 w-28 shrink-0 items-center justify-center rounded border border-dashed border-slate-700 text-center text-[9px] leading-3 text-slate-500">
                código usado ou expirado — gere outro
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="text-[9px] font-bold tracking-widest text-slate-500">
                CÓDIGO TEMPORÁRIO · USO ÚNICO {view?.codeActive ? `· expira em ${Math.floor(codeSecsLeft / 60)}:${String(codeSecsLeft % 60).padStart(2, "0")}` : "· inativo"}
              </div>
              <div className="font-mono text-2xl font-black tracking-[0.2em] text-sky-200">
                {view?.codeActive ? session.code : "————"}
              </div>
              <p className="text-[9px] leading-3.5 text-slate-500">
                No outro aparelho, abra <b className="font-mono text-slate-400">{typeof location !== "undefined" ? location.host : ""}/aux</b> e
                digite o código — ou aponte a câmera para o QR. Depois aprove o aparelho aqui embaixo.
                Cada aparelho novo precisa de um código novo.
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <button disabled={busy} onClick={() => void run(auxNewCode)}
                  className="flex items-center gap-1 rounded border border-sky-800 bg-sky-950/50 px-2 py-1 text-[9px] font-bold text-sky-300 transition hover:border-sky-500 disabled:opacity-50">
                  <RefreshCw size={11} /> GERAR CÓDIGO NOVO
                </button>
                <button disabled={!pairUrl || !view?.codeActive}
                  onClick={() => { void navigator.clipboard?.writeText(pairUrl).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => undefined); }}
                  className="flex items-center gap-1 rounded border border-slate-700 px-2 py-1 text-[9px] font-bold text-slate-400 transition hover:text-slate-200 disabled:opacity-40">
                  {copied ? <Check size={11} className="text-emerald-400" /> : <Copy size={11} />} COPIAR LINK
                </button>
                <button disabled={busy} onClick={() => void run(auxEndSession)}
                  className="flex items-center gap-1 rounded border border-red-900 px-2 py-1 text-[9px] font-bold text-red-400 transition hover:border-red-500 disabled:opacity-50">
                  <X size={11} /> ENCERRAR SESSÃO
                </button>
              </div>
            </div>
          </div>

          {pending.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[9px] font-black tracking-widest text-amber-300">
                ⚠ APARELHO PEDINDO PARA CONECTAR — só aprove se for seu
              </div>
              {pending.map(deviceRow)}
            </div>
          )}
          {approved.length > 0 && <div className="space-y-1.5">{approved.map(deviceRow)}</div>}
          {past.length > 0 && (
            <details>
              <summary className="cursor-pointer text-[9px] font-bold text-slate-500">
                aparelhos anteriores ({past.length})
              </summary>
              <div className="mt-1.5 space-y-1.5">{past.map(deviceRow)}</div>
            </details>
          )}
          {(view?.events ?? []).length > 0 && (
            <details>
              <summary className="cursor-pointer text-[9px] font-bold text-slate-500">
                registro de quem conectou
              </summary>
              <ul className="mt-1 space-y-0.5">
                {(view?.events ?? []).slice(0, 15).map((e) => (
                  <li key={e.id} className="text-[9px] leading-3.5 text-slate-500">
                    <span className="font-mono text-slate-600">
                      {new Date(e.createdAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
                    </span>{" "}
                    <b className="text-slate-400">{e.deviceName}</b> — {e.detail || e.kind}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      {error && <p className="mt-1.5 text-[10px] font-bold text-red-400">{error}</p>}
    </div>
  );
}
