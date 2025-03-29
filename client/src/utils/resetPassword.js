import axios from 'axios';

/**
 * Utility function to request a password reset email
 * @param {string} email - The user's email address
 * @returns {Promise<{success: boolean, message: string}>} - Result of the request
 */
export const requestPasswordReset = async (email) => {
  try {
    const res = await axios.post('/api/auth/forgot-password', { email });
    
    return { 
      success: true, 
      message: 'Password reset instructions sent to your email'
    };
  } catch (err) {
    console.error('Error requesting password reset:');
    return { 
      success: false, 
      message: err.response?.data?.message || 'Failed to request password reset'
    };
  }
};

/**
 * Utility function to reset a password with a token
 * @param {string} token - The reset token from email
 * @param {string} newPassword - The new password
 * @returns {Promise<{success: boolean, message: string}>} - Result of the reset
 */
export const resetPasswordWithToken = async (token, newPassword) => {
  try {
    const res = await axios.post(`/api/auth/reset-password/${token}`, {
      password: newPassword
    });
    
    return {
      success: true,
      message: 'Password reset successful'
    };
  } catch (err) {
    console.error('Error resetting password:');
    return {
      success: false,
      message: err.response?.data?.message || 'Failed to reset password'
    };
  }
}; 