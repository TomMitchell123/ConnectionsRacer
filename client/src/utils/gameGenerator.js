// This would be on the server side, but included here for reference
const generateConnectionsGame = () => {
  // Sample game data - in a real implementation, you'd have a database of puzzles
  // or an algorithm to generate them
  const sampleGroups = [
    {
      words: ['APPLE', 'ORANGE', 'BANANA', 'GRAPE'],
      category: 'Fruits',
      color: '#f7b32b' // yellow
    },
    {
      words: ['DOG', 'CAT', 'HAMSTER', 'GOLDFISH'],
      category: 'Pets',
      color: '#2d936c' // green
    },
    {
      words: ['PIANO', 'GUITAR', 'DRUMS', 'VIOLIN'],
      category: 'Musical Instruments',
      color: '#1982c4' // blue
    },
    {
      words: ['SOCCER', 'BASKETBALL', 'TENNIS', 'GOLF'],
      category: 'Sports',
      color: '#8f2d56' // purple
    }
  ];
  
  return {
    groups: sampleGroups
  };
};

export default generateConnectionsGame; 