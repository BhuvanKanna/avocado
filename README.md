# Avocado Health AI

Conversational patient intake that builds a living clinical timeline and helps patients find the right level of care.

A patient talks to an AI assistant in plain language. Clinically meaningful events are detected as the conversation happens and organized into an editable longitudinal record. When the patient is ready, the app reads that record, decides whether the situation calls for a primary care physician, urgent care, or an emergency department, and lists nearby clinics with estimated costs under their plan.

**This is a proof of concept, not a medical device.** Nothing it produces is medical advice, and the clinic names, hours, and prices are model-generated estimates.

---

## Running it

You need Node 18 or newer and a Google Gemini API key ([get one here](https://aistudio.google.com/apikey) — there's a free tier).

```bash
npm install
cp .env.example .env      # then paste your key into .env
npm run dev               # http://localhost:5173
```

That's it — `npm run dev` serves the frontend and the `/api/claude` route together.

To build for production:

```bash
npm run build             # static bundle in dist/
npm run preview           # serve the build locally (frontend only)
```

## Deploying

The repo is shaped for Vercel, which picks up `api/claude.js` as a serverless function automatically:

```bash
vercel
vercel env add GEMINI_API_KEY
vercel --prod
```

For Netlify, move `api/claude.js` to `netlify/functions/claude.js` and redirect `/api/claude` to it. For any other host, run `api/claude.js` behind Express — it's a plain request/response handler.

## How the key is protected

The browser never holds the model key. The frontend speaks the Anthropic Messages shape; `api/claude.js` is a provider adapter that translates those requests to Google's Gemini `generateContent` API, attaches `x-goog-api-key` from the environment, and translates the reply back into content blocks. Keeping the adapter at the boundary means switching providers never reaches `src/App.jsx` — only the allowlist and the translation functions change.

It also rejects non-POST requests, restricts the model to an allowlist, and caps `max_tokens`, so a scraped endpoint can't be turned into a general-purpose proxy. Because every caller parses the reply with `JSON.parse`, the adapter sets `responseMimeType: "application/json"` so Gemini guarantees valid JSON rather than the prompt merely asking for it.

It also rate limits per client IP — a sliding window of 10 requests per minute, keyed off `x-forwarded-for`, returning `429` with a `Retry-After` header. The counters live in the function's memory, so they reset on cold start and are not shared between concurrent instances: this blunts casual abuse but is not a hard guarantee. For a real ceiling, move the counters to a shared store (Vercel KV / Upstash Redis) and tune `RATE_LIMIT_MAX_REQUESTS` in `api/claude.js`.

Before putting this in front of real users, add an origin check as well.

## Layout

```
index.html            page shell
src/main.jsx          React mount
src/App.jsx           the whole app — tabs, event store, prompts
src/app.css           design tokens and styling
api/claude.js         serverless proxy that holds the API key
vite.config.js        build config + the same proxy mounted for dev
```

`src/App.jsx` holds two system prompts. `INTAKE_SYSTEM` runs on every patient message and returns one JSON object containing the reply, the operations to apply to the event store, and the clinical note text. `CARE_SYSTEM` runs only when the patient presses Find care near me, and reads the timeline rather than the raw chat.

## The event store

The store is the source of truth; the timeline, the events tab, and the care recommendation are all rendered from it. Each patient message is classified as creating an event, updating one, or being ignored as conversation. "My head hurts" → "it's a 7 out of 10" → "behind my left eye" → "it's gone now" stays a single Headache event that accumulates attributes and a change history, rather than four separate entries.

Timeline notes are editable. Later AI additions append to an edited note instead of overwriting it, so a correction survives the rest of the conversation.

## Insurance

The Insurance tab takes a provider, plan, member ID, and group number. Eligibility checking is stubbed: one set of credentials resolves to a fully populated sample plan.

| Field | Value |
| ----- | ----- |
| Provider | UnitedHealthcare |
| Member ID | 123456789 |

That plan carries real-shaped benefit detail — a $1,500 deductible with $420 met, $25 primary care, $50 urgent care, $350 emergency room, 20% coinsurance — and those numbers drive the cost column in Find Care. Any other provider or ID is stored by name only, and estimates fall back to broad ranges. With no plan at all, the app switches to self-pay cash prices and surfaces free and reduced-cost clinics.

Uploading a card through the paperclip in Chat loads the same sample plan.

To swap in different sample data, edit `SAMPLE_INSURANCE` and `matchesSample()` near the top of `src/App.jsx`.

## A demo script that shows everything

1. In Chat: "I've had a headache for three days." Then "it's about a 7 out of 10," then "it's behind my left eye and worse when I bend forward," then "I threw up this morning."
2. Open Clinical Events — one Headache event with accumulated attributes, plus a separate vomiting event. Flip to Raw JSON.
3. Open Patient Timeline, edit a note, and watch the edit persist as you keep chatting.
4. Enter the sample plan in Insurance.
5. Open Find Care, type a ZIP code, and press the button.

For the emergency path, start a fresh session with chest pain and shortness of breath.

## Known limits

Clinic data is generated by the model rather than looked up, so names are plausible but unverified and URLs are occasionally wrong — a production version would sit on a real places API and a price transparency feed. State lives in memory and resets on refresh; there's no persistence, no auth, and no PHI handling, none of which is appropriate for real patient data as written.
