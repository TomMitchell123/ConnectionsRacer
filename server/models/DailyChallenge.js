const mongoose = require('mongoose');

const ghostReplaySchema = new mongoose.Schema({
  username: { type: String, required: true },
  isBot: { type: Boolean, default: false },
  completionTime: { type: Number }, // in seconds
  submissions: [{
    words: [String],
    time: Number, // elapsed seconds when submitted
    result: { type: String, enum: ['correct', 'incorrect'] },
    categoryName: String,
    oneAway: { type: Boolean, default: false }
  }],
  completedCategories: [Number],
  lives: { type: Number, default: 4 },
  finalLives: { type: Number },
  solved: { type: Boolean, default: false }
});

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
  ghostReplays: [ghostReplaySchema], // Pre-recorded or bot replays for solo races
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
    
    // Generate some bot ghost replays for solo mode
    const ghostReplays = generateBotGhosts(puzzle);
    
    challenge = await this.create({
      date: today,
      puzzle,
      ghostReplays,
      leaderboard: [] // fresh leaderboard for the new day
    });
  }
  
  return challenge;
};

// Generate bot ghosts with varying skill levels
function generateBotGhosts(puzzle) {
  const botNames = [
    'SpeedRunner', 'WordWizard', 'PuzzlePro', 'QuickThinker', 
    'BrainStorm', 'LogicMaster', 'PatternSeeker', 'WordNinja',
    'GridMaster', 'LinkFinder', 'CategoryKing', 'WordHunter'
  ];
  
  const ghosts = [];
  const numGhosts = 4 + Math.floor(Math.random() * 3); // 4-6 ghosts
  
  // Create ghosts with different skill tiers
  const skillTiers = [0.9, 0.75, 0.6, 0.45, 0.3, 0.15]; // Expert to beginner
  
  for (let i = 0; i < numGhosts; i++) {
    const skillLevel = skillTiers[i] || Math.random() * 0.5 + 0.1;
    const mistakeChance = 0.35 - skillLevel * 0.3; // 5-35% mistake chance
    
    const submissions = [];
    const completedCategories = [];
    let lives = 4;
    let currentTime = 8 + Math.random() * 12; // Start 8-20 seconds in
    
    // Simulate solving the puzzle
    const categoryOrder = [0, 1, 2, 3].sort(() => Math.random() - 0.5);
    
    for (const categoryIndex of categoryOrder) {
      if (lives <= 0) break;
      
      // Maybe make a mistake first (more likely for harder categories)
      const adjustedMistakeChance = mistakeChance * (1 + categoryIndex * 0.1);
      if (Math.random() < adjustedMistakeChance && lives > 1) {
        currentTime += 8 + Math.random() * 20;
        const wrongWords = generateWrongGuess(puzzle, completedCategories);
        if (wrongWords.length === 4) {
          submissions.push({
            words: wrongWords,
            time: Math.round(currentTime * 10) / 10,
            result: 'incorrect',
            oneAway: Math.random() < 0.4
          });
          lives--;
        }
      }
      
      // Solve this category - faster players solve faster
      const baseThinkTime = 15 + Math.random() * 25;
      const skillMultiplier = 1.5 - skillLevel; // 0.6 to 1.35
      currentTime += baseThinkTime * skillMultiplier;
      
      const connection = puzzle.connections[categoryIndex];
      const words = connection.map(idx => puzzle.words[idx]);
      
      submissions.push({
        words,
        time: Math.round(currentTime * 10) / 10,
        result: 'correct',
        categoryName: puzzle.categories[categoryIndex]
      });
      completedCategories.push(categoryIndex);
    }
    
    const solved = completedCategories.length === 4;
    
    ghosts.push({
      username: botNames[i % botNames.length],
      isBot: true,
      completionTime: solved ? Math.round(currentTime * 10) / 10 : null,
      submissions,
      completedCategories,
      lives: 4,
      finalLives: lives,
      solved
    });
  }
  
  // Sort by completion time (solved first, then by time)
  ghosts.sort((a, b) => {
    if (a.solved && !b.solved) return -1;
    if (!a.solved && b.solved) return 1;
    if (a.solved && b.solved) return a.completionTime - b.completionTime;
    return b.completedCategories.length - a.completedCategories.length;
  });
  
  return ghosts;
}

// Generate a plausible wrong guess
function generateWrongGuess(puzzle, completedCategories) {
  const availableCategories = [0, 1, 2, 3].filter(i => !completedCategories.includes(i));
  if (availableCategories.length < 2) return [];
  
  // Pick words from 2-3 different categories
  const words = [];
  const cat1 = availableCategories[Math.floor(Math.random() * availableCategories.length)];
  const cat2 = availableCategories.filter(c => c !== cat1)[Math.floor(Math.random() * (availableCategories.length - 1))];
  
  const conn1 = puzzle.connections[cat1];
  const conn2 = puzzle.connections[cat2];
  
  // Pick 3 from one category, 1 from another (one-away scenario)
  if (Math.random() < 0.5) {
    words.push(puzzle.words[conn1[0]], puzzle.words[conn1[1]], puzzle.words[conn1[2]]);
    words.push(puzzle.words[conn2[0]]);
  } else {
    words.push(puzzle.words[conn1[0]], puzzle.words[conn1[1]]);
    words.push(puzzle.words[conn2[0]], puzzle.words[conn2[1]]);
  }
  
  return words;
}

module.exports = mongoose.model('DailyChallenge', dailyChallengeSchema);
