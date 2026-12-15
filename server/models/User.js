const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const Schema = mongoose.Schema;

const UserSchema = new Schema({
  username: {
    type: String,
    required: true,
    unique: true,
    index: true,
    trim: true,
    minlength: 3
  },
  email: {
    type: String,
    required: false,
    unique: true,
    sparse: true
  },
  googleId: {
    type: String,
    index: true,
    sparse: true
  },
  emailVerified: {
    type: Boolean,
    default: false
  },
  verificationToken: String,
  verificationExpires: Date,
  verificationTokenUsed: {
    type: String
  },
  resetPasswordToken: {
    type: String
  },
  resetPasswordExpires: {
    type: Date
  },
  password: {
    type: String,
    required: true
  },
  // Bumped on password reset; session tokens carrying an older value stop working.
  tokenVersion: {
    type: Number,
    default: 0
  },
  avatar: {
    type: String
  },
  rating: {
    type: Number,
    default: 1000
  },
  gamesPlayed: {
    type: Number,
    default: 0
  },
  gamesWon: {
    type: Number,
    default: 0
  },
  wins: {
    type: Number,
    default: 0
  },
  gameHistory: [
    {
      roomId: String,
      date: Date,
      score: Number,
      completedCategories: Number,
      totalCategories: {
        type: Number,
        default: 4
      },
      result: {
        type: String,
        enum: ['solved', 'failed'],
        default: 'failed'
      },
      timeTaken: Number,
      ratingChange: Number,
      submissions: [{
        words: [String],
        time: Date,
        elapsedSeconds: Number,
        formattedTime: String,
        result: {
          type: String,
          enum: ['correct', 'incorrect'],
          default: 'incorrect'
        },
        categoryName: String,
        oneAway: Boolean
      }]
    }
  ],
  createdAt: {
    type: Date,
    default: Date.now
  }
});

// Hash the password and keep usernames unique before saving.
// Mongoose 9 hooks are plain async functions: throwing an error aborts the save.
UserSchema.pre('save', async function() {
  if (this.isModified('password')) {
    this.password = await bcrypt.hash(this.password, await bcrypt.genSalt(10));
  }
  if (this.isModified('username')) {
    const taken = await this.constructor.exists({ username: this.username, _id: { $ne: this._id } });
    if (taken) throw new Error('Username already exists');
  }
});

// Method to compare passwords
UserSchema.methods.comparePassword = async function(candidatePassword) {
  return await bcrypt.compare(candidatePassword, this.password);
};

// Add this after your existing pre-save hook
UserSchema.post('save', function(doc) {
  console.log(`[DEBUG] User saved: ${doc.username}`, {
    id: doc._id,
    rating: doc.rating,
    gamesPlayed: doc.gamesPlayed,
    wins: doc.wins,
    gameHistoryLength: doc.gameHistory?.length || 0
  });
});

module.exports = mongoose.model('User', UserSchema); 