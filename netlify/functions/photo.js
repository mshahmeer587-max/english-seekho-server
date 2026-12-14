// POST /api/photo  ->  Camera se Seekho
// Body:  { mimeType: "image/jpeg" | "image/png" | "image/webp", data: "<base64>" }
// Reply: Gemini's own answer (the app reads it like before)
const { makeHandler, photo } = require('../lib/baba');

exports.handler = makeHandler(photo);
