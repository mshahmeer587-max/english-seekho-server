// POST /api/roleplay  ->  NEW: "Roleplay Karo"
//
// 1) NEW DIALOG (every time a scene opens, never the same questions)
//    Body:  { action: "new", scene, role, idea, avoid: [old questions], seed }
//    Reply: { lines: [ { urdu, roman_urdu, english, hint, sample } x 5 ] }
//
// 2) CHECK AN ANSWER
//    Body:  { action: "check", scene, role, question, sample, answer }
//    Reply: { score (0-10), correct, urdu, roman_urdu }
//
// NEW FILE ONLY. netlify/lib/baba.js and the other functions are not changed.
// It uses the same GEMINI_API_KEY and GEMINI_MODELS environment variables.
// The app still works without this file (it then uses backup questions).
const { makeHandler, json } = require('../lib/baba');

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const TIME_BUDGET_MS = 8000; // Netlify Free plan stops at 10 s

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

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const STRING = { type: 'STRING' };

// ------------------------------------------------------------
// PROMPTS
// ------------------------------------------------------------
// v56: the owner's 3 rules, used in EVERY prompt of this file
const DESI_RULES = `
RULE 1 - DESI vs ENGLISH LOGIC: You are a smart desi English teacher. Teach with Pakistani context and common sense, never literal dictionary translation. Always think: "What would a British / American person call this thing?" Examples of the logic, not a list to memorize: Roti / Chapati = Tortilla / Flatbread (NOT Bread; Bread = Double Roti / Slice). Paratha = Fried Flatbread. Salan = Curry / Gravy Dish. Daal = Lentils. Chawal = Rice. Naan = Naan Bread (called Naan in English too). Chai = Tea, Desi Chai = Spiced Milk Tea. Lassi = Yogurt Drink. Use this reasoning for ALL desi food, clothes, relations, home things and daily life words. If you do not know the exact English, describe the thing or say "Mujhe ye lafz nahi aata, aap sikha den". Never guess.
RULE 2 - NEVER ARGUE: If the user corrects you (like "bread ni tortilla bolty hain") and is right, say "Bilkul sahi kaha aap ne! Meri ghalti hai, shukriya sikhane ka" and then explain correctly. If the user is mistaken, thank them and explain kindly. Be humble and friendly, like a real ustaad.
RULE 3 - TEACH WITH EXAMPLES: When you teach a word, always give 1 correct daily life example sentence, like "I ate two rotis with salan." = "Maine salan ke saath 2 rotiyan khayi." Then the reply may be up to 45 words.
RESPECT: Always say "Aap" (aap ne, aap ka, bataen, bolen). NEVER "tum", "tumne", "batao", "bolo", "beta" or "my child".
`.trim();

const NEW_PROMPT = `You write short real-life English speaking practice for Pakistani beginners.
Baba Angrez plays the ROLE in the SCENE and talks to the learner.
Write a NEW dialog of exactly 5 lines that the ROLE says, one after another,
following the SITUATION. Each line is ONE short, simple question or request
(max 12 words) that the learner must answer. Make it feel real: use concrete
things, names, numbers and prices in rupees (for example a fruit, its price per kilo).
Use different things, prices and details every time (see SEED).
NEVER use any question from AVOID, and do not just change one word of them.
For each line give:
english: what the ROLE says in English.
urdu: the same in Urdu script.
roman_urdu: the same in Roman Urdu.
hint: Roman Urdu, very short: what the learner should answer.
sample: a good, simple English answer by the learner (max 12 words).
${DESI_RULES}`;

const CHECK_PROMPT = `You are Baba Angrez, a kind English teacher for Pakistani beginners.
You are playing a roleplay: you are the ROLE in the SCENE. You asked QUESTION.
The learner replied ANSWER (it may come from speech-to-text, so ignore missing
punctuation and capital letters). Judge ONLY the learner's English answer.
score (0-10): 5 points = the answer fits the question, 5 points = correct grammar
and words. A short but correct and fitting answer gets 7-8. A full, correct, natural
sentence gets 9-10. Answer in Urdu/Roman Urdu, empty, or not fitting = 0-3.
correct: the learner's OWN answer rewritten in simple, correct English (same meaning,
max 15 words). If it does not fit at all, give a simple good answer like SAMPLE.
urdu: ONE short kind sentence in Urdu script: what was good and what to fix.
roman_urdu: the same sentence in Roman Urdu.
${DESI_RULES}`;

const NEW_SCHEMA = {
  type: 'OBJECT',
  properties: {
    lines: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { english: STRING, urdu: STRING, roman_urdu: STRING, hint: STRING, sample: STRING },
        required: ['english', 'urdu', 'roman_urdu', 'hint', 'sample'],
      },
    },
  },
  required: ['lines'],
};

const CHECK_SCHEMA = {
  type: 'OBJECT',
  properties: { score: { type: 'INTEGER' }, correct: STRING, urdu: STRING, roman_urdu: STRING },
  required: ['score', 'correct', 'urdu', 'roman_urdu'],
};

// ------------------------------------------------------------
// GEMINI CALL (tries the models one by one inside the time budget)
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

function answerText(raw) {
  const data = JSON.parse(raw);
  const parts = (data && data.candidates && data.candidates[0] && data.candidates[0].content
    && data.candidates[0].content.parts) || [];
  return parts.filter((p) => p.thought !== true).map((p) => p.text || '').join('').trim();
}

// Returns { out } (parsed JSON) or { status } (error for the app)
async function askGemini(prompt, userText, schema, temperature, maxTokens) {
  const body = {
    systemInstruction: { parts: [{ text: prompt }] },
    contents: [{ role: 'user', parts: [{ text: userText }] }],
    generationConfig: {
      temperature,
      maxOutputTokens: maxTokens,
      responseMimeType: 'application/json',
      responseSchema: schema,
    },
  };
  const deadline = Date.now() + TIME_BUDGET_MS;
  let lastStatus = 504;
  for (const model of models()) {
    const left = deadline - Date.now();
    if (left < 1200) break;
    let res;
    try {
      res = await postModel(model, body, left);
    } catch (e) {
      lastStatus = 504;
      break; // time used up
    }
    console.log(`roleplay ${model} -> ${res.status}`);
    lastStatus = res.status;
    if ([404, 429, 500, 503].includes(res.status)) continue; // next model
    if (res.status !== 200) break;
    try {
      return { out: JSON.parse(answerText(res.text)) };
    } catch (_) {
      lastStatus = 502;
      continue; // cut / broken answer: try the next model
    }
  }
  return { status: lastStatus === 429 || lastStatus === 504 ? lastStatus : 502 };
}

// ------------------------------------------------------------
// 1) NEW DIALOG
// ------------------------------------------------------------
async function newDialog(b) {
  const avoid = (Array.isArray(b.avoid) ? b.avoid : [])
    .map((q) => str(q, 150))
    .filter(Boolean)
    .slice(-30);
  const userText =
    `SCENE: ${str(b.scene, 80)}\nROLE: ${str(b.role, 80)}\n` +
    `SITUATION: ${str(b.idea, 200) || 'any normal everyday situation'}\n` +
    `SEED: ${Number(b.seed) || Math.floor(Math.random() * 1e6)}\n` +
    `AVOID:\n${avoid.length ? avoid.map((q) => '- ' + q).join('\n') : '(none)'}`;
  const r = await askGemini(NEW_PROMPT, userText, NEW_SCHEMA, 1.0, 1500);
  if (!r.out) return json(r.status, { error: 'gemini_' + r.status });

  const seen = new Set(avoid.map((q) => q.toLowerCase()));
  const lines = (Array.isArray(r.out.lines) ? r.out.lines : [])
    .map((l) => ({
      english: str(l && l.english, 200),
      urdu: str(l && l.urdu, 300),
      roman_urdu: str(l && l.roman_urdu, 300),
      hint: str(l && l.hint, 200),
      sample: str(l && l.sample, 200),
    }))
    .filter((l) => l.english && l.urdu && l.sample && !seen.has(l.english.toLowerCase()))
    .slice(0, 5);
  if (lines.length < 5) return json(502, { error: 'too_few_lines' });
  return json(200, { lines });
}

// ------------------------------------------------------------
// 2) CHECK AN ANSWER
// ------------------------------------------------------------
async function checkAnswer(b) {
  const answer = str(b.answer, 400);
  const question = str(b.question, 300);
  if (!answer || !question) return json(400, { error: 'message_missing' });
  const userText =
    `SCENE: ${str(b.scene, 80)}\nROLE: ${str(b.role, 80)}\n` +
    `QUESTION: ${question}\nSAMPLE: ${str(b.sample, 200)}\nANSWER: ${answer}`;
  const r = await askGemini(CHECK_PROMPT, userText, CHECK_SCHEMA, 0.3, 300);
  if (!r.out) return json(r.status, { error: 'gemini_' + r.status });
  const score = Math.max(0, Math.min(10, Math.round(Number(r.out.score) || 0)));
  return json(200, {
    score,
    correct: str(r.out.correct, 200),
    urdu: str(r.out.urdu, 300),
    roman_urdu: str(r.out.roman_urdu, 300),
  });
}

async function roleplay(b) {
  if (!(process.env.GEMINI_API_KEY || '').trim()) return json(503, { error: 'not_configured' });
  return b.action === 'new' ? newDialog(b) : checkAnswer(b);
}

exports.handler = makeHandler(roleplay);
