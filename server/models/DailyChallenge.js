const mongoose = require('mongoose');

const leaderboardEntrySchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  guestId: String,
  username: { type: String, required: true },
  completionTime: Number, // in seconds
  solved: { type: Boolean, default: false },
  categoriesFound: { type: Number, default: 0 },
  livesRemaining: { type: Number, default: 0 },
  submittedAt: { type: Date, default: Date.now },
  submissions: [{
    words: [String],
    time: Number,
    result: String,
    categoryName: String
  }]
});

const dailyChallengeSchema = new mongoose.Schema({
  date: { 
    type: String, 
    required: true, 
    unique: true,
    index: true 
  }, // Format: YYYY-MM-DD
  puzzle: {
    words: [String],
    categories: [String],
    connections: [[Number]],
    difficulty: { type: String, enum: ['easy', 'medium', 'hard'], default: 'medium' }
  },
  leaderboard: [leaderboardEntrySchema],
  totalAttempts: { type: Number, default: 0 },
  totalSolves: { type: Number, default: 0 },
  averageTime: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now }
});

// Index for efficient leaderboard queries
dailyChallengeSchema.index({ 'leaderboard.completionTime': 1 });
dailyChallengeSchema.index({ 'leaderboard.solved': -1, 'leaderboard.completionTime': 1 });

// Static method to get or create today's challenge
// Use US Eastern so the daily rolls at midnight ET and the date matches US users' calendars
dailyChallengeSchema.statics.getTodaysChallenge = async function() {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); // YYYY-MM-DD
  let challenge = await this.findOne({ date: today });
  
  if (!challenge) {
    // Generate a new challenge for today
    const { generateConnectionsGame } = require('../utils/gameGenerator');
    const puzzle = generateConnectionsGame();
    
    challenge = await this.create({
      date: today,
      puzzle,
      leaderboard: [] // fresh leaderboard for the new day
    });
  }
  
  return challenge;
};

module.exports = mongoose.model('DailyChallenge', dailyChallengeSchema);
