import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * Proxy de áudio TTS (pt-BR/en/es, idioma e voz de quem fala) usado pelo
 * rádio. O navegador aplica a cadeia de rádio (bandpass/compressão/
 * squelch) sobre estes bytes — TODA fala de ATC/piloto passa por ela.
 *
 * Voz (pesquisa 02/01/2027, orçamento zero):
 * 1) Azure AI Speech oficial SE AZURE_SPEECH_KEY/AZURE_SPEECH_REGION
 *    estiverem configuradas: vozes neurais masc./fem. nos 3 idiomas com
 *    SSML de prosódia (urgência sobe ritmo/tom). Tier F0 grátis =
 *    500 mil caracteres/mês; sem chave, nada é cobrado nem chamado.
 * 2) Fallback: a voz fluida já existente do simulador.
 * Fora por custo/licença/peso: endpoint não-oficial do Edge Read Aloud
 * (sem licença de API/comercial), ElevenLabs/Cartesia (tier grátis sem
 * licença comercial e minúsculo), Kokoro no navegador (~86 MB e vozes
 * pt/es fracas, nota D), Piper WASM (~60 MB por voz, engine GPL) —
 * pesados demais p/ rodar junto do simulador 3D sem degradar FPS.
 *
 * Cache em memória por texto+idioma+voz+urgência evita repetição.
 */
const cache = new Map<string, { t: number; buf: ArrayBuffer; type: string }>();
const TTL = 12 * 3600 * 1000;
const MAX_TEXT = 220;
const inflight = new Map<string, Promise<{ buf: ArrayBuffer; type: string }>>();

function sanitize(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, MAX_TEXT);
}

type TtsLang = "pt" | "en" | "es";
const TL: Record<TtsLang, string> = { pt: "pt-BR", en: "en", es: "es" };
const normLang = (v: unknown): TtsLang => (v === "en" || v === "es" ? v : "pt");

type TtsVoice = "male" | "female";
type TtsUrgency = "urgent" | "calm";
const normVoice = (v: unknown): TtsVoice => (v === "male" ? "male" : "female");
const normUrgency = (v: unknown): TtsUrgency => (v === "urgent" ? "urgent" : "calm");

/** vozes neurais Azure por idioma/gênero (todas com prosódia SSML) */
const AZURE_VOICES: Record<TtsLang, Record<TtsVoice, string>> = {
  pt: { female: "pt-BR-FranciscaNeural", male: "pt-BR-AntonioNeural" },
  en: { female: "en-US-JennyNeural", male: "en-US-GuyNeural" },
  es: { female: "es-ES-ElviraNeural", male: "es-ES-AlvaroNeural" },
};
const AZURE_LANG: Record<TtsLang, string> = { pt: "pt-BR", en: "en-US", es: "es-ES" };
const xmlEscape = (t: string) =>
  t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Azure Speech oficial (F0 grátis) — só com chave configurada pelo dono */
async function fetchAzureTts(text: string, lang: TtsLang, voice: TtsVoice, urgency: TtsUrgency): Promise<{ buf: ArrayBuffer; type: string } | null> {
  const key = process.env.AZURE_SPEECH_KEY;
  const region = process.env.AZURE_SPEECH_REGION;
  if (!key || !region) return null;
  // emoção na prosódia: urgência acelera e sobe o tom; calma é fraseologia
  // sem pitch shift nenhum (Chris: voz de gente normal); urgência só acelera um pouco
  const prosody = urgency === "urgent" ? 'rate="+10%" pitch="+0%"' : 'rate="+0%" pitch="+0%"';
  const ssml =
    `<speak version="1.0" xml:lang="${AZURE_LANG[lang]}">` +
    `<voice name="${AZURE_VOICES[lang][voice]}"><prosody ${prosody}>${xmlEscape(text)}</prosody></voice></speak>`;
  const r = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: "POST",
    headers: {
      "Ocp-Apim-Subscription-Key": key,
      "Content-Type": "application/ssml+xml",
      "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3",
      "User-Agent": "sbvs-simulator",
    },
    body: ssml,
    signal: AbortSignal.timeout(9000),
    cache: "no-store",
  });
  if (!r.ok) throw new Error(`azure tts ${r.status}`);
  const buf = await r.arrayBuffer();
  if (buf.byteLength < 512) throw new Error("azure tts vazio");
  return { buf, type: "audio/mpeg" };
}

async function fetchTts(text: string, lang: TtsLang, voice: TtsVoice, urgency: TtsUrgency): Promise<{ buf: ArrayBuffer; type: string }> {
  // voz neural oficial quando configurada; qualquer falha cai p/ a fluida
  try {
    const azure = await fetchAzureTts(text, lang, voice, urgency);
    if (azure) return azure;
  } catch (e) {
    console.warn(`[tts] azure falhou, usando voz fluida: ${e instanceof Error ? e.message : "desconhecida"}`);
  }
  const url =
    `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${TL[lang]}&ttsspeed=1&q=` +
    encodeURIComponent(text);
  const r = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
      Referer: "https://translate.google.com/",
      Accept: "audio/mpeg,*/*",
    },
    signal: AbortSignal.timeout(9000),
    cache: "no-store",
  });
  if (!r.ok) throw new Error(`tts upstream ${r.status}`);
  const buf = await r.arrayBuffer();
  if (buf.byteLength < 512) throw new Error("tts vazio");
  return { buf, type: r.headers.get("content-type") ?? "audio/mpeg" };
}

async function resolveTts(text: string, lang: TtsLang = "pt", voice: TtsVoice = "female", urgency: TtsUrgency = "calm"): Promise<{ buf: ArrayBuffer; type: string }> {
  const key = `${lang}:${voice}:${urgency}:${text}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < TTL) return hit;
  const existing = inflight.get(key);
  if (existing) return existing;
  const p = fetchTts(text, lang, voice, urgency)
    .then((res) => {
      cache.set(key, { t: Date.now(), ...res });
      if (cache.size > 300) {
        const first = cache.keys().next().value;
        if (first !== undefined) cache.delete(first);
      }
      return res;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

export async function POST(req: NextRequest) {
  let body: { text?: unknown; lang?: unknown; voice?: unknown; urgency?: unknown };
  try {
    body = (await req.json()) as { text?: unknown; lang?: unknown; voice?: unknown; urgency?: unknown };
  } catch {
    return NextResponse.json({ error: "json inválido" }, { status: 400 });
  }
  const text = sanitize(typeof body.text === "string" ? body.text : "");
  if (text.length < 2) return NextResponse.json({ error: "texto inválido" }, { status: 400 });
  try {
    const { buf, type } = await resolveTts(text, normLang(body.lang), normVoice(body.voice), normUrgency(body.urgency));
    return new NextResponse(buf, {
      headers: {
        "Content-Type": type.startsWith("audio/") ? type : "audio/mpeg",
        "Content-Length": String(buf.byteLength),
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch (e) {
    console.warn(`[tts] falha: ${e instanceof Error ? e.message : "desconhecida"}`);
    return NextResponse.json({ error: "tts indisponível" }, { status: 502 });
  }
}

export async function GET(req: NextRequest) {
  const text = sanitize(req.nextUrl.searchParams.get("text") ?? "");
  if (text.length < 2) return NextResponse.json({ error: "texto inválido" }, { status: 400 });
  try {
    const { buf, type } = await resolveTts(text, normLang(req.nextUrl.searchParams.get("lang")), normVoice(req.nextUrl.searchParams.get("voice")), normUrgency(req.nextUrl.searchParams.get("urgency")));
    return new NextResponse(buf, { headers: { "Content-Type": type, "Cache-Control": "private, max-age=3600" } });
  } catch {
    return NextResponse.json({ error: "tts indisponível" }, { status: 502 });
  }
}
