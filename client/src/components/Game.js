import React, { useState, useEffect } from 'react';
import './Game.css';
import io from 'socket.io-client';
import useAnonymousId from '../hooks/useAnonymousId';

const initialCategories = [
  {
    name: 'Things that are yellow',
    words: ['Banana', 'Sun', 'Lemon', 'Daffodil'],
    color: '#f4e285',
    completed: false,
  },
  {
    name: 'Types of trees',
    words: ['Oak', 'Maple', 'Pine', 'Birch'],
    color: '#a4be7b',
    completed: false,
  },
  {
    name: 'Ocean creatures',
    words: ['Shark', 'Whale', 'Dolphin', 'Octopus'],
    color: '#b8c0e4',
    completed: false,
  },
  {
    name: 'Musical instruments',
    words: ['Piano', 'Guitar', 'Violin', 'Drums'],
    color: '#b27bc4',
    completed: false,
  },
];

const shuffleArray = (array) => {
  const newArray = [...array];
  for (let i = newArray.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [newArray[i], newArray[j]] = [newArray[j], newArray[i]];
  }
  return newArray;
};

const isOneAway = (selected) => {
  if (selected.length !== 4) return false;
  
  // Count occurrences of each category in selection
  const categoryCounts = selected.reduce((acc, word) => {
    acc[word.categoryIndex] = (acc[word.categoryIndex] || 0) + 1;
    return acc;
  }, {});

  // If any category has exactly 3 words selected, it's "one away"
  return Object.values(categoryCounts).includes(3);
};

const getElementByText = (selector, text) => {
  const elements = document.querySelectorAll(selector);
  return Array.from(elements).find(element => 
    element.textContent.trim() === text.trim()
  );
};

const socket = io('http://localhost:5000', {
  withCredentials: true
});

const StatsPanel = ({ timer, gameStats }) => {
  const formatTime = (seconds) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  return (
    <div className="stats-panel">
      <div className="timer">
        <h3>Time</h3>
        <div className="time-display">{formatTime(timer)}</div>
      </div>
      <div className="stats">
        <h3>Stats</h3>
        <div className="stat-item">
          <span>Best Success Time:</span>
          <span>{gameStats.bestTime === Infinity ? '--:--' : formatTime(gameStats.bestTime)}</span>
        </div>
        <div className="stat-item">
          <span>Average Success Time:</span>
          <span>{gameStats.averageTime ? formatTime(gameStats.averageTime) : '--:--'}</span>
        </div>
        <div className="stat-item">
          <span>Games Played:</span>
          <span>{gameStats.gamesPlayed}</span>
        </div>
        <div className="stat-item">
          <span>Success Rate:</span>
          <span>{Math.round(gameStats.successRate)}%</span>
        </div>
      </div>
    </div>
  );
};

const OpponentPanel = ({ opponents }) => {
  return (
    <div className="opponent-panel">
      <h3>Opponents</h3>
      {opponents.map((opponent, index) => (
        <div key={opponent.id} className="opponent-progress">
          <div className="opponent-name">{opponent.name}</div>
          <div className="category-indicators">
            {[0, 1, 2, 3].map(i => (
              <div 
                key={i}
                className={`category-indicator ${opponent.completedCategories[i] ? 'completed' : ''}`}
                style={{
                  backgroundColor: opponent.completedCategories[i] ? 
                    initialCategories[opponent.completedCategories[i] - 1].color : '#e6e6e6'
                }}
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
};

const Game = () => {
  const [categories, setCategories] = useState(() => {
    const saved = localStorage.getItem('gameCategories');
    return saved ? JSON.parse(saved) : initialCategories;
  });

  const [shuffledWords, setShuffledWords] = useState(() => {
    const saved = localStorage.getItem('shuffledWords');
    if (saved) {
      return JSON.parse(saved);
    }
    const allWords = initialCategories.flatMap(cat => 
      cat.words.map(word => ({
        word,
        categoryIndex: initialCategories.indexOf(cat)
      }))
    );
    return shuffleArray(allWords);
  });

  const [selectedWords, setSelectedWords] = useState(() => {
    const saved = localStorage.getItem('selectedWords');
    return saved ? JSON.parse(saved) : [];
  });
  const [shake, setShake] = useState(false);
  const [attempts, setAttempts] = useState(4);
  const [showOneAway, setShowOneAway] = useState(false);
  const [completedRows, setCompletedRows] = useState([]);
  const [timer, setTimer] = useState(0);
  const [gameStats, setGameStats] = useState(() => {
    const saved = localStorage.getItem('gameStats');
    return saved ? JSON.parse(saved) : {
      averageTime: 0,
      bestTime: Infinity,
      gamesPlayed: 0,
      successRate: 0,
      gamesWon: 0
    };
  });
  const [opponents, setOpponents] = useState([]);
  const [gameActive, setGameActive] = useState(true);
  const anonymousId = useAnonymousId();

  useEffect(() => {
    if (!anonymousId) return; // Wait for ID to be available
    
    const socket = io('http://localhost:5000', {
      withCredentials: true,
      query: { anonymousId }
    });

    // Socket connection listeners
    socket.on('connect', () => {
      console.log('Connected to server');
    });

    socket.on('disconnect', () => {
      console.log('Disconnected from server');
    });

    // Cleanup on component unmount
    return () => {
      socket.off('connect');
      socket.off('disconnect');
    };
  }, [anonymousId]);

  useEffect(() => {
    socket.on('opponentProgress', (data) => {
      setOpponents(prevOpponents => {
        const updatedOpponents = [...prevOpponents];
        const opponentIndex = updatedOpponents.findIndex(o => o.id === data.id);
        if (opponentIndex !== -1) {
          updatedOpponents[opponentIndex].completedCategories = data.completedCategories;
        }
        return updatedOpponents;
      });
    });

    socket.on('opponentJoined', (opponent) => {
      setOpponents(prev => [...prev, opponent]);
    });

    socket.on('opponentLeft', (opponentId) => {
      setOpponents(prev => prev.filter(o => o.id !== opponentId));
    });

    return () => {
      socket.off('opponentProgress');
      socket.off('opponentJoined');
      socket.off('opponentLeft');
    };
  }, []);

  const isGameActive = completedRows.length < 4 && attempts > 0;

  useEffect(() => {
    let interval;
    
    if (isGameActive) {
      interval = setInterval(() => {
        setTimer(prev => prev + 1);
      }, 1000);
    } else if (!isGameActive && gameActive) {
      // Game just ended
      setGameActive(false);
      clearInterval(interval);

      // Update game stats
      setGameStats(prev => {
        const newGamesPlayed = prev.gamesPlayed + 1;
        const gameWon = completedRows.length === 4;
        const newGamesWon = gameWon ? prev.gamesWon + 1 : prev.gamesWon;
        
        let newBestTime = prev.bestTime;
        let newAverageTime = prev.averageTime;
        
        if (gameWon) {
          // Update best time if this game was won and time is better
          newBestTime = timer < prev.bestTime ? timer : prev.bestTime;
          
          // Calculate new average time only for successful games
          const totalSuccessTime = (prev.averageTime * prev.gamesWon) + timer;
          newAverageTime = Math.round(totalSuccessTime / newGamesWon);
        }
        
        // Calculate success rate
        const newSuccessRate = (newGamesWon / newGamesPlayed) * 100;

        const newStats = {
          bestTime: newBestTime,
          averageTime: newAverageTime,
          gamesPlayed: newGamesPlayed,
          gamesWon: newGamesWon,
          successRate: newSuccessRate
        };

        // Save to localStorage
        localStorage.setItem('gameStats', JSON.stringify(newStats));
        return newStats;
      });

      // Show all remaining categories regardless of win/loss
      const remainingCategories = categories
        .filter(cat => !completedRows.some(row => row.categoryIndex === categories.indexOf(cat)))
        .map((cat, index) => ({
          categoryIndex: categories.indexOf(cat),
          rowIndex: completedRows.length + index,
          category: cat
        }));
      
      setCompletedRows(prev => [...prev, ...remainingCategories]);
    }
    
    return () => clearInterval(interval);
  }, [completedRows.length, attempts, gameActive, timer, categories]);

  useEffect(() => {
    if (!isGameActive && gameActive) {
      // Your existing stats calculation
      const gameData = {
        time: timer,
        won: completedRows.length === 4
      };
      
      // Emit to server
      socket.emit('gameComplete', gameData);
    }
  }, [completedRows.length, attempts, gameActive, timer, isGameActive]);

  useEffect(() => {
    if (!socket) return;
    
    socket.on('statsUpdate', (newStats) => {
      setGameStats(newStats);
      localStorage.setItem('gameStats', JSON.stringify(newStats));
    });
    
    return () => socket.off('statsUpdate');
  }, [socket]);

  const handleWordClick = (wordObj) => {
    if (!gameActive) return;
    
    if (selectedWords.some(w => w.word === wordObj.word && w.categoryIndex === wordObj.categoryIndex)) {
      setSelectedWords(selectedWords.filter(w => w.word !== wordObj.word));
      setShowOneAway(false);
    } else if (selectedWords.length < 4) {
      const newSelected = [...selectedWords, wordObj];
      setSelectedWords(newSelected);
    }
  };

  const handleSubmit = () => {
    if (selectedWords.length === 4) {
      checkSelection(selectedWords);
    }
  };

  const handleShuffle = () => {
    // Get all words from categories that aren't completed
    const allWords = categories
      .filter(cat => !cat.completed)
      .flatMap(cat => cat.words.map(word => ({
        word,
        categoryIndex: categories.indexOf(cat)
      })));
    const shuffled = shuffleArray(allWords);
    
    // Keep selected words in their selected state after shuffle
    const reorderedSelected = selectedWords
      .filter(selected => allWords.some(w => w.word === selected.word))
      .map(selected => 
        shuffled.find(word => word.word === selected.word && word.categoryIndex === selected.categoryIndex)
      );
    
    setSelectedWords(reorderedSelected);
    setShuffledWords(shuffled);
  };

  const checkSelection = (selected) => {
    const categoryIndex = selected[0].categoryIndex;
    const allSameCategory = selected.every(s => s.categoryIndex === categoryIndex);

    if (allSameCategory) {
      // Always place the completed category in the next available row from top
      const nextRowIndex = completedRows.length; // 0 for first solved category, 1 for second, etc.
      
      const newCompletedRow = {
        categoryIndex,
        rowIndex: nextRowIndex, // This will now be sequential
        category: categories[categoryIndex]
      };
      
      setCompletedRows([...completedRows, newCompletedRow]);

      // Update categories as completed
      const updatedCategories = [...categories];
      updatedCategories[categoryIndex].completed = true;
      setCategories(updatedCategories);
      
      setSelectedWords([]);
      handleShuffle();
    } else {
      setShake(true);
      setTimeout(() => setShake(false), 500);
      setSelectedWords([]);
      setAttempts(prev => prev - 1);
      
      if (isOneAway(selected)) {
        setShowOneAway(true);
        setTimeout(() => setShowOneAway(false), 2000);
      }
    }
  };

  const resetGame = () => {
    setSelectedWords([]);
    setCompletedRows([]);
    setAttempts(4);
    setShowOneAway(false);
    setShake(false);
    setTimer(0);
    setGameActive(true);
    
    // Reset categories to initial state
    setCategories(initialCategories);

    // Create fresh shuffled words from all categories
    const allWords = initialCategories.flatMap(cat => 
      cat.words.map(word => ({
        word,
        categoryIndex: initialCategories.indexOf(cat)
      }))
    );
    
    setShuffledWords(shuffleArray(allWords));

    // Clear any selected class from word boxes
    const wordBoxes = document.querySelectorAll('.word-box');
    wordBoxes.forEach(box => {
      box.classList.remove('selected');
      box.classList.remove('correct');
      box.style.removeProperty('--gather-x');
      box.style.removeProperty('--gather-y');
      box.style.removeProperty('--sequence');
      box.style.removeProperty('--category-color');
    });

    // Clear localStorage
    localStorage.removeItem('gameCategories');
    localStorage.removeItem('shuffledWords');
    localStorage.removeItem('selectedWords');
    localStorage.removeItem('completedRows');
    localStorage.removeItem('attempts');
  };

  const handleNewGame = () => {
    // Reset all necessary state variables
    setSelectedWords([]);
    setCompletedRows([]);
    setAttempts(4); // Reset attempts to initial value
    setShowOneAway(false);
    setShake(false);
    setTimer(0);
    setGameActive(true);
    
    // Reset categories to initial state
    setCategories(initialCategories);

    // Create fresh shuffled words from all categories
    const allWords = initialCategories.flatMap(cat => 
      cat.words.map(word => ({
        word,
        categoryIndex: initialCategories.indexOf(cat)
      }))
    );
    
    setShuffledWords(shuffleArray(allWords));

    // Clear any selected class from word boxes
    const wordBoxes = document.querySelectorAll('.word-box');
    wordBoxes.forEach(box => {
      box.classList.remove('selected');
      box.classList.remove('correct');
      box.style.removeProperty('--gather-x');
      box.style.removeProperty('--gather-y');
      box.style.removeProperty('--sequence');
      box.style.removeProperty('--category-color');
    });

    // Clear localStorage
    localStorage.removeItem('gameCategories');
    localStorage.removeItem('shuffledWords');
    localStorage.removeItem('selectedWords');
    localStorage.removeItem('completedRows');
    localStorage.removeItem('attempts');
  };

  return (
    <div className="game">
      <StatsPanel timer={timer} gameStats={gameStats} />
      <div className="game-content">
        <div className="game-header">
          <h1>Connections Racer</h1>
          <div className="attempts-counter">
            Attempts remaining: {attempts}
          </div>
          <button className="new-game-button" onClick={handleNewGame}>
            New Game
          </button>
        </div>
        
        <div className="playing-area">
          {showOneAway && (
            <div className="one-away-message">One away!</div>
          )}
          <div className={`word-grid ${shake ? 'shake' : ''}`}>
            {completedRows.map((completed, index) => (
              <div
                key={`completed-${index}`}
                className="completed-category-banner"
                style={{
                  backgroundColor: completed.category.color,
                  gridRow: index + 1,
                  gridColumn: '1 / -1'
                }}
              >
                <div className="category-name">{completed.category.name}</div>
                <div className="category-words">
                  {completed.category.words.join(', ')}
                </div>
              </div>
            ))}
            
            {shuffledWords
              .filter(wordObj => 
                !completedRows.some(row => 
                  row.category.words.includes(wordObj.word)
                )
              )
              .map((wordObj, index) => {
                const row = Math.floor(index / 4) + completedRows.length;
                const col = index % 4 + 1;
                
                return (
                  <div
                    key={`word-${index}`}
                    className={`word-box ${
                      selectedWords.some(
                        selected => selected.word === wordObj.word
                      ) ? 'selected' : ''
                    }`}
                    style={{
                      gridRow: row + 1,
                      gridColumn: col
                    }}
                    onClick={() => handleWordClick(wordObj)}
                  >
                    {wordObj.word}
                  </div>
                );
              })}
          </div>
        </div>

        <div className="game-buttons">
          <button 
            className="submit-button" 
            disabled={selectedWords.length !== 4}
            onClick={handleSubmit}
          >
            Submit
          </button>
          <button 
            className="shuffle-button" 
            onClick={handleShuffle}
          >
            Shuffle
          </button>
        </div>
      </div>
      <OpponentPanel opponents={opponents} />
    </div>
  );
};

export default Game; 