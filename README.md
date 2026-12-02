# Phantom Presence Server

Tracks every active Phantom Stand instance (host + every stand alt) so the in-game Owner tab can list them and let the host teleport ("Join") to any of them.

## Run locally

```bash
npm install
npm start          # listens on PORT env or 3000
```

## Deploy on Render

1. Push this folder to a GitHub repo (public).
2. Render -> New -> Web Service -> connect the repo.
3. render.yaml auto-fills the config. Click Create Web Service.
4. Your URL will be https://phantom-presence.onrender.com (or whatever you named it).

## Endpoints

| Method | Path         | Body / Query                                              | Returns |
|--------|--------------|-----------------------------------------------------------|---------|
| POST   | /heartbeat   | { username, userId?, displayName?, placeId, jobId, placeName?, role? } | { ok, you, nextHeartbeatMs } |
| GET    | /active      | none                                                      | { users: [...], serverTime, heartbeatHintMs } |
| POST   | /leave       | { username }                                              | { ok } |
| GET    | /health      | none                                                      | { ok, uptime, stats, activeUsers, ... } |
| GET    | /            | none                                                      | human-readable status |
