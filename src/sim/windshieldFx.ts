// Chuva no para-brisa (visual): gotas NO VIDRO, do lado de fora —
// não chuva dentro da cabine (correção do Chris, 31/12/2026).
// Restaurado após remoção indevida: as gotas continuam existindo,
// só dentro do desenho do para-brisa e acima do painel.
//
// O efeito é um quad em clip-space só na visão de cabine, mas as
// gotas existem apenas dentro do desenho do para-brisa: uma máscara
// em arco (laterais curvas de coluna, topo em arco de canopy, base
// sobre o glareshield) com vedação escura na borda, para a gota
// parar na borracha do vidro. Fora da máscara — cantos da tela,
// laterais, abaixo do glareshield — não há gota nenhuma. A máscara
// acompanha a cabeça (olhar p/ esquerda desloca o para-brisa p/ a
// direita da tela; olhar p/ cima abaixa o arco), como vidro de
// verdade à frente do piloto.
//
// Aparência de gota sobre vidro: corpo translúcido que escurece/
// refrata, pontinho de brilho especular deslocado e rastro fino —
// nada de risco branco opaco voando na cabine. Um véu bem leve de
// vidro molhado dentro da máscara amarra as gotas à superfície.
// Direção/velocidade do escorrimento: física pura em
// windshieldRain.ts (gravidade p/ baixo parado, fluxo arrastando
// p/ trás em voo). Custo: um passe fullscreen leve, só molhado.
//
// Detecção do vidro: na cabine padrão o modelo fica escondido (só
// o painel 2D), então não há malha de vidro p/ projetar — a máscara
// desenhada é o para-brisa. Com GLB de olho configurado no
// Inspector, o nó do canopy já é detectável automaticamente pelo
// nome (canopy/cockpit/cabine, findPartNode no engine); identificar
// o vidro no Inspector só seria necessário num modelo sem nome
// nenhum no nó e fundido ao resto — aí a máscara continua valendo.

import * as THREE from "three";

const FRAG = /* glsl */ `
uniform float uTime;
uniform float uWet;    // 0..1 molhado do vidro
uniform float uRain;   // 0..1 chuva atingindo agora
uniform float uDir;    // -1 escorre p/ baixo, +1 p/ trás/cima
uniform float uSpeed;  // 0..1 velocidade do escorrimento
uniform float uAspect;
uniform vec2 uHead;    // deslocamento da máscara com a cabeça (uv)
varying vec2 vUv;

float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

/**
 * Desenho do para-brisa: 1 dentro do vidro, 0 fora, borda suave na
 * vedação. Arco de canopy: laterais que estreitam subindo, topo
 * curvo, base sobre o glareshield com cantos levantados.
 */
float glassMask(vec2 uv){
  vec2 p = uv - uHead;
  float qx = (p.x - 0.5) * uAspect;          // x corrigido pelo aspecto
  float halfW = mix(0.72, 0.54, smoothstep(0.16, 1.0, p.y));
  float side = 1.0 - smoothstep(halfW - 0.045, halfW, abs(qx));
  float yBot = 0.21 + 0.08 * pow(min(abs(qx) / 0.72, 1.0), 2.0);
  float yTop = 0.965 - 0.10 * pow(min(abs(qx) / 0.72, 1.0), 2.5);
  float vert = smoothstep(yBot - 0.012, yBot + 0.035, p.y) *
               (1.0 - smoothstep(yTop - 0.035, yTop + 0.012, p.y));
  return side * vert;
}

// camada de gotas que escorrem NO vidro: grade de células, cada uma
// com uma gota que nasce, corre no sentido do fluxo deixando rastro
// fino e some na vedação. Devolve (corpo, brilho especular).
vec2 runningLayer(vec2 uv, float scale, float seed, float density){
  vec2 p = vec2(uv.x * uAspect, uv.y) * scale;
  // cisalhamento p/ fora: quanto mais p/ trás (cima), mais abre p/ os lados
  p.x += (uv.x - 0.5) * uv.y * scale * 0.55 * max(uDir, 0.0);
  vec2 id = floor(p);
  vec2 f = fract(p);
  float rnd = hash(id + seed);
  if (rnd > density) return vec2(0.0);
  float lane = 0.25 + 0.5 * hash(id + seed + 7.0);   // posição x na célula
  float phase = hash(id + seed + 13.0);
  float rate = (0.08 + 0.18 * hash(id + seed + 21.0)) * (0.25 + uSpeed * 1.5);
  float prog = fract(uTime * rate + phase);           // 0..1 vida da gota
  float headY = uDir >= 0.0 ? prog * 1.25 - 0.12 : 1.12 - prog * 1.25;
  float wob = sin(prog * 22.0 + rnd * 40.0) * 0.025 * (1.0 - uSpeed * 0.6);
  float dx = f.x - lane - wob;
  float dy = (f.y - headY) * sign(uDir + 0.001);      // >0 atrás da cabeça
  float width = 0.030 + 0.035 * hash(id + seed + 31.0);
  float head = exp(-(dx * dx) / (width * width)) * exp(-max(dy, 0.0) * 2.4) * step(-0.05, dy);
  float trailLen = 0.18 + uSpeed * 0.55;
  float trail = exp(-(dx * dx) / (width * width * 0.22)) *
                exp(-max(dy, 0.0) / trailLen) * step(0.0, dy);
  float life = smoothstep(0.0, 0.08, prog) * (1.0 - smoothstep(0.82, 1.0, prog));
  // brilho: pontinho especular deslocado da cabeça, como luz no vidro
  float spec = exp(-(pow(dx + width * 0.55, 2.0) + pow(dy + 0.035, 2.0)) / (width * width * 0.30));
  return vec2((head + trail * 0.32) * life, spec * life);
}

// microgotas paradas: o vidro molhado entre as gotas que correm.
vec2 staticLayer(vec2 uv, float scale, float seed, float density){
  vec2 p = vec2(uv.x * uAspect, uv.y) * scale;
  vec2 id = floor(p);
  vec2 f = fract(p) - 0.5;
  float rnd = hash(id + seed);
  if (rnd > density) return vec2(0.0);
  vec2 c = (vec2(hash(id + seed + 3.0), hash(id + seed + 5.0)) - 0.5) * 0.6;
  float d = length(f - c);
  float r = 0.045 + 0.075 * hash(id + seed + 9.0);
  float body = 1.0 - smoothstep(r * 0.35, r, d);
  float spec = 1.0 - smoothstep(0.0, r * 0.45, length(f - c - vec2(-r * 0.35, r * 0.35)));
  return vec2(body, spec);
}

void main(){
  if (uWet < 0.01) discard;
  vec2 uv = vUv;
  float mask = glassMask(uv);
  if (mask < 0.003) discard;              // fora do vidro: nada
  float dens = uWet * (0.30 + 0.70 * uRain);
  vec2 a = vec2(0.0);
  a += runningLayer(uv, 11.0, 0.0, dens * 0.80) * 0.80;
  a += runningLayer(uv, 19.0, 47.0, dens * 0.65) * 0.55;
  a += staticLayer(uv, 48.0, 91.0, uWet * 0.75) * 0.30;
  a += staticLayer(uv, 84.0, 137.0, uWet * 0.60) * 0.18;
  a *= mask * uWet;
  // véu de vidro molhado: só dentro do desenho do para-brisa
  float veil = mask * uWet * 0.025;
  // vedação/borracha na borda do vidro: faixa escura onde a máscara cai
  float seal = mask * (1.0 - smoothstep(0.55, 0.98, mask)) * 0.38;
  float alpha = clamp(a.x * 0.32 + a.y * 0.40 + veil + seal, 0.0, 1.0);
  if (alpha < 0.004) discard;
  // cor de gota sobre vidro: corpo azul-acinzentado translúcido que
  // refrata a cena, brilho claro só no pontinho especular
  vec3 col = vec3(0.16, 0.20, 0.24);
  col = mix(col, vec3(0.75, 0.84, 0.92), clamp(a.y * 1.6, 0.0, 1.0));
  col = mix(col, vec3(0.05, 0.06, 0.07), clamp(seal * 1.8, 0.0, 1.0));
  gl_FragColor = vec4(col, alpha);
}
`;

export class WindshieldRainFx {
  readonly mesh: THREE.Mesh;
  private uniforms: Record<string, THREE.IUniform>;

  constructor(scene: THREE.Scene) {
    this.uniforms = {
      uTime: { value: 0 },
      uWet: { value: 0 },
      uRain: { value: 0 },
      uDir: { value: -1 },
      uSpeed: { value: 0 },
      uAspect: { value: 1.7 },
      uHead: { value: new THREE.Vector2(0, 0) },
    };
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(
      new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3,
    ));
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main(){ vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
      `,
      fragmentShader: FRAG,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 900;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  update(o: {
    timeS: number; wet01: number; rain01: number;
    flowDir: number; flowSpeed01: number; aspect: number; visible: boolean;
    /** cabeça do piloto: yaw >0 olha p/ esquerda, pitch >0 p/ cima */
    headYaw?: number; headPitch?: number;
  }) {
    this.mesh.visible = o.visible && o.wet01 > 0.01;
    if (!this.mesh.visible) return;
    this.uniforms.uTime.value = o.timeS;
    this.uniforms.uWet.value = o.wet01;
    this.uniforms.uRain.value = o.rain01;
    this.uniforms.uDir.value = o.flowDir;
    this.uniforms.uSpeed.value = o.flowSpeed01;
    this.uniforms.uAspect.value = o.aspect;
    // o para-brisa é fixo na aeronave: olhar p/ esquerda desloca o
    // desenho do vidro p/ a direita da tela, olhar p/ cima o abaixa
    (this.uniforms.uHead.value as THREE.Vector2).set(
      (o.headYaw ?? 0) * 0.24,
      -(o.headPitch ?? 0) * 0.30,
    );
  }
}
