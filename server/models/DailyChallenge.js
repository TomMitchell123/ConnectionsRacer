const mongoose = require('mongoose');

const leaderboardEntrySchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  guestId: String,                   // secret; never returned by the API
  username: { type: String, required: true },
  completionTime: Number,            // seconds, computed by the server
  solved: { type: Boolean, default: false },
  categoriesFound: { type: Number, default: 0 },
  livesRemaining: { type: Number, default: 0 },
  submittedAt: { type: Date, default: Date.now },
  submissions: [{
    words: [String],
    time: Number,
    result: String,
    categoryName: String,
  }],
});

const dailyChallengeSchema = new mongoose.Schema({
  date: { type: String, required: true, unique: true, index: true }, // YYYY-MM-DD, America/New_York
  puzzle: {
    words: [String],
    categories: [String],
    connections: [[Number]],
    levels: [Number],
    sourceId: Number,               // NYT puzzle number from the bank
    difficulty: { type: String, enum: ['easy', 'medium', 'hard'], default: 'medium' },
  },
  leaderboard: [leaderboardEntrySchema],
  totalAttempts: { type: Number, default: 0 },
  totalSolves: { type: Number, default: 0 },
  totalSolveTime: { type: Number, default: 0 },
  averageTime: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now },
});

dailyChallengeSchema.index({ 'leaderboard.completionTime': 1 });
dailyChallengeSchema.index({ 'leaderboard.solved': -1, 'leaderboard.completionTime': 1 });

const todayET = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

// Get or create today's challenge. The daily rolls at midnight US Eastern.
dailyChallengeSchema.statics.todayDate = todayET;
dailyChallengeSchema.statics.getTodaysChallenge = async function getTodaysChallenge() {
  const today = todayET();
  const existing = await this.findOne({ date: today });
  if (existing) return existing;
  const { generateConnectionsGame } = require('../utils/gameGenerator');
  try {
    return await this.create({ date: today, puzzle: await generateConnectionsGame(), leaderboard: [] });
  } catch (error) {
    // Two first requests of the day raced; the other one created it.
    if (error && error.code === 11000) return this.findOne({ date: today });
    throw error;
  }
};

module.exports = mongoose.model('DailyChallenge', dailyChallengeSchema);
