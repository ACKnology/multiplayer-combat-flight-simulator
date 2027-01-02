// Versao semantica do simulador (major.minor.patch) + identificador da
// publicacao, exibidos ao lado do nome na tela de abertura do hangar.
//
// COMO INCREMENTAR A VERSAO (edite so a constante APP_VERSION abaixo):
// - patch (2.2.0 -> 2.1.1): correcao de bug, ajuste fino, sem novidade.
// - minor (2.2.0 -> 2.2.0): funcionalidade nova compativel; zera o patch.
// - major (2.2.0 -> 3.0.0): mudanca grande/incompativel; zera minor e patch.
//
// O hash curto do commit continua ao lado para conferencia exata da
// publicacao: na Vercel, next.config.ts injeta NEXT_PUBLIC_BUILD_* a partir
// das variaveis de sistema do deploy (VERCEL_GIT_COMMIT_SHA etc.), entao o
// hash muda a cada publicacao e bate com o commit publicado.
// Fora da Vercel (dev local) o hash cai para "dev".
//
// LOG DE ATUALIZACOES: toda nova versao entra no historico exibido no
// hangar. No MESMO commit que sobe o APP_VERSION, adicione a entrada nova
// no topo de CHANGELOG_ENTRIES (src/lib/changelog.ts) e do CHANGELOG.md
// da raiz. Instrucoes completas no cabecalho de src/lib/changelog.ts.

/** Versao semantica atual do simulador. */
export const APP_VERSION = "2.75.0";

export interface BuildInfo {
  /** Rotulo curto exibido ao lado do nome, ex.: "v2.2.0 · 722514d · teste". */
  label: string;
  /** Texto completo para tooltip, com o SHA inteiro quando houver. */
  title: string;
}

export function formatBuildInfo(
  sha: string | undefined,
  ref: string | undefined,
  env: string | undefined,
  version: string = APP_VERSION,
): BuildInfo {
  const cleanSha = (sha ?? "").trim();
  const cleanRef = (ref ?? "").trim();
  const cleanEnv = (env ?? "").trim();
  const cleanVersion = (version ?? "").trim() || APP_VERSION;
  if (!cleanSha) {
    return {
      label: `v${cleanVersion} · dev`,
      title: `Versao ${cleanVersion} · desenvolvimento local (sem commit publicado)`,
    };
  }
  const short = cleanSha.slice(0, 7);
  const parts = [`v${cleanVersion}`, short];
  if (cleanRef) parts.push(cleanRef);
  const titleParts = [`Versao ${cleanVersion}`, `commit ${cleanSha}`];
  if (cleanRef) titleParts.push(`branch ${cleanRef}`);
  if (cleanEnv) titleParts.push(`ambiente ${cleanEnv}`);
  return { label: parts.join(" · "), title: titleParts.join(" · ") };
}

export const BUILD_INFO: BuildInfo = formatBuildInfo(
  process.env.NEXT_PUBLIC_BUILD_SHA,
  process.env.NEXT_PUBLIC_BUILD_REF,
  process.env.NEXT_PUBLIC_BUILD_ENV,
);
