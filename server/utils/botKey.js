// A per-process secret that marks a socket as one of our own practice bots (services/botService.js).
// It never leaves this process: bots connect over localhost and send it in `authenticate`.
const crypto = require('crypto');

const BOT_KEY = crypto.randomBytes(32).toString('hex');

const isBotKey = (v) => {
  if (typeof v !== 'string' || v.length !== BOT_KEY.length) return false;
  return crypto.timingSafeEqual(Buffer.from(v), Buffer.from(BOT_KEY));
};

module.exports = { BOT_KEY, isBotKey };
