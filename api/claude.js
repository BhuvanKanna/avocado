/**
 * POST /api/claude
 *
 * Provider adapter. The browser never sees the model key.
 *
 * The frontend speaks the Anthropic Messages shape ({system, messages,
 * max_tokens} in, {content:[{type:"text"}]} out). This function translates
 * that to and from the Google Gemini generateContent API, so swapping the
 * provider never reaches src/App.jsx.
 *
 * Runs as a Vercel/Netlify serverless function in production and as Vite
 * middleware in development (see vite.config.js).
 */

const ALLOWED_MODELS = new Set([
  "gemini-3.1-flash-lite",
  "gemini-3-flash-preview",
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-2.0-flash-lite",
  "gemini-2.0-flash",
  "gemini-flash-latest",
  "gemini-flash-lite-latest",
]);

const MAX_TOKENS_CAP = 2048;

/* ---------------------------- rate limiting ---------------------------- */

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 10;

// Cap how many distinct clients we track so a flood of unique IPs can't grow
// this map without bound.
const RATE_LIMIT_MAX_TRACKED = 5000;

/** ip -> timestamps of that client's requests inside the current window */
const requestLog = new Map();

function getClientIp(req) {
  const headers = req.headers || {};

  // Vercel puts the real client IP first in x-forwarded-for.
  const forwarded = headers["x-forwarded-for"];
  const forwardedValue = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  if (typeof forwardedValue === "string" && forwardedValue.trim()) {
    return forwardedValue.split(",")[0].trim();
  }

  const realIp = headers["x-real-ip"];
  if (typeof realIp === "string" && realIp.trim()) return realIp.trim();

  return req.socket?.remoteAddress || "unknown";
}

function pruneRequestLog(cutoff) {
  if (requestLog.size <= RATE_LIMIT_MAX_TRACKED) return;

  // Drop anyone whose most recent request already fell out of the window.
  for (const [ip, times] of requestLog) {
    if (times[times.length - 1] <= cutoff) requestLog.delete(ip);
  }

  // Still oversized (every entry active): evict oldest-inserted first.
  let excess = requestLog.size - RATE_LIMIT_MAX_TRACKED;
  if (excess <= 0) return;
  for (const ip of requestLog.keys()) {
    requestLog.delete(ip);
    if (--excess <= 0) break;
  }
}

/**
 * Sliding-window limiter. When blocked, reports how many seconds until the
 * oldest request in the window expires.
 */
function checkRateLimit(ip, now = Date.now()) {
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  pruneRequestLog(cutoff);

  const recent = (requestLog.get(ip) || []).filter((t) => t > cutoff);

  if (recent.length >= RATE_LIMIT_MAX_REQUESTS) {
    requestLog.set(ip, recent);
    const retryAfter = Math.max(
      1,
      Math.ceil((recent[0] + RATE_LIMIT_WINDOW_MS - now) / 1000)
    );
    return { allowed: false, retryAfter };
  }

  recent.push(now);
  requestLog.set(ip, recent);
  return { allowed: true };
}

/* --------------------- Anthropic <-> Gemini translation --------------------- */

const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";

/**
 * Anthropic message content is either a plain string or an array of blocks.
 * Gemini wants a flat parts[] array.
 */
function toGeminiParts(content) {
  if (typeof content === "string") return [{ text: content }];
  if (!Array.isArray(content)) return [];

  const parts = [];
  for (const block of content) {
    if (block?.type === "text" && typeof block.text === "string") {
      parts.push({ text: block.text });
    } else if (block?.type === "image" && block.source?.type === "base64") {
      parts.push({
        inlineData: {
          mimeType: block.source.media_type,
          data: block.source.data,
        },
      });
    }
  }
  return parts;
}

function toGeminiRequest({ system, messages, max_tokens }) {
  const body = {
    contents: messages.map((m) => ({
      // Anthropic calls it "assistant"; Gemini calls it "model".
      role: m.role === "assistant" ? "model" : "user",
      parts: toGeminiParts(m.content),
    })),
    generationConfig: {
      maxOutputTokens: Math.min(max_tokens || 1000, MAX_TOKENS_CAP),
      // Every caller in the app parses the reply with JSON.parse, so ask
      // Gemini to guarantee valid JSON rather than relying on the prompt.
      responseMimeType: "application/json",
    },
  };

  if (typeof system === "string" && system.trim()) {
    body.systemInstruction = { parts: [{ text: system }] };
  }

  return body;
}

/** Rebuild Gemini's reply as the Anthropic content-block shape App.jsx expects. */
function toAnthropicResponse(data) {
  const candidate = data?.candidates?.[0];
  const text = (candidate?.content?.parts || [])
    .map((p) => (typeof p.text === "string" ? p.text : ""))
    .filter(Boolean)
    .join("");

  if (!text) {
    // Safety block, empty candidate, or output truncated before any text.
    const reason =
      data?.promptFeedback?.blockReason || candidate?.finishReason || "unknown";
    return { error: `Model returned no content (${reason})` };
  }

  return { content: [{ type: "text", text }] };
}

/* ------------------------------- handler ------------------------------- */

export default async function handler(req, res) {
  // TEMPORARY: enumerate models this key can address. Removed after pinning.
  if (req.method === "GET") {
    const k = process.env.GEMINI_API_KEY;
    if (!k) return res.status(500).json({ error: "GEMINI_API_KEY is not set" });
    const r = await fetch(`${GEMINI_ENDPOINT}?pageSize=200`, {
      headers: { "x-goog-api-key": k },
    });
    const d = await r.json();
    return res.status(r.status).json({
      models: (d.models || [])
        .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
        .map((m) => m.name),
    });
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const limit = checkRateLimit(getClientIp(req));
  if (!limit.allowed) {
    res.setHeader?.("retry-after", String(limit.retryAfter));
    return res.status(429).json({
      error: `Too many requests. Please wait ${limit.retryAfter}s and try again.`,
    });
  }

  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    return res.status(500).json({
      error:
        "GEMINI_API_KEY is not set. Copy .env.example to .env and add your key.",
    });
  }

  const { model, messages, system, max_tokens } = req.body || {};

  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: "messages must be a non-empty array" });
  }
  if (!ALLOWED_MODELS.has(model)) {
    return res.status(400).json({ error: "Unsupported model: " + model });
  }

  try {
    const upstream = await fetch(
      `${GEMINI_ENDPOINT}/${model}:generateContent`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": key,
        },
        body: JSON.stringify(toGeminiRequest({ system, messages, max_tokens })),
      }
    );

    const data = await upstream.json();

    if (!upstream.ok) {
      // Gemini errors are {error:{message}}, which the frontend already reads.
      return res.status(upstream.status).json(data);
    }

    return res.status(200).json(toAnthropicResponse(data));
  } catch (err) {
    return res.status(502).json({ error: "Upstream request failed" });
  }
}
