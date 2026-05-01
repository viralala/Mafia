/* ===== Mafia Client ===== */
const socket = io();

/* --- State --- */
let state = {
  myId: null, myName: '', myRole: '', roomCode: '', isHost: false,
  players: [], alive: true, voted: false, actionDone: false, teammates: []
};

/* --- DOM Refs --- */
const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);

/* --- Screen Management --- */
function showScreen(id) {
  $$('.screen').forEach(s => s.classList.remove('active'));
  const el = $(`#screen-${id}`);
  if (el) el.classList.add('active');
}

/* --- Toast --- */
function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast show' + (isError ? ' error' : '');
  setTimeout(() => t.className = 'toast', 3000);
}

/* --- Timer --- */
let timerInterval = null;
function startTimerBar(fillId, duration, phase) {
  const fill = $(fillId);
  if (!fill) return;
  fill.className = 'timer-fill ' + phase;
  fill.style.width = '100%';
  const start = Date.now();
  clearInterval(timerInterval);
  timerInterval = setInterval(() => {
    const elapsed = Date.now() - start;
    const pct = Math.max(0, 1 - elapsed / duration) * 100;
    fill.style.width = pct + '%';
    if (pct <= 0) clearInterval(timerInterval);
  }, 100);
}

/* --- Helpers --- */
function getInitials(name) {
  return name.split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2);
}

const roleInfo = {
  mafia: { emoji: '🔪', name: 'Mafia', desc: 'Eliminate the townspeople one by one under the cover of night. Blend in during the day.' },
  doctor: { emoji: '💉', name: 'Doctor', desc: 'Each night, choose someone to protect. If the Mafia targets them, they survive!' },
  detective: { emoji: '🔍', name: 'Detective', desc: 'Each night, investigate one player to discover if they are Mafia.' },
  villager: { emoji: '🏘️', name: 'Villager', desc: 'Work with the town to find and vote out the Mafia before it\'s too late!' }
};

/* ============================================
   WELCOME SCREEN
   ============================================ */
$('#btn-create').onclick = () => {
  const name = $('#player-name').value.trim();
  if (!name) return toast('Enter your name!', true);
  socket.emit('create-room', { playerName: name }, (res) => {
    if (res.error) return toast(res.error, true);
    state.myId = socket.id;
    state.myName = name;
    state.roomCode = res.code;
    state.isHost = true;
    state.players = res.players;
    enterLobby();
  });
};

$('#btn-join').onclick = () => {
  const name = $('#player-name').value.trim();
  const code = $('#room-code').value.trim().toUpperCase();
  if (!name) return toast('Enter your name!', true);
  if (!code || code.length < 4) return toast('Enter a valid room code!', true);
  socket.emit('join-room', { roomCode: code, playerName: name }, (res) => {
    if (res.error) return toast(res.error, true);
    state.myId = socket.id;
    state.myName = name;
    state.roomCode = res.code;
    state.isHost = (res.host === socket.id);
    state.players = res.players;
    enterLobby();
  });
};

// Enter on inputs
$('#player-name').addEventListener('keydown', e => { if (e.key === 'Enter') $('#btn-create').click(); });
$('#room-code').addEventListener('keydown', e => { if (e.key === 'Enter') $('#btn-join').click(); });

/* ============================================
   LOBBY
   ============================================ */
function enterLobby() {
  showScreen('lobby');
  $('#lobby-code').textContent = state.roomCode;
  renderLobbyPlayers();
  updateStartButton();
}

function renderLobbyPlayers() {
  const grid = $('#lobby-players');
  grid.innerHTML = state.players.map(p => `
    <div class="player-card ${p.id === state.players[0]?.id || state.isHost && p.id === state.myId ? '' : ''}">
      <div class="avatar">${getInitials(p.name)}</div>
      <div class="pname">${p.name}</div>
    </div>
  `).join('');
}

function updateStartButton() {
  const btn = $('#btn-start');
  if (state.isHost) {
    btn.style.display = 'block';
    btn.disabled = state.players.length < 4;
    $('#lobby-status').textContent = state.players.length < 4
      ? `Need ${4 - state.players.length} more player(s) to start`
      : `${state.players.length} players ready!`;
  } else {
    btn.style.display = 'none';
    $('#lobby-status').textContent = `${state.players.length} player(s) in room — waiting for host...`;
  }
}

$('#btn-start').onclick = () => {
  socket.emit('start-game', { roomCode: state.roomCode });
};

$('#btn-copy').onclick = () => {
  navigator.clipboard.writeText(state.roomCode).then(() => toast('Code copied!')).catch(() => toast('Copy failed', true));
};

socket.on('player-joined', ({ player, players }) => {
  state.players = players;
  renderLobbyPlayers();
  updateStartButton();
  toast(`${player.name} joined!`);
});

socket.on('player-left', ({ players, host }) => {
  state.players = players;
  state.isHost = (host === socket.id);
  renderLobbyPlayers();
  updateStartButton();
});

/* ============================================
   GAME STARTED — ROLE REVEAL
   ============================================ */
socket.on('game-started', ({ role, players, teammates }) => {
  state.myRole = role;
  state.players = players;
  state.teammates = teammates;
  state.alive = true;
  state.voted = false;
  state.actionDone = false;
  showRoleReveal(role, teammates);
});

function showRoleReveal(role, teammates) {
  showScreen('role');
  const info = roleInfo[role];
  const card = $('#role-card');
  card.className = 'role-card glass-card ' + role;
  $('#role-emoji').textContent = info.emoji;
  $('#role-name').textContent = info.name;
  $('#role-desc').textContent = info.desc;

  if (role === 'mafia' && teammates.length > 0) {
    $('#teammates-info').style.display = 'block';
    $('#teammates-list').innerHTML = teammates.map(t => `<span>${t.name}</span>`).join(', ');
  } else {
    $('#teammates-info').style.display = 'none';
  }

  let sec = 8;
  $('#role-timer-val').textContent = sec;
  const iv = setInterval(() => {
    sec--;
    $('#role-timer-val').textContent = sec;
    if (sec <= 0) clearInterval(iv);
  }, 1000);
}

/* ============================================
   NIGHT PHASE
   ============================================ */
socket.on('night-phase', ({ round, role, alive, targets, teammates }) => {
  state.alive = alive;
  state.actionDone = false;
  showScreen('night');
  $('#night-round').textContent = round;
  const content = $('#night-content');

  if (!alive) {
    content.innerHTML = `<div class="night-message"><div class="icon">☠️</div><h3>You are dead</h3><p>Watch the game unfold...</p></div>`;
    return;
  }

  if (role === 'mafia') {
    content.innerHTML = `
      <div class="night-message"><div class="icon">🔪</div><h3>Choose your target</h3><p>Select a player to eliminate tonight.</p></div>
      <div class="target-grid">${targets.map(t => `<div class="target-btn" data-id="${t.id}"><div class="t-avatar">${getInitials(t.name)}</div>${t.name}</div>`).join('')}</div>
      <div class="action-status" id="night-status"></div>
      ${teammates.length > 0 ? buildMafiaChat() : ''}
    `;
    bindTargets('night');
  } else if (role === 'doctor') {
    content.innerHTML = `
      <div class="night-message"><div class="icon">💉</div><h3>Protect someone</h3><p>Choose a player to save tonight.</p></div>
      <div class="target-grid">${targets.map(t => `<div class="target-btn" data-id="${t.id}"><div class="t-avatar">${getInitials(t.name)}</div>${t.name}</div>`).join('')}</div>
      <div class="action-status" id="night-status"></div>
    `;
    bindTargets('night');
  } else if (role === 'detective') {
    content.innerHTML = `
      <div class="night-message"><div class="icon">🔍</div><h3>Investigate someone</h3><p>Choose a player to check their allegiance.</p></div>
      <div class="target-grid">${targets.map(t => `<div class="target-btn" data-id="${t.id}"><div class="t-avatar">${getInitials(t.name)}</div>${t.name}</div>`).join('')}</div>
      <div class="action-status" id="night-status"></div>
    `;
    bindTargets('night');
  } else {
    content.innerHTML = `<div class="night-message"><div class="icon">😴</div><h3>Night falls...</h3><p>Close your eyes. The town sleeps while evil lurks.</p></div>`;
  }
});

function buildMafiaChat() {
  return `
    <div class="chat-area" style="height:150px;margin-top:12px">
      <div class="chat-messages" id="mafia-chat-messages"></div>
      <div class="chat-input-row">
        <input type="text" id="mafia-chat-input" placeholder="Talk to your mafia..." maxlength="150" autocomplete="off" />
        <button class="btn btn-small" id="mafia-chat-send">Send</button>
      </div>
    </div>
  `;
}

function bindTargets(phase) {
  document.querySelectorAll('.target-btn').forEach(btn => {
    btn.onclick = () => {
      if (state.actionDone) return;
      document.querySelectorAll('.target-btn').forEach(b => b.classList.remove('selected'));
      btn.classList.add('selected');
      state.actionDone = true;
      socket.emit('night-action', { roomCode: state.roomCode, targetId: btn.dataset.id });
    };
  });
}

// Bind mafia chat (delegated since it's dynamic)
document.addEventListener('click', (e) => {
  if (e.target.id === 'mafia-chat-send') {
    const inp = $('#mafia-chat-input');
    if (inp && inp.value.trim()) {
      socket.emit('chat-message', { roomCode: state.roomCode, message: inp.value.trim() });
      inp.value = '';
    }
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && document.activeElement?.id === 'mafia-chat-input') {
    const inp = $('#mafia-chat-input');
    if (inp && inp.value.trim()) {
      socket.emit('chat-message', { roomCode: state.roomCode, message: inp.value.trim() });
      inp.value = '';
    }
  }
});

socket.on('action-confirmed', ({ role }) => {
  const s = $('#night-status');
  if (s) s.textContent = '✓ Action submitted — waiting for others...';
});

socket.on('detective-result', ({ targetName, isMafia }) => {
  const s = $('#night-status');
  if (s) {
    s.innerHTML = isMafia
      ? `🚨 <strong>${targetName}</strong> is <span style="color:var(--primary);font-weight:700">MAFIA!</span>`
      : `✅ <strong>${targetName}</strong> is <span style="color:var(--teal);font-weight:700">NOT Mafia</span>`;
  }
});

socket.on('mafia-vote-update', ({ voterName, targetId }) => {
  toast(`${voterName} selected a target`);
});

/* ============================================
   DAY PHASE
   ============================================ */
socket.on('day-phase', ({ round, killed, saved, players }) => {
  state.players = players;
  showScreen('day');
  $('#day-round').textContent = round;
  const ann = $('#day-announcement');

  if (killed && !saved) {
    ann.className = 'announcement glass-card';
    ann.innerHTML = `<div class="ann-icon">💀</div><div class="ann-text"><span class="victim">${killed.name}</span> was found dead this morning...</div>`;
  } else if (saved) {
    ann.className = 'announcement glass-card saved';
    ann.innerHTML = `<div class="ann-icon">🛡️</div><div class="ann-text">The doctor saved someone! <span class="victim">No one died</span> last night.</div>`;
  } else {
    ann.className = 'announcement glass-card';
    ann.innerHTML = `<div class="ann-icon">☀️</div><div class="ann-text">A peaceful night. <span class="victim">No one died.</span></div>`;
  }

  $('#chat-messages').innerHTML = '<div class="chat-msg system">Day discussion has begun. Find the Mafia!</div>';

  if (!state.alive) {
    $('#chat-input').disabled = true;
    $('#chat-input').placeholder = 'You are dead...';
    $('#btn-send').disabled = true;
  } else {
    $('#chat-input').disabled = false;
    $('#chat-input').placeholder = 'Discuss with the town...';
    $('#btn-send').disabled = false;
  }
});

$('#btn-send').onclick = () => sendDayChat();
$('#chat-input').addEventListener('keydown', e => { if (e.key === 'Enter') sendDayChat(); });

function sendDayChat() {
  const inp = $('#chat-input');
  if (!inp.value.trim() || !state.alive) return;
  socket.emit('chat-message', { roomCode: state.roomCode, message: inp.value.trim() });
  inp.value = '';
}

socket.on('chat-message', ({ sender, message, type }) => {
  const container = type === 'mafia' ? $('#mafia-chat-messages') : $('#chat-messages');
  if (!container) return;
  const div = document.createElement('div');
  div.className = 'chat-msg ' + type;
  div.innerHTML = `<span class="sender">${sender}:</span> ${escapeHtml(message)}`;
  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
});

function escapeHtml(str) {
  const d = document.createElement('div');
  d.textContent = str;
  return d.innerHTML;
}

/* ============================================
   VOTING PHASE
   ============================================ */
socket.on('voting-phase', ({ targets }) => {
  state.voted = false;
  showScreen('voting');
  const grid = $('#vote-targets');
  grid.innerHTML = targets.map(t => `
    <div class="vote-card" data-id="${t.id}">
      <div class="v-avatar">${getInitials(t.name)}</div>
      <div class="v-name">${t.name}</div>
      <div class="v-count"></div>
    </div>
  `).join('');

  $('#vote-status').textContent = state.alive ? 'Tap a player to vote for elimination' : 'You are dead — watching the vote...';

  if (state.alive) {
    grid.querySelectorAll('.vote-card').forEach(card => {
      card.onclick = () => {
        if (state.voted) return;
        state.voted = true;
        grid.querySelectorAll('.vote-card').forEach(c => c.classList.remove('voted'));
        card.classList.add('voted');
        socket.emit('day-vote', { roomCode: state.roomCode, targetId: card.dataset.id });
      };
    });
  }
});

socket.on('vote-update', ({ voteCounts, totalVoters, votesIn }) => {
  $('#vote-status').textContent = `Votes: ${votesIn} / ${totalVoters}`;
  document.querySelectorAll('.vote-card').forEach(card => {
    const cnt = voteCounts[card.dataset.id] || 0;
    card.querySelector('.v-count').textContent = cnt > 0 ? `${cnt} vote${cnt > 1 ? 's' : ''}` : '';
  });
});

/* ============================================
   VOTE RESULT
   ============================================ */
socket.on('vote-result', ({ eliminated, tie, players }) => {
  state.players = players;
  showScreen('vote-result');
  const content = $('#vote-result-content');

  if (eliminated) {
    const info = roleInfo[eliminated.role];
    content.innerHTML = `
      <div class="result-icon">⚰️</div>
      <h2>${eliminated.name} has been eliminated!</h2>
      <p class="result-role">They were a <span style="color:${eliminated.role === 'mafia' ? 'var(--primary)' : 'var(--gold)'}">${info.name}</span></p>
    `;
    if (eliminated.id === state.myId) {
      state.alive = false;
    }
  } else {
    content.innerHTML = `
      <div class="result-icon">🤝</div>
      <h2>${tie ? 'It\'s a tie!' : 'No one was voted out'}</h2>
      <p class="result-role">The town couldn't reach a decision...</p>
    `;
  }
});

/* ============================================
   GAME OVER
   ============================================ */
socket.on('game-over', ({ winner, allRoles, killed, eliminated, saved }) => {
  showScreen('gameover');
  const banner = $('#gameover-banner');
  banner.className = 'gameover-banner ' + (winner === 'town' ? 'town-win' : 'mafia-win');
  $('#gameover-emoji').textContent = winner === 'town' ? '🎉' : '🔪';
  $('#gameover-title').textContent = winner === 'town' ? 'Town Wins!' : 'Mafia Wins!';
  $('#gameover-subtitle').textContent = winner === 'town'
    ? 'The town successfully eliminated all the Mafia!'
    : 'The Mafia has taken over the town...';

  const grid = $('#roles-reveal');
  grid.innerHTML = allRoles.map(p => {
    const info = roleInfo[p.role];
    return `
      <div class="reveal-card ${p.alive ? '' : 'dead'}">
        <div style="font-size:1.8rem;margin-bottom:6px">${info.emoji}</div>
        <div class="r-name">${p.name}</div>
        <div class="r-role ${p.role}">${info.name}</div>
      </div>
    `;
  }).join('');
});

$('#btn-newgame').onclick = () => {
  state = { myId: null, myName: '', myRole: '', roomCode: '', isHost: false, players: [], alive: true, voted: false, actionDone: false, teammates: [] };
  showScreen('welcome');
  $('#player-name').value = '';
  $('#room-code').value = '';
};

/* ============================================
   TIMER EVENTS
   ============================================ */
socket.on('timer-start', ({ duration, phase }) => {
  if (phase === 'night') startTimerBar('#night-timer-fill', duration, 'night');
  else if (phase === 'discussion') startTimerBar('#day-timer-fill', duration, 'discussion');
  else if (phase === 'voting') startTimerBar('#vote-timer-fill', duration, 'voting');
});

/* ============================================
   ERROR HANDLING
   ============================================ */
socket.on('error-msg', ({ message }) => toast(message, true));
socket.on('connect', () => { state.myId = socket.id; });
socket.on('disconnect', () => toast('Disconnected from server!', true));
socket.on('player-disconnected', ({ name }) => toast(`${name} disconnected`, true));
