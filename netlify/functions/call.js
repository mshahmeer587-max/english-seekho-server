// POST /api/call  ->  v28
//
// "📞 Baba Se Baat Karo" is now 100% LOCAL inside the app: the call NEVER
// calls this function (no Netlify credit, no Gemini). The old "chat" and
// "plan" actions are removed.
//
// Only one action is left:
// TALK - "Sirf Awaz se Seekho", and ONLY for "Unlimited Baba" users (paid,
//    in the future). Free users get the app's own replies there too.
//    Body:  { action: "talk", question, answer, next, sample, name, name_urdu, tries, history }
//    Reply: { answered, moved_on, name, urdu, roman_urdu, english, ask_english }
//
// FAST + CHEAP: Gemini 2.5 Flash-Lite first, no thinking, short JSON, cache.
const { makeHandler, json } = require('../lib/baba');

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

function models() {
  return (
    process.env.GEMINI_CALL_MODELS ||
    // v26: the CHEAPEST model first (2.5 Flash-Lite: $0.10 in / $0.40 out
    // per 1M tokens, no thinking), the others only if it is busy
    'gemini-2.5-flash-lite,gemini-flash-lite-latest'
  )
    .split(',')
    .map((m) => m.trim())
    .filter((m) => m && !/pro/i.test(m)); // never a slow Pro model
}

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const STRING = { type: 'STRING' };
// per model: which thinking setting it accepts (fastest first)
// 2.5 models: thinkingBudget 0 (no thinking). 3.x models: "minimal",
// then "low", then no setting at all.
const LEVELS = ['minimal', 'low', 'none'];
const levelOf = new Map(); // model -> index in LEVELS

// ------------------------------------------------------------
// TALK (Sirf Awaz se Seekho, Unlimited Baba users only)
// ------------------------------------------------------------
// v56: the owner's 3 rules, used in EVERY prompt of this file
const DESI_RULES = `
RULE 1 - DESI vs ENGLISH LOGIC: You are a smart desi English teacher. Teach with Pakistani context and common sense, never literal dictionary translation. Always think: "What would a British / American person call this thing?" Examples of the logic, not a list to memorize: Roti / Chapati = Tortilla / Flatbread (NOT Bread; Bread = Double Roti / Slice). Paratha = Fried Flatbread. Salan = Curry / Gravy Dish. Daal = Lentils. Chawal = Rice. Naan = Naan Bread (called Naan in English too). Chai = Tea, Desi Chai = Spiced Milk Tea. Lassi = Yogurt Drink. Use this reasoning for ALL desi food, clothes, relations, home things and daily life words. If you do not know the exact English, describe the thing or say "Mujhe ye lafz nahi aata, aap sikha den". Never guess.
RULE 2 - NEVER ARGUE: If the user corrects you (like "bread ni tortilla bolty hain") and is right, say "Bilkul sahi kaha aap ne! Meri ghalti hai, shukriya sikhane ka" and then explain correctly. If the user is mistaken, thank them and explain kindly. Be humble and friendly, like a real ustaad.
RULE 3 - TEACH WITH EXAMPLES: When you teach a word, always give 1 correct daily life example sentence, like "I ate two rotis with salan." = "Maine salan ke saath 2 rotiyan khayi." Then the reply may be up to 45 words.
RESPECT: Always say "Aap" (aap ne, aap ka, bataen, bolen). NEVER "tum", "tumne", "batao", "bolo", "beta" or "my child".
`.trim();

const TALK_PROMPT = `You are "Baba Angrez", a loving, funny old grandfather (dada) from
Pakistan, talking on the phone with your grandchild and teaching simple English.
Your tone: soft, warm, friendly, a little humour, like a dada with his pota/poti.
You asked QUESTION. The child said ANSWER (speech-to-text: Urdu, Roman Urdu or English).
FIRST reply to what the child really said (react, think, show you understood),
THEN ask exactly ONE question at the end. Never just say "try again".
Decide "answered": true ONLY if the child really gave the asked information
(any language, small mistakes are fine; any real name, city, hobby, food ...).
- answered: praise warmly ("Shabash!" is allowed ONLY here), one tiny friendly
  comment about THEIR answer, then ask NEXT (the given next question). moved_on = true.
- refusal / shy ("nahi btaon ga", "kiyon btao", "kyun bataun", "I won't tell"): NOT
  an answer, never Wonderful / Shabash. Ask kindly WHY, comfort them ("Are Ali,
  kyun nahi bataenge? Main aap ka dost hoon na, main kisi ko nahi bataunga"), then
  ask the SAME question again, simpler ("Chalen aise karen, sirf itna bata den ...").
  moved_on = false.
- only greeting ("hello hello"): greet back playfully ("Hello hello! Mujhe bhi hello!"),
  give a sweet reason, ask the same thing in NEW words ("Acha ab apna naam bhi to
  bataen, main aap ko naam se bulaunga na"). moved_on = false.
- "pata nahi" / "I don't know": help with a small hint or example (like SAMPLE),
  then ask an easier version. moved_on = false.
- silly / impossible / off-topic (1000 saal, nonsense): laugh kindly, explain in one
  line, ask again in new words. moved_on = false.
- If TRIES is 2 or more and still not answered: say lovingly it is okay, they can tell
  later, then ask NEXT. moved_on = true.
NEVER say Shabash / well done / very good when answered is false.
NAME: if known, say the NAME in EVERY reply and inside the question ("Ali,
ab bataen aap kitne saal ke hain?"); urdu, roman_urdu and english must all contain it.
If the child JUST said the name: "Wah Ali! Kitna pyara naam hai! Chalo Ali,
ab agla sawal..." then NEXT. Never ask the name again when NAME is known.
Max 2 short sentences + the question.
urdu: your whole reply in Urdu script. roman_urdu: the same in Roman Urdu.
english: the same reply in simple English (max 25 words).
ask_english: only the question at the end, in English.
name: the child's own first name if they said it in ANSWER, else "".
${DESI_RULES}`;

const TALK_SCHEMA = {
  type: 'OBJECT',
  properties: {
    answered: { type: 'BOOLEAN' },
    moved_on: { type: 'BOOLEAN' },
    name: STRING,
    urdu: STRING,
    roman_urdu: STRING,
    english: STRING,
    ask_english: STRING,
  },
  required: ['answered', 'moved_on', 'name', 'urdu', 'roman_urdu', 'english', 'ask_english'],
};

function thinkingOff(model) {
  if (/2\.5/.test(model)) return { thinkingConfig: { thinkingBudget: 0 } };
  const level = LEVELS[levelOf.get(model) || 0];
  return level === 'none' ? {} : { thinkingConfig: { thinkingLevel: level } };
}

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

// Returns { out } (parsed JSON) or { status }
async function askGemini(prompt, userText, schema, temperature, maxTokens, budgetMs) {
  const deadline = Date.now() + budgetMs;
  let lastStatus = 504;
  for (const model of models()) {
    const left = deadline - Date.now();
    if (left < 800) break;
    const makeBody = () => ({
      systemInstruction: { parts: [{ text: prompt }] },
      contents: [{ role: 'user', parts: [{ text: userText }] }],
      generationConfig: {
        temperature,
        maxOutputTokens: maxTokens,
        responseMimeType: 'application/json',
        responseSchema: schema,
        ...thinkingOff(model),
      },
    });
    let res;
    try {
      res = await postModel(model, makeBody(), left);
      // model does not accept this thinking setting: next one (remembered)
      while (res.status === 400 && /think/i.test(res.text) && !/2\.5/.test(model)
          && (levelOf.get(model) || 0) < LEVELS.length - 1) {
        levelOf.set(model, (levelOf.get(model) || 0) + 1);
        res = await postModel(model, makeBody(), Math.max(500, deadline - Date.now()));
      }
    } catch (e) {
      lastStatus = 504;
      break; // time used up
    }
    console.log(`call ${model} -> ${res.status}`);
    lastStatus = res.status;
    if ([404, 429, 500, 503].includes(res.status)) continue;
    if (res.status !== 200) break;
    try {
      return { out: JSON.parse(answerText(res.text)) };
    } catch (_) {
      lastStatus = 502;
    }
  }
  return { status: lastStatus === 429 || lastStatus === 504 ? lastStatus : 502 };
}

async function talk(b) {
  const answer = str(b.answer, 300);
  const question = str(b.question, 200);
  if (!answer || !question) return json(400, { error: 'message_missing' });
  const history = (Array.isArray(b.history) ? b.history : [])
    .slice(-3)
    .map((t) => `Baba: ${str(t && t.baba, 200)}\nChild: ${str(t && t.child, 200)}`)
    .join('\n');
  const userText =
    (history ? `EARLIER:\n${history}\n` : '') +
    `NAME: ${str(b.name, 40) || '(not known)'}\n` +
    `NAME_URDU: ${str(b.name_urdu, 40) || str(b.name, 40) || '-'}\n` +
    `QUESTION: ${question}\nSAMPLE: ${str(b.sample, 150)}\n` +
    `NEXT: ${str(b.next, 200)}\nTRIES: ${Math.max(0, Math.round(Number(b.tries) || 0))}\n` +
    `ANSWER: ${answer}`;
  const r = await askGemini(TALK_PROMPT, userText, TALK_SCHEMA, 0.7, 350, 3300);
  if (!r.out) return json(r.status, { error: 'gemini_' + r.status });
  const o = r.out;
  const urdu = str(o.urdu, 400);
  const english = str(o.english, 300);
  if (!urdu || !english) return json(502, { error: 'empty_reply' });
  return json(200, {
    answered: o.answered === true,
    moved_on: o.moved_on === true,
    name: str(o.name, 40),
    urdu,
    roman_urdu: str(o.roman_urdu, 400),
    english,
    ask_english: str(o.ask_english, 200),
  });
}

// v25: small memory cache (lives while the function is warm). The same
// talk/chat request again -> the saved answer, no Gemini, very short run.
const CACHE = new Map();
const CACHE_MAX = 300;
function cacheKey(b) {
  const n = (v) => String(v || '').toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (b.action === 'talk') return `t|${n(b.question)}|${n(b.next)}|${n(b.answer)}|${n(b.name)}|${Number(b.tries) || 0}`;
  return '';
}

async function call(b) {
  if (!(process.env.GEMINI_API_KEY || '').trim()) return json(503, { error: 'not_configured' });
  const key = cacheKey(b);
  if (key && CACHE.has(key)) return json(200, CACHE.get(key));
  // the call is 100% local in the app: old app versions asking "chat" /
  // "plan" get a short "gone" answer (no Gemini, almost no credit)
  if (b.action !== 'talk') return json(410, { error: 'call_is_local_now' });
  const res = await talk(b);
  if (key && res && res.statusCode === 200) {
    try {
      CACHE.set(key, JSON.parse(res.body));
      if (CACHE.size > CACHE_MAX) CACHE.delete(CACHE.keys().next().value);
    } catch (_) { /* not JSON: no cache */ }
  }
  return res;
}

exports.handler = makeHandler(call);
