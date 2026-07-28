/**
 * POST /api/claude
 *
 * The browser never sees the Anthropic key. The frontend posts a Messages API
 * payload here; this function attaches credentials and forwards it.
 *
 * Runs as a Vercel/Netlify serverless function in production and as Vite
 * middleware in development (see vite.config.js).
 */

const ALLOWED_MODELS = new Set([
  "claude-sonnet-4-6",
  "claude-opus-4-6",
  "claude-haiku-4-5-20251001",
]);

const MAX_TOKENS_CAP = 1500;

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

/* ------------------------------- handler ------------------------------- */

export default async function handler(req, res) {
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

  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) {
    return res.status(500).json({
      error:
        "ANTHROPIC_API_KEY is not set. Copy .env.example to .env and add your key.",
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
    const upstream = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        system,
        messages,
        max_tokens: Math.min(max_tokens || 1000, MAX_TOKENS_CAP),
      }),
    });

    const data = await upstream.json();
    return res.status(upstream.status).json(data);
  } catch (err) {
    return res.status(502).json({ error: "Upstream request failed" });
  }
}
