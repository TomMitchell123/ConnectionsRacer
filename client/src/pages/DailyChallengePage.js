import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useAuth } from '../contexts/AuthContext';
import ShareResults from '../components/ShareResults';
import './DailyChallengePage.css';

const DailyChallengePage = () => {
  const { user, isGuest, guestId } = useAuth();
  const token = localStorage.getItem('token');
  const [povGuestId, setPovGuestId] = useState(() => guestId || localStorage.getItem('guestId'));
  const [challenge, setChallenge] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Ensure we always have a stable guestId when not authenticated.
  // (We can't rely on AuthContext's isGuest flag for this page.)
  useEffect(() => {
    if (user?._id) return;
    let gid = guestId || localStorage.getItem('guestId');
    if (!gid) {
      gid = `guest_${Date.now()}_${Math.random().toString(36).substring(2, 10)}`;
      localStorage.setItem('guestId', gid);
    }
    setPovGuestId(gid);
  }, [user?._id, guestId]);
  
  // Game state
  const [gameStatus, setGameStatus] = useState('idle'); // idle, countdown, playing, completed
  const [countdown, setCountdown] = useState(3);
  const [selectedWords, setSelectedWords] = useState([]);
  const [foundGroups, setFoundGroups] = useState([]);
  const [lives, setLives] = useState(4);
  const [currentTime, setCurrentTime] = useState(0);
  const [isShaking, setIsShaking] = useState(false);
  const [oneAwayMessage, setOneAwayMessage] = useState(null);
  const [submissionHistory, setSubmissionHistory] = useState([]);
  const [alreadyPlayed, setAlreadyPlayed] = useState(false);
  const [previousResult, setPreviousResult] = useState(null);
  
  // Store original puzzle and shuffled state like GamePlayUI does
  const originalPuzzleRef = useRef(null);
  const shuffledWordsRef = useRef(null);
  
  // Results state
  const [rank, setRank] = useState(null);
  const [totalPlayers, setTotalPlayers] = useState(null);
  const [leaderboard, setLeaderboard] = useState([]);
  
  const timerRef = useRef(null);
  
  const categoryColors = {
    0: '#f5e07e', // Yellow
    1: '#a7c268', // Green
    2: '#b4c3e4', // Blue
    3: '#b283c1'  // Purple
  };

  // Fetch daily challenge data
  useEffect(() => {
    const fetchChallenge = async () => {
      try {
        setLoading(true);
        const apiUrl = process.env.REACT_APP_API_URL || 'http://localhost:5001';
        
        // Fetch challenge
        const challengeRes = await fetch(`${apiUrl}/api/daily/today`);
        if (!challengeRes.ok) throw new Error('Failed to fetch daily challenge');
        const challengeData = await challengeRes.json();
        setChallenge(challengeData);
        
        // Store original puzzle
        if (challengeData.puzzle) {
          originalPuzzleRef.current = challengeData.puzzle;
        }
        
        // Check if already played today
        const playedToday = localStorage.getItem(`daily-played-${challengeData.date}`);
        if (playedToday) {
          const result = JSON.parse(playedToday);
          setAlreadyPlayed(true);
          setPreviousResult(result);
          setGameStatus('completed');
          // Restore the completion time so it doesn't show 0
          if (result.completionTime) {
            setCurrentTime(result.completionTime);
          }
          // Restore found groups for display
          if (result.categoriesFound) {
            setFoundGroups(result.foundGroups || []);
          }
        } else {
          // Load any saved state for this daily challenge
          const savedFoundGroups = localStorage.getItem(`daily-foundGroups-${challengeData.date}`);
          const savedLives = localStorage.getItem(`daily-lives-${challengeData.date}`);
          const savedSubmissions = localStorage.getItem(`daily-submissions-${challengeData.date}`);
          const savedShuffledWords = localStorage.getItem(`daily-shuffle-${challengeData.date}`);
          const savedGameStatus = localStorage.getItem(`daily-status-${challengeData.date}`);
          const savedTime = localStorage.getItem(`daily-time-${challengeData.date}`);
          
          if (savedFoundGroups) {
            setFoundGroups(JSON.parse(savedFoundGroups));
          }
          if (savedLives) {
            setLives(parseInt(savedLives));
          }
          if (savedSubmissions) {
            setSubmissionHistory(JSON.parse(savedSubmissions));
          }
          if (savedShuffledWords) {
            shuffledWordsRef.current = JSON.parse(savedShuffledWords);
          }
          if (savedGameStatus === 'playing') {
            // Check if the game was actually over (no lives left)
            const parsedLives = savedLives ? parseInt(savedLives) : 4;
            const parsedSubmissions = savedSubmissions ? JSON.parse(savedSubmissions) : [];
            const parsedFoundGroups = savedFoundGroups ? JSON.parse(savedFoundGroups) : [];
            
            if (parsedLives <= 0 || parsedFoundGroups.length >= 4) {
              // Game was actually over - mark as completed
              setGameStatus('completed');
              setAlreadyPlayed(true);
              
              // Use the last submission time as completion time
              const lastSubmissionTime = parsedSubmissions.length > 0 
                ? parsedSubmissions[parsedSubmissions.length - 1].time 
                : (savedTime ? parseFloat(savedTime) : 0);
              setCurrentTime(lastSubmissionTime);
              
              // Create and save the result
              const result = {
                solved: parsedFoundGroups.length >= 4,
                categoriesFound: parsedFoundGroups.length,
                completionTime: lastSubmissionTime,
                livesRemaining: parsedLives,
                submissions: parsedSubmissions,
                foundGroups: parsedFoundGroups
              };
              setPreviousResult(result);
              localStorage.setItem(`daily-played-${challengeData.date}`, JSON.stringify(result));
              
              // Clear in-progress state
              localStorage.removeItem(`daily-foundGroups-${challengeData.date}`);
              localStorage.removeItem(`daily-lives-${challengeData.date}`);
              localStorage.removeItem(`daily-submissions-${challengeData.date}`);
              localStorage.removeItem(`daily-shuffle-${challengeData.date}`);
              localStorage.removeItem(`daily-status-${challengeData.date}`);
              localStorage.removeItem(`daily-time-${challengeData.date}`);
            } else {
              // Game is still in progress
              setGameStatus('playing');
              if (savedTime) {
                setCurrentTime(parseFloat(savedTime));
              }
              // Restart timer from saved time
              startTimerFromTime(savedTime ? parseFloat(savedTime) : 0);
            }
          }
        }
        
        // Fetch leaderboard
        const leaderboardRes = await fetch(`${apiUrl}/api/daily/today/leaderboard?limit=200`);
        if (leaderboardRes.ok) {
          const leaderboardData = await leaderboardRes.json();
          setLeaderboard(leaderboardData.leaderboard || []);
        }
        
        setLoading(false);
      } catch (err) {
        console.error('Error fetching daily challenge:', err);
        setError(err.message);
        setLoading(false);
      }
    };
    
    fetchChallenge();
  }, []);

  // Save state to localStorage when it changes
  useEffect(() => {
    if (challenge?.date && gameStatus === 'playing') {
      localStorage.setItem(`daily-foundGroups-${challenge.date}`, JSON.stringify(foundGroups));
      localStorage.setItem(`daily-lives-${challenge.date}`, lives.toString());
      localStorage.setItem(`daily-submissions-${challenge.date}`, JSON.stringify(submissionHistory));
      localStorage.setItem(`daily-status-${challenge.date}`, gameStatus);
      localStorage.setItem(`daily-time-${challenge.date}`, currentTime.toString());
      if (shuffledWordsRef.current) {
        localStorage.setItem(`daily-shuffle-${challenge.date}`, JSON.stringify(shuffledWordsRef.current));
      }
    }
  }, [foundGroups, lives, submissionHistory, gameStatus, currentTime, challenge?.date]);

  // Start game
  const startGame = () => {
    if (alreadyPlayed) return;
    
    setGameStatus('countdown');
    setCountdown(3);
    
    const countdownInterval = setInterval(() => {
      setCountdown(prev => {
        if (prev <= 1) {
          clearInterval(countdownInterval);
          setGameStatus('playing');
          localStorage.setItem(`daily-status-${challenge.date}`, 'playing');
          startTimer();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  };

  // Timer
  const startTimer = () => {
    const startTime = Date.now();
    timerRef.current = setInterval(() => {
      const newTime = (Date.now() - startTime) / 1000;
      setCurrentTime(newTime);
    }, 100);
  };
  
  const startTimerFromTime = (savedTime) => {
    const startTime = Date.now() - (savedTime * 1000);
    timerRef.current = setInterval(() => {
      const newTime = (Date.now() - startTime) / 1000;
      setCurrentTime(newTime);
    }, 100);
  };

  const stopTimer = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  // Cleanup
  useEffect(() => {
    return () => {
      stopTimer();
    };
  }, []);

  // Get remaining words (words not in found groups)
  const getRemainingWords = useCallback(() => {
    if (!challenge?.puzzle?.words) return [];
    
    const foundWords = foundGroups.flatMap(group => group.words);
    const allWords = shuffledWordsRef.current || challenge.puzzle.words;
    return allWords.filter(word => !foundWords.includes(word));
  }, [challenge?.puzzle?.words, foundGroups]);

  // Word selection
  const handleWordClick = (word) => {
    if (gameStatus !== 'playing' || lives <= 0) return;
    
    const isWordInFoundGroup = foundGroups.some(group => group.words.includes(word));
    if (isWordInFoundGroup) return;
    
    if (selectedWords.includes(word)) {
      setSelectedWords(selectedWords.filter(w => w !== word));
    } else if (selectedWords.length < 4) {
      setSelectedWords([...selectedWords, word]);
    }
  };

  // Validate connection
  const validateConnection = (selectedWords) => {
    const puzzle = originalPuzzleRef.current || challenge?.puzzle;
    if (!puzzle) return { valid: false };
    
    const { words: puzzleWords, connections, categories } = puzzle;
    
    const selectedIndices = selectedWords.map(word => puzzleWords.indexOf(word));
    
    for (let i = 0; i < connections.length; i++) {
      const connection = connections[i];
      const matchCount = selectedIndices.filter(idx => connection.includes(idx)).length;
      
      if (matchCount === 4) {
        return {
          valid: true,
          categoryIndex: i,
          categoryName: categories[i],
          words: connection.map(idx => puzzleWords[idx])
        };
      }
      
      if (matchCount === 3) {
        return {
          valid: false,
          oneAway: true,
          message: 'One away!'
        };
      }
    }
    
    return { valid: false, oneAway: false };
  };

  // Submit connection
  const handleSubmit = () => {
    if (selectedWords.length !== 4 || lives <= 0 || gameStatus !== 'playing') return;
    
    const submission = {
      words: [...selectedWords],
      time: currentTime,
      timestamp: new Date().toISOString()
    };
    
    const result = validateConnection(selectedWords);
    
    if (result.valid) {
      submission.result = 'correct';
      submission.categoryName = result.categoryName;
      submission.categoryIndex = result.categoryIndex;
      
      const newFoundGroups = [...foundGroups, {
        categoryIndex: result.categoryIndex,
        categoryName: result.categoryName,
        words: result.words,
        color: categoryColors[result.categoryIndex]
      }];
      setFoundGroups(newFoundGroups);
      setSelectedWords([]);
      
      const newSubmissions = [...submissionHistory, submission];
      setSubmissionHistory(newSubmissions);
      
      if (newFoundGroups.length === 4) {
        completeGame(true, newFoundGroups, newSubmissions);
      }
    } else {
      submission.result = 'incorrect';
      submission.oneAway = result.oneAway;
      
      const newLives = lives - 1;
      setLives(newLives);
      
      setIsShaking(true);
      setTimeout(() => setIsShaking(false), 500);
      
      if (result.oneAway) {
        setOneAwayMessage('One away!');
        setTimeout(() => setOneAwayMessage(null), 2000);
      }
      
      setSelectedWords([]);
      
      const newSubmissions = [...submissionHistory, submission];
      setSubmissionHistory(newSubmissions);
      
      if (newLives <= 0) {
        completeGame(false, foundGroups, newSubmissions);
      }
    }
  };

  // Complete game
  const completeGame = async (solved, finalFoundGroups, finalSubmissions) => {
    stopTimer();
    setGameStatus('completed');
    
    // Use the time from the last submission as the completion time
    // This is more accurate than currentTime which may have drifted
    const lastSubmissionTime = finalSubmissions.length > 0 
      ? finalSubmissions[finalSubmissions.length - 1].time 
      : currentTime;
    
    // Update the displayed time to match
    setCurrentTime(lastSubmissionTime);
    
    const result = {
      solved,
      categoriesFound: finalFoundGroups.length,
      completionTime: lastSubmissionTime,
      livesRemaining: lives,
      submissions: finalSubmissions,
      foundGroups: finalFoundGroups // Save found groups for display on reload
    };
    
    // Save to localStorage
    localStorage.setItem(`daily-played-${challenge.date}`, JSON.stringify(result));
    
    // Clear in-progress state
    localStorage.removeItem(`daily-foundGroups-${challenge.date}`);
    localStorage.removeItem(`daily-lives-${challenge.date}`);
    localStorage.removeItem(`daily-submissions-${challenge.date}`);
    localStorage.removeItem(`daily-shuffle-${challenge.date}`);
    localStorage.removeItem(`daily-status-${challenge.date}`);
    localStorage.removeItem(`daily-time-${challenge.date}`);
    
    setPreviousResult(result);
    setAlreadyPlayed(true);
    
    // Submit to server
    try {
      const apiUrl = process.env.REACT_APP_API_URL || 'http://localhost:5001';
      const response = await fetch(`${apiUrl}/api/daily/today/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token && { 'x-auth-token': token })
        },
        body: JSON.stringify({
          username: user?.username || (povGuestId ? `Guest_${povGuestId.substring(0, 6)}` : `Guest_${Math.random().toString(36).substring(2, 8)}`),
          // Always send guestId (server will ignore it if the token is valid)
          // This prevents rank=0/highlight issues when a stale/invalid token exists in localStorage.
          guestId: povGuestId || null,
          completionTime: currentTime,
          solved,
          categoriesFound: finalFoundGroups.length,
          livesRemaining: lives,
          submissions: finalSubmissions
        })
      });
      
      if (response.ok) {
        const data = await response.json();
        setRank(data.rank);
        setTotalPlayers(data.totalPlayers);
        
        // Refresh leaderboard
        const leaderboardRes = await fetch(`${apiUrl}/api/daily/today/leaderboard?limit=200`);
        if (leaderboardRes.ok) {
          const leaderboardData = await leaderboardRes.json();
          setLeaderboard(leaderboardData.leaderboard || []);
        }
      }
    } catch (err) {
      console.error('Error submitting result:', err);
    }
  };

  // Shuffle words - only shuffle remaining words like GamePlayUI does
  const handleShuffle = () => {
    const remainingWords = getRemainingWords();
    const shuffled = [...remainingWords].sort(() => Math.random() - 0.5);
    
    // Store the full shuffled state (found words + shuffled remaining)
    const foundWords = foundGroups.flatMap(group => group.words);
    shuffledWordsRef.current = [...foundWords, ...shuffled];
    
    // Preserve selected words
    const newSelectedWords = selectedWords.filter(word => shuffled.includes(word));
    setSelectedWords(newSelectedWords);
    
    // Force re-render
    setSelectedWords(prev => [...prev]);
  };

  // Format time
  const formatTime = (seconds) => {
    if (!seconds && seconds !== 0) return '--:--';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    const tenths = Math.floor((seconds % 1) * 10);
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${tenths}`;
  };

  // Get unfound categories
  const getUnfoundCategories = () => {
    const puzzle = originalPuzzleRef.current || challenge?.puzzle;
    if (!puzzle) return [];
    const foundIndices = foundGroups.map(g => g.categoryIndex);
    return [0, 1, 2, 3].filter(i => !foundIndices.includes(i)).map(i => ({
      categoryIndex: i,
      categoryName: puzzle.categories[i],
      words: puzzle.connections[i].map(idx => puzzle.words[idx]),
      color: categoryColors[i]
    }));
  };

  if (loading) {
    return (
      <div className="daily-challenge-container">
        <div className="loading-state">
          <div className="loading-spinner"></div>
          <p>Loading today's challenge...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="daily-challenge-container">
        <div className="error-state">
          <h2>Error loading challenge</h2>
          <p>{error}</p>
          <button onClick={() => window.location.reload()}>Try Again</button>
        </div>
      </div>
    );
  }

  return (
    <div className="daily-challenge-container">
      <div className="daily-header">
        <h1>Daily Challenge</h1>
        <p className="daily-date">
          {challenge?.date && (() => {
            // Parse as noon UTC so the calendar day doesn't shift in other timezones
            const d = new Date(challenge.date + 'T12:00:00Z');
            return d.toLocaleDateString('en-US', { 
              weekday: 'long', 
              month: 'long', 
              day: 'numeric',
              timeZone: 'America/New_York'
            });
          })()}
        </p>
        {challenge?.stats && (
          <div className="daily-stats-preview">
            <span>{challenge.stats.totalAttempts} players</span>
            <span className="stat-divider">•</span>
            <span>{challenge.stats.solveRate}% solve rate</span>
          </div>
        )}
      </div>

      {/* Pre-game state */}
      {gameStatus === 'idle' && !alreadyPlayed && (
        <div className="pre-game-section">
          {challenge?.stats?.totalAttempts > 0 && (
            <div className="players-today-info">
              <span className="players-count">{challenge.stats.totalAttempts}</span>
              <span className="players-label">players have attempted today</span>
            </div>
          )}
          
          <button className="start-daily-button" onClick={startGame}>
            Start Daily Challenge
          </button>
          
          <p className="daily-note">
            Solve today's puzzle and see how you rank. You can only play once per day!
          </p>
        </div>
      )}

      {/* Countdown */}
      {gameStatus === 'countdown' && (
        <div className="countdown-overlay">
          <div className="countdown-number">{countdown}</div>
        </div>
      )}

      {/* Playing state - Match GamePlayUI structure exactly */}
      {gameStatus === 'playing' && (
        <div className="game-play-container">
          {/* Timer and stats */}
          <div className="game-header">
            <div className="timer-display">
              <span className="timer-label">Time:</span>
              <span className="timer-value">{formatTime(currentTime)}</span>
            </div>
            
            {/* Player stats */}
            <div className="player-stats">
              <div className="player-stat-card current-player">
                <div className="player-name">
                  {user?.username || (povGuestId ? `Guest_${povGuestId.substring(0, 6)}` : 'You')} (You)
                </div>
                <div className="player-lives">Lives: {lives}</div>
                <div className="category-badges">
                  {[0, 1, 2, 3].map(categoryIndex => (
                    <div 
                      key={categoryIndex}
                      className={`category-badge ${foundGroups.some(g => g.categoryIndex === categoryIndex) ? 'completed' : 'incomplete'}`}
                      style={{ 
                        backgroundColor: foundGroups.some(g => g.categoryIndex === categoryIndex) 
                          ? categoryColors[categoryIndex] 
                          : '#e0e0e0'
                      }}
                    />
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Found groups - colored category bars */}
          <div className="found-groups">
            {foundGroups.map((group, index) => (
              <div 
                key={index}
                className="found-group"
                style={{ backgroundColor: group.color }}
              >
                <div className="group-category">{group.categoryName}</div>
                <div className="group-words">{group.words.join(', ')}</div>
              </div>
            ))}
          </div>

          {/* Word grid */}
          <div className="word-grid-container">
            {oneAwayMessage && (
              <div className="one-away-overlay">{oneAwayMessage}</div>
            )}
            
            {lives > 0 && foundGroups.length < 4 ? (
              <div className={`word-grid ${isShaking ? 'shake' : ''}`}>
                {getRemainingWords().map((word, index) => (
                  <div 
                    key={`${word}-${index}`}
                    className={`word-card ${selectedWords.includes(word) ? 'selected' : ''}`}
                    onClick={() => handleWordClick(word)}
                  >
                    {word}
                  </div>
                ))}
              </div>
            ) : lives <= 0 ? (
              <div className="unfound-categories">
                <h3>Missed Categories:</h3>
                {getUnfoundCategories().map((group, index) => (
                  <div 
                    key={index}
                    className="found-group"
                    style={{ backgroundColor: group.color }}
                  >
                    <div className="group-category">{group.categoryName}</div>
                    <div className="group-words">{group.words.join(', ')}</div>
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          {/* Instructions */}
          <div className="game-instructions">
            <p>Select 4 words that you think belong together</p>
          </div>

          {/* Controls */}
          <div className="game-controls">
            <button className="shuffle-button" onClick={handleShuffle}>
              Shuffle
            </button>
            <button 
              className={`deselect-button ${selectedWords.length > 0 ? 'active' : 'disabled'}`}
              onClick={() => setSelectedWords([])}
              disabled={selectedWords.length === 0}
            >
              Deselect All
            </button>
            <button 
              className={`submit-button ${selectedWords.length === 4 && lives > 0 ? 'active' : 'disabled'}`}
              onClick={handleSubmit}
              disabled={selectedWords.length !== 4 || lives <= 0}
            >
              Submit
            </button>
          </div>

          {/* No lives message */}
          {lives <= 0 && (
            <div className="no-lives-message">
              You have no lives left!
            </div>
          )}

          {/* Submission history */}
          {submissionHistory.length > 0 && (
            <div className="submission-history">
              <h3>Submission History</h3>
              <ul>
                {submissionHistory.map((submission, index) => (
                  <li key={index} className={`submission-item ${submission.result || 'pending'}`}>
                    <div className="submission-time">{formatTime(submission.time)}</div>
                    <div className="submission-words">{submission.words.join(', ')}</div>
                    <div className="submission-result">
                      {submission.result === 'correct' ? `✓ ${submission.categoryName}` : 
                       submission.result === 'incorrect' ? (submission.oneAway ? '× (one away!)' : '×') : '...'}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Completed state / Already played */}
      {gameStatus === 'completed' && (alreadyPlayed || previousResult) && (
        <div className="results-section">
          {/* Top row: Result + Rank */}
          <div className="results-top-row">
            <div className="result-header">
              {previousResult?.solved ? (
                <>
                  <div className="result-icon success">✓</div>
                  <div className="result-text">
                    <h2>Puzzle Solved!</h2>
                    <p className="result-time">Time: {formatTime(previousResult?.completionTime || currentTime)}</p>
                  </div>
                </>
              ) : (
                <>
                  <div className="result-icon failed">×</div>
                  <div className="result-text">
                    <h2>Out of Lives</h2>
                    <p className="result-categories">
                      {previousResult?.categoriesFound || foundGroups.length}/4 categories
                    </p>
                  </div>
                </>
              )}
            </div>

            {typeof rank === 'number' && rank > 0 && typeof totalPlayers === 'number' && totalPlayers > 0 && (
              <div className="rank-display">
                <div className="rank-number">#{rank}</div>
                <div className="rank-context">
                  of {totalPlayers} today
                  <span className="percentile">
                    {(() => {
                      const betterThan = Math.round(((totalPlayers - rank) / totalPlayers) * 100);
                      const topPercent = Math.max(1, Math.round((rank / totalPlayers) * 100));
                      return `Better than ${betterThan}% of players (Top ${topPercent}%)`;
                    })()}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Share and Leaderboard side by side */}
          <div className="results-content">
            {/* Share Results */}
            <ShareResults
              solved={previousResult?.solved || foundGroups.length === 4}
              categoriesFound={previousResult?.categoriesFound || foundGroups.length}
              time={previousResult?.completionTime || currentTime}
              submissions={previousResult?.submissions || submissionHistory}
              rank={rank}
              totalPlayers={totalPlayers}
              date={challenge?.date}
              puzzle={originalPuzzleRef.current || challenge?.puzzle}
            />

            {/* Leaderboard */}
            <div className="daily-leaderboard">
              <h3>Today's Leaderboard</h3>
              <div className="leaderboard-table">
                <div className="leaderboard-header">
                  <span className="lb-rank">Rank</span>
                  <span className="lb-name">Player</span>
                  <span className="lb-time">Time</span>
                  <span className="lb-categories">Found</span>
                </div>
                <div className="leaderboard-body">
                  {leaderboard.map((entry, index) => (
                    <div 
                      key={index} 
                      className={`leaderboard-row ${
                        (
                          (entry.userId && user?._id && entry.userId === user._id) ||
                          (entry.guestId && povGuestId && entry.guestId === povGuestId)
                        )
                          ? 'current-user'
                          : ''
                      }`}
                    >
                      <span className="lb-rank">
                        {entry.rank <= 3 ? ['🥇', '🥈', '🥉'][entry.rank - 1] : `#${entry.rank}`}
                      </span>
                      <span className="lb-name">{entry.username}</span>
                      <span className="lb-time">
                        {entry.completionTime ? formatTime(entry.completionTime) : '--:--'}
                      </span>
                      <span className="lb-categories">{entry.categoriesFound}/4</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Submission history */}
          {(previousResult?.submissions || submissionHistory).length > 0 && (
            <div className="submission-history">
              <h3>Your Submissions</h3>
              <ul>
                {(previousResult?.submissions || submissionHistory).map((sub, index) => (
                  <li key={index} className={`submission-item ${sub.result || 'pending'}`}>
                    <div className="submission-time">{formatTime(sub.time)}</div>
                    <div className="submission-words">{sub.words.join(', ')}</div>
                    <div className="submission-result">
                      {sub.result === 'correct' ? `✓ ${sub.categoryName}` : 
                       sub.result === 'incorrect' ? (sub.oneAway ? '× (one away!)' : '×') : '...'}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <button 
            className="back-to-lobby-button"
            onClick={() => window.location.href = '/'}
          >
            Back to Home
          </button>
        </div>
      )}
    </div>
  );
};

export default DailyChallengePage;
