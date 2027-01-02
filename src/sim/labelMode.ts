// Etiquetas/tags no cenário 3D (Chris, 02/01/2027): DESLIGADAS por
// padrão, com opção persistente nas Opções — navios, aviões ou ambos.
// Vale só p/ as etiquetas do cenário 3D (sprites sobre aeronaves e
// navios); mapa e radar continuam como estão, com os toggles próprios.
//
// Quem já tinha etiqueta ligada: antes desta opção o estado das tags
// 3D não era persistido (nascia ligado a cada sessão, tecla T), então
// ninguém tem escolha salva p/ preservar — o padrão novo (tudo
// desligado) vale p/ todo mundo até escolher nas Opções ou apertar T.

export type LabelMode = "off" | "ships" | "planes" | "both";

export const LABEL_MODES: readonly LabelMode[] = ["off", "ships", "planes", "both"];

/** Qualquer valor salvo estranho/ausente vira o padrão: desligado. */
export function normalizeLabelMode(v: unknown): LabelMode {
  return v === "ships" || v === "planes" || v === "both" ? v : "off";
}

export function planeLabelsOn(mode: LabelMode): boolean {
  return mode === "planes" || mode === "both";
}

export function shipLabelsOn(mode: LabelMode): boolean {
  return mode === "ships" || mode === "both";
}

/** Tecla T / botão TAGS: cicla desligado → ambos → aviões → navios. */
export function nextLabelMode(mode: LabelMode): LabelMode {
  switch (mode) {
    case "off": return "both";
    case "both": return "planes";
    case "planes": return "ships";
    case "ships": return "off";
  }
}

export function labelModeLabel(mode: LabelMode): string {
  switch (mode) {
    case "off": return "DESLIGADAS";
    case "ships": return "NAVIOS";
    case "planes": return "AVIÕES";
    case "both": return "AMBOS";
  }
}
