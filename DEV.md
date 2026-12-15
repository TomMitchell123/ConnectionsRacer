# ConnectionsRacer local dev harness

Everything here runs on your machine. Nothing talks to production: the server uses a throwaway
in-memory MongoDB and placeholder secrets, and the client dev build points at `http://localhost:5001`.
`render.yaml`, `client/.env.production` and every production code path are unchanged.

Sections 2 to 5 and 7 describe branch `redesign-game` (server-validated play). The auth and users tables in section 6
still carry `file:line` references from branch `dev-harness`. Known issues, fixed and open, are listed at the end.

---

## 1. Run it

Prereqs: Node 18+ (tested on Node 24.19 / npm 11.17), `curl`, `lsof`. Internet access the first time only
(npm deps, plus a ~66 MB MongoDB 7.0.26 binary cached in `~/.cache/mongodb-binaries`).

```bash
cd ~/Projects/ConnectionsRacer
npm install                      # root dev tooling: mongodb-memory-server-core, socket.io-client
(cd server && npm ci)            # dev.sh does these three installs for you if node_modules is missing
(cd client && npm ci)

bash scripts/dev.sh              # or: npm run dev
#   server  http://localhost:5001  (Express + Socket.IO + in-memory MongoDB)
#   client  http://localhost:3000  (CRA dev server; does not open a browser unless OPEN_BROWSER=1)
#   Ctrl-C stops both, including mongod.
```

Variants:

| Command | What it does |
|---|---|
| `SKIP_CLIENT=1 bash scripts/dev.sh` | server only |
| `OPEN_BROWSER=1 bash scripts/dev.sh` | let CRA open a tab |
| `cd server && npm run dev:local` | server only, same as `node scripts/server-local.js` |
| `cd client && npm start` | client only (reads `client/.env.development`) |
| `npm run verify` | headless end-to-end check on port 5055 (see section 3) |

### What `scripts/server-local.js` does

1. Starts `MongoMemoryServer` (MongoDB 7.0.26; mongoose 7.8 / driver 5.9 officially supports up to 7.0;
   override with `MONGOMS_VERSION`) and sets `MONGO_URI` to it. If `MONGO_URI` is already set, it uses that instead.
2. Sets local-only env if not already set: `PORT=5001`, `CLIENT_URL=http://localhost:3000`,
   `JWT_SECRET=local-dev-only-jwt-secret`, `GOOGLE_CLIENT_ID/SECRET=local-dev-*` (passport-google-oauth20
   throws at require time without a client id; Google login does not work locally), `NODE_ENV=development`, `LOCAL_DEV=1`.
3. `LOCAL_EMAIL_STUB=1` (default): replaces `nodemailer.createTransport` so mail is **printed, not sent**.
   Registration still works without this (send errors are caught at `server/routes/auth.js:220`), but login requires
   a verified email (`server/routes/auth.js:259`), so the stub prints the verification link for you:
   `[local] EMAIL STUB (not sent) -> you@x.test | Verify your Connections Racer account` then the URL.
   Open `http://localhost:3000/verify-email/<token>` (or `GET /api/auth/verify-email/<token>`).
4. Skips writes to the git-tracked `server/utils/recentlyUsed.json`, which `gameGenerator.js:64-71` rewrites on every
   puzzle (`LOCAL_PERSIST_RECENTLY_USED=1` to keep them).
5. Registers the dev-only routes `GET /__dev/solution/:roomId` and `GET /__dev/daily-solution` that the bots use
   (see section 2). They exist only under this wrapper; `LOCAL_DEV_ROUTES=0` turns them off.
6. `require('server/index.js')` unchanged. `dotenv` never overrides variables that are already set.

The database is empty on every start (no users, no games, a freshly generated daily puzzle).

Client env: `client/.env.development` sets `REACT_APP_API_URL` and `REACT_APP_SERVER_URL` to
`http://localhost:5001`. It is only read by `npm start`. `npm run build` uses `.env.production` (Render backend)
and still succeeds; the local URL does not leak into the production bundle.

---

## 2. Bots

`scripts/bot.js` plays as one or more guests over the real socket protocol. It needs the server running.

```bash
node scripts/bot.js --count 3                     # bot 1 creates a public room, bots 2-3 join, all play
node scripts/bot.js                               # 1 bot creates a room, prints ROOM_CODE=XXXX,
                                                  #   readies once a 2nd player (you) joins
node scripts/bot.js --room ABCD --count 2         # 2 bots join the room you created in the browser
node scripts/bot.js --count 4 --delay 4000 --mistakes 2   # slower, makes 2 wrong guesses each
node scripts/bot.js --room ABCD --no-solution     # random guesses only (will usually lose all lives)
node scripts/bot.js --help
```

| Option | Default | Meaning |
|---|---|---|
| `--server URL` | `http://localhost:5001` (`$SERVER_URL`) | socket server |
| `--room CODE` | none | join this room; without it bot 1 creates one |
| `--count N` | 1 | bots in this process |
| `--delay MS` | 1500 | mean think time between guesses (each wait is jittered 0.5x to 1.5x) |
| `--mistakes N` | 0 | deliberate wrong guesses per bot per game (about half are "one away"); 4+ means it runs out of lives |
| `--no-solution` | off | do not ask for the answer; guess randomly |
| `--wait-players N` | `--count` if > 1, else 2 | creator only: don't ready until the room has N players |
| `--private` | off | `create_room { isPublic: false }` |
| `--ready-jitter MS` | 700 | random stagger before readying; `0` readies all bots at once |
| `--stay` | off | stay connected after the game ends |
| `--timeout SEC` | 600 | give up after this long |
| `--quiet` | off | only key lines |

The server never sends the solution to clients. Bots that play correctly read it from a **dev-only** HTTP route,
`GET /__dev/solution/:roomId`, which only `scripts/server-local.js` registers (it wraps the express factory before
`server/index.js` loads, so production never has the route; `LOCAL_DEV_ROUTES=0` turns it off locally too).
`GET /__dev/daily-solution` does the same for the daily puzzle. Against any other server use `--no-solution`.

Bot behaviour: guest ids look like `bot01xxxxxxx`; the server shows them as `Guest_xxxxxx` (a hash, see 4.2). A bot readies
with `toggle_ready { ready: true }` once the room is full enough. It plays the groups in random order, with `--mistakes`
wrong guesses inserted before the last group, and never repeats a guess. It also watches every payload it receives for
solution leaks (any `connections`/`categories`/`solution` field, or a category name outside its own
`connection_correct`, before `game_completed`). It exits once `game_completed` arrives and prints `RESULT {json}` per bot
(found, lives, submissions, game_start and countdown counts, game_errors, rejections, leaks, final standings).
Exit code 0 means every bot saw the game complete.

### Practice bots in production (`server/services/botService.js`)

Separate from `scripts/bot.js`: the server itself runs practice bots so a visitor always has someone to race. They
connect to the server over localhost as guests (`Guest_xxxxxx` names) and use the normal socket protocol; a
per-process secret (`server/utils/botKey.js`, sent in `authenticate` as `botKey`) marks them as bots. What they do:

- keep `BOT_LOBBY_ROOMS` (default 1) open public lobby on the board, hosted by a bot;
- join a public, unrated waiting room after a player has waited `BOT_JOIN_DELAY_MS` (default 12000) alone; a second bot
  may join later (up to `BOT_PER_ROOM`, default 2). Never private or rated rooms. Bots may join unrated rooms of
  registered players (the only exception to "guests only join guest rooms"), and a guest in a room keeps it unrated;
- fill each other's lobbies (a bot drifts in about every `BOT_FILL_DELAY_MS`, default 45000, toward 2 to 4 players) and
  race each other, at most `BOT_MATCHES` (default 1) bots-only races at once. A real player can join such a lobby
  until it starts. A bots-only room waits 15 to 60 s before readying; with a real player in the room, bots ready after
  a few seconds;
- race with a skill level (rookie, casual, sharp, expert): think time per group drawn from a lognormal (median 42, 30,
  20 or 13 s, more for harder groups, an occasional long stall), chance of a wrong guess (mostly one away, built by
  swapping in words from another unfound group), and now and then a blind spot on one hard group that makes them
  run out of lives (about 1 race in 5), a pause after a mistake, a quick last group, and a preference for easy
  groups first. They keep that pace to the end: no speed-up once real players are done. They read the answers from
  MongoDB, like the server does; the skill model decides how fast and how accurately they find them;
- after a race, sometimes start or follow a rematch (85% follow), otherwise leave at staggered times.

`BOTS=0` turns them off (`scripts/server-local.js` defaults to off; `BOTS=1` turns them on locally). `BOT_MAX` (8) caps
concurrent bots, `BOT_SPEED` (1) scales all their timings, `BOT_TICK_MS` (4000) is how often the manager looks at rooms.

The server also pings its own public URL (`RENDER_EXTERNAL_URL`, set by Render, or `KEEP_ALIVE_URL`) every 10 minutes so
Render's free plan does not sleep; `KEEP_ALIVE=0` turns that off.

To play against bots in the browser: open `http://localhost:3000`, click **Play as Guest**, then
**Create Game**, copy the code, run `node scripts/bot.js --room <CODE> --count 3 --delay 5000`, and click **Ready** last.
Use a private window per human player, because the guest id lives in `localStorage`.

---

## 3. Headless verification

`npm run verify` (`scripts/verify-e2e.js`) boots its own server (port `VERIFY_PORT`, default 5055, with
`DISCONNECT_GRACE_MS=1500`), races three bot processes, then drives raw socket clients and the REST API. Last run:

```
PASS  server boots against in-memory MongoDB
PASS  bot A created a room and printed its code
PASS  3 bots joined the same room
PASS  exactly one countdown and one game_start per bot
PASS  every bot saw game_completed exactly once (exit 0)
PASS  zero game_errors during concurrent play (no "Server error")
PASS  no solution or category names in any payload before solving
PASS  GET /api/games/:roomId reports status=completed
PASS  GET /api/games/:roomId never exposes guest ids
PASS  un-ready during the countdown cancels it (no game_start)
PASS  two simultaneous readies start exactly one countdown
PASS  game_start carries the 16 words only
PASS  game_state carries no solution while playing
PASS  toggle_ready during play is refused (no restart)
PASS  lives go 3,2,1,0 and never below 0
PASS  an out player cannot score
PASS  resubmitting a found group gives nothing
PASS  repeating a wrong guess costs no life
PASS  solving reveals the category to the solver only
PASS  opponents see the solved level in player_progress, not the words
PASS  one game_completed with the solution and standings
PASS  no solution fields reached raw clients before game_completed
PASS  guesses after the game ends are refused
PASS  a disconnected player forfeits after the grace period
PASS  the game still finishes after a forfeit
PASS  object payloads are rejected (no operator injection)
PASS  room actions require membership
PASS  unauthenticated sockets cannot act
PASS  guests can only create guest-only, unrated rooms
PASS  GET /api/daily/today returns 16 words and no solution
PASS  daily guesses need a started run
PASS  POST /api/daily/today/start starts a server-timed run
PASS  daily wrong guess costs a life, one away is reported, repeats are free
PASS  daily run solved and scored by the server
PASS  once per day: a finished run cannot be replayed
PASS  daily lives stop at 0 and end the run
PASS  self-reported daily results are refused
PASS  GET /api/daily/today/leaderboard ranks both runs without guest ids
PASS  POST /api/auth/register works with stubbed email
PASS  verification link printed by the email stub
PASS  GET /api/auth/verify-email/:token
PASS  POST /api/auth/login returns a token
PASS  GET /api/auth/user with x-auth-token
PASS  GET /api/users/profile/:username
PASS  registered players can host rated rooms; guests cannot join them
PASS  GET /api/users/leaderboard
PASS  server logged no handler errors
verify: 47/47 checks passed
```

`VERIFY_VERBOSE=1 npm run verify` streams server and bot logs. Use `VERIFY_PORT=5155` when another run may be using 5055.

---

## 4. Data model

### 4.1 Puzzle

Generated by `generateConnectionsGame()` (`server/utils/gameGenerator.js`) from a random entry of
`client/connections.json` (522 NYT puzzles, 2023-06-12 to 2024-11-14; the last 20 ids are avoided). Stored server side only:

```js
puzzle = {
  words:       string[16],     // UPPERCASE, shuffled once by the server (Fisher-Yates). This is all clients get.
  categories:  string[4],      // category names, sorted by level
  connections: number[4][4],   // connections[i] = indices into words[] for categories[i]  (THE SOLUTION)
  levels:      number[4],      // NYT difficulty of categories[i]: 0 yellow, 1 green, 2 blue, 3 purple
}
```

The client colours a group by its **level** with the tokens `--c1..--c4` (`CAT[level]` in
`client/src/components/ShareResults.js`). Matching is order-independent with exact (upper-cased) word strings
(`validateConnection`). "One away" means exactly 3 of the 4 submitted words are in one category.

### 4.2 `game` (Mongo document, `server/models/Game.js`)

```js
game = {
  roomId: string,                 // 4 letters A-Z without I and O (331,776 codes), checked for collisions.
                                  //   Older 4-8 character [A-Z0-9] codes are still accepted on input.
  hostId, status: 'waiting' | 'starting' | 'playing' | 'completed',   // starting = 3-2-1 countdown running
  maxPlayers: 4, isPrivate, isRated, guestOnly,
  players: Player[],              // join (seat) order
  puzzle: Puzzle,                 // empty until game_start; never sent whole before completion
  nextRoomId?: string,            // rematch room created by play_again
  startedAt?, completedAt?, statsProcessed, createdAt, updatedAt
}
Player = {
  _id,                            // playerId: the only id other clients ever see
  userId | null, guestId | null,  // guestId is a secret and never leaves the server
  username,                       // registered username, or Guest_<6 chars of sha256(guestId)>
  rating, isHost,
  status: 'not-ready' | 'ready' | 'playing' | 'completed' | 'out',
  lives (0..4), score (+100 per group), found: number[] (category indices in order found),
  completedCategories: string[] (names, same order), forfeited: boolean,
  startTime (= game.startedAt), finishTime, outAt, timeTaken (seconds, server computed),
  ratingChange?, newRating?,
  submissions: [{ words, time, elapsedSeconds (server computed), result, categoryName?, level?, oneAway }]
}
```

Rules, all enforced by `server/services/socketService.js`:

- Every mutation of a room runs inside `runExclusive(roomId)` (`server/utils/serialQueue.js`), a per-room promise chain.
  Two handlers for the same room never interleave, so there are no lost updates or version errors. The server is a
  single process; a second instance would need a shared lock.
- When the last player readies, the room goes to `starting` and one countdown runs (3, 2, 1, one step per
  `COUNTDOWN_STEP_MS`, default 1000). Un-readying or leaving so that not everyone is ready cancels it. A countdown token
  makes sure only the countdown that is still current can start the game.
- A wrong guess costs one life; at 0 the player is `out`. `out` and `completed` players cannot submit.
  Re-submitting the same 4 words (any order) is rejected without cost, and so is any guess that uses a found word.
- A player whose last socket in the room disconnects keeps the seat for `DISCONNECT_GRACE_MS` (default 30000).
  After that they are removed (lobby) or forfeit (`status: 'out'`, `forfeited: true`) during play.
- Leaving during play forfeits too. Leaving after you finished just leaves the socket room; your result stays.
- The game completes when every player is `completed` or `out`. Completion runs once: ratings (rated rooms with 2+
  registered players), stats and history for registered players, then one `game_completed`.
- Games still `playing` with no update for 30 minutes are finalised (remaining racers forfeit). Waiting and completed rooms
  idle for 2 hours are deleted. Rooms left in `starting` by a restart go back to `waiting`.

---

## 5. Socket.IO protocol

Connect with `io(SERVER_URL, { path: '/socket.io/', transports: ['websocket','polling'] })`. CORS origin is the
allowed-origins list in `server/index.js`. Messages over 16 KB are dropped (`maxHttpBufferSize`). There are no acks; every
reply is a separate event.

Every handler: rate limited (80 events per 10 s per socket, else `game_error RATE_LIMITED`), waits for a pending
`authenticate` on the same socket to finish, requires authentication (except `get_public_games` and `client_ping`),
treats non-object payloads as `{}`, and coerces fields: `roomId` must be a string matching `[A-Z0-9]{4,8}` after
upper-casing (anything else is "not found"), `words` must be an array of exactly 4 distinct non-empty strings of at most
40 characters. Room actions require the socket's identity to be a player in that room.

`game_error` is always `{ message, code, roomId? }`. Codes: `AUTH_REQUIRED`, `RATE_LIMITED`, `NOT_FOUND`, `NOT_IN_GAME`,
`STARTED`, `FULL`, `REGISTERED_ONLY`, `ALREADY_IN_GAME` (with the `roomId` you are racing in), `NOT_PLAYING`,
`NOT_COMPLETED`, `SERVER_ERROR`.

### 5.1 Lifecycle at a glance

```
connect -> authenticate -> authenticated  (+ reconnected_to_game if you are still in a game)
  host:   create_room  -> room_created (full state)
  others: join_room    -> room_joined (full state) ; room gets player_joined
  each:   toggle_ready -> room gets game_update
  when every player is ready: status 'starting', room gets game_update, then
          game_countdown {count:3}, {count:2}, {count:1}   (1 s apart; countdown_cancelled if someone un-readies)
          game_start { roomId, startedAt, serverNow, puzzle: { words }, game }
  play:   submit_connection -> me: connection_correct | connection_incorrect | connection_rejected
                               room: player_progress (+ player_completed) | player_lives (+ player_out)
  end:    when every player is completed or out -> game_completed (once, with the solution)
  after:  play_again -> room_created (new rematch room) or room_joined (the rematch someone already made)
```

### 5.2 Views

`PlayerView` (in every room payload): `{ playerId, username, isGuest, rating|null, isHost, status, connected, lives,
foundCount, foundLevels: number[] (levels in the order found), timeTaken|null, forfeited }`.

`GameView`: `{ roomId, status, isPrivate, isRated, guestOnly, maxPlayers, startedAt|null, completedAt|null,
players: PlayerView[] }`.

`State` (sent by `room_created`, `room_joined`, `game_state`):

```js
{
  roomId, you: playerId, serverNow: ms,
  game: GameView,
  puzzle: { words: string[16] } | null,         // null until the game starts
  me: { playerId, status, lives, timeTaken, outAt,
        foundGroups: [{ categoryIndex, level, categoryName, words }],   // only groups you solved
        guesses: string[][] },                                          // your past guesses
  results: Results | null                        // set once the game is completed
}
```

`Results` (the `game_completed` payload, also inside `State.results`):

```js
{
  roomId, isRated, startedAt, completedAt,
  solution: [{ categoryIndex, level, name, words }],          // sorted by level
  players: [PlayerView & { place, mistakes, ratingChange|null, newRating|null,
                           submissions: [{ words, levels: (0-3|null)[4], result, level|null, oneAway, elapsedSeconds }] }]
                                                              // sorted by place
}
```

Place: players who solved, by time; then by groups found (desc), forfeits after non-forfeits, fewer mistakes, earlier last find.

### 5.3 Client -> server events

| Event | Payload | Effect / replies |
|---|---|---|
| `authenticate` | `{ token }` or `{ isGuest: true, guestId }` (guestId 6-64 chars `[A-Za-z0-9_-]`) | `authenticated { userId, isGuest, username }` or `auth_error { message }`. Registered users must exist in the DB. Several sockets per identity are allowed. Then `reconnected_to_game { roomId, game }` if you are in a waiting room, or still racing in one. |
| `create_room` | `{ isPublic = true, isRated = false }` | Auto-leaves any other waiting room; `ALREADY_IN_GAME` if you are still racing elsewhere. Guests always get `guestOnly: true, isRated: false`. Replies `room_created State`. Public rooms trigger a `public_games` broadcast. |
| `join_room` | `{ roomId }` | Rejoin if you are already a player (any status): `room_joined State` to you, `player_rejoined { game, playerId }` to the others. New players only while `waiting`: errors `NOT_FOUND`, `STARTED`, `FULL`, `REGISTERED_ONLY` (a guest joining a room that is not guest-only), `ALREADY_IN_GAME`. Success: `room_joined State` to you, `player_joined { game, playerId }` to the others. |
| `rejoin_room` | `{ roomId }` | Same as `join_room`. |
| `leave_room` | `{ roomId }` | Lobby: removes you (host passes to the next player, empty rooms are deleted, a running countdown is cancelled if not everyone left is ready), room gets `player_left { game, playerId }`. During play: you forfeit (`player_out { reason: 'forfeit' }` + `player_left`). You get `leave_room_confirmed { roomId, success }`. |
| `toggle_ready` | `{ roomId, ready?: boolean }` | Sets (or flips) your ready state. Only in `waiting`/`starting`, else `STARTED`. Room gets `game_update { game }`. Un-ready during `starting` sends `countdown_cancelled { roomId }`. All ready starts the countdown (see 5.1). |
| `get_game_state` | `{ roomId }` | Members only (`NOT_IN_GAME`). Replies `game_state State`. |
| `submit_connection` | `{ roomId, words: string[4], seq?: int }` | See 5.4. `seq` is echoed in the reply. |
| `play_again` | `{ roomId }` | Completed rooms only (`NOT_COMPLETED`). First caller creates a rematch room with the same settings (`room_created State`, and the old room gets `rematch_created { roomId, nextRoomId }`); later callers join it (`room_joined State`) while it is waiting and has space. |
| `get_public_games` | none | Replies `public_games` (5.5). No auth needed. |
| `watch_room` | `{ roomId }` | No auth needed. Spectate a room (the `/watch/ROOM` page): the socket joins the room, so it gets every room broadcast an opponent gets (progress, lives, levels, never a group's words before `game_completed`). Replies `watch_state { roomId, serverNow, game: GameView, puzzle: { words } \| null, results \| null, nextRoomId }`, or `{ roomId, error: 'NOT_FOUND' }`. A socket watches one room at a time. |
| `unwatch_room` | `{ roomId }` | Stop spectating (also happens on disconnect). |
| `client_ping` | `{ timestamp }` | Replies `server_pong { timestamp, received }`. |
| `game_completed` | any | Ignored. Clients cannot end games or touch stats. |

Removed: `start_game`, `start_countdown`, `countdown_started`, `duplicate_session`, `category_completed`,
`public_games_update`, the 5 `game_completed` variants and `game_countdown {count: 0}`.

### 5.4 Guesses

`submit_connection { roomId, words, seq }`, checked in this order (none of the rejections cost a life):

| Case | Reply to you | Broadcast to the room |
|---|---|---|
| game not `playing` | `game_error NOT_PLAYING` | |
| you are `completed` | `connection_rejected { seq, reason: 'finished', message }` | |
| you are `out` / 0 lives | `connection_rejected { seq, reason: 'out', message: 'Out of Lives' }` | |
| a word is not on the board, or `words` is malformed | `connection_rejected { seq, reason: 'invalid', message }` | |
| a word is in a group you found | `connection_rejected { seq, reason: 'already_found', message: 'Already found' }` | |
| same 4 words as an earlier guess | `connection_rejected { seq, reason: 'already_guessed', message: 'Already guessed!' }` | |
| correct | `connection_correct { seq, categoryIndex, level, categoryName, words, foundCount, lives }` | `player_progress { playerId, progress (25..100), foundCount, level, foundLevels }`; on the 4th group also `player_completed { playerId, username, timeTaken, lives }` |
| wrong | `connection_incorrect { seq, oneAway, lives, message: 'One away!' \| 'Not quite' }` | `player_lives { playerId, lives }`; at 0 also `player_out { playerId, reason: 'lives' }` |

Only the solver learns a category's name and words. Opponents learn its level. Everyone gets the full solution in
`game_completed`.

### 5.5 Other server -> client events

| Event | Payload | To |
|---|---|---|
| `game_update` | `{ game: GameView }` (ready changes, countdown start/cancel, connection changes) | room |
| `player_joined` / `player_left` / `player_rejoined` | `{ game: GameView, playerId }` | room (joined/rejoined: everyone but you) |
| `game_countdown` | `{ count: 3 \| 2 \| 1 }` | room |
| `countdown_cancelled` | `{ roomId }` | room |
| `game_start` | `{ roomId, startedAt, serverNow, puzzle: { words }, game: GameView }` | room |
| `game_completed` | `Results` (once per game) | room |
| `reconnected_to_game` | `{ roomId, game: GameView }` | you, after `authenticate` |
| `rematch_created` | `{ roomId, nextRoomId }` | old room (players and spectators; the watch page follows it) |
| `spectators` | `{ roomId, count }` | room, whenever someone starts or stops watching. `GameView.watchers` carries the same count. |
| `public_games` | `[{ roomId, hostName, players: [{ username, rating, status, isHost }], playerCount, maxPlayers, isRated, guestOnly, status: 'waiting' }]` (20 newest public waiting rooms) | you (reply), or everyone (debounced 300 ms after a public room is created, joined, left, starts or is deleted; never on guesses) |

### 5.6 Client storage

`localStorage`: `token`, `guestId`, `isGuest` (AuthContext), `dailyGuestId` (daily run id for visitors who are neither
signed in nor guests; separate so it never switches the app into guest mode). `sessionStorage`:
`currentGame` = `{ roomId, status }`. Game state is not stored on the client; a reload re-joins and gets `State`.

---

## 6. REST endpoints

Base `http://localhost:5001`. Auth header is `x-auth-token: <jwt>` (`server/middleware/auth.js:5` also accepts
`Authorization: Bearer <jwt>`). The JWT payload is `{ user: { id } }` and expires after 7 days. Error bodies use `message`,
except login, which uses `msg`.

### `/api/auth` (`server/routes/auth.js`)

| Method & path | Body / params | Response | Used by |
|---|---|---|---|
| `POST /api/auth/register` (`:138`, limit 3/h/IP) | `{ username, email?, password }` | `201 { success, message, requiresVerification: !!email }`; `400 { message: 'User already exists' \| 'Email already in use' }`; `500 { message }` | `AuthContext.js:95` |
| `POST /api/auth/login` (`:242`, limit 5/15min/IP) | `{ usernameOrEmail, password }` | `200 { token }`; `400 { msg: 'Invalid credentials' }`; `400 { msg, requiresVerification: true, email }` if unverified | `AuthContext.js:54` |
| `GET /api/auth/user` (`:298`, auth) | none | the User doc without `password` (see below) | `AuthContext.js:29,157` |
| `GET /api/auth/verify-email/:token` (`:366`) | none | `200 { message: 'Email verified successfully' }`; `400 { message }` | `VerifyEmail.js:19` |
| `POST /api/auth/resend-verification` (`:505`) | `{ email }` | `200 { message }`; `404`/`400`/`500 { message }` | `LoginPage.js:72` |
| `POST /api/auth/forgot-password` (`:419`, limit 3/h/IP) | `{ email }` | `200 { message }`; `404 { message }` | `ForgotPassword.js:24` |
| `POST /api/auth/reset-password/:token` (`:475`) | `{ password }` | `200 { message }`; `400 { message: 'Invalid or expired token' }` | `ResetPassword.js:32` |
| `POST /api/auth/verify-email` (`:314`, auth) | none | `{ message }` (re-sends verification) | unused |
| `GET /api/auth/google` -> `/google/callback` (`:109-133`) | OAuth | redirects to `${CLIENT_URL}/login?token=<jwt>` (`AuthContext.js:229-242` reads it) | `AuthContext.js:211-216`. **Does not work locally** (placeholder client id) |

User object (`server/models/User.js:5-94`): `{ _id, username, email, emailVerified, avatar?, rating (1000), gamesPlayed,
gamesWon (unused), wins, gameHistory: [{ roomId, date, score, completedCategories: number, totalCategories, result:
'solved'|'failed', timeTaken, ratingChange, submissions: [{ words, time, elapsedSeconds, formattedTime, result,
categoryName, oneAway }] }], createdAt }`. Only `password` is excluded, so `verificationToken` / `resetPasswordToken`
fields are returned too when present. (`googleId` is set by the Google strategy but is not in the schema, so it is never stored.)

### `/api/users` (`server/routes/userRoutes.js`)

| Method & path | Body | Response | Used by |
|---|---|---|---|
| `GET /api/users/profile/:username` (`:7`, **auth required**) | none | User (lean, no password) + `winRate` (%); `404 { message }` | `ProfilePage.js:41` |
| `GET /api/users/leaderboard` (`:42`) | none | `[{ _id, username, rating, gamesPlayed, wins }]` (gamesPlayed > 0, rating desc, max 200) | `LeaderboardPage.js:14` |
| `PUT /api/users/update-username` (`:63`, auth) | `{ newUsername }` (3-20 chars `[A-Za-z0-9_]`, not `guest_*`) | `{ success, message, username }`; `400 { message }` | `AuthContext.js:246` |


### `/api/daily` (`server/routes/dailyChallenge.js`)

The daily puzzle is created lazily on the first request per **America/New_York** date (`server/models/DailyChallenge.js`).
The server holds the solution, checks every guess, enforces lives and times the run. A run is a `DailyAttempt`
(`server/models/DailyAttempt.js`), unique per (date, player), which is the once-per-day rule.

Identity: a valid `x-auth-token` (or `Authorization: Bearer`) means a registered player. Otherwise a guest id from the body
(`guestId`), the `x-guest-id` header or `?guestId=` (6-64 chars `[A-Za-z0-9_-]`). Guest ids are never returned.
Guests can mint new ids, so `POST /today/start` is limited to 30 per IP per day for guests.

`Run` = `{ date, status: 'playing' | 'done', startedAt, serverNow, lives, foundGroups: [{ categoryIndex, level,
categoryName, words }], guesses: string[][], result? }`, where `result` (only when done) =
`{ solved, completionTime (s), categoriesFound, livesRemaining, mistakes, solution: [{ categoryIndex, level, name, words }],
history: [{ words, levels: (0-3|null)[4], result, oneAway }], rank, totalPlayers, betterThan (% of other players you
finished ahead of, null when alone) }`.

| Method & path | Body / query | Response |
|---|---|---|
| `GET /api/daily/today` | identity optional | `{ date, puzzle: { words }, stats: { totalAttempts, totalSolves, averageTime, solveRate }, me: Run \| null }` |
| `GET /api/daily/today/me` | identity | `Run`; `404` if not started |
| `POST /api/daily/today/start` | identity | creates the run (clock starts now) or returns the existing one: `Run` |
| `POST /api/daily/today/guess` | identity + `{ words: string[4] }` | `{ result: 'correct' \| 'incorrect' \| 'rejected', reason?, message?, oneAway, group?: { categoryIndex, level, categoryName, words }, lives, done, final: Run.result \| null }`. Rejections (`invalid`, `already_found`, `already_guessed`) cost nothing. `409` if not started or already finished (the finished body includes the `Run`). The run ends at 4 groups or 0 lives and is written to the leaderboard atomically. |
| `GET /api/daily/today/leaderboard?limit=50` | identity optional | `{ date, leaderboard: [{ rank, username, completionTime, solved, categoriesFound, livesRemaining, isMe }], me: (row + rank, totalPlayers, betterThan) \| null, stats }`, sorted by groups found, then time |
| `POST /api/daily/today/submit` | any | `410`: self-reported results are no longer accepted |
| `GET /api/daily/today/ghosts` | none | `{ date, ghosts: [] }` (kept for compatibility) |
| `GET /api/daily/history?limit=7` | none | `[{ _id, date, totalAttempts, totalSolves, averageTime }]` |

### `/api/games` (`server/routes/game.js`) and `/api/ping`

| Method & path | Response |
|---|---|
| `GET /api/games` | the last 20 games as summaries |
| `GET /api/games/:roomId` | one summary or `404`: `{ roomId, status, isPrivate, isRated, guestOnly, maxPlayers, createdAt, startedAt, completedAt, players: [{ playerId, username, isGuest, isHost, status, lives, foundCount, timeTaken, forfeited }], puzzle }`. `puzzle` (with the solution) is `null` until the game is completed. No guest ids. |
| `GET /api/ping` | `{ status: 'ok', timestamp }` |

Dev only (registered by `scripts/server-local.js`, never by `server/index.js`): `GET /__dev/solution/:roomId`,
`GET /__dev/daily-solution`.

---

## 7. Known issues

### Fixed on branch `redesign-game`

| Id | Was | Now |
|---|---|---|
| S1 | ready race left rooms stuck | per-room serial queue; the last ready always sees everyone ready |
| S2 | uncancellable, duplicate countdowns and restarts | one countdown per room (`starting`), cancelled by un-ready or leave, token-checked start; `toggle_ready` refused during play |
| S3 | `VersionError` under concurrent guesses | per-room serial queue, one save per guess; verify checks zero `game_error`s with 3 concurrent bots |
| S4 | found groups could be re-scored | rejected as `already_found`; repeated wrong guesses rejected as `already_guessed` (no life lost) |
| S5 | lives not enforced | lives floor at 0, `out` players cannot submit |
| S6 | guesses stored before the status check | status and player checks happen before anything is stored |
| S7 | 5 `game_completed` shapes | one `Results` payload, sent once |
| S8 | client-callable `game_completed` | ignored (already closed on main) |
| S9 / S10 | no start times, client times dropped | `startTime = startedAt`, server-computed `elapsedSeconds`, `timeTaken`, `outAt`; statuses `playing` / `completed` / `out` |
| S11 | solution sent to clients | words only; categories revealed per solver; solution only in `game_completed`; daily validated server side |
| S12 | no forfeit | disconnect grace (`DISCONNECT_GRACE_MS`) then removal or forfeit; leaving mid-race forfeits; stale races finalised after 30 min |
| S13 | heavy, double-shaped public broadcasts | one shape, debounced, only on lobby changes |
| S16 | dead code | `start_game`, `start_countdown`, `checkForActiveGames`, `server/server.js`, `services/gameService.js`, `utils/gameUtils.js`, `routes/users.js`, `routes/api/users.js` and the hard-coded Desktop path are gone |
| S17 | guest-only not enforced, no code collision check | guests can only join guest-only rooms (and so never rated ones); codes are checked before use |
| C1 | `reconnect` listener never fired | pages re-join when `authed` turns true after every (re)connect |
| C3, C4, C6 | broken listener cleanup, color lookup, `data.results` | rewritten board, race and results views |
| C5 | `alert()` on every error | toasts (`client/src/components/Toast.js`) |

Also: guest ids are no longer sent to other players (they authenticate a guest, so leaking them let anyone act as that
guest); players are identified by `playerId`. Guest display names are now `Guest_` plus 6 characters of a hash of the id
(the old `guest_<ts>` ids all showed as `Guest_guest_`). Rating changes reported to players now equal what is written.

### Still open

- **S14.** Registration without an email stores `email: ''`; a second one returns `500`, and email-less accounts can never
  log in. The UI requires an email, so this is latent. (`server/routes/auth.js`)
- **S15.** Google OAuth fallbacks are dead and the strategy is registered twice (`routes/auth.js`, `config/passport.js`).
- **S17 (rest).** Login (5/15 min) and register (3/h) rate limits hit quickly when testing auth locally; restart the server.
- **S18.** `gameGenerator.js` rewrites the tracked `server/utils/recentlyUsed.json` on every puzzle; locally the wrapper
  suppresses the write.
- The serial queue and countdown timers are in memory, so the server must run as a single instance.
- A player who closes the race page but keeps the site open in another tab stays connected and is not forfeited; the
  other players can still leave, and the race is finalised after 30 idle minutes.
