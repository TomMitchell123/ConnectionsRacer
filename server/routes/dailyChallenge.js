const express = require('express');
const router = express.Router();
const DailyChallenge = require('../models/DailyChallenge');
const auth = require('../middleware/auth');

// Get today's daily challenge
router.get('/today', async (req, res) => {
  try {
    const challenge = await DailyChallenge.getTodaysChallenge();
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    // Return puzzle and ghost info (but not full replay data yet)
    res.json({
      date: challenge.date,
      puzzle: challenge.puzzle,
      ghostCount: challenge.ghostReplays.length,
      ghosts: challenge.ghostReplays.map(g => ({
        username: g.username,
        isBot: g.isBot
      })),
      stats: {
        totalAttempts: challenge.totalAttempts,
        totalSolves: challenge.totalSolves,
        averageTime: challenge.averageTime,
        solveRate: challenge.totalAttempts > 0 
          ? Math.round((challenge.totalSolves / challenge.totalAttempts) * 100) 
          : 0
      }
    });
  } catch (error) {
    console.error('Error getting daily challenge:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get ghost replays for racing
router.get('/today/ghosts', async (req, res) => {
  try {
    const challenge = await DailyChallenge.getTodaysChallenge();
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({
      date: challenge.date,
      ghosts: challenge.ghostReplays.map(g => ({
        username: g.username,
        isBot: g.isBot,
        submissions: g.submissions,
        completedCategories: g.completedCategories,
        finalLives: g.finalLives,
        solved: g.solved,
        completionTime: g.completionTime
      }))
    });
  } catch (error) {
    console.error('Error getting ghost replays:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Submit a daily challenge result
router.post('/today/submit', async (req, res) => {
  try {
    const { 
      username, 
      guestId, 
      completionTime, 
      solved, 
      categoriesFound, 
      livesRemaining,
      submissions 
    } = req.body;
    
    // Get user ID from auth if available
    let userId = null;
    if (req.headers['x-auth-token']) {
      try {
        const jwt = require('jsonwebtoken');
        const decoded = jwt.verify(req.headers['x-auth-token'], process.env.JWT_SECRET);
        userId = decoded.user?.id;
      } catch (e) {
        // Token invalid, continue as guest
      }
    }
    
    const challenge = await DailyChallenge.getTodaysChallenge();
    
    // Check if user already submitted today
    const existingEntry = challenge.leaderboard.find(entry => 
      (userId && entry.userId?.toString() === userId) ||
      (guestId && entry.guestId === guestId)
    );
    
    if (existingEntry) {
      return res.status(400).json({ 
        message: 'Already submitted today',
        existingResult: existingEntry
      });
    }
    
    // Generate a proper username
    let displayName = username;
    if (!displayName || displayName === 'undefined' || displayName === 'null') {
      if (guestId && guestId.length >= 6) {
        displayName = `Guest_${guestId.substring(0, 6)}`;
      } else {
        // Generate a random ID if no guestId
        displayName = `Guest_${Math.random().toString(36).substring(2, 8)}`;
      }
    }
    
    // Add to leaderboard
    const entry = {
      userId,
      guestId,
      username: displayName,
      completionTime,
      solved,
      categoriesFound,
      livesRemaining,
      submissions,
      submittedAt: new Date()
    };
    
    challenge.leaderboard.push(entry);
    
    // Update stats
    challenge.totalAttempts++;
    if (solved) {
      challenge.totalSolves++;
      // Update average time
      const solvedEntries = challenge.leaderboard.filter(e => e.solved && e.completionTime);
      if (solvedEntries.length > 0) {
        challenge.averageTime = solvedEntries.reduce((sum, e) => sum + e.completionTime, 0) / solvedEntries.length;
      }
    }
    
    await challenge.save();
    
    // Calculate rank
    const sortedLeaderboard = [...challenge.leaderboard].sort((a, b) => {
      if (a.solved && !b.solved) return -1;
      if (!a.solved && b.solved) return 1;
      if (a.solved && b.solved) return a.completionTime - b.completionTime;
      return b.categoriesFound - a.categoriesFound;
    });
    
    const rank = sortedLeaderboard.findIndex(e => 
      (userId && e.userId?.toString() === userId) ||
      (guestId && e.guestId === guestId)
    ) + 1;
    
    res.json({
      success: true,
      rank,
      totalPlayers: challenge.leaderboard.length,
      percentile: Math.round((1 - (rank - 1) / challenge.leaderboard.length) * 100),
      stats: {
        totalAttempts: challenge.totalAttempts,
        totalSolves: challenge.totalSolves,
        averageTime: Math.round(challenge.averageTime),
        solveRate: Math.round((challenge.totalSolves / challenge.totalAttempts) * 100)
      }
    });
  } catch (error) {
    console.error('Error submitting daily challenge:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get daily leaderboard
router.get('/today/leaderboard', async (req, res) => {
  try {
    const challenge = await DailyChallenge.getTodaysChallenge();
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    const limit = parseInt(req.query.limit) || 50;
    
    // Sort leaderboard
    const sortedLeaderboard = [...challenge.leaderboard].sort((a, b) => {
      if (a.solved && !b.solved) return -1;
      if (!a.solved && b.solved) return 1;
      if (a.solved && b.solved) return a.completionTime - b.completionTime;
      return b.categoriesFound - a.categoriesFound;
    }).slice(0, limit);
    
    res.json({
      date: challenge.date,
      leaderboard: sortedLeaderboard.map((entry, index) => ({
        rank: index + 1,
        username: entry.username,
        completionTime: entry.completionTime,
        solved: entry.solved,
        categoriesFound: entry.categoriesFound,
        livesRemaining: entry.livesRemaining
      })),
      stats: {
        totalAttempts: challenge.totalAttempts,
        totalSolves: challenge.totalSolves,
        averageTime: Math.round(challenge.averageTime),
        solveRate: challenge.totalAttempts > 0 
          ? Math.round((challenge.totalSolves / challenge.totalAttempts) * 100) 
          : 0
      }
    });
  } catch (error) {
    console.error('Error getting leaderboard:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get past challenges (for history)
router.get('/history', async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 7;
    const challenges = await DailyChallenge.find()
      .sort({ date: -1 })
      .limit(limit)
      .select('date totalAttempts totalSolves averageTime');
    
    res.json(challenges);
  } catch (error) {
    console.error('Error getting challenge history:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
