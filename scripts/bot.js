#!/usr/bin/env node
/*
 * ConnectionsRacer guest bot(s). Local dev tool; speaks the socket protocol documented in DEV.md.
 *
 *   node scripts/bot.js                       # 1 bot creates a public room, prints ROOM_CODE, waits for a 2nd player
 *   node scripts/bot.js --count 3             # bot 1 creates, bots 2..3 join, all ready up, game plays out
 *   node scripts/bot.js --room ABC123         # join an existing room (e.g. one you created in the browser)
 *   node scripts/bot.js --room ABC123 --count 2 --delay 4000 --mistakes 1
 *
 * Options:
 *   --server URL        socket server (default http://localhost:5001, or $SERVER_URL)
 *   --room CODE         join this room instead of creating one
 *   --count N           number of bots to run in this process (default 1)
 *   --delay MS          average think time between guesses (default 1500; each wait is jittered 0.5x..1.5x)
 *   --mistakes N        deliberate wrong guesses per bot per game (default 0; 4+ means the bot runs out of lives)
 *   --no-solution       guess randomly instead of asking the local server for the answer
 *   --wait-players N    (creator only) don't ready up until the room has N players
 *                       (default: --count when creating with count > 1, else 2 so a human can join)
 *   --private           create a private room (create_room { isPublic: false })
 *   --stay              stay connected after the game ends (default: disconnect and exit)
 *   --timeout SEC       give up after this many seconds (default 600)
 *   --quiet             only print key lines
 *   --ready-jitter MS   random stagger before readying (default 700; 0 = all bots ready at once)
 *
 * The server never sends the solution to clients. Bots that play correctly fetch it from the dev-only
 * route GET /__dev/solution/:roomId, which only scripts/server-local.js registers. Against any other
 * server use --no-solution.
 *
 * Machine-readable lines (for scripts): "ROOM_CODE=<code>" and "RESULT <json>" per bot.
 * Exit code 0 when every bot saw the game complete, 1 otherwise.
 */
const path = require('path');

let io;
try {
  ({ io } = require('socket.io-client'));
} catch (e) {
  // Fall back to the client's copy if the root dev deps are not installed.
  ({ io } = require(require.resolve('socket.io-client', { paths: [path.join(__dirname, '..', 'client')] })));
}

// ---------- args ----------
const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  if (i === -1) return def;
  const v = argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};
const flag = (name) => argv.includes(`--${name}`);
if (flag('help') || flag('h')) {
  console.log(require('fs').readFileSync(__filename, 'utf8').split('*/')[0]);
  process.exit(0);
}

const SERVER = opt('server', process.env.SERVER_URL || 'http://localhost:5001');
const ROOM = opt('room', null);
const COUNT = Math.max(1, parseInt(opt('count', '1'), 10) || 1);
const DELAY = Math.max(0, parseInt(opt('delay', '1500'), 10) || 0);
const MISTAKES = Math.max(0, parseInt(opt('mistakes', '0'), 10) || 0);
const USE_SOLUTION = !flag('no-solution');
const WAIT_PLAYERS = parseInt(opt('wait-players', ROOM ? '0' : String(COUNT > 1 ? COUNT : 2)), 10) || 0;
const PRIVATE = flag('private');
const STAY = flag('stay');
const TIMEOUT = (parseInt(opt('timeout', '600'), 10) || 600) * 1000;
const QUIET = flag('quiet');
const READY_JITTER = Math.max(0, parseInt(String(opt('ready-jitter', '700')), 10) || 0);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (ms) => Math.round(ms * (0.5 + Math.random()));
const shuffle = (a) => {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
};
const sameSet = (a, b) => a.length === b.length && a.every((w) => b.includes(w));
const rand = () => Math.random().toString(36).slice(2, 10);

async function fetchSolution(roomId) {
  try {
    const res = await fetch(`${SERVER}/__dev/solution/${roomId}`);
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data.groups) && data.groups.length === 4 ? data.groups : null;
  } catch (_) {
    return null;
  }
}

// ---------- one bot ----------
function runBot(index, { create, roomCode, onRoomCode }) {
  const guestId = `bot${String(index).padStart(2, '0')}${rand()}`;
  let name = `bot${index}`;
  const say = (...a) => console.log(`[${name}]`, ...a);
  const dbg = (...a) => { if (!QUIET) say(...a); };

  return new Promise((resolve) => {
    const socket = io(SERVER, { transports: ['websocket'], path: '/socket.io/', reconnection: false });
    const state = {
      roomId: roomCode || null,
      you: null,
      ready: false,
      playing: false,
      gameStarts: 0,
      countdowns: [],
      lives: 4,
      found: [],
      completedEvents: [],
      errors: [],
      rejected: [],
      leaks: [],
      done: false,
      submissions: 0,
      solutionNames: [],
    };
    let pending = null; // resolver for the current submission's reply

    const finish = (ok, extra = {}) => {
      if (state.done) return;
      state.done = true;
      const result = {
        bot: name, roomId: state.roomId, ok, playerId: state.you,
        found: state.found.length, livesLeft: state.lives, submissions: state.submissions,
        gameStarts: state.gameStarts, countdowns: state.countdowns.length,
        completedEvents: state.completedEvents.length, errors: state.errors, rejected: state.rejected,
        leaks: state.leaks, ...extra,
      };
      console.log(`RESULT ${JSON.stringify(result)}`);
      if (!STAY) setTimeout(() => socket.disconnect(), 200);
      resolve(result);
    };
    const timer = setTimeout(() => finish(false, { error: 'timeout' }), TIMEOUT);

    // Leak check: before game_completed, no payload may carry solution fields, and no payload other
    // than my own connection_correct may carry a category name.
    socket.onAny((event, payload) => {
      if (event === 'game_completed') return;
      const text = JSON.stringify(payload || {});
      if (/"(connections|categories|solution)"\s*:/.test(text)) state.leaks.push(`${event}: solution field`);
      if (event !== 'connection_correct') {
        for (const n of state.solutionNames) {
          if (text.includes(JSON.stringify(n))) state.leaks.push(`${event}: category name "${n}"`);
        }
      }
    });

    socket.on('connect', () => {
      dbg('connected -> authenticate');
      socket.emit('authenticate', { isGuest: true, guestId });
    });
    socket.on('connect_error', (e) => { say('connect_error', e.message); clearTimeout(timer); finish(false, { error: e.message }); });
    socket.on('auth_error', (e) => say('auth_error', e));

    socket.on('authenticated', (data) => {
      if (data.username) name = data.username;
      dbg('authenticated');
      if (create) socket.emit('create_room', { isPublic: !PRIVATE, isRated: false });
      else socket.emit('join_room', { roomId: state.roomId });
    });

    const maybeReady = async (game) => {
      if (state.ready || state.playing || !game || game.status !== 'waiting' || !state.you) return;
      const me = (game.players || []).find((p) => p.playerId === state.you);
      if (!me) return;
      if (me.status === 'ready') { state.ready = true; return; }
      if (create && WAIT_PLAYERS && game.players.length < WAIT_PLAYERS) {
        dbg(`waiting for ${WAIT_PLAYERS} players (have ${game.players.length})`);
        return;
      }
      state.ready = true;
      if (READY_JITTER) await sleep(300 + Math.floor(Math.random() * READY_JITTER) + index * 250);
      dbg('ready');
      socket.emit('toggle_ready', { roomId: state.roomId, ready: true });
    };

    const onJoined = (data, verb) => {
      state.roomId = data.roomId;
      state.you = data.you;
      say(`${verb} ${data.game.isPrivate ? 'private' : 'public'} room ${data.roomId} (${data.game.players.length} players)`);
      if (verb === 'created') {
        console.log(`ROOM_CODE=${data.roomId}`);
        if (onRoomCode) onRoomCode(data.roomId);
      }
      maybeReady(data.game);
    };
    socket.on('room_created', (d) => onJoined(d, 'created'));
    socket.on('room_joined', (d) => onJoined(d, 'joined'));
    socket.on('player_joined', (d) => { dbg(`player_joined (${d.game.players.length} players)`); maybeReady(d.game); });
    socket.on('player_left', (d) => dbg(`player_left ${d.playerId}`));
    socket.on('game_update', (d) => {
      dbg('game_update', d.game.status, d.game.players.map((p) => `${p.username}:${p.status}`).join(' '));
      maybeReady(d.game);
    });
    socket.on('countdown_cancelled', () => { dbg('countdown cancelled'); state.ready = false; });
    socket.on('game_error', (e) => {
      say('game_error:', e.message);
      state.errors.push(e.message);
      if (pending) { const p = pending; pending = null; p({ type: 'error', message: e.message }); }
      if (!state.playing && /not found|full|already started|registered/i.test(e.message)) {
        clearTimeout(timer);
        finish(false, { error: e.message });
      }
    });
    socket.on('game_countdown', (d) => { state.countdowns.push(d.count); dbg('countdown', d.count); });

    socket.on('game_start', async (data) => {
      state.gameStarts += 1;
      if (state.gameStarts > 1) say('WARNING: received a second game_start');
      state.playing = true;
      state.found = [];
      state.lives = 4;
      const groups = USE_SOLUTION ? await fetchSolution(data.roomId) : null;
      state.solutionNames = groups ? groups.map((g) => g.name).filter((n) => !data.puzzle.words.includes(n)) : [];
      say(`game_start: ${data.puzzle.words.length} words, ${groups ? 'playing from the dev solution' : 'guessing'}`);
      play(data.puzzle.words, groups ? groups.map((g) => g.words) : null).catch((e) => say('play error', e));
    });

    socket.on('connection_correct', (d) => {
      dbg(`correct: ${d.categoryName} [${d.words.join(', ')}]`);
      if (pending) { const p = pending; pending = null; p({ type: 'correct', ...d }); }
    });
    socket.on('connection_incorrect', (d) => {
      dbg(`incorrect${d.oneAway ? ' (one away)' : ''}, ${d.lives} lives left`);
      state.lives = d.lives;
      if (pending) { const p = pending; pending = null; p({ type: 'incorrect', ...d }); }
    });
    socket.on('connection_rejected', (d) => {
      dbg(`rejected: ${d.reason}`);
      state.rejected.push(d.reason);
      if (pending) { const p = pending; pending = null; p({ type: 'rejected', ...d }); }
    });
    socket.on('player_out', (d) => { if (d.playerId === state.you) say('out of lives'); });
    socket.on('player_progress', (d) => dbg(`progress ${d.playerId}: ${d.foundCount}/4`));
    socket.on('player_completed', (d) => say(`player_completed ${d.username} in ${d.timeTaken}s`));
    socket.on('game_completed', (d) => {
      state.completedEvents.push(d);
      dbg('game_completed');
      if (state.completedEvents.length === 1) {
        // Linger briefly so a (wrong) duplicate game_completed would be counted.
        setTimeout(() => {
          clearTimeout(timer);
          finish(true, {
            standings: (d.players || []).map((p) => ({
              place: p.place, username: p.username, found: p.foundCount, lives: p.lives, timeTaken: p.timeTaken,
            })),
          });
        }, 800);
      }
    });

    let seq = 0;
    const submit = (words) => new Promise((resolve) => {
      pending = resolve;
      state.submissions += 1;
      seq += 1;
      socket.emit('submit_connection', { roomId: state.roomId, words, seq });
      setTimeout(() => { if (pending === resolve) { pending = null; resolve({ type: 'timeout' }); } }, 10000);
    });

    async function play(words, groups) {
      const knowsSolution = !!groups;
      const foundWords = [];
      const guessed = [];
      const remaining = () => words.filter((w) => !foundWords.includes(w));
      const foundIdx = [];

      const wrongGuess = () => {
        const unsolved = [0, 1, 2, 3].filter((gi) => !foundIdx.includes(gi));
        for (let tries = 0; tries < 60; tries++) {
          let g;
          if (knowsSolution && unsolved.length >= 2 && Math.random() < 0.5) {
            const [a, b] = shuffle(unsolved);
            g = [...shuffle(groups[a]).slice(0, 3), shuffle(groups[b])[0]]; // "one away"
          } else {
            g = shuffle(remaining()).slice(0, 4);
          }
          if (g.length === 4 && !(groups || []).some((grp) => sameSet(grp, g)) && !guessed.some((x) => sameSet(x, g))) return g;
        }
        return null;
      };

      // Plan: correct groups in random order, with MISTAKES wrong guesses before the last group.
      let plan = [];
      if (knowsSolution) {
        plan = shuffle([0, 1, 2, 3]).map((gi) => ({ kind: 'correct', gi }));
        for (let m = 0; m < MISTAKES; m++) plan.splice(Math.floor(Math.random() * plan.length), 0, { kind: 'wrong' });
      }

      await sleep(jitter(DELAY));
      while (!state.done && state.lives > 0 && state.found.length < 4) {
        let guess;
        let step = null;
        if (knowsSolution) {
          step = plan.shift();
          if (!step) break;
          guess = step.kind === 'wrong' ? wrongGuess() : groups[step.gi];
          if (!guess) continue;
        } else {
          guess = wrongGuess();
          if (!guess) break;
        }
        guessed.push(guess);
        dbg(`submit [${guess.join(', ')}]`);
        const res = await submit(guess);
        if (res.type === 'correct') {
          state.found.push(res.categoryIndex);
          foundWords.push(...res.words);
          if (knowsSolution) foundIdx.push(groups.findIndex((g) => sameSet(g, res.words)));
        }
        if (state.found.length < 4 && state.lives > 0) await sleep(jitter(DELAY));
      }
      say(`finished playing: ${state.found.length}/4 groups, ${state.lives} lives left; waiting for game_completed`);
    }
  });
}

// ---------- main ----------
(async () => {
  console.log(`bot: server=${SERVER} count=${COUNT} delay=${DELAY}ms mistakes=${MISTAKES} solution=${USE_SOLUTION ? 'dev route' : 'none'}${ROOM ? ` room=${ROOM}` : ''}`);
  const runs = [];
  if (ROOM) {
    for (let i = 1; i <= COUNT; i++) runs.push(runBot(i, { create: false, roomCode: String(ROOM).toUpperCase() }));
  } else {
    let gotCode;
    const codeP = new Promise((r) => { gotCode = r; });
    runs.push(runBot(1, { create: true, onRoomCode: gotCode }));
    if (COUNT > 1) {
      const code = await Promise.race([codeP, sleep(15000).then(() => null)]);
      if (!code) { console.error('bot: no room code received'); process.exit(1); }
      for (let i = 2; i <= COUNT; i++) {
        await sleep(200);
        runs.push(runBot(i, { create: false, roomCode: code }));
      }
    }
  }
  const results = await Promise.all(runs);
  const ok = results.every((r) => r.ok);
  if (!STAY) setTimeout(() => process.exit(ok ? 0 : 1), 400);
})();
