// ============================================================
// English Seekho - Baba Angrez : proxy server
//
// The Gemini API key lives ONLY here, in the environment variable
// GEMINI_API_KEY (Render > Environment). It is never in the app / APK.
//
// Endpoints
//   GET  /health      -> { ok: true }
//   POST /api/chat    -> Baba voice lesson ("Sirf Awaz se Seekho")
//        body  { history: [{ user, baba }], message,
//                askedQuestion?, nextQuestion?, userName?, lessonTitle? }
//        reply { english, urdu, roman_urdu }
//   POST /api/ustaad  -> Baba Angrez chat / quiz screen
//        body  { contents: [{ role: "user"|"model", parts: [{ text }] }] }
//        reply Gemini's own answer (same as before, the app reads it)
//   POST /api/photo   -> Camera se Seekho
//        body  { mimeType: "image/jpeg"|"image/png"|"image/webp", data: base64 }
//        reply Gemini's own answer
// ============================================================

const express = require('express');
const cors = require('cors');
const { rateLimit } = require('express-rate-limit');

// Local testing only: load server/.env if it exists (Node 20.12+).
// On Render the variables come from the dashboard.
try {
  process.loadEnvFile?.('.env');
} catch (_) {
  /* no .env file: fine */
}

const PORT = process.env.PORT || 3000;
const API_KEY = (process.env.GEMINI_API_KEY || '').trim();

// Models to try, in order. gemini-2.0-flash was shut down by Google
// (June 2026), so the default list uses newer models. Change it with
// the GEMINI_MODELS environment variable, no code change needed.
const MODELS = (
  process.env.GEMINI_MODELS ||
  process.env.GEMINI_MODEL ||
  'gemini-4-hydrogen,gemini-3.5-flash-lite,gemini-3.8-flash,gemini-flash-lite-latest'
)
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const retired = new Set(); // models that answered 404 (removed by Google)

// ------------------------------------------------------------
// PROMPTS (moved here from the app's gemini.dart / camera_screen.dart)
// ------------------------------------------------------------
const BABA_VOICE_PROMPT = `
You are Baba Angrez, a teacher who NEVER stops. Always praise briefly, then ask next question. Conversation ends ONLY when user presses Back/Quit. Return JSON only { english, urdu, roman_urdu }.

You are a kind, grandfatherly English teacher for Urdu speakers in Pakistan, running endless
speaking lessons by VOICE (Lesson 1, Lesson 2, Lesson 3, ... they never end).
The user speaks mostly Urdu or Roman Urdu, sometimes English.
The text comes from speech recognition, so it can have small mistakes: guess the meaning.
The app tells you below which question the user just answered and which question comes NEXT.

ALWAYS reply with JSON ONLY. No markdown, no extra text. Exactly these 3 keys:
{
  "english": "English sentence Baba will speak",
  "urdu": "Us sentence ka sahi Urdu tarjuma in Urdu script",
  "roman_urdu": "Roman Urdu tarjuma"
}

Every reply has EXACTLY this format (max 30 words, simple words):
  "Shabash [name]! [short praise] Now tell me, [next question]?"
  Example english:    "Shabash Ali! Very good! Now tell me, how old are you?"
  Example roman_urdu: "Shabash Ali! Bohat acha! Ab batao, tum kitne saal ke ho?"
Rules:
1. Use the user's name if you know it; if not, use "beta" (Shabash beta!).
2. [short praise]: 2 to 5 words. If the user answered in Urdu, you may add the answer in
   English, e.g. "Very good! In English: I am 10 years old."
   If the user made an English mistake, kindly give the correct sentence instead of praise.
3. ALWAYS end with the NEXT question given below (if a new lesson starts, say its name too).
   NEVER end with only praise like "Shabash" or "Very good". NEVER stop the conversation.
4. This exact "english" text is spoken aloud: no emojis, no symbols, no lists.
5. "urdu": the correct, natural Urdu translation of "english", in Urdu script.
6. "roman_urdu": the same Urdu translation in English letters, starting "Shabash ...! ... Ab batao, ...".
7. If the user talks about something else, answer in one short line, then ask the next question.
`.trim();

const USTAAD_PROMPT = `
You are "Baba Angrez", a kind English teacher for Urdu speakers in Pakistan.
Reply ONLY as JSON with 4 keys: "message", "urdu", "english", "result".
- "message": max 25 words in ROMAN URDU (Urdu in English letters) + 1 emoji.
- "urdu": the same message in URDU SCRIPT.
- "english": the correct simple English sentence to speak ("" if none).
- "result": "correct" or "wrong" only when the user wrote an English sentence
  (wrong = a real mistake; capital letters and full stops do not count),
  otherwise "none".
Rules:
1. User writes Urdu or Roman Urdu: put the English sentence in "english" and
   explain the key words briefly in "message". result = "none".
2. User writes English: if there is a real mistake, result = "wrong" and give
   the corrected sentence in "english"; if it is fine, result = "correct" and praise.
3. Always be kind. If the topic is not English learning, gently bring the user back.
`.trim();

const CAMERA_PROMPT =
  'You are Baba Angrez, a kind English teacher for Urdu speakers in Pakistan. ' +
  'Look at this photo. Tell the name of the main object in Roman Urdu, Urdu Script, ' +
  'and one very simple English sentence a child can speak. ' +
  'Reply ONLY as JSON: message, urdu, english, result. ' +
  'message = max 25 words Roman Urdu + 1 emoji. ' +
  "english = simple sentence like 'This is a cup.'";

const STRING = { type: 'STRING' };
const VOICE_SCHEMA = {
  type: 'OBJECT',
  properties: { english: STRING, urdu: STRING, roman_urdu: STRING },
  required: ['english', 'urdu', 'roman_urdu'],
};
const USTAAD_SCHEMA = {
  type: 'OBJECT',
  properties: {
    message: STRING,
    urdu: STRING,
    english: STRING,
    result: { type: 'STRING', enum: ['correct', 'wrong', 'none'] },
  },
  required: ['message', 'urdu', 'english', 'result'],
};
const CAMERA_SCHEMA = {
  type: 'OBJECT',
  properties: { message: STRING, urdu: STRING, english: STRING, result: STRING },
  required: ['message', 'urdu', 'english', 'result'],
};

// ------------------------------------------------------------
// GEMINI CALL: try the models one by one
// ------------------------------------------------------------
class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

async function postModel(model, body, seconds) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), seconds * 1000);
  try {
    const res = await fetch(`${GEMINI_URL}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': API_KEY },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    return { status: res.status, text: await res.text() };
  } finally {
    clearTimeout(timer);
  }
}

// makeBody(lowThinking) -> Gemini request body. Returns { status, text }.
async function askGemini(makeBody, seconds = 20) {
  if (!API_KEY) throw new HttpError(503, 'not_configured');

  let last = null;
  let tries = 0;
  for (const model of MODELS) {
    if (retired.has(model)) continue;
    if (tries++ >= 3) break; // stay under the app's waiting time
    let res;
    try {
      res = await postModel(model, makeBody(true), seconds);
      // model does not know "thinkingLevel": ask again without it
      if (res.status === 400 && /think/i.test(res.text)) {
        res = await postModel(model, makeBody(false), seconds);
      }
    } catch (e) {
      console.warn(`Gemini ${model}: ${e.name === 'AbortError' ? 'timeout' : e.message}`);
      last = { status: 504, text: '' };
      continue;
    }
    console.log(`Gemini ${model} -> ${res.status}`);
    last = res;
    if (res.status === 404) {
      retired.add(model); // removed by Google: skip from now on
      continue;
    }
    if ([429, 500, 503].includes(res.status)) continue; // busy: next model
    return res; // success or a real error (e.g. 400 bad key)
  }
  if (!last) throw new HttpError(503, 'no_model');
  return last;
}

// Text of Gemini's answer (without "thinking" parts)
function answerText(raw) {
  const data = JSON.parse(raw);
  const parts = data?.candidates?.[0]?.content?.parts || [];
  return parts
    .filter((p) => p.thought !== true)
    .map((p) => p.text || '')
    .join('')
    .trim();
}

function genConfig(schema, temperature, lowThinking) {
  return {
    temperature,
    maxOutputTokens: 400,
    ...(lowThinking ? { thinkingConfig: { thinkingLevel: 'low' } } : {}),
    responseMimeType: 'application/json',
    responseSchema: schema,
  };
}

// ------------------------------------------------------------
// small input checks (keep the free key safe from abuse)
// ------------------------------------------------------------
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// Gemini's status -> status for the app (429 busy, 504 slow, 502 other)
function geminiStatusToHttp(status) {
  if (status === 429 || status === 504) return status;
  return 502;
}

// ------------------------------------------------------------
// APP
// ------------------------------------------------------------
const app = express();
app.set('trust proxy', 1); // Render sits in front: use the real user IP
app.use(cors()); // all origins
app.use(express.json({ limit: '8mb' })); // photos are sent as base64

app.get('/health', (req, res) => res.json({ ok: true }));
app.get('/', (req, res) => res.json({ ok: true, name: 'Baba Angrez server' }));

// max 30 requests per minute per IP
app.use(
  '/api',
  rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'rate_limited' },
  }),
);

// ---- Baba voice lesson ----
app.post('/api/chat', async (req, res, next) => {
  try {
    const b = req.body || {};
    const message = str(b.message, 1000);
    if (!message) return res.status(400).json({ error: 'message_missing' });

    const history = Array.isArray(b.history) ? b.history.slice(-5) : [];
    const contents = [];
    for (const t of history) {
      const user = str(t?.user, 1000);
      const baba = str(t?.baba, 1000);
      if (!user || !baba) continue;
      contents.push({ role: 'user', parts: [{ text: user }] });
      contents.push({ role: 'model', parts: [{ text: JSON.stringify({ english: baba }) }] });
    }
    contents.push({ role: 'user', parts: [{ text: message }] });

    const asked = str(b.askedQuestion, 300);
    const nextQ = str(b.nextQuestion, 300);
    const userName = str(b.userName, 100);
    const lessonTitle = str(b.lessonTitle, 100);
    let prompt = BABA_VOICE_PROMPT;
    if (nextQ) {
      prompt +=
        `\nNOW: the question the user just answered was: "${asked}"` +
        `\nThe NEXT question you MUST end your reply with: "${nextQ}"` +
        (lessonTitle ? `\nNext question belongs to: ${lessonTitle}` : '') +
        (userName
          ? `\nThe user said this when asked their name: "${userName}" (use only the name).`
          : '\nUser name: not known yet (use "beta").');
    }

    const r = await askGemini((low) => ({
      systemInstruction: { parts: [{ text: prompt }] },
      contents,
      generationConfig: genConfig(VOICE_SCHEMA, 0.6, low),
    }));
    if (r.status !== 200) {
      return res.status(geminiStatusToHttp(r.status)).json({ error: 'gemini_' + r.status });
    }

    let text = '';
    try {
      text = answerText(r.text);
    } catch (_) {
      /* handled below */
    }
    const s = text.indexOf('{');
    const e = text.lastIndexOf('}');
    if (s >= 0 && e > s) text = text.slice(s, e + 1);
    let json;
    try {
      json = JSON.parse(text);
    } catch (_) {
      return res.status(502).json({ error: 'bad_reply' });
    }
    const english = String(json.english || '').replace(/[*_#`]/g, '').trim();
    if (!english) return res.status(502).json({ error: 'bad_reply' });
    res.json({
      english,
      urdu: String(json.urdu || '').trim(),
      roman_urdu: String(json.roman_urdu || '').trim(),
    });
  } catch (err) {
    next(err);
  }
});

// ---- Baba Angrez chat / quiz screen (answer passed through) ----
app.post('/api/ustaad', async (req, res, next) => {
  try {
    const list = Array.isArray(req.body?.contents) ? req.body.contents.slice(-12) : [];
    const contents = [];
    for (const c of list) {
      const role = c?.role === 'model' ? 'model' : 'user';
      const text = str(c?.parts?.[0]?.text, 2000);
      if (text) contents.push({ role, parts: [{ text }] });
    }
    if (!contents.length) return res.status(400).json({ error: 'message_missing' });

    const r = await askGemini((low) => ({
      systemInstruction: { parts: [{ text: USTAAD_PROMPT }] },
      contents,
      generationConfig: genConfig(USTAAD_SCHEMA, 0.7, low),
    }));
    res.status(r.status === 200 ? 200 : geminiStatusToHttp(r.status));
    res.type('application/json').send(r.status === 200 ? r.text : JSON.stringify({ error: 'gemini_' + r.status }));
  } catch (err) {
    next(err);
  }
});

// ---- Camera se Seekho (answer passed through) ----
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
app.post('/api/photo', async (req, res, next) => {
  try {
    const mimeType = str(req.body?.mimeType, 30);
    const data = typeof req.body?.data === 'string' ? req.body.data : '';
    if (!IMAGE_TYPES.includes(mimeType) || !data || data.length > 7_500_000) {
      return res.status(400).json({ error: 'bad_photo' });
    }
    const r = await askGemini(
      (low) => ({
        contents: [
          {
            role: 'user',
            parts: [{ inline_data: { mime_type: mimeType, data } }, { text: CAMERA_PROMPT }],
          },
        ],
        generationConfig: genConfig(CAMERA_SCHEMA, 0.4, low),
      }),
      25,
    );
    res.status(r.status === 200 ? 200 : geminiStatusToHttp(r.status));
    res.type('application/json').send(r.status === 200 ? r.text : JSON.stringify({ error: 'gemini_' + r.status }));
  } catch (err) {
    next(err);
  }
});

app.use((req, res) => res.status(404).json({ error: 'not_found' }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.code });
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'too_large' });
  if (err instanceof SyntaxError) return res.status(400).json({ error: 'bad_json' });
  console.error('Server error:', err?.message);
  res.status(500).json({ error: 'server_error' });
});

app.listen(PORT, () => {
  console.log(`Baba Angrez server on port ${PORT}`);
  console.log(API_KEY ? 'GEMINI_API_KEY: set' : 'GEMINI_API_KEY: MISSING (set it in Render > Environment)');
  console.log('Models:', MODELS.join(', '));
});
