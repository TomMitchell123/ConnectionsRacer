const mongoose = require('mongoose');

// One player's run at one day's puzzle. The unique (date, key) index is the once-per-day rule:
// key is `u:<userId>` for registered players and `g:<guestId>` for guests.
const dailyAttemptSchema = new mongoose.Schema({
  date: { type: String, required: true },
  key: { type: String, required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  guestId: String,
  username: String,
  startedAt: { type: Date, required: true },
  lives: { type: Number, default: 4, min: 0 },
  found: [Number],                  // category indices in the order found
  guesses: [{
    words: [String],
    result: { type: String, enum: ['correct', 'incorrect'] },
    categoryIndex: Number,
    oneAway: Boolean,
    elapsedSeconds: Number,
  }],
  finishedAt: Date,
  completionTime: Number,           // seconds from start to the last guess, server computed
  solved: { type: Boolean, default: false },
}, { timestamps: true });

dailyAttemptSchema.index({ date: 1, key: 1 }, { unique: true });

module.exports = mongoose.model('DailyAttempt', dailyAttemptSchema);
