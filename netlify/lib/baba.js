// ============================================================
// netlify/lib/baba.js - shared code for all Baba Angrez functions
//
// The Gemini API key is read ONLY from process.env.GEMINI_API_KEY
// (Netlify > Site configuration > Environment variables).
// It is never written in this code.
// ============================================================

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

// Netlify Free plan stops a function after 10 seconds.
// We stop asking Gemini a bit before that, so the app always gets an answer.
const TIME_BUDGET_MS = 9000;

// Models to try, in order. Fast "flash-lite" models first (10 second limit).
// gemini-2.0-flash was shut down by Google (June 2026), so it is not used.
// Change with the GEMINI_MODELS environment variable, no code change needed.
function models() {
  return (
    process.env.GEMINI_MODELS ||
    process.env.GEMINI_MODEL ||
    'gemini-3.5-flash-lite,gemini-flash-lite-latest,gemini-4-hydrogen'
  )
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
}

const retired = new Set(); // models that answered 404 (while this instance is warm)

// ------------------------------------------------------------
// PROMPTS (same as server/server.js)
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
// HTTP helpers (CORS for all origins, JSON answers)
// ------------------------------------------------------------
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function json(statusCode, data, extraHeaders = {}) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', ...CORS, ...extraHeaders },
    body: typeof data === 'string' ? data : JSON.stringify(data),
  };
}

// ------------------------------------------------------------
// RATE LIMIT: max 30 requests per minute per IP.
// Serverless note: this counter lives in memory of one warm function
// instance, so it is a best-effort limit (good against simple abuse).
// ------------------------------------------------------------
const LIMIT = 30;
const WINDOW_MS = 60 * 1000;
const hits = new Map(); // ip -> { count, start }

function clientIp(event) {
  const h = event.headers || {};
  return (
    h['x-nf-client-connection-ip'] ||
    (h['x-forwarded-for'] || '').split(',')[0].trim() ||
    'unknown'
  );
}

function rateLimited(event) {
  const now = Date.now();
  const ip = clientIp(event);
  const rec = hits.get(ip);
  if (!rec || now - rec.start >= WINDOW_MS) {
    hits.set(ip, { count: 1, start: now });
  } else {
    rec.count++;
    if (rec.count > LIMIT) return true;
  }
  if (hits.size > 5000) {
    for (const [k, v] of hits) if (now - v.start >= WINDOW_MS) hits.delete(k);
  }
  return false;
}

// Common start of every POST function. Returns a response to send now,
// or { body } with the parsed JSON body.
function readRequest(event) {
  if (event.httpMethod === 'OPTIONS') return { response: json(204, '') };
  if (event.httpMethod !== 'POST') return { response: json(405, { error: 'method_not_allowed' }) };
  if (rateLimited(event)) {
    return { response: json(429, { error: 'rate_limited' }, { 'Retry-After': '60' }) };
  }
  try {
    const raw = event.isBase64Encoded
      ? Buffer.from(event.body || '', 'base64').toString('utf8')
      : event.body || '';
    return { body: JSON.parse(raw || '{}') };
  } catch (_) {
    return { response: json(400, { error: 'bad_json' }) };
  }
}

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// ------------------------------------------------------------
// GEMINI CALL: try the models one by one, inside the time budget
// makeBody(lowThinking) -> request body. Returns { status, text }.
// ------------------------------------------------------------
async function postModel(model, body, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(`${GEMINI_URL}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': process.env.GEMINI_API_KEY.trim(),
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    return { status: res.status, text: await res.text() };
  } finally {
    clearTimeout(timer);
  }
}

async function askGemini(makeBody) {
  if (!(process.env.GEMINI_API_KEY || '').trim()) {
    return { status: 503, text: '', notConfigured: true };
  }
  const deadline = Date.now() + TIME_BUDGET_MS;
  let last = null;
  for (const model of models()) {
    if (retired.has(model)) continue;
    const left = deadline - Date.now();
    if (left < 1500) break; // not enough time for another try
    let res;
    try {
      res = await postModel(model, makeBody(true), left);
      // model does not know "thinkingLevel": ask again without it
      if (res.status === 400 && /think/i.test(res.text)) {
        const left2 = deadline - Date.now();
        if (left2 < 1000) break;
        res = await postModel(model, makeBody(false), left2);
      }
    } catch (e) {
      console.warn(`Gemini ${model}: ${e.name === 'AbortError' ? 'timeout' : e.message}`);
      last = { status: 504, text: '' };
      continue;
    }
    console.log(`Gemini ${model} -> ${res.status}`);
    last = res;
    if (res.status === 404) {
      retired.add(model);
      continue;
    }
    if ([429, 500, 503].includes(res.status)) continue; // busy: next model
    return res; // success or a real error (e.g. 400 bad key)
  }
  return last || { status: 504, text: '' };
}

// Gemini status -> status for the app (429 busy, 504 slow, 502 other)
function errorResponse(r) {
  if (r.notConfigured) return json(503, { error: 'not_configured' });
  const status = r.status === 429 || r.status === 504 ? r.status : 502;
  return json(status, { error: 'gemini_' + r.status });
}

// Text of Gemini's answer (without "thinking" parts)
function answerText(raw) {
  const data = JSON.parse(raw);
  const parts = (data && data.candidates && data.candidates[0] && data.candidates[0].content
    && data.candidates[0].content.parts) || [];
  return parts
    .filter((p) => p.thought !== true)
    .map((p) => p.text || '')
    .join('')
    .trim();
}

// ------------------------------------------------------------
// THE 3 FEATURES
// ------------------------------------------------------------

// Baba voice lesson: { history:[{user,baba}], message, askedQuestion?,
// nextQuestion?, userName?, lessonTitle? } -> { english, urdu, roman_urdu }
async function chat(b) {
  const message = str(b.message, 1000);
  if (!message) return json(400, { error: 'message_missing' });

  const history = Array.isArray(b.history) ? b.history.slice(-5) : [];
  const contents = [];
  for (const t of history) {
    const user = str(t && t.user, 1000);
    const baba = str(t && t.baba, 1000);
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
  if (r.status !== 200) return errorResponse(r);

  let parsed;
  try {
    let text = answerText(r.text);
    const s = text.indexOf('{');
    const e = text.lastIndexOf('}');
    if (s >= 0 && e > s) text = text.slice(s, e + 1);
    parsed = JSON.parse(text);
  } catch (_) {
    return json(502, { error: 'bad_reply' });
  }
  const english = String(parsed.english || '').replace(/[*_#`]/g, '').trim();
  if (!english) return json(502, { error: 'bad_reply' });
  return json(200, {
    english,
    urdu: String(parsed.urdu || '').trim(),
    roman_urdu: String(parsed.roman_urdu || '').trim(),
  });
}

// Baba Angrez chat / quiz screen: { contents:[{role, parts:[{text}]}] }
// -> Gemini's own answer (the app reads it like before)
async function ustaad(b) {
  const list = Array.isArray(b.contents) ? b.contents.slice(-12) : [];
  const contents = [];
  for (const c of list) {
    const role = c && c.role === 'model' ? 'model' : 'user';
    const text = str(c && c.parts && c.parts[0] && c.parts[0].text, 2000);
    if (text) contents.push({ role, parts: [{ text }] });
  }
  if (!contents.length) return json(400, { error: 'message_missing' });

  const r = await askGemini((low) => ({
    systemInstruction: { parts: [{ text: USTAAD_PROMPT }] },
    contents,
    generationConfig: genConfig(USTAAD_SCHEMA, 0.7, low),
  }));
  return r.status === 200 ? json(200, r.text) : errorResponse(r);
}

// Camera se Seekho: { mimeType, data (base64) } -> Gemini's own answer
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
async function photo(b) {
  const mimeType = str(b.mimeType, 30);
  const data = typeof b.data === 'string' ? b.data : '';
  // Netlify accepts at most 6 MB per request
  if (!IMAGE_TYPES.includes(mimeType) || !data || data.length > 5_500_000) {
    return json(400, { error: 'bad_photo' });
  }
  const r = await askGemini((low) => ({
    contents: [
      {
        role: 'user',
        parts: [{ inline_data: { mime_type: mimeType, data } }, { text: CAMERA_PROMPT }],
      },
    ],
    generationConfig: genConfig(CAMERA_SCHEMA, 0.4, low),
  }));
  return r.status === 200 ? json(200, r.text) : errorResponse(r);
}

// Wraps a feature as a Netlify Function handler
function makeHandler(feature) {
  return async (event) => {
    const req = readRequest(event);
    if (req.response) return req.response;
    try {
      return await feature(req.body || {});
    } catch (err) {
      console.error('Function error:', err && err.message);
      return json(500, { error: 'server_error' });
    }
  };
}

module.exports = { makeHandler, chat, ustaad, photo, json };
