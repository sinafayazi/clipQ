import type { FastifyBaseLogger } from "fastify";
import type { QueueKind } from "../shared/types.js";
import { findClips } from "./clips/parse.js";
import type { KickBot } from "./kick/bot.js";
import type { ChatMessage, KickChat } from "./kick/chat.js";
import { MAX_TIMEOUT_MS, type QueueService } from "./queue/service.js";
import { channelRewards } from "./rewards.js";
import { adjust, songCommands, votesText } from "./songs/commands.js";

/** Most links taken from one message; the per-user limit usually cuts it lower. */
const MAX_LINKS_PER_MESSAGE = 5;
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
/** `!vanish` for mods deletes this many of their latest messages, from at most this long ago. */
const VANISH_MESSAGES = 10;
const VANISH_WINDOW_MS = 30 * 60 * 1000;
/** Kick's shortest timeout is a minute; `!vanish` lifts it after this, so the viewer can chat again soon. */
const VANISH_LIFT_MS = 5000;
/** Votes arriving within this window get one reply with the latest count, not one reply each. */
const VOTE_REPLY_DELAY_MS = 2500;
/** `!cq commands` answers at most this often per channel, so viewers can't make the bot spam. */
const HELP_COOLDOWN_MS = 30_000;

/** The command list the bot posts for `!cq commands`. */
export function commandsText(voteSkip: number): string {
  const vote = voteSkip > 0 ? `!cvs votes to skip the clip (${voteSkip} votes).` : "";
  return (
    `clipQ: post a clip link to queue it. ${vote} !vanish clears your messages (1 minute timeout). ` +
    `Songs: !sr <link or name>, !song, !mysong, !wrongsong, !songs, !vs (vote skip). ` +
    `Mods: !cq open/close/play/pause/next/skip/prev/clear, !cq ban/unban <user>, !cq timeout <user> [10m], !cq votes <n>, ` +
    `!sr open/close/play/pause/skip/clear, !sr remove <user>, !sr move <from> <to>, !sr votes <n>, !volume <0-100>.`
  ).replace(/\s+/g, " ");
}

/** "30s", "10m", "2h", "1d", or plain minutes ("15") -> ms. Anything else -> null. */
export function parseDuration(text: string): number | null {
  const m = text.trim().toLowerCase().match(/^(\d+)([smhd]?)$/);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, "": 60_000 }[m[2] as "s" | "m" | "h" | "d" | ""];
  const ms = n * unit;
  return ms > 0 && ms <= MAX_TIMEOUT_MS ? ms : null;
}

/** Wires Kick chat into the queues: links become requests, mod actions remove them. */
export function bridgeChat(
  chat: KickChat,
  queues: QueueService,
  bot: KickBot,
  log: FastifyBaseLogger,
  publicUrl: string,
  superUsers: ReadonlySet<string> = new Set(),
) {
  const voteReply = new Map<string, { timer: NodeJS.Timeout; text: string }>();
  /** Each chatter's latest message ids per channel ("<channel>:<user>"), newest last, for `!vanish`. */
  const recent = new Map<string, { id: string; at: number }[]>();
  const remember = (channelId: number, msg: ChatMessage) => {
    const key = `${channelId}:${msg.sender.id}`;
    const now = Date.now();
    const list = (recent.get(key) ?? []).filter((m) => now - m.at < VANISH_WINDOW_MS);
    list.push({ id: msg.id, at: now });
    recent.set(key, list.slice(-VANISH_MESSAGES));
    // Forget quiet chatters now and then, so the map doesn't grow for good.
    if (recent.size > 5000) for (const [k, v] of recent) if (now - v[v.length - 1]!.at > VANISH_WINDOW_MS) recent.delete(k);
  };
  const lastHelp = new Map<number, number>();
  const rewards = channelRewards({ queues, bot, log, superUsers });
  const songs = songCommands({ queues, bot, log, publicUrl, vote: (id, msg) => vote(id, msg, "songs") });

  chat.on("message", (msg) => {
    onMessage(msg).catch((err) => log.error({ err }, "chat message handling failed"));
  });

  chat.on("deleted", ({ chatroomId, messageId }) => {
    const channel = queues.channelByChatroom(chatroomId);
    if (channel) queues.removeByMessage(channel.id, messageId);
  });

  chat.on("banned", ({ chatroomId, userId, until }) => {
    const channel = queues.channelByChatroom(chatroomId);
    if (!channel) return;
    queues.removeByUser(channel.id, userId);
    rewards.banned(channel.id, userId, until);
  });

  chat.on("unbanned", ({ chatroomId, userId }) => {
    const channel = queues.channelByChatroom(chatroomId);
    if (channel) rewards.unbanned(channel.id, userId);
  });

  // Channel point rewards the streamer set up: song to the top, timeout, untimeout.
  chat.on("redeemed", ({ chatroomId, ...redemption }) => {
    const channel = queues.channelByChatroom(chatroomId);
    if (channel) rewards.redeemed(channel, redemption).catch((err) => log.error({ err }, "reward handling failed"));
  });

  // Dashboards show the chat connection, so push fresh state to all of them.
  chat.on("status", () => {
    for (const c of queues.channels()) queues.emit("changed", c.id);
  });

  async function onMessage(raw: ChatMessage) {
    const channel = queues.channelByChatroom(raw.chatroomId);
    if (!channel) return;
    // Kick's own badge, before super users get theirs: lets Kick mods reorder songs on the song page.
    queues.noteChatRole(channel.id, raw.sender.id, raw.sender.username, raw.sender.badges.includes("moderator"));
    rewards.sawChatter(channel.id, raw.sender.id, raw.sender.username);
    // Super users act as the broadcaster everywhere, so every permission check lets them through.
    const msg = superUsers.has(raw.sender.username.toLowerCase())
      ? { ...raw, sender: { ...raw.sender, badges: [...raw.sender.badges, "broadcaster"] } }
      : raw;

    remember(channel.id, msg);
    const text = msg.content.trim();
    if (text.startsWith("!")) {
      if (!songs(channel, msg, text)) runCommand(channel.id, msg, text);
      return;
    }

    const requester = { id: msg.sender.id, username: msg.sender.username, color: msg.sender.color };
    // In order, one at a time, so the per-user limit sees each previous result.
    for (const ref of findClips(text).slice(0, MAX_LINKS_PER_MESSAGE)) {
      const result = await queues.submit(channel.id, ref, requester, msg.id, msg.sender.badges);
      if (result.ok) log.info({ channel: channel.slug, user: requester.username, clip: `${ref.provider}:${result.item.clipId}` }, "clip queued");
      else {
        log.debug({ channel: channel.slug, user: requester.username, url: ref.url, reason: result.reason }, "clip rejected");
        // Other rejections stay quiet; this one the viewer can't tell from the link.
        if (result.reason === "unplayable" && ref.provider === "instagram") {
          void bot.say(channel.id, `@${requester.username} that Instagram clip can't be played outside Instagram. Try another one.`, msg.id);
        }
      }
    }
  }

  /** `!cvs` (clips) or `!vs` / `!voteskip` (songs): one vote to skip what's playing. The bot answers with the count. */
  /**
   * `!vanish`: a viewer clears their own messages. Kick hides a viewer's messages when they're timed
   * out, so the shortest timeout (1 minute) does it. Kick won't time out the streamer or mods: for them
   * their latest messages (and the `!vanish`) are deleted one by one instead.
   */
  async function vanish(channelId: number, msg: ChatMessage) {
    const b = msg.sender.badges;
    if (b.includes("broadcaster") || b.includes("moderator")) {
      const key = `${channelId}:${msg.sender.id}`;
      const ids = (recent.get(key) ?? []).map((m) => m.id);
      recent.delete(key);
      let error: string | null = null;
      for (const id of ids.reverse()) error = (await bot.deleteMessage(channelId, id)) ?? error;
      if (error) void bot.say(channelId, `@${msg.sender.username} couldn't vanish: ${error}`);
      else log.info({ channel: channelId, user: msg.sender.username, messages: ids.length }, "vanished (messages deleted)");
      return;
    }
    const error = await bot.timeout(channelId, msg.sender.id, 1, "!vanish");
    if (error) {
      void bot.say(channelId, `@${msg.sender.username} couldn't vanish: ${error}`, msg.id);
      return;
    }
    log.info({ channel: channelId, user: msg.sender.username }, "vanished");
    // The timeout already hid their messages; a restart in between just leaves the full minute.
    setTimeout(() => {
      bot.untimeout(channelId, msg.sender.id).then((e) => e && log.warn({ channel: channelId, user: msg.sender.username, error: e }, "couldn't lift the !vanish timeout"));
    }, VANISH_LIFT_MS).unref();
  }

  function vote(channelId: number, msg: ChatMessage, kind: QueueKind = "clips") {
    const r = queues.voteSkip(channelId, msg.sender.id, kind);
    if (!("item" in r) || r.status === "already_voted") return;
    const key = `${channelId}:${kind}`;
    const pending = voteReply.get(key);
    if (r.status === "skipped") {
      if (pending) clearTimeout(pending.timer);
      voteReply.delete(key);
      void bot.say(channelId, `Skipped by vote (${r.votes}/${r.needed}).`);
      return;
    }
    const command = kind === "songs" ? "!vs" : "!cvs";
    const text = `Skip vote ${r.votes}/${r.needed} (${command})`;
    if (pending) {
      pending.text = text;
      return;
    }
    const timer = setTimeout(() => {
      const reply = voteReply.get(key);
      voteReply.delete(key);
      // It may have changed while we waited; don't post a count for something that's gone.
      const s = queues.state(channelId, false);
      const now = kind === "songs" ? s.songs.current : s.current;
      if (reply && now?.id === r.item.id) void bot.say(channelId, reply.text);
    }, VOTE_REPLY_DELAY_MS);
    voteReply.set(key, { timer, text });
  }

  /**
   * Anyone: `!cvs`, `!cq commands` (or `!cq help`).
   * Broadcaster and moderators: `!cq open|close|play|pause|next|skip|prev|clear`, `!cq ban <user>`,
   * `!cq timeout <user> [10m]`, `!cq unban <user>`, `!cq volume <0-100|+n|-n>` (same as `!volume`), `!cq votes <n>` (0 = vote skip off).
   */
  function runCommand(channelId: number, msg: ChatMessage, text: string) {
    const [cmd, arg, target, duration] = text.toLowerCase().split(/\s+/);
    if (cmd === "!cvs") return vote(channelId, msg);
    if (cmd === "!vanish") return vanish(channelId, msg);
    if (cmd !== "!cq" && cmd !== "!clipq") return;

    if (arg === "commands" || arg === "help" || arg === undefined) {
      const now = Date.now();
      if (now - (lastHelp.get(channelId) ?? 0) < HELP_COOLDOWN_MS) return;
      lastHelp.set(channelId, now);
      void bot.say(channelId, commandsText(queues.settings(channelId).voteSkip), msg.id);
      return;
    }

    const canControl = msg.sender.badges.includes("broadcaster") || msg.sender.badges.includes("moderator");
    if (!canControl) return;

    switch (arg) {
      case "ban":
        if (target) queues.ban(channelId, target, null);
        break;
      case "timeout": {
        const ms = duration === undefined ? DEFAULT_TIMEOUT_MS : parseDuration(duration);
        if (target && ms !== null) queues.ban(channelId, target, ms);
        break;
      }
      case "unban":
        if (target) queues.unban(channelId, target);
        break;
      case "open":
        queues.updateSettings(channelId, { open: true });
        break;
      case "close":
        queues.updateSettings(channelId, { open: false });
        break;
      case "play":
      case "pause": {
        const why = queues.control(channelId, "clips", arg);
        void bot.say(channelId, why ?? (arg === "play" ? "Clip playing." : "Clip paused."), msg.id);
        break;
      }
      case "next":
      case "skip":
      case "prev": {
        // Not while a song is playing: only one plays at a time.
        const busy = queues.busyReason(channelId, "clips");
        if (busy) void bot.say(channelId, busy, msg.id);
        else if (arg === "prev") queues.previous(channelId);
        else queues.next(channelId, arg === "skip" ? "skipped" : "played");
        break;
      }
      case "clear":
        queues.clear(channelId);
        break;
      case "volume":
      case "vol": {
        const s = queues.settings(channelId);
        const next = adjust(s.volume, target, 100);
        if (next !== null) queues.updateSettings(channelId, { volume: next });
        void bot.say(channelId, next === null ? `Volume is ${s.volume}%.` : `Volume set to ${next}%.`, msg.id);
        break;
      }
      case "votes": {
        const s = queues.settings(channelId);
        const next = adjust(s.voteSkip, target, 1000);
        if (next !== null) queues.updateSettings(channelId, { voteSkip: next });
        void bot.say(channelId, votesText("clip", next ?? s.voteSkip, next !== null), msg.id);
        break;
      }
    }
  }
}
