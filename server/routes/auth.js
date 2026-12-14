const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const nodemailer = require('nodemailer');
const passport = require('passport');
const rateLimit = require('express-rate-limit');
const User = require('../models/User');
const auth = require('../middleware/auth');
const { signUserToken, newLinkToken, hashLinkToken } = require('../utils/authToken');
require('../config/passport'); // the one Google strategy lives there

// ---------- input checks ----------
// Every value from the request is checked to be a plain string before it reaches a query.
// An object such as { "$ne": null } would otherwise be read by MongoDB as an operator.
const str = (v, max = 256) => (typeof v === 'string' && v.length <= max ? v : null);
const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
const EMAIL_RE = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;
const usernameError = (u) => {
  if (!u) return 'Username is required';
  if (/^guest_/i.test(u)) return "Username cannot start with 'guest_'";
  if (!USERNAME_RE.test(u)) return 'Username must be 3 to 20 letters, numbers or underscores';
  return null;
};
const passwordError = (p) => {
  if (!p) return 'Password is required';
  if (p.length < 8) return 'Password must be at least 8 characters';
  if (p.length > 128) return 'Password cannot exceed 128 characters';
  return null;
};

// ---------- rate limits (per client IP; needs app 'trust proxy', see index.js) ----------
const limiter = (windowMs, max, message) => rateLimit({
  windowMs, max, message: { message }, standardHeaders: true, legacyHeaders: false,
});
const loginLimiter = limiter(15 * 60 * 1000, 10, 'Too many login attempts, please try again after 15 minutes');
const registerLimiter = limiter(60 * 60 * 1000, 5, 'Too many registration attempts, please try again after an hour');
const emailLimiter = limiter(60 * 60 * 1000, 5, 'Too many email requests, please try again after an hour');
const tokenLimiter = limiter(15 * 60 * 1000, 30, 'Too many attempts, please try again later');

// ---------- email ----------
const transporter = nodemailer.createTransport({
  service: process.env.EMAIL_SERVICE || 'gmail',
  auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASSWORD },
  tls: { rejectUnauthorized: true },
});

const clientUrl = () => process.env.CLIENT_URL || 'http://localhost:3000';
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const P = 'font-size: 16px; line-height: 1.5; color: #4a4a4a;';
const sendLinkEmail = ({ to, username, subject, heading, lines, button, url, expires, footer }) => {
  const name = escapeHtml(username);
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 5px;">
      <div style="text-align: center; margin-bottom: 20px;"><h1 style="color: #4a4a4a;">${escapeHtml(heading)}</h1></div>
      <p style="${P}">Hi ${name},</p>
      ${lines.map((l) => `<p style="${P}">${escapeHtml(l)}</p>`).join('\n      ')}
      <div style="text-align: center; margin: 30px 0;">
        <a href="${escapeHtml(url)}" style="background-color: #4285f4; color: white; padding: 16px 32px; text-decoration: none; border-radius: 4px; font-weight: bold; display: inline-block; font-size: 18px;">${escapeHtml(button)}</a>
      </div>
      <p style="${P}">If the button doesn't work, you can copy and paste this link into your browser:</p>
      <p style="font-size: 14px; line-height: 1.5; color: #4a4a4a; word-break: break-all; background-color: #f5f5f5; padding: 10px; border-radius: 4px;">${escapeHtml(url)}</p>
      <p style="${P}">This link will expire in ${escapeHtml(expires)}.</p>
      ${footer ? `<p style="${P}">${escapeHtml(footer)}</p>` : ''}
      <div style="margin-top: 30px; padding-top: 20px; border-top: 1px solid #e0e0e0;">
        <p style="font-size: 14px; color: #777777;">Best,<br>The Connections Racer Team</p>
      </div>
    </div>`;
  const text = `Hi ${username},\n\n${lines.join('\n\n')}\n\n${url}\n\nThis link will expire in ${expires}.${footer ? `\n\n${footer}` : ''}\n\nBest,\nThe Connections Racer Team`;
  return transporter.sendMail({ from: `"Connections Racer" <${process.env.EMAIL_USER}>`, to, subject, html, text });
};

// Sets a fresh verification token on the user (not saved) and returns the raw token.
const setVerification = (user, hours) => {
  const token = newLinkToken();
  user.verificationToken = hashLinkToken(token);
  user.verificationExpires = Date.now() + hours * 3600000;
  return token;
};

const sendVerification = (user, token, hours, intro) => sendLinkEmail({
  to: user.email,
  username: user.username,
  subject: 'Verify your Connections Racer account',
  heading: intro ? 'Welcome to Connections Racer!' : 'Email Verification',
  lines: intro
    ? ['Thank you for joining Connections Racer!', 'To complete your registration, please verify your email address by clicking the button below:']
    : ['Please verify your email address by clicking the button below:'],
  button: 'Verify my email',
  url: `${clientUrl()}/verify-email/${token}`,
  expires: hours === 1 ? '1 hour' : `${hours} hours`,
});

// ---------- Google OAuth ----------
const loginUrl = () => `${clientUrl()}/login`;

router.get('/google', passport.authenticate('google', { scope: ['profile', 'email'], session: false }));

router.get('/google/callback',
  passport.authenticate('google', { failureRedirect: loginUrl(), session: false }),
  (req, res) => {
    try {
      // The token goes in the fragment, which browsers never send to a server, so it stays
      // out of GitHub Pages and Cloudflare logs. The client also still accepts ?token=.
      res.redirect(`${loginUrl()}#token=${encodeURIComponent(signUserToken(req.user))}`);
    } catch (error) {
      console.error('Google auth error:', error.message);
      res.redirect(loginUrl());
    }
  });

// ---------- register ----------
router.post('/register', registerLimiter, async (req, res) => {
  const username = str(req.body.username, 64);
  const email = (str(req.body.email, 254) || '').trim();
  const password = str(req.body.password, 1024);

  const problem = usernameError(username)
    || (!EMAIL_RE.test(email) ? 'Please enter a valid email address' : null)
    || passwordError(password);
  if (problem) return res.status(400).json({ message: problem });

  try {
    if (await User.exists({ username })) return res.status(400).json({ message: 'User already exists' });
    if (await User.exists({ email })) return res.status(400).json({ message: 'Email already in use' });

    const user = new User({ username, email, password, emailVerified: false });
    const token = setVerification(user, 24);
    await user.save();

    try {
      await sendVerification(user, token, 24, true);
    } catch (emailErr) {
      console.error('Verification email failed:', emailErr.message);
    }
    return res.status(201).json({
      success: true,
      message: 'Registration successful! Please check your email to verify your account.',
      requiresVerification: true,
    });
  } catch (err) {
    if (err && err.code === 11000) return res.status(400).json({ message: 'User already exists' });
    console.error('Server error during registration:', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

// ---------- login ----------
const DUMMY_HASH = bcrypt.hashSync('no account has this password', 10);
router.post('/login', loginLimiter, async (req, res) => {
  try {
    const usernameOrEmail = str(req.body.usernameOrEmail, 254);
    const password = str(req.body.password, 1024);
    if (!usernameOrEmail || !password) return res.status(400).json({ msg: 'Invalid credentials' });

    const user = await User.findOne({ $or: [{ username: usernameOrEmail }, { email: usernameOrEmail }] });
    // Compare against a dummy hash when there is no user, so timing does not reveal accounts.
    const hash = user && user.password ? user.password : DUMMY_HASH;
    const isMatch = await bcrypt.compare(password, hash);
    if (!user || !isMatch) return res.status(400).json({ msg: 'Invalid credentials' });

    // Only after the password checks out do we say anything about the account.
    if (!user.emailVerified) {
      return res.status(400).json({
        msg: 'Please verify your email before logging in.',
        requiresVerification: true,
        email: user.email,
      });
    }
    res.json({ token: signUserToken(user) });
  } catch (err) {
    console.error('Login error:', err.message);
    res.status(500).json({ msg: 'Server error' });
  }
});

// ---------- current user ----------
router.get('/user', auth, async (req, res) => {
  try {
    const user = await User.findById(req.user.id)
      .select('-password -resetPasswordToken -resetPasswordExpires -verificationToken -verificationTokenUsed -tokenVersion');
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json(user);
  } catch (err) {
    console.error('Error in /api/auth/user:', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

// ---------- email verification ----------
router.post('/verify-email', auth, emailLimiter, async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ message: 'User not found' });
    if (user.emailVerified) return res.json({ message: 'Email already verified' });
    const token = setVerification(user, 1);
    await user.save();
    await sendVerification(user, token, 1, false);
    res.json({ message: 'Verification email sent' });
  } catch (err) {
    console.error('Error sending verification email:', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/verify-email/:token', tokenLimiter, async (req, res) => {
  try {
    const hashed = hashLinkToken(req.params.token);
    const user = await User.findOne({ verificationToken: hashed });
    if (!user) {
      // Clicking the same link twice is fine.
      if (await User.exists({ verificationTokenUsed: hashed, emailVerified: true })) {
        return res.json({ message: 'Email verified successfully' });
      }
      return res.status(400).json({ message: 'Invalid or expired verification token' });
    }
    if (user.verificationExpires && user.verificationExpires < Date.now()) {
      return res.status(400).json({ message: 'Verification token has expired' });
    }
    user.verificationTokenUsed = hashed;
    user.verificationToken = undefined;
    user.verificationExpires = undefined;
    user.emailVerified = true;
    await user.save();
    return res.json({ message: 'Email verified successfully' });
  } catch (err) {
    console.error('Error verifying email:', err.message);
    return res.status(500).json({ message: 'Server error' });
  }
});

// Same answer whether or not the address has an account, so this cannot be used to find accounts.
const RESEND_REPLY = { message: 'If that address has an unverified account, a new verification email is on its way.' };
router.post('/resend-verification', emailLimiter, async (req, res) => {
  const email = (str(req.body.email, 254) || '').trim();
  if (!email) return res.json(RESEND_REPLY);
  try {
    const user = await User.findOne({ email });
    if (user && !user.emailVerified) {
      const token = setVerification(user, 24);
      await user.save();
      await sendVerification(user, token, 24, true).catch((e) => console.error('Resend verification failed:', e.message));
    }
    res.json(RESEND_REPLY);
  } catch (err) {
    console.error('Server error during resend verification:', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

// ---------- password reset ----------
const RESET_REPLY = { message: 'If an account uses that email, a password reset link is on its way.' };
router.post('/forgot-password', emailLimiter, async (req, res) => {
  const email = (str(req.body.email, 254) || '').trim();
  if (!email) return res.json(RESET_REPLY);
  try {
    const user = await User.findOne({ email });
    if (user) {
      const token = newLinkToken();
      user.resetPasswordToken = hashLinkToken(token);
      user.resetPasswordExpires = Date.now() + 3600000;
      await user.save();
      await sendLinkEmail({
        to: user.email,
        username: user.username,
        subject: 'Connections Racer - Password Reset',
        heading: 'Password Reset',
        lines: ['We received a request to reset your password for your Connections Racer account.', 'To reset your password, please click the button below:'],
        button: 'Reset Password',
        url: `${clientUrl()}/reset-password/${token}`,
        expires: '1 hour',
        footer: "If you didn't request this password reset, you can safely ignore this email.",
      }).catch((e) => console.error('Reset email failed:', e.message));
    }
    res.json(RESET_REPLY);
  } catch (err) {
    console.error('Error requesting password reset:', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/reset-password/:token', tokenLimiter, async (req, res) => {
  try {
    const password = str(req.body.password, 1024);
    const problem = passwordError(password);
    if (problem) return res.status(400).json({ message: problem });

    const user = await User.findOne({
      resetPasswordToken: hashLinkToken(req.params.token),
      resetPasswordExpires: { $gt: Date.now() },
    });
    if (!user) return res.status(400).json({ message: 'Invalid or expired token' });

    user.password = password;
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;
    // Following the emailed link proves the address, and every older session ends.
    user.emailVerified = true;
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    await user.save();
    res.json({ message: 'Password reset successful' });
  } catch (err) {
    console.error('Error resetting password:', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
