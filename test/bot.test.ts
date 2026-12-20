import { afterEach, expect, it, vi } from "vitest";
import { openDb } from "../src/server/db.js";
import { KickBot } from "../src/server/kick/bot.js";

const CH = 100;
const far = Date.now() + 3600_000;

function setup() {
  const db = openDb(":memory:");
  db.prepare(`INSERT INTO channels (id, slug, display_name, owner_id, created_at) VALUES (?, 'erph', 'Erph', ?, 0)`).run(CH, CH);
  const bot = new KickBot(db, { clientId: "c", clientSecret: "s", redirectUri: "http://x/auth/callback" } as never, { info() {}, warn() {} });
  bot.saveTokens(CH, { accessToken: "streamer-token", refreshToken: "r", expiresAt: far } as never);
  // Kick answers each ban call by whose token it carries.
  const calls: string[] = [];
  let botRefused = false;
  vi.stubGlobal("fetch", async (_url: string, init: { headers: Record<string, string> }) => {
    const token = init.headers.authorization.replace("Bearer ", "");
    calls.push(token);
    if (token === "bot-token" && botRefused) return new Response('{"message":"not a moderator"}', { status: 403 });
    return new Response("{}", { status: 200 });
  });
  return { bot, calls, refuseBot: () => (botRefused = true) };
}

afterEach(() => vi.unstubAllGlobals());

it("times out with the streamer's login by default, even when a bot account is signed in", async () => {
  const { bot, calls } = setup();
  bot.saveAppBot({ userId: 5, username: "clipqbot" }, { accessToken: "bot-token", refreshToken: "r", expiresAt: far } as never);
  expect(await bot.timeout(CH, 7, 1, "!vanish")).toBeNull();
  expect(calls).toEqual(["streamer-token"]);
});

it("uses the bot account when the channel asks for it, and the streamer's login if Kick refuses the bot", async () => {
  const { bot, calls, refuseBot } = setup();
  bot.timeoutsByBot = () => true;
  expect(await bot.timeout(CH, 7, 1, "!vanish")).toBeNull(); // no bot account yet: the streamer
  expect(calls).toEqual(["streamer-token"]);

  bot.saveAppBot({ userId: 5, username: "clipqbot" }, { accessToken: "bot-token", refreshToken: "r", expiresAt: far } as never);
  expect(bot.appBot()).toBe("clipqbot");
  calls.length = 0;
  expect(await bot.untimeout(CH, 7)).toBeNull();
  expect(calls).toEqual(["bot-token"]);

  refuseBot(); // not a mod in this channel
  calls.length = 0;
  expect(await bot.timeout(CH, 7, 10, "reward")).toBeNull();
  expect(calls).toEqual(["bot-token", "streamer-token"]);
});
