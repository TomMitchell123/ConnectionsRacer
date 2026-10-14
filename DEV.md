# ConnectionsRacer local dev harness

Everything here runs on your machine. Nothing talks to production: the server uses a throwaway
in-memory MongoDB and placeholder secrets, and the client dev build points at `http://localhost:5001`.
`render.yaml`, `client/.env.production` and every production code path are unchanged.

Line references (`file:line`) are against branch `dev-harness` at the commit that added this file.
The protocol section describes what the code **does**, bugs included. Known issues are listed at the end.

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
5. `require('server/index.js')` unchanged. `dotenv` never overrides variables that are already set.

The database is empty on every start (no users, no games, a freshly generated daily puzzle).

Client env: `client/.env.development` sets `REACT_APP_API_URL` and `REACT_APP_SERVER_URL` to
`http://localhost:5001`. It is only read by `npm start`. `npm run build` uses `.env.production` (Render backend)
and still succeeds; the local URL does not leak into the production bundle.

---

## 2. Bots

`scripts/bot.js` plays as one or more guests over the real socket protocol. It needs the server running.

```bash
node scripts/bot.js --count 3                     # bot 1 creates a public room, bots 2-3 join, all play
node scripts/bot.js                               # 1 bot creates a room, prints ROOM_CODE=XXXXXX,
                                                  #   readies once a 2nd player (you) joins
node scripts/bot.js --room ABC123 --count 2       # 2 bots join the room you created in the browser
node scripts/bot.js --count 4 --delay 4000 --mistakes 2   # slower, makes 2 wrong guesses each
node scripts/bot.js --room ABC123 --no-solution   # random guesses only (will usually lose all lives)
node scripts/bot.js --help
```

| Option | Default | Meaning |
|---|---|---|
| `--server URL` | `http://localhost:5001` (`$SERVER_URL`) | socket server |
| `--room CODE` | none | join this room; without it bot 1 creates one |
| `--count N` | 1 | bots in this process |
| `--delay MS` | 1500 | mean think time between guesses (each wait is jittered 0.5x to 1.5x) |
| `--mistakes N` | 0 | deliberate wrong guesses per bot per game (half are "one away"); 4+ means it runs out of lives |
| `--no-solution` | off | ignore `puzzle.connections` from `game_start` and guess randomly |
| `--wait-players N` | `--count` if > 1, else 2 | creator only: don't ready until the room has N players |
| `--private` | off | `create_room { isPublic: false }` |
| `--ready-jitter MS` | 700 | random stagger before readying; `0` reproduces the ready race (Known issue S1) |
| `--stay` | off | stay connected after the game ends |
| `--timeout SEC` | 600 | give up after this long |
| `--quiet` | off | only key lines |

Bot behaviour: guest ids look like `bot01xxxxxxx`, so they show up as `Guest_bot01x`. A bot readies when it joins.
It plays the server-provided solution (the server sends it, see Known issue S11) in random order, with
`--mistakes` wrong guesses inserted before the last group. It retries a correct group if the server answers with
`game_error` (Known issue S3). It has a watchdog: if everyone is ready but no countdown arrives, it re-toggles
ready (Known issue S1). It exits once `game_completed` arrives and prints `RESULT {json}` per bot.
Exit code 0 means every bot saw the game complete.

To play against bots in the browser: open `http://localhost:3000`, click **Play as Guest**, then
**Create Game**, copy the code, run `node scripts/bot.js --room <CODE> --count 3 --delay 5000`, and click **Ready** last.
Use a private window per human player, because the guest id lives in `localStorage`.

---

## 3. Headless verification

`npm run verify` (`scripts/verify-e2e.js`) boots its own server on :5055. One bot process creates a room and two
more processes join by code. The game must start and complete. It then checks the REST endpoints. Last run:

```
PASS  server boots against in-memory MongoDB
PASS  bot A created a room and printed its code  (LYPXEF)
PASS  3 bots joined the same room
PASS  countdown + game_start reached every bot
PASS  every bot saw game_completed (exit 0)
      Guest_bot01x: 4/4 groups, 3 lives, 5 submissions, 3 game_completed events
      Guest_bot011: 4/4 groups, 2 lives, 7 submissions, 5 game_completed events
      Guest_bot016: 4/4 groups, 4 lives, 4 submissions, 3 game_completed events
      note: 1 game_error(s) during play (retried): Server error processing your submission
PASS  GET /api/games/:roomId reports status=completed
PASS  GET /api/daily/today returns a puzzle  (date=2026-10-14, 16 words / 4 categories)
PASS  POST /api/daily/today/submit ranks a guest
PASS  GET /api/daily/today/leaderboard lists it
PASS  POST /api/auth/register works with stubbed email
PASS  verification link printed by the email stub
PASS  GET /api/auth/verify-email/:token
PASS  POST /api/auth/login returns a token
PASS  GET /api/auth/user with x-auth-token
PASS  GET /api/users/profile/:username
PASS  GET /api/users/leaderboard
verify: 16/16 checks passed
```

`VERIFY_VERBOSE=1 npm run verify` streams server and bot logs.

---

## 4. Data model

### 4.1 Puzzle

Generated by `generateConnectionsGame()` (`server/utils/gameGenerator.js:118-184`) from a random entry of
`client/connections.json` (522 NYT puzzles, 2023-06-12 to 2024-11-14; the last 20 ids are avoided).

```js
puzzle = {
  words:       string[16],     // UPPERCASE, shuffled (Fisher-Yates). All 16 are distinct in the dataset.
  categories:  string[4],      // category names; index i == NYT difficulty level i
                               //   (0 yellow, 1 green, 2 blue, 3 purple; every dataset entry is level-sorted)
  connections: number[4][4],   // connections[i] = indices into words[] for categories[i]  (THE SOLUTION)
}
```

The client colours categories by index: `0 #f5e07e, 1 #a7c268, 2 #b4c3e4, 3 #b283c1`
(`client/src/components/GamePlayUI.js:36-41`). Matching is order-independent with exact word strings
(`validateConnection`, `gameGenerator.js:228-278`). "One away" means exactly 3 of the 4 submitted words are in one category.
The first category checked in index order wins (`:243-273`).

### 4.2 `game` (Mongo document, `server/models/Game.js:85-188`)

What `room_joined`, `player_joined`, `player_left`, `player_rejoined`, `reconnected_to_game`, the `game_completed`
variant at `socketService.js:1234` and `GET /api/games/:roomId` send. It is a full mongoose doc serialised to JSON:

```js
game = {
  _id: string,
  roomId: string,                 // 6 chars [0-9A-Z], Math.random-based (socketService.js:34-36); not collision-checked
  hostId: string | null,          // User _id of a registered host; null when a guest created it
  status: 'waiting' | 'playing' | 'completed',
                                  // schema enum also has 'starting' (never used). join_room also rejects
                                  // 'countdown'/'in_progress' (socketService.js:381) but toggle_ready never sets them;
                                  // status stays 'waiting' during the 3-2-1-0 countdown.
  maxPlayers: 4,
  isPrivate: boolean,             // = !create_room.isPublic
  isRated: boolean,               // false for guest creators. See Known issue S8.
  guestOnly: boolean,             // forced true when a guest creates the room
  players: Player[],              // join order; players[0] is the host unless the host left
  puzzle: { words: [], categories: [], connections: [] },   // empty arrays until game_start
  connectionGroups: [],           // unused
  statsProcessed: false,          // unused
  startedAt?: ISODate,            // set when the game starts
  completedAt?: ISODate,
  createdAt: ISODate, updatedAt: ISODate, __v: number
}

Player = {
  _id: string,
  userId: string | null,          // registered user's _id (string after JSON). null for guests.
  guestId: string | null,         // guest id from `authenticate`; null for registered users
  username: string,               // registered username, or `Guest_${guestId.substring(0,6)}` for guests
  status: 'not-ready' | 'ready' | 'completed',
                                  // enum also has 'playing', but the live start path never sets it, so players stay
                                  // 'ready' all game and become 'completed' once they find all 4 (socketService.js:1199)
  isHost: boolean,
  score: number,                  // +100 per correct submission (socketService.js:1166)
  lives: number,                  // starts at 4, -1 per incorrect submission; not floored at 0
  completedCategories: string[],  // category NAMES (Mongo). get_game_state converts them to indices (see 5.3)
  submissions: [{ _id, words: string[], time: ISODate, result: 'correct'|'incorrect',
                  categoryName?: string, oneAway?: boolean }],
                                  // client submissionTime is NOT stored (no schema field); see Known issue S10
  categoryTimes: {},              // unused
  completedAt?: ISODate, finishTime?: ISODate,
  startTime?: ISODate             // never set in the live flow (Known issue S9)
}
```

Guest identity is `guestId` and registered identity is `userId`. Every server event that carries a `playerId` uses
`socket.userId`, which is the guestId for guests and the JWT `user.id` for registered users. So to find "me",
compare `playerId` with `guestId` or `user._id`. For player rows, use `player.guestId ?? player.userId`.

---

## 5. Socket.IO protocol

Server: `server/services/socketService.js` (all lines below refer to it unless a file is named).
Connect with `io('http://localhost:5001', { path: '/socket.io/', transports: ['websocket','polling'] })`
(`client/src/contexts/GameContext.js:28-35`). CORS origin is `CLIENT_URL` (`server/index.js:26-33`).
There are no acks. Every reply is a separate event. Most handlers require a prior `authenticate` on the same socket and
otherwise emit `game_error { message: 'Authentication required' }`.

### 5.1 Lifecycle at a glance

```
connect -> authenticate -> authenticated
  host:   create_room  -> room_created                         (+ public_games / public_games_update broadcasts)
  others: join_room    -> room_joined ; room gets player_joined
  each:   toggle_ready -> room gets game_update (every toggle)
  when every player is 'ready' (checked inside the toggle that made it so):
          room gets game_countdown {count:3}, {count:2}, {count:1}, {count:0}  (1 s apart)
          then game_start { roomId, puzzle }                    (status -> 'playing', startedAt set)
  play:   submit_connection -> me: connection_correct | connection_incorrect (+ player_out)
                               room: player_progress + category_completed | player_lives
                               room: player_completed (my 4th group)
  end:    when every player is 'completed' or has lives <= 0 -> game_completed (several times, see 5.4)
```

### 5.2 Client -> server events

| Event | Payload | Handler | Who uses it today | Effect / replies |
|---|---|---|---|---|
| `authenticate` | `{ token }` (registered) **or** `{ isGuest: true, guestId }` | `:97-178` | `GameContext.js:41,43`; `AuthContext.js:272` (token only); `GameRoomPage.js:111,113` | Sets `socket.userId` (JWT `user.id` or the guestId) and `socket.isGuest`. Replies `authenticated { userId, isGuest }` (`:161`) or `auth_error { message }` (`:113,151,176`). Registered: if another socket is already mapped to this user it gets `duplicate_session { message }` (`:130`). Registered users already in a game (in-memory `usersInGames`) also get `reconnected_to_game { roomId, game }` (`:171`). Guests never get it. `guestId` is any string you choose; there is no server-side check. |
| `create_room` | `{ isPublic?: bool = true, isRated?: bool = false, guestOnly?: bool = false }` | `:237-341` | `GameContext.js:220` (HomePage sends `{ isPublic, isRated }`) | Creates the game with the creator as host (`not-ready`). Replies `room_created { roomId, game }` (`:310`). This `game` is a **subset**: `{ roomId, isPrivate, isRated, guestOnly, status:'waiting', players }`. Guests get `guestOnly=true`, `isRated=false`. Broadcasts `public_games` (formatted, if public) and `public_games_update` (raw) to everyone. Error: `game_error 'Error creating room'`. Does not check whether you are already in a room. |
| `join_room` | `{ roomId }` | `:344-533` | `GameContext.js:287`; `GameRoomPage.js:40,117` | Per-room in-process lock. Errors (`game_error.message`): `'Server busy, please try again'`, `'Authentication required'`, `'You are already in a game. …'` (registered only), `'Game not found'`, `'Game has already started'`, `'Game is full'`, `'Could not join game - it may be full or started'`, `'Failed to join game'`. If you are already a player it is a rejoin: `room_joined { roomId, game }` to you (`:429`) and `player_rejoined { game, playerId }` to the others (`:432`). Otherwise it appends you as `not-ready` with 4 lives. Replies `room_joined { roomId, game }` (`:509`, full doc) and sends `player_joined { game, playerId }` to the others (`:512`). Public rooms also get the `public_games` broadcast. `guestOnly` is not enforced here. |
| `leave_room` | `{ roomId }` | `:536-675` | `GameContext.js:312` (after a 2 s delay) | Removes you (`$pull`). Deletes the game if it is empty, otherwise promotes `players[0]` to host. The whole room **including you** gets `player_left { game, playerId }` (`:624`). You get `leave_room_confirmed { roomId, success }` (`:547,572,661,671`), which the client ignores. It also broadcasts `public_games`. It works during play too. The leaver stops counting toward completion, but completion is only re-evaluated on the next `submit_connection`. |
| `toggle_ready` | `{ roomId }` | `:678-785` | `GameRoomPage.js:207` | Flips your status `ready` <-> `not-ready`. The room gets `game_update { game: { roomId, isPrivate, isRated, guestOnly, status, players } }` (`:715`). If **all** players are now `ready` (1 player is enough) it starts a 1 s interval: `game_countdown { count }` for 3,2,1,0, then it generates the puzzle, sets `status='playing'` and `startedAt`, and sends `game_start { roomId, puzzle }` (`:739-767`). It also broadcasts `public_games` + `public_games_update`. Errors: `'Game not found'`, `'Player not found in game'`, `` `Failed to update ready status: ${msg}` ``. There is no status guard and no lock (Known issues S1, S2). |
| `get_game_state` | `{ roomId }` | `:904-1055` | `GameRoomPage.js:169`; `GamePlayUI.js:62,548` | Also `socket.join(roomId)`. Replies `game_state` (see 5.3). Errors: `'Game not found'`, `'Error retrieving game state'`. |
| `submit_connection` | `{ roomId, words: string[4], submissionTime: number }` (seconds since the client timer started) | `:1058-1406` | `GamePlayUI.js:405-409` | Appends a submission (always saved first, `:1108-1112`), then requires `status==='playing'` (`'Game is not in playing state'`). **Correct**: you get `connection_correct { categoryIndex, categoryName, words }` (`:1175`, `words` in canonical connection order). The room gets `player_progress { playerId, progress }` (`:1182`, progress = found/4*100 = 25/50/75/100) and `category_completed { playerId, categoryIndex, categoryName, words }` (`:1188`). On your 4th group the room also gets `player_completed { playerId, username, score, timeTaken, submissions }` (`:1211`). **Incorrect**: lives -1. You get `connection_incorrect { message, oneAway }` (`:1283`). `message` is `'one away!'`, `'Not a valid connection'` or `'One or more words not found in puzzle'`. The room gets `player_lives { playerId, lives }` (`:1289`). At 0 lives you also get `player_out { message:'You are out of lives' }` (`:1296`). Then comes the `game_completed` logic (5.4) and a global `public_games_update` on every submission (`:1328-1332`). Errors: `'Authentication required'`, `'Game not found'`, `'Player not found in this game'`, `'Server error processing your submission'` (frequent under concurrency, Known issue S3). The `'You already found this category'` reply (`:1149`) can never fire (S4). Lives are not enforced (S5). |
| `rejoin_room` | `{ roomId, guestId }` | `:788-878` | `GameContext.js:58`, which never fires (Known issue C1) | For players already in the room: `room_joined { roomId, game, message:'Rejoined game successfully' }` (`:851`) and `player_rejoined` to the others. Errors: `'Game not found'`, `'Game already in progress or completed'`, `'You were not in this game'`, `'Error rejoining game'`. |
| `get_public_games` | none | `:881-901` | `GameContext.js:66,301`; `HomePage.js:33` | Replies `public_games` with **raw** docs (see 5.3). Error `'Failed to fetch public games'`. |
| `client_ping` | `{ timestamp: ISOString }` | `:1755-1760` | `GameContext.js:171` every 4 min | Replies `server_pong { timestamp, received }`. |
| `start_game` | `{ roomId }` | `:1464-1550` | unused | An older start path: countdown payload is `{ countdown }` (not `count`). It sets players to `playing`/`startTime`. Do not build on it. |
| `start_countdown` | `{ roomId }` | `:1724-1752` | unused | Sets `status:'countdown'` (not in the schema enum) and emits `countdown_started { roomId }`. Dead code. |
| `game_completed` | `{ roomId }` | `:1553-1721` | unused by the client; **any client can send it** | Marks the game completed, **forces `isRated=true`** (`:1581`), applies ratings, increments stats and history for registered players, and emits `game_completed` (variant E). Known issue S8. |
| `confirm_session` | `{ confirmed }` | **no handler** | `AuthContext.js:280` | Ignored. |

### 5.3 Server -> client events

"Listener" is where the current client handles the event; "none" means nobody listens.

| Event | Payload | Emitted at | To | Listener |
|---|---|---|---|---|
| `authenticated` | `{ userId: string, isGuest: boolean }` | `:161` | you | `GameContext.js:78` (log) |
| `auth_error` | `{ message }` | `:113,151,176` | you | `GameContext.js:82` (alert) |
| `duplicate_session` | `{ message }` | `:130` | your older socket | none |
| `room_created` | `{ roomId, game: { roomId, isPrivate, isRated, guestOnly, status:'waiting', players: Player[] } }` | `:310` | you | `GameContext.js:87` -> stores game, navigates to `/game/:roomId` |
| `room_joined` | `{ roomId, game: Game, message? }` | `:429, 509, 851` | you | `GameContext.js:92` (store + navigate), `GameRoomPage.js:73` |
| `player_joined` | `{ game: Game, playerId }` | `:512` | room except you | `GameRoomPage.js:43` |
| `player_rejoined` | `{ game: Game, playerId }` | `:226, 432, 858` | room except you | `GameRoomPage.js:122` |
| `player_left` | `{ game: Game, playerId }` | `:624` | whole room (leaver included) | `GameContext.js:132`, `GameRoomPage.js:48` |
| `leave_room_confirmed` | `{ roomId, success: boolean }` | `:547,572,661,671` | you | none |
| `reconnected_to_game` | `{ roomId, game: Game }` | `:171` (`:220` is in the never-called `checkForActiveGames`) | you (registered only) | `GameRoomPage.js:126` |
| `game_update` | `{ game: { roomId, isPrivate, isRated, guestOnly, status, players: Player[] } }` | `:715` | room | `GameRoomPage.js:52` |
| `game_countdown` | `{ count: 3 \| 2 \| 1 \| 0 }` (legacy `start_game` path sends `{ countdown }`) | `:740` (`:1485`) | room | `GameRoomPage.js:94` (overlay shows `count`, cleared by `game_start`) |
| `game_start` | `{ roomId, puzzle: Puzzle }` (**includes `connections`, the solution**) | `:757` (`:1535`) | room | `GameRoomPage.js:98` (status->playing, store puzzle); `GamePlayUI.js:314` (timer) |
| `game_state` | see below | `:989` | you | `GameRoomPage.js:140`, `GamePlayUI.js:86, 586` |
| `connection_correct` | `{ categoryIndex: 0-3, categoryName, words: string[4] }` | `:1175` | you | none (the client uses `category_completed`) |
| `connection_incorrect` | `{ message: string, oneAway: boolean }` | `:1283` | you | `GamePlayUI.js:262` (shake, "one away!" toast) |
| `player_progress` | `{ playerId, progress: 25 \| 50 \| 75 \| 100 }` | `:1182` | room | `GamePlayUI.js:157` (stored, not rendered) |
| `category_completed` | `{ playerId, categoryIndex, categoryName, words: string[4] }` | `:1188` | room | `GamePlayUI.js:196` (badges for everyone; found row for me) |
| `player_lives` | `{ playerId, lives: number }` | `:1289` | room | `GamePlayUI.js:165` |
| `player_out` | `{ message: 'You are out of lives' }` | `:1296` | you | none (the client derives this from `player_lives`) |
| `player_completed` | `{ playerId, username, score, timeTaken: null, submissions: Submission[] }` (`timeTaken` is NaN, so null on the wire, S9) | `:1211` | room | `GamePlayUI.js:322, 529` (stop my timer) |
| `game_completed` | 5 variants, see 5.4 | `:1234,1249,1312,1351,1352,1684,1902` | room / you | `GamePlayUI.js:318, 334, 348, 522` |
| `game_error` | `{ message: string }` | many (see 5.2) | you | `GameContext.js:97` (alert on **every** error), `GameRoomPage.js:107`, transient listeners in `GameContext.js:269` |
| `public_games` | **two shapes** on one event, see below | `:87` (broadcast to **all** sockets), `:896` (reply) | everyone / you | `GameContext.js:118` |
| `public_games_update` | `{ games: Game[] }` (raw docs, `isPrivate:false, status:'waiting'`, `hostId` and `players.userId` populated as `{_id, username}`; the "all ready" filter is not applied) | `:332, 780, 873, 1332` | **all** sockets | `GameContext.js:159` (replaces the list) |
| `server_pong` | `{ timestamp: ISOString, received }` | `:1756` | you | `GameContext.js:179` |
| `countdown_started` | `{ roomId }` | `:1733` | room | none (dead path) |

**`game_state`** (`:989-1049`) is the only event that carries per-player found groups and `startedAt`:

```js
{
  roomId,
  game: {
    ...Game,                          // full doc: puzzle (with solution), status, startedAt, hostId/players.userId populated
    players: [{                       // re-mapped (fields beyond these are dropped)
      userId: string | null,          // _id even when populated
      guestId: string | null,
      username: string,               // guests always `Guest_${guestId.slice(0,6)}`
      status, isHost,
      lives: number,                  // defaults to 4
      completedCategories: number[],  // category INDICES (names converted)
      submissions: [{ words, time, elapsedSeconds, formattedTime: 'MM:SS.t' | '--:--', result, categoryName, oneAway }]
                                      // only for the requesting player; [] for everyone else
    }],
    foundGroups: [{ categoryIndex, categoryName, words: string[4] }]   // the requesting player's found groups
  }
}
```

**`public_games`, shape A**: broadcast by `broadcastPublicGames()` (`:41-91`). It covers public `waiting` games that do not
have all players ready:
`[{ roomId, hostName, players: [{ username, rating, status, isHost }], playerCount, isRated, guestOnly, status: 'waiting' }]`.
**Shape B**: the reply to `get_public_games` (`:886-896`). It is up to 10 raw `Game` docs, newest first, with no "all ready" filter.
The HomePage table reads `roomId, players[].isHost/username, players.length, maxPlayers, status, guestOnly, isRated`,
which works with both shapes (`maxPlayers` falls back to 4).

### 5.4 `game_completed` variants

The server can emit `game_completed` up to 5 times for one game, with different payloads. A client should treat the **first**
one as "game over" and use the last variant that has `players` for the final standings:

| Var | Payload | Emitted | When |
|---|---|---|---|
| A | `{ game: Game, players: [{ userId, guestId, username, score, lives, completedCategories: string[] (names), timeTaken: undefined }] }` | `:1234` to room | the submission that completes the last player |
| B | `{ roomId }` | `:1249` to the submitter only | same moment (the comment says it "triggers the handler", but it does not) |
| C | `{ players: [same as A] }`, **no roomId** | `:1312` to room | the last player runs out of lives |
| D | `{ roomId }` | `:1351` to room, and `:1352` again to the submitter | after the last player completes |
| E | `{ roomId, isRated, players: [{ userId, guestId, username, isGuest, completedCategories: string[], lives, timeTaken: number \| null, submissions }] }` | `:1902` (`handleGameCompletion`, called from `:1396`) to room, or `:1684` | finally, after stats and ratings are written for registered players |

Observed in a 3-guest game (last finisher's socket): A, B, D, D, E. Other sockets: A, D, E.
Completion rule: every player `status==='completed'` or `lives <= 0` (`:1220-1222, 1301-1303, 1357-1378`).
There is no timer and no forfeit.

### 5.5 Client storage the current UI relies on

`localStorage`: `token`, `guestId`, `isGuest`, `shuffle-<roomId>`, `foundGroups-<roomId>`, `submissions-<roomId>`,
`timer-start-<roomId>`, `daily-*-<date>`. `sessionStorage`: `currentGame` (GameContext). A guest id is
`Math.random().toString(36).substring(2)` (`AuthContext.js:134`) or `guest_<ts>_<rand>` (`AuthContext.js:192`,
`DailyChallengePage.js:20`).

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

The daily puzzle is created lazily on first request per **America/New_York** date (`server/models/DailyChallenge.js:46-63`).
The client validates guesses itself against `puzzle.connections`, then submits a self-reported result.

| Method & path | Body / query | Response | Used by |
|---|---|---|---|
| `GET /api/daily/today` (`:7`) | none | `{ date: 'YYYY-MM-DD', puzzle: { words, categories, connections, difficulty: 'medium' }, stats: { totalAttempts, totalSolves, averageTime, solveRate } }` | `DailyChallengePage.js:65` |
| `POST /api/daily/today/submit` (`:42`) | `{ username, guestId, completionTime: seconds, solved: bool, categoriesFound: 0-4, livesRemaining, submissions: [{ words, time: number, result, categoryName }] }` + optional `x-auth-token` (when it is valid, guestId is ignored) | `{ success, rank, totalPlayers, percentile, stats }`; `400 { message: 'Already submitted today', existingResult }`; `400` if no guestId/token | `DailyChallengePage.js:398` |
| `GET /api/daily/today/leaderboard?limit=50` (`:169`) | none | `{ date, leaderboard: [{ rank, userId, guestId, username, completionTime, solved, categoriesFound, livesRemaining }], stats }` (sorted by categoriesFound desc, then time asc) | `DailyChallengePage.js:160, 423` |
| `GET /api/daily/today/ghosts` (`:30`) | none | `{ date, ghosts: [] }` (kept for compatibility) | unused |
| `GET /api/daily/history?limit=7` (`:220`) | none | `[{ _id, date, totalAttempts, totalSolves, averageTime }]` | unused |

### `/api/games` (`server/routes/game.js`) and `/api/ping`

| Method & path | Response | Used by |
|---|---|---|
| `GET /api/games` (`:29`) | the last 20 Game docs (any status), populated | unused by the client (handy for debugging) |
| `GET /api/games/:roomId` (`:45`) | Game doc (with puzzle and solution) or `404` | unused by the client (`verify-e2e.js` uses it) |
| `GET /api/ping` (`server/routes/pingRoutes.js:4`) | `{ status: 'ok', timestamp }` | `client/src/utils/pingService.js:33` (every 5 min) |

---

## 7. Known issues

Found while building the harness. **None were fixed** because none block local play (the bot works around S1 and S3).
"Reproduced" means observed against the local server.

### Server

- **S1. `toggle_ready` race leaves a room stuck.** The handler does `findOne`, mutates, then `save()`, with no lock (`socketService.js:686-729`). If two
  players ready up within a few ms, each handler sees the other as `not-ready`, both save, and no handler sees "all ready",
  so the countdown never starts. Reproduced 3/3 with `bot.js --count 2 --ready-jitter 0`, and once with the normal 700 ms
  jitter. Recovery is to un-ready and re-ready (the bot's watchdog does this automatically).
- **S2. The countdown can't be cancelled and can run twice.** `toggle_ready` neither sets a countdown status nor checks
  `status` (`:678-768`). Un-readying during the 3-2-1 does not stop the game. Readying again starts a **second**
  countdown, which sends **two `game_start` events with different puzzles**. The DB keeps the last one, so clients holding the
  first puzzle get valid groups rejected. Reproduced (2 `game_start`, 2 distinct puzzles). The same applies mid-game,
  because players stay `ready` all game, so two `toggle_ready`s restart the game with a new puzzle.
- **S3. Concurrent submissions throw `VersionError`.** `submit_connection` does load, `push`, `save()` up to 4 times per
  submission (`:1068-1112, 1134, 1172, 1208, 1264, 1280`). Any two players submitting at nearly the same moment conflict
  on the doc version, and one gets `game_error 'Server error processing your submission'`. The submission is recorded, but the life
  is not deducted (or the correct group is not credited). Reproduced in about 1 in 3 games at 300 ms bot delay
  (`VersionError: No matching document found for id … modifiedPaths "players.1.lives"`).
- **S4. The duplicate-category check never matches.** It compares `categoryIndex` with `completedCategories`, which stores
  names (`:1145-1146` vs `:1159-1160`). Resubmitting a found group awards +100 again and re-emits
  `connection_correct`/`player_progress`/`category_completed` (and `player_completed` if 4). Reproduced: score 200
  after submitting the same group twice.
- **S5. The server doesn't enforce lives.** `submit_connection` has no lives check, so lives go negative and a player with 0 lives can
  still find groups and win. Only the client guards it (`GamePlayUI.js:388-389`).
- **S6.** Submissions are saved before the `status === 'playing'` check (`:1108-1119`), so guesses after the game ends are
  stored and then rejected.
- **S7. `game_completed` is emitted up to 5 times with 4 payload shapes** (section 5.4). The comment at `:1247` assumes
  `socket.emit` invokes the server's own handler. It does not.
- **S8. The client-callable `game_completed` handler is a stats and rating exploit.** Any socket can emit
  `game_completed { roomId }` (`:1553`). The handler forces `isRated = true` "for testing" (`:1581`), applies rating
  changes and increments `gamesPlayed`/`wins` and history for every registered player, and can be repeated.
- **S9.** `player.startTime` is only set by the unused `start_game` path (`:1519-1525`), so in the live flow
  `player_completed.timeTaken` is `NaN` (null on the wire) and history `timeTaken` is null. Player `status` never
  becomes `playing`.
- **S10.** The client's `submissionTime` is dropped: `Game.players.submissions` has no `elapsedSeconds` field
  (`server/models/Game.js:153-163`). `game_state` recomputes it from `time - startedAt` instead.
- **S11. The solution is sent to clients.** `game_start` and `game_state` include `puzzle.connections`. `/api/daily/today`
  does too, and the daily result is self-reported and trusted (`dailyChallenge.js:42-166`). `bot.js` uses this. A redesign
  that moves validation fully server-side would need protocol changes.
- **S12. No forfeit or timeout.** A game only ends when every player completes or runs out of lives. Guests are never removed on
  disconnect (`:1409-1461`), so one closed tab blocks completion for everyone until the 2-hour cleanup (`:1951-2007`).
- **S13. `public_games` has two shapes and the broadcasts are heavy.** The same event carries formatted objects (`:87`) and raw docs (`:896`).
  `public_games_update` (raw) goes to **every connected socket** after every create, join, toggle and **every submission**
  (`:1328-1332`), each time with a DB query.
- **S14. Registration without an email is broken.** `register` stores `email: ''` (`routes/auth.js:170`), which a sparse unique
  index still indexes, so the second email-less registration returns `500` (reproduced). Email-less accounts are also
  `emailVerified: false`, so they can never log in (`:259`). The UI requires an email, so this is latent.
- **S15. Google OAuth fallbacks are dead.** `process.env.CLIENT_URL+"/login" || '…'` (`routes/auth.js:118,127,130`) is always
  truthy (`"undefined/login"` when unset). `GoogleStrategy` is registered twice (`config/passport.js:5` and `routes/auth.js:52`),
  and the second one overrides the first.
- **S16. Dead or broken code.** `start_game` (`:1464`, emits `{countdown}`), `start_countdown` (`:1724`, writes the non-enum
  status `countdown` and reads the nonexistent `game.isPublic`), `checkForActiveGames` (`:181`, never called),
  `server/server.js` (requires the missing `./routes/games`), `server/services/gameService.js` (no imports),
  `server/routes/users.js` and `server/routes/api/users.js` (not mounted), and a hard-coded
  `/Users/tommitchell/Desktop/...` path (`gameGenerator.js:80`).
- **S17.** `join_room` doesn't enforce `guestOnly` (the HomePage only hides the button). Room codes aren't collision-checked
  (a collision fails with `'Error creating room'`). Rate limits (login 5/15 min, register 3/h) hit quickly when testing
  auth locally. Restarting the local server resets them.
- **S18.** `gameGenerator.js:64-71` rewrites the tracked `server/utils/recentlyUsed.json` on every puzzle. On Render's
  ephemeral disk this resets every deploy. Locally the wrapper suppresses the write.

### Client (relevant to the redesign)

- **C1.** `GameContext.js:49` listens for `reconnect` on the socket. In socket.io-client v4 that event fires on
  `socket.io` (the Manager), so the handler never runs and `rejoin_room` is never sent. Re-auth still happens because
  `connect` fires on reconnect.
- **C2. Two sockets per tab.** `AuthContext.js:263-289` opens a second connection (authenticates only with a token) that listens for
  `forced_disconnect` and emits `confirm_session`. Neither exists on the server. For logged-in users, its `authenticate`
  triggers `duplicate_session` (unhandled) on the other socket.
- **C3. GamePlayUI's listener handling is broken.** It removes listeners without handler references: `socket.off('game_state')` (`:629`),
  `off('game_completed')`/`off('player_completed')` (`:537-538, :344-345`) and `off('game_start')` (`:344`). These strip
  other components' listeners, for example GameRoomPage's `game_state`. The main effect depends on `categoryColors`, an object
  literal recreated every render (`:36-41, :352`), so it re-subscribes on every render. Each cleanup also adds a
  `game_completed` listener that is never removed (`:348-350`), so listeners leak.
- **C4.** `categoryColors[categoryIndex % categoryColors.length]` (`GamePlayUI.js:140`) is always `undefined` (it is an object).
- **C5.** Every `game_error` and `auth_error` triggers `alert()` (`GameContext.js:84, 99`), on top of the per-page handlers.
- **C6.** `handleGameCompleted` reads `data.results` (`GamePlayUI.js:296-312`), which no server variant sends. Results
  are rendered from local state.
- **C7.** `LeaderboardPage.js:14` uses `REACT_APP_API_URL || ''`, a relative URL when unset. It is fixed locally by `.env.development`.
- **C8. Unused modules:** `components/GameRoom.js`, `GameResults.js`, `PlayerList.js`, `ConnectionsGrid.js`,
  `RegisterForm.js`, `utils/socketTest.js`, `utils/api.js`, `services/api.js` (whose default base URL already ends in `/api`, so it
  would double it), `utils/resetPassword.js`. `PrivateRoute` is imported but never used.
