import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { io } from 'socket.io-client';
import GamePlayUI from '../components/GamePlayUI';
import GameResults from '../components/GameResults';
import { CAT, Avatar, copyText, fmtTime } from '../components/ShareResults';
import './GameRoomPage.css';

const SERVER_URL = process.env.REACT_APP_API_URL || 'http://localhost:5001';

export const watchLink = (roomId) => `${window.location.origin}/watch/${roomId}`;

// Read-only view of a race, opened from a watch link. It uses its own connection, so anyone can watch
// without signing in, and it never joins the race. Watchers see what opponents see: progress, lives and
// difficulty levels. Group names and words appear only once the race is over.
const WatchRoom = ({ roomId }) => {
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const [game, setGame] = useState(null);
  const [words, setWords] = useState([]);
  const [startedAt, setStartedAt] = useState(null);
  const [countdown, setCountdown] = useState(null);
  const [results, setResults] = useState(null);
  const [watchers, setWatchers] = useState(0);
  const [missing, setMissing] = useState(false);
  const offsetRef = useRef(0);

  const patchPlayer = useCallback((playerId, patch) => {
    setGame((g) => (g ? { ...g, players: g.players.map((p) => (p.playerId === playerId ? { ...p, ...patch } : p)) } : g));
  }, []);

  useEffect(() => {
    const s = io(SERVER_URL, { transports: ['websocket', 'polling'], path: '/socket.io/', reconnection: true });
    const mine = (d) => d && (!d.roomId || d.roomId === roomId);
    const onGame = (d) => {
      if (d && d.game && d.game.roomId === roomId) {
        setGame(d.game);
        if (typeof d.game.watchers === 'number') setWatchers(d.game.watchers);
      }
    };
    const handlers = {
      connect: () => s.emit('watch_room', { roomId }),
      watch_state: (d) => {
        if (!d || d.roomId !== roomId) return;
        if (d.error) { setMissing(true); return; }
        if (typeof d.serverNow === 'number') offsetRef.current = d.serverNow - Date.now();
        setGame(d.game);
        setWatchers(d.game.watchers || 0);
        setWords(d.puzzle ? d.puzzle.words : []);
        setStartedAt(d.game.startedAt ? new Date(d.game.startedAt).getTime() - offsetRef.current : null);
        setResults(d.results || null);
        if (d.game.status !== 'starting') setCountdown(null);
        // A finished race that already has a rematch: follow it.
        if (d.nextRoomId && d.game.status === 'completed') navigateRef.current(`/watch/${d.nextRoomId}`, { replace: true });
      },
      spectators: (d) => { if (mine(d)) setWatchers(d.count); },
      game_update: onGame,
      player_joined: onGame,
      player_left: onGame,
      player_rejoined: onGame,
      game_countdown: (d) => setCountdown(d.count),
      countdown_cancelled: (d) => { if (mine(d)) setCountdown(null); },
      game_start: (d) => {
        if (!mine(d)) return;
        if (typeof d.serverNow === 'number') offsetRef.current = d.serverNow - Date.now();
        setCountdown(null);
        setGame(d.game);
        setWords(d.puzzle.words);
        setStartedAt(new Date(d.startedAt).getTime() - offsetRef.current);
        setResults(null);
      },
      player_progress: (d) => patchPlayer(d.playerId, { foundLevels: d.foundLevels, foundCount: d.foundCount }),
      player_lives: (d) => patchPlayer(d.playerId, { lives: d.lives }),
      player_out: (d) => patchPlayer(d.playerId, { status: 'out', ...(d.reason === 'forfeit' ? { forfeited: true } : {}) }),
      player_completed: (d) => patchPlayer(d.playerId, { status: 'completed', timeTaken: d.timeTaken }),
      game_completed: (d) => {
        if (!mine(d)) return;
        setGame((g) => (g ? {
          ...g,
          status: 'completed',
          players: g.players.map((p) => ({ ...p, ...(d.players.find((x) => x.playerId === p.playerId) || {}) })),
        } : g));
        setTimeout(() => setResults(d), 1200);
      },
      rematch_created: (d) => {
        if (d && d.roomId === roomId && d.nextRoomId) navigateRef.current(`/watch/${d.nextRoomId}`);
      },
    };
    Object.entries(handlers).forEach(([event, fn]) => s.on(event, fn));
    return () => {
      if (s.connected) s.emit('unwatch_room', { roomId });
      s.removeAllListeners();
      s.disconnect();
    };
  }, [roomId, patchPlayer]);

  const colorOf = useMemo(() => {
    const map = new Map();
    (game ? game.players : []).forEach((p, i) => map.set(p.playerId, CAT[i % 4]));
    return (id) => map.get(id) || CAT[0];
  }, [game]);

  const copyLink = () => copyText(watchLink(roomId), 'Watch link copied');
  const watching = `${watchers} watching`;

  if (missing) {
    return (
      <div className="cr-page">
        <section className="cr-card cr-card-pad room-gone">
          <h1 className="cr-section-title">This race is not available</h1>
          <p className="cr-muted">It may have ended a while ago, or the link is wrong.</p>
          <Link className="cr-btn solid" to="/">Back to Home</Link>
        </section>
      </div>
    );
  }

  if (!game) {
    return <div className="cr-page"><p className="cr-muted room-loading">Connecting to the race</p></div>;
  }

  const overlay = countdown != null ? (
    <div className="room-count-wrap"><div className="room-count" key={countdown} aria-live="assertive">{countdown}</div></div>
  ) : null;

  if (game.status === 'waiting' || game.status === 'starting') {
    return (
      <>
        <div className="cr-page">
          <div className="room-lobby">
            <section className="cr-card cr-card-pad room-code-card">
              <div className="cr-label">Watching room</div>
              <div className="room-code">{roomId}</div>
              <p className="cr-muted">You are watching this race. It starts when every player is ready.</p>
              <div className="room-row">
                <button type="button" className="cr-btn sm" onClick={copyLink}>Copy Watch Link</button>
                <span className="cr-pill">{watching}</span>
              </div>
            </section>
            <section className="cr-card room-players">
              <div className="cr-row-head cr-card-pad room-players-head">
                <h2 className="cr-section-title">Players</h2>
                <span className="cr-label cr-tnum">{game.players.length}/{game.maxPlayers || 4}</span>
              </div>
              <div>
                {game.players.map((p) => (
                  <div key={p.playerId} className="cr-tr">
                    <span className="cr-player">
                      <Avatar name={p.username} color={colorOf(p.playerId)} />
                      <b>{p.username}</b>
                      {p.rating != null && <span className="cr-faint cr-tnum">{p.rating}</span>}
                      {p.isHost && <span className="cr-pill">Host</span>}
                    </span>
                    <span className={`room-ready${p.status === 'ready' ? ' yes' : ''}`}>
                      {p.status === 'ready' ? 'Ready' : 'Not Ready'}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>
        {overlay}
      </>
    );
  }

  if (results) {
    const winner = results.players.find((p) => p.place === 1 && p.status === 'completed');
    const finished = results.players.filter((p) => p.status === 'completed').length;
    return (
      <GameResults
        label={`Watching room ${roomId}`}
        title={winner ? `${winner.username} wins` : 'Race over'}
        stats={[
          { label: 'Winning time', value: winner ? fmtTime(winner.timeTaken) : '-' },
          { label: 'Finished', value: finished, suffix: `/ ${results.players.length}` },
          { label: 'Fewest mistakes', value: Math.min(...results.players.map((p) => p.mistakes ?? 0)) },
          { label: 'Watching', value: watchers },
        ]}
        table={{
          title: 'Final Standings',
          kind: 'race',
          rows: results.players.map((p) => ({
            key: p.playerId,
            rank: p.place,
            name: p.username,
            color: colorOf(p.playerId),
            isYou: false,
            foundLevels: p.foundLevels,
            time: p.status === 'completed' ? p.timeTaken : null,
            lives: p.lives,
          })),
        }}
        history={null}
        missed={results.solution}
        missedTitle="Solution"
        actions={(
          <>
            <Link className="cr-btn solid" to="/">Play a Race</Link>
            <button type="button" className="cr-btn" onClick={copyLink}>Copy Watch Link</button>
          </>
        )}
      />
    );
  }

  const players = game.players.map((p) => ({ ...p, isYou: false, color: colorOf(p.playerId) }));
  const racing = game.players.filter((p) => p.status === 'playing').length;
  const endedAt = game.status === 'completed' ? Date.now() : null;
  return (
    <>
      <GamePlayUI
        label={`Watching room ${roomId}, ${watching}`}
        words={words}
        foundGroups={[]}
        lives={0}
        startedAt={startedAt}
        endedAt={endedAt}
        locked
        spectating
        onSubmit={() => Promise.resolve(null)}
        players={players}
        footer={(
          <div className="race-footer">
            <p>{racing > 0 ? `${racing} of ${game.players.length} still racing.` : 'Race over.'}</p>
            <div className="race-footer-actions">
              <button type="button" className="cr-btn" onClick={copyLink}>Copy Watch Link</button>
              <Link className="cr-btn" to="/">Back to Home</Link>
            </div>
          </div>
        )}
      />
      {overlay}
    </>
  );
};

const WatchPage = () => {
  const params = useParams();
  const roomId = String(params.roomId || '').toUpperCase();
  return <WatchRoom key={roomId} roomId={roomId} />;
};

export default WatchPage;
