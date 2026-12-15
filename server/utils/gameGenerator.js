// Puzzle generation and guess validation.
//
// A puzzle is stored server side as
//   { words: string[16], categories: string[4], connections: number[4][4], levels: number[4], sourceId }
// connections[i] holds indices into words[] for categories[i]; levels[i] is the NYT difficulty
// (0 yellow, 1 green, 2 blue, 3 purple). Only `words` is ever sent to clients before a group is solved.
const puzzleBank = require('./puzzleBank');

const sampleGroups = [
  { category: 'Animals', words: ['LION', 'TIGER', 'BEAR', 'WOLF'] },
  { category: 'Fruits', words: ['APPLE', 'BANANA', 'ORANGE', 'GRAPE'] },
  { category: 'Countries', words: ['FRANCE', 'SPAIN', 'ITALY', 'GERMANY'] },
  { category: 'Sports', words: ['SOCCER', 'TENNIS', 'GOLF', 'HOCKEY'] },
  { category: 'Colors', words: ['RED', 'BLUE', 'GREEN', 'YELLOW'] },
  { category: 'Planets', words: ['MARS', 'VENUS', 'EARTH', 'JUPITER'] },
  { category: 'Elements', words: ['GOLD', 'SILVER', 'COPPER', 'IRON'] },
  { category: 'Instruments', words: ['PIANO', 'GUITAR', 'VIOLIN', 'DRUMS'] },
];

function fisherYatesShuffle(array) {
  const shuffled = [...array];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

const buildPuzzle = (groups, sourceId = null) => {
  // groups: [{ name, words, level }]; sourceId is the NYT puzzle number, null for the fallback
  const sorted = [...groups].sort((a, b) => a.level - b.level);
  const words = fisherYatesShuffle(sorted.flatMap((g) => g.words.map((w) => String(w).toUpperCase())));
  return {
    words,
    categories: sorted.map((g) => g.name),
    connections: sorted.map((g) => g.words.map((w) => words.indexOf(String(w).toUpperCase()))),
    levels: sorted.map((g) => g.level),
    sourceId,
  };
};

const generateFallbackGame = () => {
  const selected = fisherYatesShuffle(sampleGroups).slice(0, 4);
  return buildPuzzle(selected.map((g, i) => ({ name: g.category, words: g.words, level: i })));
};

// Next puzzle from the shuffled deck (see puzzleBank.js). Async because the deck lives in MongoDB.
const generateConnectionsGame = async () => {
  const selected = await puzzleBank.nextPuzzle();
  if (!selected) return generateFallbackGame();
  return buildPuzzle(selected.answers.map((a) => ({
    name: a.group,
    words: a.members,
    level: a.level,
  })), selected.id);
};

const levelOf = (puzzle, categoryIndex) => {
  const levels = puzzle.levels && puzzle.levels.length === puzzle.categories.length ? puzzle.levels : null;
  return levels ? levels[categoryIndex] : categoryIndex;
};

// Words of category i, in canonical order.
const groupWords = (puzzle, categoryIndex) =>
  (puzzle.connections[categoryIndex] || []).map((idx) => puzzle.words[idx]);

// Category index of one word, or -1.
const categoryOfWord = (puzzle, word) => {
  const idx = puzzle.words.indexOf(word);
  if (idx === -1) return -1;
  return puzzle.connections.findIndex((c) => c.includes(idx));
};

// Check four submitted words against the puzzle. Pure, no logging.
// Returns { valid: true, categoryIndex, words } or { valid: false, oneAway, unknownWords? }.
const validateConnection = (submittedWords, puzzle) => {
  const indices = submittedWords.map((w) => puzzle.words.indexOf(w));
  if (indices.includes(-1)) return { valid: false, oneAway: false, unknownWords: true };
  for (let i = 0; i < puzzle.connections.length; i++) {
    const connection = puzzle.connections[i];
    const matches = indices.filter((idx) => connection.includes(idx)).length;
    if (matches === 4 && indices.length === 4) {
      return { valid: true, categoryIndex: i, words: groupWords(puzzle, i) };
    }
  }
  const oneAway = puzzle.connections.some((c) => indices.filter((idx) => c.includes(idx)).length === 3);
  return { valid: false, oneAway };
};

module.exports = {
  generateConnectionsGame,
  validateConnection,
  groupWords,
  categoryOfWord,
  levelOf,
  fisherYatesShuffle,
};
