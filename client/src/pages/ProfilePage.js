import React, { useState, useEffect } from 'react';
import { useParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import axios from 'axios';
import './ProfilePage.css';

const ProfilePage = () => {
  const { username } = useParams();
  const { user: currentUser, token } = useAuth();
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [retryCount, setRetryCount] = useState(0);
  const maxRetries = 5;
  const retryDelay = 1500; // 1.5 seconds between retries
  const apiUrl = process.env.REACT_APP_API_URL || 'http://localhost:5001';
  const [expandedGame, setExpandedGame] = useState(null);

  useEffect(() => {
    let isMounted = true;
    let retryTimeout;

    const fetchUserProfile = async () => {
      try {
        console.log(`[DEBUG] Fetching profile data for ${username}`);
        if (!isMounted) return;
        
        // If viewing own profile and we already have the data
        if (currentUser && username === currentUser.username) {
          setUser(currentUser);
          setLoading(false);
          setError(null);
          return;
        }
        
        // Otherwise fetch from API with authentication token
        const config = {
          headers: {
            'x-auth-token': token
          }
        };
        
        const response = await axios.get(`${apiUrl}/api/users/profile/${username}`, config);
        
        console.log(`[DEBUG] Profile data received:`, {
          gamesPlayed: response.data.gamesPlayed,
          wins: response.data.wins,
          gameHistoryLength: response.data.gameHistory?.length
        });
        
        if (isMounted) {
          setUser(response.data);
          setLoading(false);
          setError(null);
        }
      } catch (err) {
        console.error('[DEBUG] Error fetching profile:', err);
        
        if (isMounted) {
          // If we haven't exceeded max retries, schedule another attempt
          if (retryCount < maxRetries) {
            setLoading(true);
            retryTimeout = setTimeout(() => {
              if (isMounted) {
                setRetryCount(prev => prev + 1);
              }
            }, retryDelay);
          } else {
            // After max retries, show error
            setError(err.response?.data?.msg || 'Failed to load profile data');
            setLoading(false);
          }
        }
      }
    };

    fetchUserProfile();

    // Cleanup function
    return () => {
      isMounted = false;
      clearTimeout(retryTimeout);
    };
  }, [username, token, currentUser, apiUrl, retryCount]);

  useEffect(() => {
    if (user && user.gameHistory) {
      console.log('Game history:', user.gameHistory);
      user.gameHistory.forEach((game, index) => {
        console.log(`Game ${index} submissions:`, game.submissions);
      });
    }
  }, [user]);

  // Manual retry handler
  const handleRetry = () => {
    setError(null);
    setLoading(true);
    setRetryCount(0); // Reset retry count to start fresh
  };

  const formatDate = (dateString) => {
    const date = new Date(dateString);
    return date.toLocaleDateString() + ' ' + date.toLocaleTimeString();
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
  
  const formatSubmissionTime = (timeValue) => {
    if (!timeValue && timeValue !== 0) return '--:--';
    
    // It's a number of seconds
    const minutes = Math.floor(timeValue / 60);
    const secs = Math.floor(timeValue % 60);
    const tenths = Math.floor((timeValue % 1) * 10);
    
    return `${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${tenths}`;
  };
  
  const toggleGameDetails = (index) => {
    if (expandedGame === index) {
      setExpandedGame(null);
    } else {
      setExpandedGame(index);
    }
  };

  if (loading) {
    return (
      <div className="profile-page">
        <div className="profile-container">
          <div className="profile-section">
            <h2>Loading Profile</h2>
            <p>Please wait while we retrieve the profile data...</p>
          </div>
        </div>
      </div>
    );
  }

  if (error || !user) {
    return (
      <div className="profile-page">
        <div className="profile-container">
          <div className="error-message">
            {error || 'User not found'}
            <button className="retry-button" onClick={handleRetry}>
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="profile-page">
      <div className="profile-container">
        <div className="profile-header">
          <div className="profile-avatar">
            {user.avatar ? (
              <img src={user.avatar} alt="Profile" />
            ) : (
              <div className="avatar-placeholder">
                {user.username.charAt(0).toUpperCase()}
              </div>
            )}
          </div>
          <div className="profile-info">
            <h1>{user.username}</h1>
            {user.email && <p className="profile-email">{user.email}</p>}
            <p className="profile-rating">Rating: {user.rating || 1000}</p>
          </div>
        </div>
        
        <div className="profile-stats">
          <div className="stat-card">
            <div className="stat-value">{user.gamesPlayed || 0}</div>
            <div className="stat-label">Games Played</div>
          </div>
          <div className="stat-card">
            <div className="stat-value">{user.wins || 0}</div>
            <div className="stat-label">Solves</div>
          </div>
          <div className="stat-card">
            <div className="stat-value">
              {user.gamesPlayed ? ((user.wins / user.gamesPlayed) * 100).toFixed(1) : 0}%
            </div>
            <div className="stat-label">Solve Rate</div>
          </div>
        </div>
        
        <div className="profile-section">
          <h2>Game History</h2>
          <div className="game-history">
            {user.gameHistory && user.gameHistory.length > 0 ? (
              <div className="game-history-list">
                {user.gameHistory.map((game, index) => {
                  // Determine if this should be a win based on completed categories
                  const shouldBeWin = (game.completedCategories === 4 || game.completedCategories === '4/4');
                  const displayResult = shouldBeWin ? 'SOLVED' : 'FAILED';
                  
                  return (
                    <div key={index} className="game-history-item">
                      <div 
                        className="game-header" 
                        onClick={() => toggleGameDetails(index)}
                      >
                        <div className="game-date">{formatDate(game.date)}</div>
                        <div className={`game-result ${shouldBeWin ? 'solved-result' : 'failed-result'}`}>
                          {displayResult}
                        </div>
                        <div className="game-stats">
                          <span>Solved: {game.completedCategories || 0}/4</span>
                          {game.timeTaken && (
                            <span className="game-time">
                              • Time: {formatTime(game.timeTaken)}
                            </span>
                          )}
                        </div>
                        <div className="expand-icon">
                          {expandedGame === index ? '▼' : '▶'}
                        </div>
                      </div>
                      
                      {expandedGame === index && (
                        <div className="submission-container">
                          <h4>Submission History</h4>
                          {game.submissions && game.submissions.length > 0 ? (
                            <ul className="submission-list">
                              {game.submissions.map((submission, index) => {
                                console.log(`Submission ${index}:`, submission);
                                return (
                                  <li key={index} className={`submission-item ${submission.categoryName || submission.result === 'correct' ? 'correct' : 'incorrect'}`}>
                                    <div className="submission-time">
                                      {submission.formattedTime || formatSubmissionTime(submission.elapsedSeconds)}
                                    </div>
                                    <div className="submission-words">
                                      {submission.words ? submission.words.join(', ') : 'No words recorded'}
                                    </div>
                                    <div className="submission-result">
                                      {submission.result === 'correct' ? 
                                        `✓ ${submission.categoryName}` : 
                                        submission.oneAway ? 
                                          '× (one away!)' : 
                                          '×'}
                                    </div>
                                  </li>
                                );
                              })}
                            </ul>
                          ) : (
                            <p>No submissions recorded</p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="empty-state">No games played yet</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default ProfilePage;