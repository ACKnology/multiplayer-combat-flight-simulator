import * as THREE from "three";

/**
 * Precipitação ao redor da câmera.
 *
 * Chuva (refeita a pedido do Chris, 31/12/2026): nada de riscos
 * longos, rápidos e todos paralelos — parecia paralelogramos
 * cruzados no céu e no chão. Agora é um spray de água FINO e
 * DIFUSO, quase uma nuvenzinha fraquinha sem forma definida:
 *  - cada gota cai na sua velocidade terminal realista (6,5–11 m/s,
 *    não 24), com fator de vento, fase de rajada e inclinação
 *    próprios — ângulos e velocidades variam gota a gota;
 *  - o risco é curtíssimo (0,1–1,1 m, conforme a velocidade
 *    relativa) e desvanece da cabeça p/ a cauda, sem forma
 *    geométrica visível;
 *  - alfa baixo, com fade perto da câmera e ao longe;
 *  - uma névoa de gotículas macias por cima dá o corpo difuso.
 * Neve e granizo seguem como partículas.
 */
export class Precip {
  private rain: THREE.LineSegments;
  private mist: THREE.Points;
  private snow: THREE.Points;
  private hailPts: THREE.Points;
  private hp = new Float32Array(900 * 3);
  hail = 0; // 0..1 intensidade do granizo (junto da chuva)
  private rp = new Float32Array(3200 * 3);
  private rv: Float32Array;
  private ra: Float32Array;
  /** por gota: velocidade de queda, fator de vento, fase, alfa, comprimento */
  private rSpeed = new Float32Array(3200);
  private rWindF = new Float32Array(3200);
  private rPhase = new Float32Array(3200);
  private rAlpha = new Float32Array(3200);
  private rLenF = new Float32Array(3200);
  private mp = new Float32Array(1300 * 3);
  private sp = new Float32Array(2200 * 3);
  private N = 3200;
  private M = 1300;
  private S = 2200;
  private box = 100;
  private t = 0;
  mode: "none" | "rain" | "snow" = "none";
  intensity = 0;
  private wind = new THREE.Vector3();
  private rainUniforms: Record<string, THREE.IUniform>;
  private mistUniforms: Record<string, THREE.IUniform>;

  constructor(scene: THREE.Scene) {
    for (let i = 0; i < this.N; i++) {
      this.rp[i * 3] = (Math.random() - 0.5) * this.box;
      this.rp[i * 3 + 1] = (Math.random() - 0.5) * this.box;
      this.rp[i * 3 + 2] = (Math.random() - 0.5) * this.box;
      this.rSpeed[i] = 6.5 + Math.random() * 4.5;
      this.rWindF[i] = 0.35 + Math.random() * 0.55;
      this.rPhase[i] = Math.random() * Math.PI * 2;
      this.rAlpha[i] = 0.25 + Math.random() * 0.75;
      this.rLenF[i] = 0.5 + Math.random() * 0.9;
    }
    for (let i = 0; i < this.M * 3; i++) this.mp[i] = (Math.random() - 0.5) * this.box;
    for (let i = 0; i < this.S * 3; i++) this.sp[i] = (Math.random() - 0.5) * this.box;
    this.rv = new Float32Array(this.N * 6);
    this.ra = new Float32Array(this.N * 2);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(this.rv, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("aAlpha", new THREE.BufferAttribute(this.ra, 1).setUsage(THREE.DynamicDrawUsage));
    this.rainUniforms = {
      uColor: { value: new THREE.Color(0.78, 0.85, 0.92) },
      uOpacity: { value: 0.2 },
      // fade perto da câmera: fora 1,2–6 m; na cabine 7–16 m, p/
      // nenhuma gota do ambiente aparecer dentro do cockpit
      uNearFade: { value: new THREE.Vector2(1.2, 6.0) },
    };
    const rainMat = new THREE.ShaderMaterial({
      uniforms: this.rainUniforms,
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
        attribute float aAlpha;
        varying float vA; varying float vDist;
        #include <logdepthbuf_pars_vertex>
        void main() {
          vA = aAlpha;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          vDist = -mvPosition.z;
          gl_Position = projectionMatrix * mvPosition;
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor; uniform float uOpacity; uniform vec2 uNearFade;
        varying float vA; varying float vDist;
        #include <logdepthbuf_pars_fragment>
        void main() {
          #include <logdepthbuf_fragment>
          float fade = smoothstep(uNearFade.x, uNearFade.y, vDist) * (1.0 - smoothstep(34.0, 58.0, vDist));
          float a = vA * uOpacity * fade;
          if (a < 0.003) discard;
          gl_FragColor = vec4(uColor, a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.rain = new THREE.LineSegments(g, rainMat);
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    this.rain.renderOrder = 6;

    const cv = document.createElement("canvas");
    cv.width = cv.height = 32;
    const c = cv.getContext("2d")!;
    const gr = c.createRadialGradient(16, 16, 0, 16, 16, 16);
    gr.addColorStop(0, "rgba(255,255,255,1)");
    gr.addColorStop(1, "rgba(255,255,255,0)");
    c.fillStyle = gr;
    c.fillRect(0, 0, 32, 32);
    const softTex = new THREE.CanvasTexture(cv);

    // névoa difusa de gotículas — o "corpo" da chuva, sem forma definida
    const mg = new THREE.BufferGeometry();
    mg.setAttribute("position", new THREE.BufferAttribute(new Float32Array(this.M * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.mistUniforms = {
      uMap: { value: softTex },
      uOpacity: { value: 0.05 },
      uNearFade: { value: new THREE.Vector2(1.2, 6.0) },
    };
    this.mist = new THREE.Points(mg, new THREE.ShaderMaterial({
      uniforms: this.mistUniforms,
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
        varying float vDist;
        #include <logdepthbuf_pars_vertex>
        void main() {
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          vDist = -mvPosition.z;
          gl_PointSize = clamp(360.0 / max(vDist, 1.0), 1.0, 54.0);
          gl_Position = projectionMatrix * mvPosition;
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap; uniform float uOpacity; uniform vec2 uNearFade;
        varying float vDist;
        #include <logdepthbuf_pars_fragment>
        void main() {
          #include <logdepthbuf_fragment>
          float fade = smoothstep(uNearFade.x, uNearFade.y, vDist)
            * (1.0 - smoothstep(34.0, 58.0, vDist));
          float a = texture2D(uMap, gl_PointCoord).a * uOpacity * fade;
          if (a < 0.003) discard;
          gl_FragColor = vec4(vec3(0.79, 0.84, 0.89), a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }));
    this.mist.frustumCulled = false;
    this.mist.visible = false;
    this.mist.renderOrder = 6;

    const sg = new THREE.BufferGeometry();
    sg.setAttribute("position", new THREE.BufferAttribute(new Float32Array(this.S * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.snow = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 0.9, map: softTex, transparent: true, depthWrite: false, fog: false, sizeAttenuation: true }));
    this.snow.frustumCulled = false;
    this.snow.visible = false;
    for (let i = 0; i < 900 * 3; i++) this.hp[i] = (Math.random() - 0.5) * this.box;
    const hg = new THREE.BufferGeometry();
    hg.setAttribute("position", new THREE.BufferAttribute(new Float32Array(900 * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.hailPts = new THREE.Points(hg, new THREE.PointsMaterial({ color: 0xeaf4ff, size: 0.32, map: softTex, transparent: true, opacity: 0.95, depthWrite: false, fog: false, sizeAttenuation: true }));
    this.hailPts.frustumCulled = false;
    this.hailPts.visible = false;
    scene.add(this.rain, this.mist, this.snow, this.hailPts);
  }

  set(mode: "none" | "rain" | "snow", intensity: number, wind: THREE.Vector3, hail = 0) {
    this.mode = intensity < 0.03 && hail < 0.03 ? "none" : mode === "none" && hail >= 0.03 ? "rain" : mode;
    this.intensity = intensity;
    this.hail = Math.max(0, Math.min(1, hail));
    this.wind.copy(wind);
    this.rain.visible = this.mode === "rain";
    this.mist.visible = this.mode === "rain";
    this.snow.visible = this.mode === "snow";
    this.hailPts.visible = this.hail >= 0.03;
  }

  /** embrulha a posição absoluta em torno da câmera; devolve [x,y,z] */
  private wrap(x: number, y: number, z: number, cam: THREE.Vector3): [number, number, number] {
    const half = this.box / 2, box = this.box;
    let ax = x - cam.x, ay = y - cam.y, az = z - cam.z;
    while (ax > half) { ax -= box; x -= box; }
    while (ax < -half) { ax += box; x += box; }
    while (ay > half) { ay -= box; y -= box; }
    while (ay < -half) { ay += box; y += box; }
    while (az > half) { az -= box; z -= box; }
    while (az < -half) { az += box; z += box; }
    return [x, y, z];
  }

  update(
    dt: number, cam: THREE.Vector3, camVel: THREE.Vector3,
    opts: { insideCockpit?: boolean } = {},
  ) {
    this.t += dt;
    // Correção do Chris: gotas do ambiente continuam existindo, mas
    // na cabine elas só aparecem além do para-brisa (fade 7–16 m) —
    // nunca dentro do cockpit. Fora da cabine, fade curto normal.
    const near = opts.insideCockpit ? [7.0, 16.0] : [1.2, 6.0];
    (this.rainUniforms.uNearFade.value as THREE.Vector2).set(near[0], near[1]);
    (this.mistUniforms.uNearFade.value as THREE.Vector2).set(near[0], near[1]);
    if (this.mode === "none" && this.hail < 0.03) return;
    if (this.hail >= 0.03) this.updateHail(dt, cam);
    if (this.mode === "none") return;
    if (this.mode === "rain") {
      const n = Math.max(250, Math.floor(this.N * this.intensity));
      // rajada lenta e irregular: o ângulo da chuva respira, não é régua
      const gust = 1 + 0.28 * Math.sin(this.t * 0.63) + 0.17 * Math.sin(this.t * 1.71 + 1.3);
      for (let i = 0; i < n; i++) {
        const fall = this.rSpeed[i];
        const sway = Math.sin(this.t * 2.1 + this.rPhase[i]) * 0.4;
        const swayZ = Math.cos(this.t * 1.7 + this.rPhase[i] * 1.3) * 0.4;
        const vx = this.wind.x * this.rWindF[i] * gust + sway;
        const vz = this.wind.z * this.rWindF[i] * gust + swayZ;
        const [x, y, z] = this.wrap(
          this.rp[i * 3] + vx * dt,
          this.rp[i * 3 + 1] - fall * dt,
          this.rp[i * 3 + 2] + vz * dt,
          cam,
        );
        this.rp[i * 3] = x; this.rp[i * 3 + 1] = y; this.rp[i * 3 + 2] = z;
        // risco curto na direção do movimento relativo, variando por gota
        const rx = vx - camVel.x, ry = -fall - camVel.y, rz = vz - camVel.z;
        const rl = Math.hypot(rx, ry, rz) || 1;
        const len = Math.min(1.1, Math.max(0.1, rl * 0.014 * this.rLenF[i]));
        const dx = (rx / rl) * len, dy = (ry / rl) * len, dz = (rz / rl) * len;
        const o = i * 6;
        this.rv[o] = x; this.rv[o + 1] = y; this.rv[o + 2] = z;
        this.rv[o + 3] = x - dx; this.rv[o + 4] = y - dy; this.rv[o + 5] = z - dz;
        this.ra[i * 2] = this.rAlpha[i];
        this.ra[i * 2 + 1] = 0; // cauda desvanece — sem forma geométrica
      }
      const g = this.rain.geometry;
      g.setDrawRange(0, n * 2);
      (g.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (g.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
      this.rainUniforms.uOpacity.value = 0.09 + 0.2 * this.intensity;

      // névoa difusa: deriva devagar, quase nuvenzinha fraquinha
      const mn = Math.max(150, Math.floor(this.M * this.intensity));
      const marr = (this.mist.geometry.attributes.position as THREE.BufferAttribute).array as Float32Array;
      for (let i = 0; i < mn; i++) {
        const [x, y, z] = this.wrap(
          this.mp[i * 3] + (this.wind.x * 0.45 + Math.sin(this.t * 0.9 + i) * 0.3) * dt,
          this.mp[i * 3 + 1] - (1.1 + (i % 7) * 0.22) * dt,
          this.mp[i * 3 + 2] + (this.wind.z * 0.45 + Math.cos(this.t * 0.8 + i * 1.7) * 0.3) * dt,
          cam,
        );
        this.mp[i * 3] = x; this.mp[i * 3 + 1] = y; this.mp[i * 3 + 2] = z;
        marr[i * 3] = x; marr[i * 3 + 1] = y; marr[i * 3 + 2] = z;
      }
      this.mist.geometry.setDrawRange(0, mn);
      (this.mist.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      this.mistUniforms.uOpacity.value = 0.03 + 0.075 * this.intensity;
    } else {
      const n = Math.max(200, Math.floor(this.S * this.intensity));
      const arr = (this.snow.geometry.attributes.position as THREE.BufferAttribute).array as Float32Array;
      for (let i = 0; i < n; i++) {
        const [x, y, z] = this.wrap(
          this.sp[i * 3] + (this.wind.x * 0.5 + Math.sin(i + cam.x * 0.01) * 0.6) * dt,
          this.sp[i * 3 + 1] - 2.2 * dt,
          this.sp[i * 3 + 2] + (this.wind.z * 0.5 + Math.cos(i * 1.7) * 0.6) * dt,
          cam,
        );
        this.sp[i * 3] = x; this.sp[i * 3 + 1] = y; this.sp[i * 3 + 2] = z;
        arr[i * 3] = x; arr[i * 3 + 1] = y; arr[i * 3 + 2] = z;
      }
      this.snow.geometry.setDrawRange(0, n);
      (this.snow.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  /** Granizo: pedrinhas rápidas e inclinadas pelo vento ao redor da câmera. */
  private updateHail(dt: number, cam: THREE.Vector3) {
    const n = Math.max(120, Math.floor(900 * this.hail));
    const arr = (this.hailPts.geometry.attributes.position as THREE.BufferAttribute).array as Float32Array;
    for (let i = 0; i < n; i++) {
      const [x, y, z] = this.wrap(
        this.hp[i * 3] + this.wind.x * 0.85 * dt,
        this.hp[i * 3 + 1] - 31 * dt,
        this.hp[i * 3 + 2] + this.wind.z * 0.85 * dt,
        cam,
      );
      this.hp[i * 3] = x; this.hp[i * 3 + 1] = y; this.hp[i * 3 + 2] = z;
      arr[i * 3] = x; arr[i * 3 + 1] = y; arr[i * 3 + 2] = z;
    }
    this.hailPts.geometry.setDrawRange(0, n);
    (this.hailPts.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }
}
