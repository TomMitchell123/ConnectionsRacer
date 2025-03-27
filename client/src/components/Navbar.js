import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useGame } from '../contexts/GameContext';
import './Navbar.css';

const Navbar = () => {
  const navigate = useNavigate();
  const { checkIsAuthenticated, logout, user, isGuest } = useAuth();
  const { currentGame } = useGame();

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
    </nav>
  );
};

export default Navbar; 