const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const auth = require('../middleware/auth');
const User = require('../models/User');
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const passport = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
require('../config/passport'); // Make sure this is imported

// Configure nodemailer with more secure options
const transporter = nodemailer.createTransport({
  service: process.env.EMAIL_SERVICE || 'gmail',
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASSWORD // Make sure to set this in your environment variables
  },
  tls: {
    rejectUnauthorized: false // For development only
  }
});

// Configure Google Strategy
passport.use(new GoogleStrategy({
    clientID: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    callbackURL: "/api/auth/google/callback"
  },
  async (accessToken, refreshToken, profile, done) => {
    try {
      // Check if user exists
      let user = await User.findOne({ googleId: profile.id });
      
      if (!user) {
        // Check if user exists with same email
        const email = profile.emails && profile.emails[0] ? profile.emails[0].value : '';
        if (email) {
          user = await User.findOne({ email });
          
          if (user) {
            // Update existing user with Google ID
            user.googleId = profile.id;
            await user.save();
            return done(null, user);
          }
        }
        
        // Create new user with a random password
        const randomPassword = crypto.randomBytes(16).toString('hex');
        
        // Create new user
        user = new User({
          username: profile.displayName,
          email: profile.emails[0].value,
          googleId: profile.id,
          isVerified: true, // Google users are automatically verified
          emailVerified: true,
          password: randomPassword // Add a random password
        });
        await user.save();
      }
      
      return done(null, user);
    } catch (err) {
      console.error("Google auth error:", err);
      return done(err, null);
    }
  }
));

// Generate JWT token
const generateToken = (user) => {
  return jwt.sign(
    { user: { id: user.id, username: user.username } },
    process.env.JWT_SECRET,
    { expiresIn: '7d' }
  );
};

// Google OAuth routes
router.get('/google', 
  passport.authenticate('google', { 
    scope: ['profile', 'email'],
    session: false 
  })
);

router.get('/google/callback', 
  passport.authenticate('google', { 
    failureRedirect: process.env.CLIENT_URL+"/login" || 'http://localhost:3000/login',
    session: false 
  }),
  (req, res) => {
    try {
      // Generate token
      const token = generateToken(req.user);
      
      // Redirect to client with token
      res.redirect(`${process.env.CLIENT_URL+"/login" || 'http://localhost:3000/login'}?token=${token}`);
    } catch (error) {
      console.error('Google auth error:', error);
      res.redirect(process.env.CLIENT_URL+"/login" || 'http://localhost:3000/login');
    }
  }
);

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

    // Check if email is already in use
    if (email) {
      user = await User.findOne({ email });
      if (user) {
        return res.status(400).json({ message: 'Email already in use' });
      }
    }
    
    // Generate verification token if email is provided
    let verificationToken = null;
    let verificationExpires = null;
    
    if (email) {
      verificationToken = crypto.randomBytes(20).toString('hex');
      verificationExpires = Date.now() + 24 * 3600000; // 24 hours
    }
    
    // Create new user
    user = new User({
      username,
      email: email || '',
      password,
      verificationToken,
      verificationExpires,
      emailVerified: false, // Default to false
      googleId: req.user?.googleId,
      isVerified: req.user?.isVerified
    });
    
    // Save user first
    await user.save();
    console.log(`[DEBUG] User saved: ${username}`, {
      id: user._id,
      rating: user.rating,
      gamesPlayed: user.gamesPlayed,
      wins: user.wins,
      gameHistoryLength: user.gameHistory ? user.gameHistory.length : 0
    });
    
    // Try to send verification email, but don't fail registration if it fails
    if (email && verificationToken) {
      try {
        const verificationUrl = `${process.env.CLIENT_URL || 'http://localhost:3000'}/verify-email/${verificationToken}`;
        
        await transporter.sendMail({
          from: `"Connections Racer" <${process.env.EMAIL_USER}>`,
          to: email,
          subject: 'Verify your Connections Racer account',
          html: `
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 5px;">
              <div style="text-align: center; margin-bottom: 20px;">
                <h1 style="color: #4a4a4a;">Welcome to Connections Racer!</h1>
              </div>
              <p style="font-size: 16px; line-height: 1.5; color: #4a4a4a;">Hi ${user.username},</p>
              <p style="font-size: 16px; line-height: 1.5; color: #4a4a4a;">Thank you for joining Connections Racer! We're excited to have you on board.</p>
              <p style="font-size: 16px; line-height: 1.5; color: #4a4a4a;">To complete your registration, please verify your email address by clicking the button below:</p>
              <div style="text-align: center; margin: 30px 0;">
                <a href="${verificationUrl}" style="background-color: #4285f4; color: white; padding: 16px 32px; text-decoration: none; border-radius: 4px; font-weight: bold; display: inline-block; font-size: 18px;">Verify my email</a>
              </div>
              <p style="font-size: 16px; line-height: 1.5; color: #4a4a4a;">If the button doesn't work, you can copy and paste this link into your browser:</p>
              <p style="font-size: 14px; line-height: 1.5; color: #4a4a4a; word-break: break-all; background-color: #f5f5f5; padding: 10px; border-radius: 4px;">${verificationUrl}</p>
              <p style="font-size: 16px; line-height: 1.5; color: #4a4a4a;">This link will expire in 24 hours.</p>
              <div style="margin-top: 30px; padding-top: 20px; border-top: 1px solid #e0e0e0;">
                <p style="font-size: 14px; color: #777777;">Best,<br>The Connections Racer Team</p>
              </div>
            </div>
          `,
          text: `Hi ${user.username},\n\nThank you for joining Connections Racer!\n\nTo complete your registration, please verify your email address by visiting this link: ${verificationUrl}\n\nThis link will expire in 24 hours.\n\nBest,\nThe Connections Racer Team`
        });
        console.log(`Verification email sent to ${email}`);
      } catch (emailErr) {
        console.error('Server error during email sending:', emailErr.message);
        // Continue with registration even if email fails
      }
    }
    
    // Return success but don't include a token
    return res.status(201).json({ 
      success: true, 
      message: 'Registration successful! Please check your email to verify your account.',
      requiresVerification: !!email
    });
    
  } catch (err) {
    console.error('Server error during registration:', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   POST api/auth/login
// @desc    Authenticate user & get token
// @access  Public
router.post('/login', async (req, res) => {
  try {
    const { usernameOrEmail, password } = req.body;
    
    // Find user by username or email
    const user = await User.findOne({
      $or: [
        { username: usernameOrEmail },
        { email: usernameOrEmail }
      ]
    });
    
    if (!user) {
      return res.status(400).json({ msg: 'Invalid credentials' });
    }
    
    // Check if email is verified
    if (!user.emailVerified) {
      return res.status(400).json({
        msg: 'Please verify your email before logging in.',
        requiresVerification: true,
        email: user.email
      });
    }
    
    // Check password
    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(400).json({ msg: 'Invalid credentials' });
    }
    
    // Create and return JWT token
    const payload = {
      user: {
        id: user.id
      }
    };
    
    jwt.sign(
      payload,
      process.env.JWT_SECRET,
      { expiresIn: '7d' },
      (err, token) => {
        if (err) throw err;
        res.json({ token });
      }
    );
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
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

// @route   POST api/auth/verify-email
// @desc    Send email verification
// @access  Private
router.post('/verify-email', auth, async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    
    // Generate verification token
    const token = crypto.randomBytes(20).toString('hex');
    user.verificationToken = token;
    user.verificationExpires = Date.now() + 3600000; // 1 hour
    
    await user.save();
    
    // Send verification email
    const verificationUrl = `${process.env.CLIENT_URL}/verify-email/${token}`;
    const mailOptions = {
      to: user.email,
      from: `"Connections Racer" <${process.env.EMAIL_USER}>`,
      subject: 'Connections Racer - Email Verification',
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 5px;">
          <div style="text-align: center; margin-bottom: 20px;">
            <h1 style="color: #4a4a4a;">Email Verification</h1>
          </div>
          <p style="font-size: 16px; line-height: 1.5; color: #4a4a4a;">Hi ${user.username},</p>
          <p style="font-size: 16px; line-height: 1.5; color: #4a4a4a;">Please verify your email address by clicking the button below:</p>
          <div style="text-align: center; margin: 30px 0;">
            <a href="${verificationUrl}" style="background-color: #4285f4; color: white; padding: 16px 32px; text-decoration: none; border-radius: 4px; font-weight: bold; display: inline-block; font-size: 18px;">Verify my email</a>
          </div>
          <p style="font-size: 16px; line-height: 1.5; color: #4a4a4a;">If the button doesn't work, you can copy and paste this link into your browser:</p>
          <p style="font-size: 14px; line-height: 1.5; color: #4a4a4a; word-break: break-all; background-color: #f5f5f5; padding: 10px; border-radius: 4px;">${verificationUrl}</p>
          <p style="font-size: 16px; line-height: 1.5; color: #4a4a4a;">This link will expire in 1 hour.</p>
          <div style="margin-top: 30px; padding-top: 20px; border-top: 1px solid #e0e0e0;">
            <p style="font-size: 14px; color: #777777;">Best,<br>The Connections Racer Team</p>
          </div>
        </div>
      `,
      text: `Hi ${user.username},\n\nPlease click on the following link to verify your email: ${verificationUrl}\n\nThis link will expire in 1 hour.\n\nBest,\nThe Connections Racer Team`
    };
    
    await transporter.sendMail(mailOptions);
    res.json({ message: 'Verification email sent' });
  } catch (err) {
    console.error('Error sending verification email:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   GET api/auth/verify-email/:token
// @desc    Verify user email
// @access  Public
router.get('/verify-email/:token', async (req, res) => {
  try {
    const { token } = req.params;
    
    // First check if any user has this token
    const user = await User.findOne({ verificationToken: token });
    
    // If no user found with this token, check if any user was already verified with this token
    if (!user) {
      // Look for a user that might have been verified with this token already
      const verifiedUser = await User.findOne({ 
        verificationTokenUsed: token,
        emailVerified: true
      });
      
      if (verifiedUser) {
        // This token was already used successfully
        return res.json({ message: 'Email verified successfully' });
      }
      
      return res.status(400).json({ message: 'Invalid or expired verification token' });
    }
    
    // Check if token is expired
    if (user.verificationExpires && user.verificationExpires < Date.now()) {
      return res.status(400).json({ message: 'Verification token has expired' });
    }
    
    // Store the used token for future reference
    user.verificationTokenUsed = user.verificationToken;
    user.verificationToken = undefined;
    user.verificationExpires = undefined;
    user.emailVerified = true;
    
    await user.save();
    console.log(`[DEBUG] User saved: ${user.username}`, {
      id: user._id,
      rating: user.rating,
      gamesPlayed: user.gamesPlayed,
      wins: user.wins,
      gameHistoryLength: user.gameHistory ? user.gameHistory.length : 0
    });
    
    return res.json({ message: 'Email verified successfully' });
  } catch (err) {
    console.error('Error verifying email:', err);
    return res.status(500).json({ message: 'Server error' });
  }
});

// @route   POST api/auth/forgot-password
// @desc    Request password reset
// @access  Public
router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;
    
    const user = await User.findOne({ email });
    if (!user) {
      return res.status(404).json({ message: 'No account with that email exists' });
    }
    
    // Generate reset token
    const token = crypto.randomBytes(20).toString('hex');
    user.resetPasswordToken = token;
    user.resetPasswordExpires = Date.now() + 3600000; // 1 hour
    
    await user.save();
    
    // Send reset email
    const resetUrl = `${process.env.CLIENT_URL}/reset-password/${token}`;
    const mailOptions = {
      to: user.email,
      from: `"Connections Racer" <${process.env.EMAIL_USER}>`,
      subject: 'Connections Racer - Password Reset',
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 5px;">
          <div style="text-align: center; margin-bottom: 20px;">
            <h1 style="color: #4a4a4a;">Password Reset</h1>
          </div>
          <p style="font-size: 16px; line-height: 1.5; color: #4a4a4a;">Hi ${user.username},</p>
          <p style="font-size: 16px; line-height: 1.5; color: #4a4a4a;">We received a request to reset your password for your Connections Racer account.</p>
          <p style="font-size: 16px; line-height: 1.5; color: #4a4a4a;">To reset your password, please click the button below:</p>
          <div style="text-align: center; margin: 30px 0;">
            <a href="${resetUrl}" style="background-color: #4285f4; color: white; padding: 16px 32px; text-decoration: none; border-radius: 4px; font-weight: bold; display: inline-block; font-size: 18px;">Reset Password</a>
          </div>
          <p style="font-size: 16px; line-height: 1.5; color: #4a4a4a;">If the button doesn't work, you can copy and paste this link into your browser:</p>
          <p style="font-size: 14px; line-height: 1.5; color: #4a4a4a; word-break: break-all; background-color: #f5f5f5; padding: 10px; border-radius: 4px;">${resetUrl}</p>
          <p style="font-size: 16px; line-height: 1.5; color: #4a4a4a;">This link will expire in 1 hour.</p>
          <p style="font-size: 16px; line-height: 1.5; color: #4a4a4a;">If you didn't request this password reset, you can safely ignore this email.</p>
          <div style="margin-top: 30px; padding-top: 20px; border-top: 1px solid #e0e0e0;">
            <p style="font-size: 14px; color: #777777;">Best regards,<br>The Connections Racer Team</p>
          </div>
        </div>
      `,
      text: `Hi ${user.username},\n\nWe received a request to reset your password for your Connections Racer account.\n\nTo reset your password, please visit this link: ${resetUrl}\n\nThis link will expire in 1 hour.\n\nIf you didn't request this password reset, you can safely ignore this email.\n\nBest,\nThe Connections Racer Team`
    };
    
    await transporter.sendMail(mailOptions);
    res.json({ message: 'Password reset email sent' });
  } catch (err) {
    console.error('Error requesting password reset:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   POST api/auth/reset-password/:token
// @desc    Reset password with token
// @access  Public
router.post('/reset-password/:token', async (req, res) => {
  try {
    const { password } = req.body;
    
    const user = await User.findOne({
      resetPasswordToken: req.params.token,
      resetPasswordExpires: { $gt: Date.now() }
    });
    
    if (!user) {
      return res.status(400).json({ message: 'Invalid or expired token' });
    }
    
    // Set new password
    user.password = password;
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;
    
    await user.save();
    
    res.json({ message: 'Password reset successful' });
  } catch (err) {
    console.error('Error resetting password:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// Temporary endpoint to get verification link for testing
router.get('/get-verification-link/:username', async (req, res) => {
  try {
    const user = await User.findOne({ username: req.params.username });
    if (!user || !user.verificationToken) {
      return res.status(404).json({ message: 'No verification token found' });
    }
    
    res.json({ 
      verificationLink: `${process.env.CLIENT_URL || 'http://localhost:3000'}/verify-email/${user.verificationToken}` 
    });
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   POST api/auth/resend-verification
// @desc    Resend verification email
// @access  Public
router.post('/resend-verification', async (req, res) => {
  const { email } = req.body;
  
  try {
    const user = await User.findOne({ email });
    
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    
    if (user.emailVerified) {
      return res.status(400).json({ message: 'Email already verified' });
    }
    
    // Generate new verification token
    const verificationToken = crypto.randomBytes(20).toString('hex');
    const verificationExpires = Date.now() + 24 * 3600000; // 24 hours
    
    user.verificationToken = verificationToken;
    user.verificationExpires = verificationExpires;
    await user.save();
    console.log(`[DEBUG] User saved: ${user.username}`, {
      id: user._id,
      rating: user.rating,
      gamesPlayed: user.gamesPlayed,
      wins: user.wins,
      gameHistoryLength: user.gameHistory ? user.gameHistory.length : 0
    });
    
    const verificationUrl = `${process.env.CLIENT_URL || 'http://localhost:3000'}/verify-email/${verificationToken}`;
    
    try {
      await transporter.sendMail({
        from: `"Connections Racer" <${process.env.EMAIL_USER}>`,
        to: email,
        subject: 'Verify your Connections Racer account',
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 5px;">
            <div style="text-align: center; margin-bottom: 20px;">
              <h1 style="color: #4a4a4a;">Email Verification</h1>
            </div>
            <p style="font-size: 16px; line-height: 1.5; color: #4a4a4a;">Hi ${user.username},</p>
            <p style="font-size: 16px; line-height: 1.5; color: #4a4a4a;">Thank you for joining Connections Racer!</p>
            <p style="font-size: 16px; line-height: 1.5; color: #4a4a4a;">To complete your registration, please verify your email address by clicking the button below:</p>
            <div style="text-align: center; margin: 30px 0;">
              <a href="${verificationUrl}" style="background-color: #4285f4; color: white; padding: 16px 32px; text-decoration: none; border-radius: 4px; font-weight: bold; display: inline-block; font-size: 18px;">Verify my email</a>
            </div>
            <p style="font-size: 16px; line-height: 1.5; color: #4a4a4a;">If the button doesn't work, you can copy and paste this link into your browser:</p>
            <p style="font-size: 14px; line-height: 1.5; color: #4a4a4a; word-break: break-all; background-color: #f5f5f5; padding: 10px; border-radius: 4px;">${verificationUrl}</p>
            <p style="font-size: 16px; line-height: 1.5; color: #4a4a4a;">This link will expire in 24 hours.</p>
            <div style="margin-top: 30px; padding-top: 20px; border-top: 1px solid #e0e0e0;">
              <p style="font-size: 14px; color: #777777;">Best,<br>The Connections Racer Team</p>
            </div>
          </div>
        `,
        text: `Hi ${user.username},\n\nThank you for joining Connections Racer!\n\nTo complete your registration, please verify your email address by visiting this link: ${verificationUrl}\n\nThis link will expire in 24 hours.\n\nBest,\nThe Connections Racer Team`
      });
      res.json({ message: 'Verification email sent' });
    } catch (emailErr) {
      console.error('Server error during resend verification:', emailErr.message);
      res.status(500).json({ message: 'Failed to send verification email' });
    }
  } catch (err) {
    console.error('Server error during resend verification:', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router; 