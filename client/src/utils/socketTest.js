import io from 'socket.io-client';

export const testSocketConnection = () => {
  const socketUrl = process.env.REACT_APP_API_URL || 'http://localhost:5001';
  console.log('Testing socket connection to:', socketUrl);
  
  const socket = io(socketUrl, {
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: 5,
    reconnectionDelay: 1000,
    timeout: 20000
  });
  
  socket.on('connect', () => {
    console.log('Test socket connected successfully with ID:', socket.id);
    // Test a simple event
    socket.emit('ping', { time: new Date().toISOString() });
  });
  
  socket.on('connect_error', (error) => {
    console.error('Test socket connection error:', error);
  });
  
  socket.on('disconnect', (reason) => {
    console.log('Test socket disconnected:', reason);
  });
  
  socket.on('pong', (data) => {
    console.log('Received pong from server:', data);
  });
  
  // Disconnect after 10 seconds
  setTimeout(() => {
    console.log('Disconnecting test socket');
    socket.disconnect();
  }, 10000);
  
  return socket;
}; 