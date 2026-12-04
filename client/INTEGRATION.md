# FreeMessenger and the Free apps (FreeCore)

The Free apps (FreeMaps, FreeMusic, FreeVideo, FreeNotes, FreeGames, ...) live at
`/FreeCore/<App>/` on the **same origin** as FreeMessenger (`/FreeMessenger/`).
This file is the messenger side of the integration protocol. The FreeCore side
(code, tests and the full rules) is `FreeCore/core/messenger.js` and the
"Messenger integration" section of `FreeCore/core/README.md`.

## Ground rules

- Same origin means FreeCore pages *could* read our `fm.*` localStorage keys and
  our IndexedDB. They don't, and FreeCore's tests check it; but our side must still
  never put keys, message text or usernames anywhere FreeCore is meant to read.
  The only shared surfaces are the ones below.
- FreeCore never sends a message. Everything that arrives from FreeCore (a share
  URL, a picked card, a bridge chat token) ends in the composer or a picker, and
  **the user taps Send**.
- Every card is validated on arrival, on both sides, every time: from the URL, from
  a pick, and in every received message (a peer can craft any payload).

## 1. Rich share cards

FreeCore opens:

```
/FreeMessenger/?share=<plain text>&card=<base64url(UTF-8 JSON)>[&to=<chat token>]
```

Card (`v: 1`): `{ v, app, kind, title, subtitle?, route, data? }`.

Validation (copy `validateCard` from `FreeCore/core/messenger.js`, or import it at
runtime from `/FreeCore/core/messenger.js`; same rules either way):

- `app`: a Free app id (`hub music maps video weather books notes photos games math tools`), never `messenger`.
- `kind`: `/^[a-z][a-z0-9-]{0,23}$/`.
- `title` (required, ≤ 120) / `subtitle` (≤ 160): text only; newlines, control,
  invisible and bidi-override characters removed.
- `route`: `#/` + `[A-Za-z0-9-._~!$&'()*+,;=:@%/?]*`, ≤ 512, not `#//`, valid
  %-escapes, no control characters, backslashes, script/data/blob/file schemes or
  `://` after decoding.
- `data`: flat, ≤ 16 keys `/^[A-Za-z][A-Za-z0-9_]{0,23}$/` not on
  `Object.prototype`; values string ≤ 200 / finite number / boolean / null.
- Raw ≤ 4 KB before parsing, clean JSON ≤ 2 KB. Build a fresh object; never keep
  the incoming one.

Behaviour:

- Old builds read only `share`: the composer gets `"Title · Subtitle\nOpen in FreeX: https://…"`. Nothing breaks.
- New builds: if `card` validates, **ignore `share`** and use
  `cardToText(card)` as the message text (so the text can't contradict the card).
  Send `{ kind: "text", text, fc: card }`. The field is `fc` because `card`
  already means a contact card. Old receivers drop `fc` (`cleanExtras` is a
  whitelist) and show the text.
- Rendering: a bubble with the app's icon and colour (from a hard-coded copy of the
  app registry, never from the card), title, subtitle and an **Open in FreeX**
  button whose URL is `<registry path for app> + route`, built here. Never use a
  URL from the card or the text. All text goes in with `textContent`.
- No server link preview for a message with `fc` (the card is the preview; it also
  avoids the home server fetching a FreeCore page).
- `to=<token>`: preselect that chat in the "Send to…" picker (still shown, still
  confirmed). An unknown or expired token is ignored.

## 2. Invites

| Invite | Messenger work |
|---|---|
| FreeGames challenge / pass-and-play | none: a card; optional: show `data.score` as "Beat 4,200" |
| FreeMaps place / meet here | none: a card |
| FreeMusic station, song, playlist | none: a card |
| FreeArithmetic practice challenge | none: a card |
| FreeNotes calendar event | card `kind: "event"` with `data: { start, end, allDay, where, tz }`; render date and time; button **Add to my calendar** opens the card's route (FreeNotes shows the event and saves only after the user confirms there) |
| FreeVideo watch together (synced start link) | none: a card |
| FreeVideo watch together, live over the chat | phase 3: ephemeral `fc-sync` (below) |
| FreeMusic listen along (synced) | phase 3: same channel as watch together |
| FreeMaps live location | ephemeral `fc-sync` with `app: "maps"` and a `loc` message type: "Live location over fc-sync" below (opt-in, per chat, time-limited) |
| FreeGames play together, live in a chat (Four Up, Flipside, Checkers, Mancala) | ephemeral `fc-sync` with `app: "games"` and `move` / `state` / `sync` / `ctl` message types: "Play together over fc-sync" below (opt-in, per chat, two players) |

### Ephemeral sync: watch together / listen along (phase 3, `fc-sync`)

The FreeCore half is built: `startSync` / `joinSync` / `syncMedia` /
`validateSync` in `FreeCore/core/messenger.js`, used by FreeVideo
(`livesync.js`) and FreeMusic (`listenalong.js`); the rules are in
`FreeCore/core/README.md`, "Messenger integration", section 5. This replaces the
earlier sketch that relayed FreeVideo `peerMessage`s: the relayed object is now
the sync message below, for both apps.

**What the messenger does, exactly:**

1. **Recognise a live card.** A card (`validateCard`) with `app` `"video"` or
   `"music"` and `data.sync` matching `/^[A-Za-z0-9_-]{16,32}$/` starts a live
   session `sid = data.sync`. (FreeVideo: `kind: "watch"`, route
   `#/watch/<source>/<id>?t=<pos>&sync=<sid>`; FreeMusic: `kind: "listen"`, route
   `#/album/<id>?sync=<sid>&track=<n>` or `#/radio/station/<uuid>?sync=<sid>`;
   both `data.live: true`.) The route already carries the same `sid`, so old
   builds still open the app, which asks the user to Join and then reports
   "waiting" because nothing relays.
2. **Bind it to the chat, only on a user action.** Keep bindings in memory (or
   `sessionStorage`), never in `fm.*` storage, backups or the server; forget them
   after 12 h.
   - **Host:** when the user sends such a card in chat C (they tapped Send, as
     for every card), bind `{ sid, app, chat: C, role: "host" }`.
   - **Guest:** on a received live card show **Join** (label: "Watch together" /
     "Listen along") next to **Open in FreeX**. Tapping it asks first:
     *"Watch together with ‹chat name›? While this chat is open, FreeMessenger passes
     play, pause, seeking and speed between your FreeVideo and theirs. Nothing else
     is shared."* [Cancel] [Join]. On Join, bind `{ sid, app, chat: C, role:
     "guest", hostMember: <the card's sender> }` and open `<registry path for app>
     + route` (built here, as for Open in FreeX). The app shows its own Join too:
     nothing is joined until the user taps it there. **Open in FreeX** on its own
     does not bind. No Join on forwarded cards (the forwarder isn't the host).
3. **Local channel.** Listen on `new BroadcastChannel("fc-sync")`. From the app
   tab come `{ v: 1, type: "hello" | "join" | "state" | "leave", sid, app, from,
   seq, at, host, ... }` messages. Validate every one with `validateSync(msg, {
   now: Date.now() })` (copy it into `fccard.js` like `validateCard`, or import it
   from `/FreeCore/core/messenger.js`; same rules either way):
   - exactly these keys, any other key (including `__proto__`, `constructor`)
     refuses the message: common `v` (1), `type`, `sid`, `app` (`video`/`music`),
     `from` (`/^[A-Za-z0-9_-]{8,32}$/`), `seq` (safe integer ≥ 0), `at` (epoch ms,
     within 10 min of our clock), `host` (boolean, optional); `state` adds `t`
     (0–1e7), `playing` (boolean), `rate` (0.25–4, refused outside), `track`
     (integer 0–9999, optional); `hello` adds optional `item`
     (`/^[A-Za-z0-9\-._~!$&'()*+,;=:@%/]{1,200}$/`) and `route` (`cleanRoute`);
   - ≤ 1 KB of JSON, refused before parsing; the result is a fresh object, relay
     that, never the original.
4. **Answer the app (local only).** To every valid `hello` and `join`, and
   whenever a bound session's state changes (chat switched, chat closed, ended),
   post `{ v: 1, type: "relay", sid, app, status }` on the channel:
   `"ready"` = bound to the chat that is open now and relaying; `"waiting"` = not
   bound (card not sent / not joined yet) or its chat isn't the open one;
   `"ended"` = the session ended here (the app ends it too). Never send a
   `relay` message to the chat. If no messenger tab answers, the app shows
   "Open FreeMessenger to watch together / listen along" with a button that opens
   `/FreeMessenger/`; when it opens, answer the app's next hello (within 5 s).
5. **App → chat.** For each valid message whose `sid` is bound and whose chat C
   is the open chat (the active conversation in this tab; drop everything while
   another chat or no chat is open): send
   `sendPayload(C, { kind: "fc-sync", app, sid, m }, true)` exactly like the
   Loft's `{ kind: "loft" }`: ephemeral, never stored, no notification, no
   unread count, no chat-list preview, no search entry, no link preview, not
   forwarded, not in backups. `m` is the validated copy; add nothing to it (no
   username, no text). Rate limit per `sid`: ≤ 10/s (the app already stays well
   under; drop the excess, keeping the newest `state`). Groups: to the group, as
   the Loft does.
6. **Chat → app.** A received payload must be exactly `{ kind, app, sid, m }`
   (whitelist it like `cleanExtras`), ≤ 1.5 KB, and:
   - `m` passes `validateSync(m, { now: Date.now() })`, with `m.sid === sid` and
     `m.app === app`;
   - `sid` is bound to *this* chat and this chat is the open one (else drop);
   - `m.host === true` only from the binding's `hostMember` (guest side); on the
     host's own side no chat member may send `host: true` (drop it), since the
     host is this device;
   - ≤ 30/s per sender and ≤ 60/s per chat (drop the excess);
   then `bc.postMessage(validatedCopy)`. Never show these in the chat. Anything
   else is dropped silently.
7. **End.** A session ends when: the user taps **End** (show a small strip in
   the chat, "Watching together · End" / "Listening along · End", while it is
   bound and open; recommended), the chat is closed for good (left, deleted,
   blocked), the user signs out, a `leave` arrives from the app tab, the app tab
   sends nothing for 30 s (it says hello every 5 s), or (guest side) the host's
   `leave` arrives from the chat. On end: forget the binding and post
   `{ v: 1, type: "relay", sid, app, status: "ended" }`. Switching to another chat
   is not an end: drop both ways and post `"waiting"`; switching back posts
   `"ready"`.
8. **Tests to add here** (with the FreeCore vectors): `validateSync` parity with
   `FreeCore/core/messenger.js` (`tools/test-sync.test.mjs` has hostile messages
   and a 20,000-case fuzz to reuse); relay only for a bound sid in the open chat;
   Join asks before binding; `host: true` from a non-host member dropped; rate
   limits; `relay` statuses on hello / chat switch / end; 30 s silence ends; no
   `fc-sync` payload ever reaches storage, notifications or the chat list.

A stand-in relay used in FreeCore's headless check (two isolated browser
contexts, a 0–500 ms "chat" delay) behaved like steps 3–6 and kept host and guest
within 0.5 s; FreeCore's `tools/test-sync.test.mjs` has the same relay in Node
(`fakeMessenger`) as a reference.

### Live location over fc-sync (FreeMaps, `app: "maps"`)

The FreeCore half is built (2026-12-04): `startLocShare` / `joinLocShare` /
`validateLoc` / `validateRelayed` in `FreeCore/core/messenger.js`, used by
FreeMaps (`liveloc.js`); the rules are in `FreeCore/core/README.md`, "Messenger
integration", section 6. It deliberately reuses the `fc-sync` relay above: same
channel, same `hello` / `join` / `leave`, same `relay` answers and statuses, same
`{ kind: "fc-sync", app, sid, m }` payload. FreeCore's `validateSync`,
`SYNC_APPS` and `SYNC_TYPES` did not change (the parity test in
`tests/fcsync.test.mjs` still passes), so watch together / listen along are
untouched. **Until the messenger makes the changes below, it ignores every
`app: "maps"` message** (its `validateSync` refuses them) and FreeMaps shows
"Open FreeMessenger to share your live location": nothing leaks, it just doesn't
work yet.

**Exactly what `fcsync.js` (and its wiring in `app.js`) must change:**

1. **A second validator.** Copy `validateLoc` from `FreeCore/core/messenger.js`
   (or import it): `v` 1; `app` exactly `"maps"`; `type` one of `hello`, `join`,
   `loc`, `leave`; common keys as for sync (`sid`, `from`, `seq`, `at` within
   10 min, `host` boolean); `hello` may add `until`; `loc` requires `host: true`,
   `lat` finite −90…90, `lon` finite −180…180, `acc` finite 0…5000 and `until`;
   `until` is a safe integer with `at < until ≤ at + 8 h + 60 s`; ≤ 512 characters
   of JSON, refused before parsing; any other key refuses the message; the result
   is a fresh object with `lat` / `lon` rounded to 5 decimals and `acc` =
   `max(5, ceil(acc))`. Then, everywhere the relay validates a message from the
   app tab or the chat (`fromApp`, `fromChat`, the `leave` built in `end`), use
   `validateRelayed(x, opts) = validateSync(x, opts) || validateLoc(x, opts)`.
   Keep `validateSync`, `SYNC_APPS`, `SYNC_TYPES` as they are.
2. **The app list the relay itself accepts** becomes `RELAY_APPS = ["video",
   "music", "maps"]` in `cleanSyncPayload` (payload `app`), `validateRelay` (our
   own answers and other messenger tabs'), and `restore()` (stored bindings).
3. **Live card.** `liveCard(card)` also accepts a valid card with `app: "maps"`,
   `kind: "location"`, `data.sync` matching `/^[A-Za-z0-9_-]{16,32}$/` and
   `data.until` a number with `now < until ≤ now + 8 h + 10 min`; it returns
   `{ sid, app: "maps", card, until }`. FreeMaps' card: title "Live location",
   route `#/live?sync=<sid>&until=<ms>`, `data: { sync, live: true, until }`. It
   contains no position.
4. **Bindings carry `until`** for maps (from the card): `tick()` ends a maps
   binding at `until` (as well as the existing 12 h / silence rules), and
   `restore()` drops one whose `until` has passed. Store `until` with the
   binding in `sessionStorage` like `since`.
5. **Labels and the confirm.** `joinLabel("maps")` = **"See live location"**;
   `barLabel("maps")` = **"Sharing live location"** (host) / **"Seeing live
   location"** (guest). Join asks first: *"See ‹chat name›'s live location?
   While this chat is open, FreeMessenger passes their position from their
   FreeMaps to yours until ‹until, local time›. Your own location isn't
   shared."* [Cancel] [Join], then opens `<registry path for maps> + route` as for
   the other live cards (FreeMaps asks once more before it shows anything). No
   Join on forwarded or own cards, as today.
6. **Nothing else changes.** Host binds on Send of the card (including one that
   came back through the Apps drawer; FreeMaps keeps that window open, see
   `returnCard(card, { stay: true })`); app → chat only for the bound sid in the
   open chat, ephemeral (`sendEphemeral`, the Loft's path: never stored, no
   notification, no unread count, no chat-list preview, no search entry, not in
   backups, not forwarded); chat → app only `host: true` from the binding's
   `hostMember` (a guest's own app tab can't send `loc` at all: `validateLoc`
   refuses `loc` without `host: true`, and the existing "on a guest's device the
   app tab is never the host" rule drops it); same rate limits (FreeMaps sends at
   most one `loc` per 5 s, so ≤ 10/s is never hit); `leave` / End / sign-out /
   chat closed end it as today.
7. **Tests to add** in `tests/fcsync.test.mjs`: `validateLoc` parity with
   FreeCore on `tools/test-liveloc.test.mjs`'s hostile vectors and fuzz;
   `validateSync` still refuses every maps message; a maps live card binds with
   its `until`, and the binding ends at `until`; `loc` relayed only from the host
   member; FreeCore's real `startLocShare` / `joinLocShare` through two relays
   (the viewer follows, Stop and expiry end both).

FreeCore's headless check used a stand-in relay that does exactly 1–6 (two
isolated browser contexts, a 0–500 ms "chat" delay): the viewer's marker
followed the sharer, Stop, expiry and closing the sharer's tab each ended both
sides, and the viewer never sent a position.

### Play together over fc-sync (FreeGames, `app: "games"`)

Done on both sides (2026-12-04). FreeCore: `startGameSync` / `joinGameSync` /
`resumeGameSync` / `validateGame` / `validateRelayed` in
`FreeCore/core/messenger.js`, the rules and `Match` in
`FreeCore/FreeGames/lib/together.js`; see `FreeCore/core/README.md`, "Messenger
integration", section 7. Same relay as above: same channel, same `hello` /
`join` / `leave`, same `relay` answers and statuses, same `{ kind: "fc-sync",
app, sid, m }` payload. Watch together, listen along and live location are
unchanged.

**Messages** (`validateGame(x, { now })` in `fcsync.js`, a copy of FreeCore's:
strict, never throws, a fresh object; `tests/fcsync.test.mjs` runs both on
FreeCore's hostile vectors and a 20,000-case fuzz):

| Field | Rule |
|---|---|
| `v`, `sid`, `from`, `seq`, `at`, `host` | as for watch together |
| `app` | exactly `"games"` |
| `type` | `hello`, `join`, `move`, `state`, `sync`, `ctl`, `leave` |
| `game` | one of `GAME_IDS` (`fourup`, `flipside`, `checkers`, `mancala`); required in `move` / `state` / `sync` / `ctl`, optional in `hello` / `join` |
| `r` | round (rematch number), integer 0–999; required in `move` / `state` / `sync` / `ctl` |
| `n` | moves played so far in the round, integer 0–9999 |
| `mv` | the move: 1–16 parts of `[0-9a-z]{1,3}` joined by `.`, ≤ 48 characters |
| `h` | 8 lowercase hex: the position's hash |
| `st` | `state` only: the whole position, `[0-9a-z,.:]`, ≤ 640 characters |
| `first` | `"host"` or `"guest"` |
| `resigned` | `state` only, optional: `"host"` or `"guest"` |
| `act` | `ctl` only: `resign`, `rematch`, `accept`, `decline` |
| who | `state` only with `host: true`; `sync` only with `host: false`; `move` / `ctl` from either |
| size | ≤ 1 KB of JSON, refused before parsing; any other key, or a missing required one, refuses it |

`validateRelayed(x) = validateSync(x) || validateLoc(x) || validateGame(x)`;
`RELAY_APPS = ["video", "music", "maps", "games"]` (payload `app`, relay answers,
stored bindings).

**What the messenger does for games:**

1. **Live card.** `liveCard(card)` accepts a valid card with `app: "games"`,
   `kind: "play"`, `data.sync` a session id, `data.game` one of `GAME_IDS` and
   `data.first` `"host"` or `"guest"` (FreeGames' `togetherCard`: "Play Four Up
   with me", route `#/together/<game>?sync=<sid>&first=<side>`) and returns
   `{ sid, app: "games", card }`. The binding keeps the game id (from
   `card.data.game`) for the strip. No Play button on forwarded or own cards.
2. **Binding.** The host binds on Send (also a card that came back through the
   Apps drawer); a guest on **Play** → confirm → **Join**, which opens the card's
   FreeGames route (FreeGames asks once more before it joins).
3. **Two players only (the guest-member lock).** On the host's device a game
   message without `host: true` goes to the app tab only from one chat member:
   the first member who sends one (a `leave` doesn't count) becomes the
   binding's `guestMember`; anyone else's game messages are dropped, whatever
   `from` they claim. The lock is stored with the binding in `sessionStorage`
   like `hostMember` (`=` in a one-to-one chat, else the member's index in the
   group: never a username), so a reload of the messenger tab keeps it; a
   stored lock that no longer resolves to a member drops the binding. On a
   guest's device every game message without `host: true` is dropped (a guest
   hears only the host). `host: true` only from the card's sender, as before.
   The locked guest's `leave` (their End) also ends the host's binding: there
   is nobody else to play.
4. **Rate limits.** `move`, `ctl` and `sync` are events, like `hello` / `join` /
   `leave`: counted, never refused or coalesced. Only `state` (a whole
   position, host only) is coalesced to the newest when over 10/s. From the
   chat, the existing ≤ 30/s per sender and ≤ 60/s per chat.
5. **Reload and long thinks.** The game tab sends `hello` every 5 s whatever
   happens on the board, so the silence rule (150 s for games and live location, which often run in background tabs that Chrome slows; 30 s otherwise) only fires when the tab is
   really gone; a reload of the game tab sends no `leave` and resumes the same
   session within seconds, so the binding stays.
6. **Labels.** `joinLabel("games")` = **"Play"**; `syncIcon` 🎲;
   `barLabel("games", role, game)` = **"Playing Four Up (host)"** (host) /
   **"Playing Four Up"** (guest), **"Playing"** without a known game. Confirm:
   *"Play ‹Game› with ‹chat name›? While this chat is open, FreeMessenger passes
   your moves between your FreeGames and theirs."* [Cancel] [Join]. Game names:
   Four Up, Flipside, Checkers, Mancala.

Tests (`tests/fcsync.test.mjs`, section 6): `validateGame` / `validateRelayed`
parity with FreeCore, the card, no coalescing of moves, the lock (also across
a reload), and FreeCore's real game sessions with FreeGames' `Match` through two
of these relays in a group: all four games to the end, a third member unable to
move for either player, resign / rematch, a long think, a reload of the game tab
and of the messenger tab, and End from either side.

## 3. Presence bridge (what FreeCore may see)

Publish **only** this, to `localStorage["fc-messenger-bridge"]` and
`new BroadcastChannel("fc-messenger-bridge").postMessage({ type: "status", status })`:

```js
{ v: 1, at: Date.now(), signedIn: true, unread: <total unread, integer>,
  chats: [{ t: "<token>", name: "<display name>", avatar: "data:image/…;base64,…" }] } // optional, ≤ 8
```

- When: on sign-in/out, when the total unread count changes, and when the recent
  chat list changes (debounced, e.g. 1 s).
- `unread`: the same total as the app badge (muted chats follow the badge rule).
- `chats` only when the user turned on **Settings → Free apps → Show recent chats in
  the Free apps** (default **off**). `t` is a random per-device token (12+ chars of
  `[A-Za-z0-9_-]`) mapped to the chat id in our own memory/storage; not the
  username, regenerated on sign-out. `name` is the nickname or display name (≤ 40).
  `avatar`: only a small `data:image/(png|jpeg|webp);base64` (≤ 24 KB), else
  leave it out (FreeCore shows an initial).
- Never publish: usernames, keys, message text or previews, per-chat counts,
  contacts, group members, call state, anything from `fm.*`.
- **Settings → Free apps → Let the Free apps see that I'm signed in and how many
  unread messages I have** (default on). Turning it off removes the key and posts
  `{ type: "status", status: { v: 1, off: true } }`; the "recent chats" option
  depends on it.
- FreeCore treats the bridge as hostile anyway (clamps, text only, safe avatars).

Links FreeCore makes from it: `/FreeMessenger/?action=new` (exists),
`/FreeMessenger/?to=<token>` (new: open that chat, or ignore an unknown token).

## 4. Apps drawer (pick mode)

1. In a chat, **Apps** lists the Free apps (registry copy). Tapping one opens
   `<app path>?pick=1&return=messenger&pid=<id>#/` with `window.open`, where `id`
   is 16–64 random `[A-Za-z0-9_-]` (`crypto.getRandomValues`). Remember
   `{ id, chat, opened: Date.now(), win }`.
2. Listen on `BroadcastChannel("fc-pick")` and `window` `message` events. Accept only:
   - `message` events with `event.origin === location.origin` and
     `event.source === win`;
   - `{ type: "fc-pick", v: 1, id, card }` with the pending `id` (single use) within
     10 minutes; `card` must pass `validateCard`;
   - `{ type: "fc-pick-cancel", v: 1, id }` ends it quietly.
   Everything else is ignored. The window closing without a result (poll
   `win.closed`) or the timeout ends it.
3. Put the card in the composer of the chat that opened the drawer as a preview
   (title, app, remove button). **The user taps Send.** Never send on arrival.

`requestPick()` in `FreeCore/core/messenger.js` is a working reference for this side.

## Phase 3 work list (messenger)

1. Read `&card=` in `sharedTextFrom` / `takeShare` / `rememberShare` (keep it across
   sign-in like `share`); validate; if valid use `cardToText(card)` as the text and
   carry the card into `putInComposer` (draft attachment, removable).
2. Outgoing: add `fc` to the payload in `deliver()` (and forwarding); skip the
   server link preview when `fc` is set.
3. Incoming: `cleanExtras` → `if (validCard(p.fc)) out.fc = validCard(p.fc)`; render
   the card bubble (registry icon/colour, title, subtitle, Open in FreeX) in the chat,
   the chat list preview (`"🗺 Big Ben"`), search and notifications (title only).
4. `?to=<token>` support (preselect in "Send to…", or open the chat for a bare link).
5. The presence bridge publisher + the two settings + clearing on sign-out.
6. The Apps drawer + pick listener (section 4).
7. Event cards: date/time line, **Add to my calendar** button.
8. Ephemeral `fc-sync` relay for watch together / listen along (the steps in
   "Ephemeral sync" above); FreeMaps live location on the same relay ("Live
   location over fc-sync").
9. Tests: the FreeCore card vectors (`FreeCore/tools/test-messenger-bridge.test.mjs`
   has hostile routes and payloads to reuse), receiving a hostile `fc`, the bridge
   never containing a username or message text, pick id/origin/timeout checks.

## Phase 3 status (messenger side)

Code: `fccard.js` (the messenger's own copy of the card rules and app registry,
chat tokens, bridge publisher, pick receiver; no DOM, no network) and the "Free
apps" section of `app.js`. Tests: `node --test tests/fccard.test.mjs` (runs this
copy and `FreeCore/core/messenger.js` on the same vectors and 4000 fuzz cases
when FreeCore sits next to this repo; skips only those parity tests otherwise).

- Done: 1 (`?share=&card=`, kept across sign-in in `fm.pendingShareCard`), 2
  (`fc` in `deliver()` and forwarding, no link preview), 3 (`cleanExtras` keeps
  only `Fc.messageCard(p.fc)`, an object, on `kind: "text"`; card bubble; the
  card's own text is hidden under it, any other text is shown; chat list,
  notifications and search use `"🗺 Title"` / the text), 4 (`?to=`), 5 (bridge:
  `{ v, at, signedIn, unread, chats? }`, refreshed every minute while open,
  rewritten when `at` is 5 min old; Settings → Free apps; cleared on sign-out and
  on a signed-out load), 6 (attach menu → **From a Free app**), 7 (event cards).
- Chat tokens live in `fm.fcTokens` (20 random characters each), so they go with
  the account on sign-out. Recent chats only list chats with a name the user chose
  (nickname, display name, group name); a chat known only by its username is left
  out. Avatars: `data:image/(png|jpeg|webp);base64` ≤ 24 KB, else none.
- A card from the composer is sent as its own message (`text: cardToText(card)`,
  `fc`); anything typed next to it goes first as a normal message. Card messages
  can't be edited (the text would stop matching the card).
- Event cards: `data.start` / `data.end` are a number (ms) or an ISO date /
  date-time; `tz` an IANA zone (shown when valid); `allDay`, `where`. The button is
  **Add to my calendar** when the card's app is `notes`, else **Open in FreeX**.
- Not done: 8, `fc-sync`. The transport fits (the Loft's ephemeral messages), but
  nothing on the FreeCore side speaks `BroadcastChannel("fc-sync")` yet (no
  FreeVideo/FreeMusic code announces a `sid` or relays `peerMessage`s), so there
  is nothing to relay to and nothing to test against. When FreeVideo/FreeMusic add
  the app half, the messenger half is: accept `{ kind: "fc-sync", app, sid, m }`
  only in the active chat for a session the user started or accepted, re-check `m`
  with FreeVideo's `peerMessage` rules (a copy here, like `fccard.js`), relay both
  ways at ≤ 30/s, stop on chat close, tab close or 30 s of silence.
- Update (FreeCore, 2026-12-04): the FreeCore half of 8 now exists (`fc-sync`
  sessions in FreeVideo and FreeMusic) and the relayed object is the sync message
  in "Ephemeral sync" above, not a `peerMessage`. The messenger half is steps 1–8
  there.
- Done (messenger, 2026-12-04): 8, `fc-sync`, in `fcsync.js` (its own copy of
  `validateSync`, the relay as a small state machine with no DOM) and the
  "Watch together / listen along" part of the Free apps section of `app.js`.
  Host binds on Send of a live card (not in notes to yourself or broadcast
  lists); guest binds on **Watch together** / **Listen along** → confirm →
  **Join** (no button on forwarded or own cards). Sent with `sendEphemeral`
  (the Loft's path, to every member of a group); received only as ephemeral
  messages from a member of an existing chat, handled before anything that
  stores, notifies or creates a group. Bindings live in memory and this tab's
  `sessionStorage` (`fc-sync.bindings`), written with the opaque chat tokens
  (and `=` / a member index for the host), never usernames; cleared on
  sign-out. A binding the app tab has never spoken to yet (the guest hasn't
  tapped Join in the app) gets 10 minutes instead of 30 s. On **End** (and
  sign-out) the chat also gets a `leave` with this side's app `from` and the
  next `seq`, so a host's End ends the guests' sessions too. If another
  messenger tab on this device said `ready` for a session in the last 12 s,
  an unbound tab doesn't answer that session's hellos with `waiting`.
  Tests: `node --test tests/fcsync.test.mjs` (parity with FreeCore on its
  hostile vectors and 20,000 fuzz cases, relay rules, and FreeCore's real
  `startSync` / `joinSync` / `syncMedia` through two of these relays).
- Update (FreeCore, 2026-12-04, later): FreeMaps live location is built on the
  FreeCore side and reuses this relay with `app: "maps"` and a `loc` message
  type. The messenger changes it needs are listed in "Live location over
  fc-sync" (section 2); not done yet on this side.
- Done (messenger, 2026-12-04): FreeGames play together (`app: "games"`) on the
  same relay: "Play together over fc-sync" (section 2).
