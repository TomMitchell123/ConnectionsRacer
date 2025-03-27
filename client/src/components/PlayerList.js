import React from 'react';
import { useGame } from '../contexts/GameContext';
import './PlayerList.css';

const PlayerList = ({ players }) => {
  const { game } = useGame();
  
  if (!players || players.length === 0) {
    return <div className="player-list empty">No players yet</div>;
  }
  
  return (
    <div className="player-list">
      <h3>Players</h3>
      <ul>
        {players.map((player, index) => {
          // Find completed groups for this player
          const completedGroups = player.completedGroups || [];
          const totalGroups = game?.connectionGroups?.length || 4;
          
          return (
            <li key={index} className="player-item">
              <div className="player-name">
                {player.isGuest ? `Guest_${player.guestId?.split('_')[1]}` : player.username}
                {game?.hostId === player.userId && ' (Host)'}
              </div>
              
              <div className="player-stats">
                <div className="player-lives">
                  Lives: {player.lives}
                </div>
                
                <div className="player-progress">
                  <div className="progress-bar">
                    <div 
                      className="progress-fill"
                      style={{ width: `${(completedGroups.length / totalGroups) * 100}%` }}
                    ></div>
                  </div>
                  <span>{completedGroups.length}/{totalGroups}</span>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
};

export default PlayerList; 