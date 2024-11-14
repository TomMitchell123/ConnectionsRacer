import React, { useState, useEffect } from 'react';
import './theme.css';
import './App.css';
import Game from './components/Game';
import ThemeToggle from './components/ThemeToggle';
import { BrowserRouter } from 'react-router-dom';

function App() {
  const [isDarkMode, setIsDarkMode] = useState(() => {
    const saved = localStorage.getItem('theme');
    return saved === 'dark';
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', isDarkMode ? 'dark' : 'light');
    localStorage.setItem('theme', isDarkMode ? 'dark' : 'light');
  }, [isDarkMode]);

  const handleThemeToggle = () => {
    setIsDarkMode(prev => !prev);
  };

  return (
    <BrowserRouter basename={process.env.PUBLIC_URL}>
      <div className="App">
        <ThemeToggle isDark={isDarkMode} onToggle={handleThemeToggle} />
        <Game />
      </div>
    </BrowserRouter>
  );
}

export default App;
