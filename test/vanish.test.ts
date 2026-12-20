import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { bridgeChat } from "../src/server/bridge.js";
import { openDb } from "../src/server/db.js";
import type { ChatMessage } from "../src/server/kick/chat.js";
import { QueueService } from "../src/server/queue/service.js";

const CH = 100;
const msg = (id: number, username: string, badges: string[] = [], content = "!vanish"): ChatMessage => ({
  id: `m${id}`, chatroomId: 555, content, sender: { id, username, color: null, badges },
});

it("!vanish times a viewer out for 1 minute, and deletes a mod's or the streamer's latest messages instead", async () => {
  const q = new QueueService(openDb(":memory:"), async (ref) => ({ ok: true, ref, meta: { title: null, thumbnail: null, author: null, duration: null, mediaUrl: null } }), Date.now);
  q.upsertChannel({ id: CH, slug: "erph", displayName: "Erph", chatroomId: 555 }, CH);
  const timeouts: [number, number, number][] = [];
  const lifted: number[] = [];
  const said: string[] = [];
  const deleted: string[] = [];
  let refuse: string | null = null;
  const bot = {
    timeout: async (ch: number, user: number, minutes: number) => (timeouts.push([ch, user, minutes]), refuse),
    untimeout: async (_ch: number, user: number) => (lifted.push(user), null),
    say: async (_ch: number, text: string) => void said.push(text),
    deleteMessage: async (_ch: number, id: string) => (deleted.push(id), refuse),
  };
  const log = { info() {}, warn() {}, error() {}, debug() {} };
  const chat = new EventEmitter();
  bridgeChat(chat as never, q, bot as never, log as never, "http://x");
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  const send = async (m: ChatMessage) => {
    chat.emit("message", m);
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };

  await send(msg(7, "viewer"));
  await send({ ...msg(8, "mod", ["moderator"], "first"), id: "a" });
  await send({ ...msg(8, "mod", ["moderator"], "second"), id: "b" });
  await send({ ...msg(8, "mod", ["moderator"]), id: "c" });
  await send(msg(9, "talker", [], "hello !vanish"));
  expect(timeouts).toEqual([[CH, 7, 1]]); // only the viewer
  expect(lifted).toEqual([]);
  vi.advanceTimersByTime(5000); // lifted after 5 seconds
  expect(lifted).toEqual([7]);
  expect(deleted).toEqual(["c", "b", "a"]); // the mod's messages, the !vanish too, newest first
  expect(said).toEqual([]);

  await send({ ...msg(8, "mod", ["moderator"]), id: "d" }); // already cleared: just this one
  expect(deleted.slice(3)).toEqual(["d"]);

  refuse = "Kick refused it (403).";
  await send(msg(10, "other"));
  expect(said).toEqual(["@other couldn't vanish: Kick refused it (403)."]);
  vi.advanceTimersByTime(5000);
  expect(lifted).toEqual([7]); // nothing to lift when the timeout failed
  vi.useRealTimers();
});
