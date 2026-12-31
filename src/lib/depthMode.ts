/** Sinal do polygonOffset p/ puxar uma superfície p/ a câmera.
 *  Convenção clássica do material: offset NEGATIVO puxa p/ a câmera.
 *  Com reverse-Z, o three (>= r183; projeto usa 0.186) JÁ inverte
 *  factor/units internamente em WebGLState.setPolygonOffset — inverter
 *  aqui também (como na v2.30) empurrava pista/pátio p/ BAIXO do
 *  terreno e o aeroporto sumia. Portanto: sempre negativo, em
 *  qualquer modo de profundidade. */
export function setPolygonOffsetSign(_reversedDepth: boolean) {
  // mantido p/ compatibilidade de chamada; o sinal não muda mais
}
/** magnitude positiva -> offset assinado p/ puxar p/ a câmera. */
export function pullOffset(magnitude: number) {
  return -Math.abs(magnitude);
}
