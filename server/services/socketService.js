// Real-time multiplayer protocol. See DEV.md section 5 for the full event reference.
//
// Rules this file enforces:
// - Clients only ever receive the 16 words of a puzzle. A category's name and words are sent to a player
//   when that player solves it (connection_correct); opponents only learn its difficulty level.
//   The full solution is sent once, in game_completed.
// - Every mutation of a room runs through runExclusive(roomId), so ready toggles, countdowns,
//   submissions, leaves and forfeits never interleave (no lost updates, no duplicate countdowns).
// - Lives are enforced here: a wrong guess costs one life, 0 lives means out, and an out or finished
//   player cannot score.
// - Guest ids are secrets. Players are identified to each other by playerId (the player subdocument id).
const crypto = require('crypto');
const mongoose = require('mongoose');
const { verifyUserToken } = require('../utils/authToken');
const Game = require('../models/Game');
const User = require('../models/User');
const ratingService = require('./ratingService');
const { runExclusive } = require('../utils/serialQueue');
const { generateConnectionsGame, validateConnection, groupWords, categoryOfWord, levelOf } = require('../utils/gameGenerator');
const { guestName, validGuestId, cleanRoomId, cleanWords, sameSet } = require('../utils/identity');
const { isBotKey } = require('../utils/botKey');

// Four letters (no I or O), matching the Home page copy. 331,776 codes; every code is checked
// against existing rooms before use, and finished rooms are deleted after two hours.
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const ROOM_CODE_LENGTH = 4;
const generateRoomId = () => {
  let id = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) id += ROOM_ALPHABET[crypto.randomInt(ROOM_ALPHABET.length)];
  return id;
};

const intEnv = (name, def) => {
  const n = parseInt(process.env[name], 10);
  return Number.isFinite(n) && n >= 0 ? n : def;
};

const ACTIVE_STATUSES = ['waiting', 'starting', 'playing'];

const formatTime = (seconds) => {
  const minutes = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const tenths = Math.floor((seconds % 1) * 10);
  return `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
};

const idString = (v) => (v && typeof v === 'object' && v._id ? v._id : v).toString();

module.exports = (io) => {
  // Disconnected players keep their seat this long before they are removed (lobby) or forfeit (in game).
  const GRACE_MS = intEnv('DISCONNECT_GRACE_MS', 30000);
  const COUNTDOWN_STEP_MS = intEnv('COUNTDOWN_STEP_MS', 1000);
  const RATE_WINDOW_MS = 10000;
  const RATE_MAX_EVENTS = 80;

  const countdowns = new Map();   // roomId -> { token, timers }
  const presence = new Map();     // `${roomId}|${playerKey}` -> Set<socketId>
  const graceTimers = new Map();  // `${roomId}|${playerKey}` -> Timeout
  const spectators = new Map();   // roomId -> Set<socketId> of people watching (not playing)

  // ---------- identity ----------
  const socketKey = (socket) => (socket.data.isGuest ? `g:${socket.data.userId}` : `u:${socket.data.userId}`);
  const playerKey = (p) => (p.userId ? `u:${idString(p.userId)}` : `g:${p.guestId}`);
  const findPlayer = (game, key) => game.players.find((p) => playerKey(p) === key);
  const memberQuery = (socket) => (socket.data.isGuest
    ? { 'players.guestId': socket.data.userId }
    : { 'players.userId': socket.data.userId });

  const presenceKey = (roomId, key) => `${roomId}|${key}`;
  const isConnected = (roomId, key) => {
    const set = presence.get(presenceKey(roomId, key));
    return !!(set && set.size);
  };

  // ---------- views (what clients are allowed to see) ----------
  const foundLevels = (game, p) => (p.found || []).map((ci) => levelOf(game.puzzle, ci));

  const playerView = (game, p) => ({
    playerId: p._id.toString(),
    username: p.username,
    isGuest: !p.userId,
    rating: p.userId && typeof p.rating === 'number' ? p.rating : null,
    isHost: !!p.isHost,
    status: p.status,
    connected: isConnected(game.roomId, playerKey(p)),
    lives: typeof p.lives === 'number' ? p.lives : 4,
    foundCount: (p.found || []).length,
    foundLevels: foundLevels(game, p),
    timeTaken: typeof p.timeTaken === 'number' ? p.timeTaken : null,
    forfeited: !!p.forfeited,
  });

  const gameView = (game) => ({
    roomId: game.roomId,
    status: game.status,
    isPrivate: !!game.isPrivate,
    isRated: !!game.isRated,
    guestOnly: !!game.guestOnly,
    maxPlayers: game.maxPlayers || 4,
    watchers: spectators.has(game.roomId) ? spectators.get(game.roomId).size : 0,
    startedAt: game.startedAt || null,
    completedAt: game.completedAt || null,
    players: game.players.map((p) => playerView(game, p)),
  });

  const hasPuzzle = (game) => (game.status === 'playing' || game.status === 'completed')
    && game.puzzle && Array.isArray(game.puzzle.words) && game.puzzle.words.length === 16;

  const foundGroupsOf = (game, p) => (p.found || []).map((ci) => ({
    categoryIndex: ci,
    level: levelOf(game.puzzle, ci),
    categoryName: game.puzzle.categories[ci],
    words: groupWords(game.puzzle, ci),
  }));

  // A player who ran out of lives in an unrated race sees the groups they missed right away. Rated races
  // wait for the end, so nobody can lose on purpose and pass the answers to someone still racing.
  const answersFor = (game, p) => {
    if (game.isRated || !p || p.status !== 'out' || !hasPuzzle(game)) return [];
    return game.puzzle.categories.map((_, ci) => ci).filter((ci) => !(p.found || []).includes(ci))
      .map((ci) => ({
        categoryIndex: ci,
        level: levelOf(game.puzzle, ci),
        categoryName: game.puzzle.categories[ci],
        words: groupWords(game.puzzle, ci),
        revealed: true,
      }))
      .sort((a, b) => a.level - b.level);
  };

  const rankPlayers = (game) => {
    const lastProgress = (p) => {
      const correct = (p.submissions || []).filter((s) => s.result === 'correct');
      return correct.length ? new Date(correct[correct.length - 1].time).getTime() : Infinity;
    };
    const mistakes = (p) => (p.submissions || []).filter((s) => s.result === 'incorrect').length;
    return [...game.players].sort((a, b) => {
      const aDone = a.status === 'completed' ? 0 : 1;
      const bDone = b.status === 'completed' ? 0 : 1;
      if (aDone !== bDone) return aDone - bDone;
      if (!aDone) return (a.timeTaken ?? Infinity) - (b.timeTaken ?? Infinity);
      const af = (a.found || []).length;
      const bf = (b.found || []).length;
      if (af !== bf) return bf - af;
      if (!!a.forfeited !== !!b.forfeited) return a.forfeited ? 1 : -1;
      const am = mistakes(a);
      const bm = mistakes(b);
      if (am !== bm) return am - bm;
      return lastProgress(a) - lastProgress(b);
    });
  };

  // The one game_completed payload. Safe to send because the game is over.
  const buildResults = (game) => {
    const puzzle = game.puzzle;
    const solution = puzzle.categories.map((name, ci) => ({
      categoryIndex: ci,
      level: levelOf(puzzle, ci),
      name,
      words: groupWords(puzzle, ci),
    })).sort((a, b) => a.level - b.level);
    return {
      roomId: game.roomId,
      isRated: !!game.isRated,
      startedAt: game.startedAt || null,
      completedAt: game.completedAt || null,
      solution,
      players: rankPlayers(game).map((p, i) => ({
        ...playerView(game, p),
        place: i + 1,
        mistakes: (p.submissions || []).filter((s) => s.result === 'incorrect').length,
        ratingChange: typeof p.ratingChange === 'number' ? p.ratingChange : null,
        newRating: typeof p.newRating === 'number' ? p.newRating : null,
        submissions: (p.submissions || []).map((s) => ({
          words: s.words,
          levels: s.words.map((w) => {
            const ci = categoryOfWord(puzzle, w);
            return ci === -1 ? null : levelOf(puzzle, ci);
          }),
          result: s.result,
          level: typeof s.level === 'number' ? s.level : null,
          oneAway: !!s.oneAway,
          elapsedSeconds: typeof s.elapsedSeconds === 'number' ? s.elapsedSeconds : null,
        })),
      })),
    };
  };

  // Full state for one player: used by room_created, room_joined, game_state.
  const stateFor = (game, p) => ({
    roomId: game.roomId,
    you: p ? p._id.toString() : null,
    serverNow: Date.now(),
    game: gameView(game),
    puzzle: hasPuzzle(game) ? { words: game.puzzle.words } : null,
    me: p ? {
      playerId: p._id.toString(),
      status: p.status,
      lives: typeof p.lives === 'number' ? p.lives : 4,
      foundGroups: hasPuzzle(game) ? foundGroupsOf(game, p) : [],
      guesses: (p.submissions || []).map((s) => s.words),
      timeTaken: typeof p.timeTaken === 'number' ? p.timeTaken : null,
      outAt: p.outAt || null,
      revealed: answersFor(game, p),
    } : null,
    results: game.status === 'completed' && hasPuzzle(game) ? buildResults(game) : null,
  });

  // ---------- public games list (one shape, debounced) ----------
  const publicGamesList = async () => {
    const games = await Game.find({ isPrivate: false, status: 'waiting' })
      .sort({ createdAt: -1 }).limit(20).lean();
    return games.filter((g) => g.players.length > 0).map((g) => {
      const host = g.players.find((p) => p.isHost) || g.players[0];
      return {
        roomId: g.roomId,
        hostName: host ? host.username : 'Unknown',
        players: g.players.map((p) => ({
          username: p.username,
          rating: p.userId && typeof p.rating === 'number' ? p.rating : null,
          status: p.status,
          isHost: !!p.isHost,
        })),
        playerCount: g.players.length,
        maxPlayers: g.maxPlayers || 4,
        isRated: !!g.isRated,
        guestOnly: !!g.guestOnly,
        status: g.status,
      };
    });
  };

  let publicTimer = null;
  const schedulePublicBroadcast = () => {
    if (publicTimer) return;
    publicTimer = setTimeout(async () => {
      publicTimer = null;
      try {
        io.emit('public_games', await publicGamesList());
      } catch (error) {
        console.error('Error broadcasting public games:', error.message);
      }
    }, 300);
  };

  // ---------- presence and disconnect grace ----------
  const attach = (socket, game, p) => {
    const key = playerKey(p);
    const pk = presenceKey(game.roomId, key);
    const wasConnected = isConnected(game.roomId, key);
    socket.join(game.roomId);
    socket.data.rooms.add(game.roomId);
    if (!presence.has(pk)) presence.set(pk, new Set());
    presence.get(pk).add(socket.id);
    if (graceTimers.has(pk)) {
      clearTimeout(graceTimers.get(pk));
      graceTimers.delete(pk);
    }
    return !wasConnected;
  };

  // Remove every socket of this player from the room (explicit leave).
  const detachPlayer = (roomId, key) => {
    const pk = presenceKey(roomId, key);
    const set = presence.get(pk);
    if (set) {
      for (const id of set) {
        const s = io.sockets.sockets.get(id);
        if (s) { s.leave(roomId); s.data.rooms.delete(roomId); }
      }
    }
    presence.delete(pk);
    if (graceTimers.has(pk)) { clearTimeout(graceTimers.get(pk)); graceTimers.delete(pk); }
  };

  const scheduleGrace = (roomId, key) => {
    const pk = presenceKey(roomId, key);
    if (graceTimers.has(pk)) return;
    graceTimers.set(pk, setTimeout(() => {
      graceTimers.delete(pk);
      runExclusive(roomId, async () => {
        if (isConnected(roomId, key)) return;
        const game = await Game.findOne({ roomId });
        if (!game) return;
        const p = findPlayer(game, key);
        if (p) await removeOrForfeit(game, p);
      }).catch((e) => console.error('Grace handling failed:', e.message));
    }, GRACE_MS));
  };

  // ---------- countdown ----------
  const clearCountdown = (roomId) => {
    const cd = countdowns.get(roomId);
    if (cd) cd.timers.forEach(clearTimeout);
    countdowns.delete(roomId);
  };

  // Caller holds the room lock and saves the game afterwards.
  const cancelCountdown = (game) => {
    clearCountdown(game.roomId);
    game.status = 'waiting';
    io.to(game.roomId).emit('countdown_cancelled', { roomId: game.roomId });
  };

  const startCountdown = async (game) => {
    const roomId = game.roomId;
    clearCountdown(roomId);
    game.status = 'starting';
    await game.save();
    const token = crypto.randomUUID();
    const timers = [];
    countdowns.set(roomId, { token, timers });
    io.to(roomId).emit('game_update', { game: gameView(game) });
    [3, 2, 1].forEach((count, i) => {
      timers.push(setTimeout(() => {
        const cd = countdowns.get(roomId);
        if (cd && cd.token === token) io.to(roomId).emit('game_countdown', { count });
      }, i * COUNTDOWN_STEP_MS));
    });
    timers.push(setTimeout(() => {
      runExclusive(roomId, () => beginGame(roomId, token))
        .catch((e) => console.error('Failed to start game', roomId, e.message));
    }, 3 * COUNTDOWN_STEP_MS));
    if (!game.isPrivate) schedulePublicBroadcast();
  };

  const beginGame = async (roomId, token) => {
    const cd = countdowns.get(roomId);
    if (!cd || cd.token !== token) return;
    countdowns.delete(roomId);
    const game = await Game.findOne({ roomId });
    if (!game || game.status !== 'starting' || game.players.length === 0) return;
    if (!game.players.every((p) => p.status === 'ready')) {
      game.status = 'waiting';
      await game.save();
      io.to(roomId).emit('countdown_cancelled', { roomId });
      io.to(roomId).emit('game_update', { game: gameView(game) });
      return;
    }
    const now = new Date();
    game.puzzle = await generateConnectionsGame();
    game.status = 'playing';
    game.startedAt = now;
    game.players.forEach((p) => {
      p.status = 'playing';
      p.lives = 4;
      p.score = 0;
      p.found = [];
      p.completedCategories = [];
      p.submissions = [];
      p.forfeited = false;
      p.startTime = now;
      p.finishTime = undefined;
      p.outAt = undefined;
      p.timeTaken = undefined;
    });
    await game.save();
    io.to(roomId).emit('game_start', {
      roomId,
      startedAt: now,
      serverNow: Date.now(),
      puzzle: { words: game.puzzle.words },
      game: gameView(game),
    });
  };

  // ---------- leaving, forfeits, completion ----------
  // Caller holds the room lock.
  const removeOrForfeit = async (game, p) => {
    const roomId = game.roomId;
    const playerId = p._id.toString();
    if (game.status === 'waiting' || game.status === 'starting') {
      game.players.pull(p._id);
      if (game.players.length === 0) {
        clearCountdown(roomId);
        await Game.deleteOne({ _id: game._id });
        if (!game.isPrivate) schedulePublicBroadcast();
        return;
      }
      if (!game.players.some((x) => x.isHost)) game.players[0].isHost = true;
      if (game.status === 'starting' && !game.players.every((x) => x.status === 'ready')) cancelCountdown(game);
      await game.save();
      io.to(roomId).emit('player_left', { game: gameView(game), playerId });
      if (!game.isPrivate) schedulePublicBroadcast();
      return;
    }
    if (game.status === 'playing' && p.status === 'playing') {
      p.status = 'out';
      p.forfeited = true;
      p.outAt = new Date();
      await game.save();
      io.to(roomId).emit('player_out', { playerId, reason: 'forfeit' });
      io.to(roomId).emit('player_left', { game: gameView(game), playerId });
      await checkCompletion(game);
    }
  };

  const checkCompletion = async (game) => {
    if (game.status !== 'playing') return;
    if (!game.players.every((p) => p.status === 'completed' || p.status === 'out')) return;
    await finalizeGame(game);
  };

  // Runs once per game (status flips to completed under the room lock).
  const finalizeGame = async (game) => {
    game.status = 'completed';
    game.completedAt = new Date();
    game.statsProcessed = true;
    await game.save();

    let ratingChanges = [];
    if (game.isRated) {
      ratingChanges = await ratingService.applyRatingChanges(game);
      for (const rc of ratingChanges) {
        const p = game.players.find((x) => x.userId && idString(x.userId) === rc.userId);
        if (p) { p.ratingChange = rc.change; p.newRating = rc.newRating; p.rating = rc.newRating; }
      }
      if (ratingChanges.length) await game.save();
    }

    const totalCategories = game.puzzle.categories.length || 4;
    for (const p of game.players) {
      if (!p.userId) continue;
      const found = (p.found || []).length;
      const solved = found >= totalCategories;
      try {
        await User.updateOne({ _id: p.userId }, {
          $inc: { gamesPlayed: 1, wins: solved ? 1 : 0 },
          $push: {
            gameHistory: {
              $each: [{
                roomId: game.roomId,
                date: new Date(),
                result: solved ? 'solved' : 'failed',
                score: p.score || 0,
                completedCategories: found,
                totalCategories,
                ratingChange: typeof p.ratingChange === 'number' ? p.ratingChange : 0,
                timeTaken: typeof p.timeTaken === 'number' ? p.timeTaken : null,
                submissions: (p.submissions || []).map((s) => ({
                  words: s.words,
                  time: s.time,
                  elapsedSeconds: s.elapsedSeconds,
                  formattedTime: typeof s.elapsedSeconds === 'number' ? formatTime(s.elapsedSeconds) : '--:--',
                  result: s.result,
                  categoryName: s.categoryName,
                  oneAway: !!s.oneAway,
                })),
              }],
              $position: 0,
            },
          },
        });
      } catch (error) {
        console.error('Failed to record game history for', idString(p.userId), error.message);
      }
    }

    io.to(game.roomId).emit('game_completed', buildResults(game));
  };

  // Leave any other waiting room automatically; refuse if the player is still racing elsewhere.
  const leaveOtherRooms = async (socket, exceptRoomId) => {
    const key = socketKey(socket);
    const others = await Game.find({ ...memberQuery(socket), status: { $in: ACTIVE_STATUSES }, roomId: { $ne: exceptRoomId || '' } })
      .select('roomId status players').lean();
    for (const g of others) {
      const p = g.players.find((x) => playerKey(x) === key);
      if (!p) continue;
      if (g.status === 'playing') {
        if (p.status === 'playing') return g.roomId;
        continue;
      }
      await runExclusive(g.roomId, async () => {
        const game = await Game.findOne({ roomId: g.roomId });
        const me = game && findPlayer(game, key);
        if (me) {
          detachPlayer(game.roomId, key);
          await removeOrForfeit(game, me);
        }
      });
    }
    return null;
  };

  const newPlayer = (socket, isHost) => ({
    userId: socket.data.isGuest ? null : socket.data.userId,
    guestId: socket.data.isGuest ? socket.data.userId : null,
    username: socket.data.username,
    rating: socket.data.isGuest ? null : socket.data.rating,
    status: 'not-ready',
    isHost,
    lives: 4,
    found: [],
    completedCategories: [],
    submissions: [],
  });

  const createRoom = async (socket, { isPublic, isRated, guestOnly }) => {
    for (let attempt = 0; attempt < 40; attempt++) {
      const roomId = generateRoomId();
      if (await Game.exists({ roomId })) continue;
      try {
        return await Game.create({
          roomId,
          hostId: socket.data.isGuest ? null : socket.data.userId,
          isPrivate: !isPublic,
          isRated,
          guestOnly,
          status: 'waiting',
          maxPlayers: 4,
          players: [newPlayer(socket, true)],
        });
      } catch (error) {
        if (error && error.code === 11000) continue; // code taken between exists() and create()
        throw error;
      }
    }
    throw new Error('Could not allocate a room code');
  };

  // ---------- spectators ----------
  // A spectator's socket joins the game's room, so it receives exactly what an opponent sees:
  // progress, lives and difficulty levels, never words of a group, until game_completed.
  const announceWatchers = (roomId) => {
    const set = spectators.get(roomId);
    io.to(roomId).emit('spectators', { roomId, count: set ? set.size : 0 });
  };

  const stopWatching = (socket, roomId) => {
    const set = spectators.get(roomId);
    if (!set || !set.delete(socket.id)) return;
    if (set.size === 0) spectators.delete(roomId);
    socket.data.watching.delete(roomId);
    if (!socket.data.rooms.has(roomId)) socket.leave(roomId);
    announceWatchers(roomId);
  };

  // ---------- connection ----------
  io.on('connection', (socket) => {
    socket.data.rooms = new Set();
    socket.data.watching = new Set();
    socket.data.authReady = Promise.resolve();
    socket.data.rate = { start: Date.now(), count: 0 };

    const emitError = (message, code, extra = {}) => socket.emit('game_error', { message, code, ...extra });

    const allowEvent = () => {
      const r = socket.data.rate;
      const now = Date.now();
      if (now - r.start > RATE_WINDOW_MS) { r.start = now; r.count = 0; }
      r.count += 1;
      return r.count <= RATE_MAX_EVENTS;
    };

    // Wraps every handler: rate limit, wait for authentication, plain-object payload, error reporting.
    const handle = (event, fn, { auth = true } = {}) => {
      socket.on(event, async (payload) => {
        if (!allowEvent()) return emitError('Too many requests, slow down', 'RATE_LIMITED');
        const data = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
        try {
          await socket.data.authReady;
          if (auth && !socket.data.userId) return emitError('Authentication required', 'AUTH_REQUIRED');
          await fn(data);
        } catch (error) {
          console.error(`Error in ${event}:`, error);
          emitError('Something went wrong, please try again', 'SERVER_ERROR');
        }
      });
    };

    const dropPresence = () => {
      if (!socket.data.userId) return;
      const key = socketKey(socket);
      for (const roomId of socket.data.rooms) {
        const pk = presenceKey(roomId, key);
        const set = presence.get(pk);
        if (set) {
          set.delete(socket.id);
          if (set.size === 0) {
            presence.delete(pk);
            scheduleGrace(roomId, key);
            Game.findOne({ roomId }).then((game) => {
              if (game && game.status !== 'completed') io.to(roomId).emit('game_update', { game: gameView(game) });
            }).catch(() => {});
          }
        }
        socket.leave(roomId);
      }
      socket.data.rooms.clear();
    };

    socket.on('authenticate', (payload) => {
      const data = payload && typeof payload === 'object' ? payload : {};
      socket.data.authReady = (async () => {
        try {
          let identity = null;
          if (typeof data.token === 'string' && data.token) {
            const user = await verifyUserToken(data.token, 'username rating');
            const id = String(user._id);
            identity = { userId: id, isGuest: false, username: user.username, rating: user.rating, isBot: false };
          } else if (data.isGuest && validGuestId(data.guestId)) {
            identity = { userId: data.guestId, isGuest: true, username: guestName(data.guestId), rating: null, isBot: isBotKey(data.botKey) };
          }
          if (!identity) {
            socket.emit('auth_error', { message: 'Authentication failed' });
            return;
          }
          if (socket.data.userId && socket.data.userId !== identity.userId) dropPresence();
          Object.assign(socket.data, identity);
          // Find a game this player is still part of, so the client can point back at it (or forget a stale one).
          const key = socketKey(socket);
          const games = await Game.find({ ...memberQuery(socket), status: { $in: ACTIVE_STATUSES } })
            .sort({ updatedAt: -1 }).limit(5);
          const active = games.find((g) => {
            const p = findPlayer(g, key);
            return p && (g.status !== 'playing' || p.status === 'playing');
          });
          socket.emit('authenticated', {
            userId: identity.userId, isGuest: identity.isGuest, username: identity.username,
            activeRoomId: active ? active.roomId : null,
          });
          if (active) socket.emit('reconnected_to_game', { roomId: active.roomId, game: gameView(active) });
        } catch (error) {
          socket.emit('auth_error', { message: 'Authentication failed' });
        }
      })();
    });

    handle('create_room', async (data) => {
      const blocked = await leaveOtherRooms(socket, null);
      if (blocked) return emitError('You are already in a game', 'ALREADY_IN_GAME', { roomId: blocked });
      const isGuest = !!socket.data.isGuest;
      const game = await createRoom(socket, {
        isPublic: data.isPublic !== false,
        isRated: data.isRated === true && !isGuest,
        guestOnly: isGuest,
      });
      const p = game.players[0];
      attach(socket, game, p);
      socket.emit('room_created', stateFor(game, p));
      if (!game.isPrivate) schedulePublicBroadcast();
    });

    const joinRoom = async (roomId) => {
      const blocked = await leaveOtherRooms(socket, roomId);
      if (blocked) return emitError('You are already in a game', 'ALREADY_IN_GAME', { roomId: blocked });
      await runExclusive(roomId, async () => {
        const game = await Game.findOne({ roomId });
        if (!game) return emitError('Game not found', 'NOT_FOUND', { roomId });
        const key = socketKey(socket);
        const existing = findPlayer(game, key);
        if (existing) {
          const reconnected = attach(socket, game, existing);
          socket.emit('room_joined', stateFor(game, existing));
          socket.to(roomId).emit('player_rejoined', { game: gameView(game), playerId: existing._id.toString() });
          if (reconnected && game.status !== 'completed') socket.to(roomId).emit('game_update', { game: gameView(game) });
          return;
        }
        if (game.status !== 'waiting') return emitError('Game has already started', 'STARTED', { roomId });
        if (game.players.length >= (game.maxPlayers || 4)) return emitError('Game is full', 'FULL', { roomId });
        // Practice bots may also join unrated rooms of registered players; a guest in a room keeps it unrated.
        if (socket.data.isGuest && !game.guestOnly && !(socket.data.isBot && !game.isRated)) {
          return emitError('Only registered players can join this game', 'REGISTERED_ONLY', { roomId });
        }
        game.players.push(newPlayer(socket, false));
        await game.save();
        const p = game.players[game.players.length - 1];
        attach(socket, game, p);
        socket.emit('room_joined', stateFor(game, p));
        socket.to(roomId).emit('player_joined', { game: gameView(game), playerId: p._id.toString() });
        if (!game.isPrivate) schedulePublicBroadcast();
      });
    };

    handle('join_room', async (data) => {
      const roomId = cleanRoomId(data.roomId);
      if (!roomId) return emitError('Game not found', 'NOT_FOUND');
      await joinRoom(roomId);
    });

    // Same as join_room for a player who is already in the room.
    handle('rejoin_room', async (data) => {
      const roomId = cleanRoomId(data.roomId);
      if (!roomId) return emitError('Game not found', 'NOT_FOUND');
      await joinRoom(roomId);
    });

    handle('leave_room', async (data) => {
      const roomId = cleanRoomId(data.roomId);
      if (!roomId) return socket.emit('leave_room_confirmed', { roomId: null, success: false });
      await runExclusive(roomId, async () => {
        const key = socketKey(socket);
        detachPlayer(roomId, key);
        socket.leave(roomId);
        socket.data.rooms.delete(roomId);
        const game = await Game.findOne({ roomId });
        const p = game && findPlayer(game, key);
        if (p) await removeOrForfeit(game, p);
      });
      socket.emit('leave_room_confirmed', { roomId, success: true });
    });

    handle('toggle_ready', async (data) => {
      const roomId = cleanRoomId(data.roomId);
      if (!roomId) return emitError('Game not found', 'NOT_FOUND');
      await runExclusive(roomId, async () => {
        const game = await Game.findOne({ roomId });
        if (!game) return emitError('Game not found', 'NOT_FOUND', { roomId });
        const p = findPlayer(game, socketKey(socket));
        if (!p) return emitError('You are not in this game', 'NOT_IN_GAME', { roomId });
        if (game.status !== 'waiting' && game.status !== 'starting') {
          return emitError('Game has already started', 'STARTED', { roomId });
        }
        const next = typeof data.ready === 'boolean'
          ? (data.ready ? 'ready' : 'not-ready')
          : (p.status === 'ready' ? 'not-ready' : 'ready');
        p.status = next;
        if (game.status === 'starting' && next !== 'ready') cancelCountdown(game);
        await game.save();
        io.to(roomId).emit('game_update', { game: gameView(game) });
        if (game.status === 'waiting' && game.players.length > 0 && game.players.every((x) => x.status === 'ready')) {
          await startCountdown(game);
        }
      });
    });

    handle('get_game_state', async (data) => {
      const roomId = cleanRoomId(data.roomId);
      if (!roomId) return emitError('Game not found', 'NOT_FOUND');
      const game = await Game.findOne({ roomId });
      if (!game) return emitError('Game not found', 'NOT_FOUND', { roomId });
      const p = findPlayer(game, socketKey(socket));
      if (!p) return emitError('You are not in this game', 'NOT_IN_GAME', { roomId });
      const reconnected = attach(socket, game, p);
      socket.emit('game_state', stateFor(game, p));
      if (reconnected && game.status !== 'completed') socket.to(roomId).emit('game_update', { game: gameView(game) });
    });

    handle('submit_connection', async (data) => {
      const roomId = cleanRoomId(data.roomId);
      const seq = Number.isInteger(data.seq) ? data.seq : null;
      if (!roomId) return emitError('Game not found', 'NOT_FOUND');
      const reject = (reason, message) => socket.emit('connection_rejected', { seq, reason, message });
      const words = cleanWords(data.words);
      if (!words) return reject('invalid', 'Select 4 different words');

      await runExclusive(roomId, async () => {
        const game = await Game.findOne({ roomId });
        if (!game) return emitError('Game not found', 'NOT_FOUND', { roomId });
        const p = findPlayer(game, socketKey(socket));
        if (!p) return emitError('You are not in this game', 'NOT_IN_GAME', { roomId });
        if (game.status !== 'playing') return emitError('Game is not in progress', 'NOT_PLAYING', { roomId });
        if (p.status === 'completed') return reject('finished', 'You already solved the puzzle');
        if (p.status !== 'playing' || p.lives <= 0) return reject('out', 'Out of Lives');

        const puzzle = game.puzzle;
        if (words.some((w) => !puzzle.words.includes(w))) return reject('invalid', 'Those words are not on the board');
        const foundWords = (p.found || []).flatMap((ci) => groupWords(puzzle, ci));
        if (words.some((w) => foundWords.includes(w))) return reject('already_found', 'Already found');
        if ((p.submissions || []).some((s) => sameSet(s.words, words))) return reject('already_guessed', 'Already guessed!');

        const now = new Date();
        const elapsedSeconds = Math.max(0, (now - game.startedAt) / 1000);
        const result = validateConnection(words, puzzle);
        const playerId = p._id.toString();

        if (result.valid) {
          const ci = result.categoryIndex;
          const level = levelOf(puzzle, ci);
          const categoryName = puzzle.categories[ci];
          p.found.push(ci);
          p.completedCategories.push(categoryName);
          p.score += 100;
          p.submissions.push({ words, time: now, elapsedSeconds, result: 'correct', categoryName, level, oneAway: false });
          const foundCount = p.found.length;
          if (foundCount >= puzzle.categories.length) {
            p.status = 'completed';
            p.finishTime = now;
            p.timeTaken = elapsedSeconds;
          }
          await game.save();
          socket.emit('connection_correct', {
            seq, categoryIndex: ci, level, categoryName, words: result.words, foundCount, lives: p.lives,
          });
          io.to(roomId).emit('player_progress', {
            playerId, progress: foundCount * 25, foundCount, level, foundLevels: foundLevels(game, p),
          });
          if (p.status === 'completed') {
            io.to(roomId).emit('player_completed', { playerId, username: p.username, timeTaken: p.timeTaken, lives: p.lives });
          }
        } else {
          p.lives = Math.max(0, p.lives - 1);
          p.submissions.push({ words, time: now, elapsedSeconds, result: 'incorrect', oneAway: !!result.oneAway });
          if (p.lives === 0) {
            p.status = 'out';
            p.outAt = now;
          }
          await game.save();
          socket.emit('connection_incorrect', {
            seq, oneAway: !!result.oneAway, lives: p.lives, message: result.oneAway ? 'One away!' : 'Not quite',
          });
          io.to(roomId).emit('player_lives', { playerId, lives: p.lives });
          if (p.status === 'out') {
            io.to(roomId).emit('player_out', { playerId, reason: 'lives' });
            const groups = answersFor(game, p);
            if (groups.length) socket.emit('answers_revealed', { roomId, groups });
          }
        }
        await checkCompletion(game);
      });
    });

    // After a game: the first player to ask creates a rematch room with the same settings,
    // everyone after that joins it.
    handle('play_again', async (data) => {
      const roomId = cleanRoomId(data.roomId);
      if (!roomId) return emitError('Game not found', 'NOT_FOUND');
      const key = socketKey(socket);
      const outcome = await runExclusive(roomId, async () => {
        const game = await Game.findOne({ roomId });
        if (!game) return { error: ['Game not found', 'NOT_FOUND'] };
        if (!findPlayer(game, key)) return { error: ['You are not in this game', 'NOT_IN_GAME'] };
        if (game.status !== 'completed') return { error: ['Game is not over yet', 'NOT_COMPLETED'] };
        if (game.nextRoomId) {
          const next = await Game.findOne({ roomId: game.nextRoomId }).select('status players maxPlayers').lean();
          if (next && next.status === 'waiting' && (next.players.length < (next.maxPlayers || 4)
            || next.players.some((x) => playerKey(x) === key))) {
            return { join: game.nextRoomId };
          }
        }
        const blocked = await leaveOtherRooms(socket, roomId);
        if (blocked) return { error: ['You are already in a game', 'ALREADY_IN_GAME'], roomId: blocked };
        const isGuest = !!socket.data.isGuest;
        const fresh = await createRoom(socket, {
          isPublic: !game.isPrivate,
          isRated: !!game.isRated && !isGuest && !game.guestOnly,
          guestOnly: !!game.guestOnly || isGuest,
        });
        game.nextRoomId = fresh.roomId;
        await game.save();
        return { created: fresh };
      });
      if (outcome.error) return emitError(outcome.error[0], outcome.error[1], { roomId: outcome.roomId || roomId });
      socket.leave(roomId);
      socket.data.rooms.delete(roomId);
      if (outcome.join) return joinRoom(outcome.join);
      const fresh = outcome.created;
      attach(socket, fresh, fresh.players[0]);
      socket.emit('room_created', stateFor(fresh, fresh.players[0]));
      io.to(roomId).emit('rematch_created', { roomId, nextRoomId: fresh.roomId });
      if (!fresh.isPrivate) schedulePublicBroadcast();
    });

    handle('get_public_games', async () => {
      socket.emit('public_games', await publicGamesList());
    }, { auth: false });

    handle('client_ping', async (data) => {
      socket.emit('server_pong', {
        timestamp: new Date().toISOString(),
        received: typeof data.timestamp === 'string' ? data.timestamp.slice(0, 40) : null,
      });
    }, { auth: false });

    // Watch a race by its link (/watch/ROOM). No sign-in needed; a socket watches at most a few rooms.
    handle('watch_room', async (data) => {
      const roomId = cleanRoomId(data.roomId);
      const game = roomId && await Game.findOne({ roomId });
      if (!game) return socket.emit('watch_state', { roomId: roomId || null, error: 'NOT_FOUND' });
      if (!socket.data.watching.has(roomId)) {
        for (const other of [...socket.data.watching]) stopWatching(socket, other);
        socket.join(roomId);
        socket.data.watching.add(roomId);
        if (!spectators.has(roomId)) spectators.set(roomId, new Set());
        spectators.get(roomId).add(socket.id);
        announceWatchers(roomId);
      }
      socket.emit('watch_state', {
        roomId,
        serverNow: Date.now(),
        game: gameView(game),
        puzzle: hasPuzzle(game) ? { words: game.puzzle.words } : null,
        results: game.status === 'completed' && hasPuzzle(game) ? buildResults(game) : null,
        nextRoomId: game.nextRoomId || null,
      });
    }, { auth: false });

    handle('unwatch_room', async (data) => {
      const roomId = cleanRoomId(data.roomId);
      if (roomId) stopWatching(socket, roomId);
    }, { auth: false });

    // Clients cannot end games or touch stats. Ignored on purpose.
    socket.on('game_completed', () => {});

    socket.on('disconnect', () => {
      for (const roomId of [...socket.data.watching]) stopWatching(socket, roomId);
      dropPresence();
    });
  });

  // ---------- housekeeping ----------
  // A countdown does not survive a restart, so put interrupted rooms back in the lobby.
  const resetInterruptedCountdowns = async () => {
    try {
      await Game.updateMany({ status: 'starting' }, { $set: { status: 'waiting', 'players.$[].status': 'not-ready' } });
    } catch (error) {
      console.error('Error resetting interrupted countdowns:', error.message);
    }
  };

  const cleanupInactiveGames = async () => {
    try {
      const now = Date.now();
      // Games abandoned mid-race: everyone still racing forfeits so the result is recorded.
      const stale = await Game.find({ status: 'playing', updatedAt: { $lt: new Date(now - 30 * 60 * 1000) } }).select('roomId').lean();
      for (const g of stale) {
        await runExclusive(g.roomId, async () => {
          const game = await Game.findOne({ roomId: g.roomId });
          if (!game || game.status !== 'playing') return;
          game.players.forEach((p) => {
            if (p.status === 'playing') { p.status = 'out'; p.forfeited = true; p.outAt = new Date(); }
          });
          await game.save();
          await checkCompletion(game);
        });
      }
      const old = new Date(now - 2 * 60 * 60 * 1000);
      const removed = await Game.deleteMany({ status: { $in: ['waiting', 'completed'] }, updatedAt: { $lt: old } });
      if (removed.deletedCount) schedulePublicBroadcast();
    } catch (error) {
      console.error('Error cleaning up inactive games:', error.message);
    }
  };

  // Practice bots (botService.js) do not survive a restart, but their seats do. Remove them from lobbies and
  // forfeit them in races, so nobody waits on a bot that is gone and no lobby shows a ghost player.
  const BOT_GUEST_RE = /^bot_[0-9a-f]{24}$/;
  const sweepOrphanBots = async () => {
    try {
      const games = await Game.find({ status: { $in: ACTIVE_STATUSES }, 'players.guestId': { $regex: '^bot_' } });
      for (const g of games) {
        await runExclusive(g.roomId, async () => {
          const game = await Game.findOne({ roomId: g.roomId });
          if (!game) return;
          const orphans = game.players.filter((p) => p.guestId && BOT_GUEST_RE.test(p.guestId));
          if (!orphans.length) return;
          if (game.status === 'playing') {
            orphans.forEach((p) => { if (p.status === 'playing') { p.status = 'out'; p.forfeited = true; p.outAt = new Date(); } });
            await game.save();
            await checkCompletion(game);
            return;
          }
          orphans.forEach((p) => game.players.pull(p._id));
          if (game.players.length === 0) { await Game.deleteOne({ _id: game._id }); return; }
          if (!game.players.some((x) => x.isHost)) game.players[0].isHost = true;
          game.status = 'waiting';
          await game.save();
        });
      }
      if (games.length) schedulePublicBroadcast();
      // Disconnect grace timers do not survive a restart either. Start one for every seat in an active room:
      // players who reconnect in time keep their seat, everyone else is removed (lobby) or forfeits (race).
      const active = await Game.find({ status: { $in: ACTIVE_STATUSES } }).select('roomId players.userId players.guestId').lean();
      for (const g of active) for (const p of g.players) scheduleGrace(g.roomId, playerKey(p));
    } catch (error) {
      console.error('Error removing orphaned bots:', error.message);
    }
  };

  resetInterruptedCountdowns();
  const orphanSweep = sweepOrphanBots();
  const cleanupInterval = setInterval(cleanupInactiveGames, 10 * 60 * 1000);
  cleanupInterval.unref();
  process.on('SIGTERM', () => clearInterval(cleanupInterval));

  // For the practice bots: whether a player currently has a live connection, and when the startup sweep is done.
  return {
    orphanSweep,
    isPlayerConnected: (roomId, player) => isConnected(roomId, playerKey(player)),
  };
};
