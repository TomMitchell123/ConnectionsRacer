const { verifyUserToken } = require('../utils/authToken');

// Requires a valid, unrevoked session token. Sets req.user = { id }.
module.exports = async function auth(req, res, next) {
  const header = req.header('Authorization') || '';
  const token = (header.startsWith('Bearer ') ? header.slice(7) : '') || req.header('x-auth-token');

  if (!token) {
    return res.status(401).json({ message: 'No token, authorization denied' });
  }

  try {
    const user = await verifyUserToken(token);
    req.user = { id: String(user._id) };
    next();
  } catch (err) {
    res.status(401).json({ message: 'Token is not valid' });
  }
};
