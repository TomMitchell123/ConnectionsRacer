// Add or update this function that handles game completion
const completeGame = async (roomId, winnerId) => {
  try {
    const game = await Game.findOne({ roomId });
    if (!game || game.status === 'completed') return;
    
    game.status = 'completed';
    game.endTime = new Date();
    
    // Update player stats
    for (const player of game.players) {
      const isWinner = player.userId.toString() === winnerId.toString();
      player.isWinner = isWinner;
      
      // Update user stats in the database
      const user = await User.findById(player.userId);
      if (user) {
        user.gamesPlayed = (user.gamesPlayed || 0) + 1;
        if (isWinner) {
          user.gamesWon = (user.gamesWon || 0) + 1;
        }
        await user.save();
        console.log(`Updated stats for ${user.username}: Games played: ${user.gamesPlayed}, Games won: ${user.gamesWon}`);
      }
    }
    
    await game.save();
    console.log(`Game ${roomId} completed. Winner: ${winnerId}`);
    
    return game;
  } catch (error) {
    console.error('Error completing game:', error);
  }
}; 