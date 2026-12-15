// Session tokens (JWT) in one place, so every check is the same.
//
// - Algorithm is pinned to HS256 on both sign and verify.
// - Each token carries the user's tokenVersion (`tv`). Resetting a password bumps it, which
//   ends every session that was signed before. Tokens from before this field existed have no
//   `tv` and count as version 0, which matches users that were never bumped.
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

const ALGORITHM = 'HS256';
const EXPIRES_IN = '7d';

const secret = () => {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('JWT_SECRET is not set');
  return s;
};

if (process.env.JWT_SECRET && process.env.JWT_SECRET.length < 32) {
  console.warn('WARNING: JWT_SECRET is shorter than 32 characters; use a long random value.');
}

const signUserToken = (user) => jwt.sign(
  { user: { id: String(user._id || user.id) }, tv: user.tokenVersion || 0 },
  secret(),
  { algorithm: ALGORITHM, expiresIn: EXPIRES_IN },
);

// Checks the signature and expiry only. Returns { id, tv } or throws.
const decodeUserToken = (token) => {
  if (typeof token !== 'string' || !token) throw new Error('no token');
  const decoded = jwt.verify(token, secret(), { algorithms: [ALGORITHM] });
  const id = decoded && decoded.user && decoded.user.id;
  if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) throw new Error('bad token');
  return { id, tv: Number.isInteger(decoded.tv) ? decoded.tv : 0 };
};

// Full check: signature, expiry, the user still exists and the session was not revoked.
// Returns the user (lean, with the requested fields) or throws.
const verifyUserToken = async (token, fields = '') => {
  const { id, tv } = decodeUserToken(token);
  const User = mongoose.model('User');
  const user = await User.findById(id).select(`tokenVersion ${fields}`.trim()).lean();
  if (!user || (user.tokenVersion || 0) !== tv) throw new Error('session ended');
  return user;
};

// Reset and verification links: the email carries the raw token, the database keeps a hash,
// so a copy of the database cannot be used to take over accounts.
const newLinkToken = () => crypto.randomBytes(32).toString('hex');
const hashLinkToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

module.exports = { signUserToken, decodeUserToken, verifyUserToken, newLinkToken, hashLinkToken };
