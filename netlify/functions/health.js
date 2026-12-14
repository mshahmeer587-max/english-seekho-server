// GET /health  or  GET /api/health  ->  { ok: true }
const { json } = require('../lib/baba');

exports.handler = async () => json(200, { ok: true });
