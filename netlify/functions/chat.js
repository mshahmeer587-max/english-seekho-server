// POST /api/chat  ->  Baba voice lesson ("Sirf Awaz se Seekho")
// Body:  { history: [{ user, baba }], message,
//          askedQuestion?, nextQuestion?, userName?, lessonTitle? }
// Reply: { english, urdu, roman_urdu }
// Key: process.env.GEMINI_API_KEY (Netlify environment variable), never in code.
const { makeHandler, chat } = require('../lib/baba');

exports.handler = makeHandler(chat);
