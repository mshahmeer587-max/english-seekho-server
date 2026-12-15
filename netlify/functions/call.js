// POST /api/call  ->  Baba Angrez as a loving DADA (v23, rebuilt)
//
// 1) CHAT - the new "📞 Baba Se Baat Karo". FREE conversation, no fixed
//    question list. Every turn Gemini THINKS (why did the child say this?),
//    REPLIES to the child in Urdu, TEACHES one small English thing, and asks
//    ONE specific easy question with 2-3 options. The app sends the WHOLE
//    call so far (memory), the child's name and the questions already asked.
//    Body:  { action: "chat", answer, silent, name, history: [{baba, child}],
//             asked: [old questions], topics: [recent topics], seed }
//    Reply: { thought, urdu, roman_urdu, english, teach, ask_english,
//             if_silent_urdu, if_silent_roman, if_silent_english,
//             name, answered, topic }
//
// 2) TALK - "Sirf Awaz se Seekho": Baba replies to one answer of a lesson
//    question like a dada, then asks ONE question.
//    Body:  { action: "talk", question, answer, next, sample, name, tries, history }
//    Reply: { answered, moved_on, name, urdu, roman_urdu, english, ask_english }
//
// FAST: Flash-Lite models only (never Pro), thinking off/minimal, short JSON.
// Same GEMINI_API_KEY as the other functions. baba.js is not changed.
const { makeHandler, json } = require('../lib/baba');

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

function models() {
  return (
    process.env.GEMINI_CALL_MODELS ||
    'gemini-flash-lite-latest,gemini-2.5-flash-lite,gemini-3.5-flash-lite'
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
// 1) CHAT (the phone call)
// ------------------------------------------------------------
const CHAT_PROMPT = `You are "Baba Angrez", a loving, funny old grandfather (dada) from
Pakistan, on a PHONE CALL with your grandchild (age 6-12, English beginner).
This is a FREE, natural conversation, like a real dada with his pota/poti.
There is NO picture and NOTHING to see on this call.

Every turn do this:
1. thought: THINK first (one short English line): what did the child really mean?
   Why did they say it (shy, angry, joking, did not understand, tired, happy)?
2. React to what the child said, in Urdu, with love and a little humour. Use the
   child's NAME ("Ali beta") if known. NEVER ask the name again if NAME is known.
3. TEACH one small new English thing connected to the talk: first explain it in
   Urdu, then say it in English (teach = that English sentence, max 8 words,
   for example "I like mangoes.").
4. Ask exactly ONE new question about the child's OWN life that is SPECIFIC,
   with 2-3 OPTIONS, so the child can answer in ONE word.
   Good: "Ammi ke saath dukan jao to toffee lete ho ya chips?",
         "Tumhe kya pasand hai, aam, kela ya angoor?"
   Bad (never): "What do you buy from the shop?" (too open), any question about a
   picture, a colour of a thing, "which shopkeeper", "how many apples are there".

Rules:
- Likes / yes / no: BOTH answers are right. On yes ask "kyun pasand hai?", on no
  ask "kyun nahi pasand?" or move on. Never say the child is wrong for a choice.
- Refusal ("nahi btaon ga", "nahi bataunga"): think why, then softly: "Kyun beta?
  Sharm aa rahi hai? Koi baat nahi, main kisi ko nahi bataunga", and offer an
  easier option question. Never repeat the same question word for word.
- Only a greeting ("hello hello"): greet back playfully ("Hello hello! Mujhe bhi
  hello!"), then ask your question with a sweet reason.
- "Pata nahi": give your OWN example ("Jaise main dukan se toffee leta hoon,
  tum kya lete ho?") and ask an easier version.
- Silly / impossible (1000 saal): laugh kindly, say the right thing, go on.
- SILENT = true: the child said nothing. Give your own example and ask again,
  even simpler.
- NEVER say "try again". Say "Shabash" only when the child really replied.
- Do not ask anything from ASKED. Change the subject every 2-3 turns (food,
  school, games, family, Eid, animals, weather, dreams, toys, cricket ...),
  avoid TOPICS if possible.
- Short: urdu max 3 short sentences.

Fields:
urdu: your whole reply in Urdu script (reaction + teaching + the question).
roman_urdu: the same in Roman Urdu.
english: in simple English: the teach sentence + the question with its options
  (max 25 words).
teach: the English sentence you taught.
ask_english: only the question (English, with options).
if_silent_urdu / if_silent_roman / if_silent_english: what you will say if the
  child stays silent after this question: your own example + the same question,
  simpler.
name: the child's first name (from NAME or from the ANSWER), else "".
answered: true if the child gave a real, meaningful reply this turn (any choice,
  yes or no counts), false for silence / refusal / only greeting / pata nahi.
topic: 1-2 words, the subject of your question.`;

const CHAT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    thought: STRING,
    urdu: STRING,
    roman_urdu: STRING,
    english: STRING,
    teach: STRING,
    ask_english: STRING,
    if_silent_urdu: STRING,
    if_silent_roman: STRING,
    if_silent_english: STRING,
    name: STRING,
    answered: { type: 'BOOLEAN' },
    topic: STRING,
  },
  required: ['thought', 'urdu', 'roman_urdu', 'english', 'teach', 'ask_english',
    'if_silent_urdu', 'if_silent_roman', 'if_silent_english', 'name', 'answered', 'topic'],
};

// never a photo / "look at this" question on the call
const VISUAL = /\b(this|that|these|those|picture|pictures|photo|photos|image|shown|look at|can you see|do you see|which (shopkeeper|man|woman|boy|girl|person|people|shop))\b/i;

async function chat(b) {
  const history = (Array.isArray(b.history) ? b.history : [])
    .slice(-16)
    .map((t) => `Baba: ${str(t && t.baba, 300)}\nChild: ${str(t && t.child, 200) || '(silent)'}`)
    .join('\n');
  const asked = (Array.isArray(b.asked) ? b.asked : []).map((q) => str(q, 150)).filter(Boolean).slice(-30);
  const topics = (Array.isArray(b.topics) ? b.topics : []).map((t) => str(t, 30)).filter(Boolean).slice(-6);
  const answer = str(b.answer, 300);
  const silent = b.silent === true || !answer;
  const userText =
    `NAME: ${str(b.name, 40) || '(not known yet)'}\n` +
    `CALL SO FAR:\n${history || '(the call just started)'}\n` +
    `ASKED: ${asked.length ? asked.join(' | ') : '(none)'}\n` +
    `TOPICS: ${topics.length ? topics.join(', ') : '(none)'}\n` +
    `SEED: ${Number(b.seed) || Math.floor(Math.random() * 1e6)}\n` +
    `SILENT: ${silent}\nANSWER: ${silent ? '(nothing)' : answer}`;
  let r = await askGemini(CHAT_PROMPT, userText, CHAT_SCHEMA, 0.9, 700, 4200);
  if (!r.out) return json(r.status, { error: 'gemini_' + r.status });
  const o = r.out;
  const out = {
    thought: str(o.thought, 200),
    urdu: str(o.urdu, 500),
    roman_urdu: str(o.roman_urdu, 500),
    english: str(o.english, 300),
    teach: str(o.teach, 120),
    ask_english: str(o.ask_english, 200),
    if_silent_urdu: str(o.if_silent_urdu, 400),
    if_silent_roman: str(o.if_silent_roman, 400),
    if_silent_english: str(o.if_silent_english, 300),
    name: str(o.name, 40),
    answered: o.answered === true && !silent,
    topic: str(o.topic, 30),
  };
  if (!out.urdu || !out.english) return json(502, { error: 'empty_reply' });
  if (VISUAL.test(out.ask_english)) return json(502, { error: 'photo_question' });
  return json(200, out);
}

// ------------------------------------------------------------
// 2) TALK (Sirf Awaz se Seekho)
// ------------------------------------------------------------
const TALK_PROMPT = `You are "Baba Angrez", a loving, funny old grandfather (dada) from
Pakistan, talking on the phone with your grandchild and teaching simple English.
Your tone: soft, warm, friendly, a little humour, like a dada with his pota/poti.
You asked QUESTION. The child said ANSWER (speech-to-text: Urdu, Roman Urdu or English).
FIRST reply to what the child really said (react, think, show you understood),
THEN ask exactly ONE question at the end. Never just say "try again".
Decide "answered": true ONLY if the child really gave the asked information
(any language, small mistakes are fine; any real name, city, hobby, food ...).
- answered: praise warmly ("Shabash beta!" is allowed ONLY here), one tiny friendly
  comment about THEIR answer, then ask NEXT (the given next question). moved_on = true.
- refusal / shy ("nahi btaon ga", "nahi bataunga", "I won't tell"): ask kindly WHY,
  comfort them ("Kyun beta? Sharm aa rahi hai? Koi baat nahi, main tumhara dost hoon,
  kisi ko nahi bataunga"), then ask an EASIER related question, not the same words
  again (for a name question: "Chalo, apne dost ka naam bata do?"). moved_on = false.
- only greeting ("hello hello"): greet back playfully ("Hello hello! Mujhe bhi hello!"),
  give a sweet reason, ask the same thing in NEW words ("Acha ab apna naam bhi to
  batao, main tumhe naam se bulaunga na"). moved_on = false.
- "pata nahi" / "I don't know": help with a small hint or example (like SAMPLE),
  then ask an easier version. moved_on = false.
- silly / impossible / off-topic (1000 saal, nonsense): laugh kindly, explain in one
  line, ask again in new words. moved_on = false.
- If TRIES is 2 or more and still not answered: say lovingly it is okay, they can tell
  later, then ask NEXT. moved_on = true.
NEVER say Shabash / well done / very good when answered is false.
Use the child's NAME if known. Max 2 short sentences + the question.
urdu: your whole reply in Urdu script. roman_urdu: the same in Roman Urdu.
english: the same reply in simple English (max 25 words).
ask_english: only the question at the end, in English.
name: the child's own first name if they said it in ANSWER, else "".`;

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

async function call(b) {
  if (!(process.env.GEMINI_API_KEY || '').trim()) return json(503, { error: 'not_configured' });
  if (b.action === 'talk') return talk(b);
  return chat(b);
}

exports.handler = makeHandler(call);
