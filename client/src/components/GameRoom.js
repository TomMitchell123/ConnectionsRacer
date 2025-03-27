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
        className="leave-game-button"
        onClick={handleLeaveGame}
      >
        Leave Game
      </button>
    )}
  </div>
); 