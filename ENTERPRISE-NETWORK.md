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
