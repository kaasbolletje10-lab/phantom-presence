#!/usr/bin/env node
/**
 * Phantom Stand Relay Server (v15)
 * =================================
 * Zero-dependency Node.js server for the Phantom Stand script. Deploy on Render
 * (or any Node host) with:  node phantom_server.js
 *
 * Endpoints
 * ---------
 * POST /heartbeat        every script instance (host + stands) pings this every 20s.
 *                        Body: {username, displayName, userId, placeId, jobId, placeName,
 *                               role, owner, whitelist: [names], status: {...}}
 *                        v15 heartbeats carry owner + whitelist + live status so the
 *                        Connected Stands menu can list stands you may control.
 * POST /leave            {username} -> removes the user + its pending command queue.
 * GET  /active           {ok, count, users:[{username, displayName, userId, placeId, jobId,
 *                        placeName, role, owner, whitelist, status, ageSeconds}]}
 * POST /command          {from, to: "ALL" | standUsername, cmd, fromDisplay?, jobId?}
 *                        - "ALL" is fanned out BY THE SERVER to every online stand in the
 *                          SAME Roblox server (same jobId) whose owner == from OR whose
 *                          whitelist contains from. Premium auto targets are NOT included
 *                          in broadcasts (they get commands only when individually selected).
 *                        - targeted sends go to that stand's queue if it is online.
 *                        - the sender must have heartbeated recently (anti drive-by).
 * GET  /commands?username=X  pops X's pending queue (at-most-once delivery):
 *                        {ok, commands: [{from, fromDisplay, cmd, ts}]}
 * GET  /health           simple liveness check.
 *
 * Stands enforce permissions themselves via the existing tier system when the command
 * arrives (same pipeline as chat commands), so the server only needs to relay.
 *
 * Env vars (all optional)
 * -----------------------
 * PORT              default 3000 (Render injects this automatically)
 * PHANTOM_KEY       shared secret; when set, every request must send header
 *                   "X-Phantom-Key: <key>" (set the same value in the Lua script if used)
 * COMMAND_TTL_MS    pending command lifetime, default 15000
 * USER_STALE_MS     heartbeat age after which a user is dropped, default 90000
 */

"use strict";

const http = require("http");

const PORT = Number(process.env.PORT || 3000);
const COMMAND_TTL_MS = Number(process.env.COMMAND_TTL_MS || 15000);
const USER_STALE_MS = Number(process.env.USER_STALE_MS || 90000);
const MAX_QUEUE = 40;                       // max pending commands per stand
const MAX_CMD_LEN = 300;                    // command text cap
const SHARED_KEY = process.env.PHANTOM_KEY || "";

/** username -> presence record */
const users = new Map();
/** username -> [{from, fromDisplay, cmd, ts}] */
const queues = new Map();

function now() {
  return Date.now();
}

function sendJSON(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,X-Phantom-Key",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readBody(req, res, cb) {
  const chunks = [];
  let size = 0;
  req.on("data", (c) => {
    size += c.length;
    if (size > 64 * 1024) {
      sendJSON(res, 413, { ok: false, error: "payload too large" });
      req.destroy();
      return;
    }
    chunks.push(c);
  });
  req.on("end", () => {
    if (!chunks.length) return cb({});
    let parsed;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (e) {
      return sendJSON(res, 400, { ok: false, error: "invalid JSON" });
    }
    cb(parsed && typeof parsed === "object" ? parsed : {});
  });
  req.on("error", () => {});
}

function authorized(req) {
  if (!SHARED_KEY) return true;
  return req.headers["x-phantom-key"] === SHARED_KEY;
}

function pruneUsers() {
  const t = now();
  for (const [name, u] of users) {
    if (t - u.lastSeen > USER_STALE_MS) {
      users.delete(name);
      queues.delete(name);
    }
  }
}

function pruneQueue(name) {
  const t = now();
  const q = queues.get(name);
  if (!q) return;
  const fresh = q.filter((c) => t - c.ts < COMMAND_TTL_MS);
  if (fresh.length) queues.set(name, fresh);
  else queues.delete(name);
}

function enqueue(name, entry) {
  pruneQueue(name);
  const q = queues.get(name) || [];
  q.push(entry);
  while (q.length > MAX_QUEUE) q.shift();
  queues.set(name, q);
}

function publicUser(u) {
  return {
    username: u.username,
    displayName: u.displayName || u.username,
    userId: u.userId || 0,
    placeId: u.placeId || "",
    jobId: u.jobId || "",
    placeName: u.placeName || "",
    role: u.role || "stand",
    owner: u.owner || u.username,
    whitelist: Array.isArray(u.whitelist) ? u.whitelist : [],
    status: u.status && typeof u.status === "object" ? u.status : null,
    ageSeconds: Math.max(0, Math.floor((now() - u.lastSeen) / 1000)),
  };
}

const server = http.createServer((req, res) => {
  let url;
  try {
    url = new URL(req.url, "http://localhost");
  } catch (e) {
    return sendJSON(res, 400, { ok: false, error: "bad url" });
  }
  const path = url.pathname;

  if (req.method === "OPTIONS") {
    return sendJSON(res, 204, {});
  }
  if (!authorized(req)) {
    return sendJSON(res, 403, { ok: false, error: "bad key" });
  }

  if (req.method === "GET" && (path === "/" || path === "/health")) {
    return sendJSON(res, 200, {
      ok: true,
      service: "phantom-relay",
      version: "15.0.0",
      users: users.size,
      time: new Date().toISOString(),
    });
  }

  if (req.method === "POST" && path === "/heartbeat") {
    return readBody(req, res, (b) => {
      const username = String(b.username || "").trim();
      if (!username) return sendJSON(res, 400, { ok: false, error: "username required" });
      users.set(username, {
        username,
        displayName: typeof b.displayName === "string" && b.displayName ? b.displayName : username,
        userId: Number(b.userId) || 0,
        placeId: String(b.placeId || ""),
        jobId: String(b.jobId || ""),
        placeName: String(b.placeName || ""),
        role: b.role === "host" ? "host" : "stand",
        owner: String(b.owner || username),
        whitelist: Array.isArray(b.whitelist) ? b.whitelist.map(String).slice(0, 50) : [],
        status: b.status && typeof b.status === "object" ? b.status : null,
        lastSeen: now(),
      });
      return sendJSON(res, 200, { ok: true, ts: now() });
    });
  }

  if (req.method === "POST" && path === "/leave") {
    return readBody(req, res, (b) => {
      const username = String(b.username || "").trim();
      if (username) {
        users.delete(username);
        queues.delete(username);
      }
      return sendJSON(res, 200, { ok: true });
    });
  }

  if (req.method === "GET" && path === "/active") {
    pruneUsers();
    const list = Array.from(users.values())
      .sort((a, b) => a.username.localeCompare(b.username))
      .map(publicUser);
    return sendJSON(res, 200, { ok: true, count: list.length, users: list });
  }

  if (req.method === "POST" && path === "/command") {
    pruneUsers();
    return readBody(req, res, (b) => {
      const from = String(b.from || "").trim();
      const to = String(b.to || "ALL").trim();
      const cmd = String(b.cmd || "").trim();
      if (!from || !cmd) return sendJSON(res, 400, { ok: false, error: "from and cmd required" });
      if (cmd.length > MAX_CMD_LEN) return sendJSON(res, 400, { ok: false, error: "cmd too long" });

      // Sender must be a live participant (recent heartbeat). Stands still re-check tiers
      // on arrival, this only stops random internet drive-bys.
      const sender = users.get(from);
      if (!sender) {
        return sendJSON(res, 403, { ok: false, error: "sender not present (no recent heartbeat)" });
      }
      const jobId = String(b.jobId || sender.jobId || "");
      const entry = {
        from,
        fromDisplay: String(b.fromDisplay || from),
        cmd,
        ts: now(),
      };

      let delivered = 0;
      if (to.toUpperCase() === "ALL") {
        for (const u of users.values()) {
          if (u.role !== "stand") continue;         // broadcast only reaches stands
          if (u.username === from) continue;
          if (jobId && u.jobId !== jobId) continue; // same Roblox server only
          const allowed =
            u.owner === from ||
            (Array.isArray(u.whitelist) && u.whitelist.includes(from));
          if (!allowed) continue;
          enqueue(u.username, entry);
          delivered++;
        }
      } else {
        if (users.has(to)) {
          enqueue(to, entry);
          delivered = 1;
        }
      }
      return sendJSON(res, 200, { ok: true, delivered });
    });
  }

  if (req.method === "GET" && path === "/commands") {
    pruneUsers();
    const username = url.searchParams.get("username") || "";
    if (!username) return sendJSON(res, 400, { ok: false, error: "username required" });
    pruneQueue(username);
    const q = queues.get(username) || [];
    queues.delete(username);
    return sendJSON(res, 200, { ok: true, commands: q });
  }

  return sendJSON(res, 404, { ok: false, error: "not found" });
});

server.listen(PORT, () => {
  console.log(`[phantom-relay] listening on :${PORT} (shared key: ${SHARED_KEY ? "enabled" : "disabled"})`);
});
