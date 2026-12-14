const express = require('express');
const router = express.Router();
const puzzleBank = require('../utils/puzzleBank');

router.get('/', (req, res) => {
  res.status(200).json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    puzzles: puzzleBank.playable().length,
  });
});

module.exports = router; 