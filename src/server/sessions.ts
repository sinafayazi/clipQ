import { randomBytes } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { config } from "./config.js";
import type { Db } from "./db.js";

export const SESSION_COOKIE = "clipq_session";
/** Logins last a year after the last visit: each day someone uses the site, it starts over. */
const TTL_MS = 365 * 24 * 3600 * 1000;
const RENEW_AFTER_MS = 24 * 3600 * 1000;

function setLoginCookie(reply: FastifyReply, name: string, id: string, expires: number) {
  reply.setCookie(name, id, { path: "/", httpOnly: true, sameSite: "lax", secure: config.secureCookies, expires: new Date(expires) });
}

/** Push a login's expiry a year out again, at most once a day (each renewal is a Turso write). */
function renew(db: Db, table: "sessions" | "viewer_sessions", cookie: string, req: FastifyRequest, reply: FastifyReply) {
  const id = req.cookies[cookie];
  if (!id) return;
  const row = db.prepare(`SELECT expires_at FROM ${table} WHERE id = ?`).get(id) as { expires_at: number } | undefined;
  const now = Date.now();
  if (!row || row.expires_at < now || row.expires_at - now > TTL_MS - RENEW_AFTER_MS) return;
  db.prepare(`UPDATE ${table} SET expires_at = ? WHERE id = ?`).run(now + TTL_MS, id);
  setLoginCookie(reply, cookie, id, now + TTL_MS);
}

/** A dashboard login: who it is, and which channel they're controlling right now. */
export interface Session {
  id: string;
  channelId: number;
  /** Kick user. */
  userId: number;
  username: string;
}

export class Sessions {
  constructor(private readonly db: Db) {
    db.prepare(`DELETE FROM sessions WHERE expires_at < ?`).run(Date.now());
  }

  create(reply: FastifyReply, channelId: number, user: { id: number; username: string }) {
    const id = randomBytes(32).toString("base64url");
    const expires = Date.now() + TTL_MS;
    this.db
      .prepare(`INSERT INTO sessions (id, channel_id, expires_at, user_id, username) VALUES (?, ?, ?, ?, ?)`)
      .run(id, channelId, expires, user.id, user.username.toLowerCase());
    setLoginCookie(reply, SESSION_COOKIE, id, expires);
  }

  renew(req: FastifyRequest, reply: FastifyReply) {
    renew(this.db, "sessions", SESSION_COOKIE, req, reply);
  }

  get(req: FastifyRequest): Session | null {
    const id = req.cookies[SESSION_COOKIE];
    if (!id) return null;
    const row = this.db.prepare(`SELECT channel_id, expires_at, user_id, username FROM sessions WHERE id = ?`).get(id) as
      | { channel_id: number; expires_at: number; user_id: number | null; username: string | null }
      | undefined;
    if (!row || row.expires_at < Date.now()) return null;
    // From before logins recorded who they are: that can't be checked, so they log in again.
    if (row.user_id === null || row.username === null) return null;
    return { id, channelId: row.channel_id, userId: row.user_id, username: row.username };
  }

  /** Channel id for the request's session, or null. */
  channelId(req: FastifyRequest): number | null {
    return this.get(req)?.channelId ?? null;
  }

  /** Point a session at another channel (a mod switching between the channels they help with). */
  setChannel(sessionId: string, channelId: number) {
    this.db.prepare(`UPDATE sessions SET channel_id = ? WHERE id = ?`).run(channelId, sessionId);
  }

  destroy(req: FastifyRequest, reply: FastifyReply) {
    const id = req.cookies[SESSION_COOKIE];
    if (id) this.db.prepare(`DELETE FROM sessions WHERE id = ?`).run(id);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
  }
}

export const VIEWER_COOKIE = "clipq_viewer";

export interface Viewer {
  id: number;
  username: string;
}

/** Viewers logged in with Kick on a song page. Separate from streamer sessions: a viewer controls nothing but their own songs. */
export class ViewerSessions {
  constructor(private readonly db: Db) {
    db.prepare(`DELETE FROM viewer_sessions WHERE expires_at < ?`).run(Date.now());
  }

  create(reply: FastifyReply, viewer: Viewer) {
    const id = randomBytes(32).toString("base64url");
    const expires = Date.now() + TTL_MS;
    this.db.prepare(`INSERT INTO viewer_sessions (id, user_id, username, expires_at) VALUES (?, ?, ?, ?)`).run(id, viewer.id, viewer.username, expires);
    setLoginCookie(reply, VIEWER_COOKIE, id, expires);
  }

  renew(req: FastifyRequest, reply: FastifyReply) {
    renew(this.db, "viewer_sessions", VIEWER_COOKIE, req, reply);
  }

  viewer(req: FastifyRequest): Viewer | null {
    const id = req.cookies[VIEWER_COOKIE];
    if (!id) return null;
    const row = this.db.prepare(`SELECT user_id, username, expires_at FROM viewer_sessions WHERE id = ?`).get(id) as
      | { user_id: number; username: string; expires_at: number }
      | undefined;
    if (!row || row.expires_at < Date.now()) return null;
    return { id: row.user_id, username: row.username };
  }

  destroy(req: FastifyRequest, reply: FastifyReply) {
    const id = req.cookies[VIEWER_COOKIE];
    if (id) this.db.prepare(`DELETE FROM viewer_sessions WHERE id = ?`).run(id);
    reply.clearCookie(VIEWER_COOKIE, { path: "/" });
  }
}
