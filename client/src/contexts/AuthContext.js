import React, { createContext, useState, useContext, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';

const AuthContext = createContext();

// Set the base URL for all axios requests
axios.defaults.baseURL = process.env.REACT_APP_API_URL || 'http://localhost:5001';

export const useAuth = () => useContext(AuthContext);

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(localStorage.getItem('token'));
  const [isGuest, setIsGuest] = useState(localStorage.getItem('isGuest') === 'true');
  const [guestId, setGuestId] = useState(localStorage.getItem('guestId'));
  const [loading, setLoading] = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState(!!token || isGuest);
  const navigate = useNavigate();
  const [socket, setSocket] = useState(null);

  // Check if user is authenticated
  const checkIsAuthenticated = () => {
    return !!token || isGuest;
  };

  // Load user data on mount or token change
  useEffect(() => {
    const loadUser = async () => {
      if (token) {
        try {
          const res = await axios.get('/api/auth/user', {
            headers: {
              'x-auth-token': token
            }
          });
          setUser(res.data);
        } catch (err) {
          console.error('Error loading user:', err);
          localStorage.removeItem('token');
          setToken(null);
          setUser(null);
        }
      }
      setLoading(false);
    };

    if (token) {
      loadUser();
    } else {
      setLoading(false);
    }
  }, [token]);

  // Login user
  const login = async (usernameOrEmail, password) => {
    try {
      const res = await axios.post('/api/auth/login', { usernameOrEmail, password });
      
      localStorage.setItem('token', res.data.token);
      setToken(res.data.token);
      setIsAuthenticated(true);
      
      return { success: true };
    } catch (err) {
      if (err.response && err.response.data) {
        if (err.response.data.requiresVerification) {
          return {
            success: false,
            requiresVerification: true,
            message: err.response.data.msg,
            email: err.response.data.email
          };
        }
        return { success: false, message: err.response.data.msg };
      }
      throw err;
    }
  };

  // Register user
  const register = async (usernameOrData, email, password) => {
    try {
      let userData;
      
      // Check if first parameter is an object or a string
      if (typeof usernameOrData === 'object') {
        userData = usernameOrData;
        // Trim password if it exists
        if (userData.password) {
          userData.password = userData.password.trim();
        }
      } else {
        userData = {
          username: usernameOrData.trim(),
          email: email || '',
          password: password.trim()
        };
      }
      
      console.log('Attempting registration with:', {
        ...userData,
        password: userData.password ? '[REDACTED]' : undefined
      });
      
      const res = await axios.post('/api/auth/register', userData);
      console.log('Registration response received');
      
      // Only set token if no verification is required
      if (res.data && res.data.token && !res.data.requiresVerification) {
        localStorage.setItem('token', res.data.token);
        setToken(res.data.token);
        
        // Clear any guest data
        localStorage.removeItem('isGuest');
        localStorage.removeItem('guestId');
        setIsGuest(false);
        setGuestId(null);
      }
      
      return {
        success: true,
        emailSent: res.data.requiresVerification,
        message: res.data.message
      };
    } catch (err) {
      console.error('Register error:', err.response?.data?.message || err.message);
      return {
        success: false,
        message: err.response?.data?.message || 'Registration failed'
      };
    }
  };

  // Logout user
  const logout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('isGuest');
    localStorage.removeItem('guestId');
    setToken(null);
    setUser(null);
    setIsGuest(false);
    setGuestId(null);
    navigate('/');
  };

  // Play as guest
  const playAsGuest = () => {
    // Generate a unique guest ID if one doesn't exist
    const existingGuestId = localStorage.getItem('guestId');
    const newGuestId = existingGuestId || Math.random().toString(36).substring(2);
    
    // Store in localStorage for persistence
    if (!existingGuestId) {
      localStorage.setItem('guestId', newGuestId);
    }
    
    setGuestId(newGuestId);
    setIsGuest(true);
    setIsAuthenticated(true);
  };

  // Exit guest mode
  const exitGuestMode = () => {
    localStorage.removeItem('isGuest');
    localStorage.removeItem('guestId');
    setIsGuest(false);
    setGuestId(null);
    navigate('/login');
  };

  // Fetch user data
  const fetchUserData = async () => {
    if (!token) return null;
    
    try {
      const res = await axios.get('/api/auth/user', {
        headers: {
          'x-auth-token': token
        }
      });
      
      setUser(res.data);
      return res.data;
    } catch (err) {
      console.error('Error fetching user data:', err);
      // If there's an error (like invalid token), clear the token
      localStorage.removeItem('token');
      setToken(null);
      setUser(null);
      return null;
    }
  };

  // Initialize auth state from localStorage on mount
  useEffect(() => {
    const storedGuestId = localStorage.getItem('guestId');
    const storedToken = localStorage.getItem('token');
    
    if (storedToken) {
      // Handle regular user authentication
      setToken(storedToken);
      setIsAuthenticated(true);
      setIsGuest(false);
      // Fetch user data...
    } else if (storedGuestId) {
      // Restore guest session
      setGuestId(storedGuestId);
      setIsGuest(true);
      setIsAuthenticated(true);
    }
  }, []);

  // Add this function to the AuthContext.js file
  const ensureGuestId = () => {
    if (isGuest) {
      // If we're a guest but don't have an ID, generate one
      if (!guestId) {
        const newGuestId = `guest_${Date.now()}_${Math.random().toString(36).substring(2, 10)}`;
        setGuestId(newGuestId);
        localStorage.setItem('guestId', newGuestId);
        console.log('Generated new guest ID:', newGuestId);
      } else {
        // Make sure the guest ID is saved in localStorage
        localStorage.setItem('guestId', guestId);
      }
    }
  };

  // Call this function in the useEffect where you check authentication status
  useEffect(() => {
    const checkAuth = async () => {
      // Existing code...
      
      // If we're a guest, ensure we have a persistent ID
      if (isGuest) {
        ensureGuestId();
      }
    };
    
    checkAuth();
  }, []);

  // Google Login
  const loginWithGoogle = async () => {
    try {
      // Construct the full URL to the Google OAuth endpoint
      const apiBaseUrl = process.env.REACT_APP_API_URL || 'http://localhost:5001';
      const googleAuthUrl = `${apiBaseUrl}/api/auth/google`;
      
      // Redirect to the Google OAuth endpoint
      window.location.href = googleAuthUrl;
      
      return { success: true };
    } catch (err) {
      console.error('Google login error:', err);
      return {
        success: false,
        message: err.response?.data?.message || 'Google login failed'
      };
    }
  };

  // Add this to your AuthProvider component
  useEffect(() => {
    // Check for token in URL (for OAuth redirects)
    const queryParams = new URLSearchParams(window.location.search);
    const tokenFromUrl = queryParams.get('token');
    
    // Clear the URL parameters regardless of whether there's a token
    window.history.replaceState({}, document.title, window.location.pathname);
    
    if (tokenFromUrl) {
      // Save the token and update state
      localStorage.setItem('token', tokenFromUrl);
      setToken(tokenFromUrl);
      setIsAuthenticated(true);
      setIsGuest(false);
      
      // Redirect to home page
      navigate('/');
    }
  }, [navigate]);

  // Add this function to the AuthContext
  const updateUsername = async (newUsername) => {
    try {
      const response = await axios.put(
        '/api/users/update-username',
        { newUsername },
        { headers: { 'x-auth-token': token } }
      );
      
      // Update the user in state immediately
      setUser(prev => ({...prev, username: newUsername}));
      
      return { success: true, message: response.data.message };
    } catch (err) {
      return { 
        success: false, 
        message: err.response?.data?.message || 'Failed to update username' 
      };
    }
  };

  // Add this effect to initialize the socket
  useEffect(() => {
    // Import socket.io-client dynamically to avoid issues
    import('socket.io-client').then(({ io }) => {
      const newSocket = io(process.env.REACT_APP_SOCKET_URL || '');
      
      // Set up socket event handlers
      newSocket.on('connect', () => {
        console.log('Socket connected');
        setSocket(newSocket);
        
        // If we have a token, authenticate the socket
        const token = localStorage.getItem('token');
        if (token) {
          newSocket.emit('authenticate', { token });
        }
      });
      
      newSocket.on('forced_disconnect', (data) => {
        console.log('Forced disconnect:', data.message);
        // Show a confirmation dialog
        const confirmed = window.confirm(data.message + '\nClick OK to continue in this tab.');
        
        if (confirmed) {
          // Tell the server to keep this session active
          newSocket.emit('confirm_session', { confirmed: true });
        } else {
          // User chose to use the other tab, log out from this one
          logout();
        }
      });
      
      return () => {
        newSocket.disconnect();
      };
    });
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isGuest,
        guestId,
        loading,
        isAuthenticated,
        checkIsAuthenticated,
        login,
        register,
        logout,
        playAsGuest,
        exitGuestMode,
        loginWithGoogle,
        fetchUserData,
        updateUsername,
        socket
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}; 