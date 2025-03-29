import io from 'socket.io-client';

export const testSocketConnection = () => {
  const socketUrl = process.env.REACT_APP_API_URL || 'http://localhost:5001';
  
  const socket = io(socketUrl, {
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: 5,
    reconnectionDelay: 1000,
    timeout: 20000
  });
  
  socket.on('connect', () => {
    // Test a simple event
    socket.emit('ping', { time: new Date().toISOString() });
  });
  
  socket.on('connect_error', (error) => {
    console.error('Test socket connection error:');
  });
  
  socket.on('disconnect', (reason) => {
    console.log('Test socket disconnected:');
  });
  
  socket.on('pong', (data) => {
    console.log('Received pong from server:');
  });
  
  // Disconnect after 10 seconds
  setTimeout(() => {
    socket.disconnect();
  }, 10000);
  
  return socket;
}; 