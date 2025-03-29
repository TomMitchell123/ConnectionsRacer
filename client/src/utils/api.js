import axios from 'axios';

// Create an axios instance with the base URL
const api = axios.create({
  baseURL: process.env.REACT_APP_API_URL || 'http://localhost:5001',
  withCredentials: true // Important for cookies
});

// Add a request interceptor to include the auth token
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('token');
    if (token) {
      config.headers['x-auth-token'] = token;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Function to get CSRF token
export const getCsrfToken = async () => {
  const response = await api.get('/auth/csrf-token');
  return response.data.csrfToken;
};

// Example of using the token
export const resetPassword = async (token, password) => {
  // Get CSRF token first
  const csrfToken = await getCsrfToken();
  
  // Then make the request with the token and return the response
  return api.post(`/auth/reset-password/${token}`, 
    { password },
    { headers: { 'X-CSRF-Token': csrfToken } }
  );
};

export default api; 