import React, { useState } from 'react';
import './ShareResults.css';

// Category colors matching the game
const CATEGORY_EMOJIS = {
  0: '🟨', // Yellow - easiest
  1: '🟩', // Green
  2: '🟦', // Blue
  3: '🟪', // Purple - hardest
};

const ShareResults = ({ 
  solved, 
  categoriesFound, 
  time, 
  submissions,
  rank,
  totalPlayers,
  date,
  puzzle
}) => {
  const [copied, setCopied] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);

  const formatTime = (seconds) => {
    if (!seconds) return '--:--';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  const generateShareText = () => {
    const buildWordToCategoryIndex = () => {
      if (!puzzle?.words?.length || !puzzle?.connections?.length) return null;
      const map = new Map();
      for (let i = 0; i < puzzle.connections.length; i++) {
        for (const wordIdx of puzzle.connections[i]) {
          const w = puzzle.words[wordIdx];
          if (typeof w === 'string') map.set(w, i);
        }
      }
      return map;
    };

    const wordToCategoryIndex = buildWordToCategoryIndex();

    // Connections-style grid: each submission is a row of 4 squares.
    // Each square color reflects the *true category* of that word (so near-misses show mixed colors).
    const squaresGrid = (() => {
      if (!submissions?.length) return '';

      // Fallback to old behavior if we can't map words -> categories
      if (!wordToCategoryIndex) {
        return submissions
          .map((s) => (s.result === 'correct' ? (CATEGORY_EMOJIS[s.categoryIndex] || '🟩') : '🟥'))
          .join('');
      }

      return submissions
        .map((s) => {
          const row = (s.words || []).slice(0, 4).map((w) => {
            const idx = wordToCategoryIndex.get(w);
            return CATEGORY_EMOJIS[idx] || '⬛';
          });
          return row.join('');
        })
        .join('\n');
    })();
    
    const dateStr = date ? new Date(date).toISOString().split('T')[0] : new Date().toISOString().split('T')[0];
    
    let text = `Connections Racer ${dateStr}\n`;
    text += `${categoriesFound}/4 categories`;
    if (solved && time) {
      text += ` in ${formatTime(time)}`;
    }
    if (squaresGrid) {
      text += `\n${squaresGrid}`;
    }
    
    text += `\n\nPlay at connectionracer.com`;
    
    return text;
  };

  const generateTwitterText = () => {
    return encodeURIComponent(generateShareText());
  };

  const generateRedditTitle = () => {
    const result = solved ? `Solved in ${formatTime(time)}` : `${categoriesFound}/4 categories`;
    return encodeURIComponent(`Connections Racer Daily - ${result}`);
  };

  const generateRedditText = () => {
    return encodeURIComponent(generateShareText());
  };

  const handleCopy = async () => {
    const text = generateShareText();
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      const textArea = document.createElement('textarea');
      textArea.value = text;
      document.body.appendChild(textArea);
      textArea.select();
      document.execCommand('copy');
      document.body.removeChild(textArea);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleNativeShare = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: 'Connections Racer',
          text: generateShareText(),
          url: 'https://connectionracer.com'
        });
      } catch (err) {
        handleCopy();
      }
    } else {
      handleCopy();
    }
  };

  const handleTwitterShare = () => {
    const url = `https://twitter.com/intent/tweet?text=${generateTwitterText()}`;
    window.open(url, '_blank', 'width=550,height=420');
  };

  const handleRedditShare = () => {
    const url = `https://www.reddit.com/submit?title=${generateRedditTitle()}&text=${generateRedditText()}`;
    window.open(url, '_blank');
  };

  const handleLinkCopy = async () => {
    try {
      await navigator.clipboard.writeText('https://www.connectionracer.com/daily');
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2000);
    } catch (err) {
      // Fallback
    }
  };

  return (
    <div className="share-results">
      <h3>Share Results</h3>
      
      <div className="share-preview">
        <pre>{generateShareText()}</pre>
      </div>
      
      <div className="share-buttons">
        <button className="share-btn copy-btn" onClick={handleCopy}>
          {copied ? 'Copied!' : 'Copy'}
        </button>
        
        {navigator.share && (
          <button className="share-btn native-btn" onClick={handleNativeShare}>
            Share
          </button>
        )}
        
        <button className="share-btn twitter-btn" onClick={handleTwitterShare}>
          𝕏
        </button>
        
        <button className="share-btn reddit-btn" onClick={handleRedditShare}>
          <svg viewBox="0 0 20 20" width="14" height="14" fill="currentColor">
            <path d="M10 0a10 10 0 1 0 10 10A10 10 0 0 0 10 0zm5.9 11.3a1.7 1.7 0 0 1-.8 1.4 4.4 4.4 0 0 1-1.5 1 8.5 8.5 0 0 1-2 .5 14.5 14.5 0 0 1-3.2 0 8.5 8.5 0 0 1-2-.5 4.4 4.4 0 0 1-1.5-1 1.7 1.7 0 0 1-.8-1.4 1.6 1.6 0 0 1 .6-1.3 1.8 1.8 0 0 1-.2-.8 1.7 1.7 0 0 1 1.7-1.7 1.8 1.8 0 0 1 1.1.4 7.9 7.9 0 0 1 4.6 0 1.8 1.8 0 0 1 1.1-.4 1.7 1.7 0 0 1 1.7 1.7 1.8 1.8 0 0 1-.2.8 1.6 1.6 0 0 1 .6 1.3zM7.5 10.5a1 1 0 1 0 1 1 1 1 0 0 0-1-1zm5 0a1 1 0 1 0 1 1 1 1 0 0 0-1-1zm-4.2 3.3a.3.3 0 0 0 .4 0 3.3 3.3 0 0 0 2.6 0 .3.3 0 0 0 .4 0 .3.3 0 0 0 0-.4 3.9 3.9 0 0 1-3.4 0 .3.3 0 0 0 0 .4z"/>
          </svg>
        </button>
      </div>
      
      <div className="challenge-link">
        <p>Challenge a friend:</p>
        <div className="link-box">
          <input 
            type="text" 
            value="www.connectionracer.com/daily" 
            readOnly 
            onClick={(e) => e.target.select()}
          />
          <button onClick={handleLinkCopy}>
            {linkCopied ? 'Copied!' : 'Copy'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default ShareResults;
