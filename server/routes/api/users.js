// @route   GET api/users/profile/:username
// @desc    Get user profile by username
// @access  Public
router.get('/profile/:username', async (req, res) => {
  try {
    const username = req.params.username;
    
    // Find user by username
    const user = await User.findOne({ username })
      .select('-password') // Don't return the password
      .populate('gameHistory.gameId', 'roomId createdAt completedAt');
    
    if (!user) {
      return res.status(404).json({ msg: 'User not found' });
    }
    
    // Format the response
    const userProfile = {
      username: user.username,
      email: user.email,
      avatar: user.avatar,
      rating: user.rating || 1000,
      gamesPlayed: user.gamesPlayed || 0,
      wins: user.wins || 0,
      gameHistory: user.gameHistory || []
    };
    
    res.json(userProfile);
  } catch (err) {
    console.error('Error in profile route:', err.message);
    res.status(500).send('Server Error');
  }
}); 