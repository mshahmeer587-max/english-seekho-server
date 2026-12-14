// POST /api/call  ->  NEW: "📞 Baba Se Baat Karo" (phone call, FAST)
//
// 1) NEW QUESTIONS (asked while the phone is still ringing, so they are
//    ready before the call starts)
//    Body:  { action: "new", topic, avoid: [old questions], seed }
//    Reply: { questions: [ { english, urdu, roman_urdu, sample, min?, max? } x 5 ] }
//
// 2) CHECK ONE ANSWER (right or wrong?)
//    Body:  { action: "check", question, sample, min?, max?, answer }
//    Reply: { correct: true/false, english, urdu, roman_urdu }
//           english = the right answer in simple English (max 12 words)
//
// FAST: Flash-Lite models only (never Pro), no "thinking", very short
// answers. NEW FILE ONLY - baba.js and the other functions are not changed.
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
const num = (v) => (typeof v === 'number' && isFinite(v) ? Math.round(v) : null);
const STRING = { type: 'STRING' };
// per model: which thinking setting it accepts (fastest first)
// 2.5 models: thinkingBudget 0 (no thinking). 3.x models: "minimal",
// then "low", then no setting at all.
const LEVELS = ['minimal', 'low', 'none'];
const levelOf = new Map(); // model -> index in LEVELS

const NEW_PROMPT = `You write phone-call speaking practice for Pakistani beginners.
Baba Angrez asks a child/learner 5 NEW, short, easy questions about the TOPIC.
Each question max 8 words, everyday life, answered with one short sentence.
Use different things every time (see SEED). NEVER ask any question from AVOID
or almost the same question. Do NOT ask the learner's name, age or city.
For each: english, urdu (Urdu script), roman_urdu, sample = a simple good English
answer (max 10 words). If the answer is a number (how many, how old, what time),
also give min and max = the smallest and biggest realistic number.`;

const CHECK_PROMPT = `You are Baba Angrez, a strict but kind English teacher.
You asked QUESTION. The learner answered ANSWER (speech-to-text, may be Urdu,
Roman Urdu or English). Decide: is the answer CORRECT?
correct = true ONLY if it really answers the question and is realistic and true-ish.
correct = false if: it does not answer the question, it is nonsense, "I don't know",
silence, or impossible (for example an age above 100 or below 0, 1000 years,
a person eating 50 rotis, a number outside MIN-MAX).
english: the right answer as ONE simple English sentence (max 12 words). If correct,
use the learner's own meaning in good English. If wrong, give a good answer like SAMPLE.
urdu: max 8 words in Urdu script, why (only if wrong; else a short praise).
roman_urdu: the same in Roman Urdu.`;

const NEW_SCHEMA = {
  type: 'OBJECT',
  properties: {
    questions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          english: STRING,
          urdu: STRING,
          roman_urdu: STRING,
          sample: STRING,
          min: { type: 'INTEGER' },
          max: { type: 'INTEGER' },
        },
        required: ['english', 'urdu', 'roman_urdu', 'sample'],
      },
    },
  },
  required: ['questions'],
};

const CHECK_SCHEMA = {
  type: 'OBJECT',
  properties: { correct: { type: 'BOOLEAN' }, english: STRING, urdu: STRING, roman_urdu: STRING },
  required: ['correct', 'english', 'urdu', 'roman_urdu'],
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

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();

async function newQuestions(b) {
  const avoid = (Array.isArray(b.avoid) ? b.avoid : [])
    .map((q) => str(q, 150))
    .filter(Boolean)
    .slice(-40);
  const userText =
    `TOPIC: ${str(b.topic, 80) || 'daily life'}\n` +
    `SEED: ${Number(b.seed) || Math.floor(Math.random() * 1e6)}\n` +
    `AVOID:\n${avoid.length ? avoid.map((q) => '- ' + q).join('\n') : '(none)'}`;
  const r = await askGemini(NEW_PROMPT, userText, NEW_SCHEMA, 1.0, 900, 8000);
  if (!r.out) return json(r.status, { error: 'gemini_' + r.status });
  const seen = new Set(avoid.map(norm));
  const questions = (Array.isArray(r.out.questions) ? r.out.questions : [])
    .map((q) => ({
      english: str(q && q.english, 150),
      urdu: str(q && q.urdu, 250),
      roman_urdu: str(q && q.roman_urdu, 250),
      sample: str(q && q.sample, 150),
      min: num(q && q.min),
      max: num(q && q.max),
    }))
    .filter((q) => q.english && q.urdu && q.sample && !seen.has(norm(q.english)))
    .slice(0, 5);
  if (questions.length < 3) return json(502, { error: 'too_few_questions' });
  return json(200, { questions });
}

async function checkAnswer(b) {
  const answer = str(b.answer, 300);
  const question = str(b.question, 200);
  if (!answer || !question) return json(400, { error: 'message_missing' });
  const min = num(b.min);
  const max = num(b.max);
  const userText =
    `QUESTION: ${question}\nSAMPLE: ${str(b.sample, 150)}\n` +
    (min !== null && max !== null ? `MIN-MAX: ${min}-${max}\n` : '') +
    `ANSWER: ${answer}`;
  // short answer + no thinking = about 1-2 seconds
  const r = await askGemini(CHECK_PROMPT, userText, CHECK_SCHEMA, 0.1, 120, 5000);
  if (!r.out) return json(r.status, { error: 'gemini_' + r.status });
  return json(200, {
    correct: r.out.correct === true,
    english: str(r.out.english, 150),
    urdu: str(r.out.urdu, 150),
    roman_urdu: str(r.out.roman_urdu, 150),
  });
}

async function call(b) {
  if (!(process.env.GEMINI_API_KEY || '').trim()) return json(503, { error: 'not_configured' });
  return b.action === 'new' ? newQuestions(b) : checkAnswer(b);
}

exports.handler = makeHandler(call);
