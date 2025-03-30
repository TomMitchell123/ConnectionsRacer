const mongoose = require('mongoose');

const PlayerSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: false
  },
  username: {
    type: String
  },
  isGuest: {
    type: Boolean,
    default: false
  },
  guestId: {
    type: String
  },
  position: {
    type: Number,
    required: true
  },
  score: {
    type: Number,
    default: 0
  },
  isReady: {
    type: Boolean,
    default: false
  },
  finishTime: {
    type: Date
  },
  lives: {
    type: Number,
    default: 4
  },
  completedCategories: [String],
  submissions: [{
    words: [String],
    time: Date,
    result: {
      type: String,
      enum: ['correct', 'incorrect'],
      default: 'incorrect'
    },
    categoryName: String,
    oneAway: Boolean
  }],
  categoryTimes: {
    type: Map,
    of: Date,
    default: {}
  }
});

const GroupSchema = new mongoose.Schema({
  category: {
    type: String,
    required: true
  },
  words: {
    type: [String],
    required: true
  },
  difficulty: {
    type: String,
    enum: ['easy', 'medium', 'hard'],
    default: 'medium'
  }
});

const submissionSchema = new mongoose.Schema({
  words: [String],
  time: Date,
  result: {
    type: String,
    enum: ['correct', 'incorrect'],
    default: 'incorrect'
  },
  categoryName: String,
  oneAway: Boolean
});

const GameSchema = new mongoose.Schema({
  roomId: {
    type: String,
    required: true,
    unique: true
  },
  hostId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: false
  },
  status: {
    type: String,
    enum: ['waiting', 'starting', 'playing', 'completed'],
    default: 'waiting'
  },
  maxPlayers: {
    type: Number,
    default: 4
  },
  isPrivate: {
    type: Boolean,
    default: false
  },
  isRated: {
    type: Boolean,
    default: false
  },
  guestOnly: {
    type: Boolean,
    default: false
  },
  players: [{
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: false
    },
    guestId: {
      type: String,
      required: false
    },
    username: String,
    status: {
      type: String,
      enum: ['not-ready', 'ready', 'playing', 'completed'],
      default: 'not-ready'
    },
    isHost: {
      type: Boolean,
      default: false
    },
    score: {
      type: Number,
      default: 0
    },
    lives: {
      type: Number,
      default: 4
    },
    completedCategories: [String],
    completedAt: Date,
    startTime: {
      type: Date
    },
    finishTime: {
      type: Date
    },
    submissions: [{
      words: [String],
      time: Date,
      result: {
        type: String,
        enum: ['correct', 'incorrect'],
        default: 'incorrect'
      },
      categoryName: String,
      oneAway: Boolean
    }],
    categoryTimes: {
      type: Map,
      of: Date,
      default: {}
    }
  }],
  connectionGroups: [GroupSchema],
  puzzle: {
    words: [String],
    categories: [String],
    connections: [[Number]]
  },
  startedAt: Date,
  completedAt: Date,
  createdAt: {
    type: Date,
    default: Date.now 
  },
  statsProcessed: {
    type: Boolean,
    default: false
  }
}, {
  timestamps: true
});

const Game = mongoose.model('Game', GameSchema);

module.exports = Game; 