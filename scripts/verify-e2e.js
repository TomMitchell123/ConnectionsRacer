#!/usr/bin/env node
/*
 * Headless end-to-end check of the local harness (no browser):
 *   1. boots scripts/server-local.js (in-memory MongoDB) on a spare port
 *   2. bot process A creates a public room and waits for 3 players; bot processes B and C join by room code
 *   3. all three ready up, the game starts, every bot finishes, game_completed arrives
 *   4. checks REST: /api/games/:roomId status, /api/daily/today puzzle shape, /api/daily leaderboard + submit,
 *      /api/users/leaderboard, and the local register -> (stubbed email) verify -> login -> /api/auth/user flow
 *   5. shuts everything down
 *
 *   node scripts/verify-e2e.js            (or: npm run verify)
 *   VERIFY_PORT=5055 VERIFY_DELAY=300 node scripts/verify-e2e.js
 */
const { spawn } = require('child_process');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = process.env.VERIFY_PORT || '5055';
const BASE = `http://localhost:${PORT}`;
const DELAY = process.env.VERIFY_DELAY || '300';

const children = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const check = (name, ok, detail = '') => {
  checks.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

function run(label, args, env = {}) {
  const child = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...env } });
  children.push(child);
  child.output = '';
  const onData = (buf) => {
    const text = buf.toString();
    child.output += text;
    if (process.env.VERIFY_VERBOSE) text.split('\n').filter(Boolean).forEach((l) => console.log(`[${label}] ${l}`));
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.done = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  return child;
}

async function http(method, url, body, headers = {}) {
  const res = await fetch(`${BASE}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  const text = await res.text();
  try { data = JSON.parse(text); } catch (_) { data = text; }
  return { status: res.status, data };
}

async function main() {
  console.log(`verify: booting local server on :${PORT}`);
  const server = run('server', ['scripts/server-local.js'], { PORT, CLIENT_URL: 'http://localhost:3000' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) {
    await sleep(1000);
    if (/MongoDB connected successfully/.test(server.output)) {
      try { up = (await http('GET', '/api/ping')).status === 200; } catch (_) { /* not yet */ }
    }
  }
  check('server boots against in-memory MongoDB', up);
  if (!up) { console.log(server.output.slice(-3000)); return; }

  // --- multiplayer game: 1 creator + 2 joiners, separate processes ---
  const botArgs = ['--server', BASE, '--delay', DELAY, '--timeout', '120'];
  const creator = run('bot-A', ['scripts/bot.js', ...botArgs, '--wait-players', '3', '--mistakes', '1']);
  let code = null;
  for (let i = 0; i < 100 && !code; i++) {
    await sleep(100);
    const m = creator.output.match(/ROOM_CODE=([A-Z0-9]+)/);
    if (m) code = m[1];
  }
  check('bot A created a room and printed its code', !!code, code || 'no code');
  if (!code) { console.log(creator.output); return; }
  const joinB = run('bot-B', ['scripts/bot.js', ...botArgs, '--room', code, '--mistakes', '2']);
  await sleep(400);
  const joinC = run('bot-C', ['scripts/bot.js', ...botArgs, '--room', code]);
  const codes = await Promise.all([creator.done, joinB.done, joinC.done]);
  const results = [creator, joinB, joinC].flatMap((c) =>
    (c.output.match(/^RESULT .*$/gm) || []).map((l) => JSON.parse(l.slice(7))));
  check('3 bots joined the same room', results.length === 3 && results.every((r) => r.roomId === code),
    results.map((r) => r.bot).join(', '));
  check('countdown + game_start reached every bot', [creator, joinB, joinC].every((c) => /game_start: 16 words/.test(c.output)));
  check('every bot saw game_completed (exit 0)', codes.every((c) => c === 0), `exit codes ${codes.join(',')}`);
  for (const r of results) {
    console.log(`      ${r.bot}: ${r.found}/4 groups, ${r.livesLeft} lives, ${r.submissions} submissions, ${r.completedEvents} game_completed events`);
  }
  const standings = results[0] && results[0].standings;
  if (standings) console.log('      final standings:', JSON.stringify(standings));
  const errors = [creator, joinB, joinC].map((c) => (c.output.match(/game_error: .*/g) || [])).flat();
  if (errors.length) console.log(`      note: ${errors.length} game_error(s) during play (retried): ${[...new Set(errors)].join(' | ')}`);

  const game = await http('GET', `/api/games/${code}`);
  check('GET /api/games/:roomId reports status=completed', game.status === 200 && game.data.status === 'completed',
    `status=${game.data && game.data.status}, players=${game.data && game.data.players && game.data.players.length}`);

  // --- daily challenge ---
  const daily = await http('GET', '/api/daily/today');
  const pz = daily.data && daily.data.puzzle;
  check('GET /api/daily/today returns a puzzle', daily.status === 200 && pz && pz.words.length === 16 &&
    pz.categories.length === 4 && pz.connections.length === 4,
    pz ? `date=${daily.data.date}, categories=${pz.categories.join(' / ')}` : `status ${daily.status}`);
  const sub = await http('POST', '/api/daily/today/submit', {
    username: 'Guest_verify', guestId: 'verify-guest-1', completionTime: 42.5, solved: true,
    categoriesFound: 4, livesRemaining: 3, submissions: [],
  });
  check('POST /api/daily/today/submit ranks a guest', sub.status === 200 && sub.data.rank === 1, `rank=${sub.data && sub.data.rank}`);
  const lb = await http('GET', '/api/daily/today/leaderboard?limit=200');
  check('GET /api/daily/today/leaderboard lists it', lb.status === 200 && lb.data.leaderboard.length === 1);

  // --- auth (email stubbed locally) ---
  const reg = await http('POST', '/api/auth/register', { username: 'localtester', email: 'localtester@example.test', password: 'password123' });
  check('POST /api/auth/register works with stubbed email', reg.status === 201, JSON.stringify(reg.data));
  await sleep(300);
  const link = (server.output.match(/verify-email\/([a-f0-9]{40})/) || [])[1];
  check('verification link printed by the email stub', !!link);
  if (link) {
    const ver = await http('GET', `/api/auth/verify-email/${link}`);
    check('GET /api/auth/verify-email/:token', ver.status === 200, JSON.stringify(ver.data));
  }
  const login = await http('POST', '/api/auth/login', { usernameOrEmail: 'localtester', password: 'password123' });
  check('POST /api/auth/login returns a token', login.status === 200 && !!login.data.token);
  if (login.data && login.data.token) {
    const me = await http('GET', '/api/auth/user', null, { 'x-auth-token': login.data.token });
    check('GET /api/auth/user with x-auth-token', me.status === 200 && me.data.username === 'localtester');
    const prof = await http('GET', '/api/users/profile/localtester', null, { 'x-auth-token': login.data.token });
    check('GET /api/users/profile/:username', prof.status === 200 && prof.data.username === 'localtester');
  }
  const ulb = await http('GET', '/api/users/leaderboard');
  check('GET /api/users/leaderboard', ulb.status === 200 && Array.isArray(ulb.data), `${ulb.data.length} users`);
}

main()
  .catch((e) => { check('verify script crashed', false, e.stack); })
  .finally(async () => {
    for (const c of children) if (c.exitCode === null) c.kill('SIGTERM');
    await sleep(1500);
    for (const c of children) if (c.exitCode === null) c.kill('SIGKILL');
    const failed = checks.filter((c) => !c.ok).length;
    console.log(`\nverify: ${checks.length - failed}/${checks.length} checks passed`);
    process.exit(failed ? 1 : 0);
  });
