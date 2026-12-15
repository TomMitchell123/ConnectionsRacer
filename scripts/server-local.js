#!/usr/bin/env node
/*
 * Local-only launcher for the ConnectionsRacer server.
 *
 * - Boots an in-memory MongoDB (mongodb-memory-server-core) and points MONGO_URI at it.
 * - Sets safe, obviously-fake local values for JWT_SECRET / GOOGLE_* so the server can boot.
 *   (Never put the production values from render.yaml here.)
 * - Stubs nodemailer (LOCAL_EMAIL_STUB=1, the default here) so registration / password reset
 *   "emails" are printed to the console instead of being sent. Verification links show up in the log.
 * - Then requires server/index.js unchanged. Production code paths are untouched: index.js still
 *   reads process.env exactly as before; this wrapper only pre-populates env for local runs.
 *
 * Usage:   node scripts/server-local.js            (from repo root)
 *          npm run dev:local                       (from server/)
 * Env overrides: PORT (5001), CLIENT_URL (http://localhost:3000), MONGOMS_VERSION (7.0.26),
 *                LOCAL_EMAIL_STUB (1), MONGO_URI (if set, skip the in-memory DB and use it).
 */
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SERVER_DIR = path.join(ROOT, 'server');

// Resolve a module the same way server/ code does, so we patch the exact instance it will use.
const requireFromServer = (id) => require(require.resolve(id, { paths: [SERVER_DIR] }));

const log = (...args) => console.log('[local]', ...args);

async function main() {
  let mongod = null;

  if (!process.env.MONGO_URI) {
    const { MongoMemoryServer } = require('mongodb-memory-server-core');
    const version = process.env.MONGOMS_VERSION || '7.0.26'; // mongoose 7 / driver 5.9 officially supports <= 7.0
    log(`starting in-memory MongoDB ${version} (first run downloads the binary to ~/.cache/mongodb-binaries)`);
    mongod = await MongoMemoryServer.create({ binary: { version } });
    process.env.MONGO_URI = mongod.getUri('connectionsracer');
    log('in-memory MongoDB ready at', process.env.MONGO_URI);
  } else {
    log('MONGO_URI already set; not starting in-memory MongoDB');
  }

  // Local-only placeholders. These are NOT production secrets and must never be.
  process.env.LOCAL_DEV = '1';
  process.env.NODE_ENV = process.env.NODE_ENV || 'development';
  process.env.PORT = process.env.PORT || '5001';
  process.env.CLIENT_URL = process.env.CLIENT_URL || 'http://localhost:3000';
  // Practice bots (server/services/botService.js) would join scripts/bot.js test rooms; BOTS=1 turns them on.
  process.env.BOTS = process.env.BOTS || '0';
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'local-dev-only-jwt-secret';
  // passport-google-oauth20 throws at require time without a clientID; Google login will not work locally.
  process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || 'local-dev-google-client-id';
  process.env.GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || 'local-dev-google-client-secret';

  if ((process.env.LOCAL_EMAIL_STUB || '1') === '1') {
    const nodemailer = requireFromServer('nodemailer');
    nodemailer.createTransport = () => ({
      sendMail: async (mail) => {
        log('EMAIL STUB (not sent) ->', mail.to, '|', mail.subject);
        if (mail.text) log(mail.text.split('\n').filter((l) => /http/.test(l)).join('\n'));
        return { messageId: `local-stub-${Date.now()}`, accepted: [mail.to] };
      },
      verify: async () => true,
    });
    log('nodemailer stubbed: emails are printed here, not sent');
  }

  // server/utils/gameGenerator.js rewrites the git-tracked server/utils/recentlyUsed.json every time a
  // puzzle is generated. Locally that just dirties the working tree, so skip the write (the
  // recently-used list still works in memory for the life of the process). LOCAL_PERSIST_RECENTLY_USED=1 opts out.
  if (process.env.LOCAL_PERSIST_RECENTLY_USED !== '1') {
    const fs = require('fs');
    const recentlyUsedPath = path.join(SERVER_DIR, 'utils', 'recentlyUsed.json');
    const realWriteFileSync = fs.writeFileSync;
    fs.writeFileSync = function patchedWriteFileSync(file, ...rest) {
      if (typeof file === 'string' && path.resolve(file) === recentlyUsedPath) return undefined;
      return realWriteFileSync.call(this, file, ...rest);
    };
  }

  // Dev-only solution routes for the bots. The server never sends solutions to clients, so the local
  // harness exposes them here. They are registered only by this wrapper (never by server/index.js):
  // the express factory is wrapped so the app index.js creates gets these routes first.
  //   GET /__dev/solution/:roomId  -> { roomId, status, groups: [{ categoryIndex, level, name, words }] }
  //   GET /__dev/daily-solution    -> { date, groups: [...] }
  if (process.env.LOCAL_DEV_ROUTES !== '0') {
    const expressPath = require.resolve('express', { paths: [SERVER_DIR] });
    const realExpress = require(expressPath);
    const devExpress = function devExpress(...args) {
      const app = realExpress(...args);
      const groupsOf = (puzzle) => (puzzle && puzzle.categories ? puzzle.categories.map((name, ci) => ({
        categoryIndex: ci,
        level: puzzle.levels && puzzle.levels.length ? puzzle.levels[ci] : ci,
        name,
        words: puzzle.connections[ci].map((i) => puzzle.words[i]),
      })) : []);
      app.get('/__dev/solution/:roomId', async (req, res) => {
        const Game = require(path.join(SERVER_DIR, 'models', 'Game'));
        const game = await Game.findOne({ roomId: String(req.params.roomId).toUpperCase() }).lean();
        if (!game) return res.status(404).json({ message: 'Game not found' });
        res.json({ roomId: game.roomId, status: game.status, groups: groupsOf(game.puzzle) });
      });
      app.get('/__dev/daily-solution', async (req, res) => {
        const DailyChallenge = require(path.join(SERVER_DIR, 'models', 'DailyChallenge'));
        const challenge = await DailyChallenge.getTodaysChallenge();
        res.json({ date: challenge.date, groups: groupsOf(challenge.puzzle) });
      });
      log('dev-only routes enabled: GET /__dev/solution/:roomId, GET /__dev/daily-solution');
      return app;
    };
    Object.assign(devExpress, realExpress);
    require.cache[expressPath].exports = devExpress;
  }

  const shutdown = async (signal) => {
    log(`received ${signal}, shutting down`);
    try {
      const mongoose = requireFromServer('mongoose');
      await mongoose.disconnect();
    } catch (_) { /* ignore */ }
    if (mongod) await mongod.stop().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  // server/index.js calls require('dotenv').config(); dotenv never overrides vars already set above.
  process.chdir(SERVER_DIR);
  require(path.join(SERVER_DIR, 'index.js'));
}

main().catch((err) => {
  console.error('[local] failed to start:', err);
  process.exit(1);
});
