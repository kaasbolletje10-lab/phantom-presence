// Phantom Presence Server
// Tracks every active Phantom Stand instance (host + every stand alt) so the
// in-game Owner tab can list them with a Join button.
//
// Endpoints:
//   POST /heartbeat  body: { username, userId?, displayName?, placeId, jobId, placeName?, role? }
//   GET  /active     -> { users: [ { username, displayName, userId, placeId, jobId, placeName, role, ageSeconds } ] }
//   POST /leave      body: { username } -> removes the user
//   GET  /health     -> uptime + counts
//   GET  /           -> human-readable status page

const express = require('express');
const app = express();

app.use(express.json({ limit: '64kb' }));

const STALE_MS        = 60 * 1000;
const CLEANUP_MS      = 15 * 1000;
const HEARTBEAT_HINT  = 20 * 1000;

const users = new Map();
let stats = { heartbeats: 0, leaves: 0, expired: 0, activePolls: 0 };

function key(user) {
  return String(user.placeId || '') + '/' + String(user.jobId || '');
}

function expireStale() {
  const now = Date.now();
  for (const [lk, u] of users) {
    if (now - u.lastSeen > STALE_MS) {
      users.delete(lk);
      stats.expired += 1;
      console.log('[EXPIRE] ' + u.username + ' (last seen ' + Math.floor((now - u.lastSeen) / 1000) + 's ago)');
    }
  }
}

setInterval(expireStale, CLEANUP_MS);

function publicUser(u) {
  return {
    username:      u.username,
    displayName:   u.displayName || u.username,
    userId:        u.userId || 0,
    placeId:       u.placeId,
    jobId:         u.jobId,
    placeName:     u.placeName || '',
    role:          u.role || 'stand',
    ageSeconds:    Math.floor((Date.now() - u.lastSeen) / 1000),
    lastSeenEpoch: Math.floor(u.lastSeen / 1000),
  };
}

app.post('/heartbeat', (req, res) => {
  const b = req.body || {};
  const username = String(b.username || '').trim();
  if (!username) return res.status(400).json({ ok: false, error: 'Missing username' });
  if (!b.placeId || !b.jobId) return res.status(400).json({ ok: false, error: 'Missing placeId/jobId' });

  const lk = username.toLowerCase();
  const existing = users.get(lk);
  const prevKey = existing ? existing.placeJobKey : null;
  const newKey  = key(b);

  if (existing && prevKey && prevKey !== newKey) {
    console.log('[HOP] ' + username + ': ' + prevKey + ' -> ' + newKey);
  }

  users.set(lk, {
    username:    username,
    displayName: b.displayName ? String(b.displayName) : username,
    userId:      b.userId ? Number(b.userId) : (existing ? existing.userId : 0),
    placeId:     String(b.placeId),
    jobId:       String(b.jobId),
    placeName:   b.placeName ? String(b.placeName) : (existing ? existing.placeName : ''),
    role:        b.role ? String(b.role) : (existing ? existing.role : 'stand'),
    placeJobKey: newKey,
    lastSeen:    Date.now(),
  });

  stats.heartbeats += 1;
  res.json({ ok: true, you: publicUser(users.get(lk)), nextHeartbeatMs: HEARTBEAT_HINT });
});

app.get('/active', (req, res) => {
  stats.activePolls += 1;
  const now = Date.now();
  const out = [];
  for (const [lk, u] of users) {
    if (now - u.lastSeen > STALE_MS) {
      users.delete(lk);
      stats.expired += 1;
      continue;
    }
    out.push(publicUser(u));
  }
  out.sort((a, b) => {
    if (a.role === 'host' && b.role !== 'host') return -1;
    if (a.role !== 'host' && b.role === 'host') return 1;
    return a.username.localeCompare(b.username);
  });
  res.json({ users: out, serverTime: Date.now(), heartbeatHintMs: HEARTBEAT_HINT });
});

app.post('/leave', (req, res) => {
  const b = req.body || {};
  const username = String(b.username || '').trim();
  if (!username) return res.status(400).json({ ok: false, error: 'Missing username' });
  const lk = username.toLowerCase();
  if (users.has(lk)) {
    users.delete(lk);
    stats.leaves += 1;
    console.log('[LEAVE] ' + username);
  }
  res.json({ ok: true });
});

app.get('/health', (req, res) => {
  res.json({
    ok: true,
    uptime: process.uptime(),
    stats,
    activeUsers: users.size,
    staleMs: STALE_MS,
    heartbeatHintMs: HEARTBEAT_HINT,
  });
});

app.get('/', (req, res) => {
  res.type('text/plain').send(
    'Phantom Presence Server\n' +
    '=======================\n' +
    'Uptime:       ' + Math.floor(process.uptime()) + 's\n' +
    'Active users: ' + users.size + '\n' +
    'Stats:        heartbeats=' + stats.heartbeats + ' leaves=' + stats.leaves + ' expired=' + stats.expired + ' activePolls=' + stats.activePolls + '\n' +
    'Stale TTL:    ' + (STALE_MS / 1000) + 's\n' +
    'Heartbeat:    every ' + (HEARTBEAT_HINT / 1000) + 's recommended\n\n' +
    'Endpoints:\n' +
    '  POST /heartbeat   { username, userId?, displayName?, placeId, jobId, placeName?, role? }\n' +
    '  GET  /active      -> { users: [...] }\n' +
    '  POST /leave       { username }\n' +
    '  GET  /health\n'
  );
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log('Phantom Presence Server listening on port ' + PORT);
  console.log('  stale TTL:    ' + (STALE_MS / 1000) + 's');
  console.log('  heartbeat:    every ' + (HEARTBEAT_HINT / 1000) + 's recommended');
});
