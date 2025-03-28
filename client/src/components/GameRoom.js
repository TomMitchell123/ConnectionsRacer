import React, { useState, useEffect } from 'react';

const GameRoom = ({ roomId, players, isHost, handleLeaveGame, gameState, isProcessingGameAction }) => {
  const [leaveButtonEnabled, setLeaveButtonEnabled] = useState(false);
  const [isLeaving, setIsLeaving] = useState(false);
  
  // Disable the leave button for 2 seconds after component mounts
  useEffect(() => {
    const timer = setTimeout(() => {
      setLeaveButtonEnabled(true);
    }, 2000);
    
    return () => clearTimeout(timer);
  }, []);
  
  const handleLeaveClick = async () => {
    setIsLeaving(true);
    await handleLeaveGame();
    // No need to reset isLeaving as component will unmount
  };
  
  return (
    <div className="game-room">
      {/* Game content */}
      <div className="game-content">
        {gameState === 'waiting' ? (
          <WaitingRoom 
            roomId={roomId}
            players={players}
            isHost={isHost}
            // other props
          />
        ) : (
          <GamePlayUI 
            puzzle={puzzle}
            roomId={roomId}
            players={players}
            // other props
          />
        )}
      </div>
      
      {/* Only show Leave Game button in waiting room, not during gameplay */}
      {gameState === 'waiting' && (
        <button 
          className={`leave-button ${isLeaving ? 'leaving' : ''}`}
          onClick={handleLeaveClick}
          disabled={isProcessingGameAction || !leaveButtonEnabled || isLeaving}
        >
          {isLeaving ? (
            <span className="leaving-text">
              <span className="dot-animation">Leaving Game</span>
            </span>
          ) : (
            'Leave Game'
          )}
        </button>
      )}
    </div>
  );
};

export default GameRoom; 