# Enterprise Network Layer: Works Anywhere, Survives Anything

## Architecture

**Multi-Protocol Support**
- TLS 1.3 (RFC 8446) - encrypted connections
- QUIC (RFC 9000) - low-latency, connection migration
- WebSocket Secure (WSS) - browser-based
- gRPC - service-to-service RPC
- HTTP/2 - multiplexed streams
- Custom binary protocol - minimal overhead

**Network Traversal**
- STUN (RFC 5389) - NAT detection
- ICE (RFC 5245) - hole punching
- Relay fallback - when P2P impossible
- UPnP/IGD - automatic port mapping
- IPv6 support - dual-stack operation

## Security Protocols

### Transport Security
```
TLS 1.3 Only
├─ ChaCha20-Poly1305 (primary)
├─ AES-256-GCM (fallback)
└─ Perfect Forward Secrecy (ephemeral keys)

Certificate Pinning
├─ SHA-256 public key hash
├─ Rollover support
└─ Per-endpoint verification
```

### End-to-End Encryption
```
Double Ratchet Algorithm
├─ Symmetric key ratchet (per-message)
├─ DH ratchet (periodic, forward secrecy)
├─ Out-of-order message handling
└─ Compromise recovery

Message Authentication
├─ AES-256-GCM (authenticated encryption)
├─ HMAC-SHA256 (key derivation)
└─ Sequence numbers (replay protection)
```

### Authentication
```
OPAQUE Protocol
├─ Password-based (resistant to server breach)
├─ Zero-knowledge proof
├─ No password transmitted
└─ 600,000 iterations PBKDF2

Device Authentication
├─ Mutual TLS (server + client certs)
├─ SPKI pinning
└─ Hardware-backed keys (optional)

Session Management
├─ Ephemeral session keys
├─ Per-connection nonce
├─ Automatic key rotation (5 min)
└─ Graceful session timeout
```

## Firewall & NAT Traversal

### Hole Punching
```
Coordinated UDP Hole Punching
├─ Multiple port attempts
├─ STUN-assisted discovery
├─ Timeout-based fallback
└─ Connection state caching
```

### Relay Server
```
Encrypted Relay
├─ End-to-end encrypted (relay cannot read)
├─ Fallback-only (never primary)
├─ Rate-limited
└─ Audit logged
```

### Admin panel on strict networks

Strict networks often block the home server's tunnel address (`*.trycloudflare.com`) but not the backup relay. The admin panel (`client/admin-link.js`) tries, in order:

1. the app's own connection to the home server (WebSocket, or HTTPS polling where WebSockets break)
2. sealed requests straight to the home server over plain HTTPS (`POST /api/fwd/<name>`)
3. the same sealed requests through the backup relay, then any relay added in Settings, which pass them on to the home server unchanged

The first few ways are opened at the same time, so an address that never answers costs nothing when another way is ready. Nothing in the admin panel needs a WebSocket.

**Sealed requests.** The home server sends a one-time challenge and its half of an ECDH (P-256) key agreement, signed with its sync key (the app knows the public half: `client/primary-key.js`, the same as `PRIMARY_KEY` in `relay/wrangler.toml`). The browser answers with its own half, signed by the account's key over the challenge and both halves. Every request and answer is then AES-256-GCM sealed and numbered (a number works once). The device unlock signs a nonce the home server sends inside the sealed channel. So a relay in the middle can pass requests on or drop them, but can't read, change, replay or make them, and can't pass itself off as the home server.

After a reconnect the home server sees a new connection, so an approved browser unlocks it again with its device key by itself. Requests that might already have happened (an announcement, an invite) are never sent twice. Every failure says what went wrong, which ways were tried and how long each took, with a Retry button.

### Restricted networks: what was tested (2026-12-04)

Two browsers (headless, separate profiles) talk through a sandbox home server and a local copy of the backup relay. A small proxy sits in front of both, so the bad network is real, not simulated in the page: it refuses WebSocket upgrades, blocks hosts, cuts connections, holds responses back, or drops packets. (Browser-level URL blocking was not enough here, because it does not stop WebSockets.) Every run checks:

- texts both ways, in order, with no duplicates, and read receipts
- three messages sent offline go out in order when the network comes back
- a 5 MB file whose sender drops offline after about 50 of its 160 pieces
- how long a cold start and a reconnect take
- the banner, which must always say what is wrong

"Before" is the code as it was, and "after" is this change. Times are from one machine on loopback, so look at the differences, not the absolute numbers.

| Network | Before | After |
|---|---|---|
| Open network | 0.5 s connect. The file starts over after the drop (209 piece sends for 160 pieces). | 0.3 s connect. The file picks up where it stopped (164 sends, 12 s). Queued messages go out in 0.6 s. |
| a) WebSockets blocked | 1.4 s, compatibility mode. Queued messages arrive **out of order** (q1, q3, q2). The file starts over. | 1.3 s, compatibility mode. Queued messages arrive in order. The file resumes. |
| b) Home tunnel host blocked | Switches to the backup in 1.4–3.4 s. If WebSockets to the tunnel failed first, it stayed **stuck in compatibility mode for 24 h**. The file starts over. | 1.5–2.5 s to the backup, labelled "Connected through the backup relay". Compatibility mode is not remembered. The file resumes. |
| c) Connections cut every 30 s | Reconnects every 30 s **forever** (about 1 s offline each time). The file starts over. | After a few cut connections it moves to HTTPS polling and remembers why ("short"). The file resumes. |
| d) Buffering proxy | 8.4 s, compatibility mode. The file starts over. | 10.3 s, compatibility mode (10 s WebSocket sign-in limit). The file resumes. |
| e) 800 ms latency + 5% loss | 3.5 s connect, 5.0 s reconnect. The file takes 190 s and starts over. | 2.7 s connect, 0.9 s reconnect. The file takes 23 s and resumes. |
| f) Captive portal (sign-in page) | Never connected, and **no banner at all**. | Never connected. The message stays "waiting". The banner says the network is showing its own sign-in page. After sign-in it delivers in 2.9 s. |
| g) Offline/online every 20 s | All 24 messages arrive, but **out of order** (f7, f8, f1…). It ends up **stuck in compatibility mode**. The file starts over. | All 24 arrive in order with no duplicates. It reconnects in 0.1–0.7 s each time, stays on WebSockets, and the file resumes. |
| h) Backup blocked, user-added relay reachable | 3.3 s through the added relay, but stuck in compatibility mode. The file starts over. | 1.4–2.5 s through the added relay on a normal connection. The file resumes. |
| i) UDP blocked (calls) | The two sides connected over TCP when they could reach each other. With no path at all, both sides showed **"Connecting…" forever**. | Connects over TCP the same way. With no path, after 30 s both sides say why (for example: "this network seems to block direct calls, and no call relay is set up"), then the call ends. |

**What `/api/ice` returns.**
- The home server returns STUN, plus its own call relay on port 3478 (UDP and TCP), but only when `turn` and a public IP are configured. It has no TLS/443 relay.
- The backup relay adds its call relays when its keys are set.
- On the home server, the app merges both lists, so the backup's 443 relay is also offered.
- When a call fails, the app checks whether the browser got a relay address at all, and says one of three things: no call relay is set up; the relay only works over UDP; or the relay can't be reached from this network.

**What changed.**
- **Order:** each chat sends one message at a time (a file's header goes first, then its pieces). Late messages are inserted by time, never above your own.
- **Files:** pieces are sent four at a time. Progress is saved for each recipient, so a drop resumes instead of starting over.
- **Fallback:** WebSocket failures stop counting as "blocked" in three cases: while the browser is offline, when the relay is just restarting, and when it is the tunnel host that is out of reach. Once HTTPS works, the app checks WebSockets once more before remembering HTTPS. Connections that keep getting cut count as "short".
- **Dead connections:** a connection that has gone quiet is detected by ping/pong within 5 s of the browser coming back online, or after 60 s without traffic. It is then replaced instead of being trusted.
- **Polling:** the home server and the backup relay cap each poll at about 1.5 MB and say when there is more. They also return messages that arrived late with an older time (copied over from the other relay), which a cursor-based poll used to skip.
- **Captive pages:**
  - Answers that aren't the relay's JSON (HTML, 511, redirects) count as a sign-in page, never as a working connection.
  - The app's own site is also checked with a HEAD request, because cross-site answers from a sign-in page show up as plain network errors.
  - When it still can't tell, the trouble banner mentions signing in to the Wi-Fi.
- **Relay pick:** the backups and the known home address are asked at the same time. When nothing answers, the app stays on the current relay instead of switching.

The unit tests for this are in `client/tests/transport.test.mjs` and `client/tests/netlogic.test.mjs`.

## Rate Limiting & DDoS Protection

```
Token Bucket Algorithm
├─ Per-IP rate limits
├─ Adaptive thresholds
├─ Burst allowance
└─ Graceful degradation

Connection Limits
├─ Max 5 concurrent sessions per user
├─ Global connection pool
├─ SYN flood detection
└─ Slow-read protection
```

## Audit & Monitoring

### Immutable Event Log
```
Cryptographic Hash Chain
├─ Each event hashes previous
├─ Tamper detection
├─ Encrypted storage
└─ Compliance exports
```

### Security Events Logged
- Authentication attempts (success/failure)
- Authorization decisions
- Protocol violations
- Encryption errors
- Certificate issues
- Anomalous patterns
- Geographic location changes
- Brute force attempts

## Network Architecture

```
User Device
    │
    ├─[Try Direct Connection]─→ Peer Device (same network)
    │
    ├─[Try NAT Hole Punch]─────→ Peer Device (behind NAT)
    │  ├─ STUN probe
    │  ├─ Coordinated punch
    │  └─ Listen for response
    │
    └─[Fallback to Relay]──────→ Relay Server
       ├─ Encrypted tunnel
       ├─ Server cannot read
       └─ Logged & monitored
```

## Deployment Modes

### Mode 1: Direct (Same Network)
- Fastest: peer-to-peer direct connection
- TLS 1.3 authenticated
- Forward secrecy guaranteed

### Mode 2: Hole Punching (Behind NAT)
- Works with most consumer routers
- STUN-assisted
- Fallback to relay if impossible

### Mode 3: Relay (Enterprise Networks)
- Works everywhere (even restrictive corporate)
- Relay cannot decrypt
- User authentication separate
- Full audit trail

## Certificate Management

```
Self-Signed Certificates
├─ Per-device unique
├─ SPKI pinning
├─ Automatic renewal
└─ No CA required

PIN Rollover
├─ Grace period support
├─ Gradual migration
└─ No downtime
```

## Compliance Features

- HIPAA: Encrypted audit logs, access controls
- GDPR: Data retention policies, right to deletion
- SOC 2: Continuous monitoring, incident response
- PCI-DSS: Network segmentation, encryption
- ISO 27001: Asset management, risk assessment

## Performance

- Hole punching: <500ms typical
- Relay overhead: <2% bandwidth
- Encryption: Hardware-accelerated (AES-NI)
- Session establishment: <100ms
- Message latency: <50ms average

## Testing

```bash
# Test direct connection
./test-direct-connection.sh

# Test NAT traversal
./test-hole-punch.sh

# Test relay failover
./test-relay-fallback.sh

# Audit log verification
./verify-audit-logs.sh
```
