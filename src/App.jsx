import { useState, useRef, useEffect } from "react";
import "./app.css";
import {
  MessageSquare,
  ClipboardList,
  Activity,
  MapPin,
  Send,
  Paperclip,
  Pencil,
  Check,
  X,
  ChevronDown,
  ShieldCheck,
  AlertTriangle,
  ExternalLink,
  Loader2,
  CreditCard,
  Image as ImageIcon,
  FileText,
  Crosshair,
  Braces,
  LayoutGrid,
} from "lucide-react";

/* ------------------------------------------------------------------ */
/*  Avocado Health AI — conversational intake, living chart, care nav   */
/* ------------------------------------------------------------------ */

const MODEL = "gemini-3.1-flash-lite";
const API_URL = "/api/claude";

const SAMPLE_INSURANCE = {
  provider: "UnitedHealthcare",
  plan: "Choice Plus PPO",
  network: "In-network — national PPO",
  memberId: "123456789",
  group: "UHC-0042117",
  verified: true,
  benefits: {
    Deductible: "$1,500 individual · $420 met",
    "Primary care visit": "$25 copay",
    "Specialist visit": "$50 copay",
    "Urgent care": "$50 copay",
    "Emergency room": "$350 copay, waived if admitted",
    Coinsurance: "20% after deductible",
    "Out-of-pocket max": "$4,000",
  },
};

/* The demo recognizes one plan. Anything else is stored but not priced. */
function matchesSample(provider, memberId) {
  const p = String(provider || "").toLowerCase().replace(/[^a-z]/g, "");
  const id = String(memberId || "").replace(/\D/g, "");
  const known = p.includes("unitedhealthcare") || p.includes("unitedhealth") || p === "uhc";
  return known && id === "123456789";
}

const TABS = [
  { id: "chat", label: "Chat", icon: MessageSquare },
  { id: "timeline", label: "Patient Timeline", icon: ClipboardList },
  { id: "events", label: "Clinical Events", icon: Activity },
  { id: "insurance", label: "Insurance", icon: CreditCard },
  { id: "care", label: "Find Care Near Me", icon: MapPin },
];

const todayISO = () => new Date().toISOString().slice(0, 10);

const prettyDate = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
};

async function callClaude({ system, messages }) {
  const res = await fetch(API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: MODEL, max_tokens: 1000, system, messages }),
  });
  const data = await res.json();
  if (data.error) throw new Error(data.error.message || String(data.error));
  return (data.content || [])
    .map((b) => (b.type === "text" ? b.text : ""))
    .filter(Boolean)
    .join("\n");
}

function parseJSON(text) {
  const clean = String(text || "")
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .trim();
  const start = clean.indexOf("{");
  const end = clean.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error("no json");
  return JSON.parse(clean.slice(start, end + 1));
}

/* ----------------------------- prompts ----------------------------- */

const INTAKE_SYSTEM = `You are the intake assistant for Avocado Health AI. You do two jobs at once.

1) Talk to the patient. Warm, plain language, no jargon, 1-3 short sentences. Ask at most one focused follow-up question per turn (onset, severity 0-10, location, quality, what makes it better or worse, associated symptoms, red flags, medications, relevant history). Invite a photo upload when a visual would help. Never diagnose. If the patient describes something potentially life threatening, tell them plainly to seek emergency care now.

2) Maintain a structured clinical event store. For each new patient message decide whether it CREATES a new clinical event, UPDATES an existing one, or should be IGNORED as small talk. Strongly prefer updating an existing event over creating a near-duplicate. One symptom = one evolving event, even across many messages.

Also write clinician-style timeline documentation for anything new: concise, objective, third person, medically descriptive, past/present tense clinical voice. Example: "Patient reports headache beginning approximately three days ago. Pain localized behind the left eye." Do not document anything the patient did not say. If nothing clinically meaningful was said, return an empty timelineAdditions array.

Reply with ONLY a JSON object, no markdown fences, no commentary:
{
  "reply": "your message to the patient",
  "eventOps": [
    {"op":"create","name":"Headache","category":"Symptom","attributes":{"Status":"Active","Onset":"3 days ago","Severity":"7/10","Location":"Left retro-orbital"},"confidence":0.95,"historyNote":"Event created"},
    {"op":"update","id":"evt_1","attributes":{"Severity":"7/10"},"confidence":0.97,"historyNote":"Severity updated"}
  ],
  "timelineAdditions": [{"date":"YYYY-MM-DD","text":"Patient reports ..."}]
}

Rules: attributes are short label/value pairs; always include Status (Active, Improving, Worsening, or Resolved) on creation. category is one of Symptom, Condition, Medication, Vital, History, Allergy. confidence is 0-1. Use existing event ids exactly as given. Use the provided date for timeline entries unless the patient clearly refers to an earlier day.`;

const CARE_SYSTEM = `You are the care navigation engine for Avocado Health AI. You read a patient's documented clinical timeline and structured events, then recommend the appropriate level of care and nearby options.

Choose exactly one level: "Primary Care Physician", "Urgent Care", or "Emergency Department".
- Emergency Department for red flags: chest pain with shortness of breath, stroke signs, thunderclap or worst-ever headache, headache with neuro deficit or vision loss, severe abdominal pain, uncontrolled bleeding, altered mental status, anaphylaxis, suicidal intent.
- Urgent Care for acute but non-life-threatening problems needing attention within a day or two: lacerations, likely fractures, infections, moderate dehydration, worsening symptoms.
- Primary Care Physician for chronic, mild, or routine follow-up concerns.

Then list about five real, well known clinics or practices near the stated location that match that level of care, plus three free or reduced-cost community clinics in that area (FQHCs, charity clinics, county health departments). Use real organization names and their real official homepage domains. If you are not confident a URL is correct, use an empty string. Costs are illustrative estimates. If benefit detail is supplied, price each clinic from it: use the copay that matches the recommended level of care, note when a clinic is out of network or when the unmet deductible applies instead of a copay, and write costs like "$50 copay" or "$50 copay + labs". If a plan name is given without benefit detail, give a plausible range and say it is unverified. With no coverage at all, give cash-price ranges.

Reply with ONLY a JSON object, no fences:
{
  "level": "Urgent Care",
  "emergency": false,
  "explanation": "2-3 sentences in plain language explaining the recommendation, ending with a note that this is informational only and not a medical diagnosis.",
  "redFlags": ["short phrase", "..."],
  "clinics": [{"name":"","acceptsInsurance":true,"cost":"$40 estimate","walkIns":"Yes","website":"https://..."}],
  "freeClinics": [{"name":"","services":"","assistance":"","website":"https://..."}]
}
If emergency is true, still fill clinics with nearby emergency departments and set walkIns to "24/7".`;

/* ------------------------------ app -------------------------------- */

export default function AvocadoHealthAI() {
  const [tab, setTab] = useState("chat");
  const [messages, setMessages] = useState([
    {
      role: "assistant",
      text: "Hi, I'm the Avocado Health intake assistant. Tell me what's been going on in your own words — when it started, where it hurts, anything that's changed. I'll organize it into a chart for your visit.",
    },
  ]);
  const [draft, setDraft] = useState("");
  const [thinking, setThinking] = useState(false);
  const [events, setEvents] = useState([]);
  const [timeline, setTimeline] = useState([]);
  const [insurance, setInsurance] = useState(null);
  const [toast, setToast] = useState(null);

  const showToast = (text) => {
    setToast({ text, key: Date.now() });
    setTimeout(() => setToast(null), 2600);
  };

  /* ------------------------- event store ops ------------------------ */
  const applyOps = (ops, sourceIndex) => {
    if (!Array.isArray(ops) || ops.length === 0) return;
    let created = 0;
    let updated = 0;
    setEvents((prev) => {
      let next = [...prev];
      ops.forEach((op) => {
        if (!op || op.op === "ignore") return;
        if (op.op === "create" && op.name) {
          const id = "evt_" + (next.length + 1);
          next.push({
            id,
            name: op.name,
            category: op.category || "Symptom",
            attributes: op.attributes || {},
            confidence: typeof op.confidence === "number" ? op.confidence : 0.9,
            sourceMessages: [sourceIndex],
            history: [
              { at: new Date().toISOString(), note: op.historyNote || "Event created" },
            ],
            createdAt: new Date().toISOString(),
          });
          created += 1;
        } else if (op.op === "update") {
          const i = next.findIndex((e) => e.id === op.id || e.name === op.name);
          if (i === -1) return;
          const e = next[i];
          next[i] = {
            ...e,
            name: op.name || e.name,
            attributes: { ...e.attributes, ...(op.attributes || {}) },
            confidence:
              typeof op.confidence === "number" ? op.confidence : e.confidence,
            sourceMessages: [...new Set([...e.sourceMessages, sourceIndex])],
            history: [
              ...e.history,
              { at: new Date().toISOString(), note: op.historyNote || "Event updated" },
            ],
          };
          updated += 1;
        }
      });
      return next;
    });
    if (created || updated) {
      const parts = [];
      if (created) parts.push(created + (created > 1 ? " events added" : " event added"));
      if (updated) parts.push(updated + (updated > 1 ? " events updated" : " event updated"));
      showToast("Chart updated — " + parts.join(", "));
    }
  };

  const applyTimeline = (additions) => {
    if (!Array.isArray(additions) || additions.length === 0) return;
    setTimeline((prev) => {
      const next = [...prev];
      additions.forEach((a) => {
        if (!a || !a.text) return;
        const date = a.date || todayISO();
        const i = next.findIndex((t) => t.date === date);
        if (i === -1) {
          next.push({ date, text: a.text.trim(), edited: false });
        } else {
          next[i] = { ...next[i], text: next[i].text + "\n\n" + a.text.trim() };
        }
      });
      return next.sort((a, b) => (a.date < b.date ? 1 : -1));
    });
  };

  /* ---------------------------- sending ----------------------------- */
  const send = async (payload) => {
    const userMsg = {
      role: "user",
      text: payload.text,
      attachment: payload.attachment || null,
    };
    const history = [...messages, userMsg];
    setMessages(history);
    setDraft("");
    setThinking(true);

    const sourceIndex = history.filter((m) => m.role === "user").length;

    const storeSnapshot = JSON.stringify(
      events.map((e) => ({ id: e.id, name: e.name, attributes: e.attributes })),
      null,
      0
    );

    const apiMessages = history.slice(-14).map((m, i, arr) => {
      const isLast = i === arr.length - 1;
      if (m.role === "assistant") return { role: "assistant", content: m.text };
      const blocks = [];
      if (isLast && m.attachment && m.attachment.base64) {
        blocks.push({
          type: "image",
          source: {
            type: "base64",
            media_type: m.attachment.mediaType,
            data: m.attachment.base64,
          },
        });
      } else if (m.attachment) {
        blocks.push({ type: "text", text: "[patient uploaded: " + m.attachment.label + "]" });
      }
      blocks.push({
        type: "text",
        text: isLast
          ? m.text +
            "\n\n<state>Today is " +
            todayISO() +
            ". Existing clinical events: " +
            (storeSnapshot === "[]" ? "none yet" : storeSnapshot) +
            "</state>"
          : m.text,
      });
      return { role: "user", content: blocks };
    });

    try {
      const raw = await callClaude({ system: INTAKE_SYSTEM, messages: apiMessages });
      const out = parseJSON(raw);
      setMessages((prev) => [
        ...prev,
        { role: "assistant", text: out.reply || "Got it — tell me more." },
      ]);
      applyOps(out.eventOps, sourceIndex);
      applyTimeline(out.timelineAdditions);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          text: "That message didn't go through. Send it again and I'll pick up where we left off.",
        },
      ]);
    } finally {
      setThinking(false);
    }
  };

  return (
    <div className="av-root">
      <aside className="av-rail">
        <Brand />
        <nav className="av-nav">
          {TABS.map((t) => {
            const Icon = t.icon;
            const badge =
              t.id === "events" && events.length
                ? events.length
                : t.id === "timeline" && timeline.length
                ? timeline.length
                : t.id === "insurance" && insurance
                ? "✓"
                : null;
            return (
              <button
                key={t.id}
                className={"av-navbtn" + (tab === t.id ? " is-on" : "")}
                onClick={() => setTab(t.id)}
                aria-current={tab === t.id}
              >
                <Icon size={17} strokeWidth={2} />
                <span>{t.label}</span>
                {badge ? <em className="av-count">{badge}</em> : null}
              </button>
            );
          })}
        </nav>
        <div className="av-railfoot">
          <div className={"av-pulse" + (thinking ? " is-live" : "")}>
            <span className="av-dot" />
            {thinking ? "Reading for clinical events" : "Listening"}
          </div>
          <p className="av-legal">Demonstration only. Not a medical device and not medical advice.</p>
        </div>
      </aside>

      <main className="av-main">
        {tab === "chat" && (
          <ChatTab
            messages={messages}
            draft={draft}
            setDraft={setDraft}
            thinking={thinking}
            onSend={send}
            insurance={insurance}
            setInsurance={setInsurance}
            showToast={showToast}
          />
        )}
        {tab === "timeline" && <TimelineTab timeline={timeline} setTimeline={setTimeline} />}
        {tab === "events" && <EventsTab events={events} />}
        {tab === "insurance" && (
          <InsuranceTab
            insurance={insurance}
            setInsurance={setInsurance}
            setTab={setTab}
            showToast={showToast}
          />
        )}
        {tab === "care" && (
          <CareTab events={events} timeline={timeline} insurance={insurance} />
        )}
      </main>

      {toast && (
        <div className="av-toast" key={toast.key}>
          <Check size={14} strokeWidth={3} />
          {toast.text}
        </div>
      )}
    </div>
  );
}

/* ----------------------------- brand ------------------------------- */

function AvocadoMark({ size = 26 }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <path
        d="M12 1.6c-3.6 0-6.2 3.3-6.2 7.2 0 2.3-1.1 3.6-1.1 6.2 0 4.5 3.2 7.4 7.3 7.4s7.3-2.9 7.3-7.4c0-2.6-1.1-3.9-1.1-6.2 0-3.9-2.6-7.2-6.2-7.2z"
        fill="var(--rind)"
      />
      <path
        d="M12 4c-2.4 0-4.1 2.3-4.1 5.1 0 2-1.1 3.1-1.1 5.6 0 3.3 2.3 5.4 5.2 5.4s5.2-2.1 5.2-5.4c0-2.5-1.1-3.6-1.1-5.6C16.1 6.3 14.4 4 12 4z"
        fill="var(--flesh)"
      />
      <circle cx="12" cy="14.4" r="2.9" fill="var(--pit)" />
    </svg>
  );
}

function Brand() {
  return (
    <div className="av-brand">
      <span className="av-mark">
        <AvocadoMark />
      </span>
      <span className="av-brandtext">
        <strong>Avocado</strong>
        <em>Health AI</em>
      </span>
    </div>
  );
}

/* ------------------------------ chat ------------------------------- */

function ChatTab({ messages, draft, setDraft, thinking, onSend, insurance, setInsurance, showToast }) {
  const [menu, setMenu] = useState(false);
  const scroller = useRef(null);
  const fileRef = useRef(null);
  const pending = useRef("photo");

  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [messages, thinking]);

  const submit = () => {
    const t = draft.trim();
    if (!t || thinking) return;
    onSend({ text: t });
  };

  const pick = (kind) => {
    pending.current = kind;
    setMenu(false);
    if (fileRef.current) fileRef.current.click();
  };

  const onFile = (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    const kind = pending.current;

    if (kind === "insurance") {
      setInsurance({ ...SAMPLE_INSURANCE, source: "Card upload" });
      showToast("Insurance card read — UnitedHealthcare");
      const reader = new FileReader();
      reader.onload = () => {
        onSend({
          text: "I'm uploading my insurance card.",
          attachment: {
            label: "insurance card",
            kind: "insurance",
            preview: String(reader.result),
            name: file.name,
          },
        });
      };
      reader.readAsDataURL(file);
      return;
    }

    const labels = {
      photo: "photo of the affected area",
      medication: "medication bottle",
      lab: "lab report",
    };
    const isImage = file.type.startsWith("image/");
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result);
      onSend({
        text: "I'm uploading a " + labels[kind] + ".",
        attachment: {
          label: labels[kind],
          kind,
          name: file.name,
          preview: isImage ? dataUrl : null,
          base64: isImage ? dataUrl.split(",")[1] : null,
          mediaType: isImage ? file.type : null,
        },
      });
    };
    reader.readAsDataURL(file);
  };

  return (
    <div className="av-chat">
      <Header
        title="Chat"
        sub="Everything you say here is organized into your chart as we talk."
        right={
          insurance ? (
            <span className="av-chip av-chip-green">
              <ShieldCheck size={13} /> {insurance.provider} on file
            </span>
          ) : null
        }
      />

      <div className="av-thread" ref={scroller}>
        {messages.map((m, i) => (
          <div key={i} className={"av-msg av-" + m.role}>
            {m.role === "assistant" && (
              <span className="av-avatar">
                <AvocadoMark size={16} />
              </span>
            )}
            <div className="av-bubble">
              {m.attachment && m.attachment.preview && (
                <img className="av-shot" src={m.attachment.preview} alt={m.attachment.label} />
              )}
              {m.attachment && !m.attachment.preview && (
                <span className="av-file">
                  <FileText size={13} /> {m.attachment.name}
                </span>
              )}
              <p>{m.text}</p>
            </div>
          </div>
        ))}
        {thinking && (
          <div className="av-msg av-assistant">
            <span className="av-avatar">
              <AvocadoMark size={16} />
            </span>
            <div className="av-bubble av-typing">
              <i /> <i /> <i />
            </div>
          </div>
        )}
      </div>

      <div className="av-composer">
        {menu && (
          <div className="av-menu">
            <button onClick={() => pick("insurance")}>
              <CreditCard size={15} /> Insurance card
            </button>
            <button onClick={() => pick("photo")}>
              <ImageIcon size={15} /> Photo of the area
            </button>
            <button onClick={() => pick("medication")}>
              <FileText size={15} /> Medication bottle
            </button>
            <button onClick={() => pick("lab")}>
              <FileText size={15} /> Lab report
            </button>
          </div>
        )}
        <button
          className="av-icon"
          onClick={() => setMenu((v) => !v)}
          aria-label="Add a photo or document"
        >
          <Paperclip size={18} />
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*,application/pdf"
          onChange={onFile}
          style={{ display: "none" }}
        />
        <textarea
          className="av-input"
          rows={1}
          placeholder="Describe what you're feeling…"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <button className="av-send" onClick={submit} disabled={thinking || !draft.trim()}>
          <Send size={17} />
        </button>
      </div>
    </div>
  );
}

/* ---------------------------- timeline ----------------------------- */

function TimelineTab({ timeline, setTimeline }) {
  const [editing, setEditing] = useState(null);
  const [buffer, setBuffer] = useState("");

  const save = (date) => {
    setTimeline((prev) =>
      prev.map((t) => (t.date === date ? { ...t, text: buffer, edited: true } : t))
    );
    setEditing(null);
  };

  return (
    <div className="av-scroll">
      <Header
        title="Patient Timeline"
        sub="Clinical notes written from your conversation. Edit anything that isn't right."
      />
      {timeline.length === 0 ? (
        <Empty
          icon={ClipboardList}
          title="No notes yet"
          body="Start describing your symptoms in Chat. Notes appear here the moment something clinically meaningful comes up."
        />
      ) : (
        <ol className="av-stem">
          {timeline.map((t) => (
            <li className="av-entry" key={t.date}>
              <span className="av-node" />
              <div className="av-entrycard">
                <div className="av-entryhead">
                  <h3>{prettyDate(t.date)}</h3>
                  {t.edited && <span className="av-chip">Edited</span>}
                  {editing === t.date ? (
                    <span className="av-actions">
                      <button className="av-mini" onClick={() => save(t.date)}>
                        <Check size={13} /> Save note
                      </button>
                      <button className="av-mini av-ghost" onClick={() => setEditing(null)}>
                        <X size={13} /> Cancel
                      </button>
                    </span>
                  ) : (
                    <button
                      className="av-mini av-ghost"
                      onClick={() => {
                        setEditing(t.date);
                        setBuffer(t.text);
                      }}
                    >
                      <Pencil size={13} /> Edit
                    </button>
                  )}
                </div>
                {editing === t.date ? (
                  <textarea
                    className="av-note-edit"
                    value={buffer}
                    onChange={(e) => setBuffer(e.target.value)}
                  />
                ) : (
                  <div className="av-note">
                    {t.text.split("\n").filter(Boolean).map((line, i) => (
                      <p key={i}>{line}</p>
                    ))}
                  </div>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/* ----------------------------- events ------------------------------ */

function EventsTab({ events }) {
  const [view, setView] = useState("cards");
  const [open, setOpen] = useState({});

  return (
    <div className="av-scroll">
      <Header
        title="Clinical Events"
        sub="The structured record behind everything else in the app."
        right={
          <div className="av-toggle">
            <button
              className={view === "cards" ? "is-on" : ""}
              onClick={() => setView("cards")}
            >
              <LayoutGrid size={13} /> Cards
            </button>
            <button className={view === "json" ? "is-on" : ""} onClick={() => setView("json")}>
              <Braces size={13} /> Raw JSON
            </button>
          </div>
        }
      />

      {events.length === 0 ? (
        <Empty
          icon={Activity}
          title="No events detected"
          body="Symptoms, medications, and history are captured automatically as you chat. Nothing here yet."
        />
      ) : view === "json" ? (
        <pre className="av-json">{JSON.stringify({ events }, null, 2)}</pre>
      ) : (
        <div className="av-cards">
          {events.map((e) => {
            const isOpen = !!open[e.id];
            const status = (e.attributes.Status || "Active").toLowerCase();
            return (
              <article className="av-card" key={e.id}>
                <button
                  className="av-cardhead"
                  onClick={() => setOpen((o) => ({ ...o, [e.id]: !o[e.id] }))}
                >
                  <span className="av-cardtitle">
                    <h3>{e.name}</h3>
                    <span className={"av-status av-" + status.replace(/\s/g, "")}>
                      {e.attributes.Status || "Active"}
                    </span>
                  </span>
                  <span className="av-cardmeta">
                    <span className="av-mono">{e.category}</span>
                    <ChevronDown size={16} className={isOpen ? "av-flip" : ""} />
                  </span>
                </button>

                <div className={"av-cardbody" + (isOpen ? " is-open" : "")}>
                  <dl className="av-attrs">
                    {Object.entries(e.attributes).map(([k, v]) => (
                      <div key={k}>
                        <dt>{k}</dt>
                        <dd>{String(v)}</dd>
                      </div>
                    ))}
                  </dl>

                  <div className="av-conf">
                    <span className="av-mono">Confidence</span>
                    <span className="av-bar">
                      <i style={{ width: Math.round(e.confidence * 100) + "%" }} />
                    </span>
                    <span className="av-mono">{Math.round(e.confidence * 100)}%</span>
                  </div>

                  <div className="av-sources">
                    <span className="av-mono">Source messages</span>
                    {e.sourceMessages.map((s) => (
                      <em key={s}>#{s}</em>
                    ))}
                  </div>

                  <ul className="av-history">
                    {e.history.map((h, i) => (
                      <li key={i}>
                        <span className="av-mono">
                          {new Date(h.at).toLocaleTimeString("en-US", {
                            hour: "numeric",
                            minute: "2-digit",
                          })}
                        </span>
                        {h.note}
                      </li>
                    ))}
                  </ul>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ---------------------------- insurance ---------------------------- */

function InsuranceTab({ insurance, setInsurance, setTab, showToast }) {
  const [form, setForm] = useState({
    provider: insurance ? insurance.provider : "",
    plan: insurance ? insurance.plan : "",
    memberId: insurance ? insurance.memberId : "",
    group: insurance && insurance.group ? insurance.group : "",
  });
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const check = () => {
    if (!form.provider.trim() || !form.memberId.trim()) {
      setError("Enter the plan name and member ID from the front of your card.");
      return;
    }
    setError("");
    setChecking(true);
    // Stands in for a real eligibility call.
    setTimeout(() => {
      if (matchesSample(form.provider, form.memberId)) {
        setInsurance({ ...SAMPLE_INSURANCE, plan: form.plan.trim() || SAMPLE_INSURANCE.plan, group: form.group.trim() || SAMPLE_INSURANCE.group, source: "Entered by patient" });
        showToast("Coverage found — UnitedHealthcare Choice Plus PPO");
      } else {
        setInsurance({
          provider: form.provider.trim(),
          plan: form.plan.trim() || "Plan not specified",
          network: "Network unknown",
          memberId: form.memberId.trim(),
          group: form.group.trim(),
          verified: false,
          benefits: null,
          source: "Entered by patient",
        });
        showToast("Coverage saved without benefit detail");
      }
      setChecking(false);
    }, 700);
  };

  const clear = () => {
    setInsurance(null);
    setForm({ provider: "", plan: "", memberId: "", group: "" });
    showToast("Coverage removed — estimates switch to self-pay");
  };

  return (
    <div className="av-scroll">
      <Header
        title="Insurance"
        sub="Add your plan so cost estimates in Find Care reflect what you'd actually owe."
      />

      <div className="av-inswrap">
        <section className="av-panel">
          <h3>Your plan</h3>
          <div className="av-fields">
            <label className="av-field av-wide">
              <span>Insurance provider</span>
              <input
                value={form.provider}
                onChange={set("provider")}
                placeholder="UnitedHealthcare"
                list="av-providers"
              />
              <datalist id="av-providers">
                <option value="UnitedHealthcare" />
                <option value="Blue Cross Blue Shield" />
                <option value="Aetna" />
                <option value="Cigna" />
                <option value="Humana" />
              </datalist>
            </label>
            <label className="av-field av-wide">
              <span>Plan name <em>optional</em></span>
              <input value={form.plan} onChange={set("plan")} placeholder="Choice Plus PPO" />
            </label>
            <label className="av-field">
              <span>Member ID</span>
              <input
                value={form.memberId}
                onChange={set("memberId")}
                placeholder="123456789"
                inputMode="numeric"
                onKeyDown={(e) => e.key === "Enter" && check()}
              />
            </label>
            <label className="av-field">
              <span>Group number <em>optional</em></span>
              <input value={form.group} onChange={set("group")} placeholder="UHC-0042117" />
            </label>
          </div>

          <div className="av-panelfoot">
            <button className="av-cta av-small" onClick={check} disabled={checking}>
              {checking ? (
                <>
                  <Loader2 size={15} className="av-spin" /> Checking coverage
                </>
              ) : (
                "Check coverage"
              )}
            </button>
            {insurance && (
              <button className="av-mini av-ghost" onClick={clear}>
                <X size={13} /> Remove coverage
              </button>
            )}
          </div>
          {error && <p className="av-err">{error}</p>}
          <p className="av-hint">
            Eligibility isn't live in this demo. One plan resolves to full benefit detail:
            <strong> UnitedHealthcare</strong>, member ID <strong>123456789</strong>. Anything
            else is saved by name only.
          </p>
        </section>

        {insurance ? (
          <section className={"av-panel av-result" + (insurance.verified ? " is-ok" : " is-partial")}>
            <span className="av-reclabel">
              {insurance.verified ? <ShieldCheck size={15} /> : <AlertTriangle size={15} />}
              {insurance.verified ? "Coverage active" : "Saved without benefit detail"}
            </span>
            <h3>{insurance.provider}</h3>
            <p className="av-plansub">
              {insurance.plan} · {insurance.network}
            </p>

            <div className="av-insgrid">
              <div>
                <dt>Member ID</dt>
                <dd className="av-mono">•••••{insurance.memberId.slice(-4)}</dd>
              </div>
              {insurance.group && (
                <div>
                  <dt>Group</dt>
                  <dd className="av-mono">{insurance.group}</dd>
                </div>
              )}
              <div>
                <dt>On file from</dt>
                <dd>{insurance.source || "Card upload"}</dd>
              </div>
            </div>

            {insurance.benefits ? (
              <>
                <h4 className="av-subhead">What you pay</h4>
                <ul className="av-benefits">
                  {Object.entries(insurance.benefits).map(([k, v]) => (
                    <li key={k}>
                      <span>{k}</span>
                      <em>{v}</em>
                    </li>
                  ))}
                </ul>
                <button className="av-mini" onClick={() => setTab("care")}>
                  Use this in Find Care <MapPin size={13} />
                </button>
              </>
            ) : (
              <p className="av-partialnote">
                This plan isn't in the demo's benefit data, so Find Care will show broad
                ranges instead of your exact copay. Enter the sample UnitedHealthcare
                credentials above to see full pricing.
              </p>
            )}
          </section>
        ) : (
          <section className="av-panel av-result">
            <Empty
              icon={CreditCard}
              title="No coverage on file"
              body="Add a plan here, or snap your card in Chat. Without one, Find Care shows self-pay cash prices and free clinic options."
            />
          </section>
        )}
      </div>
    </div>
  );
}

/* ---------------------------- find care ---------------------------- */

function CareTab({ events, timeline, insurance }) {
  const [location, setLocation] = useState("");
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);

  const useMyLocation = () => {
    if (!navigator.geolocation) {
      setError("This browser can't share a location. Type a ZIP code instead.");
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocation(
          pos.coords.latitude.toFixed(4) + ", " + pos.coords.longitude.toFixed(4)
        );
        setLocating(false);
        setError("");
      },
      () => {
        setLocating(false);
        setError("Location sharing was blocked. Type a ZIP code or city instead.");
      },
      { timeout: 8000 }
    );
  };

  const search = async () => {
    if (!location.trim()) {
      setError("Add a ZIP code or city so clinics can be matched to you.");
      return;
    }
    if (timeline.length === 0 && events.length === 0) {
      setError("There's nothing documented yet. Describe your symptoms in Chat first.");
      return;
    }
    setError("");
    setLoading(true);
    setResult(null);

    const chart =
      "TIMELINE:\n" +
      timeline
        .map((t) => prettyDate(t.date) + "\n" + t.text)
        .join("\n\n") +
      "\n\nSTRUCTURED EVENTS:\n" +
      JSON.stringify(
        events.map((e) => ({ name: e.name, category: e.category, attributes: e.attributes })),
        null,
        0
      ) +
      "\n\nLOCATION: " +
      location +
      "\n\nCOVERAGE: " +
      (insurance
        ? insurance.provider +
          " " +
          insurance.plan +
          " (" +
          insurance.network +
          ")" +
          (insurance.benefits
            ? "\nBENEFITS: " + JSON.stringify(insurance.benefits, null, 0)
            : "\nBENEFITS: none available — plan name only, label costs unverified")
        : "none on file — use self-pay cash price estimates");

    try {
      const raw = await callClaude({
        system: CARE_SYSTEM,
        messages: [{ role: "user", content: chart }],
      });
      setResult(parseJSON(raw));
    } catch (err) {
      setError("The recommendation didn't come back. Try again.");
    } finally {
      setLoading(false);
    }
  };

  if (!result && !loading) {
    return (
      <div className="av-blank">
        <div className="av-blankinner">
          <span className="av-blankmark">
            <AvocadoMark size={40} />
          </span>
          <h2>Find care near me</h2>
          <p>
            Your chart is read once you press the button — level of care, nearby clinics, and
            what you'd likely pay.
          </p>
          <div className="av-locrow">
            <span className="av-locfield">
              <MapPin size={15} />
              <input
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="ZIP code or city"
                onKeyDown={(e) => e.key === "Enter" && search()}
              />
            </span>
            <button className="av-mini av-ghost" onClick={useMyLocation} disabled={locating}>
              {locating ? <Loader2 size={13} className="av-spin" /> : <Crosshair size={13} />}
              Use my location
            </button>
          </div>
          <button className="av-cta" onClick={search}>
            Find care near me
          </button>
          {error && <p className="av-err">{error}</p>}
          <p className="av-legal av-center">
            Clinic names, hours, and prices in this demo are AI-generated estimates. Confirm
            with the clinic before you go.
          </p>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="av-blank">
        <div className="av-blankinner">
          <Loader2 size={30} className="av-spin av-green" />
          <h2>Reading your chart</h2>
          <p>Matching your documented symptoms to the right level of care near {location}.</p>
        </div>
      </div>
    );
  }

  const er = result.emergency || result.level === "Emergency Department";

  return (
    <div className="av-scroll">
      <Header
        title="Find Care Near Me"
        sub={"Based on your timeline · near " + location}
        right={
          <button className="av-mini av-ghost" onClick={() => setResult(null)}>
            Start over
          </button>
        }
      />

      <section className={"av-rec" + (er ? " is-er" : "")}>
        <span className="av-reclabel">
          {er ? <AlertTriangle size={15} /> : <ShieldCheck size={15} />}
          Recommended level of care
        </span>
        <h2>{result.level}</h2>
        <p>{result.explanation}</p>
        {Array.isArray(result.redFlags) && result.redFlags.length > 0 && (
          <ul className="av-flags">
            {result.redFlags.map((f, i) => (
              <li key={i}>{f}</li>
            ))}
          </ul>
        )}
      </section>

      {insurance ? (
        <section className="av-ins">
          <span className="av-reclabel">
            <CreditCard size={15} /> Coverage on file
          </span>
          <div className="av-insgrid">
            <div>
              <dt>Provider</dt>
              <dd>{insurance.provider}</dd>
            </div>
            <div>
              <dt>Plan</dt>
              <dd>{insurance.plan}</dd>
            </div>
            <div>
              <dt>Network</dt>
              <dd>{insurance.network}</dd>
            </div>
            <div>
              <dt>Member ID</dt>
              <dd className="av-mono">•••••{insurance.memberId.slice(-4)}</dd>
            </div>
            {insurance.benefits && (
              <div>
                <dt>This visit</dt>
                <dd>
                  {insurance.benefits[
                    result.level === "Emergency Department"
                      ? "Emergency room"
                      : result.level === "Urgent Care"
                      ? "Urgent care"
                      : "Primary care visit"
                  ]}
                </dd>
              </div>
            )}
          </div>
          <p className="av-legal">
            {insurance.verified
              ? "Eligibility isn't live in this demo — benefits shown are sample data for this plan."
              : "This plan has no benefit detail in the demo, so costs below are broad ranges."}
          </p>
        </section>
      ) : (
        <section className="av-ins av-selfpay">
          <span className="av-reclabel">
            <CreditCard size={15} /> No insurance on file
          </span>
          <p>
            Showing self-pay cash estimates. Upload an insurance card in Chat to switch to
            in-network pricing.
          </p>
        </section>
      )}

      <section className="av-block">
        <h3>Nearby {result.level === "Emergency Department" ? "emergency departments" : "clinics"}</h3>
        <div className="av-tablewrap">
          <table className="av-table">
            <thead>
              <tr>
                <th>Clinic</th>
                {insurance && <th>Accepts insurance</th>}
                <th>{insurance ? "Estimated patient cost" : "Estimated self-pay cost"}</th>
                <th>Walk-ins</th>
                <th>Website</th>
              </tr>
            </thead>
            <tbody>
              {(result.clinics || []).map((c, i) => (
                <tr key={i}>
                  <td className="av-strong">{c.name}</td>
                  {insurance && (
                    <td>{c.acceptsInsurance ? <span className="av-yes">✓</span> : "—"}</td>
                  )}
                  <td className="av-mono">{c.cost}</td>
                  <td>{c.walkIns}</td>
                  <td>
                    {c.website ? (
                      <a href={c.website} target="_blank" rel="noreferrer">
                        Visit <ExternalLink size={12} />
                      </a>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="av-legal">
          {insurance
            ? "All costs are estimates based on the plan on file and may change with the services provided."
            : "These prices are estimates only and may vary depending on services provided and clinic location."}
        </p>
      </section>

      {Array.isArray(result.freeClinics) && result.freeClinics.length > 0 && (
        <section className="av-block av-free">
          <h3>Free and reduced-cost clinics</h3>
          <p className="av-notice">
            Free and reduced-cost clinics generally require patients to meet income or other
            financial assistance eligibility requirements. Availability of services and
            eligibility criteria vary by clinic.
          </p>
          <div className="av-tablewrap">
            <table className="av-table">
              <thead>
                <tr>
                  <th>Clinic</th>
                  <th>Services</th>
                  <th>Financial assistance</th>
                  <th>Website</th>
                </tr>
              </thead>
              <tbody>
                {result.freeClinics.map((c, i) => (
                  <tr key={i}>
                    <td className="av-strong">{c.name}</td>
                    <td>{c.services}</td>
                    <td>{c.assistance}</td>
                    <td>
                      {c.website ? (
                        <a href={c.website} target="_blank" rel="noreferrer">
                          Visit <ExternalLink size={12} />
                        </a>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

/* ------------------------------ bits ------------------------------- */

function Header({ title, sub, right }) {
  return (
    <header className="av-head">
      <div>
        <h1>{title}</h1>
        <p>{sub}</p>
      </div>
      {right}
    </header>
  );
}

function Empty({ icon: Icon, title, body }) {
  return (
    <div className="av-empty">
      <Icon size={22} strokeWidth={1.6} />
      <h3>{title}</h3>
      <p>{body}</p>
    </div>
  );
}
