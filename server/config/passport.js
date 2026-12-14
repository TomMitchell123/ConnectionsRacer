// The one Google sign-in strategy (routes/auth.js only mounts the routes).
const crypto = require('crypto');
const passport = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const User = require('../models/User');

// A username for a new Google account: letters, numbers and underscores from the Google name,
// 3 to 20 characters, never starting with guest_, and not taken.
const usernameFor = async (displayName) => {
  let base = String(displayName || '').normalize('NFKD').replace(/[^A-Za-z0-9_]/g, '').slice(0, 16);
  if (base.length < 3 || /^guest_/i.test(base)) base = 'player';
  for (let i = 0; i < 20; i++) {
    const name = i === 0 ? base : `${base.slice(0, 15)}${crypto.randomInt(1000, 99999)}`;
    if (!(await User.exists({ username: name }))) return name;
  }
  return `player${crypto.randomInt(1e6, 1e9)}`;
};

passport.use(new GoogleStrategy({
    clientID: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    callbackURL: '/api/auth/google/callback',
    proxy: true,
  },
  async (accessToken, refreshToken, profile, done) => {
    try {
      const existing = await User.findOne({ googleId: String(profile.id) });
      if (existing) return done(null, existing);

      // Only trust an email address Google says it has verified.
      const entry = (profile.emails || []).find((e) => e && e.value && e.verified !== false);
      const verifiedByGoogle = profile._json && profile._json.email_verified === true;
      const email = entry && verifiedByGoogle ? String(entry.value) : '';

      if (email) {
        const user = await User.findOne({ email });
        if (user) {
          if (!user.emailVerified) {
            // Someone registered this address without proving it. The real owner just did, so
            // they get the account, and the password the other person chose stops working.
            user.password = crypto.randomBytes(32).toString('hex');
            user.emailVerified = true;
            user.verificationToken = undefined;
            user.verificationExpires = undefined;
            user.tokenVersion = (user.tokenVersion || 0) + 1;
          }
          user.googleId = String(profile.id);
          await user.save();
          return done(null, user);
        }
      }

      const user = new User({
        googleId: String(profile.id),
        username: await usernameFor(profile.displayName),
        email: email || undefined,
        emailVerified: !!email,
        password: crypto.randomBytes(32).toString('hex'),
        avatar: profile.photos && profile.photos[0] ? String(profile.photos[0].value) : '',
      });
      await user.save();
      return done(null, user);
    } catch (error) {
      console.error('Google auth error:', error.message);
      return done(error, false);
    }
  }
));

module.exports = passport;
