import React, { createContext, useState, useEffect, useContext } from 'react';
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

  // Update the joinGame function to check if already in a game
  const joinGame = (roomId) => {
    if (checkActiveGame()) {
      if (window.confirm('You are already in a game. Return to that game?')) {
        returnToActiveGame();
        return;
      }
      alert('You must leave your current game before joining a new one.');
      return;
    }

    if (!socket || !connected) {
      alert('Not connected to server, please refresh the page and try again.');
      return;
    }

    socket.emit('join_room', { roomId });
  };

  // Request list of public games
  const fetchPublicGames = () => {
    if (socket && connected) {
      console.log('Manually refreshing public games');
      socket.emit('get_public_games');
    }
  };

  // Improve the leaveGame function to ensure proper cleanup
  const leaveGame = () => {
    if (socket && connected && currentGame) {
      console.log(`Leaving game room: ${currentGame.roomId}`);
      
      // Create a promise that resolves when the server confirms the leave
      return new Promise((resolve) => {
        // Store the roomId before clearing the game state
        const roomId = currentGame.roomId;
        
        // Set up a one-time event listener for the leave confirmation
        const handleLeaveConfirmation = (data) => {
          console.log('Leave room confirmed:', data);
          socket.off('leave_room_confirmed', handleLeaveConfirmation);
          
          // Clear the game state after server confirmation
          setCurrentGameWithStorage(null);
          
          // Clear the timeout since we got confirmation
          clearTimeout(timeoutId);
          
          resolve(true);
        };
        
        // Listen for the confirmation
        socket.on('leave_room_confirmed', handleLeaveConfirmation);
        
        // Set a timeout in case the server doesn't respond
        const timeoutId = setTimeout(() => {
          console.log('Leave confirmation timed out, clearing game state anyway');
          socket.off('leave_room_confirmed', handleLeaveConfirmation);
          setCurrentGameWithStorage(null);
          resolve(true);
        }, 3000); // 3 second timeout
        
        // Send the leave request to the server
        socket.emit('leave_room', { roomId });
      });
    } else {
      setCurrentGameWithStorage(null);
      return Promise.resolve(true);
    }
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

  // Add this after your other useEffect hooks
  useEffect(() => {
    // This effect will check if the user is actually in a game on the server
    if (socket && connected) {
      // Function to verify game state with server
      const verifyGameState = () => {
        // Only check if we think we're in a game
        if (currentGame) {
          console.log('Verifying game state with server...');
          socket.emit('verify_game_state');
        }
      };
      
      // Run once when connected
      verifyGameState();
      
      // Set up interval to check periodically (every 30 seconds)
      const intervalId = setInterval(verifyGameState, 30000);
      
      // Set up listener for server response
      const handleGameStateVerification = (data) => {
        console.log('Game state verification response:', data);
        
        // If server says we're not in a game but client thinks we are
        if (!data.inGame && currentGame) {
          console.log('Server says user is not in a game, clearing client state');
          setCurrentGameWithStorage(null);
        }
      };
      
      socket.on('game_state_verification', handleGameStateVerification);
      
      return () => {
        clearInterval(intervalId);
        socket.off('game_state_verification', handleGameStateVerification);
      };
    }
  }, [socket, connected, currentGame]);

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