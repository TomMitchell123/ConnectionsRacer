const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const cors = require('cors');
require('dotenv').config();

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
  cors: {
    origin: "http://localhost:3000",
    methods: ["GET", "POST"],
    credentials: true
  }
});

// Game state
let activeGames = new Map();

// Store user stats in memory (replace with database in production)
const userStats = new Map();

app.use(cors({
  origin: 'http://localhost:3000',
  methods: ['GET', 'POST'],
  credentials: true
}));
app.use(express.json());

// Socket.IO connection handling
io.on('connection', (socket) => {
  console.log('New client connected');

  const anonymousId = socket.handshake.query.anonymousId;
  
  // Initialize or load user stats
  if (!userStats.has(anonymousId)) {
    userStats.set(anonymousId, {
      bestTime: Infinity,
      averageTime: 0,
      gamesPlayed: 0,
      gamesWon: 0,
      successRate: 0
    });
  }

  socket.on('startGame', () => {
    const gameId = socket.id;
    activeGames.set(gameId, {
      id: gameId,
      player: socket.id,
      startTime: Date.now()
    });
  });

  socket.on('submitSelection', (data) => {
    const game = activeGames.get(socket.id);
    if (game) {
      // Handle submission logic here
      io.to(socket.id).emit('selectionResult', {
        success: data.correct,
        timeElapsed: Date.now() - game.startTime
      });
    }
  });

  // Handle game completion
  socket.on('gameComplete', (gameData) => {
    const stats = userStats.get(anonymousId);
    // Update stats similar to your localStorage logic
    const newStats = calculateNewStats(stats, gameData);
    userStats.set(anonymousId, newStats);
    
    // Send updated stats back to client
    socket.emit('statsUpdate', newStats);
  });

  socket.on('disconnect', () => {
    console.log('Client disconnected');
    activeGames.delete(socket.id);
  });
});

const PORT = process.env.PORT || 5000;

server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
}); 