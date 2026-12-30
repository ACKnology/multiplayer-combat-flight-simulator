import type { NextConfig } from "next";

// Embute a identidade do deploy no bundle do cliente para a tela de
// abertura mostrar a versao publicada (muda a cada publicacao).
// As variaveis VERCEL_* sao fornecidas pela Vercel no build; localmente
// ficam vazias e a UI mostra "v.dev".
const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_BUILD_SHA: process.env.VERCEL_GIT_COMMIT_SHA ?? "",
    NEXT_PUBLIC_BUILD_REF: process.env.VERCEL_GIT_COMMIT_REF ?? "",
    NEXT_PUBLIC_BUILD_ENV: process.env.VERCEL_ENV ?? "",
  },
};

export default nextConfig;
