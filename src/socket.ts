import { Server as SocketIOServer, Socket } from 'socket.io';
import { Server as HttpServer } from 'http';
import mongoose from 'mongoose';
import Message from './models/Message';
import Booking from './models/Booking';
import Provider from './models/Provider';
import { AuthUser, verifyJwt } from './middleware/authMiddleware';
import { getAllowedOrigins } from './config/env';

let io: SocketIOServer | null = null;

// Lets controllers push real-time events (e.g. booking status changes).
export const emitToBooking = (bookingId: string, event: string, payload: unknown) => {
  io?.to(String(bookingId)).emit(event, payload);
};

// Pushes an event to every open tab of one user (e.g. a new notification).
export const emitToUser = (userId: string, event: string, payload: unknown) => {
  io?.to(`user:${userId}`).emit(event, payload);
};

// Returns the booking's two participants (as User ids) if `user` is one of them.
const getParticipants = async (bookingId: string, user: AuthUser) => {
  if (!mongoose.isValidObjectId(bookingId)) return null;
  const booking = await Booking.findById(bookingId);
  if (!booking) return null;
  const provider = await Provider.findById(booking.provider);
  const customerUserId = String(booking.customer);
  const providerUserId = provider ? String(provider.user) : '';
  const me = String(user._id);
  if (me !== customerUserId && me !== providerUserId && user.role !== 'admin') return null;
  return { customerUserId, providerUserId };
};

export const setupSocket = (server: HttpServer) => {
  io = new SocketIOServer(server, {
    cors: { origin: getAllowedOrigins(), methods: ['GET', 'POST'] },
  });

  // Every socket must log in with the same JWT the REST API uses:
  // io(API_URL, { auth: { token } })
  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    const user = token ? await verifyJwt(String(token)) : null;
    if (!user || user.suspended) return next(new Error('Unauthorized'));
    (socket.data as any).user = user;
    next();
  });

  io.on('connection', (socket: Socket) => {
    const user: AuthUser = (socket.data as any).user;
    socket.join(`user:${user._id}`);

    // Only the booking's customer and provider may join its room.
    socket.on('join_booking_room', async (bookingId) => {
      if (await getParticipants(String(bookingId), user)) {
        socket.join(String(bookingId));
      } else {
        socket.emit('error_message', 'You are not part of this booking');
      }
    });

    socket.on('send_message', async (data) => {
      try {
        const bookingId = String(data?.bookingId || '');
        const content = String(data?.content || '').trim();
        if (!content || !socket.rooms.has(bookingId)) return;

        const participants = await getParticipants(bookingId, user);
        if (!participants) return;

        // Sender always comes from the token, never from the client.
        const me = String(user._id);
        const receiver =
          me === participants.customerUserId ? participants.providerUserId : participants.customerUserId;

        const message = await Message.create({
          sender: user._id,
          receiver,
          booking: bookingId,
          content: content.slice(0, 2000),
        });
        socket.to(bookingId).emit('receive_message', message);
      } catch (error) {
        console.error('Error saving message:', error);
      }
    });

    // Live location is only relayed inside rooms the socket was allowed to join.
    socket.on('send_location', (data) => {
      const bookingId = String(data?.bookingId || '');
      if (socket.rooms.has(bookingId)) {
        socket.to(bookingId).emit('receive_location', data.location);
      }
    });
  });

  return io;
};
