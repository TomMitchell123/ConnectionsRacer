import React, { useState, useEffect, useRef } from 'react';
import { useGame } from '../contexts/GameContext';
import { useAuth } from '../contexts/AuthContext';
import './GamePlayUI.css';
import { useNavigate } from 'react-router-dom';
import GameTimer from './GameTimer';

const GamePlayUI = ({ puzzle, roomId, players }) => {
  const { socket, leaveGame } = useGame();
  const { user, isGuest, guestId } = useAuth();
  const [selectedWords, setSelectedWords] = useState([]);
  const [words, setWords] = useState([]);
  const [playerProgress, setPlayerProgress] = useState({});
  const [playerLives, setPlayerLives] = useState({});
  const [completedCategories, setCompletedCategories] = useState({});
  const [foundGroups, setFoundGroups] = useState([]);
  const [isInitialized, setIsInitialized] = useState(false);
  const [isShaking, setIsShaking] = useState(false);
  const [oneAwayMessage, setOneAwayMessage] = useState(null);
  const shuffledState = useRef(null);
  const wordGridRef = useRef(null);
  const wordIndicesRef = useRef(null); // Store original word indices
  const originalPuzzleRef = useRef(null);
  const [isPlayerDone, setIsPlayerDone] = useState(false);
  const navigate = useNavigate();
  const [isTimerRunning, setIsTimerRunning] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [submissionHistory, setSubmissionHistory] = useState([]);
  const [isLeaving, setIsLeaving] = useState(false);
  const [showUnfoundCategories, setShowUnfoundCategories] = useState(false);
  
  // Get current player ID
  const currentPlayerId = user?._id || (isGuest ? guestId : null);
  
  // Category colors
  const categoryColors = {
    0: '#f5e07e', // Yellow
    1: '#a7c268', // Green
    2: '#b4c3e4', // Blue
    3: '#b283c1'  // Purple
  };
  
  // Store shuffle state in localStorage when it changes
  useEffect(() => {
    if (shuffledState.current) {
      localStorage.setItem(`shuffle-${roomId}`, JSON.stringify(shuffledState.current));
    }
  }, [shuffledState.current, roomId]);
  
  // Add a new useEffect to save foundGroups to localStorage when they change
  useEffect(() => {
    if (foundGroups.length > 0) {
      localStorage.setItem(`foundGroups-${roomId}`, JSON.stringify(foundGroups));
    }
  }, [foundGroups, roomId]);
  
  useEffect(() => {
    if (!socket) return;
    
    // Request game state only once when component mounts
    if (!isInitialized) {
      socket.emit('get_game_state', { roomId });
      setIsInitialized(true);
      
      // Try to load saved shuffle state from localStorage
      const savedShuffle = localStorage.getItem(`shuffle-${roomId}`);
      if (savedShuffle) {
        shuffledState.current = JSON.parse(savedShuffle);
      }
      
      // Try to load saved found groups from localStorage
      const savedFoundGroups = localStorage.getItem(`foundGroups-${roomId}`);
      if (savedFoundGroups) {
        setFoundGroups(JSON.parse(savedFoundGroups));
      }
      
      // Load timer start time from localStorage
      const savedStartTime = localStorage.getItem(`timer-start-${roomId}`);
      if (savedStartTime) {
        // If we have a saved start time, the game is already running
        setIsTimerRunning(true);
      }
    }
    
    // Listen for game state updates
    const handleGameState = (data) => {
      if (data.roomId === roomId) {
        console.log('Received game state:', data);
        
        // Store the original puzzle if we haven't already
        if (!originalPuzzleRef.current && data.game.puzzle) {
          originalPuzzleRef.current = data.game.puzzle;
        }
        
        // Use our stored puzzle if available, otherwise use the one from the server
        const puzzleToUse = originalPuzzleRef.current || data.game.puzzle;
        
        // Set words from puzzle
        if (puzzleToUse && puzzleToUse.words) {
          setWords(puzzleToUse.words);
        }
        
        // Set player lives
        const livesData = {};
        data.game.players.forEach(player => {
          const playerId = player.userId || player.guestId;
          livesData[playerId] = player.lives;
        });
        setPlayerLives(livesData);
        
        // Set completed categories
        const categoriesData = {};
        data.game.players.forEach(player => {
          const playerId = player.userId || player.guestId;
          if (player.completedCategories && player.completedCategories.length > 0) {
            categoriesData[playerId] = player.completedCategories;
          } else {
            categoriesData[playerId] = [];
          }
        });
        setCompletedCategories(categoriesData);
        
        // Set found groups for current player
        if (currentPlayerId && categoriesData[currentPlayerId] && categoriesData[currentPlayerId].length > 0) {
          const playerCategories = categoriesData[currentPlayerId];
          
          // Create found groups only for categories the current player has found
          const playerFoundGroups = [];
          
          playerCategories.forEach(categoryIndex => {
            if (puzzleToUse.connections && 
                puzzleToUse.categories && 
                puzzleToUse.connections[categoryIndex]) {
              const connection = puzzleToUse.connections[categoryIndex];
              const categoryWords = connection.map(index => puzzleToUse.words[index]);
              
              playerFoundGroups.push({
                categoryIndex,
                categoryName: puzzleToUse.categories[categoryIndex],
                words: categoryWords,
                color: categoryColors[categoryIndex % categoryColors.length]
              });
            }
          });
          
          // Only update foundGroups if we have new groups or if foundGroups is empty
          if (playerFoundGroups.length > 0 && (foundGroups.length === 0 || 
              playerFoundGroups.length !== foundGroups.length)) {
            setFoundGroups(playerFoundGroups);
            // Also save to localStorage
            localStorage.setItem(`foundGroups-${roomId}`, JSON.stringify(playerFoundGroups));
          }
        }
      }
    };
    
    // Listen for player progress updates
    const handlePlayerProgress = (data) => {
      setPlayerProgress(prev => ({
        ...prev,
        [data.playerId]: data.progress
      }));
    };
    
    // Listen for player lives updates
    const handlePlayerLives = (data) => {
      // If it's the current player and lives decreased, trigger shake animation
      if (data.playerId === currentPlayerId) {
        const currentLives = playerLives[currentPlayerId] || 4;
        if (data.lives < currentLives) {
          // Trigger shake animation
          setIsShaking(true);
          setTimeout(() => setIsShaking(false), 500);
          
          // Clear selected words
          setSelectedWords([]);
        }
      }
      
      setPlayerLives(prev => ({
        ...prev,
        [data.playerId]: data.lives
      }));
    };
    
    // Listen for connection error
    const handleConnectionError = () => {
      // Trigger shake animation
      setIsShaking(true);
      setTimeout(() => setIsShaking(false), 500);
      
      // Clear selected words
      setSelectedWords([]);
    };
    
    // Listen for completed categories
    const handleCompletedCategory = (data) => {
      // Update player's completed categories
      setCompletedCategories(prev => {
        const playerCategories = prev[data.playerId] || [];
        // Only add if not already in the array
        if (!playerCategories.includes(data.categoryIndex)) {
          return {
            ...prev,
            [data.playerId]: [...playerCategories, data.categoryIndex]
          };
        }
        return prev;
      });
      
      // Add to found groups - only if it's the current player
      if (data.playerId === currentPlayerId && data.words && data.categoryName) {
        console.log('Category completed:', data.categoryName);
        console.log('Words in category:', data.words);
        
        setFoundGroups(prev => {
          // Check if this category is already in foundGroups
          const exists = prev.some(group => group.categoryIndex === data.categoryIndex);
          if (!exists) {
            const newFoundGroups = [
              ...prev, 
              {
                categoryIndex: data.categoryIndex,
                categoryName: data.categoryName,
                words: data.words,
                color: categoryColors[data.categoryIndex]
              }
            ];
            
            // Save to localStorage
            localStorage.setItem(`foundGroups-${roomId}`, JSON.stringify(newFoundGroups));
            
            return newFoundGroups;
          }
          return prev;
        });
        
        // Clear selected words when a category is found
        setSelectedWords([]);
        console.log('Cleared selected words after finding category');
      }
      
      // If it's the current player's submission that succeeded
      if (data.playerId === currentPlayerId) {
        // Update the last submission with the result
        setSubmissionHistory(prev => {
          if (prev.length === 0) return prev;
          
          const updated = [...prev];
          const lastIndex = updated.length - 1;
          updated[lastIndex] = {
            ...updated[lastIndex],
            result: 'correct',
            categoryName: data.categoryName,
            categoryIndex: data.categoryIndex
          };
          
          // Save updated history
          localStorage.setItem(`submissions-${roomId}`, JSON.stringify(updated));
          
          return updated;
        });
      }
    };
    
    // Listen for connection incorrect events
    const handleConnectionIncorrect = (data) => {
      // Update the last submission with the result
      setSubmissionHistory(prev => {
        if (prev.length === 0) return prev;
        
        const updated = [...prev];
        const lastIndex = updated.length - 1;
        updated[lastIndex] = {
          ...updated[lastIndex],
          result: 'incorrect',
          oneAway: data.oneAway || false
        };
        
        // Save updated history
        localStorage.setItem(`submissions-${roomId}`, JSON.stringify(updated));
        
        return updated;
      });
      
      // If it's a one-away message, show it
      if (data.oneAway) {
        setOneAwayMessage("one away!");
        // Clear the message after 3 seconds
        setTimeout(() => setOneAwayMessage(null), 3000);
      }
      
      // Trigger shake animation
      setIsShaking(true);
      setTimeout(() => setIsShaking(false), 500);
      
      // Clear selected words
      setSelectedWords([]);
    };
    
    // Listen for game completion
    const handleGameCompleted = (data) => {
      console.log('[DEBUG] Game completed event received:', data);
      
      // Check if we have results data
      if (data.results) {
        console.log('[DEBUG] Game results:', data.results);
        
        // Find current player in results
        const currentPlayerResult = data.results.find(p => 
          p.userId === currentPlayerId || p.guestId === currentPlayerId
        );
        
        console.log('[DEBUG] Current player result:', currentPlayerResult);
        
        // Check if we need to refresh profile data
        if (currentPlayerResult && !currentPlayerResult.isGuest) {
          console.log('[DEBUG] Should refresh profile data for non-guest player');
        }
      }
      
      // Rest of your handler...
    };
    
    // Listen for game_start event
    socket.on('game_start', () => {
      setIsTimerRunning(true);
    });
    
    // Listen for event
    socket.on('game_completed', () => {
      setIsTimerRunning(false);
    });
    
    // Listen for player_completed event for current player
    socket.on('player_completed', (data) => {
      if (data.playerId === currentPlayerId) {
        setIsTimerRunning(false);
      }
    });
    
    socket.on('game_state', handleGameState);
    socket.on('player_progress', handlePlayerProgress);
    socket.on('player_lives', handlePlayerLives);
    socket.on('category_completed', handleCompletedCategory);
    socket.on('connection_error', handleConnectionError);
    socket.on('connection_incorrect', handleConnectionIncorrect);
    socket.on('game_completed', handleGameCompleted);
    
    return () => {
      socket.off('game_state', handleGameState);
      socket.off('player_progress', handlePlayerProgress);
      socket.off('player_lives', handlePlayerLives);
      socket.off('category_completed', handleCompletedCategory);
      socket.off('connection_error', handleConnectionError);
      socket.off('connection_incorrect', handleConnectionIncorrect);
      socket.off('game_completed', handleGameCompleted);
      socket.off('game_start');
      socket.off('player_completed');
      
      // Add a listener for game completion to clear localStorage
      socket.on('game_completed', () => {
        localStorage.removeItem(`shuffle-${roomId}`);
      });
    };
  }, [socket, roomId, categoryColors, currentPlayerId, isInitialized]);
  
  // Add a useEffect to determine when a player is done
  useEffect(() => {
    // Player is done if they have no lives or have completed all categories
    const playerHasNoLives = (playerLives[currentPlayerId] || 0) <= 0;
    const allCategoriesFound = foundGroups.length === 4;
    
    setIsPlayerDone(playerHasNoLives || allCategoriesFound);
    
    // Show unfound categories when player has no lives
    setShowUnfoundCategories(playerHasNoLives);
  }, [playerLives, foundGroups, currentPlayerId]);
  
  const handleWordClick = (word) => {
    // Don't allow selecting words that are part of found groups
    const isWordInFoundGroup = foundGroups.some(group => 
      group.words.includes(word)
    );
    
    if (isWordInFoundGroup) return;
    
    // Toggle word selection
    if (selectedWords.includes(word)) {
      setSelectedWords(selectedWords.filter(w => w !== word));
      console.log('Deselected word:', word);
      console.log('Currently selected words:', selectedWords.filter(w => w !== word));
    } else {
      // Only allow selecting up to 4 words at a time
      if (selectedWords.length < 4) {
        const newSelectedWords = [...selectedWords, word];
        setSelectedWords(newSelectedWords);
        console.log('Selected word:', word);
        console.log('Currently selected words:', newSelectedWords);
      }
    }
  };
  
  const handleSubmit = () => {
    // Don't allow submission if player has no lives
    const currentPlayerLives = playerLives[currentPlayerId] || 0;
    if (currentPlayerLives <= 0) return;
    
    if (selectedWords.length === 4) {
      console.log('Submitting words:', selectedWords);
      
      // Record this submission in history
      const submission = {
        words: [...selectedWords],
        time: currentTime,
        timestamp: new Date().toISOString()
      };
      
      setSubmissionHistory(prev => [...prev, submission]);
      
      // Save submission history to localStorage
      localStorage.setItem(`submissions-${roomId}`, JSON.stringify([...submissionHistory, submission]));
      
      socket.emit('submit_connection', { 
        roomId, 
        words: selectedWords,
        submissionTime: currentTime
      });
      // Don't clear selected words here - we'll clear them when we get a response
    }
  };
  
  const handleShuffle = () => {
    // Get only the words that haven't been found yet
    const remainingWords = getRemainingWords();
    
    // Shuffle the remaining words
    const shuffledRemaining = [...remainingWords].sort(() => Math.random() - 0.5);
    
    // Create a new array with only the remaining words
    shuffledState.current = shuffledRemaining;
    
    // Save to localStorage
    localStorage.setItem(`shuffle-${roomId}`, JSON.stringify(shuffledRemaining));
    
    // Update state
    setWords(shuffledRemaining);
    
    // Update selected words to match their new positions
    const newSelectedWords = [];
    shuffledRemaining.forEach(word => {
      if (selectedWords.includes(word)) {
        newSelectedWords.push(word);
      }
    });
    
    setSelectedWords(newSelectedWords);
  };
  
  const getCurrentPlayerId = () => {
    if (isGuest) {
      return guestId;
    }
    return user?._id;
  };
  
  // Render category badges for a player
  const renderCategoryBadges = (playerId) => {
    const categories = completedCategories[playerId] || [];
    
    return (
      <div className="category-badges">
        {[0, 1, 2, 3].map(categoryIndex => (
          <div 
            key={categoryIndex}
            className={`category-badge ${categories.includes(categoryIndex) ? 'completed' : 'incomplete'}`}
            style={{ 
              backgroundColor: categories.includes(categoryIndex) ? categoryColors[categoryIndex] : '#e0e0e0'
            }}
          />
        ))}
      </div>
    );
  };
  
  // Get remaining words (words not in found groups)
  const getRemainingWords = () => {
    const foundWords = foundGroups.flatMap(group => group.words);
    return words.filter(word => !foundWords.includes(word));
  };
  
  // Check if current player has lives
  const hasLives = () => {
    const lives = playerLives[currentPlayerId] || 0;
    return lives > 0;
  };
  
  // Add this helper function to debug selected words
  const logSelectedWords = () => {
    console.log('Currently selected words:');
    selectedWords.forEach((word, index) => {
      console.log(`${index + 1}. ${word}`);
    });
  };
  
  // Function to handle returning to lobby
  const handleBackToLobby = async () => {
    // Set a leaving state to trigger the loading screen
    setIsLeaving(true);
    
    try {
      // Use the same leaveGame function that the Leave Game button uses
      const success = await leaveGame();
      
      // Only navigate if the leave was successful
      if (success) {
        // Navigate back to the home page
        navigate('/');
      } else {
        // If leaveGame fails but we still want to exit, force navigation
        console.log("Couldn't properly leave game, forcing navigation");
        
        // Clear any local storage related to this game
        const savedFoundGroups = localStorage.getItem(`foundGroups-${roomId}`);

        localStorage.removeItem(`shuffle-${roomId}`);
        localStorage.removeItem(`submissions-${roomId}`);
        localStorage.removeItem(`timer-start-${roomId}`);

        // If we had foundGroups, restore them
        if (savedFoundGroups) {
          localStorage.setItem(`foundGroups-${roomId}`, savedFoundGroups);
        }
        
        // Navigate anyway
        navigate('/');
      }
    } catch (error) {
      console.error("Error leaving game:", error);
      // Force navigation on error
      navigate('/');
    } finally {
      // Reset the leaving state if we're still on this page
      setIsLeaving(false);
    }
  };
  
  // Add a function to handle deselecting all words
  const handleDeselectAll = () => {
    if (selectedWords.length > 0) {
      setSelectedWords([]);
      console.log('Deselected all words');
    }
  };
  
  // Add this to your useEffect that listens for game events
  useEffect(() => {
    if (!socket) return;
    
    // Listen for game completion events
    socket.on('game_completed', (data) => {
      if (data.roomId === roomId) {
        setIsTimerRunning(false);
        // Clear the saved start time
        localStorage.removeItem(`timer-start-${roomId}`);
      }
    });
    
    socket.on('player_completed', (data) => {
      if (data.playerId === currentPlayerId) {
        setIsTimerRunning(false);
        // Clear the saved start time
        localStorage.removeItem(`timer-start-${roomId}`);
      }
    });
    
    return () => {
      socket.off('game_completed');
      socket.off('player_completed');
    };
  }, [socket, roomId, currentPlayerId]);
  
  // Add this handler for timer updates
  const handleTimeUpdate = (time) => {
    setCurrentTime(time);
  };
  
  // Add this to your useEffect that initializes the component
  useEffect(() => {
    // When the component mounts, request the latest game state from the server
    if (socket && roomId) {
      socket.emit('get_game_state', { roomId });
    }
    
    // Only use localStorage as a fallback if server data isn't available
    const savedFoundGroups = localStorage.getItem(`foundGroups-${roomId}`);
    if (savedFoundGroups && foundGroups.length === 0) {
      try {
        setFoundGroups(JSON.parse(savedFoundGroups));
      } catch (error) {
        console.error("Error parsing saved found groups:", error);
      }
    }
    
    // Try to load submission history from localStorage
    const savedSubmissions = localStorage.getItem(`submissions-${roomId}`);
    if (savedSubmissions) {
      try {
        const parsedSubmissions = JSON.parse(savedSubmissions);
        if (Array.isArray(parsedSubmissions)) {
          console.log('Initializing submission history from localStorage:', parsedSubmissions);
          setSubmissionHistory(parsedSubmissions);
        }
      } catch (error) {
        console.error('Error parsing saved submissions:', error);
      }
    }
  }, [roomId, socket, foundGroups.length]);
  
  // Format time in MM:SS.T format
  const formatTime = (seconds) => {
    if (!seconds && seconds !== 0) return '--:--';
    
    const minutes = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    const tenths = Math.floor((seconds % 1) * 10);
    
    return `${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${tenths}`;
  };
  
  // Add this to your useEffect that handles socket events
  useEffect(() => {
    if (!socket) return;
    
    // Listen for game state updates
    socket.on('game_state', (data) => {
      if (data.roomId === roomId) {
        console.log('Received game state:', data);
        
        // Find the current player in the game data
        const currentPlayer = data.game.players.find(player => {
          if (isGuest) {
            return player.guestId === currentPlayerId;
          } else {
            return player.userId === currentPlayerId;
          }
        });
        
        // If we found the current player and they have submissions, update the submission history
        if (currentPlayer && currentPlayer.submissions && currentPlayer.submissions.length > 0) {
          console.log('Loading submissions from game state:', currentPlayer.submissions);
          
          // Format the submissions to match our client-side format
          const formattedSubmissions = currentPlayer.submissions.map(sub => ({
            words: sub.words,
            time: sub.elapsedSeconds || 0,
            timestamp: sub.time,
            result: sub.result,
            categoryName: sub.categoryName,
            oneAway: sub.oneAway
          }));
          
          setSubmissionHistory(formattedSubmissions);
          
          // Also update localStorage
          localStorage.setItem(`submissions-${roomId}`, JSON.stringify(formattedSubmissions));
        } else {
          // Try to load from localStorage as a fallback
          const savedSubmissions = localStorage.getItem(`submissions-${roomId}`);
          if (savedSubmissions) {
            try {
              const parsedSubmissions = JSON.parse(savedSubmissions);
              if (Array.isArray(parsedSubmissions) && parsedSubmissions.length > 0) {
                console.log('Loading submissions from localStorage:', parsedSubmissions);
                setSubmissionHistory(parsedSubmissions);
              }
            } catch (error) {
              console.error('Error parsing saved submissions:', error);
            }
          }
        }
      }
    });
    
    // ... other socket event handlers
    
    return () => {
      socket.off('game_state');
      // ... other cleanup
    };
  }, [socket, roomId, currentPlayerId, isGuest]);
  
  // Get unfound categories
  const getUnfoundCategories = () => {
    if (!originalPuzzleRef.current) return [];
    
    const puzzle = originalPuzzleRef.current;
    
    // Get indices of categories the player has already found
    const foundCategoryIndices = foundGroups.map(group => group.categoryIndex);
    
    // Get unfound category data
    return Array.from({ length: 4 }, (_, index) => {
      if (!foundCategoryIndices.includes(index)) {
        const connection = puzzle.connections[index];
        return {
          categoryIndex: index,
          categoryName: puzzle.categories[index],
          words: connection.map(wordIndex => puzzle.words[wordIndex]),
          color: categoryColors[index]
        };
      }
      return null;
    }).filter(category => category !== null);
  };
  
  if (isLeaving) {
    return (
      <div className="game-room-loading">
        <h2>Leaving Game</h2>
        <div className="loading-spinner"></div>
        <p>Please wait while we clean up...</p>
      </div>
    );
  }
  
  if (!puzzle) {
    return <div className="loading-puzzle">Loading puzzle...</div>;
  }
  
  return (
    <div className="game-play-container">
      <div className="game-header">
        <GameTimer 
          isRunning={isTimerRunning} 
          roomId={roomId}
          onTimeUpdate={handleTimeUpdate} 
        />
        <div className="player-stats">
          {players.map((player, index) => {
            const playerId = player.userId || player.guestId;
            const isCurrentPlayer = playerId === getCurrentPlayerId();
            
            return (
              <div key={index} className={`player-stat-card ${isCurrentPlayer ? 'current-player' : ''}`}>
                <div className="player-name">{player.username}</div>
                <div className="player-lives">
                  Lives: {playerLives[playerId] || 0}
                </div>
                {renderCategoryBadges(playerId)}
              </div>
            );
          })}
        </div>
      </div>
      
      {/* Display found groups */}
      <div className="found-groups">
        {foundGroups.map((group, index) => (
          <div 
            key={index}
            className="found-group"
            style={{ backgroundColor: group.color }}
          >
            <div className="group-category">{group.categoryName}</div>
            <div className="group-words">
              {group.words.join(', ')}
            </div>
          </div>
        ))}
      </div>
      
      {/* Word grid with overlay message at the top */}
      <div className="word-grid-container">
        {oneAwayMessage && (
          <div className="one-away-overlay">
            {oneAwayMessage}
          </div>
        )}
        
        {!hasLives() && (
          <div className="unfound-categories">
            <h3>Missed Categories:</h3>
            {getUnfoundCategories().map((group, index) => (
              <div 
                key={index}
                className="found-group"
                style={{ backgroundColor: group.color }}
              >
                <div className="group-category">{group.categoryName}</div>
                <div className="group-words">
                  {group.words.join(', ')}
                </div>
              </div>
            ))}
          </div>
        )}
        
        {hasLives() && (
          <div 
            ref={wordGridRef}
            className={`word-grid ${isShaking ? 'shake' : ''}`}
          >
            {/* Only render words that aren't in found groups */}
            {getRemainingWords().map((word, index) => (
              <div 
                key={index}
                className={`word-card ${selectedWords.includes(word) ? 'selected' : ''}`}
                onClick={() => handleWordClick(word)}
              >
                {word}
              </div>
            ))}
          </div>
        )}
      </div>
      
      <div className="game-instructions">
        <p>Select 4 words that you think belong together</p>
      </div>
      
      <div className="game-controls">
        <button 
          className="shuffle-button"
          onClick={handleShuffle}
        >
          Shuffle
        </button>
        
        {/* Add the new Deselect All button */}
        <button 
          className={`deselect-button ${selectedWords.length > 0 ? 'active' : 'disabled'}`}
          onClick={handleDeselectAll}
          disabled={selectedWords.length === 0}
        >
          Deselect All
        </button>
        
        <button 
          className={`submit-button ${selectedWords.length === 4 && hasLives() ? 'active' : 'disabled'}`}
          onClick={handleSubmit}
          disabled={selectedWords.length !== 4 || !hasLives()}
        >
          Submit
        </button>
      </div>
      
      {!hasLives() && (
        <div className="no-lives-message">
          You have no lives left! Watch the status of other players or return to the lobby.
        </div>
      )}
      
      {/* Only show Back to Lobby when player is done */}
      {isPlayerDone && (
        <button 
          className="back-to-lobby-button"
          onClick={handleBackToLobby}
        >
          Back to Lobby
        </button>
      )}
      
      {submissionHistory.length > 0 && (
        <div className="submission-history">
          <h3>Submission History</h3>
          <ul>
            {submissionHistory.map((submission, index) => (
              <li key={index} className={`submission-item ${submission.result || 'pending'}`}>
                <div className="submission-time">
                  {formatTime(submission.time)}
                </div>
                <div className="submission-words">
                  {submission.words.join(', ')}
                </div>
                <div className="submission-result">
                  {submission.result === 'correct' ? 
                    `✓ ${submission.categoryName}` : 
                    submission.result === 'incorrect' ? 
                      (submission.oneAway ? '× (one away!)' : '×') : 
                      '...'}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};

export default GamePlayUI; 