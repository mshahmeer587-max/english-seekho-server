// POST /api/camera  ->  NEW: "Camera se Seekho" (new lesson for every photo)
//
// Body:  { mimeType: "image/jpeg" | "image/png" | "image/webp",
//          data: "<base64>",
//          styles: ["...", "..."],      // 2 sentence styles picked by the app
//          avoid: ["old sentence", ...], // sentences + questions already used
//          seed: 123456 }
// Reply: { name_english, name_urdu, name_roman,
//          sentences: [ { english, urdu, roman_urdu } x 2 ],
//          question:  { english, urdu, roman_urdu, sample } }
//
// NEW FILE ONLY. netlify/lib/baba.js, photo.js and the other functions are
// not changed. Same GEMINI_API_KEY / GEMINI_MODELS environment variables.
// netlify.toml already sends /api/* to the functions, so /api/camera works.
const { makeHandler, json } = require('../lib/baba');

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const TIME_BUDGET_MS = 8500; // Netlify Free plan stops at 10 s
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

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
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
const STRING = { type: 'STRING' };

// v56: the owner's 3 rules, used in EVERY prompt of this file
const DESI_RULES = `
RULE 1 - DESI vs ENGLISH LOGIC: You are a smart desi English teacher. Teach with Pakistani context and common sense, never literal dictionary translation. Always think: "What would a British / American person call this thing?" Examples of the logic, not a list to memorize: Roti / Chapati = Tortilla / Flatbread (NOT Bread; Bread = Double Roti / Slice). Paratha = Fried Flatbread. Salan = Curry / Gravy Dish. Daal = Lentils. Chawal = Rice. Naan = Naan Bread (called Naan in English too). Chai = Tea, Desi Chai = Spiced Milk Tea. Lassi = Yogurt Drink. Use this reasoning for ALL desi food, clothes, relations, home things and daily life words. If you do not know the exact English, describe the thing or say "Mujhe ye lafz nahi aata, aap sikha den". Never guess.
RULE 2 - NEVER ARGUE: If the user corrects you (like "bread ni tortilla bolty hain") and is right, say "Bilkul sahi kaha aap ne! Meri ghalti hai, shukriya sikhane ka" and then explain correctly. If the user is mistaken, thank them and explain kindly. Be humble and friendly, like a real ustaad.
RULE 3 - TEACH WITH EXAMPLES: When you teach a word, always give 1 correct daily life example sentence, like "I ate two rotis with salan." = "Maine salan ke saath 2 rotiyan khayi." Then the reply may be up to 45 words.
RESPECT: Always say "Aap" (aap ne, aap ka, bataen, bolen). NEVER "tum", "tumne", "batao", "bolo", "beta" or "my child".
`.trim();

const PROMPT = `You are Baba Angrez, a kind English teacher for Pakistani beginners.
Look at the photo and find the MAIN object (one thing).
Reply JSON only:
name_english: the object's name in English with "a"/"an" if it is countable (for example "a cup").
name_urdu: its name in Urdu script.
name_roman: its name in Roman Urdu.
sentences: exactly 2 NEW, simple English sentences about THIS object (each 5-10 words),
  the first one in STYLE 1, the second one in STYLE 2. Use what you really see in the photo
  (its colour, size, place, use) and everyday Pakistani life.
  For each: english, urdu (Urdu script), roman_urdu.
question: ONE short, easy English question for the learner about this object
  (max 9 words), that the learner answers with one sentence. Not a yes/no question.
  Give english, urdu, roman_urdu, and sample = a simple good English answer (max 10 words).
VERY IMPORTANT: the sentences and the question must be NEW. Never use any sentence or
question from AVOID, and do not just change one word of them. Use SEED to choose
different words every time.
${DESI_RULES}`;

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    name_english: STRING,
    name_urdu: STRING,
    name_roman: STRING,
    sentences: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { english: STRING, urdu: STRING, roman_urdu: STRING },
        required: ['english', 'urdu', 'roman_urdu'],
      },
    },
    question: {
      type: 'OBJECT',
      properties: { english: STRING, urdu: STRING, roman_urdu: STRING, sample: STRING },
      required: ['english', 'urdu', 'roman_urdu', 'sample'],
    },
  },
  required: ['name_english', 'name_urdu', 'name_roman', 'sentences', 'question'],
};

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

async function camera(b) {
  if (!(process.env.GEMINI_API_KEY || '').trim()) return json(503, { error: 'not_configured' });
  const mimeType = str(b.mimeType, 30);
  const data = typeof b.data === 'string' ? b.data : '';
  // Netlify accepts at most 6 MB per request
  if (!IMAGE_TYPES.includes(mimeType) || !data || data.length > 5_500_000) {
    return json(400, { error: 'bad_photo' });
  }
  const styles = (Array.isArray(b.styles) ? b.styles : []).map((s) => str(s, 120)).filter(Boolean);
  const avoid = (Array.isArray(b.avoid) ? b.avoid : [])
    .map((s) => str(s, 150))
    .filter(Boolean)
    .slice(-40);
  const userText =
    `STYLE 1: ${styles[0] || 'what it looks like'}\n` +
    `STYLE 2: ${styles[1] || 'how we use it'}\n` +
    `SEED: ${Number(b.seed) || Math.floor(Math.random() * 1e6)}\n` +
    `AVOID:\n${avoid.length ? avoid.map((s) => '- ' + s).join('\n') : '(none)'}`;

  const body = {
    systemInstruction: { parts: [{ text: PROMPT }] },
    contents: [
      { role: 'user', parts: [{ inline_data: { mime_type: mimeType, data } }, { text: userText }] },
    ],
    generationConfig: {
      temperature: 1.0,
      maxOutputTokens: 900,
      responseMimeType: 'application/json',
      responseSchema: SCHEMA,
    },
  };

  const seen = new Set(avoid.map(norm));
  const deadline = Date.now() + TIME_BUDGET_MS;
  let lastStatus = 504;
  for (const model of models()) {
    const left = deadline - Date.now();
    if (left < 1500) break;
    let res;
    try {
      res = await postModel(model, body, left);
    } catch (e) {
      lastStatus = 504;
      break; // time used up
    }
    console.log(`camera ${model} -> ${res.status}`);
    lastStatus = res.status;
    if ([404, 429, 500, 503].includes(res.status)) continue; // next model
    if (res.status !== 200) break;
    let out;
    try {
      out = JSON.parse(answerText(res.text));
    } catch (_) {
      lastStatus = 502;
      continue; // cut / broken answer: try the next model
    }
    const sentences = (Array.isArray(out.sentences) ? out.sentences : [])
      .map((s) => ({
        english: str(s && s.english, 200),
        urdu: str(s && s.urdu, 300),
        roman_urdu: str(s && s.roman_urdu, 300),
      }))
      .filter((s) => s.english && s.urdu && !seen.has(norm(s.english)))
      .slice(0, 2);
    const q = out.question || {};
    const question = {
      english: str(q.english, 200),
      urdu: str(q.urdu, 300),
      roman_urdu: str(q.roman_urdu, 300),
      sample: str(q.sample, 200),
    };
    const name = str(out.name_english, 80);
    if (sentences.length < 2 || !question.english || !question.sample || !name) {
      lastStatus = 502;
      continue; // old / missing sentences: try the next model
    }
    return json(200, {
      name_english: name,
      name_urdu: str(out.name_urdu, 80),
      name_roman: str(out.name_roman, 80),
      sentences,
      question,
    });
  }
  return json(lastStatus === 429 || lastStatus === 504 ? lastStatus : 502, {
    error: 'gemini_' + lastStatus,
  });
}

exports.handler = makeHandler(camera);
