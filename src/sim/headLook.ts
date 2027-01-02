// Cabeça do piloto no cockpit (W/S/A/D): lógica pura do alvo e da
// suavização, sem THREE/DOM, para poder testar isolado.
//
// Semântica (pedido do Chris):
//   W = olhar p/ cima          A = olhar p/ esquerda   D = olhar p/ direita
//   S = chegar a cabeça p/ FRENTE (lean, aproximar do painel) — NÃO é
//       olhar p/ baixo.
// Combinações valem: S+W/A/D = lean + olhar; W+A/W+D = diagonal p/ cima.
// Ao soltar, tudo volta ao centro/posição normal com suavização
// exponencial (a mesma do A/D original: avança com taxa 9/s, volta com
// 7/s — retorno praticamente completo em <1 s, sem teleporte).
// Só a câmera se move — a aeronave não é afetada.
//
// Convenção do estado:
//   yaw   rad, > 0 = esquerda, < 0 = direita
//   pitch rad, > 0 = cima, < 0 = baixo (teclado só sobe; head tracking desce)
//   lean  0..1, fração do avanço máximo da cabeça p/ frente

/** guinada máxima da cabeça (~64° p/ cada lado, valor histórico do A/D) */
export const HEAD_YAW_MAX = 1.12;
/** olhar p/ cima com W: ~43° (teto do canopy / checar tráfego acima) */
export const HEAD_PITCH_UP_MAX = 0.75;
/** olhar p/ baixo (head tracking): ~36°, painel/pernas sem virar contorção */
export const HEAD_PITCH_DOWN_MAX = 0.62;
/**
 * Avanço máximo do lean (S) em metros: cabeça chega ~32 cm p/ frente,
 * o bastante p/ ler o painel de perto sem atravessar o glareshield
 * (o olho fica tipicamente a ~0,8–1 m dos instrumentos).
 */
export const HEAD_LEAN_MAX_M = 0.32;

/** taxa de suavização ao ir p/ um alvo fora do centro (1/s) */
export const HEAD_TURN_RATE = 9;
/** taxa de suavização ao voltar ao centro/posição normal ao soltar (1/s) */
export const HEAD_RETURN_RATE = 7;

export interface HeadLookState {
  yaw: number;
  pitch: number;
  lean: number;
}

export interface HeadLookKeys {
  /** A — olhar p/ esquerda */
  left: boolean;
  /** D — olhar p/ direita */
  right: boolean;
  /** W — olhar p/ cima */
  up: boolean;
  /** S — chegar a cabeça p/ frente (lean p/ o painel) */
  lean: boolean;
}

/**
 * Alvo da cabeça a partir das teclas seguradas. Eixos independentes:
 * combinações (W+A, S+D, S+W…) compõem; A+D se cancelam. S não mexe
 * no pitch — só no lean.
 */
export function headLookTarget(keys: HeadLookKeys): HeadLookState {
  return {
    yaw: (keys.left ? HEAD_YAW_MAX : 0) + (keys.right ? -HEAD_YAW_MAX : 0),
    pitch: keys.up ? HEAD_PITCH_UP_MAX : 0,
    lean: keys.lean ? 1 : 0,
  };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function stepAxis(current: number, target: number, dt: number): number {
  const rate = target !== 0 ? HEAD_TURN_RATE : HEAD_RETURN_RATE;
  return current + (target - current) * (1 - Math.exp(-rate * dt));
}

/**
 * Avança a cabeça um passo de dt segundos em direção ao alvo, com a mesma
 * suavização exponencial nos três eixos (cada eixo escolhe ir/voltar pelo
 * próprio alvo: soltar o S segurando o A desfaz só o lean). O resultado é
 * limitado aos tetos da cabeça mesmo se o estado vier fora.
 */
export function stepHeadLook(state: HeadLookState, target: HeadLookState, dt: number): HeadLookState {
  const step = Math.max(0, dt);
  return {
    yaw: clamp(stepAxis(state.yaw, target.yaw, step), -HEAD_YAW_MAX, HEAD_YAW_MAX),
    pitch: clamp(stepAxis(state.pitch, target.pitch, step), -HEAD_PITCH_DOWN_MAX, HEAD_PITCH_UP_MAX),
    lean: clamp(stepAxis(state.lean, target.lean, step), 0, 1),
  };
}
