import { useEffect, useRef, useState } from "react";
import {
  ACCESS_GROUPS,
  PROVIDERS,
  type AccessGroup,
  type Ban,
  type Provider,
  type QueueKind,
  type QueueState,
  type RewardSettings,
  type SongSettings,
} from "../shared/types";
import { api } from "./api";
import { PROVIDER_LABEL } from "./clip-meta";
import { CopyLink } from "./CopyLink";
import { CloseIcon, ProviderIcon } from "./icons";

const GROUP_LABEL: Record<AccessGroup, string> = {
  everyone: "Everyone",
  subscriber: "Subs",
  og: "OG",
  vip: "VIP",
  moderator: "Mods",
};

export const BAN_CHOICES: { label: string; minutes: number | null }[] = [
  { label: "10 min", minutes: 10 },
  { label: "1 hour", minutes: 60 },
  { label: "1 day", minutes: 60 * 24 },
  { label: "1 week", minutes: 60 * 24 * 7 },
  { label: "Permanent", minutes: null },
];

type Run = (p: Promise<unknown>) => void;

/**
 * Settings for one list: clips (platforms, vote skip) or songs. Bans and the chat bot apply to both,
 * so both show them. Every change saves right away.
 */
export function SettingsDialog({
  state,
  kind,
  isOwner,
  open,
  onClose,
  run,
}: {
  state: QueueState;
  kind: QueueKind;
  /** Only the channel's owner sees and changes who else can use this dashboard. */
  isOwner: boolean;
  open: boolean;
  onClose: () => void;
  run: Run;
}) {
  const ref = useModal(open, onClose);
  const { settings, bans } = state;

  const setEnabled = (p: Provider, on: boolean) => {
    const providers = on ? PROVIDERS.filter((x) => x === p || settings.providers.includes(x)) : settings.providers.filter((x) => x !== p);
    run(api.settings({ providers }));
  };

  const toggleGroup = (p: Provider, g: AccessGroup) => {
    const current = settings.access[p] ?? ["everyone"];
    let next: AccessGroup[];
    if (g === "everyone") next = ["everyone"];
    else {
      const without = current.filter((x) => x !== "everyone");
      next = without.includes(g) ? without.filter((x) => x !== g) : [...without, g];
      if (!next.length) next = ["everyone"];
    }
    const access = { ...settings.access };
    if (next.includes("everyone")) delete access[p];
    else access[p] = next;
    run(api.settings({ access }));
  };

  return (
    <dialog ref={ref} className="dialog dialog-wide" aria-labelledby="settings-title" onClick={closeOnBackdrop}>
      <div className="dialog-head">
        <h2 id="settings-title">{kind === "songs" ? "Song settings" : "Clip settings"}</h2>
        <button type="button" className="btn btn-ghost btn-icon" aria-label="Close settings" onClick={onClose}>
          <CloseIcon size={18} stroke={2} />
        </button>
      </div>

      {kind === "clips" && (
        <>
          <section className="settings-section" aria-labelledby="platforms-title">
            <h3 id="platforms-title">Platforms</h3>
            <p className="settings-hint">
              Turn platforms on or off and choose who can post their links. Pick one or more groups (for example OG and Mods): anyone with
              any of those badges can post. You can always post.
            </p>
            <ul className="platforms">
              {PROVIDERS.map((p) => {
                const on = settings.providers.includes(p);
                const groups = settings.access[p] ?? ["everyone"];
                return (
                  <li key={p} className={`platform${on ? "" : " off"}`}>
                    <label className="switch platform-name">
                      <input type="checkbox" role="switch" checked={on} onChange={(e) => setEnabled(p, e.target.checked)} />
                      <span className="switch-ui" />
                      <ProviderIcon provider={p} size={18} stroke={1.75} />
                      {PROVIDER_LABEL[p]}
                    </label>
                    <div className="chips" role="group" aria-label={`Who can post ${PROVIDER_LABEL[p]} links`}>
                      {ACCESS_GROUPS.map((g) => (
                        <button
                          key={g}
                          type="button"
                          className="chip"
                          aria-pressed={groups.includes(g)}
                          disabled={!on}
                          onClick={() => toggleGroup(p, g)}
                        >
                          {GROUP_LABEL[g]}
                        </button>
                      ))}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>

          <section className="settings-section" aria-labelledby="vote-title">
            <h3 id="vote-title">Vote skip</h3>
            <p className="settings-hint">
              Viewers type <code>!cvs</code> to vote to skip the playing clip; each viewer gets one vote per clip. 0 turns vote skip off.
              Mods can set it in chat with <code>!cq votes 10</code> (<code>!sr votes 10</code> for songs). <code>!cq commands</code> lists
              every command in chat.
            </p>
            <VoteSkipForm key={settings.voteSkip} value={settings.voteSkip} run={run} />
          </section>
        </>
      )}

      {kind === "songs" && <SongSettingsSection state={state} run={run} />}

      <section className="settings-section" aria-labelledby="sound-title">
        <h3 id="sound-title">Sound</h3>
        <p className="settings-hint">
          One volume for clips and songs: the slider under either player, or <code>!volume 40</code> from a mod. Your own level is the
          volume inside the player; clipQ multiplies on top. TikTok, X and Streamable keep their own volume.
        </p>
        <label className="switch settings-switch">
          <input
            type="checkbox"
            role="switch"
            checked={settings.normalize}
            onChange={(e) => run(api.settings({ normalize: e.target.checked }))}
          />
          <span className="switch-ui" />
          Even out loudness (Kick, Twitch and Instagram clips: loud ones down, quiet ones up; YouTube: YouTube turns loud ones down, clipQ turns quiet ones up)
        </label>
      </section>

      {isOwner && <AccessSection editors={state.editors} run={run} />}

      <section className="settings-section" aria-labelledby="bot-title">
        <h3 id="bot-title">Chat bot</h3>
        <p className="settings-hint">
          {state.botLinked
            ? "The clipQ bot replies in your chat: vote counts, song requests and the command list."
            : "The clipQ bot can't reply in your chat yet: log out and log in again, and allow sending chat messages."}
        </p>
        <BotTest />
        <label className="switch settings-switch">
          <input
            type="checkbox"
            role="switch"
            checked={settings.rewards.timeoutsByBot}
            disabled={!state.appBot && !settings.rewards.timeoutsByBot}
            onChange={(e) => run(api.settings({ rewards: { timeoutsByBot: e.target.checked } }))}
          />
          <span className="switch-ui" />
          Timeouts by the bot
        </label>
        <p className="settings-hint">
          {state.appBot
            ? `Timeout rewards and !vanish are done as ${state.appBot} instead of as you, so Kick shows the bot. Make ${state.appBot} a mod in your chat first (/mod ${state.appBot}). If it can't, clipQ uses your login.`
            : "Off: timeouts are done with your login. The clipQ bot account isn't signed in yet, so this can't be turned on."}
        </p>
      </section>

      <section className="settings-section" aria-labelledby="bans-title">
        <h3 id="bans-title">Banned viewers</h3>
        <p className="settings-hint">
          Their clip links and song requests are ignored in clipQ (they can still chat on Kick). Mods can also type{" "}
          <code>!cq ban name</code>, <code>!cq timeout name 10m</code> or <code>!cq unban name</code>.
        </p>
        <BanForm run={run} />
        {bans.length === 0 ? (
          <p className="settings-empty">Nobody is banned.</p>
        ) : (
          <ul className="bans">
            {bans.map((b) => (
              <li key={b.id}>
                <span className="ban-name">{b.username}</span>
                <span className="ban-until">{banUntil(b)}</span>
                <button type="button" className="btn btn-ghost" onClick={() => run(api.unban(b.username))}>
                  Unban
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </dialog>
  );
}

/** Song requests: where they play, limits, vote skip, who can request. */
function SongSettingsSection({ state, run }: { state: QueueState; run: Run }) {
  const s = state.settings.songs;
  const save = (songs: Partial<SongSettings>) => run(api.settings({ songs }));

  const toggleGroup = (g: AccessGroup) => {
    let next: AccessGroup[];
    if (g === "everyone") next = ["everyone"];
    else {
      const without = s.access.filter((x) => x !== "everyone");
      next = without.includes(g) ? without.filter((x) => x !== g) : [...without, g];
      if (!next.length) next = ["everyone"];
    }
    save({ access: next });
  };

  return (
    <section className="settings-section" aria-labelledby="songs-title">
      <h3 id="songs-title">Song requests</h3>
      <p className="settings-hint">
        Viewers type <code>!sr</code> with a YouTube or Spotify link, or just the song's name. Spotify songs play from YouTube. Viewers can
        see and change their songs on your{" "}
        <a href={`/s/${state.channel.slug}`} target="_blank" rel="noreferrer">
          song page
        </a>
        .
      </p>

      <fieldset className="player-choice">
        <legend>Play songs in</legend>
        <label>
          <input type="radio" name="song-player" checked={s.player === "dashboard"} onChange={() => save({ player: "dashboard" })} />
          This dashboard (Songs tab)
        </label>
        <label>
          <input type="radio" name="song-player" checked={s.player === "obs"} onChange={() => save({ player: "obs" })} />
          An OBS browser source
        </label>
      </fieldset>
      {s.player === "obs" && (
        <>
          <p className="settings-hint">Add this link in OBS as a browser source. Keep it secret: anyone with it can skip songs.</p>
          <CopyLink url={state.songs.obsUrl} />
        </>
      )}

      <div className="number-grid">
        <NumberField
          id="song-max-len"
          label="Longest song (minutes)"
          value={Math.round(s.maxDuration / 60)}
          min={1}
          max={180}
          onSave={(n) => save({ maxDuration: n * 60 })}
        />
        <NumberField
          id="song-per-user"
          label="Songs per viewer (0 = no limit)"
          value={s.perUserLimit}
          min={0}
          max={100}
          onSave={(n) => save({ perUserLimit: n })}
        />
        <NumberField
          id="song-cooldown"
          label="Seconds between a viewer's requests (0 = no wait)"
          value={s.requestCooldown}
          min={0}
          max={3600}
          onSave={(n) => save({ requestCooldown: n })}
        />
        <NumberField id="song-max" label="Most songs waiting" value={s.maxSize} min={1} max={1000} onSave={(n) => save({ maxSize: n })} />
        <NumberField
          id="song-vote"
          label="Votes to skip (0 = off)"
          value={s.voteSkip}
          min={0}
          max={1000}
          onSave={(n) => save({ voteSkip: n })}
        />
      </div>

      <div className="chips" role="group" aria-label="Who can request songs">
        <span className="chips-label">Who can request</span>
        {ACCESS_GROUPS.map((g) => (
          <button key={g} type="button" className="chip" aria-pressed={s.access.includes(g)} onClick={() => toggleGroup(g)}>
            {GROUP_LABEL[g]}
          </button>
        ))}
      </div>
    </section>
  );
}

/** Its own window, apart from clip and song settings. */
export function ChannelPointsDialog({ state, open, onClose, run }: { state: QueueState; open: boolean; onClose: () => void; run: Run }) {
  const ref = useModal(open, onClose);
  return (
    <dialog ref={ref} className="dialog dialog-wide" aria-labelledby="points-dialog-title" onClick={closeOnBackdrop}>
      <div className="dialog-head">
        <h2 id="points-dialog-title">Channel points</h2>
        <button type="button" className="btn btn-ghost btn-icon" aria-label="Close channel points" onClick={onClose}>
          <CloseIcon size={18} stroke={2} />
        </button>
      </div>
      <ChannelPointsSection settings={state.settings.rewards} run={run} />
    </dialog>
  );
}

/** Kick channel point rewards clipQ acts on. Each is matched by its title on Kick. */
function ChannelPointsSection({ settings, run }: { settings: RewardSettings; run: Run }) {
  const save = (rewards: Partial<RewardSettings>) => run(api.settings({ rewards }));
  const usesTimeout = settings.timeout.trim() !== "" || settings.untimeout.trim() !== "";
  // Only asked when a timeout reward is set: it calls Kick.
  const [canModerate, setCanModerate] = useState<boolean | null | undefined>(undefined);
  useEffect(() => {
    if (!usesTimeout) return;
    let live = true;
    api.canModerate().then((ok) => live && setCanModerate(ok), () => live && setCanModerate(null));
    return () => {
      live = false;
    };
  }, [usesTimeout]);

  return (
    <section className="settings-section" aria-label="Channel point rewards">
      <p className="settings-hint">
        Make the reward on Kick first, then type its name here exactly as it is on Kick. Leave a box empty to turn that one off.
      </p>
      <TextField
        id="reward-song-top"
        label="Song to the top"
        hint="The viewer's next waiting song moves to the top."
        value={settings.songToTop}
        onSave={(songToTop) => save({ songToTop })}
      />
      <TextField
        id="reward-timeout"
        label="Time someone out"
        hint="The viewer types a name when they redeem it, and that viewer is timed out on Kick. Redeemed again, the time adds up. Mods and you can't be. Turn on “user input” for this reward on Kick."
        value={settings.timeout}
        onSave={(timeout) => save({ timeout })}
      />
      <div className="number-grid">
        <NumberField
          id="reward-timeout-minutes"
          label="Timeout (minutes)"
          value={settings.timeoutMinutes}
          min={1}
          max={10080}
          onSave={(timeoutMinutes) => save({ timeoutMinutes })}
        />
      </div>
      <TextField
        id="reward-untimeout"
        label="Shorten a timeout"
        hint="The viewer types a name, and that viewer's timeout gets shorter by the minutes above (it ends when less is left). It never lifts a permanent ban. Turn on “user input” for this reward on Kick."
        value={settings.untimeout}
        onSave={(untimeout) => save({ untimeout })}
      />
      {usesTimeout && canModerate === false && (
        <p className="settings-hint settings-warn" role="status">
          clipQ can't time people out yet: log out, log in again, and allow moderation when Kick asks.
        </p>
      )}
      {usesTimeout && canModerate === true && (
        <p className="settings-hint" role="status">
          Ready: clipQ times people out with your login, so its bot doesn't need to be a mod.
        </p>
      )}
    </section>
  );
}

/** A text input that saves on Enter or when you leave it. */
function TextField({
  id,
  label,
  hint,
  value,
  onSave,
}: {
  id: string;
  label: string;
  hint: string;
  value: string;
  onSave: (text: string) => void;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const save = () => {
    if (text.trim() !== value) onSave(text.trim());
  };
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        value={text}
        maxLength={100}
        placeholder="Reward name, exactly as on Kick"
        onChange={(e) => setText(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            save();
          }
        }}
        autoComplete="off"
      />
      <p className="settings-hint">{hint}</p>
    </div>
  );
}

/** A number input that saves on Enter or when you leave it. */
function NumberField({
  id,
  label,
  value,
  min,
  max,
  onSave,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  onSave: (n: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const n = Number(text);
  const valid = text !== "" && Number.isInteger(n) && n >= min && n <= max;
  const save = () => {
    if (valid && n !== value) onSave(n);
    else if (!valid) setText(String(value));
  };
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        inputMode="numeric"
        value={text}
        onChange={(e) => setText(e.target.value.replace(/\D/g, "").slice(0, 4))}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            save();
          }
        }}
        aria-invalid={!valid}
        autoComplete="off"
      />
    </div>
  );
}

/** Mods the owner lets into this dashboard. They log in with their own Kick account and pick this channel. */
function AccessSection({ editors, run }: { editors: string[]; run: Run }) {
  const [name, setName] = useState("");
  return (
    <section className="settings-section" aria-labelledby="access-title">
      <h3 id="access-title">Dashboard access</h3>
      <p className="settings-hint">
        Let your mods control clipQ from their own computer. Add their Kick username; they log in to clipQ with their own Kick account and
        pick your channel at the top. They can do everything here except change this list.
      </p>
      <form
        className="ban-form"
        onSubmit={(e) => {
          e.preventDefault();
          const username = name.trim().replace(/^@/, "");
          if (!username) return;
          run(api.addEditor(username));
          setName("");
        }}
      >
        <div className="field">
          <label htmlFor="editor-name">Kick username</label>
          <input
            id="editor-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="username"
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <button className="btn" disabled={!name.trim()}>
          Add
        </button>
      </form>
      {editors.length === 0 ? (
        <p className="settings-empty">Only you can use this dashboard.</p>
      ) : (
        <ul className="bans">
          {editors.map((u) => (
            <li key={u}>
              <span className="ban-name">{u}</span>
              <button type="button" className="btn btn-ghost" onClick={() => run(api.removeEditor(u))}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Posts a test message as the bot and shows Kick's answer. */
function BotTest() {
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const test = async () => {
    setBusy(true);
    try {
      const r = await api.botTest();
      setResult(r.ok ? "Sent. Check your chat." : `${r.error}${r.scopes !== null ? ` (granted: ${r.scopes || "nothing"})` : ""}`);
    } catch (e) {
      setResult((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="bot-test">
      <button type="button" className="btn" onClick={test} disabled={busy}>
        {busy ? "Sending…" : "Send test message"}
      </button>
      {result && (
        <p className="settings-hint" role="status">
          {result}
        </p>
      )}
    </div>
  );
}

function VoteSkipForm({ value, run }: { value: number; run: Run }) {
  const [text, setText] = useState(String(value));
  const n = Number(text);
  const valid = text !== "" && Number.isInteger(n) && n >= 0 && n <= 1000;
  const save = () => {
    if (valid && n !== value) run(api.settings({ voteSkip: n }));
  };
  return (
    <form
      className="ban-form"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className="field">
        <label htmlFor="vote-skip">Votes needed</label>
        <input
          id="vote-skip"
          inputMode="numeric"
          value={text}
          onChange={(e) => setText(e.target.value.replace(/\D/g, "").slice(0, 4))}
          onBlur={save}
          aria-invalid={!valid}
          autoComplete="off"
        />
      </div>
      <button className="btn" disabled={!valid || n === value}>
        Save
      </button>
    </form>
  );
}

function BanForm({ run }: { run: Run }) {
  const [name, setName] = useState("");
  const [choice, setChoice] = useState(0);
  return (
    <form
      className="ban-form"
      onSubmit={(e) => {
        e.preventDefault();
        const username = name.trim().replace(/^@/, "");
        if (!username) return;
        run(api.ban(username, BAN_CHOICES[choice]!.minutes));
        setName("");
      }}
    >
      <div className="field">
        <label htmlFor="ban-name">Username</label>
        <input
          id="ban-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="username"
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      <div className="field">
        <label htmlFor="ban-length">For</label>
        <select id="ban-length" value={choice} onChange={(e) => setChoice(Number(e.target.value))}>
          {BAN_CHOICES.map((c, i) => (
            <option key={c.label} value={i}>
              {c.label}
            </option>
          ))}
        </select>
      </div>
      <button className="btn btn-danger" disabled={!name.trim()}>
        Ban
      </button>
    </form>
  );
}

/** Quick ban for the viewer who requested a clip. */
export function BanDialog({ username, onClose, run }: { username: string | null; onClose: () => void; run: Run }) {
  const ref = useModal(username !== null, onClose);
  return (
    <dialog ref={ref} className="dialog" aria-labelledby="ban-title" onClick={closeOnBackdrop}>
      <h2 id="ban-title">Ban {username}?</h2>
      <p>Their waiting clips are removed and their links are ignored until the ban ends.</p>
      <div className="ban-choices">
        {BAN_CHOICES.map((c) => (
          <button
            key={c.label}
            type="button"
            className={`btn${c.minutes === null ? " btn-danger" : ""}`}
            onClick={() => {
              if (username) run(api.ban(username, c.minutes));
              onClose();
            }}
          >
            {c.label}
          </button>
        ))}
      </div>
      <div className="dialog-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Cancel
        </button>
      </div>
    </dialog>
  );
}

function banUntil(b: Ban) {
  if (b.until === null) return "Permanent";
  const left = b.until - Date.now();
  if (left < 60_000) return "Less than a minute left";
  if (left < 3_600_000) return `${Math.round(left / 60_000)} min left`;
  if (left < 86_400_000) return `${Math.round(left / 3_600_000)} h left`;
  return `Until ${new Date(b.until).toLocaleDateString()}`;
}

/** Keeps a native <dialog> in sync with `open`; Esc and the close event call onClose. */
function useModal(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const onDialogClose = () => close.current();
    d.addEventListener("close", onDialogClose);
    return () => d.removeEventListener("close", onDialogClose);
  }, []);
  return ref;
}

function closeOnBackdrop(e: React.MouseEvent<HTMLDialogElement>) {
  if (e.target === e.currentTarget) e.currentTarget.close();
}
