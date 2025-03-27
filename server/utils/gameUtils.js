// Add this function to calculate rating changes
function calculateRatingChange(player, game) {
  // Base rating change
  let ratingChange = 0;
  
  // Calculate completion percentage
  const completionPercentage = player.completedCategories.length / game.puzzle.categories.length;
  
  if (completionPercentage === 1) {
    // Completed all categories
    ratingChange = 10;
  } else if (completionPercentage >= 0.75) {
    // Completed at least 75% of categories
    ratingChange = 5;
  } else if (completionPercentage >= 0.5) {
    // Completed at least 50% of categories
    ratingChange = 0;
  } else if (completionPercentage >= 0.25) {
    // Completed at least 25% of categories
    ratingChange = -5;
  } else {
    // Completed less than 25% of categories
    ratingChange = -10;
  }
  
  // Adjust based on lives remaining
  if (player.lives > 0) {
    ratingChange += player.lives;
  }
  
  return ratingChange;
}

module.exports = {
  calculateRatingChange
}; 