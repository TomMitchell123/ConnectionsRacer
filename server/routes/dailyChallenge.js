const express = require('express');
const router = express.Router();
const DailyChallenge = require('../models/DailyChallenge');
const auth = require('../middleware/auth');

// Get today's daily challenge
router.get('/today', async (req, res) => {
  try {
    const challenge = await DailyChallenge.getTodaysChallenge();
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({
      date: challenge.date,
      puzzle: challenge.puzzle,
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

// Ghost replays removed; route kept for backwards compatibility (returns empty)
router.get('/today/ghosts', async (req, res) => {
  try {
    const challenge = await DailyChallenge.getTodaysChallenge();
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({ date: challenge.date, ghosts: [] });
  } catch (error) {
    console.error('Error getting ghosts:', error);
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

    // If the request is authenticated, treat it as a user submission (ignore guestId).
    // If the token is missing/invalid, fall back to guestId matching.
    const effectiveGuestId = userId ? null : guestId;

    if (!userId && !effectiveGuestId) {
      return res.status(400).json({ message: 'Missing guestId (or valid auth token) for submission' });
    }
    
    const challenge = await DailyChallenge.getTodaysChallenge();
    
    // Check if user already submitted today
    const existingEntry = challenge.leaderboard.find(entry => 
      (userId && entry.userId?.toString() === userId) ||
      (effectiveGuestId && entry.guestId === effectiveGuestId)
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
      if (effectiveGuestId && effectiveGuestId.length >= 6) {
        displayName = `Guest_${effectiveGuestId.substring(0, 6)}`;
      } else {
        // Generate a random ID if no guestId
        displayName = `Guest_${Math.random().toString(36).substring(2, 8)}`;
      }
    }
    
    // Add to leaderboard
    const entry = {
      userId,
      guestId: effectiveGuestId,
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
    // Rank by categoriesFound (desc), then completionTime (asc)
    const sortedLeaderboard = [...challenge.leaderboard].sort((a, b) => {
      const aFound = typeof a.categoriesFound === 'number' ? a.categoriesFound : 0;
      const bFound = typeof b.categoriesFound === 'number' ? b.categoriesFound : 0;
      if (aFound !== bFound) return bFound - aFound;

      const aTime = typeof a.completionTime === 'number' ? a.completionTime : Number.POSITIVE_INFINITY;
      const bTime = typeof b.completionTime === 'number' ? b.completionTime : Number.POSITIVE_INFINITY;
      if (aTime !== bTime) return aTime - bTime;

      // Stable-ish fallback
      const aSubmitted = a.submittedAt ? new Date(a.submittedAt).getTime() : Number.POSITIVE_INFINITY;
      const bSubmitted = b.submittedAt ? new Date(b.submittedAt).getTime() : Number.POSITIVE_INFINITY;
      return aSubmitted - bSubmitted;
    });
    
    const rank = sortedLeaderboard.findIndex(e => 
      (userId && e.userId?.toString() === userId) ||
      (effectiveGuestId && e.guestId === effectiveGuestId)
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
    
    // Sort leaderboard: categoriesFound (desc), then completionTime (asc)
    const sortedLeaderboard = [...challenge.leaderboard]
      .sort((a, b) => {
        const aFound = typeof a.categoriesFound === 'number' ? a.categoriesFound : 0;
        const bFound = typeof b.categoriesFound === 'number' ? b.categoriesFound : 0;
        if (aFound !== bFound) return bFound - aFound;

        const aTime = typeof a.completionTime === 'number' ? a.completionTime : Number.POSITIVE_INFINITY;
        const bTime = typeof b.completionTime === 'number' ? b.completionTime : Number.POSITIVE_INFINITY;
        if (aTime !== bTime) return aTime - bTime;

        const aSubmitted = a.submittedAt ? new Date(a.submittedAt).getTime() : Number.POSITIVE_INFINITY;
        const bSubmitted = b.submittedAt ? new Date(b.submittedAt).getTime() : Number.POSITIVE_INFINITY;
        return aSubmitted - bSubmitted;
      })
      .slice(0, limit);
    
    res.json({
      date: challenge.date,
      leaderboard: sortedLeaderboard.map((entry, index) => ({
        rank: index + 1,
        userId: entry.userId ? entry.userId.toString() : null,
        guestId: entry.guestId || null,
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
