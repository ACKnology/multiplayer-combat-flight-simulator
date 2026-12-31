/** Sinal do polygonOffset conforme o modo de profundidade do renderer.
 *  No depth clássico, offset NEGATIVO puxa a superfície p/ a câmera
 *  (vence o empate). Com reverse-Z (engine, anti-flickering do oceano)
 *  a ordem inverte e o mesmo efeito pede offset POSITIVO — o three
 *  (0.186) não inverte sozinho em setPolygonOffset. O engine fixa o
 *  sinal logo após criar o renderer, antes de construir o mundo;
 *  telas sem reverse-Z (ex.: Inspector) ficam no clássico (-1). */
let sign = -1;
export function setPolygonOffsetSign(reversedDepth: boolean) {
  sign = reversedDepth ? 1 : -1;
}
/** magnitude positiva -> offset assinado p/ puxar p/ a câmera. */
export function pullOffset(magnitude: number) {
  return sign * Math.abs(magnitude);
}
