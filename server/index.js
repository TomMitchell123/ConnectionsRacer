// Load environment variables
require('dotenv').config();

const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const http = require('http');
const socketIo = require('socket.io');
const passport = require('passport');
const cookieParser = require('cookie-parser');
const csrf = require('csurf');
require('./config/passport'); // Import passport config

// Import routes
const authRoutes = require('./routes/auth');
const gameRoutes = require('./routes/game');
const userRoutes = require('./routes/userRoutes');

// Import socket service
const socketService = require('./services/socketService');

// Initialize Express app
const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
  cors: {
    origin: process.env.CLIENT_URL || 'http://localhost:3000',
    methods: ['GET', 'POST']
  }
});

// Middleware
app.use(cors({
  origin: process.env.CLIENT_URL || 'http://localhost:3000',
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization', 'x-auth-token']
}));
app.use(express.json());

// Initialize Passport
app.use(passport.initialize());

// Add cookie parser middleware
app.use(cookieParser());

// Configure CSRF protection
const csrfProtection = csrf({ 
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production', // Only use secure cookies in production
    sameSite: 'strict'
  } 
});

// Debug middleware
app.use((req, res, next) => {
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
app.use('/api/auth', csrfProtection, authRoutes);
app.use('/api/games', csrfProtection, gameRoutes);
app.use('/api/users', csrfProtection, userRoutes);

// Initialize socket service
socketService(io);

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
}); 