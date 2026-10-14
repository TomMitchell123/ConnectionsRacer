// Daily challenge. The server holds the solution, validates every guess, enforces lives and
// computes the time. Clients only ever get the 16 words until a group is solved or the run ends.
//
// Identity: a valid x-auth-token (or Authorization: Bearer) means a registered player; otherwise a
// guestId (body, x-guest-id header, or ?guestId=) identifies a guest. One run per player per day.
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const rateLimit = require('express-rate-limit');
const DailyChallenge = require('../models/DailyChallenge');
const DailyAttempt = require('../models/DailyAttempt');
const User = require('../models/User');
const { runExclusive } = require('../utils/serialQueue');
const { validateConnection, groupWords, categoryOfWord, levelOf } = require('../utils/gameGenerator');
const { guestName, validGuestId, cleanWords, sameSet } = require('../utils/identity');

const router = express.Router();
const LIVES = 4;

const noStore = (res) => res.set('Cache-Control', 'no-store, no-cache, must-revalidate');

const identify = (req) => {
  const raw = req.header('x-auth-token') || (req.header('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (raw) {
    try {
      const decoded = jwt.verify(raw, process.env.JWT_SECRET);
      const id = decoded && decoded.user && decoded.user.id;
      if (typeof id === 'string' && mongoose.isValidObjectId(id)) return { userId: id, key: `u:${id}` };
    } catch (_) { /* fall back to guest */ }
  }
  const guestId = [req.body && req.body.guestId, req.header('x-guest-id'), req.query.guestId]
    .find((v) => validGuestId(v));
  return guestId ? { guestId, key: `g:${guestId}` } : null;
};

const statsOf = (challenge) => ({
  totalAttempts: challenge.totalAttempts || 0,
  totalSolves: challenge.totalSolves || 0,
  averageTime: challenge.totalSolves
    ? Math.round((challenge.totalSolveTime || challenge.averageTime * challenge.totalSolves) / challenge.totalSolves)
    : 0,
  solveRate: challenge.totalAttempts ? Math.round((challenge.totalSolves / challenge.totalAttempts) * 100) : 0,
});

const sortEntries = (entries) => [...entries].sort((a, b) => {
  const af = typeof a.categoriesFound === 'number' ? a.categoriesFound : 0;
  const bf = typeof b.categoriesFound === 'number' ? b.categoriesFound : 0;
  if (af !== bf) return bf - af;
  const at = typeof a.completionTime === 'number' ? a.completionTime : Infinity;
  const bt = typeof b.completionTime === 'number' ? b.completionTime : Infinity;
  if (at !== bt) return at - bt;
  return new Date(a.submittedAt || 0) - new Date(b.submittedAt || 0);
});

const entryKey = (e) => (e.userId ? `u:${e.userId.toString()}` : e.guestId ? `g:${e.guestId}` : null);

const rankOf = (challenge, key) => {
  const sorted = sortEntries(challenge.leaderboard);
  const rank = sorted.findIndex((e) => entryKey(e) === key) + 1;
  const total = sorted.length;
  return {
    rank: rank || null,
    totalPlayers: total,
    // Share of the other players you finished ahead of.
    betterThan: rank && total > 1 ? Math.round(((total - rank) / (total - 1)) * 100) : null,
  };
};

const foundGroups = (puzzle, found) => found.map((ci) => ({
  categoryIndex: ci,
  level: levelOf(puzzle, ci),
  categoryName: puzzle.categories[ci],
  words: groupWords(puzzle, ci),
}));

const solutionOf = (puzzle) => puzzle.categories.map((name, ci) => ({
  categoryIndex: ci, level: levelOf(puzzle, ci), name, words: groupWords(puzzle, ci),
})).sort((a, b) => a.level - b.level);

// What a player may see about their own run. The solution and per-word colors only once it is over.
const attemptView = (challenge, attempt) => {
  const puzzle = challenge.puzzle;
  const done = !!attempt.finishedAt;
  const view = {
    date: attempt.date,
    status: done ? 'done' : 'playing',
    startedAt: attempt.startedAt,
    serverNow: Date.now(),
    lives: attempt.lives,
    foundGroups: foundGroups(puzzle, attempt.found || []),
    guesses: (attempt.guesses || []).map((g) => g.words),
  };
  if (done) {
    view.result = {
      solved: !!attempt.solved,
      completionTime: attempt.completionTime,
      categoriesFound: (attempt.found || []).length,
      livesRemaining: attempt.lives,
      mistakes: (attempt.guesses || []).filter((g) => g.result === 'incorrect').length,
      solution: solutionOf(puzzle),
      history: (attempt.guesses || []).map((g) => ({
        words: g.words,
        levels: g.words.map((w) => {
          const ci = categoryOfWord(puzzle, w);
          return ci === -1 ? null : levelOf(puzzle, ci);
        }),
        result: g.result,
        oneAway: !!g.oneAway,
      })),
      ...rankOf(challenge, attempt.key),
    };
  }
  return view;
};

// Guests can mint new ids, so cap how many runs one address can start per day.
const guestStartLimiter = rateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => !!(identify(req) || {}).userId,
  message: { message: 'Too many daily runs from this network today' },
});

// Today's puzzle: words only, plus aggregate stats and (when identified) your own run.
router.get('/today', async (req, res) => {
  try {
    const challenge = await DailyChallenge.getTodaysChallenge();
    const who = identify(req);
    const attempt = who ? await DailyAttempt.findOne({ date: challenge.date, key: who.key }) : null;
    noStore(res);
    res.json({
      date: challenge.date,
      puzzle: { words: challenge.puzzle.words },
      stats: statsOf(challenge),
      me: attempt ? attemptView(challenge, attempt) : null,
    });
  } catch (error) {
    console.error('Error getting daily challenge:', error.message);
    res.status(500).json({ message: 'Server error' });
  }
});

// Your run today (404 if you have not started).
router.get('/today/me', async (req, res) => {
  try {
    const who = identify(req);
    if (!who) return res.status(400).json({ message: 'Missing guestId or auth token' });
    const challenge = await DailyChallenge.getTodaysChallenge();
    const attempt = await DailyAttempt.findOne({ date: challenge.date, key: who.key });
    noStore(res);
    if (!attempt) return res.status(404).json({ message: 'Not started' });
    res.json(attemptView(challenge, attempt));
  } catch (error) {
    console.error('Error getting daily run:', error.message);
    res.status(500).json({ message: 'Server error' });
  }
});

// Start today's run, or resume it. The clock starts here and cannot be paused.
router.post('/today/start', guestStartLimiter, async (req, res) => {
  try {
    const who = identify(req);
    if (!who) return res.status(400).json({ message: 'Missing guestId or auth token' });
    const challenge = await DailyChallenge.getTodaysChallenge();
    let attempt = await DailyAttempt.findOne({ date: challenge.date, key: who.key });
    if (!attempt) {
      let username = who.guestId ? guestName(who.guestId) : null;
      if (who.userId) {
        const user = await User.findById(who.userId).select('username').lean();
        if (!user) return res.status(401).json({ message: 'Unknown user' });
        username = user.username;
      }
      try {
        attempt = await DailyAttempt.create({
          date: challenge.date,
          key: who.key,
          userId: who.userId || null,
          guestId: who.guestId || null,
          username,
          startedAt: new Date(),
          lives: LIVES,
          found: [],
          guesses: [],
        });
      } catch (error) {
        if (!error || error.code !== 11000) throw error;
        attempt = await DailyAttempt.findOne({ date: challenge.date, key: who.key });
      }
    }
    noStore(res);
    res.json(attemptView(challenge, attempt));
  } catch (error) {
    console.error('Error starting daily run:', error.message);
    res.status(500).json({ message: 'Server error' });
  }
});

// Record a finished run on the leaderboard (atomic, so simultaneous finishers never collide).
const recordResult = async (challenge, attempt) => {
  const entry = {
    userId: attempt.userId || null,
    guestId: attempt.guestId || null,
    username: attempt.username,
    completionTime: attempt.completionTime,
    solved: !!attempt.solved,
    categoriesFound: (attempt.found || []).length,
    livesRemaining: attempt.lives,
    submittedAt: new Date(),
    submissions: (attempt.guesses || []).map((g) => ({
      words: g.words,
      time: g.elapsedSeconds,
      result: g.result,
      categoryName: g.result === 'correct' ? challenge.puzzle.categories[g.categoryIndex] : undefined,
    })),
  };
  const inc = { totalAttempts: 1 };
  if (attempt.solved) {
    inc.totalSolves = 1;
    inc.totalSolveTime = attempt.completionTime;
  }
  const updated = await DailyChallenge.findOneAndUpdate(
    { _id: challenge._id },
    { $push: { leaderboard: entry }, $inc: inc },
    { new: true }
  );
  if (updated && updated.totalSolves) {
    await DailyChallenge.updateOne({ _id: challenge._id }, { $set: { averageTime: updated.totalSolveTime / updated.totalSolves } });
  }
  return updated || challenge;
};

// Submit one guess: { words: string[4], guestId? }.
router.post('/today/guess', async (req, res) => {
  try {
    const who = identify(req);
    if (!who) return res.status(400).json({ message: 'Missing guestId or auth token' });
    const words = cleanWords(req.body && req.body.words);
    const challenge = await DailyChallenge.getTodaysChallenge();
    const out = await runExclusive(`daily|${challenge.date}|${who.key}`, async () => {
      const attempt = await DailyAttempt.findOne({ date: challenge.date, key: who.key });
      if (!attempt) return { status: 409, body: { message: 'Start the daily challenge first' } };
      if (attempt.finishedAt) return { status: 409, body: { message: 'You already played today', ...attemptView(challenge, attempt) } };
      const reject = (reason, message) => ({ status: 200, body: { result: 'rejected', reason, message, lives: attempt.lives } });
      if (!words) return reject('invalid', 'Select 4 different words');
      const puzzle = challenge.puzzle;
      if (words.some((w) => !puzzle.words.includes(w))) return reject('invalid', 'Those words are not on the board');
      const foundWords = (attempt.found || []).flatMap((ci) => groupWords(puzzle, ci));
      if (words.some((w) => foundWords.includes(w))) return reject('already_found', 'Already found');
      if ((attempt.guesses || []).some((g) => sameSet(g.words, words))) return reject('already_guessed', 'Already guessed!');

      const now = new Date();
      const elapsedSeconds = Math.max(0, (now - attempt.startedAt) / 1000);
      const v = validateConnection(words, puzzle);
      let group = null;
      if (v.valid) {
        attempt.found.push(v.categoryIndex);
        attempt.guesses.push({ words, result: 'correct', categoryIndex: v.categoryIndex, oneAway: false, elapsedSeconds });
        group = foundGroups(puzzle, [v.categoryIndex])[0];
      } else {
        attempt.lives = Math.max(0, attempt.lives - 1);
        attempt.guesses.push({ words, result: 'incorrect', oneAway: !!v.oneAway, elapsedSeconds });
      }
      const solved = attempt.found.length >= puzzle.categories.length;
      let fresh = challenge;
      if (solved || attempt.lives === 0) {
        attempt.finishedAt = now;
        attempt.completionTime = Math.round(elapsedSeconds * 10) / 10;
        attempt.solved = solved;
      }
      await attempt.save();
      if (attempt.finishedAt) fresh = await recordResult(challenge, attempt);
      const view = attemptView(fresh, attempt);
      return {
        status: 200,
        body: {
          result: v.valid ? 'correct' : 'incorrect',
          oneAway: !v.valid && !!v.oneAway,
          group,
          lives: attempt.lives,
          done: !!attempt.finishedAt,
          final: view.result || null,
        },
      };
    });
    noStore(res);
    res.status(out.status).json(out.body);
  } catch (error) {
    console.error('Error checking daily guess:', error.message);
    res.status(500).json({ message: 'Server error' });
  }
});

// Self-reported results are no longer accepted; the server records them as the run ends.
router.post('/today/submit', (req, res) => {
  res.status(410).json({ message: 'Results are recorded by the server. Use POST /api/daily/today/guess.' });
});

// Ghost replays removed; route kept for backwards compatibility (returns empty)
router.get('/today/ghosts', async (req, res) => {
  try {
    const challenge = await DailyChallenge.getTodaysChallenge();
    noStore(res);
    res.json({ date: challenge.date, ghosts: [] });
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
});

// Today's leaderboard. Guest ids are never returned; `isMe` marks the caller's row when identified.
router.get('/today/leaderboard', async (req, res) => {
  try {
    const challenge = await DailyChallenge.getTodaysChallenge();
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 500);
    const who = identify(req);
    const sorted = sortEntries(challenge.leaderboard);
    const row = (e, i) => ({
      rank: i + 1,
      username: e.username,
      completionTime: e.completionTime,
      solved: !!e.solved,
      categoriesFound: e.categoriesFound,
      livesRemaining: e.livesRemaining,
      isMe: !!who && entryKey(e) === who.key,
    });
    const meIndex = who ? sorted.findIndex((e) => entryKey(e) === who.key) : -1;
    noStore(res);
    res.json({
      date: challenge.date,
      leaderboard: sorted.slice(0, limit).map(row),
      me: meIndex >= 0 ? { ...row(sorted[meIndex], meIndex), ...rankOf(challenge, who.key) } : null,
      stats: statsOf(challenge),
    });
  } catch (error) {
    console.error('Error getting leaderboard:', error.message);
    res.status(500).json({ message: 'Server error' });
  }
});

// Past challenges
router.get('/history', async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 7, 1), 60);
    const challenges = await DailyChallenge.find().sort({ date: -1 }).limit(limit)
      .select('date totalAttempts totalSolves averageTime');
    res.json(challenges);
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
