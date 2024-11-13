import React, { useState, useEffect } from 'react';
import './Game.css';
import io from 'socket.io-client';

const initialCategories = [
  {
    name: 'Things that are yellow',
    words: ['Banana', 'Sun', 'Lemon', 'Daffodil'],
    color: '#f9d342',
    completed: false,
  },
  {
    name: 'Types of trees',
    words: ['Oak', 'Maple', 'Pine', 'Birch'],
    color: '#43a047',
    completed: false,
  },
  {
    name: 'Ocean creatures',
    words: ['Shark', 'Whale', 'Dolphin', 'Octopus'],
    color: '#1e88e5',
    completed: false,
  },
  {
    name: 'Musical instruments',
    words: ['Piano', 'Guitar', 'Violin', 'Drums'],
    color: '#8e24aa',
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
    const allWords = categories
      .filter(cat => !cat.completed)
      .flatMap(cat => cat.words.map(word => ({
        word,
        categoryIndex: categories.indexOf(cat)
      })));
    return allWords;
  });

  const [selectedWords, setSelectedWords] = useState([]);
  const [shake, setShake] = useState(false);
  const [attempts, setAttempts] = useState(() => {
    const saved = localStorage.getItem('attempts');
    return saved ? parseInt(saved) : 4;
  });
  const [showOneAway, setShowOneAway] = useState(false);

  useEffect(() => {
    localStorage.setItem('gameCategories', JSON.stringify(categories));
    localStorage.setItem('shuffledWords', JSON.stringify(shuffledWords));
    localStorage.setItem('attempts', attempts.toString());
  }, [categories, shuffledWords, attempts]);

  const handleWordClick = (wordObj) => {
    if (selectedWords.includes(wordObj)) {
      setSelectedWords(selectedWords.filter(w => w !== wordObj));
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
    const allWords = categories
      .filter(cat => !cat.completed)
      .flatMap(cat => cat.words.map(word => ({
        word,
        categoryIndex: categories.indexOf(cat)
      })));
    const shuffled = shuffleArray(allWords);
    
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
      // Add animation class to selected words
      setSelectedWords(selected.map(word => ({...word, correct: true})));
      
      setTimeout(() => {
        const updatedCategories = [...categories];
        updatedCategories[categoryIndex].completed = true;
        setCategories(updatedCategories);
        setSelectedWords([]);
        handleShuffle();
      }, 500);
    } else {
      setShake(true);
      setTimeout(() => setShake(false), 500);
      setSelectedWords([]);
      setAttempts(attempts - 1);
      
      if (isOneAway(selected)) {
        setShowOneAway(true);
        setTimeout(() => setShowOneAway(false), 2000);
      }
    }
  };

  const handleNewGame = () => {
    localStorage.clear(); // Clear saved game state
    setCategories(initialCategories);
    setAttempts(4);
    setSelectedWords([]);
    setShowOneAway(false);
    setShake(false);
    
    const allWords = initialCategories
      .flatMap(cat => cat.words.map(word => ({
        word,
        categoryIndex: initialCategories.indexOf(cat)
      })));
    setShuffledWords(shuffleArray(allWords));
  };

  useEffect(() => {
    const socket = io('http://localhost:5000');
    
    socket.on('connect', () => {
      console.log('Connected to server');
    });

    return () => {
      socket.disconnect();
    };
  }, []);

  return (
    <div className="game">
      <div className="game-header">
        <h1>Connections Racer</h1>
        <button className="new-game-button" onClick={handleNewGame}>
          New Game
        </button>
      </div>
      <div className="attempts">Attempts remaining: {attempts}</div>
      
      <div className="completed-categories">
        {categories.filter(cat => cat.completed).map((category, index) => (
          <div key={index} className="category completed" style={{ backgroundColor: category.color }}>
            <div className="category-name">{category.name}</div>
            <div className="category-words">
              {category.words.join(', ')}
            </div>
          </div>
        ))}
      </div>

      <div className="playing-area">
        {showOneAway && (
          <div className="one-away-message">
            One away!
          </div>
        )}
        <div className={`word-grid ${shake ? 'shake' : ''}`}>
          {shuffledWords.map((wordObj, index) => (
            <div
              key={index}
              className={`word-box ${selectedWords.includes(wordObj) ? 'selected' : ''} ${wordObj.correct ? 'correct' : ''}`}
              onClick={() => handleWordClick(wordObj)}
            >
              {wordObj.word}
            </div>
          ))}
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
        <button className="shuffle-button" onClick={handleShuffle}>
          Shuffle
        </button>
      </div>
    </div>
  );
};

export default Game; 