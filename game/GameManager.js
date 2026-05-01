class GameManager {
  constructor(io) {
    this.io = io;
    this.rooms = new Map();
    this.playerRooms = new Map();
  }

  generateCode() {
    const c = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 5; i++) code += c[Math.floor(Math.random() * c.length)];
    return this.rooms.has(code) ? this.generateCode() : code;
  }

  createRoom(socket, playerName) {
    const code = this.generateCode();
    const player = { id: socket.id, name: playerName, role: null, alive: true };
    const room = {
      code, host: socket.id,
      players: new Map([[socket.id, player]]),
      phase: 'lobby', round: 0,
      nightActions: { mafia: new Map(), doctor: null, detective: null },
      dayVotes: new Map(), timer: null,
      history: [], winner: null,
      settings: { nightTime: 30000, discussionTime: 60000, votingTime: 45000, revealTime: 8000 }
    };
    this.rooms.set(code, room);
    this.playerRooms.set(socket.id, code);
    socket.join(code);
    return { code, player, players: [{ id: player.id, name: player.name, alive: true }] };
  }

  joinRoom(socket, roomCode, playerName) {
    const code = roomCode.toUpperCase();
    const room = this.rooms.get(code);
    if (!room) return { error: 'Room not found!' };
    if (room.phase !== 'lobby') return { error: 'Game already in progress!' };
    if (room.players.size >= 12) return { error: 'Room is full! (max 12)' };
    for (const [, p] of room.players) {
      if (p.name.toLowerCase() === playerName.toLowerCase()) return { error: 'Name taken!' };
    }
    const player = { id: socket.id, name: playerName, role: null, alive: true };
    room.players.set(socket.id, player);
    this.playerRooms.set(socket.id, code);
    socket.join(code);
    return { code, player, players: this.publicPlayers(room), host: room.host };
  }

  publicPlayers(room) {
    return Array.from(room.players.values()).map(p => ({ id: p.id, name: p.name, alive: p.alive }));
  }

  alivePlayers(room) {
    return Array.from(room.players.values()).filter(p => p.alive);
  }

  assignRoles(room) {
    const ids = Array.from(room.players.keys());
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    const n = ids.length;
    const mafiaCount = n <= 5 ? 1 : n <= 8 ? 2 : 3;
    let idx = 0;
    for (let i = 0; i < mafiaCount; i++) room.players.get(ids[idx++]).role = 'mafia';
    room.players.get(ids[idx++]).role = 'doctor';
    if (n >= 5) room.players.get(ids[idx++]).role = 'detective';
    while (idx < n) room.players.get(ids[idx++]).role = 'villager';
  }

  startGame(roomCode, socket) {
    const room = this.rooms.get(roomCode);
    if (!room || room.host !== socket.id) return;
    if (room.players.size < 4) {
      socket.emit('error-msg', { message: 'Need at least 4 players!' });
      return;
    }
    this.assignRoles(room);
    room.phase = 'role_reveal';
    room.round = 1;
    for (const [sid, player] of room.players) {
      const teammates = player.role === 'mafia'
        ? Array.from(room.players.values()).filter(p => p.role === 'mafia' && p.id !== sid).map(p => ({ id: p.id, name: p.name }))
        : [];
      this.io.to(sid).emit('game-started', { role: player.role, players: this.publicPlayers(room), teammates });
    }
    room.timer = setTimeout(() => this.startNight(room), room.settings.revealTime);
  }

  startNight(room) {
    room.phase = 'night';
    room.nightActions = { mafia: new Map(), doctor: null, detective: null };
    const alive = this.alivePlayers(room);
    for (const [sid, player] of room.players) {
      let targets = [];
      if (player.alive) {
        if (player.role === 'mafia') targets = alive.filter(p => p.role !== 'mafia').map(p => ({ id: p.id, name: p.name }));
        else if (player.role === 'doctor') targets = alive.map(p => ({ id: p.id, name: p.name }));
        else if (player.role === 'detective') targets = alive.filter(p => p.id !== sid).map(p => ({ id: p.id, name: p.name }));
      }
      const teammates = player.role === 'mafia'
        ? Array.from(room.players.values()).filter(p => p.role === 'mafia' && p.alive && p.id !== sid).map(p => ({ id: p.id, name: p.name }))
        : [];
      this.io.to(sid).emit('night-phase', { round: room.round, role: player.role, alive: player.alive, targets, teammates });
    }
    this.io.to(room.code).emit('timer-start', { duration: room.settings.nightTime, phase: 'night' });
    room.timer = setTimeout(() => this.resolveNight(room), room.settings.nightTime);
  }

  handleNightAction(roomCode, socketId, targetId) {
    const room = this.rooms.get(roomCode);
    if (!room || room.phase !== 'night') return;
    const player = room.players.get(socketId);
    if (!player || !player.alive) return;

    if (player.role === 'mafia') {
      room.nightActions.mafia.set(socketId, targetId);
      const aliveMafia = this.alivePlayers(room).filter(p => p.role === 'mafia');
      for (const m of aliveMafia) {
        if (m.id !== socketId) {
          this.io.to(m.id).emit('mafia-vote-update', { voterName: player.name, targetId });
        }
      }
      this.io.to(socketId).emit('action-confirmed', { role: 'mafia' });
    } else if (player.role === 'doctor') {
      room.nightActions.doctor = targetId;
      this.io.to(socketId).emit('action-confirmed', { role: 'doctor' });
    } else if (player.role === 'detective') {
      room.nightActions.detective = targetId;
      const target = room.players.get(targetId);
      this.io.to(socketId).emit('detective-result', { targetName: target.name, isMafia: target.role === 'mafia' });
    }
    this.checkNightComplete(room);
  }

  checkNightComplete(room) {
    const aliveMafia = this.alivePlayers(room).filter(p => p.role === 'mafia');
    const aliveDoctor = this.alivePlayers(room).find(p => p.role === 'doctor');
    const aliveDetective = this.alivePlayers(room).find(p => p.role === 'detective');
    const mafiaReady = room.nightActions.mafia.size >= aliveMafia.length;
    const doctorReady = !aliveDoctor || room.nightActions.doctor !== null;
    const detectiveReady = !aliveDetective || room.nightActions.detective !== null;
    if (mafiaReady && doctorReady && detectiveReady) {
      clearTimeout(room.timer);
      setTimeout(() => this.resolveNight(room), 1500);
    }
  }

  resolveNight(room) {
    if (room.phase !== 'night') return;
    // Determine mafia target by majority
    const votes = {};
    for (const [, targetId] of room.nightActions.mafia) {
      votes[targetId] = (votes[targetId] || 0) + 1;
    }
    let mafiaTarget = null, maxVotes = 0;
    for (const [tid, count] of Object.entries(votes)) {
      if (count > maxVotes) { maxVotes = count; mafiaTarget = tid; }
    }
    // If no votes, pick random non-mafia alive player
    if (!mafiaTarget) {
      const targets = this.alivePlayers(room).filter(p => p.role !== 'mafia');
      if (targets.length > 0) mafiaTarget = targets[Math.floor(Math.random() * targets.length)].id;
    }

    const saved = mafiaTarget && room.nightActions.doctor === mafiaTarget;
    let killed = null;
    if (mafiaTarget && !saved) {
      const victim = room.players.get(mafiaTarget);
      if (victim) { victim.alive = false; killed = { id: victim.id, name: victim.name, role: victim.role }; }
    }
    room.history.push({ round: room.round, type: 'night', killed, saved });

    // Check win
    const winner = this.checkWin(room);
    if (winner) {
      this.endGame(room, winner, killed, saved);
      return;
    }
    this.startDay(room, killed, saved);
  }

  startDay(room, killed, saved) {
    room.phase = 'day';
    room.dayVotes = new Map();
    this.io.to(room.code).emit('day-phase', {
      round: room.round,
      killed: killed ? { id: killed.id, name: killed.name } : null,
      saved,
      players: this.publicPlayers(room)
    });
    this.io.to(room.code).emit('timer-start', { duration: room.settings.discussionTime, phase: 'discussion' });
    room.timer = setTimeout(() => this.startVoting(room), room.settings.discussionTime);
  }

  startVoting(room) {
    room.phase = 'voting';
    room.dayVotes = new Map();
    const targets = this.alivePlayers(room).map(p => ({ id: p.id, name: p.name }));
    this.io.to(room.code).emit('voting-phase', { targets });
    this.io.to(room.code).emit('timer-start', { duration: room.settings.votingTime, phase: 'voting' });
    room.timer = setTimeout(() => this.resolveVoting(room), room.settings.votingTime);
  }

  handleDayVote(roomCode, socketId, targetId) {
    const room = this.rooms.get(roomCode);
    if (!room || room.phase !== 'voting') return;
    const player = room.players.get(socketId);
    if (!player || !player.alive) return;
    room.dayVotes.set(socketId, targetId);
    // Broadcast vote count (not who voted for whom)
    const voteCounts = {};
    for (const [, tid] of room.dayVotes) voteCounts[tid] = (voteCounts[tid] || 0) + 1;
    this.io.to(room.code).emit('vote-update', { voteCounts, totalVoters: this.alivePlayers(room).length, votesIn: room.dayVotes.size });
    if (room.dayVotes.size >= this.alivePlayers(room).length) {
      clearTimeout(room.timer);
      setTimeout(() => this.resolveVoting(room), 1500);
    }
  }

  resolveVoting(room) {
    if (room.phase !== 'voting') return;
    const votes = {};
    for (const [, tid] of room.dayVotes) votes[tid] = (votes[tid] || 0) + 1;
    let maxVotes = 0, eliminated = null, tie = false;
    for (const [tid, count] of Object.entries(votes)) {
      if (count > maxVotes) { maxVotes = count; eliminated = tid; tie = false; }
      else if (count === maxVotes) tie = true;
    }
    let result = null;
    if (eliminated && !tie && maxVotes > 0) {
      const victim = room.players.get(eliminated);
      if (victim) { victim.alive = false; result = { id: victim.id, name: victim.name, role: victim.role }; }
    }
    room.history.push({ round: room.round, type: 'vote', eliminated: result, tie });

    const winner = this.checkWin(room);
    if (winner) {
      this.endGame(room, winner, null, false, result);
      return;
    }
    this.io.to(room.code).emit('vote-result', {
      eliminated: result ? { id: result.id, name: result.name, role: result.role } : null,
      tie, players: this.publicPlayers(room)
    });
    room.round++;
    room.timer = setTimeout(() => this.startNight(room), 5000);
  }

  checkWin(room) {
    const alive = this.alivePlayers(room);
    const mafiaAlive = alive.filter(p => p.role === 'mafia').length;
    const townAlive = alive.filter(p => p.role !== 'mafia').length;
    if (mafiaAlive === 0) return 'town';
    if (mafiaAlive >= townAlive) return 'mafia';
    return null;
  }

  endGame(room, winner, killed, saved, eliminated) {
    room.phase = 'game_over';
    room.winner = winner;
    clearTimeout(room.timer);
    const allRoles = Array.from(room.players.values()).map(p => ({ id: p.id, name: p.name, role: p.role, alive: p.alive }));
    this.io.to(room.code).emit('game-over', {
      winner, allRoles, history: room.history,
      killed: killed ? { id: killed.id, name: killed.name } : null,
      eliminated: eliminated ? { id: eliminated.id, name: eliminated.name, role: eliminated.role } : null,
      saved
    });
  }

  handleChat(roomCode, socketId, message) {
    const room = this.rooms.get(roomCode);
    if (!room) return;
    const player = room.players.get(socketId);
    if (!player) return;
    if (room.phase === 'night' && player.role === 'mafia' && player.alive) {
      const aliveMafia = this.alivePlayers(room).filter(p => p.role === 'mafia');
      for (const m of aliveMafia) {
        this.io.to(m.id).emit('chat-message', { sender: player.name, message, type: 'mafia' });
      }
    } else if ((room.phase === 'day' || room.phase === 'voting') && player.alive) {
      this.io.to(room.code).emit('chat-message', { sender: player.name, message, type: 'public' });
    }
  }

  handleDisconnect(socketId) {
    const roomCode = this.playerRooms.get(socketId);
    if (!roomCode) return;
    const room = this.rooms.get(roomCode);
    if (!room) return;
    this.playerRooms.delete(socketId);
    if (room.phase === 'lobby') {
      room.players.delete(socketId);
      if (room.players.size === 0) {
        clearTimeout(room.timer);
        this.rooms.delete(roomCode);
        return;
      }
      if (room.host === socketId) room.host = room.players.keys().next().value;
      this.io.to(roomCode).emit('player-left', { players: this.publicPlayers(room), host: room.host });
    } else {
      const player = room.players.get(socketId);
      if (player) {
        this.io.to(roomCode).emit('player-disconnected', { name: player.name, id: socketId });
        // If game is active, treat disconnect as dead after timeout
        // For now, mark them and the game continues
      }
    }
  }
}

module.exports = GameManager;
