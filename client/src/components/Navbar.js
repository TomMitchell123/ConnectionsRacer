import React, { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useGame } from '../contexts/GameContext';
import './Navbar.css';

const Navbar = () => {
  const navigate = useNavigate();
  const { checkIsAuthenticated, logout, user, isGuest } = useAuth();
  const { currentGame } = useGame();
  const [darkMode, setDarkMode] = useState(false);

  useEffect(() => {
    // Initialize dark mode state from localStorage and DOM state
    const savedDarkMode = localStorage.getItem('darkMode') === 'true';
    
    // Make sure state matches what's in the DOM
    setDarkMode(savedDarkMode);
    
    // Ensure DOM classes match the localStorage value
    if (savedDarkMode) {
      document.documentElement.classList.add('dark-mode');
      document.body.classList.add('dark-mode');
    } else {
      document.documentElement.classList.remove('dark-mode');
      document.body.classList.remove('dark-mode');
    }
  }, []);

  const toggleDarkMode = () => {
    // Get the current state from the DOM to ensure consistency
    const isDarkMode = document.documentElement.classList.contains('dark-mode');
    const newDarkMode = !isDarkMode;
    
    // Update state
    setDarkMode(newDarkMode);
    
    // Update DOM
    if (newDarkMode) {
      document.documentElement.classList.add('dark-mode');
      document.body.classList.add('dark-mode');
    } else {
      document.documentElement.classList.remove('dark-mode');
      document.body.classList.remove('dark-mode');
    }
    
    // Update localStorage
    localStorage.setItem('darkMode', newDarkMode);
  };

  const handleLogout = () => {
    logout();
    navigate('/');
  };

  return (
    <nav className="navbar">
      <div className="navbar-container">
        <div className="navbar-brand">
          <Link to="/">Connections Racer</Link>
        </div>
        
        <div className="navbar-menu">
          <Link to="/" className="navbar-item">Home</Link>
          <Link to="/leaderboard" className="navbar-item">Leaderboard</Link>
          
          {checkIsAuthenticated() ? (
            <>
              {!isGuest && user?.username && (
                <Link to={`/profile/${user.username}`} className="navbar-item">
                  {user.username || 'Profile'}
                </Link>
              )}
              
              <button onClick={handleLogout} className="navbar-button logout-button">
                Logout
              </button>
            </>
          ) : (
            <>
              <Link to="/login" className="navbar-item">Login</Link>
            </>
          )}
        </div>
      </div>
      
      {/* Dark mode toggle button - now positioned fixed at bottom right */}
      <button onClick={toggleDarkMode} className="theme-toggle-fixed">
        {darkMode ? '☀️' : '🌙'}
      </button>
    </nav>
  );
};

export default Navbar; 