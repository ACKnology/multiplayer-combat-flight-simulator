// Identificador da versao publicada, embutido no build.
// Na Vercel, next.config.ts injeta NEXT_PUBLIC_BUILD_* a partir das
// variaveis de sistema do deploy (VERCEL_GIT_COMMIT_SHA etc.), entao o
// identificador muda a cada publicacao e bate com o commit publicado.
// Fora da Vercel (dev local) cai para "dev".

export interface BuildInfo {
  /** Rotulo curto exibido ao lado do nome, ex.: "v.722514d · teste". */
  label: string;
  /** Texto completo para tooltip, com o SHA inteiro quando houver. */
  title: string;
}

export function formatBuildInfo(
  sha: string | undefined,
  ref: string | undefined,
  env: string | undefined,
): BuildInfo {
  const cleanSha = (sha ?? "").trim();
  const cleanRef = (ref ?? "").trim();
  const cleanEnv = (env ?? "").trim();
  if (!cleanSha) {
    return {
      label: "v.dev",
      title: "Versao de desenvolvimento local (sem commit publicado)",
    };
  }
  const short = cleanSha.slice(0, 7);
  const parts = [`v.${short}`];
  if (cleanRef) parts.push(cleanRef);
  const titleParts = [`Commit ${cleanSha}`];
  if (cleanRef) titleParts.push(`branch ${cleanRef}`);
  if (cleanEnv) titleParts.push(`ambiente ${cleanEnv}`);
  return { label: parts.join(" · "), title: titleParts.join(" · ") };
}

export const BUILD_INFO: BuildInfo = formatBuildInfo(
  process.env.NEXT_PUBLIC_BUILD_SHA,
  process.env.NEXT_PUBLIC_BUILD_REF,
  process.env.NEXT_PUBLIC_BUILD_ENV,
);
