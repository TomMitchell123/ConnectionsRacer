// Sample data for generating connections games
const sampleGroups = [
  {
    category: "Animals",
    words: ["LION", "TIGER", "BEAR", "WOLF"],
    difficulty: "easy"
  },
  {
    category: "Fruits",
    words: ["APPLE", "BANANA", "ORANGE", "GRAPE"],
    difficulty: "easy"
  },
  {
    category: "Countries",
    words: ["FRANCE", "SPAIN", "ITALY", "GERMANY"],
    difficulty: "medium"
  },
  {
    category: "Sports",
    words: ["SOCCER", "TENNIS", "GOLF", "HOCKEY"],
    difficulty: "medium"
  },
  {
    category: "Colors",
    words: ["RED", "BLUE", "GREEN", "YELLOW"],
    difficulty: "easy"
  },
  {
    category: "Planets",
    words: ["MARS", "VENUS", "EARTH", "JUPITER"],
    difficulty: "medium"
  },
  {
    category: "Elements",
    words: ["GOLD", "SILVER", "COPPER", "IRON"],
    difficulty: "hard"
  },
  {
    category: "Instruments",
    words: ["PIANO", "GUITAR", "VIOLIN", "DRUMS"],
    difficulty: "medium"
  }
];

// Import the connections data from your JSON file
const fs = require('fs');
const path = require('path');

// Keep track of recently used puzzles (adjust size as needed)
const RECENTLY_USED_SIZE = 20;
let recentlyUsedPuzzles = [];

// Try to load recently used puzzles from a file
try {
  const recentlyUsedPath = path.join(__dirname, 'recentlyUsed.json');
  if (fs.existsSync(recentlyUsedPath)) {
    recentlyUsedPuzzles = JSON.parse(fs.readFileSync(recentlyUsedPath, 'utf8'));
  }
} catch (error) {
  console.error('Error loading recently used puzzles:', error);
}

// Function to save recently used puzzles
const saveRecentlyUsed = () => {
  try {
    const recentlyUsedPath = path.join(__dirname, 'recentlyUsed.json');
    fs.writeFileSync(recentlyUsedPath, JSON.stringify(recentlyUsedPuzzles), 'utf8');
  } catch (error) {
    console.error('Error saving recently used puzzles:', error);
  }
};

// Function to load connections data from JSON file
const loadConnectionsData = () => {
  try {
    // Try multiple possible paths
    const possiblePaths = [
      path.join(__dirname, '../../client/connections.json'),
      path.join(__dirname, '../../../client/connections.json'),
      '/Users/tommitchell/Desktop/Connect Racer/client/connections.json' // Absolute path
    ];
    
    let rawData = null;
    let usedPath = null;
    
    for (const dataPath of possiblePaths) {
      console.log('Trying path:', dataPath);
      if (fs.existsSync(dataPath)) {
        console.log('File found at:', dataPath);
        rawData = fs.readFileSync(dataPath, 'utf8');
        usedPath = dataPath;
        break;
      }
    }
    
    if (!rawData) {
      console.error('Could not find connections.json in any of the tried paths');
      return [];
    }
    
    console.log('Successfully loaded connections data from:', usedPath);
    return JSON.parse(rawData);
  } catch (error) {
    console.error('Error loading connections data:', error);
    return [];
  }
};

// Add this helper function to check if two arrays contain the same elements (regardless of order)
const arraysHaveSameElements = (arr1, arr2) => {
  if (arr1.length !== arr2.length) return false;
  const sortedArr1 = [...arr1].sort();
  const sortedArr2 = [...arr2].sort();
  return sortedArr1.every((val, idx) => val === sortedArr2[idx]);
};

// Improved generateConnectionsGame function
const generateConnectionsGame = () => {
  // Load connections data
  const connectionsData = loadConnectionsData();
  
  if (!connectionsData || connectionsData.length === 0) {
    console.error('No connections data available, using fallback');
    return generateFallbackGame();
  }
  
  // Filter out recently used puzzles if we have enough options
  let availablePuzzles = connectionsData;
  if (recentlyUsedPuzzles.length > 0 && connectionsData.length > RECENTLY_USED_SIZE * 1.5) {
    availablePuzzles = connectionsData.filter(puzzle => 
      !recentlyUsedPuzzles.includes(puzzle.id)
    );
    
    // If we've filtered too aggressively and have few options, use all puzzles
    if (availablePuzzles.length < 5) {
      console.log('Too few puzzles after filtering, using all puzzles');
      availablePuzzles = connectionsData;
    }
  }
  
  // Select a random puzzle from the available options using a more robust method
  const randomIndex = Math.floor(Math.random() * availablePuzzles.length);
  const selectedPuzzle = availablePuzzles[randomIndex];
  
  // Add to recently used and maintain max size
  if (!recentlyUsedPuzzles.includes(selectedPuzzle.id)) {
    recentlyUsedPuzzles.unshift(selectedPuzzle.id);
    if (recentlyUsedPuzzles.length > RECENTLY_USED_SIZE) {
      recentlyUsedPuzzles = recentlyUsedPuzzles.slice(0, RECENTLY_USED_SIZE);
    }
    
    // Save the updated recently used list
    saveRecentlyUsed();
  }
  
  // Log which puzzle was selected
  console.log(`Generated puzzle ID: ${selectedPuzzle.id} from date: ${selectedPuzzle.date}`);
  console.log(`Recently used puzzles count: ${recentlyUsedPuzzles.length}`);
  
  // Extract categories and word groups
  const categories = selectedPuzzle.answers.map(group => group.group);
  
  // Create groups array with all words
  const groups = selectedPuzzle.answers.map(group => group.members);
  
  // Flatten all words and shuffle them using Fisher-Yates algorithm for better randomness
  const allWords = groups.flat();
  const shuffledWords = fisherYatesShuffle([...allWords]);
  
  // Create connections array (indices of words in each category)
  const connections = [];
  
  for (let i = 0; i < groups.length; i++) {
    const groupWords = groups[i];
    const groupIndices = groupWords.map(word => shuffledWords.indexOf(word));
    connections.push(groupIndices);
  }
  
  return {
    categories,
    connections,
    words: shuffledWords
  };
};

// Fisher-Yates shuffle algorithm - more reliable than sort with random comparator
function fisherYatesShuffle(array) {
  const shuffled = [...array];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

// Fallback function in case the JSON data can't be loaded
const generateFallbackGame = () => {
  // Your existing sample groups logic here
  const shuffledGroups = [...sampleGroups].sort(() => 0.5 - Math.random());
  const selectedGroups = shuffledGroups.slice(0, 4);
  
  // Extract categories
  const categories = selectedGroups.map(group => group.category);
  
  // Flatten all words and shuffle them
  const allWords = selectedGroups.flatMap(group => group.words);
  const shuffledWords = [...allWords].sort(() => 0.5 - Math.random());
  
  // Create connections array
  const connections = [];
  
  for (let i = 0; i < selectedGroups.length; i++) {
    const groupWords = selectedGroups[i].words;
    const groupIndices = groupWords.map(word => shuffledWords.indexOf(word));
    connections.push(groupIndices);
  }
  
  console.log('Generated fallback puzzle');
  
  return {
    categories,
    connections,
    words: shuffledWords
  };
};

// Modify the validateConnection function to work with actual words instead of indices
const validateConnection = (submittedWords, puzzle) => {
  console.log('Validating connection:', submittedWords);
  console.log('Puzzle words:', puzzle.words);
  
  // Get the indices of the submitted words in the puzzle's word array
  const submittedIndices = submittedWords.map(word => puzzle.words.indexOf(word));
  
  // Make sure all words were found in the puzzle
  if (submittedIndices.includes(-1)) {
    console.log('One or more words not found in puzzle:', 
      submittedWords.filter((_, i) => submittedIndices[i] === -1));
    return { valid: false, message: "One or more words not found in puzzle" };
  }
  
  // Check if these indices form a valid connection (in any order)
  for (let i = 0; i < puzzle.connections.length; i++) {
    const connection = puzzle.connections[i];
    
    // Check if the submitted indices match this connection (regardless of order)
    const allWordsInConnection = submittedIndices.every(index => connection.includes(index));
    const correctCount = submittedIndices.length === connection.length;
    
    if (allWordsInConnection && correctCount) {
      console.log('Valid connection found for category:', puzzle.categories[i]);
      return { 
        valid: true, 
        categoryIndex: i,
        // Return the actual words in the connection based on the puzzle's word array
        words: connection.map(index => puzzle.words[index])
      };
    }
    
    // Check if this is a "one away" scenario (3 out of 4 correct)
    if (submittedIndices.length === 4 && connection.length === 4) {
      // Count how many of the submitted indices are in this connection
      const matchCount = submittedIndices.filter(index => connection.includes(index)).length;
      if (matchCount === 3) {
        console.log('One away from category:', puzzle.categories[i]);
        return { 
          valid: false, 
          oneAway: true,
          categoryIndex: i,
          message: "one away!"
        };
      }
    }
  }
  
  console.log('Not a valid connection');
  return { valid: false, message: "Not a valid connection" };
};

module.exports = {
  generateConnectionsGame,
  validateConnection
}; 