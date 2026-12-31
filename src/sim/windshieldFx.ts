// Chuva no para-brisa (visual): quad em clip-space por cima da
// cena (só na visão de cabine), shader de gotas em duas camadas —
// microgotas paradas molhando o vidro + gotas que escorrem com
// rastro. A direção/velocidade do escorrimento vem da física pura
// (windshieldRain.ts): gravidade p/ baixo parado, fluxo de ar
// arrastando p/ trás (cima e p/ os lados) em voo, sumindo na borda.
// Custo: um passe fullscreen leve, só quando o vidro está molhado.

import * as THREE from "three";

const FRAG = /* glsl */ `
uniform float uTime;
uniform float uWet;    // 0..1 molhado do vidro
uniform float uRain;   // 0..1 chuva atingindo agora
uniform float uDir;    // -1 escorre p/ baixo, +1 p/ trás/cima
uniform float uSpeed;  // 0..1 velocidade do escorrimento
uniform float uAspect;
varying vec2 vUv;

float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

// camada de gotas que escorrem: grade de células, cada uma com uma
// gota que nasce, corre no sentido do fluxo deixando rastro e some.
float runningLayer(vec2 uv, float scale, float seed, float density){
  vec2 p = vec2(uv.x * uAspect, uv.y) * scale;
  // cisalhamento p/ fora: quanto mais p/ trás (cima), mais abre p/ os lados
  p.x += (uv.x - 0.5) * uv.y * scale * 0.55 * max(uDir, 0.0);
  vec2 id = floor(p);
  vec2 f = fract(p);
  float rnd = hash(id + seed);
  if (rnd > density) return 0.0;
  float lane = 0.25 + 0.5 * hash(id + seed + 7.0);   // posição x na célula
  float phase = hash(id + seed + 13.0);
  float rate = (0.10 + 0.22 * hash(id + seed + 21.0)) * (0.25 + uSpeed * 1.6);
  float prog = fract(uTime * rate + phase);           // 0..1 vida da gota
  // y da cabeça: nasce num lado e corre p/ o outro conforme uDir
  float headY = uDir >= 0.0 ? prog * 1.25 - 0.12 : 1.12 - prog * 1.25;
  float wob = sin(prog * 22.0 + rnd * 40.0) * 0.03 * (1.0 - uSpeed * 0.6);
  float dx = f.x - lane - wob;
  float dy = (f.y - headY) * sign(uDir + 0.001);      // >0 atrás da cabeça
  float width = 0.045 + 0.05 * hash(id + seed + 31.0);
  float head = exp(-(dx * dx) / (width * width)) * exp(-max(dy, 0.0) * 2.0) * step(-0.06, dy);
  float trailLen = 0.25 + uSpeed * 0.75;
  float trail = exp(-(dx * dx) / (width * width * 0.35)) *
                exp(-max(dy, 0.0) / trailLen) * step(0.0, dy);
  float life = smoothstep(0.0, 0.08, prog) * (1.0 - smoothstep(0.82, 1.0, prog));
  return (head * 1.0 + trail * 0.45) * life;
}

// microgotas paradas: o vidro molhado entre as gotas que correm.
float staticLayer(vec2 uv, float scale, float seed, float density){
  vec2 p = vec2(uv.x * uAspect, uv.y) * scale;
  vec2 id = floor(p);
  vec2 f = fract(p) - 0.5;
  float rnd = hash(id + seed);
  if (rnd > density) return 0.0;
  vec2 c = vec2(hash(id + seed + 3.0), hash(id + seed + 5.0)) - 0.5;
  float d = length(f - c * 0.6);
  float r = 0.06 + 0.10 * hash(id + seed + 9.0);
  return smoothstep(r, r * 0.35, d);
}

void main(){
  if (uWet < 0.01) discard;
  vec2 uv = vUv;
  float dens = uWet * (0.35 + 0.65 * uRain);
  float a = 0.0;
  a += runningLayer(uv, 9.0, 0.0, dens * 0.85) * 0.85;
  a += runningLayer(uv, 15.0, 47.0, dens * 0.7) * 0.6;
  a += staticLayer(uv, 34.0, 91.0, uWet * 0.8) * 0.35;
  a += staticLayer(uv, 58.0, 137.0, uWet * 0.65) * 0.22;
  // some nas bordas do vidro (a gota sai do para-brisa)
  float edge = smoothstep(0.0, 0.06, uv.x) * smoothstep(1.0, 0.94, uv.x) *
               smoothstep(0.0, 0.05, uv.y) * smoothstep(1.0, 0.95, uv.y);
  a *= edge * uWet;
  if (a < 0.004) discard;
  // gota = refração: centro levemente escuro, brilho no topo
  vec3 col = mix(vec3(0.10, 0.12, 0.14), vec3(0.85, 0.92, 1.0), clamp(a, 0.0, 1.0));
  gl_FragColor = vec4(col, clamp(a, 0.0, 1.0) * 0.55);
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
  }) {
    this.mesh.visible = o.visible && o.wet01 > 0.01;
    if (!this.mesh.visible) return;
    this.uniforms.uTime.value = o.timeS;
    this.uniforms.uWet.value = o.wet01;
    this.uniforms.uRain.value = o.rain01;
    this.uniforms.uDir.value = o.flowDir;
    this.uniforms.uSpeed.value = o.flowSpeed01;
    this.uniforms.uAspect.value = o.aspect;
  }
}
