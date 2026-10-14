#!/usr/bin/env node
/*
 * Headless end-to-end check of the local harness (no browser):
 *   1. boots scripts/server-local.js (in-memory MongoDB) on a spare port, with a short disconnect grace
 *   2. three bot processes race one game (1 creator + 2 joiners); no errors, no solution leaks
 *   3. protocol checks with raw socket clients: simultaneous readies, countdown cancel, lives floor,
 *      out players cannot score, resubmits give nothing, disconnect forfeit, input hardening
 *   4. REST: games summary, daily challenge (server-side guesses), auth flow, users
 *   5. shuts everything down
 *
 *   node scripts/verify-e2e.js            (or: npm run verify)
 *   VERIFY_PORT=5155 VERIFY_DELAY=300 node scripts/verify-e2e.js
 */
const { spawn } = require('child_process');
const path = require('path');

let io;
try {
  ({ io } = require('socket.io-client'));
} catch (e) {
  ({ io } = require(require.resolve('socket.io-client', { paths: [path.join(__dirname, '..', 'client')] })));
}

const ROOT = path.resolve(__dirname, '..');
const PORT = process.env.VERIFY_PORT || '5055';
const BASE = `http://localhost:${PORT}`;
const DELAY = process.env.VERIFY_DELAY || '300';
const GRACE_MS = 1500;

const children = [];
const sockets = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const check = (name, ok, detail = '') => {
  checks.push({ name, ok: !!ok });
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

// A raw socket client that records every event it receives.
function client(label, token = null) {
  const guestId = `verify${label}${Math.random().toString(36).slice(2, 8)}`;
  const socket = io(BASE, { transports: ['websocket'], path: '/socket.io/', reconnection: false });
  sockets.push(socket);
  const c = { label, guestId, socket, events: [], you: null, roomId: null };
  socket.onAny((event, payload) => c.events.push({ event, payload, at: Date.now() }));
  c.emit = (event, payload) => socket.emit(event, payload);
  c.count = (event, pred = () => true) => c.events.filter((e) => e.event === event && pred(e.payload)).length;
  c.wait = (event, pred = () => true, timeout = 8000, from = 0) => new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      const hit = c.events.slice(from).find((e) => e.event === event && pred(e.payload));
      if (hit) return resolve(hit.payload);
      if (Date.now() - start > timeout) return reject(new Error(`${label}: timed out waiting for ${event}`));
      setTimeout(tick, 25);
    };
    tick();
  });
  // Send and wait for the first of several reply events that arrives after sending.
  c.ask = (event, payload, replies, timeout = 8000) => {
    const from = c.events.length;
    c.emit(event, payload);
    return new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        const hit = c.events.slice(from).find((e) => replies.includes(e.event));
        if (hit) return resolve(hit);
        if (Date.now() - start > timeout) return reject(new Error(`${label}: no reply to ${event}`));
        setTimeout(tick, 25);
      };
      tick();
    });
  };
  c.ready = (async () => {
    await new Promise((r) => socket.on('connect', r));
    socket.emit('authenticate', token ? { token } : { isGuest: true, guestId });
    await c.wait('authenticated');
    return c;
  })();
  return c;
}

const solutionOf = async (roomId) => (await http('GET', `/__dev/solution/${roomId}`)).data.groups;
const startTwoPlayerGame = async (a, b) => {
  const created = (await a.ask('create_room', { isPublic: false }, ['room_created'])).payload;
  a.roomId = created.roomId; a.you = created.you;
  const joined = (await b.ask('join_room', { roomId: created.roomId }, ['room_joined', 'game_error'])).payload;
  b.roomId = joined.roomId; b.you = joined.you;
  return created.roomId;
};
const leakFree = (c) => c.events
  .filter((e) => e.event !== 'game_completed')
  .every((e) => !/"(connections|categories|solution)"\s*:/.test(JSON.stringify(e.payload || {})));

async function main() {
  console.log(`verify: booting local server on :${PORT}`);
  const server = run('server', ['scripts/server-local.js'], {
    PORT, CLIENT_URL: 'http://localhost:3000', DISCONNECT_GRACE_MS: String(GRACE_MS),
  });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) {
    await sleep(1000);
    if (/MongoDB connected successfully/.test(server.output)) {
      try { up = (await http('GET', '/api/ping')).status === 200; } catch (_) { /* not yet */ }
    }
  }
  check('server boots against in-memory MongoDB', up);
  if (!up) { console.log(server.output.slice(-3000)); return; }

  // ---------- 1. three bots race one game ----------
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
  const bots = [creator, joinB, joinC];
  const codes = await Promise.all(bots.map((b) => b.done));
  const results = bots.flatMap((c) => (c.output.match(/^RESULT .*$/gm) || []).map((l) => JSON.parse(l.slice(7))));
  check('3 bots joined the same room', results.length === 3 && results.every((r) => r.roomId === code),
    results.map((r) => r.bot).join(', '));
  check('exactly one countdown and one game_start per bot',
    results.every((r) => r.gameStarts === 1 && r.countdowns === 3), results.map((r) => `${r.gameStarts}/${r.countdowns}`).join(' '));
  check('every bot saw game_completed exactly once (exit 0)',
    codes.every((c) => c === 0) && results.every((r) => r.completedEvents === 1), `exit codes ${codes.join(',')}`);
  for (const r of results) console.log(`      ${r.bot}: ${r.found}/4 groups, ${r.livesLeft} lives, ${r.submissions} submissions`);
  if (results[0] && results[0].standings) console.log('      final standings:', JSON.stringify(results[0].standings));
  const errors = results.flatMap((r) => r.errors || []);
  check('zero game_errors during concurrent play (no "Server error")', errors.length === 0, errors.join(' | '));
  const leaks = results.flatMap((r) => r.leaks || []);
  check('no solution or category names in any payload before solving', leaks.length === 0, leaks.slice(0, 3).join(' | '));

  const game = await http('GET', `/api/games/${code}`);
  check('GET /api/games/:roomId reports status=completed', game.status === 200 && game.data.status === 'completed',
    `status=${game.data && game.data.status}`);
  check('GET /api/games/:roomId never exposes guest ids',
    game.status === 200 && !JSON.stringify(game.data).includes('guestId'));

  // ---------- 2. simultaneous readies and countdown cancel ----------
  const [x, y] = await Promise.all([client('X').ready, client('Y').ready]);
  const roomXY = await startTwoPlayerGame(x, y);
  // un-ready during the countdown cancels it
  x.emit('toggle_ready', { roomId: roomXY, ready: true });
  y.emit('toggle_ready', { roomId: roomXY, ready: true });
  await x.wait('game_countdown', (p) => p.count === 3);
  y.emit('toggle_ready', { roomId: roomXY, ready: false });
  await x.wait('countdown_cancelled');
  await sleep(3500);
  check('un-ready during the countdown cancels it (no game_start)', x.count('game_start') === 0 && y.count('game_start') === 0);
  const before = x.count('game_countdown', (p) => p.count === 3);
  // both ready in the same tick
  x.emit('toggle_ready', { roomId: roomXY, ready: true });
  y.emit('toggle_ready', { roomId: roomXY, ready: true });
  const startX = await x.wait('game_start', () => true, 8000);
  await sleep(4000);
  check('two simultaneous readies start exactly one countdown',
    x.count('game_countdown', (p) => p.count === 3) - before === 1 && x.count('game_start') === 1 && y.count('game_start') === 1);
  check('game_start carries the 16 words only',
    startX.puzzle && Object.keys(startX.puzzle).join() === 'words' && startX.puzzle.words.length === 16);
  const stateX = (await x.ask('get_game_state', { roomId: roomXY }, ['game_state'])).payload;
  check('game_state carries no solution while playing',
    Object.keys(stateX.puzzle).join() === 'words' && !/"(connections|categories)"/.test(JSON.stringify(stateX)));
  check('toggle_ready during play is refused (no restart)',
    (await x.ask('toggle_ready', { roomId: roomXY }, ['game_error', 'game_start'])).event === 'game_error');

  // ---------- 3. lives floor, out players cannot score, resubmits give nothing ----------
  const groups = await solutionOf(roomXY);
  const wrong = [0, 1, 2, 3, 4].map((i) => [groups[0].words[0], groups[0].words[1 + (i % 3)], groups[1].words[i % 4], groups[2].words[i % 4]]);
  const lives = [];
  for (let i = 0; i < 4; i++) {
    const r = await x.ask('submit_connection', { roomId: roomXY, words: wrong[i] }, ['connection_incorrect', 'connection_rejected', 'game_error']);
    lives.push(r.event === 'connection_incorrect' ? r.payload.lives : r.event);
  }
  const fifth = await x.ask('submit_connection', { roomId: roomXY, words: wrong[4] }, ['connection_incorrect', 'connection_rejected', 'game_error']);
  check('lives go 3,2,1,0 and never below 0', lives.join() === '3,2,1,0' && fifth.event === 'connection_rejected' && fifth.payload.reason === 'out',
    `${lives.join()} then ${fifth.event}:${fifth.payload.reason || fifth.payload.message}`);
  const outScore = await x.ask('submit_connection', { roomId: roomXY, words: groups[0].words }, ['connection_correct', 'connection_rejected', 'game_error']);
  const stateOut = (await x.ask('get_game_state', { roomId: roomXY }, ['game_state'])).payload;
  check('an out player cannot score', outScore.event === 'connection_rejected' && stateOut.me.foundGroups.length === 0 && stateOut.me.lives === 0,
    `${outScore.event}, found ${stateOut.me.foundGroups.length}`);

  const first = await y.ask('submit_connection', { roomId: roomXY, words: groups[0].words }, ['connection_correct', 'connection_rejected', 'connection_incorrect']);
  const again = await y.ask('submit_connection', { roomId: roomXY, words: [...groups[0].words].reverse() }, ['connection_correct', 'connection_rejected', 'connection_incorrect']);
  const wrongY = [groups[1].words[0], groups[1].words[1], groups[2].words[0], groups[3].words[0]];
  await y.ask('submit_connection', { roomId: roomXY, words: wrongY }, ['connection_incorrect']);
  const wrongAgain = await y.ask('submit_connection', { roomId: roomXY, words: wrongY }, ['connection_correct', 'connection_rejected', 'connection_incorrect']);
  const stateY = (await y.ask('get_game_state', { roomId: roomXY }, ['game_state'])).payload;
  check('resubmitting a found group gives nothing',
    first.event === 'connection_correct' && again.event === 'connection_rejected' && again.payload.reason === 'already_found'
      && stateY.me.foundGroups.length === 1, `${again.event}:${again.payload.reason}`);
  check('repeating a wrong guess costs no life', wrongAgain.event === 'connection_rejected' && wrongAgain.payload.reason === 'already_guessed'
    && stateY.me.lives === 3);
  check('solving reveals the category to the solver only',
    first.payload.categoryName === groups[0].name && typeof first.payload.level === 'number'
      && !x.events.some((e) => JSON.stringify(e.payload || {}).includes(JSON.stringify(groups[0].name))));
  check('opponents see the solved level in player_progress, not the words',
    x.events.some((e) => e.event === 'player_progress' && e.payload.playerId === y.you && e.payload.level === first.payload.level
      && !('words' in e.payload) && !('categoryName' in e.payload)));
  for (const g of groups.slice(1)) await y.ask('submit_connection', { roomId: roomXY, words: g.words }, ['connection_correct']);
  const doneX = await x.wait('game_completed');
  await sleep(500);
  check('one game_completed with the solution and standings',
    x.count('game_completed') === 1 && y.count('game_completed') === 1 && doneX.solution.length === 4
      && doneX.players[0].playerId === y.you && doneX.players[0].place === 1 && doneX.players[1].lives === 0);
  check('no solution fields reached raw clients before game_completed', leakFree(x) && leakFree(y));
  const afterGame = await x.ask('submit_connection', { roomId: roomXY, words: groups[0].words }, ['game_error', 'connection_rejected', 'connection_correct']);
  check('guesses after the game ends are refused', afterGame.event === 'game_error' && afterGame.payload.code === 'NOT_PLAYING');

  // ---------- 4. disconnect forfeit ----------
  const [p, q] = await Promise.all([client('P').ready, client('Q').ready]);
  const roomPQ = await startTwoPlayerGame(p, q);
  p.emit('toggle_ready', { roomId: roomPQ, ready: true });
  q.emit('toggle_ready', { roomId: roomPQ, ready: true });
  await p.wait('game_start');
  q.socket.disconnect();
  const forfeit = await p.wait('player_out', (d) => d.playerId === q.you && d.reason === 'forfeit', GRACE_MS + 5000).catch(() => null);
  check('a disconnected player forfeits after the grace period', !!forfeit);
  const groupsPQ = await solutionOf(roomPQ);
  for (const g of groupsPQ) await p.ask('submit_connection', { roomId: roomPQ, words: g.words }, ['connection_correct']);
  const donePQ = await p.wait('game_completed', () => true, 5000).catch(() => null);
  check('the game still finishes after a forfeit', !!donePQ && donePQ.players.find((r) => r.playerId === q.you).forfeited);

  // ---------- 5. input hardening ----------
  const inj = await p.ask('join_room', { roomId: { $ne: null } }, ['game_error', 'room_joined']);
  const badWords = await p.ask('submit_connection', { roomId: roomPQ, words: { $gt: '' } }, ['connection_rejected', 'game_error']);
  const notMember = await y.ask('get_game_state', { roomId: roomPQ }, ['game_error', 'game_state']);
  check('object payloads are rejected (no operator injection)', inj.event === 'game_error' && inj.payload.code === 'NOT_FOUND'
    && badWords.event === 'connection_rejected');
  check('room actions require membership', notMember.event === 'game_error' && notMember.payload.code === 'NOT_IN_GAME');
  const anon = io(BASE, { transports: ['websocket'], path: '/socket.io/', reconnection: false });
  sockets.push(anon);
  const anonErr = await new Promise((resolve) => {
    anon.on('connect', () => anon.emit('create_room', {}));
    anon.on('game_error', resolve);
    setTimeout(() => resolve(null), 4000);
  });
  check('unauthenticated sockets cannot act', anonErr && anonErr.code === 'AUTH_REQUIRED');
  const guestRoom = (await p.ask('create_room', { isPublic: false }, ['room_created'])).payload;
  check('guests can only create guest-only, unrated rooms', guestRoom.game.guestOnly === true && guestRoom.game.isRated === false);

  // ---------- 6. daily challenge, validated server side ----------
  const daily = await http('GET', '/api/daily/today');
  const pz = daily.data && daily.data.puzzle;
  check('GET /api/daily/today returns 16 words and no solution', daily.status === 200 && pz && pz.words.length === 16
    && Object.keys(pz).join() === 'words', `date=${daily.data && daily.data.date}`);
  const dsol = (await http('GET', '/__dev/daily-solution')).data.groups;
  const g1 = { guestId: 'verify-daily-guest-1' };
  const early = await http('POST', '/api/daily/today/guess', { ...g1, words: dsol[0].words });
  check('daily guesses need a started run', early.status === 409);
  const started = await http('POST', '/api/daily/today/start', g1);
  check('POST /api/daily/today/start starts a server-timed run', started.status === 200 && started.data.status === 'playing'
    && started.data.lives === 4 && !!started.data.startedAt);
  const dWrong = [dsol[0].words[0], dsol[0].words[1], dsol[0].words[2], dsol[1].words[0]];
  const w1 = await http('POST', '/api/daily/today/guess', { ...g1, words: dWrong });
  const w2 = await http('POST', '/api/daily/today/guess', { ...g1, words: dWrong });
  check('daily wrong guess costs a life, one away is reported, repeats are free',
    w1.data.result === 'incorrect' && w1.data.lives === 3 && w1.data.oneAway === true
      && w2.data.result === 'rejected' && w2.data.reason === 'already_guessed' && w2.data.lives === 3);
  let last = null;
  for (const g of dsol) last = await http('POST', '/api/daily/today/guess', { ...g1, words: g.words });
  check('daily run solved and scored by the server', last.data.done === true && last.data.final && last.data.final.solved === true
    && typeof last.data.final.completionTime === 'number' && last.data.final.rank === 1 && last.data.final.solution.length === 4,
    last.data.final ? `time=${last.data.final.completionTime}s rank=${last.data.final.rank}` : JSON.stringify(last.data));
  const replay = await http('POST', '/api/daily/today/start', g1);
  const moreGuess = await http('POST', '/api/daily/today/guess', { ...g1, words: dsol[0].words });
  check('once per day: a finished run cannot be replayed', replay.data.status === 'done' && moreGuess.status === 409);
  const g2 = { guestId: 'verify-daily-guest-2' };
  await http('POST', '/api/daily/today/start', g2);
  const g2lives = [];
  for (let i = 0; i < 4; i++) {
    const r = await http('POST', '/api/daily/today/guess', { ...g2, words: [dsol[0].words[i], dsol[1].words[i], dsol[2].words[i], dsol[3].words[i]] });
    g2lives.push(r.data.lives);
    last = r;
  }
  const g2more = await http('POST', '/api/daily/today/guess', { ...g2, words: dsol[0].words });
  check('daily lives stop at 0 and end the run', g2lives.join() === '3,2,1,0' && last.data.done && last.data.final.solved === false
    && g2more.status === 409, g2lives.join());
  const selfReport = await http('POST', '/api/daily/today/submit', { guestId: 'verify-daily-guest-3', completionTime: 1, solved: true, categoriesFound: 4 });
  check('self-reported daily results are refused', selfReport.status === 410);
  const lb = await http('GET', '/api/daily/today/leaderboard?limit=200', null, { 'x-guest-id': g1.guestId });
  check('GET /api/daily/today/leaderboard ranks both runs without guest ids', lb.status === 200 && lb.data.leaderboard.length === 2
    && lb.data.leaderboard[0].isMe === true && lb.data.me && lb.data.me.betterThan === 100
    && !JSON.stringify(lb.data).includes('guestId'));

  // ---------- 7. auth (email stubbed locally) ----------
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
    const u = await client('U', login.data.token).ready;
    const joinGuest = await u.ask('join_room', { roomId: guestRoom.roomId }, ['room_joined', 'game_error']);
    const ranked = (await u.ask('create_room', { isPublic: false, isRated: true }, ['room_created'])).payload;
    const guestJoinRated = await p.ask('join_room', { roomId: ranked.roomId }, ['room_joined', 'game_error']);
    check('registered players can host rated rooms; guests cannot join them',
      joinGuest.event === 'room_joined' && ranked.game.isRated === true
        && guestJoinRated.event === 'game_error' && guestJoinRated.payload.code === 'REGISTERED_ONLY');
  }
  const ulb = await http('GET', '/api/users/leaderboard');
  check('GET /api/users/leaderboard', ulb.status === 200 && Array.isArray(ulb.data), `${ulb.data.length} users`);
  check('server logged no handler errors', !/Error in [a-z_]+:/.test(server.output),
    (server.output.match(/Error in [a-z_]+:.*/g) || []).slice(0, 2).join(' | '));
}

main()
  .catch((e) => { check('verify script crashed', false, e.stack); })
  .finally(async () => {
    for (const s of sockets) s.disconnect();
    for (const c of children) if (c.exitCode === null) c.kill('SIGTERM');
    await sleep(1500);
    for (const c of children) if (c.exitCode === null) c.kill('SIGKILL');
    const failed = checks.filter((c) => !c.ok).length;
    console.log(`\nverify: ${checks.length - failed}/${checks.length} checks passed`);
    process.exit(failed ? 1 : 0);
  });
