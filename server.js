const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const GameManager = require('./game/GameManager');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, 'public')));

const gm = new GameManager(io);

io.on('connection', (socket) => {
  console.log(`Connected: ${socket.id}`);

  socket.on('create-room', ({ playerName }, cb) => {
    const result = gm.createRoom(socket, playerName);
    cb(result);
  });

  socket.on('join-room', ({ roomCode, playerName }, cb) => {
    const result = gm.joinRoom(socket, roomCode, playerName);
    if (result.error) return cb(result);
    io.to(roomCode.toUpperCase()).emit('player-joined', {
      player: result.player,
      players: result.players
    });
    cb(result);
  });

  socket.on('start-game', ({ roomCode }) => {
    gm.startGame(roomCode, socket);
  });

  socket.on('night-action', ({ roomCode, targetId }) => {
    gm.handleNightAction(roomCode, socket.id, targetId);
  });

  socket.on('day-vote', ({ roomCode, targetId }) => {
    gm.handleDayVote(roomCode, socket.id, targetId);
  });

  socket.on('chat-message', ({ roomCode, message }) => {
    gm.handleChat(roomCode, socket.id, message);
  });

  socket.on('disconnect', () => {
    gm.handleDisconnect(socket.id);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🎭 Mafia server running on http://localhost:${PORT}`);
});
