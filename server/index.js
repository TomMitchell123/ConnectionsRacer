// Load environment variables
require('dotenv').config();

const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const http = require('http');
const socketIo = require('socket.io');
const passport = require('passport');
require('./config/passport'); // Import passport config

// Import routes
const authRoutes = require('./routes/auth');
const gameRoutes = require('./routes/game');
const userRoutes = require('./routes/userRoutes');
const pingRoutes = require('./routes/pingRoutes');
const dailyChallengeRoutes = require('./routes/dailyChallenge');

// Import socket service
const socketService = require('./services/socketService');

// Sites allowed to call the API. CLIENT_URL stays first so local dev keeps working;
// both the new and old domains are allowed so the move to connectionsracer.com
// does not depend on when CLIENT_URL is changed.
const allowedOrigins = [
  process.env.CLIENT_URL || 'http://localhost:3000',
  'https://connectionsracer.com',
  'https://www.connectionsracer.com',
  'https://connectionracer.com',
  'https://www.connectionracer.com'
];

// Initialize Express app
const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
  cors: {
    origin: allowedOrigins,
    methods: ['GET', 'POST'],
    credentials: true
  },
  path: '/socket.io/',
  // Game events are tiny; refuse anything large.
  maxHttpBufferSize: 16 * 1024
});

// Middleware
app.use(cors({
  origin: allowedOrigins,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization', 'x-auth-token', 'x-guest-id']
}));
app.use(express.json({ limit: '16kb' }));

// Initialize Passport
app.use(passport.initialize());

// Render puts one proxy in front of the app. Trusting exactly that hop makes req.ip the real
// client address, so rate limits apply per visitor instead of to everyone at once.
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'Cross-Origin-Opener-Policy': 'same-origin',
  });
  next();
});


// Connect to MongoDB
const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/connectionsracer';
mongoose.connect(MONGO_URI)
  .then(() => {
    console.log('MongoDB connected successfully');
  })
  .catch(err => {
    console.error('MongoDB connection error:', err);
    // Print more details about the connection string (but hide password)
    const sanitizedUri = MONGO_URI ? 
      MONGO_URI.replace(/:([^@]*)@/, ':****@') : 
      'undefined';
    console.log('Using MongoDB URI:', sanitizedUri);
  });

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/games', gameRoutes);
app.use('/api/users', userRoutes);
app.use('/api/ping', pingRoutes);
app.use('/api/daily', dailyChallengeRoutes);

// Initialize socket service
const socketApi = socketService(io);

// Error handling middleware
app.use((err, req, res, next) => {
  console.error('Server error:', err);
  res.status(500).json({ 
    message: 'Internal Server Error', 
    error: process.env.NODE_ENV === 'development' ? err.message : undefined 
  });
});

// Start server
const PORT = process.env.PORT || 5001;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  // Pull newly published puzzles every few hours (see utils/puzzleBank.js).
  require('./utils/puzzleBank').startAutoRefresh();
  // Practice bots (see services/botService.js). BOTS=0 turns them off.
  require('./services/botService').startBots({ port: PORT, socketApi });
  startKeepAlive();
});

// Render's free plan sleeps after 15 minutes without outside traffic. Calling our own public URL
// goes through Render's proxy, so it counts. RENDER_EXTERNAL_URL is set by Render; KEEP_ALIVE=0 turns it off.
function startKeepAlive() {
  const base = process.env.KEEP_ALIVE_URL || process.env.RENDER_EXTERNAL_URL;
  if (!base || process.env.KEEP_ALIVE === '0') return;
  const url = `${base.replace(/\/+$/, '')}/api/ping`;
  const every = 10 * 60 * 1000;
  setInterval(() => {
    fetch(url, { signal: AbortSignal.timeout(30000) }).catch((e) => console.error('Keep-alive ping failed:', e.message));
  }, every);
  console.log(`Keep-alive: pinging ${url} every 10 minutes`);
} 