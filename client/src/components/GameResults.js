import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import './GameResults.css';

const GameResults = ({ results }) => {
  const navigate = useNavigate();
  const [expandedPlayer, setExpandedPlayer] = useState(null);
  
  const handlePlayAgain = () => {
    navigate('/');
  };
  
  const formatTime = (seconds) => {
    if (!seconds && seconds !== 0) return 'DNF';
    
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = (seconds % 60).toFixed(1);
    
    if (minutes > 0) {
      return `${minutes}m ${remainingSeconds}s`;
    } else {
      return `${remainingSeconds}s`;
    }
  };
  
  const formatSubmissionTime = (seconds) => {
    if (!seconds && seconds !== 0) return '--:--';
    
    const minutes = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    const tenths = Math.floor((seconds % 1) * 10);
    
    return `${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${tenths}`;
  };
  
  const togglePlayerDetails = (index) => {
    if (expandedPlayer === index) {
      setExpandedPlayer(null);
    } else {
      setExpandedPlayer(index);
    }
  };
  
  return (
    <div className="game-results">
      <h2>Game Results</h2>
      
      <div className="results-list">
        {results.map((player, index) => {
          return (
            <div key={index} className={`result-item ${index === 0 ? 'winner' : ''}`}>
              <div 
                className="result-header" 
                onClick={() => togglePlayerDetails(index)}
              >
                <div className="result-position">{index + 1}</div>
                <div className="result-player">
                  {player.isGuest ? `Guest_${player.guestId?.split('_')[1]}` : player.username}
                </div>
                <div className="result-stats">
                  <div>Groups: {player.completedCategories?.length || 0}/4</div>
                  <div>Lives: {player.lives}</div>
                  <div>Time: {formatTime(player.timeTaken)}</div>
                </div>
                <div className="expand-icon">
                  {expandedPlayer === index ? '▼' : '▶'}
                </div>
              </div>
              
              {expandedPlayer === index && player.submissions && player.submissions.length > 0 && (
                <div className="submission-history">
                  <h4>Submission History</h4>
                  <ul className="submission-list">
                    {player.submissions.map((submission, subIndex) => (
                      <li key={subIndex} className={`submission-item ${submission.result || ''}`}>
                        <div className="submission-time">
                          {submission.formattedTime || formatSubmissionTime(submission.elapsedSeconds)}
                        </div>
                        <div className="submission-words">
                          {submission.words.join(', ')}
                        </div>
                        <div className="submission-result">
                          {submission.categoryName ? `✓ ${submission.categoryName}` : '×'}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          );
        })}
      </div>
      
      <button className="play-again-button" onClick={handlePlayAgain}>
        Play Again
      </button>
    </div>
  );
};

export default GameResults;