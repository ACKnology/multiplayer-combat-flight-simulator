/**
 * Máquina de estados de versões (PRD 03 §12) — pura, sem I/O, testada isoladamente.
 *
 *   draft ──validar──► validated ──ativar──► active
 *     │                   ▲   │                │ (outra versão ativada)
 *     └──validar(falha)─► invalid ◄─revalidar──┘ → validated
 *
 * Regras:
 *  - somente `validated` pode virar `active` (uma versão inválida NUNCA substitui a ativa);
 *  - ativar uma nova versão rebaixa a ativa anterior para `validated` (não apaga nada);
 *  - rollback = reativar a versão `validated` ativada mais recentemente antes da atual.
 */
export type VersionStatus = "draft" | "validated" | "active" | "invalid";
export const VERSION_STATUSES: VersionStatus[] = ["draft", "validated", "active", "invalid"];

export interface VersionLike {
  version: number;
  status: VersionStatus;
  /** epoch ms da última ativação; null = nunca ativada */
  activatedAt: number | null;
}

export function canActivate(v: VersionLike | null | undefined): { ok: boolean; reason?: string } {
  if (!v) return { ok: false, reason: "versão inexistente" };
  if (v.status === "active") return { ok: true };
  if (v.status !== "validated") return { ok: false, reason: `versão ${v.version} está "${v.status}" — somente versões validadas podem ser ativadas` };
  return { ok: true };
}

export function canValidate(v: VersionLike | null | undefined): { ok: boolean; reason?: string } {
  if (!v) return { ok: false, reason: "versão inexistente" };
  if (v.status === "active") return { ok: false, reason: "a versão ativa não pode ser revalidada; ative outra versão antes" };
  return { ok: true };
}

/** Resultado da validação → novo status (nunca promove direto a active). */
export function statusAfterValidation(ok: boolean): VersionStatus {
  return ok ? "validated" : "invalid";
}

export interface StatusChange {
  version: number;
  status: VersionStatus;
  activatedAt?: number;
}

/** Mudanças necessárias para ativar `target` (idempotente). */
export function planActivation(versions: VersionLike[], target: number, now: number): StatusChange[] {
  const t = versions.find((v) => v.version === target);
  const chk = canActivate(t);
  if (!chk.ok) throw new Error(chk.reason);
  if (t!.status === "active") return [];
  const changes: StatusChange[] = [];
  for (const v of versions) if (v.status === "active" && v.version !== target) changes.push({ version: v.version, status: "validated" });
  changes.push({ version: target, status: "active", activatedAt: now });
  return changes;
}

/** Versão para a qual o rollback retorna (a validada ativada mais recentemente). */
export function pickRollbackTarget(versions: VersionLike[]): VersionLike | null {
  const candidates = versions.filter((v) => v.status === "validated" && v.activatedAt !== null);
  if (!candidates.length) return null;
  return candidates.reduce((a, b) => ((b.activatedAt ?? 0) > (a.activatedAt ?? 0) ? b : a));
}

export function applyChanges<T extends VersionLike>(versions: T[], changes: StatusChange[]): T[] {
  return versions.map((v) => {
    const c = changes.find((x) => x.version === v.version);
    return c ? { ...v, status: c.status, activatedAt: c.activatedAt ?? v.activatedAt } : v;
  });
}
