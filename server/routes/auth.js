const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const auth = require('../middleware/auth');
const User = require('../models/User');

// @route   POST api/auth/register
// @desc    Register a user
// @access  Public
router.post('/register', async (req, res) => {
  console.log('Register request:', req.body);
  const { username, email, password } = req.body;

  try {
    // Check if user already exists
    let user = await User.findOne({ username });
    if (user) {
      console.log('User already exists:', username);
      return res.status(400).json({ message: 'User already exists' });
    }

    // Log the exact password being used
    console.log('Registration password (raw):', password);
    console.log('Registration password (type):', typeof password);
    
    // Create new user with plain password - the pre-save hook will hash it
    user = new User({
      username,
      email: email || '',
      password: password // Will be hashed by the pre-save hook
    });
    
    console.log('Saving new user:', username);
    
    // Save the user - the password will be hashed by the pre-save hook
    await user.save();
    
    console.log('Password hash after save:', user.password);

    // Create and return JWT token
    const payload = {
      user: {
        id: user.id
      }
    };

    jwt.sign(
      payload,
      process.env.JWT_SECRET || 'defaultsecret',
      { expiresIn: '24h' },
      (err, token) => {
        if (err) throw err;
        res.json({ token });
      }
    );
  } catch (err) {
    console.error('Server error during registration:', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   POST api/auth/login
// @desc    Authenticate user & get token
// @access  Public
router.post('/login', async (req, res) => {
  console.log('Login request:', req.body);
  const { username, password } = req.body;

  try {
    // Log the exact password being used
    console.log('Login password (raw):', password);
    console.log('Login password (type):', typeof password);
    
    // Check if user exists
    const user = await User.findOne({ username });
    if (!user) {
      console.log('User not found:', username);
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    console.log('Found user:', username);
    console.log('Stored password hash:', user.password);
    
    // Try multiple comparison approaches
    const isMatch1 = await bcrypt.compare(password, user.password);
    const isMatch2 = await bcrypt.compare(String(password), user.password);
    const isMatch3 = await bcrypt.compare(password.trim(), user.password);
    
    console.log('Password match results:');
    console.log('- Direct compare:', isMatch1);
    console.log('- String conversion:', isMatch2);
    console.log('- Trimmed:', isMatch3);
    
    if (!isMatch1 && !isMatch2 && !isMatch3) {
      console.log('Password mismatch for user:', username);
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    // Use whichever comparison worked
    console.log('Login successful!');

    // Create and return JWT token
    const payload = {
      user: {
        id: user.id
      }
    };

    jwt.sign(
      payload,
      process.env.JWT_SECRET || 'defaultsecret',
      { expiresIn: '24h' },
      (err, token) => {
        if (err) throw err;
        res.json({ token });
      }
    );
  } catch (err) {
    console.error('Server error during login:', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   GET api/auth/user
// @desc    Get user data
// @access  Private
router.get('/user', auth, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('-password');
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    res.json(user);
  } catch (err) {
    console.error('Error in /api/auth/user:', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   POST api/auth/reset-password
// @desc    Reset a user's password (development only)
// @access  Public
router.post('/reset-password', async (req, res) => {
  const { username, newPassword } = req.body;
  
  try {
    // Find the user
    const user = await User.findOne({ username });
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    
    // Hash the new password
    const salt = await bcrypt.genSalt(10);
    user.password = await bcrypt.hash(newPassword, salt);
    
    // Save the user with the new password
    await user.save();
    
    res.json({ message: 'Password reset successful' });
  } catch (err) {
    console.error('Error resetting password:', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   POST api/auth/test-bcrypt
// @desc    Test bcrypt functionality
// @access  Public
router.post('/test-bcrypt', async (req, res) => {
  try {
    const { password } = req.body;
    
    // Generate a hash
    const salt = await bcrypt.genSalt(10);
    const hash = await bcrypt.hash(password, salt);
    
    // Test comparison with various formats
    const isMatch1 = await bcrypt.compare(password, hash);
    const isMatch2 = await bcrypt.compare(String(password), hash);
    const isMatch3 = await bcrypt.compare(password.trim(), hash);
    
    res.json({
      password: password,
      passwordType: typeof password,
      hash: hash,
      matches: {
        direct: isMatch1,
        stringConverted: isMatch2,
        trimmed: isMatch3
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router; 