// Georreferenciamento: Web Mercator ↔ mundo local (metros), tiles de mapa e relevo real (Terrarium).
//
// VOO LONGO (v2.23.0): o mundo local NÃO acaba no aeroporto de partida.
// - Longitude sempre normalizada p/ [-180, 180): cruzar o antimeridiano
//   (Pacífico, Rio→Tóquio) não quebra tile, relevo, meteorologia nem ADS-B
//   (as APIs rejeitam |lon| > 180 e tile x fora de [0, 2^z)).
// - Índices de tile "desenrolados" (x pode ser -1, 2^z, 2^z+3…) posicionam
//   as cópias do mundo em continuidade; o wrap p/ [0, 2^z) acontece só na
//   busca/cache (tileUrls/ElevationCache), nunca na posição.
// - GeoFrame reancorável: a escala S = circunferência·cos(lat) nasce na
//   latitude de partida (~12% de erro Rio→Tóquio se ficasse fixa). Ao
//   reancorar no ponto atual da aeronave, S passa a ser o da latitude
//   atual e a âncora guarda as coordenadas de mundo desse ponto — a
//   posição da aeronave e de tudo o mais NÃO muda (sem teleporte, sem
//   quebrar multiplayer, que troca x/z crus); só o mapeamento
//   mundo↔geográfico ao redor fica com a escala certa de novo.
export type MapProvider = "esri" | "google" | "osm" | "procedural";

export const MAP_PROVIDERS: { id: MapProvider; name: string; desc: string; needsKey?: boolean }[] = [
  { id: "esri", name: "Satélite (Esri)", desc: "Imagens de satélite mundiais + relevo real 3D" },
  { id: "google", name: "Google Satélite", desc: "Google Map Tiles API + relevo real (requer GOOGLE_MAPS_API_KEY)", needsKey: true },
  { id: "osm", name: "OpenStreetMap", desc: "Mapa de ruas como textura de solo + relevo real" },
  { id: "procedural", name: "Procedural", desc: "Terreno gerado, cidade e floresta 3D (offline, mais leve)" },
];

const EARTH = 40075016.686;
const D2R = Math.PI / 180;

/** longitude normalizada p/ [-180, 180): 190 → -170, -190 → 170, 540 → -180 */
export function normalizeLon(lon: number): number {
  return ((lon + 180) % 360 + 360) % 360 - 180;
}

/** diferença de longitude pelo caminho curto, em graus [-180, 180) */
export function lonDeltaDeg(fromLon: number, toLon: number): number {
  return normalizeLon(toLon - fromLon);
}

/** índice x de tile com wrap p/ [0, 2^z) — p/ busca/cache, não p/ posição */
export function wrapTileX(x: number, z: number): number {
  const n = 2 ** z;
  return ((x % n) + n) % n;
}

/** índice y de tile limitado a [0, 2^z): além dos polos repete a borda */
export function clampTileY(y: number, z: number): number {
  return Math.max(0, Math.min(2 ** z - 1, y));
}

/** delta Mercator x pelo caminho curto [-0,5, 0,5): a cópia do mundo mais perto */
export function mercDeltaX(mx: number, mx0: number): number {
  return ((mx - mx0 + 0.5) % 1 + 1) % 1 - 0.5;
}

/** metros por unidade Mercator na latitude dada (escala local verdadeira) */
export function scaleForLat(lat: number): number {
  return EARTH * Math.cos(Math.max(-85, Math.min(85, lat)) * D2R);
}

export function merc(lat: number, lon: number): [number, number] {
  const s = Math.sin(Math.max(-85, Math.min(85, lat)) * D2R);
  return [(normalizeLon(lon) + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
}

export function unmerc(mx: number, my: number): [number, number] {
  const n = Math.PI - 2 * Math.PI * my;
  return [Math.atan(Math.sinh(n)) / D2R, normalizeLon(mx * 360 - 180)];
}

/** tile (x,y) já com wrap/clamp e posição fracionária dentro do tile */
export function tileOf(lat: number, lon: number, z: number) {
  const [mx, my] = merc(lat, lon);
  const n = 2 ** z;
  const fx = mx * n, fy = my * n;
  return {
    x: wrapTileX(Math.floor(fx), z), y: clampTileY(Math.floor(fy), z),
    fx: fx - Math.floor(fx), fy: fy - Math.floor(fy),
  };
}

/**
 * Plano tangente local: x = leste (m), z = sul (m). Mapeamento linear da projeção Mercator,
 * de modo que imagens, relevo e pistas ficam perfeitamente consistentes entre si.
 *
 * A âncora (lat0/lon0 + anchorX/anchorZ) nasce no aeroporto de partida com
 * anchorX=anchorZ=0 e pode ser REANCORADA no ponto atual da aeronave
 * (reanchorAt): S passa a ser a escala da latitude atual e o mapeamento ao
 * redor volta a ser métrico de verdade, sem mover nenhuma coordenada de
 * mundo já existente. resetToOrigin() restaura o mapeamento original exato
 * (respawn no aeroporto de partida).
 */
export class GeoFrame {
  /** latitude/longitude da âncora atual (muda a cada reancoragem) */
  lat0: number;
  lon0: number;
  /** Mercator da âncora; mx0 pode sair de [0,1] p/ manter os índices de
   *  tile contínuos depois de cruzar o antimeridiano */
  mx0: number;
  my0: number;
  /** metros por unidade mercator na latitude da âncora */
  S: number;
  /** coordenadas de mundo da âncora (0,0 na partida) */
  anchorX = 0;
  anchorZ = 0;
  /** aeroporto de partida (reset exato no respawn) */
  readonly originLat: number;
  readonly originLon: number;
  /** quantas reancoragens já houve neste voo */
  reanchors = 0;

  constructor(lat: number, lon: number) {
    this.originLat = lat;
    this.originLon = normalizeLon(lon);
    this.lat0 = lat;
    this.lon0 = this.originLon;
    [this.mx0, this.my0] = merc(lat, lon);
    this.S = scaleForLat(lat);
  }
  toWorld(lat: number, lon: number) {
    const [mx, my] = merc(lat, lon);
    return {
      x: this.anchorX + mercDeltaX(mx, this.mx0) * this.S,
      z: this.anchorZ + (my - this.my0) * this.S,
    };
  }
  /** Mercator "desenrolado" (mx pode sair de [0,1] além do antimeridiano):
   *  é ele que mantém tiles/terreno em continuidade; quem busca tile ou
   *  amostra relevo faz o wrap do índice, não desta coordenada. */
  toMerc(x: number, z: number): [number, number] {
    return [this.mx0 + (x - this.anchorX) / this.S, this.my0 + (z - this.anchorZ) / this.S];
  }
  toLatLon(x: number, z: number): [number, number] {
    const [mx, my] = this.toMerc(x, z);
    return unmerc(mx, my);
  }
  tileSize(z: number) {
    return this.S / 2 ** z;
  }
  /** origem (canto NW) do tile desenrolado (tx,ty) em coordenadas de mundo */
  tileOrigin(z: number, tx: number, ty: number) {
    const n = 2 ** z;
    return {
      x: this.anchorX + (tx / n - this.mx0) * this.S,
      z: this.anchorZ + (ty / n - this.my0) * this.S,
    };
  }
  /** erro relativo da escala atual na latitude dada (0 = escala exata) */
  scaleErrorAt(lat: number): number {
    return this.S / scaleForLat(lat) - 1;
  }
  /**
   * Reancora no ponto de mundo (x,z) — em geral a aeronave: a posição
   * geográfica desse ponto não muda, nenhuma coordenada de mundo muda;
   * só S e a âncora passam a ser os da latitude atual. Retorna a nova
   * âncora geográfica.
   */
  reanchorAt(x: number, z: number): { lat: number; lon: number } {
    const [lat, lon] = this.toLatLon(x, z);
    const [mx, my] = this.toMerc(x, z);
    this.lat0 = lat;
    this.lon0 = lon;
    this.mx0 = mx;
    this.my0 = my;
    this.anchorX = x;
    this.anchorZ = z;
    this.S = scaleForLat(lat);
    this.reanchors++;
    return { lat, lon };
  }
  /** volta ao mapeamento original do aeroporto de partida (respawn) */
  resetToOrigin() {
    this.lat0 = this.originLat;
    this.lon0 = this.originLon;
    [this.mx0, this.my0] = merc(this.originLat, this.originLon);
    this.anchorX = 0;
    this.anchorZ = 0;
    this.S = scaleForLat(this.originLat);
    this.reanchors = 0;
  }
  /** já saiu do mapeamento original? */
  get reanchored(): boolean {
    return this.reanchors > 0;
  }
}

/** NASA Black Marble (VIIRS, 2016) via GIBS — luzes noturnas, até o nível 8 */
export function blackMarbleUrl(z: number, x: number, y: number) {
  return `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Black_Marble/default/2016-01-01/GoogleMapsCompatible_Level8/${z}/${clampTileY(y, z)}/${wrapTileX(x, z)}.png`;
}

export function tileUrls(provider: string, z: number, xIn: number, yIn: number): string[] {
  // índices desenrolados (além do antimeridiano) viram o tile real aqui:
  // provedores e o proxy rejeitam x fora de [0, 2^z)
  const x = wrapTileX(xIn, z), y = clampTileY(yIn, z);
  const proxy = `/api/tiles/${provider}/${z}/${x}/${y}`;
  switch (provider) {
    case "esri":
      return [`https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`, proxy];
    case "osm":
      return [`https://tile.openstreetmap.org/${z}/${x}/${y}.png`, proxy];
    case "terrarium":
      return [`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`, proxy];
    case "blackmarble":
      return [blackMarbleUrl(z, x, y), proxy];
    default:
      return [proxy];
  }
}

export function loadImage(urls: string[], timeoutMs = 15000): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    let i = 0;
    const next = () => {
      if (i >= urls.length) {
        reject(new Error("tile indisponível"));
        return;
      }
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.decoding = "async";
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        img.src = "";
        i++;
        next();
      }, timeoutMs);
      img.onload = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(img);
      };
      img.onerror = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        i++;
        next();
      };
      img.src = urls[i];
    };
    next();
  });
}

/** Cache de elevação real (AWS Terrain Tiles, codificação Terrarium). */
export class ElevationCache {
  private data = new Map<string, Float32Array>();
  private loading = new Map<string, Promise<void>>();
  private failed = new Set<string>();
  version = 0;
  readonly zooms = [12, 10];

  has(z: number, x: number, y: number) {
    return this.data.has(`${z}/${wrapTileX(x, z)}/${clampTileY(y, z)}`);
  }

  /** carregado OU falhou (não vale a pena esperar) */
  settled(z: number, x: number, y: number) {
    const k = `${z}/${wrapTileX(x, z)}/${clampTileY(y, z)}`;
    return this.data.has(k) || this.failed.has(k);
  }

  request(z: number, xIn: number, yIn: number): Promise<void> {
    const x = wrapTileX(xIn, z), y = clampTileY(yIn, z);
    const k = `${z}/${x}/${y}`;
    if (this.data.has(k) || this.failed.has(k)) return Promise.resolve();
    const ex = this.loading.get(k);
    if (ex) return ex;
    const p = loadImage(tileUrls("terrarium", z, x, y))
      .then((img) => {
        const cv = document.createElement("canvas");
        cv.width = 256;
        cv.height = 256;
        const ctx = cv.getContext("2d", { willReadFrequently: true });
        if (!ctx) throw new Error("canvas");
        ctx.drawImage(img, 0, 0);
        const px = ctx.getImageData(0, 0, 256, 256).data;
        const out = new Float32Array(65536);
        for (let i = 0; i < 65536; i++) out[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;
        this.data.set(k, out);
        this.version++;
      })
      .catch(() => {
        this.failed.add(k);
      })
      .finally(() => {
        this.loading.delete(k);
      });
    this.loading.set(k, p);
    return p;
  }

  /** elevação MSL (m) por interpolação bilinear; null se ainda não carregada */
  sample(mx: number, my: number): number | null {
    for (const z of this.zooms) {
      const n = 2 ** z;
      const fx = mx * n, fy = my * n;
      const tx = Math.floor(fx), ty = Math.floor(fy);
      // mx desenrolado além do antimeridiano: o tile real é o com wrap;
      // a fração dentro dele (fx - tx) continua valendo
      const d = this.data.get(`${z}/${wrapTileX(tx, z)}/${clampTileY(ty, z)}`);
      if (!d) continue;
      const px = Math.min(255, Math.max(0, (fx - tx) * 256 - 0.5));
      const py = Math.min(255, Math.max(0, (fy - ty) * 256 - 0.5));
      const x0 = Math.floor(px), y0 = Math.floor(py);
      const x1 = Math.min(255, x0 + 1), y1 = Math.min(255, y0 + 1);
      const ax = px - x0, ay = py - y0;
      return (
        (d[y0 * 256 + x0] * (1 - ax) + d[y0 * 256 + x1] * ax) * (1 - ay) +
        (d[y1 * 256 + x0] * (1 - ax) + d[y1 * 256 + x1] * ax) * ay
      );
    }
    return null;
  }
}