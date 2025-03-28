import React, { createContext, useState, useEffect, useContext, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { io } from 'socket.io-client';
import { useAuth } from './AuthContext';

const GameContext = createContext();

export const useGame = () => useContext(GameContext);

export const GameProvider = ({ children }) => {
  const [socket, setSocket] = useState(null);
  const [connected, setConnected] = useState(false);
  const [currentGame, setCurrentGame] = useState(null);
  const [publicGames, setPublicGames] = useState([]);
  const [searching, setSearching] = useState(false);
  const { user, token, isGuest, guestId, checkIsAuthenticated } = useAuth();
  const navigate = useNavigate();
  const [isProcessingGameAction, setIsProcessingGameAction] = useState(false);
  const [gameOperationInProgress, setGameOperationInProgress] = useState(false);
  const gameOperationQueue = useRef([]);

  // Initialize socket connection
  useEffect(() => {
    // Only connect if user is authenticated (logged in or guest)
    if (!checkIsAuthenticated()) {
      return;
    }

    console.log('Connecting socket with auth:', { token, isGuest, guestId });
    
    const newSocket = io(process.env.REACT_APP_API_URL || 'http://localhost:5001', {
      transports: ['websocket'],
      autoConnect: true,
      reconnection: true,
      reconnectionAttempts: 5,
      reconnectionDelay: 1000
    });

    newSocket.on('connect', () => {
      console.log('Socket connected:', newSocket.id);
      setConnected(true);
      
      // Authenticate with the server
      if (token) {
        console.log('Authenticating with token');
        newSocket.emit('authenticate', { token });
      } else if (isGuest && guestId) {
        console.log('Authenticating as guest with ID:', guestId);
        newSocket.emit('authenticate', { isGuest: true, guestId });
      }
    });

    // Add a reconnect event handler
    newSocket.on('reconnect', () => {
      console.log('Socket reconnected, re-authenticating...');
      
      // Re-authenticate after reconnection
      if (token) {
        newSocket.emit('authenticate', { token });
      } else if (isGuest && guestId) {
        newSocket.emit('authenticate', { isGuest: true, guestId });
      }
      
      // If we were in a game, try to rejoin it
      if (currentGame && currentGame.roomId) {
        setTimeout(() => {
          console.log('Attempting to rejoin game room:', currentGame.roomId);
          newSocket.emit('rejoin_room', { 
            roomId: currentGame.roomId,
            guestId: isGuest ? guestId : null 
          });
        }, 1000); // Small delay to ensure authentication completes first
      }
      
      // Request the latest public games list
      setTimeout(() => {
        console.log('Requesting public games after reconnect');
        newSocket.emit('get_public_games');
      }, 1500);
    });

    newSocket.on('disconnect', () => {
      console.log('Socket disconnected');
      setConnected(false);
    });

    newSocket.on('connect_error', (error) => {
      console.error('Socket connection error:', error);
      setConnected(false);
    });

    newSocket.on('authenticated', (data) => {
      console.log('Authentication successful:', data);
    });

    newSocket.on('auth_error', (error) => {
      console.error('Authentication error:', error);
      alert(error.message);
    });

    newSocket.on('room_created', (data) => {
      console.log('Room created:', data);
      setCurrentGameWithStorage(data.game);
      navigate(`/game/${data.roomId}`);
    });

    newSocket.on('room_joined', (data) => {
      console.log('Room joined:', data);
      setCurrentGameWithStorage(data.game);
      navigate(`/game/${data.roomId}`);
    });

    newSocket.on('game_error', (data) => {
      console.error('Game error:', data);
      alert(data.message);
      
      // If the error includes a gameId, it means we're already in that game
      if (data.gameId) {
        // Check if we have that game in our state
        const storedGame = sessionStorage.getItem('currentGame');
        if (storedGame) {
          try {
            const parsedGame = JSON.parse(storedGame);
            if (parsedGame.roomId === data.gameId) {
              // We have the game in our state, offer to return to it
              if (window.confirm('Return to your existing game?')) {
                returnToActiveGame();
              }
            }
          } catch (e) {
            console.error('Error parsing stored game:', e);
          }
        }
      }
    });

    newSocket.on('public_games', (games) => {
      console.log('Public games:', games);
      setPublicGames(games);
    });

    newSocket.on('forced_disconnect', (data) => {
      console.log('Forced disconnect:', data);
      alert(data.message);
      
      // Clear current game state
      setCurrentGameWithStorage(null);
      
      // Redirect to home page
      navigate('/');
      
      // Reconnect the socket (this will create a new session)
      newSocket.connect();
    });

    newSocket.on('player_left', (data) => {
      console.log('Player left event received:', data);
      
      // Check if the player that left is the current user
      const currentUserId = isGuest ? guestId : user?._id;
      const playerId = data.playerId;
      
      if (currentUserId === playerId && currentGame) {
        console.log('Current user was removed from the game, clearing game state');
        setCurrentGameWithStorage(null);
      } else if (currentGame && currentGame.roomId === data.game.roomId) {
        // If it's another player who left but we're still in the game,
        // update our current game state with the new player list
        setCurrentGameWithStorage(data.game);
      }
    });

    setSocket(newSocket);

    // Proper cleanup
    return () => {
      console.log('Cleaning up socket connection');
      if (newSocket) {
        newSocket.disconnect();
      }
    };
  }, [token, isGuest, guestId, checkIsAuthenticated, navigate]);

  // Add a socket listener for public games updates
  useEffect(() => {
    if (socket && connected) {
      // Listen for public games updates
      const handlePublicGamesUpdate = (data) => {
        setPublicGames(data.games || []);
      };
      
      socket.on('public_games_update', handlePublicGamesUpdate);
      
      return () => {
        socket.off('public_games_update', handlePublicGamesUpdate);
      };
    }
  }, [socket, connected]);

  // Add this function to check if user is in a game
  const checkActiveGame = () => {
    return currentGame !== null;
  };

  // Add this function to navigate back to active game
  const returnToActiveGame = () => {
    if (currentGame && currentGame.roomId) {
      navigate(`/game/${currentGame.roomId}`);
      return true;
    }
    return false;
  };

  // Update the createGame function to check if already in a game
  const createGame = (options) => {
    if (checkActiveGame()) {
      if (window.confirm('You are already in a game. Return to that game?')) {
        returnToActiveGame();
        return;
      }
      alert('You must leave your current game before creating a new one.');
      return;
    }

    if (!socket || !connected) {
      alert('Not connected to server, please refresh the page and try again.');
      return;
    }

    try {
      // If user is a guest, force guestOnly to true
      if (isGuest) {
        options.guestOnly = true;
      }
      
      socket.emit('create_room', options);
    } catch (error) {
      console.error('Error creating game:', error);
    }
  };

  // Function to process the operation queue
  const processGameOperationQueue = () => {
    if (gameOperationQueue.current.length > 0 && !gameOperationInProgress) {
      setGameOperationInProgress(true);
      const nextOperation = gameOperationQueue.current.shift();
      nextOperation().finally(() => {
        setGameOperationInProgress(false);
        // Process next operation in queue
        setTimeout(processGameOperationQueue, 800);
      });
    }
  };

  // Queue a game operation
  const queueGameOperation = (operation) => {
    return new Promise((resolve) => {
      gameOperationQueue.current.push(async () => {
        try {
          const result = await operation();
          resolve(result);
        } catch (error) {
          console.error("Game operation failed:", error);
          resolve(false);
        }
      });
      
      processGameOperationQueue();
    });
  };

  // Update joinGame to use the queue
  const joinGame = (roomId) => {
    return queueGameOperation(async () => {
      if (!socket || !connected) {
        alert('Not connected to server, please refresh the page and try again.');
        return Promise.resolve(false);
      }

      // Set processing flag to prevent rapid actions
      setIsProcessingGameAction(true);
      console.log(`Joining game room: ${roomId}`);
      
      // Create a promise that resolves when we get a response
      return new Promise((resolve) => {
        // Listen for game_error events
        const handleGameError = (data) => {
          alert(data.message);
          setIsProcessingGameAction(false);
          socket.off('game_error', handleGameError);
          socket.off('room_joined', handleRoomJoined);
          resolve(false);
        };
        
        // Listen for successful join
        const handleRoomJoined = (data) => {
          setIsProcessingGameAction(false);
          socket.off('game_error', handleGameError);
          socket.off('room_joined', handleRoomJoined);
          resolve(true);
        };
        
        // Set up listeners
        socket.on('game_error', handleGameError);
        socket.on('room_joined', handleRoomJoined);
        
        // Emit the join_room event
        socket.emit('join_room', { roomId });
        
        // Set a timeout in case we don't get a response
        setTimeout(() => {
          socket.off('game_error', handleGameError);
          socket.off('room_joined', handleRoomJoined);
          setIsProcessingGameAction(false);
          resolve(false);
        }, 5000);
      });
    });
  };

  // Request list of public games
  const fetchPublicGames = () => {
    if (socket && connected) {
      console.log('Manually refreshing public games');
      socket.emit('get_public_games');
    }
  };

  // Update leaveGame to use the queue
  const leaveGame = () => {
    return queueGameOperation(async () => {
      // Existing leave logic
      // ...
      
      // Create a promise that resolves when the server confirms the leave
      return new Promise((resolve) => {
        // Add a forced delay before actually leaving
        console.log('Adding delay before leaving game...');
        
        setTimeout(() => {
          console.log('Delay complete, now leaving game');
          
          // Clear the game state immediately on the client side
          setCurrentGameWithStorage(null);
          
          // Send the leave request to the server
          socket.emit('leave_room', { roomId: currentGame.roomId });
          
          // Reset the processing flag
          setTimeout(() => {
            setIsProcessingGameAction(false);
          }, 1000);
          
          // Resolve the promise
          resolve(true);
        }, 2000);
      });
    });
  };

  const setCurrentGameWithStorage = (game) => {
    setCurrentGame(game);
    if (game) {
      sessionStorage.setItem('currentGame', JSON.stringify(game));
    } else {
      sessionStorage.removeItem('currentGame');
    }
  };

  // Initialize from sessionStorage
  useEffect(() => {
    const storedGame = sessionStorage.getItem('currentGame');
    if (storedGame) {
      try {
        setCurrentGame(JSON.parse(storedGame));
      } catch (e) {
        console.error('Error parsing stored game:', e);
        sessionStorage.removeItem('currentGame');
      }
    }
  }, []);

  const value = {
    socket,
    connected,
    currentGame,
    publicGames,
    searching,
    createGame,
    joinGame,
    fetchPublicGames,
    leaveGame,
    checkActiveGame,
    returnToActiveGame
  };
  
  return (
    <GameContext.Provider value={value}>
      {children}
    </GameContext.Provider>
  );
}; 