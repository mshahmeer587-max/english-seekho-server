// POST /api/ustaad  ->  Baba Angrez chat / quiz screen
// Body:  { contents: [{ role: "user" | "model", parts: [{ text }] }] }
// Reply: Gemini's own answer (the app reads it like before)
const { makeHandler, ustaad } = require('../lib/baba');

exports.handler = makeHandler(ustaad);
