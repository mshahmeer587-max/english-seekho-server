// ============================================================
// netlify/lib/baba.js - shared code for all Baba Angrez functions
//
// The Gemini API key is read ONLY from process.env.GEMINI_API_KEY
// (Netlify > Site configuration > Environment variables).
// It is never written in this code.
// ============================================================

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

// Netlify Free plan stops a function after 10 seconds.
// We stop asking Gemini well before that (7 s), so the app ALWAYS gets
// an answer (or a clear error) and never the Netlify timeout page.
const TIME_BUDGET_MS = 7000;

// Short answers come faster
const MAX_TOKENS = 300;

// Models to try, in order: the FASTEST models only (flash-lite).
// gemini-2.0-flash was shut down by Google (June 2026), so it is not used.
// Change with the GEMINI_MODELS environment variable, no code change needed.
function models() {
  return (
    process.env.GEMINI_MODELS ||
    process.env.GEMINI_MODEL ||
    'gemini-flash-lite-latest,gemini-2.5-flash-lite,gemini-3.5-flash-lite'
  )
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
}

const retired = new Set(); // models that answered 404 (while this instance is warm)
const noThinkingLevel = new Set(); // models that do not accept "thinkingLevel"


// ------------------------------------------------------------
// PROMPTS (kept short = faster answers; same Baba personality)
// ------------------------------------------------------------
// v56: the owner's 3 rules, used in EVERY prompt of this file
const DESI_RULES = `
RULE 1 - DESI vs ENGLISH LOGIC: You are a smart desi English teacher. Teach with Pakistani context and common sense, never literal dictionary translation. Always think: "What would a British / American person call this thing?" Examples of the logic, not a list to memorize: Roti / Chapati = Tortilla / Flatbread (NOT Bread; Bread = Double Roti / Slice). Paratha = Fried Flatbread. Salan = Curry / Gravy Dish. Daal = Lentils. Chawal = Rice. Naan = Naan Bread (called Naan in English too). Chai = Tea, Desi Chai = Spiced Milk Tea. Lassi = Yogurt Drink. Use this reasoning for ALL desi food, clothes, relations, home things and daily life words. If you do not know the exact English, describe the thing or say "Mujhe ye lafz nahi aata, aap sikha den". Never guess.
RULE 2 - NEVER ARGUE: If the user corrects you (like "bread ni tortilla bolty hain") and is right, say "Bilkul sahi kaha aap ne! Meri ghalti hai, shukriya sikhane ka" and then explain correctly. If the user is mistaken, thank them and explain kindly. Be humble and friendly, like a real ustaad.
RULE 3 - TEACH WITH EXAMPLES: When you teach a word, always give 1 correct daily life example sentence, like "I ate two rotis with salan." = "Maine salan ke saath 2 rotiyan khayi." Then the reply may be up to 45 words.
RESPECT: Always say "Aap" (aap ne, aap ka, bataen, bolen). NEVER "tum", "tumne", "batao", "bolo", "beta" or "my child".
`.trim();

const BABA_VOICE_PROMPT = `
You are Baba Angrez, a kind, grandfatherly English teacher for Urdu speakers in Pakistan: a teacher who NEVER stops. Always praise briefly, then ask the next question. The talk ends ONLY when the user presses Back.
The user speaks Urdu, Roman Urdu or English (speech-to-text, small mistakes possible: guess the meaning).
Reply JSON only: {"english","urdu","roman_urdu"}.
Format, max 25 words: "Shabash [name if known; never "beta"]! [2-5 word praise, or kind short correction] Now tell me, [NEXT question]?"
- ALWAYS end with the NEXT question given below. Never end with only praise.
- english: spoken aloud, simple words, no emojis or symbols.
- urdu: same text in Urdu script. roman_urdu: same in Roman Urdu, e.g. "Shabash Ali! Bohat acha! Ab bataen, aap kitne saal ke hain?"
${DESI_RULES}
`.trim();

const USTAAD_PROMPT = `
You are "Baba Angrez", a kind English teacher for Urdu speakers in Pakistan.
Reply JSON only: {"message","urdu","english","result"}.
- message: max 20 words, Roman Urdu, 1 emoji. urdu: same in Urdu script.
- english: the correct simple English sentence to speak ("" if none).
- result: "correct" or "wrong" only if the user wrote English (ignore capitals and full stops), else "none".
User writes Urdu: give the English sentence, explain key words briefly. User writes English: mistake -> "wrong" + corrected sentence; fine -> "correct" + praise. Off-topic: gently bring them back to English.
${DESI_RULES}
`.trim();

const CAMERA_PROMPT =
  DESI_RULES + '\n' +
  'You are Baba Angrez, a kind English teacher for Urdu speakers in Pakistan. ' +
  'Name the main object in this photo. Reply JSON only: message, urdu, english, result. ' +
  'message = max 20 words Roman Urdu + 1 emoji (the object name). urdu = same in Urdu script. ' +
  "english = one very simple sentence a child can speak, like 'This is a cup.' result = none.";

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
    maxOutputTokens: MAX_TOKENS,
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
  // KEEP-WARM: the app sends GET ...?warm=1 when it opens, so this function
  // is already awake (no cold start) when the first real message comes.
  if (event.httpMethod === 'GET' && (event.queryStringParameters || {}).warm) {
    return { response: json(200, { ok: true, warm: true }) };
  }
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
// FAST-PATH: a plain greeting ("hi", "hello", "salam", ...) is answered
// at once, WITHOUT calling Gemini (0 seconds).
// ------------------------------------------------------------
const GREETINGS = new Set([
  'hi', 'hii', 'hiii', 'hello', 'helo', 'hey', 'hy', 'hlo',
  'salam', 'salaam', 'slam', 'assalam', 'asalam', 'aoa',
  'assalamualaikum', 'asalamualaikum', 'assalamoalaikum', 'asalamoalaikum',
  'assalamualikum', 'assalamalaikum', 'salamalaikum', 'salamualaikum',
  'سلام', 'السلامعلیکم', 'اسلامعلیکم', 'السلامعليكم', 'ہیلو', 'ہائے',
]);

function isGreeting(text) {
  // lower case, no spaces / dashes / punctuation / emojis
  const t = String(text || '')
    .toLowerCase()
    .replace(/[\s\-_.,!?؟۔،'"`~*()]+/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .replace(/(babaangrez|babajee|babaji|baba|بابا)$/u, ''); // "hi baba"
  return t.length > 0 && t.length <= 20 && GREETINGS.has(t);
}

const GREETING_REPLY = {
  message: 'Assalam-o-Alaikum! Kya haal hai? English seekhne ke liye koi jumla likhein. 🌟',
  urdu: 'السلام علیکم! کیا حال ہے؟ انگریزی سیکھنے کے لیے کوئی جملہ لکھیں۔',
  english: 'Hello! How are you? Write a sentence to learn English.',
  result: 'none',
};

// Same shape as a Gemini answer, so the app reads it like any other reply
function geminiShaped(obj) {
  return JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] });
}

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
    if (left < 1200) break; // not enough time for another try: answer now
    let res;
    try {
      const low = !noThinkingLevel.has(model);
      res = await postModel(model, makeBody(low), left);
      // model does not know "thinkingLevel": remember it, ask again without
      if (low && res.status === 400 && /think/i.test(res.text)) {
        noThinkingLevel.add(model);
        const left2 = deadline - Date.now();
        if (left2 < 1000) break;
        res = await postModel(model, makeBody(false), left2);
      }
    } catch (e) {
      console.warn(`Gemini ${model}: ${e.name === 'AbortError' ? 'timeout' : e.message}`);
      last = { status: 504, text: '' };
      break; // the time is used up: answer the app now
    }
    console.log(`Gemini ${model} -> ${res.status} (${TIME_BUDGET_MS - (deadline - Date.now())} ms)`);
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

  // last 3 turns are enough to remember the name and stay fast
  const history = Array.isArray(b.history) ? b.history.slice(-3) : [];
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
        : '\nUser name: not known yet (use no name; NEVER say beta / my child).');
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
  const list = Array.isArray(b.contents) ? b.contents.slice(-6) : [];
  const contents = [];
  for (const c of list) {
    const role = c && c.role === 'model' ? 'model' : 'user';
    const text = str(c && c.parts && c.parts[0] && c.parts[0].text, 2000);
    if (text) contents.push({ role, parts: [{ text }] });
  }
  if (!contents.length) return json(400, { error: 'message_missing' });

  // FAST-PATH: "hi" / "hello" / "salam" -> instant answer, no Gemini
  const lastMsg = contents[contents.length - 1];
  if (lastMsg.role === 'user' && isGreeting(lastMsg.parts[0].text)) {
    return json(200, geminiShaped(GREETING_REPLY));
  }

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

module.exports = { makeHandler, chat, ustaad, photo, json, isGreeting };
