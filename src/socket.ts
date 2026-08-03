import { Server as SocketIOServer } from 'socket.io';
import { Server as HttpServer } from 'http';
import Message from './models/Message';

export const setupSocket = (server: HttpServer) => {
  const io = new SocketIOServer(server, {
    cors: {
      origin: '*', // For development, allow all. Change in production.
      methods: ['GET', 'POST']
    }
  });

  io.on('connection', (socket) => {
    console.log(`User connected: ${socket.id}`);

    // Join a room based on booking ID
    socket.on('join_booking_room', (bookingId) => {
      socket.join(bookingId);
      console.log(`User with ID: ${socket.id} joined room: ${bookingId}`);
    });

    // Handle sending message
    socket.on('send_message', async (data) => {
      try {
        // Save to database
        const message = await Message.create({
          sender: data.sender,
          receiver: data.receiver,
          booking: data.bookingId,
          content: data.content,
        });

        // Broadcast to the room
        socket.to(data.bookingId).emit('receive_message', message);
      } catch (error) {
        console.error('Error saving message:', error);
      }
    });

    // Handle live location tracking
    socket.on('send_location', (data) => {
      socket.to(data.bookingId).emit('receive_location', data.location);
    });

    socket.on('disconnect', () => {
      console.log(`User disconnected: ${socket.id}`);
    });
  });

  return io;
};
