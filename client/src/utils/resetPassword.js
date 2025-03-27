import axios from 'axios';

/**
 * Utility function to reset a user's password
 * @param {string} username - The username
 * @param {string} newPassword - The new password
 * @returns {Promise<boolean>} - Whether the reset was successful
 */
export const resetPassword = async (username, newPassword) => {
  try {
    const res = await axios.post('/api/auth/reset-password', {
      username,
      newPassword
    });
    
    return res.status === 200;
  } catch (err) {
    console.error('Error resetting password:', err);
    return false;
  }
}; 