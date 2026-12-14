const mongoose = require('mongoose');

const SubmissionSchema = new mongoose.Schema({
  words: [String],
  time: Date,
  elapsedSeconds: Number,       // server computed: time - game.startedAt
  result: { type: String, enum: ['correct', 'incorrect'], default: 'incorrect' },
  categoryName: String,
  level: Number,                // set for correct guesses
  oneAway: Boolean,
});

const PlayerSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: false },
  guestId: { type: String, required: false },   // secret; never sent to other clients
  username: String,
  rating: Number,
  status: {
    type: String,
    // not-ready / ready in the lobby; playing once the game starts; completed = found all 4;
    // out = no lives left, or forfeited (left or disconnected past the grace period)
    enum: ['not-ready', 'ready', 'playing', 'completed', 'out'],
    default: 'not-ready',
  },
  isHost: { type: Boolean, default: false },
  score: { type: Number, default: 0 },
  lives: { type: Number, default: 4, min: 0 },
  completedCategories: [String],  // category names, in the order found
  found: [Number],                // category indices, in the order found
  forfeited: { type: Boolean, default: false },
  startTime: Date,
  finishTime: Date,               // when the player found the 4th group
  outAt: Date,                    // when the player ran out of lives or forfeited
  timeTaken: Number,              // seconds, set when completed
  ratingChange: Number,
  newRating: Number,
  submissions: [SubmissionSchema],
});

const GameSchema = new mongoose.Schema({
  roomId: { type: String, required: true, unique: true },
  hostId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: false },
  status: {
    type: String,
    // starting = everyone is ready and the 3-2-1 countdown is running
    enum: ['waiting', 'starting', 'playing', 'completed'],
    default: 'waiting',
  },
  maxPlayers: { type: Number, default: 4 },
  isPrivate: { type: Boolean, default: false },
  isRated: { type: Boolean, default: false },
  guestOnly: { type: Boolean, default: false },
  players: [PlayerSchema],
  puzzle: {
    words: [String],
    categories: [String],
    connections: [[Number]],
    levels: [Number],
    sourceId: Number,               // NYT puzzle number from the bank
  },
  nextRoomId: String,             // set by play_again: the rematch room
  startedAt: Date,
  completedAt: Date,
  createdAt: { type: Date, default: Date.now },
  statsProcessed: { type: Boolean, default: false },
}, {
  timestamps: true,
});

module.exports = mongoose.model('Game', GameSchema);
