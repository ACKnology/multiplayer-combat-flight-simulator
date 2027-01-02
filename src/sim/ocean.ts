// Oceano realista (A/B do Chris, proposta de 27/12/2026): de aeronave o
// mar NÃO é espelho de céu — é superfície fosca que espalha a luz, com a
// cor da água por profundidade/distância da costa e, no máximo, o brilho
// do Sol espalhado pelas ondulações (glint). Reflexo de céu só de raspão,
// perto do horizonte (Fresnel).
//
// Este módulo é PURO (sem THREE): modos, parâmetros de material e as
// curvas que o shader do world.ts espelha em GLSL — testável em node.
// Os números aqui e no GLSL têm que andar juntos.

/** Modos do seletor "Oceano" nas Opções, trocáveis em voo:
 *  - realista: novo (padrão) — fosco, cor/alfa por distância da costa
 *    (máscara de oceano do terreno), espuma na linha de contato,
 *    ondulações procedurais em duas escalas rolando em sentidos
 *    opostos quebrando o glint do Sol, Fresnel só de raspão;
 *  - fosco: o plano da etapa 8 (roughness 0,45, opacity 0,42);
 *  - espelho: o clássico pré-etapa 8 (roughness 0,07, metalness 0,1,
 *    opacity 0,5) — a "placa polida" que o Chris reclamou;
 *  - satelite: sem plano — a água é a textura de satélite dos tiles
 *    (o disco do horizonte distante continua fechando o fundo). */
export type OceanMode = "realista" | "fosco" | "espelho" | "satelite";

export const OCEAN_MODES: readonly OceanMode[] = ["realista", "fosco", "espelho", "satelite"];

export const DEFAULT_OCEAN_MODE: OceanMode = "realista";

export function sanitizeOceanMode(v: unknown): OceanMode {
  return v === "fosco" || v === "espelho" || v === "satelite" || v === "realista"
    ? v
    : DEFAULT_OCEAN_MODE;
}

export interface OceanMaterialParams {
  roughness: number;
  metalness: number;
  envMapIntensity: number;
  /** opacity base do material (o modo realista modula o alfa no shader) */
  opacity: number;
  normalScale: number;
  planeVisible: boolean;
}

export function oceanMaterialParams(mode: OceanMode): OceanMaterialParams {
  switch (mode) {
    case "realista":
      // fosco de verdade: sem metal, ambiente quase nulo olhando de cima;
      // o glint vem da luz direcional do Sol sobre as ondulações
      return { roughness: 0.38, metalness: 0, envMapIntensity: 0.08, opacity: 1, normalScale: 0, planeVisible: true };
    case "fosco":
      return { roughness: 0.45, metalness: 0, envMapIntensity: 0.2, opacity: 0.42, normalScale: 0.55, planeVisible: true };
    case "espelho":
      return { roughness: 0.07, metalness: 0.1, envMapIntensity: 1, opacity: 0.5, normalScale: 0.35, planeVisible: true };
    case "satelite":
      return { roughness: 0.45, metalness: 0, envMapIntensity: 0.2, opacity: 0.42, normalScale: 0.55, planeVisible: false };
  }
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
export const oceanSmooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** 0 = raso (junto à costa), 1 = fundo/mar aberto, pela distância da
 *  costa da máscara de oceano (a rampa da plataforma vai até ~400 m; a
 *  cor continua escurecendo até ~900 m). */
export function oceanDepthK(shoreDistM: number): number {
  return oceanSmooth(0, 900, Math.max(0, shoreDistM));
}

/** Alfa do plano no modo realista: raso transparente (a areia/textura de
 *  satélite aparece), fundo quase opaco; sobre terra (peso da máscara
 *  ~0) some por completo — a transição da costa é suave, sem invadir a
 *  praia nem disputar profundidade com ela. */
export function oceanAlpha(shoreDistM: number, maskWeight: number, farK = 0): number {
  const depthK = oceanDepthK(shoreDistM);
  // mar fundo/aberto OPACO: alfa < 1 deixava os tiles azul-claro de
  // oceano vazarem como retângulos (Mar do Japão, 02/01/2027)
  let alpha = 0.34 + (1 - 0.34) * depthK;
  alpha += (1 - alpha) * clamp01(farK);
  return alpha * oceanSmooth(0.08, 0.55, clamp01(maskWeight));
}

/** Espuma só na linha de contato (primeiros ~90 m) e só onde a máscara
 *  já é água; some com a distância p/ não cintilar de altitude. */
export function oceanFoamK(shoreDistM: number, maskWeight: number, distM: number): number {
  const band = (1 - oceanSmooth(0, 90, Math.max(0, shoreDistM))) * oceanSmooth(0.35, 0.75, clamp01(maskWeight));
  return band * (1 - oceanSmooth(4000, 12000, Math.max(0, distM)));
}

/** Fresnel de Schlick p/ água (F0≈0,02): olhando p/ baixo quase nada de
 *  céu; de raspão (cosV→0) o reflexo aparece, como no mar de verdade. */
export function oceanFresnel(cosView: number): number {
  const c = clamp01(cosView);
  return 0.02 + 0.98 * Math.pow(1 - c, 5);
}

/** Detalhe das ondulações some com a distância (de 10 km o mar é liso,
 *  só variação ampla de tom + glint espalhado). */
export function oceanRippleFade(distM: number): number {
  return 1 - oceanSmooth(1200, 9000, Math.max(0, distM));
}

/** Snap do plano do mar que segue a câmera: múltiplo exato do período
 *  das ondulações procedurais (vetores de onda inteiros sobre 1024 m) e
 *  do período do normal map (16 m), então o padrão não nada nem salta
 *  quando o plano reposiciona — inclusive em voo longo, longe da origem. */
export const OCEAN_SNAP_M = 1024;
export const OCEAN_NORMAL_PERIOD_M = 16;
/** repeat do normal map no plano de 140 km p/ período de 16 m */
export const OCEAN_NORMAL_REPEAT = 140000 / OCEAN_NORMAL_PERIOD_M;

/** Raio do disco do plano do mar (segue a câmera). Era um QUADRADO de
 *  140 km: de altitude (13 mil pés no litoral do Rio) a borda reta do
 *  quadrado aparecia como um retângulo esbranquiçado no mar — o plano,
 *  já lavado pelo fog/Fresnel, terminava de repente contra o disco do
 *  horizonte, que usava OUTRA curva de haze. Agora o plano é circular
 *  e o alfa some em degradê radial longo antes da borda, revelando o
 *  disco do horizonte, que mistura p/ a MESMA cor de fog pela MESMA
 *  curva FogExp2 da cena: o fog só "acaba" no horizonte, sem limite
 *  visível (pedido do Chris). */
export const OCEAN_PLANE_RADIUS_M = 70000;
export const OCEAN_EDGE_FADE_START_M = 52000;
export const OCEAN_EDGE_FADE_END_M = 68500;

/** 1 = plano cheio, 0 = sumiu (só o disco do horizonte). Degradê
 *  radial de ~16 km: nenhuma borda, em nenhuma direção. */
export function oceanEdgeFade(distM: number): number {
  return 1 - oceanSmooth(OCEAN_EDGE_FADE_START_M, OCEAN_EDGE_FADE_END_M, Math.max(0, distM));
}
