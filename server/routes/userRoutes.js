const express = require('express');
const router = express.Router();
const User = require('../models/User');
const auth = require('../middleware/auth');

// Get user profile with game history
router.get('/profile/:username', auth, async (req, res) => {
  console.log(`Received request for profile: ${req.params.username}`);
  try {
    const user = await User.findOne({ username: req.params.username })
      .select('-password')
      .lean();
    
    console.log(`User found: ${user ? 'Yes' : 'No'}`);
    
    if (!user) {
      console.log(`User not found: ${req.params.username}`);
      return res.status(404).json({ message: 'User not found' });
    }
    
    // Calculate solve rate
    user.winRate = user.gamesPlayed > 0 
      ? Math.round((user.wins / user.gamesPlayed) * 100) 
      : 0;
    
    // Sort game history by date (newest first)
    if (user.gameHistory) {
      user.gameHistory.sort((a, b) => 
        new Date(b.completedAt) - new Date(a.completedAt)
      );
    }
    
    console.log(`Returning profile for ${req.params.username} with ${user.gameHistory?.length || 0} games`);
    res.json(user);
  } catch (error) {
    console.error('Error fetching user profile:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get leaderboard data
router.get('/leaderboard', async (req, res) => {
  try {
    // Find top users sorted by rating
    const users = await User.find({
      // Only include users who have played at least one game
      gamesPlayed: { $gt: 0 }
    })
    .select('username rating gamesPlayed wins')
    .sort({ rating: -1 }) // Sort by rating in descending order
    .limit(100); // Limit to top 100 players
    
    console.log(`Returning leaderboard with ${users.length} users`);
    res.json(users);
  } catch (error) {
    console.error('Error fetching leaderboard:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router; 