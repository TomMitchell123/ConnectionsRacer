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
    methods: ["GET", "POST"]
  }
});

// Game state
let activeGames = new Map();

app.use(cors());
app.use(express.json());

// Socket.IO connection handling
io.on('connection', (socket) => {
  console.log('New client connected');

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

  socket.on('disconnect', () => {
    console.log('Client disconnected');
    activeGames.delete(socket.id);
  });
});

const PORT = process.env.PORT || 5000;

server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
}); 