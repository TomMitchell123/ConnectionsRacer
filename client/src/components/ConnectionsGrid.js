import React, { useState, useEffect } from 'react';
import { useGame } from '../contexts/GameContext';
import './ConnectionsGrid.css';

const ConnectionsGrid = ({ roomId }) => {
  const { game, submitGuess } = useGame();
  const [selectedWords, setSelectedWords] = useState([]);
  const [allWords, setAllWords] = useState([]);
  const [completedGroups, setCompletedGroups] = useState([]);
  
  const currentPlayer = game?.players.find(
    p => p.userId === game.currentPlayerId || p.guestId === game.currentPlayerId
  );
  
  useEffect(() => {
    if (game && game.connectionGroups) {
      const words = game.connectionGroups.flatMap(group => group.words);

      const shuffled = [...words].sort(() => Math.random() - 0.5);
      setAllWords(shuffled);
      
      if (currentPlayer) {
        setCompletedGroups(currentPlayer.completedGroups || []);
      }
    }
  }, [game, currentPlayer]);
  
  const handleWordClick = (word) => {
    if (selectedWords.includes(word)) {
      setSelectedWords(selectedWords.filter(w => w !== word));
    } else if (selectedWords.length < 4) {
      setSelectedWords([...selectedWords, word]);
    }
  };
  
  const handleSubmit = () => {
    if (selectedWords.length === 4) {
      submitGuess(roomId, selectedWords);
      setSelectedWords([]);
    }
  };
  
  const handleShuffle = () => {
    const remainingWords = allWords.filter(word => {
      return !game.connectionGroups
        .filter(group => completedGroups.includes(group.category))
        .flatMap(group => group.words)
        .includes(word);
    });
    
    const shuffled = [...remainingWords].sort(() => Math.random() - 0.5);
    
    const newAllWords = [...allWords];
    let shuffledIndex = 0;
    
    for (let i = 0; i < newAllWords.length; i++) {
      if (remainingWords.includes(newAllWords[i])) {
        newAllWords[i] = shuffled[shuffledIndex];
        shuffledIndex++;
      }
    }
    
    setAllWords(newAllWords);
  };
  
  if (!game || !game.connectionGroups) {
    return <div>Loading game...</div>;
  }
  
  const completedWords = game.connectionGroups
    .filter(group => completedGroups.includes(group.category))
    .flatMap(group => group.words);
  
  const remainingWords = allWords.filter(word => !completedWords.includes(word));
  
  return (
    <div className="connections-grid">
      <div className="lives-counter">
        Lives: {currentPlayer?.lives || 0}
      </div>
      
      <div className="completed-groups">
        {game.connectionGroups
          .filter(group => completedGroups.includes(group.category))
          .map((group, index) => (
            <div 
              key={index} 
              className="completed-group"
              style={{ backgroundColor: group.color }}
            >
              <div className="group-category">{group.category}</div>
              <div className="group-words">
                {group.words.join(', ')}
              </div>
            </div>
          ))}
      </div>
      
      <div className="word-grid">
        {remainingWords.map((word, index) => (
          <button
            key={index}
            className={`word-tile ${selectedWords.includes(word) ? 'selected' : ''}`}
            onClick={() => handleWordClick(word)}
            disabled={completedWords.includes(word)}
          >
            {word}
          </button>
        ))}
      </div>
      
      <div className="grid-controls">
        <button 
          className="shuffle-button"
          onClick={handleShuffle}
        >
          Shuffle
        </button>
        
        <button 
          className="submit-button"
          onClick={handleSubmit}
          disabled={selectedWords.length !== 4}
        >
          Submit
        </button>
      </div>
    </div>
  );
};

export default ConnectionsGrid; 