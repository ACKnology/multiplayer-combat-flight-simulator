// Testes do céu noturno realista (catálogo real + planetas + cintilação).
// Executar: node scripts/test-flight.mjs (agrupa todos os __tests__/*.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import { STAR_CATALOG } from "../skyCatalog";
import {
  airDensityRatio, altAzToVec, applyMatrix, bvToRgb, cloudVisibility,
  equatorialToAltAz, equatorialToWorldMatrix, equatorialVec, gmstHours,
  limitingMagnitude, lstHours, magnitudeToIntensity, magnitudeToSizePx,
  magnitudeVisibility, planetStates, scintillationAmplitude, skyColorAt,
} from "../sky";

const star = (name: string) => {
  const s = STAR_CATALOG.find((x) => x[0] === name);
  assert.ok(s, `estrela ${name} no catálogo`);
  return s;
};
const near = (a: number, b: number, tol: number, msg: string) =>
  assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (tol ${tol})`);

test("catálogo: tamanho, faixas válidas e constelações-chave presentes", () => {
  assert.ok(STAR_CATALOG.length >= 350, `catálogo com ${STAR_CATALOG.length} estrelas`);
  const names = new Set<string>();
  for (const [name, ra, dec, mag, bv] of STAR_CATALOG) {
    assert.ok(!names.has(name), `duplicada: ${name}`);
    names.add(name);
    assert.ok(ra >= 0 && ra < 24, `${name} RA ${ra}`);
    assert.ok(dec >= -90 && dec <= 90, `${name} Dec ${dec}`);
    assert.ok(mag >= -2 && mag <= 6, `${name} mag ${mag}`);
    assert.ok(bv >= -0.4 && bv <= 2.1, `${name} B-V ${bv}`);
  }
  // Cruzeiro do Sul completo + âncoras de outras constelações pedidas
  for (const n of ["Acrux", "Mimosa", "Gacrux", "Delta Crucis", "Epsilon Crucis",
    "Betelgeuse", "Rigel", "Antares", "Shaula", "Dubhe", "Alkaid", "Polaris",
    "Schedar", "Rigil Kentaurus", "Sirius", "Aldebaran", "Pollux", "Regulus",
    "Spica", "Nunki", "Deneb Algedi", "Sadalsuud", "Alrescha", "Hamal",
    "Zubeneschamali", "Mirfak", "Alpheratz", "Markab", "Deneb", "Vega", "Altair"]) {
    star(n);
  }
});

test("tempo sideral: GMST em J2000.0 é o valor conhecido 18,6974 h", () => {
  near(gmstHours(new Date("2000-01-01T12:00:00Z")), 18.697374558, 1e-6, "GMST J2000");
  // LST = GMST + longitude/15 (Rio, -43,16° -> -2,877 h)
  const d = new Date("2026-05-15T01:00:00Z");
  near(lstHours(d, -43.16), (gmstHours(d) - 43.16 / 15 + 24) % 24, 1e-9, "LST Rio");
});

test("alt/az conhecido: Acrux culmina ao sul de São Paulo a ~50,4°", () => {
  const [, ra, dec] = star("Acrux");
  const { alt, az } = equatorialToAltAz(ra, dec, -23.55, ra); // LST = RA -> culminação
  near(alt, 90 - Math.abs(-23.55 - dec), 0.01, "altura de culminação");
  near(az, 180, 0.01, "azimute sul");
  // Polaris fica a ~latitude de altura vista do norte
  const p = equatorialToAltAz(2.53, 89.26, 40, 5);
  near(p.alt, 40, 1.0, "Polaris alt ~ lat");
  assert.ok(Math.min(p.az, 360 - p.az) < 2.0, `Polaris az ~ norte (${p.az.toFixed(2)})`);
});

test("Cruzeiro do Sul visível e ao sul do Rio em maio às 22h locais", () => {
  const d = new Date("2026-05-15T01:00:00Z"); // 22h BRT de 14/mai
  const lst = lstHours(d, -43.16);
  for (const n of ["Acrux", "Mimosa", "Gacrux", "Delta Crucis", "Epsilon Crucis"]) {
    const [, ra, dec] = star(n);
    const { alt, az } = equatorialToAltAz(ra, dec, -22.91, lst);
    assert.ok(alt > 35, `${n} alt ${alt.toFixed(1)}`);
    assert.ok(az > 170 && az < 215, `${n} az ${az.toFixed(1)} (sul)`);
  }
  // e no começo da noite de dezembro ele está baixo no Rio (culminação
  // inferior ~18h40 locais): o céu muda com data/hora, não é fixo
  const d2 = new Date("2026-12-28T21:40:00Z"); // 18h40 BRT
  const a2 = equatorialToAltAz(star("Acrux")[1], star("Acrux")[2], -22.91, lstHours(d2, -43.16));
  assert.ok(a2.alt < 12, `Acrux dez. começo da noite alt ${a2.alt.toFixed(1)}`);
});

test("matriz equatorial->mundo bate com alt/az (x leste, y cima, z sul)", () => {
  const lat = -22.91, lst = 13.7;
  const m = equatorialToWorldMatrix(lat, lst);
  for (const n of ["Acrux", "Sirius", "Betelgeuse", "Deneb", "Polaris"]) {
    const [, ra, dec] = star(n);
    const aa = equatorialToAltAz(ra, dec, lat, lst);
    const v1 = altAzToVec(aa.alt, aa.az);
    const v2 = applyMatrix(m, equatorialVec(ra, dec));
    for (let i = 0; i < 3; i++) near(v2[i], v1[i], 1e-9, `${n} componente ${i}`);
  }
});

test("magnitude -> tamanho e brilho monotônicos e comprimidos", () => {
  const mags = [-1.46, 0, 1, 2, 3, 4, 5, 6];
  for (let i = 1; i < mags.length; i++) {
    assert.ok(magnitudeToSizePx(mags[i]) < magnitudeToSizePx(mags[i - 1]), "tamanho decresce");
    assert.ok(magnitudeToIntensity(mags[i]) < magnitudeToIntensity(mags[i - 1]), "brilho decresce");
  }
  near(magnitudeToSizePx(0), 4.4, 0.01, "mag 0 ~4,4px");
  assert.ok(magnitudeToSizePx(6) >= 0.85 && magnitudeToSizePx(6) < 1.2, "mag 6 ~1px");
  assert.ok(magnitudeToIntensity(-4.4) <= 4.2, "Vênus não estoura");
});

test("cor por B-V: diferença mínima, nunca saturada, ordem certa", () => {
  for (const bv of [-0.3, -0.1, 0, 0.4, 0.65, 1.0, 1.4, 1.85, 2.0]) {
    const rgb = bvToRgb(bv);
    for (const c of rgb) assert.ok(c >= 0.65 && c <= 1.0, `canal ${c} (B-V ${bv})`);
    assert.ok(Math.max(...rgb) - Math.min(...rgb) <= 0.32, `espalhamento B-V ${bv}`);
  }
  const blue = bvToRgb(-0.24), white = bvToRgb(0), yellow = bvToRgb(0.65), red = bvToRgb(1.85);
  assert.ok(blue[2] > blue[0], "azulada: B > R");
  assert.ok(Math.abs(white[0] - white[2]) < 0.06, "branca ~neutra");
  assert.ok(yellow[0] >= yellow[1] && yellow[1] > yellow[2], "amarelada: R>=G>B");
  assert.ok(red[0] - red[2] > yellow[0] - yellow[2], "avermelhada mais quente que amarelada");
});

test("cintilação: horizonte > meio do céu > zênite; planeta quase não cintila", () => {
  const a0 = scintillationAmplitude(2), a30 = scintillationAmplitude(30), a90 = scintillationAmplitude(90);
  assert.ok(a0 > a30 && a30 > a90, `${a0} > ${a30} > ${a90}`);
  assert.ok(a0 < 0.25, "sutil mesmo no horizonte");
  assert.ok(a90 < 0.02, "quase nula no zênite");
  assert.ok(scintillationAmplitude(10, true) < scintillationAmplitude(10) * 0.05, "planeta estável");
});

test("planetas: posições finitas, elongações e magnitudes plausíveis em 2026", () => {
  let maxVenus = 0, maxMercury = 0;
  for (let i = 0; i < 365; i += 3) {
    const ps = planetStates(new Date(Date.UTC(2026, 0, 1 + i, 12)));
    assert.equal(ps.length, 5);
    for (const p of ps) {
      assert.ok(Number.isFinite(p.raH) && p.raH >= 0 && p.raH < 24, `${p.name} RA`);
      assert.ok(Number.isFinite(p.decDeg) && Math.abs(p.decDeg) <= 90, `${p.name} Dec`);
      assert.ok(Number.isFinite(p.mag), `${p.name} mag`);
      assert.ok(p.elongationDeg >= 0 && p.elongationDeg <= 180, `${p.name} elongação`);
      const aa = equatorialToAltAz(p.raH, p.decDeg, -23.55, lstHours(new Date(Date.UTC(2026, 0, 1 + i)), -46.63));
      assert.ok(Number.isFinite(aa.alt) && Number.isFinite(aa.az), `${p.name} alt/az finitos`);
    }
    maxVenus = Math.max(maxVenus, ps[1].elongationDeg);
    maxMercury = Math.max(maxMercury, ps[0].elongationDeg);
    // faixas físicas conhecidas
    assert.ok(ps[1].mag > -5.0 && ps[1].mag < -3.4, `Vênus mag ${ps[1].mag}`);
    assert.ok(ps[3].mag > -2.95 && ps[3].mag < -1.55, `Júpiter mag ${ps[3].mag}`);
    assert.ok(ps[4].mag > -0.2 && ps[4].mag < 1.3, `Saturno mag ${ps[4].mag}`);
    assert.ok(ps[0].elongationDeg < 29, "Mercúrio nunca longe do Sol");
    assert.ok(ps[1].elongationDeg < 48.5, "Vênus nunca longe do Sol");
  }
  assert.ok(maxVenus > 40, `Vênus atinge elongação grande (${maxVenus.toFixed(1)})`);
  assert.ok(maxMercury > 17, `Mercúrio atinge elongação (${maxMercury.toFixed(1)})`);
});

test("planetas: Júpiter em oposição no início de jan/2026 (fato conhecido)", () => {
  const jup = planetStates(new Date("2026-01-10T12:00:00Z"))[3];
  assert.ok(jup.elongationDeg > 170, `elongação ${jup.elongationDeg.toFixed(1)}`);
  assert.ok(jup.mag < -2.4, `mag de oposição ${jup.mag.toFixed(2)}`);
  // Marte varia muito: perto da conjunção (jan/2026) está fraco
  const mars = planetStates(new Date("2026-01-10T12:00:00Z"))[2];
  assert.ok(mars.elongationDeg < 20 && mars.mag > 0.7, `Marte conjunção mag ${mars.mag.toFixed(2)}`);
});

test("nuvens escondem estrelas/planetas proporcionalmente; overcast zera", () => {
  near(cloudVisibility(0), 1, 1e-9, "céu limpo");
  near(cloudVisibility(0.5), 0.5, 1e-9, "metade coberto");
  near(cloudVisibility(1), 0, 1e-9, "overcast sem estrelas");
  near(cloudVisibility(1.7), 0, 1e-9, "clamp acima de 1");
  near(cloudVisibility(-0.2), 1, 1e-9, "clamp abaixo de 0");
});

test("magnitude limite de dia sobe com a altitude até o teto de caça (19,8 km)", () => {
  const zen = (alt: number) =>
    limitingMagnitude({ dark01: 0, altitudeM: alt, sinAlt: 1, sunCosAngle: -0.3 });
  // solo de dia: nenhuma estrela (nem Sirius, mag -1,46)
  assert.ok(zen(0) < -4, `solo ${zen(0).toFixed(2)}`);
  near(magnitudeVisibility(-1.46, zen(0)), 0, 1e-9, "Sirius invisível de dia no solo");
  // subida gradual, sem salto: 10 km só as mais brilhantes, 15 km ~mag 1
  assert.ok(zen(6000) < zen(10000) && zen(10000) < zen(15000) && zen(15000) < zen(19800));
  near(zen(10000), -0.5, 0.35, "10 km");
  near(zen(15000), 1.0, 0.35, "15 km");
  // teto de caça ~65.000 pés: limite ~2,1 no zênite longe do Sol
  near(zen(19800), 2.1, 0.35, "19,8 km");
  near(magnitudeVisibility(-1.46, zen(19800)), 1, 1e-9, "Sirius visível a 19,8 km de dia");
  assert.ok(magnitudeVisibility(2, zen(19800)) > 0.25, "mag 2 começando a aparecer");
  near(magnitudeVisibility(3.5, zen(19800)), 0, 1e-9, "mag 3,5 ainda não");
  // direção importa: horizonte e perto do Sol o limite cai muito
  const hor = limitingMagnitude({ dark01: 0, altitudeM: 19800, sinAlt: 0.05, sunCosAngle: -0.3 });
  assert.ok(hor < zen(19800) - 2.5, `horizonte ${hor.toFixed(2)} << zênite`);
  const nearSun = limitingMagnitude({ dark01: 0, altitudeM: 19800, sinAlt: 1, sunCosAngle: 0.98 });
  assert.ok(nearSun < zen(19800) - 3, `perto do Sol ${nearSun.toFixed(2)}`);
  // noite fechada: ~6,3 zênite, ~3,9 horizonte (solo)
  near(limitingMagnitude({ dark01: 1, altitudeM: 0, sinAlt: 1, sunCosAngle: -1 }), 6.3, 0.05, "noite zênite");
  near(limitingMagnitude({ dark01: 1, altitudeM: 0, sinAlt: 0, sunCosAngle: -1 }), 3.9, 0.05, "noite horizonte");
  // crepúsculo fica entre dia e noite
  const dusk = limitingMagnitude({ dark01: 0.5, altitudeM: 0, sinAlt: 1, sunCosAngle: 0 });
  assert.ok(dusk > zen(0) && dusk < 6.3, `crepúsculo ${dusk.toFixed(2)}`);
});

test("degradê do céu: zênite escurece com altitude, horizonte segue claro", () => {
  const day = (sinAlt: number, alt: number) =>
    skyColorAt({ viewSinAlt: sinAlt, sunCosAngle: -0.3, sunElevDeg: 45, dark01: 0, altitudeM: alt, cloudCover01: 0 });
  const lum = (c: [number, number, number]) => c[0] + c[1] + c[2];
  // solo de dia: horizonte mais claro que zênite, ambos azulados (B > R)
  assert.ok(lum(day(0.03, 0)) > lum(day(1, 0)), "horizonte claro > zênite");
  assert.ok(day(1, 0)[2] > day(1, 0)[0], "zênite azul");
  // subindo: zênite escurece monotonicamente tendendo ao preto
  assert.ok(lum(day(1, 0)) > lum(day(1, 10000)) && lum(day(1, 10000)) > lum(day(1, 19800)));
  assert.ok(lum(day(1, 19800)) < lum(day(1, 0)) * 0.35, "19,8 km zênite bem escuro");
  assert.ok(day(1, 19800)[2] > day(1, 19800)[0], "ainda azul-marinho, não cinza");
  // a 19,8 km o horizonte continua bem mais claro/azulado que o zênite
  assert.ok(lum(day(0.03, 19800)) > lum(day(1, 19800)) * 2.5, "faixa clara no horizonte");
  // densidade do ar cai com altitude (base física do degradê)
  near(airDensityRatio(0), 1, 1e-9, "solo");
  assert.ok(airDensityRatio(19800) < 0.12, "ar rarefeito no teto de caça");
  // noite quase preta; pôr do sol avermelha do lado do Sol
  const night = skyColorAt({ viewSinAlt: 1, sunCosAngle: -1, sunElevDeg: -20, dark01: 1, altitudeM: 0, cloudCover01: 0 });
  assert.ok(lum(night) < 0.05, `noite ${lum(night).toFixed(3)}`);
  const sunset = skyColorAt({ viewSinAlt: 0.05, sunCosAngle: 0.98, sunElevDeg: 1, dark01: 0.35, altitudeM: 0, cloudCover01: 0 });
  assert.ok(sunset[0] > sunset[2], "crepúsculo quente do lado do Sol");
  // overcast puxa para cinza: canais quase iguais
  const over = skyColorAt({ viewSinAlt: 0.5, sunCosAngle: 0, sunElevDeg: 45, dark01: 0, altitudeM: 0, cloudCover01: 1 });
  assert.ok(Math.max(...over) - Math.min(...over) < 0.09, `cinza ${over.map((v) => v.toFixed(2))}`);
});
