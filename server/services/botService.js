// Practice bots.
//
// Bots are ordinary guest players (Guest_xxxxxx names) that connect to this server over localhost and
// use the same socket events as a browser, so every server rule (lives, validation, unrated guest games)
// applies to them unchanged. The aim is that they play like people:
// - one open public lobby stays on the board, so a visitor always has someone to race;
// - bots join a public, unrated lobby where a player has waited a while with nobody else;
// - bots also fill each other's lobbies and race each other (at most BOT_MATCHES such races at once), so the
//   board looks alive; a real player can still join any of those lobbies before they start;
// - they ready up after a human-looking pause, and a room of bots waits a while before starting;
// - they race with a skill level: think times drawn from a skewed distribution (mostly steady, now and then a
//   long stall), more time on harder groups, believable wrong guesses (one or two words swapped in from another
//   group), a pause after a mistake, a quick last group. They keep that pace to the end, even after every real
//   player has finished: no speed-ups, no perfect play;
// - after a race they sometimes start or accept a rematch, otherwise they drift off at different times.
//
// Bots read the answers from the database, the same way the server checks guesses. The skill model decides how
// fast and how accurately they "find" them. Disabled with BOTS=0.
const crypto = require('crypto');
const { io: connect } = require('socket.io-client');
const Game = require('../models/Game');
const { BOT_KEY } = require('../utils/botKey');
const { groupWords, levelOf } = require('../utils/gameGenerator');

const num = (name, def) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : def;
};

// median: typical seconds to find a yellow group; spread: how much that varies from guess to guess.
// mistake: chance a guess is wrong. order: how strongly the bot goes for easy (yellow) groups first.
// blind: chance per race of a blind spot, one hard group the bot just does not see; guesses at it are wrong
// most of the time (blindMistake), which is how people run out of lives. Rough out-of-lives rates this gives:
// rookie ~39%, casual ~25%, sharp ~12%, expert ~3% (about 1 race in 5 overall).
const SKILLS = {
  rookie: { median: 42, spread: 0.45, mistake: 0.30, order: 2.2, blind: 0.7, blindMistake: 0.82, weight: 2 },
  casual: { median: 30, spread: 0.42, mistake: 0.20, order: 1.6, blind: 0.5, blindMistake: 0.78, weight: 4 },
  sharp: { median: 20, spread: 0.38, mistake: 0.12, order: 1.1, blind: 0.32, blindMistake: 0.7, weight: 3 },
  expert: { median: 13, spread: 0.32, mistake: 0.06, order: 0.6, blind: 0.15, blindMistake: 0.6, weight: 1 },
};

// The group a bot is blind to: usually the hardest (purple), sometimes blue.
const pickBlind = (groups) => {
  const byLevel = [...groups].sort((a, b) => b.level - a.level);
  return Math.random() < 0.7 ? byLevel[0].ci : byLevel[1].ci;
};

// Chance that one guess at `target` is wrong, given how the race is going.
const mistakeChance = (sk, target, race) => {
  let p = sk.mistake * (1 + 0.15 * target.level);
  // While the blind group is still on the board its words get mixed into everything, worst on the group itself.
  if (race.blind != null && !race.found.has(race.blind)) {
    p = Math.max(p, race.blind === target.ci ? sk.blindMistake : sk.blindMistake * 0.55);
  }
  // Rattled after a couple of misses, people rush and miss more.
  if (race.misses >= 2) p = Math.min(0.9, p * 1.25);
  return p;
};

const pickSkill = () => {
  const names = Object.keys(SKILLS);
  let r = Math.random() * names.reduce((s, n) => s + SKILLS[n].weight, 0);
  for (const n of names) { r -= SKILLS[n].weight; if (r < 0) return n; }
  return 'casual';
};

const rand = (a, b) => a + Math.random() * (b - a);
const gauss = () => {
  let u = 0;
  while (u === 0) u = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random());
};
// Skewed toward the median with a long tail, like real think times.
const lognormal = (median, spread) => median * Math.exp(spread * gauss());
const shuffle = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};
const sameSet = (a, b) => a.length === b.length && a.every((w) => b.includes(w));

class Bot {
  constructor(manager) {
    this.manager = manager;
    this.skill = pickSkill();
    this.guestId = `bot_${crypto.randomBytes(12).toString('hex')}`;
    this.roomId = null;
    this.playerId = null;
    this.view = null;           // latest gameView
    this.timers = new Set();
    this.readyTimer = null;
    this.leaveTimer = null;
    this.race = null;           // state while racing
    this.retired = false;
    this.hosting = false;
  }

  get speed() { return this.manager.speed; }

  later(ms, fn) {
    const t = setTimeout(() => { this.timers.delete(t); if (!this.retired) fn(); }, ms);
    this.timers.add(t);
    return t;
  }

  cancel(t) { if (t) { clearTimeout(t); this.timers.delete(t); } }

  start(action) {
    const s = connect(this.manager.url, { transports: ['websocket'], reconnection: false });
    this.socket = s;
    s.on('connect', () => s.emit('authenticate', { isGuest: true, guestId: this.guestId, botKey: BOT_KEY }));
    s.on('authenticated', () => {
      if (action.create) { this.hosting = true; s.emit('create_room', { isPublic: true }); }
      else s.emit('join_room', { roomId: action.join });
    });
    s.on('auth_error', () => this.retire());
    s.on('connect_error', () => this.retire());
    s.on('disconnect', () => this.retire());

    const onState = (st) => {
      if (this.playerId && this.playerId !== st.you) this.manager.botPlayerIds.delete(this.playerId);
      this.cancel(this.readyTimer); this.readyTimer = null;
      this.cancel(this.leaveTimer); this.leaveTimer = null;
      this.roomId = st.roomId;
      this.playerId = st.you;
      this.view = st.game;
      this.race = null;
      this.manager.botPlayerIds.add(st.you);
      this.hosting = !!(st.game.players.find((p) => p.playerId === st.you) || {}).isHost;
      this.react();
    };
    s.on('room_created', onState);
    s.on('room_joined', onState);
    const onView = (d) => { if (d && d.game && d.game.roomId === this.roomId) { this.view = d.game; this.react(); } };
    ['game_update', 'player_joined', 'player_left', 'player_rejoined'].forEach((ev) => s.on(ev, onView));
    s.on('countdown_cancelled', () => this.react());
    s.on('game_error', (e) => {
      // A failed join (room filled up, started, closed) just ends this bot.
      if (!this.playerId || ['NOT_FOUND', 'STARTED', 'FULL', 'REGISTERED_ONLY'].includes(e && e.code)) this.retire();
    });

    s.on('game_start', (d) => this.beginRace(d).catch(() => this.retire()));
    s.on('connection_correct', (d) => this.onResult(d, true));
    s.on('connection_incorrect', (d) => this.onResult(d, false));
    s.on('connection_rejected', (d) => this.onResult(d, false, true));
    s.on('player_completed', (d) => { if (d.playerId === this.playerId) this.stopRace(); });
    s.on('player_out', (d) => { if (d.playerId === this.playerId) this.stopRace(); });
    s.on('game_completed', () => this.afterRace());
    s.on('rematch_created', () => this.onRematch());
  }

  humans() {
    return (this.view ? this.view.players : []).filter((p) => !this.manager.botPlayerIds.has(p.playerId));
  }

  me() {
    return this.view && this.view.players.find((p) => p.playerId === this.playerId);
  }

  setReady(ready) {
    const me = this.me();
    if (me && (me.status === 'ready') !== ready) this.socket.emit('toggle_ready', { roomId: this.roomId, ready });
  }

  // Lobby behaviour.
  //   a real player is here     -> ready after a short, human-looking pause
  //   only bots (two or more)   -> ready after a longer wait, if a bot race is allowed right now
  //   alone in someone's room   -> leave
  react() {
    if (this.retired || !this.view || !this.me()) return;
    const status = this.view.status;
    if (status !== 'waiting' && status !== 'starting') return;
    const humans = this.humans().filter((p) => p.connected !== false).length;
    const bots = this.view.players.length - this.humans().length;
    const me = this.me();

    if (humans > 0) {
      this.cancel(this.leaveTimer); this.leaveTimer = null;
      if (this.readyTimer && this.readyTimer.mode !== 'human') { this.cancel(this.readyTimer); this.readyTimer = null; }
      if (me.status !== 'ready' && !this.readyTimer) {
        this.readyTimer = this.later(Math.min(20000, lognormal(4500, 0.5)) * this.speed, () => {
          this.readyTimer = null;
          if (this.humans().length > 0) this.setReady(true);
        });
        this.readyTimer.mode = 'human';
      }
      return;
    }

    if (bots >= 2 && this.manager.botRaceAllowed(this.roomId)) {
      this.cancel(this.leaveTimer); this.leaveTimer = null;
      if (this.readyTimer && this.readyTimer.mode !== 'bots') { this.cancel(this.readyTimer); this.readyTimer = null; }
      if (me.status !== 'ready' && !this.readyTimer) {
        this.readyTimer = this.later(rand(15000, 60000) * this.speed, () => {
          this.readyTimer = null;
          if (this.manager.botRaceAllowed(this.roomId)) this.setReady(true);
        });
        this.readyTimer.mode = 'bots';
      }
      return;
    }

    this.cancel(this.readyTimer); this.readyTimer = null;
    if (me.status === 'ready' && bots < 2) this.setReady(false);
    // A bot that joined someone else's room leaves once it is alone there; a hosting bot keeps its lobby.
    if (!this.hosting && bots < 2 && !this.leaveTimer) {
      this.leaveTimer = this.later(rand(3000, 9000) * this.speed, () => this.leave());
    }
  }

  async beginRace(d) {
    this.cancel(this.readyTimer); this.readyTimer = null;
    this.view = d.game;
    const game = await Game.findOne({ roomId: this.roomId }).select('puzzle').lean();
    if (!game || !game.puzzle) return;
    const puzzle = game.puzzle;
    const groups = puzzle.categories.map((_, ci) => ({ ci, level: levelOf(puzzle, ci), words: groupWords(puzzle, ci) }));
    const sk = SKILLS[this.skill];
    const blind = Math.random() < sk.blind ? pickBlind(groups) : null;
    this.race = { groups, found: new Set(), guesses: [], seq: 0, pending: null, timer: null, target: null, blind, misses: 0 };
    this.scheduleNext(rand(5, 12));   // reading the board
  }

  stopRace() {
    if (this.race && this.race.timer) this.cancel(this.race.timer);
    if (this.race) this.race.timer = null;
  }

  scheduleNext(extraSeconds = 0) {
    const r = this.race;
    if (!r || r.pending || r.found.size >= r.groups.length) return;
    const sk = SKILLS[this.skill];
    const left = r.groups.filter((g) => !r.found.has(g.ci));
    if (!r.target || r.found.has(r.target.ci)) {
      // Easier groups (lower level) get more weight; `order` sets how strongly.
      const weights = left.map((g) => Math.pow(4 - g.level, sk.order));
      let x = Math.random() * weights.reduce((a, b) => a + b, 0);
      r.target = left[left.length - 1];
      for (let i = 0; i < left.length; i++) { x -= weights[i]; if (x < 0) { r.target = left[i]; break; } }
    }
    let seconds;
    if (left.length === 1) {
      seconds = rand(2.5, 6);                         // the last four words: just click them
    } else {
      seconds = lognormal(sk.median, sk.spread) * (1 + 0.25 * r.target.level);
      if (r.blind === r.target.ci) seconds *= rand(1.1, 1.6);   // staring at the group it cannot see
      if (Math.random() < 0.08) seconds *= rand(1.6, 2.4);   // now and then, stuck for a while
      seconds = Math.max(3, Math.min(seconds, 180));
    }
    r.timer = this.later((seconds + extraSeconds) * 1000 * this.speed, () => { r.timer = null; this.guess(); });
  }

  guess() {
    const r = this.race;
    if (!r || r.pending) return;
    const left = r.groups.filter((g) => !r.found.has(g.ci));
    const target = r.target;
    const sk = SKILLS[this.skill];
    let words = [...target.words];
    const others = left.filter((g) => g.ci !== target.ci).flatMap((g) => g.words);
    const wrong = others.length > 0 && Math.random() < mistakeChance(sk, target, r);
    if (wrong) {
      for (let attempt = 0; attempt < 8; attempt++) {
        const swaps = Math.random() < 0.6 ? 1 : 2;   // mostly "one away"
        const keep = shuffle(target.words).slice(0, 4 - swaps);
        const cand = [...keep, ...shuffle(others).slice(0, swaps)];
        if (!r.guesses.some((g) => sameSet(g, cand))) { words = cand; break; }
      }
    }
    r.guesses.push(words);
    r.pending = ++r.seq;
    this.socket.emit('submit_connection', { roomId: this.roomId, words: shuffle(words), seq: r.pending });
  }

  onResult(d, correct, rejected = false) {
    const r = this.race;
    if (!r || !d || d.seq !== r.pending) return;
    r.pending = null;
    if (correct) r.found.add(d.categoryIndex);
    else r.misses += 1;
    if (rejected && (d.reason === 'out' || d.reason === 'finished')) { this.stopRace(); return; }
    if (!correct && typeof d.lives === 'number' && d.lives <= 0) { this.stopRace(); return; }
    // After a miss, usually stick with the same group (and rethink it), sometimes look elsewhere.
    if (!correct && Math.random() < 0.3) r.target = null;
    this.scheduleNext(correct ? 0 : rand(2, 7));
  }

  afterRace() {
    this.stopRace();
    this.race = null;
    this.cancel(this.leaveTimer);
    const botsOnly = this.humans().length === 0;
    // In a bots-only room, some bot may start a rematch; the rest follow (onRematch) or drift off.
    if (botsOnly && Math.random() < 0.35) {
      this.later(rand(6000, 25000) * this.speed, () => {
        if (this.manager.botRaceAllowed(null)) this.socket.emit('play_again', { roomId: this.roomId });
      });
    }
    this.leaveTimer = this.later((botsOnly ? rand(15000, 70000) : 60000) * this.speed + 1000, () => this.leave());
  }

  onRematch() {
    if (Math.random() < 0.15) return;   // sometimes a bot calls it a day
    const oldRoom = this.roomId;
    this.later(rand(2500, 9000) * this.speed, () => {
      this.cancel(this.leaveTimer); this.leaveTimer = null;
      this.hosting = false;
      this.socket.emit('play_again', { roomId: oldRoom });
    });
  }

  leave() {
    if (this.retired) return;
    if (this.roomId && this.socket.connected) this.socket.emit('leave_room', { roomId: this.roomId });
    this.later(300, () => this.retire());
  }

  retire() {
    if (this.retired) return;
    this.retired = true;
    this.timers.forEach(clearTimeout);
    this.timers.clear();
    if (this.socket) { this.socket.removeAllListeners(); this.socket.close(); }
    this.manager.bots.delete(this);
    if (this.playerId) this.manager.botPlayerIds.delete(this.playerId);
  }
}

class BotManager {
  constructor({ port, socketApi }) {
    this.url = `http://127.0.0.1:${port}`;
    this.socketApi = socketApi || null;
    this.bots = new Set();
    this.botPlayerIds = new Set();
    this.speed = num('BOT_SPEED', 1);                 // 1 = real time; tests use a small value
    this.max = num('BOT_MAX', 8);
    this.joinDelay = num('BOT_JOIN_DELAY_MS', 12000); // a player waiting alone gets company after about this long
    this.fillDelay = num('BOT_FILL_DELAY_MS', 45000); // bots drift into a bot lobby about this often
    this.lobbies = num('BOT_LOBBY_ROOMS', 1);
    this.perRoom = Math.max(1, num('BOT_PER_ROOM', 2));
    this.matches = num('BOT_MATCHES', 1);             // bots-only races running at once
    this.tickMs = num('BOT_TICK_MS', 4000);
    this.plans = new Map();                            // roomId -> { players, at, skip, spawned, target }
  }

  spawn(action) {
    if (this.bots.size >= this.max) return null;
    const bot = new Bot(this);
    this.bots.add(bot);
    bot.start(action);
    return bot;
  }

  // Bots-only races in progress (counted from the bots' own view of their rooms).
  botRaces(exceptRoomId) {
    const rooms = new Set();
    for (const b of this.bots) {
      if (!b.view || b.roomId === exceptRoomId) continue;
      if ((b.view.status === 'starting' || b.view.status === 'playing') && b.humans().length === 0) rooms.add(b.roomId);
    }
    return rooms.size;
  }

  botRaceAllowed(roomId) { return this.botRaces(roomId) < this.matches; }

  async tick() {
    const games = await Game.find({ isPrivate: false, status: 'waiting' })
      .select('roomId isRated maxPlayers players._id players.userId players.guestId createdAt').lean();
    const now = Date.now();
    const seen = new Set();
    let openLobbies = 0;   // bots-only lobbies with nobody ready yet: what a visitor sees as "someone waiting"

    for (const g of games) {
      seen.add(g.roomId);
      const bots = g.players.filter((p) => this.botPlayerIds.has(String(p._id))).length;
      // Only people who are actually connected count; a seat left by a closed tab is not someone waiting.
      const connected = (p) => !this.socketApi || this.socketApi.isPlayerConnected(g.roomId, p);
      const humans = g.players.filter((p) => !this.botPlayerIds.has(String(p._id)) && connected(p)).length;
      if (bots === 0 && humans === 0) continue;
      const full = g.players.length >= (g.maxPlayers || 4);
      let plan = this.plans.get(g.roomId);
      if (plan && plan.players !== g.players.length) plan = null;   // someone came or went: replan

      if (humans === 0) {
        if (bots === 0) continue;
        if (bots === 1) openLobbies += 1;
        // Recycle an idle bot lobby before the two hour cleanup removes it from under the bot.
        if (bots === 1 && now - new Date(g.createdAt).getTime() > 45 * 60 * 1000) {
          const host = [...this.bots].find((b) => b.roomId === g.roomId);
          if (host) host.leave();
          continue;
        }
        // Fill a bot lobby toward a small race (2 to 4 players), when a bots-only race is allowed.
        if (!plan) {
          plan = { players: g.players.length, target: 2 + Math.floor(Math.random() * 3) };
          plan.at = now + this.fillDelay * rand(0.5, 1.8) * this.speed;
          this.plans.set(g.roomId, plan);
        }
        if (!full && !plan.spawned && bots < plan.target && now >= plan.at && this.botRaceAllowed(g.roomId)) {
          plan.spawned = true;
          this.spawn({ join: g.roomId });
        }
        continue;
      }

      if (g.isRated || full || bots >= this.perRoom) continue;
      if (!plan) {
        // A second bot is less likely and slower.
        const factor = bots === 0 ? 1 : 2.5;
        this.plans.set(g.roomId, {
          players: g.players.length,
          at: now + (this.joinDelay * factor + rand(0, 6000)) * this.speed,
          skip: bots > 0 && Math.random() < 0.5,
        });
        continue;
      }
      if (!plan.skip && !plan.spawned && now >= plan.at) {
        plan.spawned = true;
        this.spawn({ join: g.roomId });
      }
    }
    for (const id of this.plans.keys()) if (!seen.has(id)) this.plans.delete(id);

    // Keep an open lobby on the board (hosting bots that are still connecting count too).
    const connecting = [...this.bots].filter((b) => b.hosting && !b.roomId).length;
    if (openLobbies + connecting < this.lobbies) this.spawn({ create: true });
  }

  async start() {
    if (this.socketApi && this.socketApi.orphanSweep) await this.socketApi.orphanSweep;
    const loop = async () => {
      try { await this.tick(); } catch (e) { console.error('Bot tick failed:', e.message); }
      this.timer = setTimeout(loop, this.tickMs);
    };
    this.timer = setTimeout(loop, Math.min(this.tickMs, 3000));
    console.log(`Practice bots on (max ${this.max}, lobby rooms ${this.lobbies}, bot races ${this.matches})`);
  }

  stop() {
    clearTimeout(this.timer);
    [...this.bots].forEach((b) => b.retire());
  }
}

let manager = null;
const startBots = ({ port, socketApi }) => {
  if (process.env.BOTS === '0' || manager) return manager;
  manager = new BotManager({ port, socketApi });
  manager.start().catch((e) => console.error('Bots failed to start:', e.message));
  return manager;
};

module.exports = { startBots, SKILLS, pickBlind, mistakeChance };
