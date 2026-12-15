// Practice bots.
//
// Bots are ordinary guest players (Guest_xxxxxx names) that connect to this server over localhost and
// use the same socket events as a browser, so every server rule (lives, validation, unrated guest games)
// applies to them unchanged. They:
// - keep one open public lobby on the board, so a visitor always has someone to race;
// - join a public, unrated lobby where a player has waited a while with nobody else;
// - ready up only when a real player is in the room (a room of bots never starts a race);
// - race with a skill level: think time per guess, how often they guess wrong, which groups they try first;
//   wrong guesses are believable (one or two words swapped in from another group);
// - speed up once every real player is finished, so nobody waits on a slow bot;
// - accept rematches, and leave when the real players leave.
//
// Bots read the answers from the database, the same way the server checks guesses. The skill model only
// decides how fast and how accurately they "find" them. Disabled with BOTS=0.
const crypto = require('crypto');
const { io: connect } = require('socket.io-client');
const Game = require('../models/Game');
const { BOT_KEY } = require('../utils/botKey');
const { groupWords, levelOf } = require('../utils/gameGenerator');

const num = (name, def) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : def;
};

// Think time is seconds per guess before difficulty scaling; mistake is the chance a guess is wrong.
// order: how strongly the bot goes for easy (yellow) groups first.
const SKILLS = {
  rookie: { think: [20, 36], mistake: 0.42, order: 2.2, weight: 2 },
  casual: { think: [14, 25], mistake: 0.28, order: 1.6, weight: 4 },
  sharp: { think: [9, 16], mistake: 0.16, order: 1.1, weight: 3 },
  expert: { think: [5, 10], mistake: 0.07, order: 0.6, weight: 1 },
};

const pickSkill = () => {
  const names = Object.keys(SKILLS);
  let r = Math.random() * names.reduce((s, n) => s + SKILLS[n].weight, 0);
  for (const n of names) { r -= SKILLS[n].weight; if (r < 0) return n; }
  return 'casual';
};

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const shuffle = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};
const sameSet = (a, b) => a.length === b.length && a.every((w) => b.includes(w));

class Bot {
  constructor(manager, { skill } = {}) {
    this.manager = manager;
    this.skill = skill || pickSkill();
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
    s.on('authenticated', (d) => {
      this.username = d.username;
      if (action.create) { this.hosting = true; s.emit('create_room', { isPublic: true }); }
      else s.emit('join_room', { roomId: action.join });
    });
    s.on('auth_error', () => this.retire());
    s.on('connect_error', () => this.retire());
    s.on('disconnect', () => this.retire());

    const onState = (st) => {
      if (this.playerId && this.playerId !== st.you) this.manager.botPlayerIds.delete(this.playerId);
      this.roomId = st.roomId;
      this.playerId = st.you;
      this.view = st.game;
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
    s.on('player_completed', (d) => this.markDone(d.playerId));
    s.on('player_out', (d) => this.markDone(d.playerId));
    s.on('game_completed', () => this.afterRace());
    s.on('rematch_created', (d) => this.onRematch(d));
  }

  humans() {
    return (this.view ? this.view.players : []).filter((p) => !this.manager.botPlayerIds.has(p.playerId));
  }

  me() {
    return this.view && this.view.players.find((p) => p.playerId === this.playerId);
  }

  // Lobby behaviour: ready when a real player is here, unready (or leave) when none is.
  react() {
    if (this.retired || !this.view || !this.me()) return;
    const status = this.view.status;
    if (status !== 'waiting' && status !== 'starting') return;
    const humans = this.humans().filter((p) => p.connected !== false);
    const me = this.me();
    if (humans.length > 0) {
      this.cancel(this.leaveTimer); this.leaveTimer = null;
      if (me.status !== 'ready' && !this.readyTimer) {
        this.readyTimer = this.later(rand(1500, 4500) * this.speed, () => {
          this.readyTimer = null;
          if (this.humans().length > 0) this.socket.emit('toggle_ready', { roomId: this.roomId, ready: true });
        });
      }
    } else {
      this.cancel(this.readyTimer); this.readyTimer = null;
      if (me.status === 'ready') this.socket.emit('toggle_ready', { roomId: this.roomId, ready: false });
      // A bot that joined someone else's room leaves once they are gone; a hosting bot keeps its lobby.
      if (!this.hosting && !this.leaveTimer) this.leaveTimer = this.later(4000 * this.speed + 500, () => this.leave());
    }
  }

  async beginRace(d) {
    this.cancel(this.readyTimer); this.readyTimer = null;
    this.view = d.game;
    const game = await Game.findOne({ roomId: this.roomId }).select('puzzle').lean();
    if (!game || !game.puzzle) return;
    const puzzle = game.puzzle;
    const groups = puzzle.categories.map((_, ci) => ({ ci, level: levelOf(puzzle, ci), words: groupWords(puzzle, ci) }));
    this.race = {
      groups,
      found: new Set(),
      guesses: [],
      done: new Set(),         // playerIds that are finished or out
      hurry: false,
      seq: 0,
      pending: null,
      timer: null,
      target: null,
    };
    this.scheduleNext(rand(4, 8));   // reading the board
  }

  markDone(playerId) {
    if (!this.race) return;
    this.race.done.add(playerId);
    if (playerId === this.playerId) { this.stopRace(); return; }
    const humans = this.humans();
    if (!this.race.hurry && humans.length && humans.every((p) => this.race.done.has(p.playerId))) {
      this.race.hurry = true;
      if (this.race.timer) { this.cancel(this.race.timer); this.race.timer = null; this.scheduleNext(0); }
    }
  }

  stopRace() {
    if (this.race && this.race.timer) this.cancel(this.race.timer);
    if (this.race) this.race.timer = null;
  }

  scheduleNext(extraSeconds = 0) {
    const r = this.race;
    if (!r || r.pending || r.found.size >= r.groups.length) return;
    const left = r.groups.filter((g) => !r.found.has(g.ci));
    if (!r.target || r.found.has(r.target.ci)) {
      const sk = SKILLS[this.skill];
      // Easier groups (lower level) get more weight; `order` sets how strongly.
      const weights = left.map((g) => Math.pow(4 - g.level, sk.order));
      let x = Math.random() * weights.reduce((a, b) => a + b, 0);
      r.target = left[left.length - 1];
      for (let i = 0; i < left.length; i++) { x -= weights[i]; if (x < 0) { r.target = left[i]; break; } }
    }
    const sk = SKILLS[this.skill];
    let seconds = rand(sk.think[0], sk.think[1]) * (1 + 0.2 * r.target.level) + extraSeconds;
    if (left.length === 1) seconds *= 0.35;           // the last four words are a formality
    if (r.hurry) seconds = rand(0.8, 2.2);
    r.timer = this.later(seconds * 1000 * this.speed, () => { r.timer = null; this.guess(); });
  }

  guess() {
    const r = this.race;
    if (!r || r.pending) return;
    const left = r.groups.filter((g) => !r.found.has(g.ci));
    const target = r.target;
    const sk = SKILLS[this.skill];
    let words = [...target.words];
    const others = left.filter((g) => g.ci !== target.ci).flatMap((g) => g.words);
    const wrong = !r.hurry && others.length > 0 && Math.random() < sk.mistake * (1 + 0.15 * target.level);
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
    if (rejected && (d.reason === 'out' || d.reason === 'finished')) { this.stopRace(); return; }
    if (!correct && typeof d.lives === 'number' && d.lives <= 0) { this.stopRace(); return; }
    // After a miss, usually stick with the same group, sometimes look elsewhere.
    if (!correct && Math.random() < 0.3) r.target = null;
    this.scheduleNext(correct ? 0 : rand(1, 4));
  }

  afterRace() {
    this.stopRace();
    this.race = null;
    // Wait to see whether someone starts a rematch; otherwise leave.
    this.cancel(this.leaveTimer);
    this.leaveTimer = this.later(60000 * this.speed + 1000, () => this.leave());
  }

  onRematch() {
    if (Math.random() < 0.15) return;   // sometimes a bot calls it a day
    const oldRoom = this.roomId;
    this.later(rand(2000, 6000) * this.speed, () => {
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
  constructor({ port }) {
    this.url = `http://127.0.0.1:${port}`;
    this.bots = new Set();
    this.botPlayerIds = new Set();
    this.speed = num('BOT_SPEED', 1);                 // 1 = real time; tests use a small value
    this.max = num('BOT_MAX', 6);
    this.joinDelay = num('BOT_JOIN_DELAY_MS', 12000);
    this.lobbies = num('BOT_LOBBY_ROOMS', 1);
    this.perRoom = Math.max(1, num('BOT_PER_ROOM', 2));
    this.tickMs = num('BOT_TICK_MS', 4000);
    this.waitingSince = new Map();                     // roomId -> { at, botsSeen }
  }

  spawn(action) {
    if (this.bots.size >= this.max) return null;
    const bot = new Bot(this);
    this.bots.add(bot);
    bot.start(action);
    return bot;
  }

  async tick() {
    const games = await Game.find({ isPrivate: false, status: 'waiting' })
      .select('roomId isRated maxPlayers players.guestId players.isHost players._id createdAt updatedAt').lean();
    const now = Date.now();
    const seen = new Set();
    let botLobbies = 0;

    for (const g of games) {
      seen.add(g.roomId);
      const isBot = (p) => this.botPlayerIds.has(String(p._id));
      const bots = g.players.filter(isBot).length;
      const humans = g.players.length - bots;
      if (humans === 0) {
        if (bots > 0) {
          botLobbies += 1;
          // Recycle an idle bot lobby before the two hour cleanup removes it from under the bot.
          if (now - new Date(g.createdAt).getTime() > 45 * 60 * 1000) {
            const host = [...this.bots].find((b) => b.roomId === g.roomId);
            if (host) host.leave();
          }
        }
        continue;
      }
      if (g.isRated || g.players.length >= (g.maxPlayers || 4) || bots >= this.perRoom) continue;
      const w = this.waitingSince.get(g.roomId);
      if (!w || w.players !== g.players.length) {
        // (Re)start the clock whenever someone joins or leaves; a second bot is less likely and slower.
        const factor = bots === 0 ? 1 : 2.5;
        this.waitingSince.set(g.roomId, { players: g.players.length, at: now + this.joinDelay * factor + rand(0, 6000) * this.speed, skip: bots > 0 && Math.random() < 0.5 });
        continue;
      }
      if (!w.skip && now >= w.at && !w.spawned) {
        w.spawned = true;
        this.spawn({ join: g.roomId });
      }
    }
    for (const id of this.waitingSince.keys()) if (!seen.has(id)) this.waitingSince.delete(id);

    // Keep an open lobby on the board (hosting bots that are still connecting count too).
    const connecting = [...this.bots].filter((b) => b.hosting && !b.roomId).length;
    if (botLobbies + connecting < this.lobbies) this.spawn({ create: true });
  }

  start() {
    const loop = async () => {
      try { await this.tick(); } catch (e) { console.error('Bot tick failed:', e.message); }
      this.timer = setTimeout(loop, this.tickMs);
    };
    this.timer = setTimeout(loop, Math.min(this.tickMs, 3000));
    console.log(`Practice bots on (max ${this.max}, lobby rooms ${this.lobbies})`);
  }

  stop() {
    clearTimeout(this.timer);
    [...this.bots].forEach((b) => b.retire());
  }
}

let manager = null;
const startBots = ({ port }) => {
  if (process.env.BOTS === '0' || manager) return manager;
  manager = new BotManager({ port });
  manager.start();
  return manager;
};

module.exports = { startBots, SKILLS };
