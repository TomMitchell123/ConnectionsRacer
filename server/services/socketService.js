const Game = require('../models/Game');
const User = require('../models/User');
const jwt = require('jsonwebtoken');
const { generateConnectionsGame, validateConnection } = require('../utils/gameGenerator');
const ratingService = require('./ratingService');

const activeGames = new Map();
const userSockets = new Map();
const usersInGames = new Map();
const connectedUsers = new Map();
const guestUsers = new Map();

// Lock mechanism to prevent race conditions on room operations
const roomLocks = new Map();

const acquireRoomLock = async (roomId, timeout = 5000) => {
  const startTime = Date.now();
  while (roomLocks.get(roomId)) {
    if (Date.now() - startTime > timeout) {
      console.warn(`Lock timeout for room ${roomId}`);
      return false;
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  roomLocks.set(roomId, true);
  return true;
};

const releaseRoomLock = (roomId) => {
  roomLocks.delete(roomId);
};

// Helper function to generate a unique room ID
const generateRoomId = () => {
  return Math.random().toString(36).substring(2, 8).toUpperCase();
};

// Export a function that takes io as a parameter
module.exports = (io) => {
  // Send updated public games list to all clients
  const broadcastPublicGames = async () => {
    try {
      // Get all public games that are in 'waiting' status
      const publicGames = await Game.find({ 
        isPrivate: false,
        status: 'waiting'
      }).populate('players.userId', 'username');
      
      // Filter out games where all players are ready
      const availableGames = publicGames.filter(game => {
        // If all players are ready, don't include this game
        return !game.players.every(player => player.status === 'ready');
      });
      
      const formattedGames = availableGames.map(game => {
        // Find the host player
        const hostPlayer = game.players.find(player => player.isHost) || game.players[0];
        
        // Determine host name - for guests, use the guestId with Guest_ prefix
        let hostName = 'Unknown';
        if (hostPlayer) {
          if (hostPlayer.userId && hostPlayer.userId.username) {
            hostName = hostPlayer.userId.username;
          } else if (hostPlayer.guestId) {
            hostName = `Guest_${hostPlayer.guestId.substring(0, 6)}`;
          } else if (hostPlayer.username) {
            hostName = hostPlayer.username;
          }
        }
        
        return {
          roomId: game.roomId,
          hostName: hostName,
          players: game.players.map(player => ({
            username: player.userId ? player.userId.username : (player.username || `Guest_${player.guestId?.substring(0, 6)}`),
            rating: player.userId ? player.userId.rating : null,
            status: player.status,
            isHost: player.isHost
          })),
          playerCount: game.players.length,
          isRated: game.isRated,
          guestOnly: game.guestOnly,
          status: 'waiting'
        };
      });
      
      io.emit('public_games', formattedGames);
    } catch (error) {
      console.error('Error broadcasting public games:', error);
    }
  };

  io.on('connection', (socket) => {
    console.log('New client connected:', socket.id);
    
    // Authenticate user
    socket.on('authenticate', async ({ token, isGuest, guestId }) => {
      try {
        console.log('Authentication attempt:', { 
          isGuest: isGuest ? true : undefined, 
          hasToken: token ? true : undefined,
          guestId: guestId || 'none'
        });
        
        let userId;
        
        if (token) {
          // Authenticate with JWT token
          const decoded = jwt.verify(token, process.env.JWT_SECRET);
          console.log('Token decoded:', decoded);
          
          if (!decoded || !decoded.user || !decoded.user.id) {
            socket.emit('auth_error', { message: 'Invalid token' });
            return;
          }
          
          userId = decoded.user.id;
          socket.userId = userId;
          socket.isGuest = false;
          
          // Modified approach for handling existing connections
          const existingSocketId = connectedUsers.get(userId);
          if (existingSocketId && existingSocketId !== socket.id) {
            const existingSocket = io.sockets.sockets.get(existingSocketId);
            
            if (existingSocket) {
              // Instead of forcing disconnect, just notify the previous session
              // and allow both to continue
              console.log(`User ${userId} connected from another location. Notifying previous session.`);
              existingSocket.emit('duplicate_session', { 
                message: 'You are now logged in from another browser or tab.'
              });
              
              // Update the connected users map with the new socket ID
              connectedUsers.set(userId, socket.id);
            } else {
              // If the existing socket is no longer valid, just update the map
              connectedUsers.set(userId, socket.id);
            }
          } else {
            // Set this as the connected socket for this user
            connectedUsers.set(userId, socket.id);
          }
        } else if (isGuest && guestId) {
          // Guest authentication logic remains the same
          userId = guestId;
          socket.userId = userId;
          socket.isGuest = true;
          guestUsers.set(guestId, socket.id);
        } else {
          socket.emit('auth_error', { message: 'Authentication failed' });
          return;
        }
        
        console.log('User authenticated:', {
          userId,
          isGuest: socket.isGuest,
          socketId: socket.id
        });
        
        socket.emit('authenticated', { userId, isGuest: socket.isGuest });
        
        // Check if user was in a game before disconnecting
        if (!socket.isGuest && usersInGames.has(userId)) {
          const { roomId } = usersInGames.get(userId);
          console.log(`User ${userId} was in game ${roomId}, attempting to reconnect`);
          
          // Attempt to reconnect to the game
          const game = await Game.findOne({ roomId });
          if (game) {
            socket.emit('reconnected_to_game', { roomId, game });
          }
        }
      } catch (error) {
        console.error('Authentication error:', error);
        socket.emit('auth_error', { message: 'Authentication failed' });
      }
    });
    
    // Helper function to check if user was in an active game
    const checkForActiveGames = async (socket) => {
      try {
        if (!socket.userId) return;
        
        // Different query approach based on whether this is a guest or registered user
        let query;
        if (socket.isGuest) {
          query = { 'players.guestId': socket.userId };
        } else {
          query = { 'players.userId': socket.userId };
        }
        
        const games = await Game.find(query)
          .populate('hostId', 'username')
          .populate('players.userId', 'username');
        
        if (games.length > 0) {
          // User was in a game, reconnect them
          const game = games[0];
          socket.join(game.roomId);
          socket.gameRoom = game.roomId;
          
          // Update active games map
          if (activeGames.has(game.roomId)) {
            const activeGame = activeGames.get(game.roomId);
            if (!activeGame.sockets.includes(socket.id)) {
              activeGame.sockets.push(socket.id);
            }
            // Important: Update the game object with the latest data
            activeGame.game = game;
            activeGames.set(game.roomId, activeGame);
          } else {
            activeGames.set(game.roomId, {
              game,
              sockets: [socket.id]
            });
          }
          
          // Notify the user they've been reconnected with the latest game state
          socket.emit('reconnected_to_game', {
            roomId: game.roomId,
            game: game
          });
          
          // Also notify other players in the room that this player has reconnected
          socket.to(game.roomId).emit('player_rejoined', {
            game,
            playerId: socket.isGuest ? socket.userId : socket.userId
          });
        }
      } catch (error) {
        console.error('Error checking for active games:', error);
      }
    };
    
    // Create a new game room
    socket.on('create_room', async (options = {}) => {
      try {
        if (!socket.userId) {
          socket.emit('game_error', { message: 'Authentication required' });
          return;
        }
        
        // UPDATED LOGIC: Force guestOnly flag based on user type
        if (socket.isGuest) {
          // Guests can only create guest games
          options.guestOnly = true;
        }
        
        const { isPublic = true, isRated = false, guestOnly = false } = options;
        
        // If the user is a guest, force guestOnly to true
        const isGuestGame = socket.isGuest || guestOnly;
        
        // Guests can't create rated games
        const isRatedGame = isRated && !socket.isGuest;
        
        // Generate a unique room ID
        const roomId = generateRoomId();
        
        // Get user data if not a guest
        let username = null;
        let rating = null;
        
        if (!socket.isGuest) {
          const user = await User.findById(socket.userId);
          if (user) {
            username = user.username;
            rating = user.rating;
          }
        }
        
        // Generate a unique guest name with random characters
        const guestUsername = socket.isGuest 
          ? `Guest_${socket.userId.substring(0, 6)}`
          : username;
        
        // Create a new game in the database
        const game = new Game({
          roomId,
          hostId: socket.isGuest ? null : socket.userId,
          isPrivate: !isPublic,
          isRated: isRatedGame,
          guestOnly: isGuestGame,
          status: 'waiting',
          maxPlayers: 4,
          players: [{
            userId: socket.isGuest ? null : socket.userId,
            guestId: socket.isGuest ? socket.userId : null,
            username: guestUsername,
            rating: socket.isGuest ? null : rating,
            status: 'not-ready',
            isHost: true
          }]
        });
        
        await game.save();
        
        // Join the socket to the room
        socket.join(roomId);
        socket.gameRoom = roomId;
        
        // Add to active games
        activeGames.set(roomId, {
          game,
          sockets: [socket.id]
        });
        
        // Notify the client
        socket.emit('room_created', { 
          roomId, 
          game: {
            roomId,
            isPrivate: !isPublic,
            isRated: isRatedGame,
            guestOnly: isGuestGame,
            status: 'waiting',
            players: game.players
          }
        });
        
        // Broadcast updated public games if the game is public
        if (isPublic) {
          broadcastPublicGames();
        }

        // Update public games list for all clients
        const publicGames = await Game.find({ isPrivate: false, status: 'waiting' })
          .populate('hostId', 'username')
          .populate('players.userId', 'username');

        io.emit('public_games_update', { games: publicGames });

        if (!socket.isGuest) {
          usersInGames.set(socket.userId, { roomId, socketId: socket.id });
        }
      } catch (error) {
        console.error('Error creating room:', error);
        socket.emit('game_error', { message: 'Error creating room' });
      }
    });
    
    // Join an existing game room
    socket.on('join_room', async ({ roomId }) => {
      // Acquire lock to prevent race conditions
      const lockAcquired = await acquireRoomLock(roomId);
      if (!lockAcquired) {
        socket.emit('game_error', { message: 'Server busy, please try again' });
        return;
      }
      
      try {
        if (!socket.userId) {
          socket.emit('game_error', { message: 'Authentication required' });
          releaseRoomLock(roomId);
          return;
        }
        
        console.log(`Player ${socket.userId} joining room ${roomId}`);
        
        // Check if user is already in a different game
        if (!socket.isGuest && usersInGames.has(socket.userId)) {
          const currentGame = usersInGames.get(socket.userId);
          if (currentGame.roomId !== roomId) {
            socket.emit('game_error', { message: 'You are already in a game. Please leave your current game before joining another one.' });
            releaseRoomLock(roomId);
            return;
          }
        }
        
        // Get the game from the database with fresh data
        const game = await Game.findOne({ roomId });
        
        if (!game) {
          socket.emit('game_error', { message: 'Game not found' });
          releaseRoomLock(roomId);
          return;
        }
        
        // Check if the game is in countdown or has already started
        if (game.status === 'countdown' || game.status === 'in_progress' || game.status === 'playing') {
          socket.emit('game_error', { message: 'Game has already started' });
          releaseRoomLock(roomId);
          return;
        }
        
        // Check if the game is full
        if (game.players.length >= game.maxPlayers) {
          socket.emit('game_error', { message: 'Game is full' });
          releaseRoomLock(roomId);
          return;
        }
        
        // Check if player is already in the game
        const existingPlayerIndex = game.players.findIndex(p => {
          if (socket.isGuest) {
            return p.guestId === socket.userId;
          } else {
            return p.userId && (p.userId.toString() === socket.userId.toString());
          }
        });
        
        if (existingPlayerIndex !== -1) {
          console.log(`Player ${socket.userId} is already in game ${roomId}, just rejoining socket`);
          
          // Player is already in the game, just rejoin the socket room
          socket.join(roomId);
          socket.gameRoom = roomId;
          
          // Track this user in the game
          if (!socket.isGuest) {
            usersInGames.set(socket.userId, { roomId, socketId: socket.id });
          }
          
          // Add socket to active games tracking
          const activeGame = activeGames.get(roomId);
          if (activeGame) {
            if (!activeGame.sockets.includes(socket.id)) {
              activeGame.sockets.push(socket.id);
            }
          } else {
            activeGames.set(roomId, {
              game,
              sockets: [socket.id]
            });
          }
          
          // Important: Emit the current game state to this player
          socket.emit('room_joined', { roomId, game });
          
          // Also notify other players that this player has rejoined
          socket.to(roomId).emit('player_rejoined', { 
            game,
            playerId: socket.userId
          });
          
          releaseRoomLock(roomId);
          return;
        }
        
        // Get user data if not a guest
        let username = null;
        let rating = null;
        
        if (!socket.isGuest) {
          const user = await User.findById(socket.userId);
          if (user) {
            username = user.username;
            rating = user.rating;
          }
        }
        
        // For guests, use a consistent naming pattern with their ID
        // This ensures the same guest always gets the same name
        const guestUsername = socket.isGuest 
          ? `Guest_${socket.userId.substring(0, 6)}`
          : username;
        
        // Use findOneAndUpdate with $push for atomic operation
        const updatedGame = await Game.findOneAndUpdate(
          { 
            roomId, 
            status: 'waiting',
            $expr: { $lt: [{ $size: '$players' }, '$maxPlayers'] }
          },
          {
            $push: {
              players: {
                userId: socket.isGuest ? null : socket.userId,
                guestId: socket.isGuest ? socket.userId : null,
                username: guestUsername,
                rating: socket.isGuest ? null : rating,
                status: 'not-ready',
                isHost: false,
                lives: 4,
                completedCategories: [],
                submissions: []
              }
            }
          },
          { new: true }
        );
        
        if (!updatedGame) {
          socket.emit('game_error', { message: 'Could not join game - it may be full or started' });
          releaseRoomLock(roomId);
          return;
        }
        
        // Join the socket to the room
        socket.join(roomId);
        socket.gameRoom = roomId;
        
        // Add to active games
        const activeGame = activeGames.get(roomId);
        if (activeGame) {
          activeGame.game = updatedGame;
          if (!activeGame.sockets.includes(socket.id)) {
            activeGame.sockets.push(socket.id);
          }
        } else {
          activeGames.set(roomId, {
            game: updatedGame,
            sockets: [socket.id]
          });
        }
        
        // Notify the player they've joined
        socket.emit('room_joined', { roomId, game: updatedGame });
        
        // Notify other players in the room
        socket.to(roomId).emit('player_joined', { 
          game: updatedGame,
          playerId: socket.userId
        });
        
        // Update tracking for this user
        if (!socket.isGuest) {
          usersInGames.set(socket.userId, { roomId, socketId: socket.id });
        }
        
        // Broadcast updated public games if the game is public
        if (!updatedGame.isPrivate) {
          broadcastPublicGames();
        }
        
        releaseRoomLock(roomId);
      } catch (error) {
        console.error('Error joining room:', error);
        socket.emit('game_error', { message: 'Failed to join game' });
        releaseRoomLock(roomId);
      }
    });
    
    // Leave room
    socket.on('leave_room', async ({ roomId }) => {
      // Acquire lock to prevent race conditions
      const lockAcquired = await acquireRoomLock(roomId);
      if (!lockAcquired) {
        socket.emit('game_error', { message: 'Server busy, please try again' });
        return;
      }
      
      try {
        if (!socket.userId || !roomId) {
          console.log('Invalid leave_room request: missing userId or roomId');
          socket.emit('leave_room_confirmed', { roomId, success: false });
          releaseRoomLock(roomId);
          return;
        }
        
        console.log(`Player ${socket.userId} leaving room ${roomId}`);
        
        // Set a flag to prevent race conditions
        socket.isLeavingRoom = true;
        
        // Find the game with the latest data
        const game = await Game.findOne({ roomId });
        
        if (!game) {
          console.log(`Game ${roomId} not found when player ${socket.userId} tried to leave`);
          // Clean up socket state even if game not found
          socket.leave(roomId);
          socket.gameRoom = null;
          
          // Remove from tracking maps
          if (!socket.isGuest) {
            usersInGames.delete(socket.userId);
          }
          
          // Send confirmation to client
          socket.emit('leave_room_confirmed', { roomId, success: true });
          socket.isLeavingRoom = false;
          releaseRoomLock(roomId);
          return;
        }
        
        // Build the query to find and remove player atomically
        const playerQuery = socket.isGuest 
          ? { 'players.guestId': socket.userId }
          : { 'players.userId': socket.userId };
        
        // Use findOneAndUpdate with $pull for atomic removal
        const updatedGame = await Game.findOneAndUpdate(
          { roomId, ...playerQuery },
          {
            $pull: {
              players: socket.isGuest 
                ? { guestId: socket.userId }
                : { userId: socket.userId }
            }
          },
          { new: true }
        );
        
        if (updatedGame) {
          console.log(`Player ${socket.userId} removed from game ${roomId}`);
          
          // If no players left, delete the game
          if (updatedGame.players.length === 0) {
            console.log(`Deleting game ${roomId} as no players remain`);
            await Game.deleteOne({ roomId });
            activeGames.delete(roomId);
          } else {
            // If the host left, assign a new host
            const hasHost = updatedGame.players.some(p => p.isHost);
            if (!hasHost && updatedGame.players.length > 0) {
              console.log(`Assigning new host in game ${roomId}`);
              await Game.findOneAndUpdate(
                { roomId },
                { $set: { 'players.0.isHost': true } }
              );
              updatedGame.players[0].isHost = true;
            }
            
            // Update active games
            const activeGame = activeGames.get(roomId);
            if (activeGame) {
              activeGame.game = updatedGame;
              activeGame.sockets = activeGame.sockets.filter(id => id !== socket.id);
            }
            
            // Notify other players
            io.to(roomId).emit('player_left', { 
              game: updatedGame,
              playerId: socket.userId
            });
          }
        } else {
          console.log(`Player ${socket.userId} not found in game ${roomId}`);
        }
        
        // Leave the socket room
        socket.leave(roomId);
        socket.gameRoom = null;
        
        // Remove socket from active games
        const activeGame = activeGames.get(roomId);
        if (activeGame) {
          activeGame.sockets = activeGame.sockets.filter(id => id !== socket.id);
          if (activeGame.sockets.length === 0 && (!updatedGame || updatedGame.players.length === 0)) {
            console.log(`Removing game ${roomId} from activeGames as no sockets remain`);
            activeGames.delete(roomId);
          }
        }

        // Update public games list for all clients
        broadcastPublicGames();

        // Always remove from usersInGames when leaving a room
        if (!socket.isGuest && socket.userId) {
          // Check if this user is in this specific game before removing
          const userGameInfo = usersInGames.get(socket.userId);
          if (userGameInfo && userGameInfo.roomId === roomId) {
            console.log(`Removing user ${socket.userId} from usersInGames tracking`);
            usersInGames.delete(socket.userId);
          }
        }
        
        // Send confirmation to client
        socket.emit('leave_room_confirmed', { roomId, success: true });
        
        console.log(`Player ${socket.userId} successfully left room ${roomId}`);
        socket.isLeavingRoom = false;
        releaseRoomLock(roomId);
      } catch (error) {
        console.error('Error leaving room:', error);
        socket.emit('game_error', { message: 'Failed to leave room' });
        
        // Still send confirmation to prevent client from getting stuck
        socket.emit('leave_room_confirmed', { roomId, success: false });
        socket.isLeavingRoom = false;
        releaseRoomLock(roomId);
      }
    });
    
    // Toggle ready status
    socket.on('toggle_ready', async ({ roomId }) => {
      try {
        if (!socket.userId) {
          socket.emit('game_error', { message: 'Authentication required' });
          return;
        }
        
        // Find the game
        const game = await Game.findOne({ roomId });
        if (!game) {
          socket.emit('game_error', { message: 'Game not found' });
          return;
        }
        
        // Find the player
        const playerIndex = game.players.findIndex(p => {
          if (socket.isGuest) {
            return p.guestId === socket.userId;
          } else {
            return p.userId && p.userId.toString() === socket.userId;
          }
        });
        
        if (playerIndex === -1) {
          socket.emit('game_error', { message: 'Player not found in game' });
          return;
        }
        
        // Toggle ready status
        game.players[playerIndex].status = 
          game.players[playerIndex].status === 'ready' ? 'not-ready' : 'ready';
        
        await game.save();
        
        console.log('Game saved with updated player status');
        
        // Notify all players in the room
        io.to(roomId).emit('game_update', { 
          game: {
            roomId,
            isPrivate: game.isPrivate,
            isRated: game.isRated,
            guestOnly: game.guestOnly,
            status: game.status,
            players: game.players
          }
        });
        
        // Check if all players are ready
        const allPlayersReady = game.players.every(player => player.status === 'ready');
        
        if (allPlayersReady) {
          console.log('All players ready, starting game countdown');
          
          // If this is a public game, remove it from public games list
          if (!game.isPrivate) {
            broadcastPublicGames();
          }
          
          // Start countdown
          let count = 3;
          const countdownInterval = setInterval(async () => {
            io.to(roomId).emit('game_countdown', { count });
            count--;
            
            if (count < 0) {
              clearInterval(countdownInterval);
              
              // Generate puzzle
              const puzzle = generatePuzzle();
              
              // Update game status to 'playing' (which is a valid enum value)
              game.status = 'playing';
              game.startedAt = new Date();
              game.puzzle = puzzle;
              await game.save();
              console.log(`Game started: ${roomId} at ${game.startedAt}`);
              
              // Notify all players
              io.to(roomId).emit('game_start', {
                roomId,
                puzzle
              });
              
              // Broadcast updated public games to remove this game from the list
              if (!game.isPrivate) {
                broadcastPublicGames();
              }
            }
          }, 1000);
        }
        
        // Broadcast updated public games if the game is public
        if (!game.isPrivate) {
          broadcastPublicGames();
        }

        // Update public games list for all clients
        const publicGames = await Game.find({ isPrivate: false, status: 'waiting' })
          .populate('hostId', 'username')
          .populate('players.userId', 'username');

        io.emit('public_games_update', { games: publicGames });
      } catch (error) {
        console.error('Toggle ready error:', error);
        socket.emit('game_error', { message: `Failed to update ready status: ${error.message}` });
      }
    });
    
    // Rejoin room
    socket.on('rejoin_room', async ({ roomId, guestId }) => {
      try {
        if (!socket.userId) {
          socket.emit('game_error', { message: 'Authentication required' });
          return;
        }
        
        console.log(`Player attempting to rejoin room ${roomId} with ID ${socket.userId} (guest: ${socket.isGuest})`);
        
        // Find the game
        const game = await Game.findOne({ roomId });
        if (!game) {
          socket.emit('game_error', { message: 'Game not found' });
          return;
        }
        
        // Check if player was already in the game
        const existingPlayerIndex = game.players.findIndex(p => 
          (socket.isGuest && p.guestId === guestId) || 
          (!socket.isGuest && p.userId && p.userId.toString() === socket.userId)
        );
        
        if (existingPlayerIndex === -1) {
          // If player wasn't in the game, treat as a normal join
          // If game is in progress, don't allow new joins
          if (game.status !== 'waiting') {
            socket.emit('game_error', { message: 'Game already in progress or completed' });
            return;
          }
          socket.emit('game_error', { message: 'You were not in this game' });
          return;
        }
        
        // Update the player's socket ID if they're a guest
        if (socket.isGuest && guestId) {
          game.players[existingPlayerIndex].socketId = socket.id;
        }
        
        await game.save();
        
        // Join the socket to the room
        socket.join(roomId);
        socket.gameRoom = roomId;
        
        // Update active games tracking
        const activeGame = activeGames.get(roomId);
        if (activeGame) {
          // Update the game object
          activeGame.game = game;
          
          // Update or add the socket ID
          if (!activeGame.sockets.includes(socket.id)) {
            activeGame.sockets.push(socket.id);
          }
        } else {
          // If the game isn't in active games for some reason, add it
          activeGames.set(roomId, {
            game,
            sockets: [socket.id]
          });
        }
        
        // Notify the player they've rejoined
        socket.emit('room_joined', { 
          roomId, 
          game,
          message: 'Rejoined game successfully' 
        });
        
        // Notify other players
        socket.to(roomId).emit('player_rejoined', { 
          game,
          playerId: socket.isGuest ? guestId : socket.userId
        });
        
        // Broadcast updated public games if the game is public
        if (!game.isPrivate) {
          broadcastPublicGames();
        }

        // Update public games list for all clients
        const publicGames = await Game.find({ isPrivate: false, status: 'waiting' })
          .populate('hostId', 'username')
          .populate('players.userId', 'username');

        io.emit('public_games_update', { games: publicGames });
      } catch (error) {
        console.error('Error rejoining room:', error);
        socket.emit('game_error', { message: 'Error rejoining game' });
      }
    });
    
    // Get public games
    socket.on('get_public_games', async () => {
      try {
        console.log('Client requested public games list');
        
        // Fetch the latest public games
        const publicGames = await Game.find({ 
          isPrivate: false, 
          status: 'waiting' 
        })
          .populate('hostId', 'username')
          .populate('players.userId', 'username')
          .sort({ createdAt: -1 })
          .limit(10);
        
        // Send only to the requesting client
        socket.emit('public_games', publicGames);
      } catch (error) {
        console.error('Error fetching public games:', error);
        socket.emit('game_error', { message: 'Failed to fetch public games' });
      }
    });
    
    // Get game state
    socket.on('get_game_state', async ({ roomId }) => {
      try {
        console.log(`Player requesting game state for room ${roomId}`);
        
        // Find the game
        const game = await Game.findOne({ roomId })
          .populate('hostId', 'username')
          .populate('players.userId', 'username');
        
        if (!game) {
          socket.emit('game_error', { message: 'Game not found' });
          return;
        }
        
        // Join the socket to the room if not already joined
        socket.join(roomId);
        socket.gameRoom = roomId;
        
        // Find the current player
        let currentPlayer = null;
        if (socket.isGuest) {
          currentPlayer = game.players.find(p => p.guestId === socket.userId);
        } else {
          currentPlayer = game.players.find(p => p.userId && p.userId.toString() === socket.userId);
        }
        
        // Update active games tracking WITHOUT modifying the game state
        if (activeGames.has(roomId)) {
          const activeGame = activeGames.get(roomId);
          if (!activeGame.sockets.includes(socket.id)) {
            activeGame.sockets.push(socket.id);
          }
          // Don't update the game object here
          activeGames.set(roomId, {
            game: activeGame.game,  // Keep the existing game object
            sockets: activeGame.sockets
          });
        } else {
          activeGames.set(roomId, {
            game,
            sockets: [socket.id]
          });
        }
        
        // Prepare found groups data for the current player
        const foundGroups = [];

        if (currentPlayer && currentPlayer.completedCategories) {
          // Make sure completedCategories exists and is an array before iterating
          if (Array.isArray(currentPlayer.completedCategories) && currentPlayer.completedCategories.length > 0) {
            currentPlayer.completedCategories.forEach(categoryIndex => {
              if (game.puzzle && game.puzzle.connections && game.puzzle.categories) {
                // Handle both string category names and numeric indices
                let index = categoryIndex;
                if (typeof categoryIndex === 'string') {
                  // If it's a string (category name), find its index
                  index = game.puzzle.categories.findIndex(c => c === categoryIndex);
                  if (index === -1) return; // Skip if category name not found
                }
                
                // Make sure the index is valid
                if (index >= 0 && index < game.puzzle.connections.length) {
                  const connection = game.puzzle.connections[index];
                  if (Array.isArray(connection)) {
                    const categoryWords = connection.map(wordIndex => {
                      // Make sure the word index is valid
                      if (wordIndex >= 0 && wordIndex < game.puzzle.words.length) {
                        return game.puzzle.words[wordIndex];
                      }
                      return null;
                    }).filter(word => word !== null);
                    
                    foundGroups.push({
                      categoryIndex: index,
                      categoryName: game.puzzle.categories[index],
                      words: categoryWords
                    });
                  }
                }
              }
            });
          }
        }
        
        // Send the current game state to the client with properly formatted player data
        socket.emit('game_state', { 
          roomId, 
          game: {
            ...game.toObject(),
            players: game.players.map(player => {
              // Get username from either userId object or direct username field
              let username = player.username;
              if (player.userId && typeof player.userId === 'object' && player.userId.username) {
                username = player.userId.username;
              } else if (player.guestId) {
                username = `Guest_${player.guestId.substring(0, 6)}`;
              }
              
              // Convert category names to indices if needed
              let completedCats = player.completedCategories || [];
              if (completedCats.length > 0 && typeof completedCats[0] === 'string') {
                // If categories are stored as strings, convert to indices
                completedCats = completedCats.map(catName => 
                  game.puzzle.categories.findIndex(c => c === catName)
                ).filter(idx => idx !== -1);
              }
              
              // Check if this is the current player to include their submissions
              const isCurrentPlayer = (socket.isGuest && player.guestId === socket.userId) || 
                                     (!socket.isGuest && player.userId && player.userId.toString() === socket.userId);
              
              // Ensure submissions have consistent time format for both guest and registered users
              const formattedSubmissions = player.submissions ? player.submissions.map(sub => {
                // Calculate elapsed time since game start if not already present
                let elapsedSeconds = sub.elapsedSeconds || null;
                if (!elapsedSeconds && game.startedAt && sub.time) {
                  const gameStartTime = new Date(game.startedAt);
                  const submissionTime = new Date(sub.time);
                  elapsedSeconds = (submissionTime - gameStartTime) / 1000;
                }
                
                return {
                  words: sub.words,
                  time: sub.time,
                  elapsedSeconds: elapsedSeconds,
                  formattedTime: elapsedSeconds ? formatTime(elapsedSeconds) : "--:--",
                  result: sub.result,
                  categoryName: sub.categoryName,
                  oneAway: sub.oneAway || false
                };
              }) : [];
              
              return {
                userId: player.userId ? (typeof player.userId === 'object' ? player.userId._id : player.userId) : null,
                guestId: player.guestId,
                username: username,
                status: player.status,
                isHost: player.isHost,
                lives: typeof player.lives === 'number' ? player.lives : 4,
                completedCategories: completedCats,
                submissions: isCurrentPlayer ? formattedSubmissions : []
              };
            }),
            foundGroups
          }
        });
        
      } catch (error) {
        console.error('Error getting game state:', error);
        socket.emit('game_error', { message: 'Error retrieving game state' });
      }
    });
    
    // Handle connection submission
    socket.on('submit_connection', async ({ roomId, words, submissionTime }) => {
      try {
        if (!socket.userId) {
          socket.emit('game_error', { message: 'Authentication required' });
          return;
        }
        
        console.log(`[DEBUG] SUBMISSION: Player ${socket.userId} submitted words:`, words);
        
        // Find the game
        const game = await Game.findOne({ roomId });
        if (!game) {
          socket.emit('game_error', { message: 'Game not found' });
          return;
        }
        
        // Find the player
        const playerIndex = game.players.findIndex(p => {
          if (socket.isGuest) {
            return p.guestId === socket.userId;
          } else {
            return p.userId && p.userId.toString() === socket.userId;
          }
        });
        
        if (playerIndex === -1) {
          socket.emit('game_error', { message: 'Player not found in this game' });
          return;
        }
        
        const player = game.players[playerIndex];
        console.log(`[DEBUG] SUBMISSION: Found player at index ${playerIndex}:`, {
          userId: player.userId,
          submissions: player.submissions ? player.submissions.length : 'none'
        });
        
        // Create a submission record with the current time
        const submission = {
          words: words,
          time: new Date(),
          elapsedSeconds: submissionTime, // Store the client-provided elapsed time
          result: 'incorrect'
        };
        
        // Initialize submissions array if it doesn't exist
        if (!player.submissions) {
          player.submissions = [];
        }
        
        // Add the submission
        player.submissions.push(submission);
        console.log(`[DEBUG] SUBMISSION: Added submission at time ${submission.time}`);
        
        // Save the game to persist the submission
        await game.save();
        console.log(`[DEBUG] SUBMISSION: Saved game with new submission`);
        
        // Check if game is in playing state
        if (game.status !== 'playing') {
          socket.emit('game_error', { message: 'Game is not in playing state' });
          return;
        }
        
        // Use the updated validation function
        const isValidConnection = validateConnection(words, game.puzzle);
        
        console.log('Checking connection for words:', words);
        console.log('Against connections:', game.puzzle.connections);
        
        // If it's not valid but it's "one away", update the submission record
        if (!isValidConnection.valid && isValidConnection.oneAway) {
          // Find the submission we just added and update it with oneAway flag
          const submissionIndex = player.submissions.length - 1;
          player.submissions[submissionIndex].oneAway = true;
          
          // Save the game to persist the oneAway property
          await game.save();
        }
        
        if (isValidConnection.valid) {
          // Get the category index
          const categoryIndex = isValidConnection.categoryIndex;
          
          // Get the category name
          const categoryName = game.puzzle.categories[categoryIndex];
          
          // Check if player already found this category
          const alreadyFound = player.completedCategories && 
                              player.completedCategories.includes(categoryIndex);
          
          if (alreadyFound) {
            socket.emit('game_error', { message: 'You already found this category' });
            return;
          }
          
          // Initialize completedCategories if it doesn't exist
          if (!player.completedCategories) {
            player.completedCategories = [];
          }
          
          // Add the category name to completedCategories if not already there
          if (!player.completedCategories.includes(categoryName)) {
            player.completedCategories.push(categoryName);
            console.log(`[DEBUG] Player ${player.username} completed category: ${categoryName}`);
            console.log(`[DEBUG] Player now has ${player.completedCategories.length} completed categories`);
          }
          
          // Update player's score
          player.score += 100;
          
          // Calculate progress (0-100%)
          const progress = (player.completedCategories.length / 4) * 100;
          
          // Save the game
          await game.save();
          
          // Notify the player of success
          socket.emit('connection_correct', {
            categoryIndex,
            categoryName,
            words: isValidConnection.words // Use the words from the validation result
          });
          
          // Notify all players about progress
          io.to(roomId).emit('player_progress', {
            playerId: socket.userId,
            progress
          });
          
          // Notify all players about the completed category
          io.to(roomId).emit('category_completed', {
            playerId: socket.userId,
            categoryIndex,
            categoryName,
            words: isValidConnection.words // Use the words from the validation result
          });
          
          // Check if player has completed all categories
          if (player.completedCategories.length === 4) {
            console.log(`[DEBUG] Player ${socket.userId} has completed all categories`);
            // Player has won
            player.status = 'completed';
            player.completedAt = new Date();
            player.finishTime = new Date();
            
            // Calculate time taken in seconds
            const timeTaken = (player.finishTime - player.startTime) / 1000;
            console.log(`[DEBUG] Player completed in ${timeTaken} seconds`);
            
            // Save the game
            await game.save();
            
            // Notify all players
            io.to(roomId).emit('player_completed', {
              playerId: socket.userId,
              username: player.username || `Guest_${player.guestId?.substring(0, 6)}`,
              score: player.score,
              timeTaken: timeTaken,
              submissions: player.submissions || []
            });
            
            // Check if all players have completed
            const allCompleted = game.players.every(p => 
              p.status === 'completed' || p.lives <= 0
            );
            
            console.log(`[DEBUG] All players completed or out of lives: ${allCompleted}`);
            
            if (allCompleted) {
              console.log(`[DEBUG] All players have completed or are out of lives, triggering game completion for room ${roomId}`);
              // Game is over
              game.status = 'completed';
              game.completedAt = new Date();
              await game.save();
              
              // Notify all players
              io.to(roomId).emit('game_completed', {
                game,
                players: game.players.map(p => ({
                  userId: p.userId,
                  guestId: p.guestId,
                  username: p.username || `Guest_${p.guestId?.substring(0, 6)}`,
                  score: p.score,
                  lives: p.lives,
                  completedCategories: p.completedCategories || [],
                  timeTaken: p.timeTaken
                }))
              });
              
              // Explicitly trigger the game_completed handler
              console.log(`[DEBUG] Explicitly triggering game_completed handler for room ${roomId}`);
              socket.emit('game_completed', { roomId });
            }
          }
          
          // Update the last submission to mark it as correct
          const lastSubmissionIndex = player.submissions.length - 1;
          if (lastSubmissionIndex >= 0) {
            player.submissions[lastSubmissionIndex].result = 'correct';
            player.submissions[lastSubmissionIndex].categoryName = categoryName;
            player.submissions[lastSubmissionIndex].oneAway = isValidConnection.oneAway || false;
            // Ensure we preserve the elapsed seconds
            if (submissionTime && !player.submissions[lastSubmissionIndex].elapsedSeconds) {
              player.submissions[lastSubmissionIndex].elapsedSeconds = submissionTime;
            }
            console.log(`[DEBUG] SUBMISSION: Updated last submission as correct for category: ${categoryName}`);
            await game.save();
          }

          // Add this in the submission processing section
          console.log(`[DEBUG] Processing submission for game history:`, {
            gameStartTime: game.startedAt,
            submissionTime: submission.time,
            elapsedSeconds: (submission.time - game.startedAt) / 1000,
            formattedTime: (submission.time - game.startedAt) / 1000 ? formatTime((submission.time - game.startedAt) / 1000) : "--:--"
          });
        } else {
          // Incorrect connection
          // Reduce player's lives
          player.lives -= 1;
          
          // Save the game
          await game.save();
          
          // Notify the player with one-away information if applicable
          socket.emit('connection_incorrect', {
            message: isValidConnection.message || 'Incorrect connection',
            oneAway: isValidConnection.oneAway || false
          });
          
          // Notify all players about lives
          io.to(roomId).emit('player_lives', {
            playerId: socket.userId,
            lives: player.lives
          });
          
          // Check if player is out of lives
          if (player.lives <= 0) {
            socket.emit('player_out', {
              message: 'You are out of lives'
            });
            
            // Check if all players are out
            const allOut = game.players.every(p => 
              p.status === 'completed' || p.lives <= 0
            );
            
            if (allOut) {
              // Game is over
              game.status = 'completed';
              game.completedAt = new Date();
              await game.save();
              
              // Notify all players
              io.to(roomId).emit('game_completed', {
                players: game.players.map(p => ({
                  userId: p.userId,
                  guestId: p.guestId,
                  username: p.username || `Guest_${p.guestId?.substring(0, 6)}`,
                  score: p.score,
                  lives: p.lives,
                  completedCategories: p.completedCategories || [],
                  timeTaken: p.timeTaken
                }))
              });
            }
          }
        }

        // Update public games list for all clients
        const publicGames = await Game.find({ isPrivate: false, status: 'waiting' })
          .populate('hostId', 'username')
          .populate('players.userId', 'username');

        io.emit('public_games_update', { games: publicGames });

        // Add this code after a player successfully completes all categories
        if (player.completedCategories && player.completedCategories.length === game.puzzle.categories.length) {
          console.log(`Player ${player.username || player.userId} completed all categories`);
          
          // Update player status to completed
          player.status = 'completed';
          player.finishTime = new Date();
          await game.save();
          
          // Check if all players have completed or are out of lives
          const allCompleted = game.players.every(p => 
            p.status === 'completed' || p.lives <= 0
          );
          
          if (allCompleted) {
            console.log(`All players have completed or are out of lives, triggering game completion for room ${roomId}`);
            // Emit game_completed event to trigger stats update
            io.to(roomId).emit('game_completed', { roomId });
            socket.emit('game_completed', { roomId });
          }
        }

        // Update the shouldCompleteGame function
        const shouldCompleteGame = (game) => {
          // Only complete the game when ALL players have either:
          // 1. Found all categories, OR
          // 2. Run out of lives
          
          return game.players.every(player => {
            // Check if player has found all categories
            const foundAllCategories = player.completedCategories && 
                                      Array.isArray(player.completedCategories) && 
                                      player.completedCategories.length >= (game.categories ? game.categories.length : 4);
            
            // Check if player has run out of lives
            const outOfLives = typeof player.lives === 'number' && player.lives <= 0;
            
            // Player is "done" if they've either found all categories or run out of lives
            const isDone = foundAllCategories || outOfLives;
            
            console.log(`[DEBUG] Player ${player.username || player.userId} status: foundAllCategories=${foundAllCategories}, outOfLives=${outOfLives}, isDone=${isDone}`);
            
            return isDone;
          });
        };

        // Then check if game should be completed
       
        if (game) {
          console.log(`[DEBUG] Checking if game ${roomId} should be completed`);
          console.log(`[DEBUG] Game status: ${game.status}, Players: ${game.players.length}`);
          
          // Log player states
          game.players.forEach(player => {
            console.log(`[DEBUG] Player ${player.username || player.userId}: lives=${player.lives}, completedCategories=${player.completedCategories?.length || 0}`);
          });
          
          const shouldComplete = shouldCompleteGame(game);
          console.log(`[DEBUG] Should complete game: ${shouldComplete}`);
          
          if (shouldComplete) {
            console.log(`[DEBUG] Game completed, triggering stats update for room ${roomId}`);
            await handleGameCompletion(roomId);
          } else {
            console.log(`[DEBUG] Game not yet complete for room ${roomId}`);
          }
        }
      } catch (error) {
        console.error('Error handling connection submission:', error);
        // Send error to client
        socket.emit('game_error', { message: 'Server error processing your submission' });
      }
    });
    
    // Disconnect handler
    socket.on('disconnect', async () => {
      console.log('Client disconnected:', socket.id);
      
      // If this was a registered user, remove from userSockets
      if (!socket.isGuest && socket.userId) {
        // Only remove from userSockets if this is the current socket for this user
        if (userSockets.get(socket.userId) === socket.id) {
          userSockets.delete(socket.userId);
        }
        
        // NEW: Check if user was in a game and handle it properly
        if (usersInGames.has(socket.userId)) {
          const { roomId } = usersInGames.get(socket.userId);
          
          // Only handle game cleanup if we have a roomId
          if (roomId) {
            console.log(`User ${socket.userId} disconnected while in game ${roomId}`);
            
            try {
              // Find the game
              const game = await Game.findOne({ roomId });
              
              if (game) {
                // Don't remove the player immediately on disconnect
                // This allows them to reconnect
                
                // But update the active games tracking
                const activeGame = activeGames.get(roomId);
                if (activeGame) {
                  activeGame.sockets = activeGame.sockets.filter(id => id !== socket.id);
                  
                  // If this was the last socket for this game, we might want to set a timeout
                  // to clean up if the user doesn't reconnect within a certain period
                  if (activeGame.sockets.length === 0) {
                    console.log(`No active sockets left for game ${roomId}, but keeping game alive for reconnection`);
                  }
                }
              }
            } catch (error) {
              console.error('Error handling disconnect for user in game:', error);
            }
          }
        }
      }
      
      // Remove socket from any active games
      if (socket.gameRoom) {
        const activeGame = activeGames.get(socket.gameRoom);
        if (activeGame) {
          activeGame.sockets = activeGame.sockets.filter(id => id !== socket.id);
        }
      }
    });

    // Fix the start_game handler to properly initialize the puzzle
    socket.on('start_game', async ({ roomId }) => {
      try {
        // Find the game
        const game = await Game.findOne({ roomId });
        if (!game) {
          socket.emit('game_error', { message: 'Game not found' });
          return;
        }
        
        // Check if all players are ready
        const allReady = game.players.every(player => player.status === 'ready');
        if (!allReady) {
          socket.emit('game_error', { message: 'Not all players are ready' });
          return;
        }
        
        console.log('All players ready, starting game countdown');
        
        // Start countdown
        let countdown = 3;
        const countdownInterval = setInterval(async () => {
          io.to(roomId).emit('game_countdown', { countdown });
          countdown--;
          
          if (countdown < 0) {
            clearInterval(countdownInterval);
            
            // Generate puzzle using the imported function
            const puzzle = generateConnectionsGame();
            
            // Verify puzzle structure is complete
            if (!puzzle.categories || !puzzle.connections || 
                !Array.isArray(puzzle.categories) || !Array.isArray(puzzle.connections) ||
                puzzle.categories.length === 0 || puzzle.connections.length === 0) {
              console.error('Generated puzzle is missing required structure:', puzzle);
              
              // Create a fallback puzzle with proper structure
              puzzle.categories = ['Animals', 'Colors', 'Fruits', 'Countries'];
              puzzle.connections = [
                [10, 14, 3, 6],   // Animals: TIGER, LION, WOLF, BEAR
                [0, 8, 13, 11],   // Colors: RED, GREEN, BLUE, YELLOW
                [4, 5, 7, 9],     // Fruits: APPLE, BANANA, ORANGE, GRAPE
                [1, 2, 12, 15]    // Countries: SPAIN, FRANCE, GERMANY, ITALY
              ];
              
              console.log('Using fallback puzzle structure');
            }
            
            console.log('Final puzzle structure:', puzzle);
            
            // Set game status to playing and record start time
            game.status = 'playing';
            game.startedAt = new Date();
            
            // Update player status to playing and set start time
            game.players.forEach(player => {
              player.status = 'playing';
              player.lives = 4;
              player.score = 0;
              player.completedCategories = [];
              player.startTime = new Date();
            });
            
            // Update game status to 'playing'
            game.status = 'playing';
            game.startTime = new Date();
            game.puzzle = puzzle;
            await game.save();
            console.log(`Game started: ${roomId} at ${game.startedAt}`);
            
            // Notify all players
            io.to(roomId).emit('game_start', {
              roomId,
              puzzle
            });
            
            // Broadcast updated public games to remove this game from the list
            if (!game.isPrivate) {
              broadcastPublicGames();
            }
          }
        }, 1000);
      } catch (error) {
        console.error('Error starting game:', error);
        socket.emit('game_error', { message: 'Failed to start game' });
      }
    });

    // Add this new handler for game completion
    socket.on('game_completed', async ({ roomId }) => {
      console.log(`[DEBUG] GAME_COMPLETED: Event received for room: ${roomId}`);
      try {
        // Find the game with populated player data
        const game = await Game.findOne({ roomId }).populate('players.userId');
        
        if (!game) {
          console.error(`[ERROR] Game not found for room: ${roomId}`);
          return;
        }
        
        console.log(`[DEBUG] GAME_COMPLETED: Game found with ${game.players.length} players`);
        
        // Log each player's submissions
        game.players.forEach(player => {
          console.log(`[DEBUG] GAME_COMPLETED: Player ${player.userId} submissions:`, 
            player.submissions ? 
              `${player.submissions.length} submissions` : 
              'No submissions array');
          
          if (player.submissions && player.submissions.length > 0) {
            console.log(`[DEBUG] GAME_COMPLETED: First submission:`, player.submissions[0]);
          }
        });
        
        // Mark game as completed
        game.status = 'completed';
        game.completedAt = new Date();
        game.isRated = true; // Force this to true for testing
        await game.save();
        
        // Calculate rating changes if this is a rated game
        let ratingChanges = [];
        if (game.isRated) {
          console.log(`[DEBUG] This is a rated game. Calculating rating changes for room ${roomId}`);
          try {
            ratingChanges = await ratingService.applyRatingChanges(game);
            console.log(`[DEBUG] Rating changes calculated:`, JSON.stringify(ratingChanges));
          } catch (error) {
            console.error(`[ERROR] Failed to calculate rating changes:`, error);
          }
        } else {
          console.log(`[DEBUG] Game ${roomId} is not rated, skipping rating calculation`);
        }
        
        // Process stats for each player
        for (const player of game.players) {
          // Skip guest players for stats
          if (player.guestId && !player.userId) {
            continue;
          }
          
          const userId = player.userId;
          if (!userId) continue;
          
          // Get player ID as string
          const playerId = typeof userId === 'object' ? userId._id.toString() : userId.toString();
          
          // Find rating change for this player
          let ratingChange = 0;
          if (game.isRated) {
            const playerRatingChange = ratingChanges.find(rc => rc.userId === playerId);
            if (playerRatingChange) {
              ratingChange = playerRatingChange.change;
              console.log(`[DEBUG] Player ${player.username} rating change: ${ratingChange}`);
            } else {
              console.log(`[DEBUG] No rating change found for player ${player.username}`);
            }
          }
          
          // IMPORTANT: This is the key fix - determine if player is a winner
          const categoriesFound = player.completedCategories?.length || 0;
          const totalCategories = game.puzzle?.categories?.length || 4;
          
          // A player wins if they found ALL categories
          const isWinner = categoriesFound >= totalCategories;
          
          // Create game history entry with proper solved/failed status and rating change
          const gameHistoryEntry = {
            roomId: game.roomId,
            date: new Date(),
            result: isWinner ? 'solved' : 'failed',
            score: player.score || 0,
            completedCategories: categoriesFound,
            totalCategories: totalCategories,
            ratingChange: ratingChange,
            timeTaken: player.finishTime && player.startTime ? 
              (new Date(player.finishTime) - new Date(player.startTime)) / 1000 : null,
            submissions: player.submissions ? player.submissions.map(sub => {
              // Calculate elapsed time since game start
              let elapsedSeconds = null;
              if (game.startedAt && sub.time) {
                const gameStartTime = new Date(game.startedAt);
                const submissionTime = new Date(sub.time);
                elapsedSeconds = (submissionTime - gameStartTime) / 1000;
              }
              
              return {
                words: sub.words,
                time: sub.time,
                elapsedSeconds: elapsedSeconds,
                formattedTime: elapsedSeconds ? formatTime(elapsedSeconds) : "--:--",
                result: sub.result,
                categoryName: sub.categoryName,
                oneAway: sub.oneAway || false
              };
            }) : []
          };
          
          console.log(`[DEBUG] Adding game history entry for ${player.username}:`, gameHistoryEntry);
          
          // Update user in database with game history and rating change
          await User.findByIdAndUpdate(
            playerId,
            { 
              $inc: { 
                gamesPlayed: 1,
                wins: isWinner ? 1 : 0
              },
              $push: {
                gameHistory: {
                  $each: [gameHistoryEntry],
                  $position: 0
                }
              }
            },
            { new: true }
          );
        }
        
        // Notify all players that the game is completed
        io.to(roomId).emit('game_completed', {
          roomId,
          isRated: game.isRated,
          players: game.players.map(p => {
            // Find rating change for this player
            let ratingChange = 0;
            if (game.isRated && p.userId) {
              const playerId = typeof p.userId === 'object' ? p.userId._id.toString() : p.userId.toString();
              const playerRatingChange = ratingChanges.find(rc => rc.userId === playerId);
              if (playerRatingChange) {
                ratingChange = playerRatingChange.change;
              }
            }
            
            // Calculate time taken
            let timeTaken = null;
            if (p.finishTime && p.startTime) {
              timeTaken = (new Date(p.finishTime) - new Date(p.startTime)) / 1000;
            }
            
            return {
              userId: p.userId,
              guestId: p.guestId,
              username: p.username || `Guest_${p.guestId?.substring(0, 6)}`,
              isGuest: !p.userId,
              completedCategories: p.completedCategories || [],
              lives: p.lives,
              timeTaken: timeTaken,
              submissions: p.submissions || []
            };
          })
        });
        
        console.log(`[DEBUG] GAME_COMPLETED: Game completion handling finished for room ${roomId}`);
      } catch (error) {
        console.error('Error in game_completed handler:', error);
      }
    });

    // In the start_countdown handler
    socket.on('start_countdown', async ({ roomId }) => {
      try {
        // Update game status to 'countdown'
        await Game.findOneAndUpdate(
          { roomId },
          { $set: { status: 'countdown' } }
        );
        
        // Emit to all clients that the game is now in countdown
        io.to(roomId).emit('countdown_started', { roomId });
        
        // Remove this game from public games list if it's public
        const game = await Game.findOne({ roomId });
        if (game && game.isPublic) {
          // Update public games list for all clients
          const publicGames = await Game.find({ 
            isPublic: true, 
            status: 'waiting' // Only include games in waiting status
          });
          
          io.emit('public_games_update', { games: publicGames });
        }
        
        // Rest of your countdown logic
        // ...
      } catch (error) {
        console.error('Error starting countdown:', error);
      }
    });

    // Add this to your socket.io connection handler
    socket.on('client_ping', (data) => {
      socket.emit('server_pong', { 
        timestamp: new Date().toISOString(),
        received: data.timestamp 
      });
    });
  });

  // Add this function to generate a puzzle (placeholder for now)
  const generatePuzzle = () => {
    return generateConnectionsGame();
  };

  // Add this function to handle game completion
  const handleGameCompletion = async (roomId) => {
    try {
      console.log(`[DEBUG] HANDLE_COMPLETION: Starting for room ${roomId}`);
      
      // Find the game
      const game = await Game.findOne({ roomId });
      if (!game) {
        console.error(`[ERROR] Game not found for room: ${roomId}`);
        return;
      }
      
      console.log(`[DEBUG] HANDLE_COMPLETION: Game found with ${game.players.length} players`);
      
      // Log each player's submissions
      game.players.forEach(player => {
        console.log(`[DEBUG] HANDLE_COMPLETION: Player ${player.userId || player.guestId} has:`, {
          submissions: player.submissions ? player.submissions.length : 'none',
          lives: player.lives,
          completedCategories: player.completedCategories ? player.completedCategories.length : 0
        });
      });
      
      // Calculate rating changes if this is a rated game
      let ratingChanges = [];
      if (game.isRated) {
        console.log(`[DEBUG] This is a rated game. Calculating rating changes for room ${roomId}`);
        try {
          ratingChanges = await ratingService.applyRatingChanges(game);
          console.log(`[DEBUG] Rating changes calculated:`, JSON.stringify(ratingChanges));
        } catch (error) {
          console.error(`[ERROR] Failed to calculate rating changes:`, error);
        }
      } else {
        console.log(`[DEBUG] Game ${roomId} is not rated, skipping rating calculation`);
      }
      
      // Process stats for each player
      for (const player of game.players) {
        // Skip guest players for stats
        if (player.guestId && !player.userId) {
          continue;
        }
        
        const userId = player.userId;
        if (!userId) continue;
        
        // Get player ID as string
        const playerId = typeof userId === 'object' ? userId._id.toString() : userId.toString();
        
        // Find rating change for this player
        let ratingChange = 0;
        if (game.isRated) {
          const playerRatingChange = ratingChanges.find(rc => rc.userId === playerId);
          if (playerRatingChange) {
            ratingChange = playerRatingChange.change;
            console.log(`[DEBUG] Player ${player.username} rating change: ${ratingChange}`);
          } else {
            console.log(`[DEBUG] No rating change found for player ${player.username}`);
          }
        }
        
        // IMPORTANT: This is the key fix - determine if player is a winner
        const categoriesFound = player.completedCategories?.length || 0;
        const totalCategories = game.puzzle?.categories?.length || 4;
        
        // A player wins if they found ALL categories
        const isWinner = categoriesFound >= totalCategories;
        
        // Create game history entry with proper solved/failed status and rating change
        const gameHistoryEntry = {
          roomId: game.roomId,
          date: new Date(),
          result: isWinner ? 'solved' : 'failed',
          score: player.score || 0,
          completedCategories: categoriesFound,
          totalCategories: totalCategories,
          ratingChange: ratingChange,
          timeTaken: player.finishTime && player.startTime ? 
            (new Date(player.finishTime) - new Date(player.startTime)) / 1000 : null,
          submissions: player.submissions ? player.submissions.map(sub => {
            // Calculate elapsed time since game start
            let elapsedSeconds = null;
            if (game.startedAt && sub.time) {
              const gameStartTime = new Date(game.startedAt);
              const submissionTime = new Date(sub.time);
              elapsedSeconds = (submissionTime - gameStartTime) / 1000;
            }
            
            return {
              words: sub.words,
              time: sub.time,
              elapsedSeconds: elapsedSeconds,
              formattedTime: elapsedSeconds ? formatTime(elapsedSeconds) : "--:--",
              result: sub.result,
              categoryName: sub.categoryName,
              oneAway: sub.oneAway || false
            };
          }) : []
        };
        
        console.log(`[DEBUG] Adding game history entry for ${player.username}:`, gameHistoryEntry);
        
        // Check if player has submissions
        if (!player.submissions) {
          console.log(`[DEBUG] HANDLE_COMPLETION: Player ${player.userId || player.guestId} has no submissions array`);
          player.submissions = []; // Initialize if missing
        } else {
          console.log(`[DEBUG] HANDLE_COMPLETION: Player ${player.userId || player.guestId} has ${player.submissions.length} submissions`);
        }
        
        // Update user in database
        const updatedUser = await User.findByIdAndUpdate(
          playerId,
          { 
            $inc: { 
              gamesPlayed: 1,
              wins: isWinner ? 1 : 0
            },
            $push: {
              gameHistory: {
                $each: [gameHistoryEntry],
                $position: 0
              }
            }
          },
          { new: true }
        );
        
        console.log(`[DEBUG] HANDLE_COMPLETION: Updated user ${playerId}, new game history length: ${updatedUser.gameHistory.length}`);
        console.log(`[DEBUG] HANDLE_COMPLETION: Latest game history entry has ${updatedUser.gameHistory[0].submissions ? updatedUser.gameHistory[0].submissions.length : 'no'} submissions`);
      }
      
      // Notify all players that the game is completed
      io.to(roomId).emit('game_completed', {
        roomId,
        isRated: game.isRated,
        players: game.players.map(p => {
          // Find rating change for this player
          let ratingChange = 0;
          if (game.isRated && p.userId) {
            const playerId = typeof p.userId === 'object' ? p.userId._id.toString() : p.userId.toString();
            const playerRatingChange = ratingChanges.find(rc => rc.userId === playerId);
            if (playerRatingChange) {
              ratingChange = playerRatingChange.change;
            }
          }
          
          // Calculate time taken
          let timeTaken = null;
          if (p.finishTime && p.startTime) {
            timeTaken = (new Date(p.finishTime) - new Date(p.startTime)) / 1000;
          }
          
          return {
            userId: p.userId,
            guestId: p.guestId,
            username: p.username || `Guest_${p.guestId?.substring(0, 6)}`,
            isGuest: !p.userId,
            completedCategories: p.completedCategories || [],
            lives: p.lives,
            timeTaken: timeTaken,
            submissions: p.submissions || []
          };
        })
      });
      
      console.log(`[DEBUG] HANDLE_COMPLETION: Game completion handling finished for room ${roomId}`);
    } catch (error) {
      console.error('Error handling game completion:', error);
    }
  };

  // Add this helper function to format time
  function formatTime(seconds) {
    const minutes = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    const tenths = Math.floor((seconds % 1) * 10);
    
    return `${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${tenths}`;
  }

  // Add this function to cleanup inactive games
  const cleanupInactiveGames = async () => {
    try {
      const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000); // 2 hours ago
      
      console.log(`Cleaning up inactive games older than ${twoHoursAgo.toISOString()}`);
      
      // Find games that haven't been updated in 2+ hours
      const inactiveGames = await Game.find({
        $or: [
          // Games created more than 2 hours ago
          { createdAt: { $lt: twoHoursAgo } },
          // Games that started but never completed (abandoned during play)
          { 
            status: { $in: ['waiting', 'playing'] },
            updatedAt: { $lt: twoHoursAgo }
          }
        ]
      });
      
      console.log(`Found ${inactiveGames.length} inactive games to clean up`);
      
      // Delete each inactive game
      for (const game of inactiveGames) {
        console.log(`Cleaning up inactive game: ${game.roomId} (Status: ${game.status}, Created: ${game.createdAt})`);
        
        // Remove from activeGames map if it exists there
        if (activeGames.has(game.roomId)) {
          activeGames.delete(game.roomId);
        }
        
        // Remove any players from usersInGames map
        for (const player of game.players) {
          if (player.userId) {
            usersInGames.delete(player.userId.toString());
          }
        }
        
        // Delete the game from the database
        await Game.deleteOne({ _id: game._id });
      }
      
      // If any games were cleaned up, broadcast updated public games
      if (inactiveGames.length > 0) {
        broadcastPublicGames();
      }
      
      console.log(`Cleanup complete. Removed ${inactiveGames.length} inactive games.`);
    } catch (error) {
      console.error('Error cleaning up inactive games:', error);
    }
  };

  // Set up periodic cleanup of inactive games (every 30 minutes)
  const cleanupInterval = setInterval(cleanupInactiveGames, 30 * 60 * 1000);
  
  // Run an initial cleanup when the server starts
  cleanupInactiveGames();
  
  // Clean up the interval if the module is reloaded
  process.on('SIGTERM', () => {
    clearInterval(cleanupInterval);
  });
}; 