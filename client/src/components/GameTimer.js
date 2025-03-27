import React, { useState, useEffect, useRef } from 'react';
import './GameTimer.css';

const GameTimer = ({ isRunning = true, roomId, onTimeUpdate }) => {
  const [elapsedTime, setElapsedTime] = useState(0);
  const intervalRef = useRef(null);
  const startTimeRef = useRef(null);
  
  useEffect(() => {
    // Try to load the start time from localStorage
    const savedStartTime = localStorage.getItem(`timer-start-${roomId}`);
    
    if (isRunning) {
      // If we have a saved start time, use it
      if (savedStartTime) {
        startTimeRef.current = parseInt(savedStartTime, 10);
      } else {
        // Otherwise, set a new start time
        startTimeRef.current = Date.now();
        // And save it to localStorage
        localStorage.setItem(`timer-start-${roomId}`, startTimeRef.current.toString());
      }
      
      // Clear any existing interval
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
      }
      
      // Set up a new interval
      intervalRef.current = setInterval(() => {
        const currentTime = Date.now();
        const newElapsedTime = (currentTime - startTimeRef.current) / 1000;
        setElapsedTime(newElapsedTime);
        
        // Call the onTimeUpdate callback with the current elapsed time
        if (onTimeUpdate) {
          onTimeUpdate(newElapsedTime);
        }
      }, 100); // Update every 100ms for smoother display
    } else if (intervalRef.current) {
      // Stop the timer
      clearInterval(intervalRef.current);
      
      // If the game is over, clear the saved start time
      if (!isRunning) {
        localStorage.removeItem(`timer-start-${roomId}`);
      }
    }
    
    // Cleanup on unmount
    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
      }
    };
  }, [isRunning, roomId, onTimeUpdate]);
  
  const formatTime = () => {
    const minutes = Math.floor(elapsedTime / 60);
    const seconds = Math.floor(elapsedTime % 60);
    const tenths = Math.floor((elapsedTime % 1) * 10);
    
    return `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}.${tenths}`;
  };
  
  return (
    <div className="game-timer">
      <span className="timer-label">Time:</span>
      <span className="timer-value">{formatTime()}</span>
    </div>
  );
};

export default GameTimer; 