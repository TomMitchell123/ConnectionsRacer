const express = require('express');
const User = require('../models/User');

const router = express.Router();

router.get('/profile/:username', async (req, res) => {
  try {
    const { username } = req.params;
    console.log(`Received request for profile: ${username}`);
    
    const user = await User.findOne({ username });
    
    console.log(`User found: ${user ? 'Yes' : 'No'}`);
    if (user) {
      console.log(`Profile data for ${username}:`, {
        id: user._id,
        rating: user.rating,
        gamesPlayed: user.gamesPlayed,
        wins: user.wins,
        gameHistoryCount: user.gameHistory.length,
        gameHistory: user.gameHistory.map(g => ({
          result: g.result,
          date: g.date,
          ratingChange: g.ratingChange
        }))
      });
      
      console.log(`Returning profile for ${username} with ${user.gamesPlayed} games`);
    }
    
    // Rest of your handler...
  } catch (error) {
    console.error(`Error fetching profile for ${req.params.username}:`, error);
    res.status(500).json({ msg: 'Server error' });
  }
});

module.exports = router; 