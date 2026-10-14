const User = require('../models/User');

// Constants for rating calculations
const BASE_POINTS = 25;           // points for solving the puzzle
const MAX_POINTS = 50;            // cap on any single change
const MIN_PLAYERS_FOR_RATING = 2; // registered players needed for a rated result
const BASE_TIME = 180;            // reference solve time in seconds
const MAX_TIME_BONUS = 15;        // bonus for a fast solve
const TIME_FACTOR = 0.8;

const idOf = (userId) => (typeof userId === 'object' && userId._id ? userId._id : userId).toString();

/**
 * Work out and apply rating changes for a completed rated game.
 * The change reported is exactly the change written to the database.
 * @returns {Array<{userId, oldRating, newRating, change}>}
 */
const calculateRatings = async (game) => {
  if (!game.isRated) return [];
  try {
    const realPlayers = game.players.filter((p) => p.userId);
    if (realPlayers.length < MIN_PLAYERS_FOR_RATING) return [];

    const ids = realPlayers.map((p) => idOf(p.userId));
    const users = await User.find({ _id: { $in: ids } }).select('rating username');
    if (users.length < MIN_PLAYERS_FOR_RATING) return [];

    const totalCategories = (game.puzzle && game.puzzle.categories && game.puzzle.categories.length) || 4;
    const changes = [];
    for (const player of realPlayers) {
      const playerId = idOf(player.userId);
      const user = users.find((u) => u._id.toString() === playerId);
      if (!user) continue;

      const found = (player.found && player.found.length) || (player.completedCategories || []).length;
      const solved = found >= totalCategories;
      let change;
      if (solved) {
        const timeTaken = typeof player.timeTaken === 'number' ? player.timeTaken : BASE_TIME;
        let bonus = 0;
        if (timeTaken < BASE_TIME) {
          bonus = Math.min(MAX_TIME_BONUS, Math.round(MAX_TIME_BONUS * Math.pow(1 - timeTaken / BASE_TIME, TIME_FACTOR)));
        }
        change = BASE_POINTS + bonus;
      } else {
        change = Math.round(-BASE_POINTS * (1 - found / totalCategories));
      }
      change = Math.max(-MAX_POINTS, Math.min(MAX_POINTS, change));
      const oldRating = typeof user.rating === 'number' ? user.rating : 1000;
      const newRating = Math.max(100, oldRating + change);
      await User.updateOne({ _id: user._id }, { $set: { rating: newRating } });
      changes.push({ userId: playerId, oldRating, newRating, change: newRating - oldRating });
    }
    return changes;
  } catch (error) {
    console.error('Error calculating ratings:', error);
    return [];
  }
};

const applyRatingChanges = (game) => calculateRatings(game);

module.exports = { calculateRatings, applyRatingChanges };
