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

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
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
