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
  const login = async (username, password) => {
    try {
      console.log('Attempting login with username:', username);
      
      // Trim the password to remove any accidental whitespace
      const trimmedPassword = password.trim();
      
      const res = await axios.post('/api/auth/login', { 
        username: username.trim(), 
        password: trimmedPassword 
      });
      
      if (res.data && res.data.token) {
        localStorage.setItem('token', res.data.token);
        setToken(res.data.token);
        
        // Clear any guest data
        localStorage.removeItem('isGuest');
        localStorage.removeItem('guestId');
        setIsGuest(false);
        setGuestId(null);
        
        return true;
      } else {
        console.error('Login response missing token:', res.data);
        return false;
      }
    } catch (err) {
      console.error('Login error:', err.response?.data?.message || 'Invalid credentials');
      return false;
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
      
      if (res.data && res.data.token) {
        localStorage.setItem('token', res.data.token);
        setToken(res.data.token);
        
        // Clear any guest data
        localStorage.removeItem('isGuest');
        localStorage.removeItem('guestId');
        setIsGuest(false);
        setGuestId(null);
        
        return true;
      } else {
        console.error('Registration response missing token');
        return false;
      }
    } catch (err) {
      console.error('Register error:', err.response?.data?.message || err.message);
      return false;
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
        exitGuestMode
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}; 