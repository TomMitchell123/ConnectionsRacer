const express = require('express');
const router = express.Router();
const User = require('../models/User');
const auth = require('../middleware/auth');

// Get user profile with game history
router.get('/profile/:username', auth, async (req, res) => {
  console.log(`Received request for profile: ${req.params.username}`);
  try {
    // Public profile: never expose email, Google id or reset/verification tokens.
    const user = await User.findOne({ username: String(req.params.username) })
      .select('-password -email -googleId -resetPasswordToken -resetPasswordExpires -verificationToken -verificationTokenUsed')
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
    .limit(200); // Limit to top 200 players
    
    console.log(`Returning leaderboard with ${users.length} users`);
    res.json(users);
  } catch (error) {
    console.error('Error fetching leaderboard:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Update username
// PUT /api/users/update-username
router.put('/update-username', auth, async (req, res) => {
  try {
    // Get the user ID from the auth middleware
    const userId = req.user.id;
    
    // Get the new username from the request body
    const newUsername = typeof req.body.newUsername === 'string' ? req.body.newUsername : '';

    
    // Check if username is provided
    if (!newUsername) {
      return res.status(400).json({ message: 'Username is required' });
    }
    
    // Validate username format
    if (!/^[a-zA-Z0-9_]+$/.test(newUsername)) {
      return res.status(400).json({ 
        message: 'Username can only contain letters, numbers, and underscores' 
      });
    }
    
    if (newUsername.length < 3) {
      return res.status(400).json({ message: 'Username must be at least 3 characters' });
    }
    
    if (newUsername.length > 20) {
      return res.status(400).json({ message: 'Username cannot exceed 20 characters' });
    }
    
    // Check if username starts with "guest_"
    if (/^guest_/i.test(newUsername)) {
      return res.status(400).json({ message: "Username cannot start with 'guest_'" });
    }
    
    // Check if username already exists
    const existingUser = await User.findOne({ username: newUsername });
    if (existingUser && existingUser._id.toString() !== req.user.id) {
      return res.status(400).json({ message: 'Username already taken' });
    }
    
    // Update username
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    
    // Update the username
    user.username = newUsername;
    await user.save();
    
    res.json({ 
      success: true, 
      message: 'Username updated successfully',
      username: newUsername 
    });
  } catch (err) {
    console.error('Error updating username:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router; 