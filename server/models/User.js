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

// Hash password before saving
UserSchema.pre('save', async function(next) {
  const user = this;
  
  // Only hash the password if it's modified or new
  if (user.isModified('password')) {
    try {
      // Generate salt
      const salt = await bcrypt.genSalt(10);
      
      // Hash password
      const hash = await bcrypt.hash(user.password, salt);
      
      // Replace plain text password with hash
      user.password = hash;
    } catch (error) {
      return next(error);
    }
  }

  // Check username uniqueness if it's modified
  if (user.isModified('username')) {
    try {
      const existingUser = await this.constructor.findOne({ 
        username: this.username,
        _id: { $ne: this._id } // Exclude the current user
      });
      
      if (existingUser) {
        const error = new Error('Username already exists');
        return next(error);
      }
    } catch (error) {
      return next(error);
    }
  }

  next();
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