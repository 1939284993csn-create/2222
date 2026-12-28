const DEFAULT_ALLOWED_ORIGIN = "*";

function corsHeaders(env, request) {
  const origin = request.headers.get("Origin") || "";
  const allowed = (env.ALLOWED_ORIGIN || DEFAULT_ALLOWED_ORIGIN)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const allowOrigin = allowed.includes("*") || allowed.includes(origin)
    ? origin || "*"
    : allowed[0] || "*";

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
}

function jsonResponse(request, env, body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(env, request),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function cleanText(value, maxLength = 420) {
  return String(value || "")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function cleanLabels(labels) {
  if (!Array.isArray(labels)) return [];
  return labels
    .map((label) => cleanText(label, 48))
    .filter(Boolean)
    .slice(0, 28);
}

async function checkDailyLimit(env) {
  if (!env.RATE_LIMIT_KV) return { ok: true };
  const limit = Number(env.DAILY_LIMIT || 80);
  const day = new Date().toISOString().slice(0, 10);
  const key = `images:${day}`;
  const current = Number((await env.RATE_LIMIT_KV.get(key)) || 0);
  if (current >= limit) return { ok: false, current, limit };
  await env.RATE_LIMIT_KV.put(key, String(current + 1), { expirationTtl: 60 * 60 * 36 });
  return { ok: true, current: current + 1, limit };
}

function buildPrompt({ mode, identityWord, redefineWord, socialLabels }) {
  const word = cleanText(identityWord, 80) || "unnamed identity";
  const selfWord = cleanText(redefineWord, 80) || "I am myself";
  const labels = cleanLabels(socialLabels);
  const labelText = labels.length ? labels.join(", ") : "evaluated, ranked, obedient, replaceable";

  if (mode === "accept") {
    return [
      "Create a realistic photographic portrait, square 1:1, of a fictional young Chinese adult.",
      "The image should feel like a cold bureaucratic ID photo, frontal composition, neutral background, harsh institutional lighting.",
      "The facial features are subtly blurred, standardized, and anonymized, as if the person has been flattened by social classification.",
      `The identity word entered by the viewer is: "${word}".`,
      `Print these social definition words across the skin and clothing as faint typographic marks: ${labelText}.`,
      "Expression: numb, emotionally distant, compliant. Palette: cold blue gray, desaturated, clinical.",
      "Critical media art mood, not fashion, not beauty portrait. No readable logos. No extra people.",
    ].join(" ");
  }

  return [
    "Create a realistic photographic portrait, square 1:1, of the same symbolic young Chinese adult subject from a prior standardized ID portrait.",
    "The face is becoming clearer, more unique, and more emotionally present, while old definition words on the skin are cracking, peeling, dissolving, and falling away like broken labels.",
    `Original identity word: "${word}". New self-definition word: "${selfWord}".`,
    `Old labels dissolving: ${labelText}.`,
    "Expression: calm confidence, self-possession, quiet liberation. Lighting: warm side light with dark background, cinematic but minimal.",
    "Critical media art mood, realistic photography, subtle glitch traces, no slogans, no extra people.",
  ].join(" ");
}

async function generateImageWithOpenAI(env, prompt) {
  const response = await fetch("https://api.openai.com/v1/images/generations", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${env.OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "dall-e-3",
      prompt,
      n: 1,
      size: "1024x1024",
      quality: "standard",
      response_format: "url",
    }),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data.error && data.error.message ? data.error.message : "OpenAI image generation failed.";
    throw new Error(message);
  }
  const imageUrl = data && data.data && data.data[0] && data.data[0].url;
  if (!imageUrl) throw new Error("OpenAI returned no image URL.");
  return imageUrl;
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(env, request) });
    }

    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== "/generate-portrait") {
      return jsonResponse(request, env, { error: "Not found." }, 404);
    }

    if (!env.OPENAI_API_KEY) {
      return jsonResponse(request, env, { error: "Missing OPENAI_API_KEY in Worker environment." }, 500);
    }

    const limit = await checkDailyLimit(env);
    if (!limit.ok) {
      return jsonResponse(request, env, { error: "Daily image generation limit reached." }, 429);
    }

    try {
      const body = await request.json();
      const mode = body.mode === "redefine" ? "redefine" : "accept";
      const prompt = buildPrompt({
        mode,
        identityWord: body.identityWord,
        redefineWord: body.redefineWord,
        socialLabels: body.socialLabels,
      });
      const imageUrl = await generateImageWithOpenAI(env, prompt);
      return jsonResponse(request, env, { imageUrl, prompt });
    } catch (error) {
      return jsonResponse(request, env, { error: error.message || "Image generation failed." }, 500);
    }
  },
};
