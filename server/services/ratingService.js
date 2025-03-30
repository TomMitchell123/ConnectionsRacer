const User = require('../models/User');

// Constants for rating calculations
const BASE_POINTS = 25;       // Base points for winning
const MAX_POINTS = 50;        // Maximum points possible to gain/lose
const K_FACTOR = 32;          // How volatile ratings are (higher = more movement)
const COMPLETION_BONUS = 10;  // Bonus for completing the puzzle
const TIME_FACTOR = 0.8;      // How much finishing time affects rating (higher = more impact)
const MIN_PLAYERS_FOR_RATING = 2; // Minimum number of players needed for rating changes
const BASE_TIME = 180;         // Reference time in seconds (3 minutes)
const MAX_TIME_BONUS = 15;     // Maximum bonus points for fast completion

/**
 * Calculate new ratings for players in a rated game
 * @param {Object} game - The completed game object
 * @returns {Array} Array of objects with userId and new rating
 */
const calculateRatings = async (game) => {
  if (!game.isRated) {
    console.log('Game is not rated, skipping rating calculation');
    return [];
  }

  try {
    // Only calculate ratings if there are at least MIN_PLAYERS_FOR_RATING players
    const realPlayers = game.players.filter(p => p.userId);
    if (realPlayers.length < MIN_PLAYERS_FOR_RATING) {
      console.log(`Not enough players (${realPlayers.length}) for rating calculation`);
      return [];
    }

    // Get all player information
    const playerIds = realPlayers.map(p => {
      // Make sure we're working with string IDs, not object references
      return typeof p.userId === 'object' ? p.userId._id.toString() : p.userId.toString();
    });

    // Fetch all players from database to get their current ratings
    const players = await User.find({ _id: { $in: playerIds } });
    
    if (players.length < MIN_PLAYERS_FOR_RATING) {
      console.log(`Not enough players found in database (${players.length})`);
      return [];
    }

    // Calculate rating changes
    const ratingChanges = [];
    
    // Process each player
    for (const player of realPlayers) {
      const playerId = typeof player.userId === 'object' ? player.userId._id.toString() : player.userId.toString();
      const dbPlayer = players.find(p => p._id.toString() === playerId);
      
      if (!dbPlayer) {
        console.log(`Player ${playerId} not found in database`);
        continue;
      }
      
      // Determine if player won (found all categories)
      const categoriesFound = player.completedCategories?.length || 0;
      const totalCategories = game.puzzle?.categories?.length || 4;
      const isWinner = categoriesFound >= totalCategories;
      
      // Calculate base rating change
      let ratingChange = isWinner ? BASE_POINTS : -BASE_POINTS;
      
      // Adjust based on completion percentage for non-winners
      if (!isWinner && categoriesFound > 0) {
        const completionPercentage = categoriesFound / totalCategories;
        ratingChange = Math.round(-BASE_POINTS * (1 - completionPercentage));
      }
      
      // Apply K-factor to make rating changes more significant
      ratingChange = Math.round(ratingChange * (K_FACTOR / 32));
      
      // Cap rating changes
      ratingChange = Math.max(-MAX_POINTS, Math.min(MAX_POINTS, ratingChange));
      
      // Calculate new rating
      const newRating = Math.max(100, dbPlayer.rating + ratingChange);
      
      // Update player's rating in database
      await User.findByIdAndUpdate(
        playerId,
        { rating: newRating },
        { new: true }
      );
      
      // Inside the calculateRatings function, modify the rating calculation for winners
      if (isWinner) {
        // Get the player's completion time in seconds
        const timeTaken = player.finishTime && player.startTime ? 
          (new Date(player.finishTime) - new Date(player.startTime)) / 1000 : 
          BASE_TIME;
        
        // Calculate time bonus (faster = more points)
        // This gives a bonus that decreases as time increases
        let timeBonus = 0;
        if (timeTaken < BASE_TIME) {
          // Calculate bonus points based on how much faster than BASE_TIME
          // The formula gives diminishing returns for very fast times
          timeBonus = Math.min(
            MAX_TIME_BONUS, 
            Math.round(MAX_TIME_BONUS * Math.pow(1 - (timeTaken / BASE_TIME), TIME_FACTOR))
          );
        }
        
        // Add time bonus to rating change
        ratingChange = BASE_POINTS + timeBonus;
        
        console.log(`Player ${dbPlayer.username} completed in ${timeTaken}s, time bonus: ${timeBonus}`);
      }
      
      ratingChanges.push({
        userId: playerId,
        oldRating: dbPlayer.rating,
        newRating: newRating,
        change: ratingChange
      });
    }
    
    return ratingChanges;
  } catch (error) {
    console.error('Error calculating ratings:', error);
    return [];
  }
};

/**
 * Apply rating changes when a game is completed
 * @param {Object} game - The completed game
 */
const applyRatingChanges = async (game) => {
  try {
    const ratingChanges = await calculateRatings(game);
    return ratingChanges;
  } catch (error) {
    console.error('Error applying rating changes:', error);
    return [];
  }
};

module.exports = {
  calculateRatings,
  applyRatingChanges
};