// The puzzle bank: every NYT Connections puzzle the game can serve, and the shuffled deck that
// decides which one comes next.
//
// Source data: client/connections.json, an array of
//   { id, date: 'YYYY-MM-DD', answers: [{ level, group, members: string[4] }] x4 }
// Rebuild it with `node scripts/update-puzzles.js`. While running, the server also pulls the same
// public archive every few hours, so new puzzles show up without a deploy (PUZZLE_REFRESH=0 turns
// that off). Puzzles dated today or later in US Eastern are never served, so a race never spoils
// the live NYT puzzle.
//
// Order: a shuffled deck of every puzzle id is kept in MongoDB. Each game takes the next card, so
// no puzzle repeats until all of them have been played. The deck survives restarts, which matters
// on Render's free tier where the server sleeps and restarts all the time.
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const SOURCE_URL = process.env.PUZZLE_SOURCE_URL
  || 'https://raw.githubusercontent.com/Eyefyre/NYT-Connections-Answers/main/connections.json';
const REFRESH_MS = 6 * 60 * 60 * 1000;
// When a full cycle ends, the last few puzzles of the old cycle go to the back of the new one.
const CYCLE_GAP = 50;

const todayET = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

// Returns a cleaned puzzle, or null if it cannot be played.
const normalizePuzzle = (raw) => {
  if (!raw || !Number.isInteger(raw.id) || !Array.isArray(raw.answers) || raw.answers.length !== 4) return null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(raw.date)) ? String(raw.date) : null;
  const groups = raw.answers.map((a) => ({
    group: clean(a && a.group),
    members: Array.isArray(a && a.members) ? a.members.map((m) => clean(m).toUpperCase()) : [],
    level: a && a.level,
  }));
  if (groups.some((g) => !g.group || g.members.length !== 4 || g.members.some((m) => !m))) return null;
  const words = groups.flatMap((g) => g.members);
  if (new Set(words).size !== 16) return null;
  // Newer archive entries carry level -1 (unknown). Their groups are still listed easiest first,
  // so fall back to list order unless the levels are exactly 0..3.
  const levels = groups.map((g) => g.level);
  const levelsOk = levels.every((l) => Number.isInteger(l) && l >= 0 && l <= 3) && new Set(levels).size === 4;
  return {
    id: raw.id,
    date,
    answers: groups.map((g, i) => ({ level: levelsOk ? g.level : i, group: g.group, members: g.members })),
  };
};

// Merge lists of raw puzzles by id (later lists win), drop broken ones, sort by id.
const mergePuzzles = (...lists) => {
  const byId = new Map();
  lists.flat().forEach((raw) => {
    const p = normalizePuzzle(raw);
    if (p) byId.set(p.id, p);
  });
  return [...byId.values()].sort((a, b) => a.id - b.id);
};

// ---------- in-memory bank ----------
let bank = [];
let byId = new Map();

const setBank = (puzzles) => {
  bank = puzzles;
  byId = new Map(puzzles.map((p) => [p.id, p]));
};

const loadBundled = () => {
  const candidates = [
    path.join(__dirname, '../../client/connections.json'),
    path.join(__dirname, '../connections.json'),
  ];
  for (const p of candidates) {
    try {
      if (!fs.existsSync(p)) continue;
      const data = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (Array.isArray(data) && data.length) return mergePuzzles(data);
    } catch (error) {
      console.error('Error loading puzzles from', p, error.message);
    }
  }
  console.error('Could not find connections.json');
  return [];
};

setBank(loadBundled());

// Puzzles that may be served right now.
const playable = () => {
  const today = todayET();
  return bank.filter((p) => !p.date || p.date < today);
};

const getPuzzle = (id) => byId.get(id) || null;

// ---------- remote refresh ----------
const fetchRemote = async (url = SOURCE_URL) => {
  if (typeof fetch !== 'function') throw new Error('fetch is not available in this Node version');
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error('archive is not an array');
  return data;
};

const refreshFromRemote = async () => {
  try {
    const remote = await fetchRemote();
    // Bundled data wins on conflicts; the remote only adds ids we do not have.
    const known = new Set(bank.map((p) => p.id));
    const added = mergePuzzles(remote).filter((p) => !known.has(p.id));
    if (added.length) {
      setBank(mergePuzzles(bank, added));
      console.log(`Puzzle bank: added ${added.length} new puzzles (now ${bank.length})`);
    }
    return added.length;
  } catch (error) {
    console.error('Puzzle bank refresh failed:', error.message);
    return 0;
  }
};

let refreshTimer = null;
const startAutoRefresh = () => {
  if (refreshTimer || process.env.PUZZLE_REFRESH === '0') return;
  setTimeout(refreshFromRemote, 30 * 1000).unref();
  refreshTimer = setInterval(refreshFromRemote, REFRESH_MS);
  refreshTimer.unref();
};

// ---------- the deck ----------
const deckSchema = new mongoose.Schema({
  _id: String,
  order: [Number],   // puzzle ids, shuffled
  pos: Number,       // next card; order.slice(0, pos) has been dealt this cycle
  cycle: Number,
  version: Number,   // bumped on every rebuild, for optimistic concurrency
}, { versionKey: false });
const PuzzleDeck = mongoose.models.PuzzleDeck || mongoose.model('PuzzleDeck', deckSchema);
const DECK_ID = 'main';

const shuffle = (array) => {
  const a = [...array];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

// The deck needs a rebuild when it is used up or does not hold exactly the playable ids.
const deckIsStale = (deck, ids) => {
  if (!deck || deck.pos >= deck.order.length || deck.order.length !== ids.length) return true;
  const inDeck = new Set(deck.order);
  return ids.some((id) => !inDeck.has(id));
};

const buildOrder = (deck, ids) => {
  const valid = new Set(ids);
  if (deck && deck.pos < deck.order.length) {
    // Mid cycle: keep what was dealt, reshuffle the rest together with any new puzzles.
    const dealt = deck.order.slice(0, deck.pos).filter((id) => valid.has(id));
    const dealtSet = new Set(dealt);
    return { order: dealt.concat(shuffle(ids.filter((id) => !dealtSet.has(id)))), pos: dealt.length, cycle: deck.cycle || 1 };
  }
  // New cycle. Keep the tail of the old one out of the first stretch of the new one.
  const recent = new Set(deck ? deck.order.slice(-CYCLE_GAP) : []);
  const fresh = shuffle(ids.filter((id) => !recent.has(id)));
  const later = shuffle(ids.filter((id) => recent.has(id)));
  return { order: fresh.concat(later), pos: 0, cycle: deck ? (deck.cycle || 1) + 1 : 1 };
};

// Next puzzle id from the deck, or null if MongoDB is not usable.
const drawFromDeck = async () => {
  const ids = playable().map((p) => p.id);
  if (!ids.length) return null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const deck = await PuzzleDeck.findById(DECK_ID).lean();
    if (deckIsStale(deck, ids)) {
      const next = buildOrder(deck, ids);
      if (deck) {
        await PuzzleDeck.updateOne({ _id: DECK_ID, version: deck.version }, { $set: next, $inc: { version: 1 } });
      } else {
        await PuzzleDeck.create({ _id: DECK_ID, ...next, version: 0 }).catch((e) => {
          if (!e || e.code !== 11000) throw e;
        });
      }
      continue; // re-read; another request may have rebuilt it first
    }
    // One atomic step: take the card at pos and move pos on. Parallel games each get their own card;
    // the version filter makes this miss (and retry) if the deck was rebuilt in between.
    const taken = await PuzzleDeck.findOneAndUpdate(
      { _id: DECK_ID, version: deck.version, $expr: { $lt: ['$pos', { $size: '$order' }] } },
      { $inc: { pos: 1 } },
      { returnDocument: 'before' },
    ).lean();
    if (taken) return taken.order[taken.pos];
  }
  return null;
};

// Fallback when the deck is unavailable: random, avoiding the last few picks of this process.
const recentInMemory = [];
const drawRandom = () => {
  const list = playable();
  if (!list.length) return null;
  const pool = list.length > recentInMemory.length * 2 ? list.filter((p) => !recentInMemory.includes(p.id)) : list;
  const pick = pool[Math.floor(Math.random() * pool.length)];
  recentInMemory.unshift(pick.id);
  recentInMemory.length = Math.min(recentInMemory.length, 50);
  return pick.id;
};

// The next puzzle to play, as a bank entry, or null if the bank is empty.
const nextPuzzle = async () => {
  let id = null;
  if (mongoose.connection.readyState === 1) {
    try {
      id = await drawFromDeck();
    } catch (error) {
      console.error('Puzzle deck draw failed, picking at random:', error.message);
    }
  }
  if (id == null || !getPuzzle(id)) id = drawRandom();
  return id == null ? null : getPuzzle(id);
};

module.exports = {
  normalizePuzzle,
  mergePuzzles,
  fetchRemote,
  refreshFromRemote,
  startAutoRefresh,
  nextPuzzle,
  getPuzzle,
  playable,
  bankSize: () => bank.length,
  SOURCE_URL,
  // for tests
  _internal: { buildOrder, deckIsStale, setBank, PuzzleDeck },
};
