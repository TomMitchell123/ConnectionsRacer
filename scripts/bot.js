#!/usr/bin/env node
/*
 * ConnectionsRacer guest bot(s). Local dev tool; speaks the exact socket protocol documented in DEV.md.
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
 *   --no-solution       ignore the solution the server sends in game_start and guess randomly
 *   --wait-players N    (creator only) don't ready up until the room has N players
 *                       (default: --count when creating with count > 1, else 2 so a human can join)
 *   --private           create a private room (create_room { isPublic: false })
 *   --stay              stay connected after the game ends (default: disconnect and exit)
 *   --timeout SEC       give up after this many seconds (default 600)
 *   --quiet             only print key lines
 *   --ready-jitter MS   random stagger before toggling ready (default 700; 0 = ready instantly, which
 *                       reproduces the server's toggle_ready race; the bot's watchdog then recovers)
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
const READY_JITTER = Math.max(0, parseInt(opt('ready-jitter', '700'), 10) || 0);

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

// ---------- one bot ----------
function runBot(index, { create, roomCode, onRoomCode }) {
  // Server displays guests as `Guest_${guestId.substring(0, 6)}`, so lead with a recognizable prefix.
  const guestId = `bot${String(index).padStart(2, '0')}${rand()}`;
  const name = `Guest_${guestId.substring(0, 6)}`;
  const say = (...a) => console.log(`[${name}]`, ...a);
  const dbg = (...a) => { if (!QUIET) say(...a); };

  return new Promise((resolve) => {
    const socket = io(SERVER, { transports: ['websocket'], path: '/socket.io/', reconnection: false });
    const state = {
      roomId: roomCode || null,
      ready: false,
      playing: false,
      puzzleGen: 0,
      lives: 4,
      found: [], // category indices this bot found
      completedEvents: [],
      done: false,
      startedAt: 0,
      submissions: 0,
    };
    let pending = null; // resolver for the current submission's result

    const finish = (ok, extra = {}) => {
      if (state.done) return;
      state.done = true;
      const result = {
        bot: name, guestId, roomId: state.roomId, ok,
        found: state.found.length, livesLeft: state.lives, submissions: state.submissions, ...extra,
      };
      console.log(`RESULT ${JSON.stringify(result)}`);
      if (!STAY) setTimeout(() => socket.disconnect(), 200);
      resolve(result);
    };
    const timer = setTimeout(() => finish(false, { error: 'timeout' }), TIMEOUT);

    socket.on('connect', () => {
      dbg('connected', socket.id, '-> authenticate');
      socket.emit('authenticate', { isGuest: true, guestId });
    });
    socket.on('connect_error', (e) => { say('connect_error', e.message); clearTimeout(timer); finish(false, { error: e.message }); });
    socket.on('auth_error', (e) => say('auth_error', e));

    socket.on('authenticated', (data) => {
      dbg('authenticated', JSON.stringify(data));
      if (create) {
        socket.emit('create_room', { isPublic: !PRIVATE, isRated: false });
      } else {
        socket.emit('join_room', { roomId: state.roomId });
      }
    });

    const maybeReady = async (game) => {
      if (state.ready || state.playing || !game || game.status !== 'waiting') return;
      const me = (game.players || []).find((p) => p.guestId === guestId);
      if (!me) return;
      if (me.status === 'ready') { state.ready = true; return; }
      if (create && WAIT_PLAYERS && game.players.length < WAIT_PLAYERS) {
        dbg(`waiting for ${WAIT_PLAYERS} players (have ${game.players.length})`);
        return;
      }
      state.ready = true;
      // Stagger like a human; simultaneous toggles can race server-side (see DEV.md Known issues).
      if (READY_JITTER) await sleep(300 + Math.floor(Math.random() * READY_JITTER) + index * 250);
      dbg('toggle_ready');
      socket.emit('toggle_ready', { roomId: state.roomId });
      scheduleReadyWatchdog();
    };

    // Server-side toggle_ready is read-modify-write with no lock: if two players ready up within a few ms,
    // each handler sees the other as not-ready, both save, and the countdown never starts (see DEV.md
    // Known issues). Detect "everyone ready but still waiting" via get_game_state and re-toggle.
    let watchdogRetries = 0;
    const scheduleReadyWatchdog = () => {
      setTimeout(() => {
        if (state.done || state.playing || state.countdown) return;
        socket.once('game_state', async (data) => {
          const g = data && data.game;
          if (!g || state.playing || state.countdown || g.status !== 'waiting') return scheduleReadyWatchdog();
          const allReady = g.players.length >= 2 && g.players.every((p) => p.status === 'ready');
          if (allReady && watchdogRetries < 5) {
            watchdogRetries += 1;
            say('everyone is ready but no countdown started (toggle_ready race); re-toggling ready');
            socket.emit('toggle_ready', { roomId: state.roomId }); // -> not-ready
            await sleep(400);
            socket.emit('toggle_ready', { roomId: state.roomId }); // -> ready; this handler sees all ready
          }
          scheduleReadyWatchdog();
        });
        socket.emit('get_game_state', { roomId: state.roomId });
      }, 2500 + Math.floor(Math.random() * 2500));
    };

    socket.on('room_created', (data) => {
      state.roomId = data.roomId;
      say(`created ${data.game.isPrivate ? 'private' : 'public'} room`);
      console.log(`ROOM_CODE=${data.roomId}`);
      if (onRoomCode) onRoomCode(data.roomId);
      maybeReady(data.game);
    });
    socket.on('room_joined', (data) => {
      state.roomId = data.roomId;
      say(`joined room ${data.roomId} (${data.game.players.length} players)`);
      maybeReady(data.game);
    });
    socket.on('player_joined', (data) => {
      dbg(`player_joined ${data.playerId} (${data.game.players.length} players)`);
      maybeReady(data.game);
    });
    socket.on('player_left', (data) => dbg(`player_left ${data.playerId}`));
    socket.on('game_update', (data) => {
      const g = data.game;
      dbg('game_update', g.players.map((p) => `${p.username}:${p.status}`).join(' '));
      maybeReady(g);
    });
    socket.on('game_error', (e) => {
      say('game_error:', e.message);
      if (pending) { const p = pending; pending = null; p({ type: 'error', message: e.message }); }
      if (!state.playing && /not found|full|already started|Could not join/i.test(e.message)) {
        clearTimeout(timer);
        finish(false, { error: e.message });
      }
    });
    socket.on('game_countdown', (d) => { state.countdown = true; dbg('countdown', d.count ?? d.countdown); });

    socket.on('game_start', (data) => {
      state.puzzleGen += 1;
      if (state.puzzleGen > 1) say('WARNING: received a second game_start (duplicate countdown); restarting with the new puzzle');
      state.playing = true;
      state.startedAt = Date.now();
      state.found = [];
      state.lives = 4;
      say(`game_start: ${data.puzzle.words.length} words, solution ${data.puzzle.connections ? 'present' : 'absent'}`);
      play(data.puzzle, state.puzzleGen).catch((e) => say('play error', e));
    });

    socket.on('connection_correct', (d) => {
      dbg(`correct: ${d.categoryName} [${d.words.join(', ')}]`);
      if (pending) { const p = pending; pending = null; p({ type: 'correct', ...d }); }
    });
    socket.on('connection_incorrect', (d) => {
      dbg(`incorrect${d.oneAway ? ' (one away)' : ''}: ${d.message}`);
      if (pending) { const p = pending; pending = null; p({ type: 'incorrect', ...d }); }
    });
    socket.on('player_lives', (d) => { if (d.playerId === guestId) state.lives = d.lives; });
    socket.on('player_out', (d) => say('player_out:', d.message));
    socket.on('player_progress', (d) => dbg(`progress ${d.playerId}: ${d.progress}%`));
    socket.on('category_completed', (d) => { if (d.playerId !== guestId) dbg(`${d.playerId} found ${d.categoryName}`); });
    socket.on('player_completed', (d) => say(`player_completed ${d.username} score=${d.score}`));
    socket.on('game_completed', (d) => {
      state.completedEvents.push(d);
      dbg('game_completed', Object.keys(d).join(','));
      // The server emits game_completed several times with different payloads (see DEV.md);
      // wait briefly so we capture the final {roomId,isRated,players} one, then finish.
      if (state.completedEvents.length === 1) {
        setTimeout(() => {
          clearTimeout(timer);
          const final = [...state.completedEvents].reverse().find((e) => Array.isArray(e.players)) || {};
          finish(true, {
            completedEvents: state.completedEvents.length,
            standings: (final.players || []).map((p) => ({
              username: p.username, categories: (p.completedCategories || []).length, lives: p.lives,
            })),
          });
        }, 1500);
      }
    });

    const submit = (words) => new Promise((resolve) => {
      pending = resolve;
      state.submissions += 1;
      socket.emit('submit_connection', {
        roomId: state.roomId,
        words,
        submissionTime: (Date.now() - state.startedAt) / 1000,
      });
      setTimeout(() => { if (pending === resolve) { pending = null; resolve({ type: 'timeout' }); } }, 10000);
    });

    async function play(puzzle, gen) {
      const groups = (puzzle.connections || []).map((idxs) => idxs.map((i) => puzzle.words[i]));
      const knowsSolution = USE_SOLUTION && groups.length === 4;
      const foundWords = []; // words in groups this bot has found (from connection_correct)
      const remaining = () => puzzle.words.filter((w) => !foundWords.includes(w));

      const wrongGuess = () => {
        const unsolved = [0, 1, 2, 3].filter((ci) => !state.found.includes(ci));
        if (knowsSolution && unsolved.length >= 2 && Math.random() < 0.5) {
          const [a, b] = shuffle(unsolved);
          return [...shuffle(groups[a]).slice(0, 3), shuffle(groups[b])[0]]; // "one away"
        }
        for (let tries = 0; tries < 50; tries++) {
          const g = shuffle(remaining()).slice(0, 4);
          if (!groups.some((grp) => sameSet(grp, g))) return g;
        }
        return null;
      };

      // Plan: correct groups in random order, with MISTAKES wrong guesses sprinkled before the last group.
      let plan = [];
      if (knowsSolution) {
        plan = shuffle([0, 1, 2, 3]).map((ci) => ({ kind: 'correct', ci }));
        // Insert before some existing step (never after the last one), so the final step is always a
        // correct guess and a wrong guess is always constructible (>= 2 unsolved groups remain).
        for (let m = 0; m < MISTAKES; m++) {
          plan.splice(Math.floor(Math.random() * plan.length), 0, { kind: 'wrong' });
        }
      }

      await sleep(jitter(DELAY));
      while (!state.done && state.puzzleGen === gen && state.lives > 0 && state.found.length < 4) {
        let words;
        let step = null;
        if (knowsSolution) {
          step = plan.shift();
          if (!step) break;
          if (step.kind === 'wrong') {
            words = wrongGuess();
            if (!words) continue;
          } else {
            words = groups[step.ci];
          }
        } else {
          const rem = remaining();
          if (rem.length < 4) break;
          words = shuffle(rem).slice(0, 4);
        }
        dbg(`submit [${words.join(', ')}]`);
        const res = await submit(words);
        if (state.puzzleGen !== gen) return;
        if (res.type === 'correct') {
          if (!state.found.includes(res.categoryIndex)) state.found.push(res.categoryIndex);
          foundWords.push(...res.words);
        } else if (res.type === 'incorrect') {
          state.lives = Math.max(0, state.lives - 1);
        } else if (step && step.kind === 'correct') {
          // game_error / timeout (e.g. the server's VersionError under concurrent submits, see DEV.md):
          // a human would just press Submit again, so retry this group next.
          state.retries = (state.retries || 0) + 1;
          if (state.retries <= 10) plan.unshift(step);
        }
        if (state.found.length < 4 && state.lives > 0) await sleep(jitter(DELAY));
      }
      say(`finished playing: ${state.found.length}/4 groups, ${state.lives} lives left; waiting for game_completed`);
    }

  });
}

// ---------- main ----------
(async () => {
  console.log(`bot: server=${SERVER} count=${COUNT} delay=${DELAY}ms mistakes=${MISTAKES} solution=${USE_SOLUTION ? 'use' : 'ignore'}${ROOM ? ` room=${ROOM}` : ''}`);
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
