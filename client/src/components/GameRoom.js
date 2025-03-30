import React, { useState, useEffect } from 'react';

const GameRoom = ({ roomId, players, isHost, handleLeaveGame, gameState, isProcessingGameAction }) => {
  const [leaveButtonEnabled, setLeaveButtonEnabled] = useState(false);
  const [isLeaving, setIsLeaving] = useState(false);
  
  useEffect(() => {
    const timer = setTimeout(() => {
      setLeaveButtonEnabled(true);
    }, 2000);
    
    return () => clearTimeout(timer);
  }, []);
  
  const handleLeaveClick = async () => {
    setIsLeaving(true);
    await handleLeaveGame();
  };
  
  return (
    <div className="game-room">
      <div className="game-content">
        {gameState === 'waiting' ? (
          <WaitingRoom 
            roomId={roomId}
            players={players}
            isHost={isHost}
          />
        ) : (
          <GamePlayUI 
            puzzle={puzzle}
            roomId={roomId}
            players={players}
          />
        )}
      </div>
      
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