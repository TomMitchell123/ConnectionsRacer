const express = require('express');
const router = express.Router();
const Game = require('../models/Game');
const { cleanRoomId } = require('../utils/identity');

// Public, read-only summaries. Never includes guest ids, and the puzzle solution only after the game is over.
const summarize = (game) => {
  const done = game.status === 'completed';
  const puzzle = game.puzzle || {};
  return {
    roomId: game.roomId,
    status: game.status,
    isPrivate: !!game.isPrivate,
    isRated: !!game.isRated,
    guestOnly: !!game.guestOnly,
    maxPlayers: game.maxPlayers || 4,
    createdAt: game.createdAt,
    startedAt: game.startedAt || null,
    completedAt: game.completedAt || null,
    players: (game.players || []).map((p) => ({
      playerId: String(p._id),
      username: p.username,
      isGuest: !p.userId,
      isHost: !!p.isHost,
      status: p.status,
      lives: p.lives,
      foundCount: (p.found || p.completedCategories || []).length,
      timeTaken: typeof p.timeTaken === 'number' ? p.timeTaken : null,
      forfeited: !!p.forfeited,
    })),
    puzzle: done && Array.isArray(puzzle.words) && puzzle.words.length
      ? { words: puzzle.words, categories: puzzle.categories, connections: puzzle.connections, levels: puzzle.levels }
      : null,
  };
};

// Recent games
router.get('/', async (req, res) => {
  try {
    const games = await Game.find().sort({ createdAt: -1 }).limit(20).lean();
    res.json(games.map(summarize));
  } catch (error) {
    console.error('Get games error:', error.message);
    res.status(500).json({ message: 'Server error' });
  }
});

// One game by room code
router.get('/:roomId', async (req, res) => {
  try {
    const roomId = cleanRoomId(req.params.roomId);
    const game = roomId ? await Game.findOne({ roomId }).lean() : null;
    if (!game) return res.status(404).json({ message: 'Game not found' });
    res.json(summarize(game));
  } catch (error) {
    console.error('Get game error:', error.message);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
