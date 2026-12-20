import { EventEmitter } from "node:events";
import { expect, it } from "vitest";
import { bridgeChat } from "../src/server/bridge.js";
import { openDb } from "../src/server/db.js";
import type { ChatMessage } from "../src/server/kick/chat.js";
import { QueueService } from "../src/server/queue/service.js";

const CH = 100;
const msg = (id: number, username: string, badges: string[] = [], content = "!vanish"): ChatMessage => ({
  id: `m${id}`, chatroomId: 555, content, sender: { id, username, color: null, badges },
});

it("!vanish times the viewer out for 1 minute; never the streamer or a mod", async () => {
  const q = new QueueService(openDb(":memory:"), async (ref) => ({ ok: true, ref, meta: { title: null, thumbnail: null, author: null, duration: null, mediaUrl: null } }), Date.now);
  q.upsertChannel({ id: CH, slug: "erph", displayName: "Erph", chatroomId: 555 }, CH);
  const timeouts: [number, number, number][] = [];
  const said: string[] = [];
  let refuse: string | null = null;
  const bot = {
    timeout: async (ch: number, user: number, minutes: number) => (timeouts.push([ch, user, minutes]), refuse),
    say: async (_ch: number, text: string) => void said.push(text),
  };
  const log = { info() {}, warn() {}, error() {}, debug() {} };
  const chat = new EventEmitter();
  bridgeChat(chat as never, q, bot as never, log as never, "http://x");
  const send = async (m: ChatMessage) => {
    chat.emit("message", m);
    await new Promise((r) => setTimeout(r, 0));
  };

  await send(msg(7, "viewer"));
  await send(msg(8, "mod", ["moderator"]));
  await send(msg(CH, "erph", ["broadcaster"]));
  await send(msg(9, "talker", [], "hello !vanish"));
  expect(timeouts).toEqual([[CH, 7, 1]]);
  expect(said).toEqual([]);

  refuse = "Kick refused it (403).";
  await send(msg(10, "other"));
  expect(said).toEqual(["@other couldn't vanish: Kick refused it (403)."]);
});
