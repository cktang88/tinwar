import type { WebSocket } from 'ws';
import type { Player } from '../shared/sim/world.ts';
import { CAREER_PAY, CAREER_TIERS, GUN_IDS, GUNS, MAX_LEVEL, NIGHTS, ROYALE, WORLD, ZOM, type GunId, type MedalId, type ModeId, type PlayerKind, type WeaponId } from '../shared/defs.ts';
import { MAPS, rotationMap, type MapId } from '../shared/maps.ts';
import { applyCheat, cheatFor } from './cheats.ts';
import { FRIEND_INVITE_SHOWN_MS, parseClientMsg, type ClientMsg, type FriendAction, type GameEvent, type Loadout, type ServerMsg, type Snapshot, type Team } from '../shared/protocol.ts';
import { addPlayer, removePlayer, respawn, setInput, step } from '../shared/sim.ts';
import { rewindCapFor } from '../shared/sim/combat.ts';
import { benchUntilNextMatch, enterRoyale, placeOf, redeploysOpen, seatFor, takeSeat } from '../shared/sim/royale.ts';
import { build, buildLine, demolish, toggleReady, upgrade } from '../shared/sim/run.ts';
import { interestLook, snapshotFor, wallViews } from '../shared/sim/snapshot.ts';
import { holdLook, NO_LOOK, type LookSides } from '../shared/lookahead.ts';
import { addScore, choosePick } from '../shared/sim/stats.ts';
import { MODES, TEAM_NAME } from '../shared/sim/modes.ts';
import { areFriends, befriend, createWorld, friendsOf, joinFriend, rand, unfriend, type World } from '../shared/sim/world.ts';
import { makeSnapshotEncoder } from '../shared/wire.ts';
import { botCosmetics, XP } from '../shared/cosmetics.ts';
import type { Accounts } from './accounts.ts';
import { NO_PROFILES, type Profiles } from './profiles.ts';
import { applyRangeMsg, isPractice } from './range.ts';
import { botName, botSeats, forgetMatch, newBotMemory, randomLoadout, spawnSettleMs, whim, type BotMemory } from './bots.ts';
import { LOBBY, refillMs, sessionMs, stayers } from './lobby.ts';
import { botBadge, noteBotSeen } from './botprofile.ts';
import { thinkBots } from './bot/tick.ts';
import { makeSocial, noteHumanChat, noteHumanEmote, socialTick } from './bot/social.ts';
import type { LlmChat } from './bot/llmchat.ts';
import { newZomWatch, settleLeaver, watchZombies, type ZomDelta } from './zomcareer.ts';
import { enqueueInput, newInputQueue, takeInput, type InputQueue } from './inputs.ts';
import { makeModerator, type Moderator } from './moderation.ts';
import { CHAT_INTERVAL_MS, LIMITS, makeFaultLog, makeTokenBucket, type Limits, type WindowGate } from './limits.ts';
import { uniqueName } from './names.ts';
import { EMOTE_INTERVAL_MS, EMOTE_RANGE, type EmoteId } from '../shared/emotes.ts';
import { RADIO_INTERVAL_MS, RADIO_MODES, type StationId } from '../shared/radio.ts';

const TICK_MS = 1000 / WORLD.tickHz;
/** The least time between one player's friend invites. */
const FRIEND_INVITE_MS = 1500;
const RTT_SAMPLES = 5;
/**
 * A side short of humans gets this many bots for each one it lacks: one, now that people and bots carry the same health and hit each
 * other alike, so a bot fills a missing human's seat one for one.
 * It was 3 when humans carried triple health (24 seeded TDM rounds with bot-driven humans then put 1v0, 2v0, 0v2, 3v0 and 2v1 each between a
 * third and two thirds of wins).
 */
const BOTS_PER_HUMAN = 1;
/** Seats a versus room keeps past its bot targets, so a person joining seldom has to push a bot out the same tick (see `seatsChanged`). */
const SPARE_SEATS = 2;
/** Told once, at join, to a guest whose new name got no profile because their address hit the new-profile limit. */
export const UNRECORDED_NOTICE = "Your stats aren't being saved for new names right now — register to keep them.";

type Client =
  | { k: 'lobby'; ws: WebSocket; ip: string }
  /** `guest` is the name a guest's play is recorded under, fixed at join; null for an account, or a guest playing unrecorded. */
  | { k: 'joined'; ws: WebSocket; playerId: number; account: string | null; guest: string | null; lastChatAt: number; lastEmoteAt: number; lastRadioAt: number; aspect: number; look: LookSides | null; lookAt: number; since: number; encode: (snap: Snapshot) => string; inputs: InputQueue };

export type RoomInfo = { id: string; mode: ModeId; map: MapId; players: number; humans: number };

export type Room = {
  id: string;
  world: World;
  /** `ip` is the client's address (as the socket cap derives it), for the new-profile limit. */
  connect(ws: WebSocket, ip?: string): void;
  tick(): void;
  info(): RoomInfo;
  /** Dev counters for netcode measurement: per-human input backlog, bytes and snapshots sent and skipped since the last call. */
  netStats(): RoomNetStats;
  /** Stops recording guests seated under `name` (any case): its profile was just carried into an account. */
  forgetGuest(name: string): void;
  close(): void;
};

export type RoomNetStats = { id: string; mode: ModeId; humans: number; players: number; queues: number[]; bytes: number; snaps: number; skipped: number; ticked: number };

/** A kill event names the gun by its label; its class credits the weapon mastery tracks. */
const GUN_BY_NAME = new Map<string, GunId>(GUN_IDS.map((g) => [GUNS[g].name, g]));

export function createRoom(id: string, mode: ModeId, seed: number, accounts: Accounts, stepsPerTick = 1, limits: Limits = LIMITS, moderator: Moderator = makeModerator(), profiles: Profiles = NO_PROFILES, newProfiles: WindowGate | null = null, llmChat: LlmChat | null = null): Room {
  // SKIRMISH_MAP=geo-test starts the versus rooms on the geometry test range (dev only; it is in no rotation).
  const devMap = process.env.SKIRMISH_MAP;
  const world = createWorld(mode, seed, (devMap && devMap in MAPS && (mode === 'FFA' || mode === 'TDM' || mode === 'DOM') ? devMap : rotationMap(mode, seed, 0)) as MapId);
  const botRand = () => rand(world);
  const bots = new Map<number, BotMemory>();
  const clients = new Map<WebSocket, Client>();
  /** When each socket's unsent backlog first went over the cap, for sockets still over it. */
  const backlogSince = new Map<WebSocket, number>();
  let wallsVersion = world.wallsVersion;
  const fault = makeFaultLog(limits.faultLogMs);
  /** The room's radio: the squad's in Zombies, the lone player's in the range. Null until someone tunes it (each map then plays its own track). */
  let radioStation: StationId | null = null;
  const net = { bytes: 0, snaps: 0, skipped: 0, ticked: 0, botMs: 0, stepMs: 0, advanceMs: 0, sendMs: 0 };

  const send = (ws: WebSocket, msg: ServerMsg) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg)); };
  const joined = () => [...clients.values()].filter((c): c is Extract<Client, { k: 'joined' }> => c.k === 'joined');
  const names = () => [...world.players.values()].map((pl) => pl.name);
  const registered = (name: string) => accounts.stats(name) !== null;

  /** A practice room (the range) is one player's own: nothing in it counts toward an account, a profile, XP or a medal, and no bots join. */
  const practice = isPractice(mode);
  const humanCap = practice ? 1 : mode === 'ZOM' ? ZOM.squadSize : limits.humansPerRoom;

  /** An emote from `p`: to the players near them and their team (a person's and a bot's alike). */
  function sendEmote(p: Player, id: EmoteId) {
    for (const c of joined()) {
      const q = world.players.get(c.playerId);
      const near = q && Math.hypot(q.x - p.x, q.y - p.y) <= EMOTE_RANGE;
      if (c.playerId === p.id || near || (p.team !== null && q?.team === p.team)) send(c.ws, { t: 'emote', pid: p.id, id });
    }
  }
  const sendChat = (p: Player, text: string) => { for (const c of joined()) send(c.ws, { t: 'chat', from: p.name, text, team: p.team }); };

  /**
   * Bots' chat and emotes (bot/social.ts) go out the way people's do, under the same limits (timed by the world's clock, as the bots are)
   * and through the same filter: a line the filter would mask is not sent at all. With an LLM writer (bot/llmchat.ts, only when the
   * server has a key) a chatty bot's line now and then comes from it; without one, every line is the phrase bank's.
   */
  const isBotName = (name: string) => { for (const q of world.players.values()) if (q.name === name) return q.kind === 'bot'; return false; };
  const social = makeSocial({ moderator, lines: llmChat?.forRoom(id, isBotName) });
  const botSaid = new Map<number, { chat: number; emote: number }>();
  const botGate = (id: number) => {
    let g = botSaid.get(id);
    if (!g) {
      // Bots come and go with every lobby: the gates of those gone are let go.
      if (botSaid.size > 64) for (const k of botSaid.keys()) if (!world.players.has(k)) botSaid.delete(k);
      botSaid.set(id, (g = { chat: -Infinity, emote: -Infinity }));
    }
    return g;
  };
  const botOut = {
    emote(id: number, e: EmoteId) {
      const p = world.players.get(id), g = botGate(id);
      if (!p || p.life.k !== 'alive' || world.now - g.emote < EMOTE_INTERVAL_MS) return false;
      g.emote = world.now;
      sendEmote(p, e);
      return true;
    },
    chat(id: number, text: string) {
      const p = world.players.get(id), g = botGate(id);
      if (!p || world.now - g.chat < CHAT_INTERVAL_MS || !moderator.isClean(text) || cheatFor(text)) return false;
      g.chat = world.now;
      sendChat(p, moderator.mask(text));
      return true;
    },
  };

  function botTargets(): [Team, number][] {
    if (practice) return [];
    const humans = (team: Team) => [...world.players.values()].filter((p) => p.kind === 'human' && p.team === team).length;
    if (mode === 'FFA') return [[null, Math.max(0, limits.minPlayers - humans(null))]];
    if (mode === 'ZOM') return [['red', Math.max(0, ZOM.squadSize - humans('red'))]];
    // Only the people playing in the match take a bot's place; one watching until the next match does not.
    if (mode === 'BR') return [[null, Math.max(0, ROYALE.players - [...world.players.values()].filter((p) => p.kind === 'human' && world.royale?.entrants.includes(p.id)).length)]];
    const seats = botSeats({ red: humans('red'), blue: humans('blue') }, limits.minPlayers, BOTS_PER_HUMAN, limits.minPlayers);
    return [['red', seats.red], ['blue', seats.blue]];
  }

  /** The bots that left this match (and those that left at its start), so no newcomer takes a name that just walked out. */
  let gone = new Set<string>();
  let seenMatch: World['match'] | null = null;
  /** When each bot means to leave (see lobby.ts) and the room's last leave (or arrival out of the blue). */
  const leaveAt = new Map<number, number>();
  let lastLeaveAt = 0;
  /** A name with any stored profile, a guest's or an account's, is a person's: no bot takes it. */
  const reserved = (n: string) => registered(n) || profiles.get(n) !== null;
  function addBot(team: Team) {
    const name = uniqueName(botName(new Set([...names(), ...gone]), botRand), names(), reserved);
    const loadout = randomLoadout(botRand);
    const p = addPlayer(world, name, loadout, { team });
    if (mode === 'BR') enterRoyale(world, p);
    bots.set(p.id, { ...newBotMemory(botRand, { name, seed }, loadout), settleUntil: world.now + spawnSettleMs(name, world.now), settleFacing: p.angle });
    leaveAt.set(p.id, world.now + sessionMs(name, seed, world.now));
    dressBot(p);
    return p;
  }
  /** A bot's name plate (level chip, cosmetics, medal) as its record has them, and the record's last seen. */
  function dressBot(p: Player) {
    p.cos = botCosmetics(p.name);
    p.badge = botBadge(p.name);
    noteBotSeen(p.name);
  }
  function dropBot(id: number) {
    const p = world.players.get(id);
    if (p) noteBotSeen(p.name);
    bots.delete(id);
    leaveAt.delete(id);
    invites.delete(id);
    removePlayer(world, id);
    if (world.royale) world.royale.entrants = world.royale.entrants.filter((e) => e !== id);
  }

  /** Whether a Last Standing match can still take a new player: until its redeploys close. */
  const seatOpen = (_team: Team) => !world.royale || (redeploysOpen(world.royale) && world.match.k === 'playing');

  /**
   * A new match keeps some of the last one's bots, who stay for another round with a fresh head for it, and the rest leave; newcomers with
   * names none of the leavers had take their seats (see lobby.ts).
   */
  function nextLobby() {
    const stay = stayers([...bots.keys()], (id) => leaveAt.get(id) ?? Infinity, world.now, botRand);
    gone = new Set();
    for (const [id, mem] of [...bots]) {
      // A Last Standing match takes in only who stands at its start: a bot left out of it leaves too.
      if (stay.has(id) && (!world.royale || world.royale.entrants.includes(id))) { bots.set(id, forgetMatch(mem)); continue; }
      const name = world.players.get(id)?.name;
      if (name) gone.add(name);
      dropBot(id);
    }
    lastLeaveAt = world.now;
    balanceBots();
  }

  /** Mid-match, a bot whose session is over leaves now and then (at its next death, or a while later), and a newcomer takes its seat soon after. */
  function churn() {
    if (!paced || world.match.k !== 'playing') return;
    const ends = world.mapChangeAt;
    // Nobody leaves while a seat is still waiting for its newcomer.
    const filling = [...seatClock.values()].some((c) => c.fillAt !== null);
    if (filling || world.now - lastLeaveAt < LOBBY.gapMs || ends - world.now < LOBBY.tailMs) return;
    for (const id of bots.keys()) {
      const p = world.players.get(id), at = leaveAt.get(id) ?? Infinity;
      if (!p || world.now < at || (p.life.k === 'alive' && world.now < at + LOBBY.graceMs)) continue;
      // Its seat fills 3 to 8 s later (`seatTick`).
      gone.add(p.name);
      dropBot(id);
      lastLeaveAt = world.now;
      return;
    }
    // Now and then the room gains a player out of the blue, or loses one it does not replace: its head count drifts by one.
    if (whim(`slack:${seed}:${world.now}`)() < LOBBY.slackPerTick) { slack = 1 - slack; lastLeaveAt = world.now; }
  }

  /**
   * In the versus rooms bots never come or go the tick a person does: a join, a leave or a friend crossing sides only moves the seat
   * targets, and `seatTick` meets them later, a surplus bot leaving 2 to 10 s on (one at a time) and a missing one arriving 3 to 8 s on.
   * Only the room's real limit, its seats plus `SPARE_SEATS`, drops a bot at once, and the spare means a join seldom meets it.
   */
  const paced = !practice && (mode === 'FFA' || mode === 'TDM' || mode === 'DOM');
  let slack = 0;
  const seatClock = new Map<Team, { dropAt: number | null; fillAt: number | null }>();
  function seatTargets(): [Team, number][] {
    const targets = botTargets();
    if (!slack || !targets.length) return targets;
    // The extra seat goes to the side with fewer bodies in it.
    const size = (team: Team) => [...world.players.values()].filter((p) => p.team === team).length;
    const at = targets.reduce((best, t, i) => (size(t[0]) < size(targets[best]![0]) ? i : best), 0);
    return targets.map(([team, n], i) => [team, i === at ? n + 1 : n]);
  }
  function seatTick() {
    if (!paced) return;
    for (const [team, want] of seatTargets()) {
      const c = seatClock.get(team) ?? { dropAt: null, fillAt: null };
      seatClock.set(team, c);
      const mine = [...bots.keys()].filter((id) => world.players.get(id)?.team === team);
      if (mine.length > want) {
        c.fillAt = null;
        c.dropAt ??= world.now + LOBBY.dropMs[0] + whim(`drop:${seed}:${world.now}`)() * (LOBBY.dropMs[1] - LOBBY.dropMs[0]);
        if (world.now < c.dropAt) continue;
        // One between lives goes first, as a person quits at the death screen.
        const id = mine.find((i) => world.players.get(i)?.life.k !== 'alive') ?? mine.at(-1)!;
        gone.add(world.players.get(id)!.name);
        dropBot(id);
        c.dropAt = null;
      } else if (mine.length < want) {
        c.dropAt = null;
        c.fillAt ??= world.now + refillMs(seed, world.now);
        if (world.now >= c.fillAt && seatOpen(team)) { addBot(team); c.fillAt = null; }
      } else c.dropAt = c.fillAt = null;
    }
  }
  /** A person came, went or changed sides: outside the versus rooms bots answer at once; in them, only past the room's real limit. */
  function seatsChanged() {
    if (!paced) { balanceBots(); return; }
    const humans = [...world.players.values()].filter((p) => p.kind === 'human').length;
    const cap = Math.max(limits.minPlayers, humans) + SPARE_SEATS;
    while (world.players.size > cap && bots.size) {
      const id = [...bots.keys()].find((i) => world.players.get(i)?.life.k !== 'alive') ?? [...bots.keys()].at(-1)!;
      gone.add(world.players.get(id)!.name);
      dropBot(id);
    }
  }

  function balanceBots() {
    for (const [team, want] of botTargets()) {
      const mine = [...bots.keys()].filter((id) => world.players.get(id)?.team === team);
      // A bot let go to make room for a person was never really in the match: it takes no place in it.
      for (const id of mine.slice(want)) dropBot(id);
      if (seatOpen(team)) for (let i = mine.length; i < want; i++) addBot(team);
    }
  }

  /**
   * An account plays under its own name: a bot, or a guest seated before the name was registered, holding it is renamed.
   * A second session of the same account keeps the suffix `uniqueName` gives it, and its play still goes to the account.
   */
  function freeName(account: string) {
    const holder = [...world.players.values()].find((pl) => pl.name.toLowerCase() === account.toLowerCase());
    if (!holder) return;
    const signedIn = joined().find((c) => c.playerId === holder.id)?.account;
    if (signedIn?.toLowerCase() === account.toLowerCase()) return;
    holder.name = uniqueName(holder.name, names(), reserved);
    // A renamed bot is dressed for its new name, so its plate and its record agree.
    if (holder.kind === 'bot') dressBot(holder);
  }

  function seatHuman(name: string, loadout: Loadout) {
    const seat = seatFor(world);
    const p = addPlayer(world, name, loadout, { kind: 'human', team: seat?.team ?? null, ...(seat && { at: seat }) });
    if (!seat) { benchUntilNextMatch(p); return p; }
    takeSeat(world, p, seat);
    bots.delete(seat.id);
    leaveAt.delete(seat.id);
    removePlayer(world, seat.id);
    return p;
  }

  /** Humans split evenly first, so a lone pair lands on opposite sides; balanceBots then evens the sides out with bots. */
  function teamForHuman(): Team {
    if (mode === 'FFA' || mode === 'ZOM' || practice) return MODES[mode].assignTeam(world);
    const count = (team: Team, kind?: PlayerKind) => [...world.players.values()].filter((p) => p.team === team && (kind === undefined || p.kind === kind)).length;
    const redHumans = count('red', 'human'), blueHumans = count('blue', 'human');
    if (redHumans !== blueHumans) return redHumans < blueHumans ? 'red' : 'blue';
    return count('red') <= count('blue') ? 'red' : 'blue';
  }

  /** Where each human stood last tick and how far they have walked since their profile last heard, for the Marathon track. */
  const walked = new Map<number, { x: number; y: number; px: number }>();
  const WALK_FLUSH_PX = 2000;
  /**
   * Whose profile a human's play goes to: a signed-in player's account, whatever name they are seated under, or a guest's
   * own name, unless that name has since been registered by someone else, which a guest seated before the registration
   * still holds; such a guest keeps no profile. A guest is recorded only under the name they joined with (one renamed to
   * make way for an account stops recording), and not at all when their join was refused a new profile.
   */
  function profileKey(c: Extract<Client, { k: 'joined' }>, name: string): string | null {
    if (c.account) return c.account;
    return c.guest !== null && c.guest.toLowerCase() === name.toLowerCase() && !registered(name) ? name : null;
  }
  /** Folds a change into a human's profile, and pays, announces and puts on any lifetime medal it earned. */
  function profile(playerId: number, delta: Parameters<Profiles['record']>[1]) {
    if (practice) return;
    const p = world.players.get(playerId);
    const c = joined().find((j) => j.playerId === playerId);
    const name = c && p ? profileKey(c, p.name) : null;
    if (!name) return;
    const earned = profiles.record(name, delta);
    for (const badge of earned) {
      const score = CAREER_PAY[CAREER_TIERS[badge.tier]!];
      if (p) addScore(world, p, score);
      if (c) send(c.ws, { t: 'badge', badge, score });
    }
    if (p && earned.length) p.badge = profiles.featured(name);
  }

  /** A finished life pays its account's stats and its profile's XP. */
  function creditLives(departed?: Extract<Client, { k: 'joined' }>) {
    if (practice) { world.lifeRecords.length = 0; return; }
    const owners = new Map<number, Extract<Client, { k: 'joined' }>>();
    for (const c of departed ? [...joined(), departed] : joined()) owners.set(c.playerId, c);
    for (const r of world.lifeRecords.splice(0)) {
      const c = owners.get(r.id);
      if (!c) continue;
      if (c.account) accounts.credit(c.account, { kills: r.kills, deaths: r.died ? 1 : 0, score: r.score, games: 0 });
      const key = profileKey(c, r.name);
      if (key) profiles.life(key, { score: r.score, kills: r.kills });
    }
  }

  /** Tells a player what their last moments earned: XP, level-ups, unlocks, challenges done. A level-up changes the level their name shows. */
  function notify(c: Extract<Client, { k: 'joined' }>) {
    if (practice) return;
    const p = world.players.get(c.playerId);
    const key = p && profileKey(c, p.name);
    const msg = key ? profiles.notice(key) : null;
    if (!p || !key || !msg) return;
    send(c.ws, msg);
    if (msg.levelUps.length) p.cos = profiles.cos(key);
  }

  const wonRound = (p: Player): boolean => {
    const m = world.match;
    if (m.k !== 'over') return false;
    if (mode === 'FFA') return m.winner.id === p.id;
    if (mode === 'BR') return !!(world.royale && placeOf(world, world.royale, p.id) === 1);
    return p.team !== null && m.winner.name === (TEAM_NAME as Record<string, string>)[p.team];
  };
  let roundPaid = false;
  let roundStartAt = 0;
  /**
   * Joining a room counts a game (the profile's and the account's `games`), but a name gets one per room per round (a Zombies run counts as
   * one): counting every join let a client farm games, and the career medals they unlock, by joining and leaving in a loop. `counted`
   * holds the names (lower case) that have had this round's game.
   */
  const counted = new Set<string>();
  /** Versus rounds pay each seated human once when the round is over, if they were there for a while. */
  function payRound() {
    if (world.match.k !== 'over') { if (roundPaid) { roundPaid = false; roundStartAt = world.now; if (!world.run) counted.clear(); } return; }
    if (roundPaid) return;
    roundPaid = true;
    for (const c of joined()) {
      const p = world.players.get(c.playerId);
      const key = p && profileKey(c, p.name);
      if (!p || !key || world.now - Math.max(c.since, roundStartAt) < XP.minRoundPlayMs) continue;
      profiles.round(key, { won: wonRound(p), finished: true });
    }
  }

  /**
   * Zombies pay for each night survived at dawn, the Bastion at the dawn after the Tide (a run no longer ends there, it goes on until the core
   * falls), and the finish when the run ends. Whoever sat a night from its dusk also has it counted toward the Zombies lifetime medals: reaching
   * it, seeing it out (without a scratch on the core, if so) and, for the Tide, Held the Line.
   */
  let run: object | null = null, runNight = 0, nightAt = 0, runPhase = '', runPaid = false;
  const zomWatch = newZomWatch();
  function payRun() {
    const r = world.run;
    if (!r) return;
    if (r !== run) { run = r; runNight = r.night; nightAt = world.now; runPhase = r.phase.k; runPaid = false; counted.clear(); }
    const dusk = r.phase.k === 'night' && runPhase !== 'night';
    if (dusk) nightAt = world.now;
    runPhase = r.phase.k;
    const seated = () => joined().flatMap((c) => { const p = world.players.get(c.playerId); const key = p && profileKey(c, p.name); return key && c.since <= nightAt ? [{ key, id: c.playerId }] : []; });
    if (dusk) for (const { id } of seated()) profile(id, { zom: { bestNight: r.night } });
    const sawOut = (won: boolean): ZomDelta => ({ nights: 1, ...(!zomWatch.hurt && { flawless: 1 }), ...(won && { wins: 1 }) });
    if (r.night > runNight) {
      const tide = runNight === NIGHTS.length;
      runNight = r.night;
      for (const { key, id } of seated()) { profiles.round(key, { won: tide, finished: false, nights: 1, ...(tide && { bastion: true }) }); profile(id, { zom: sawOut(tide) }); }
    }
    if (r.phase.k === 'over' && !runPaid) {
      runPaid = true;
      for (const { key } of seated()) profiles.round(key, { won: false, finished: true, nights: 0 });
    }
  }

  /**
   * Each human's kills, deaths, medals and ground covered this step go to their profile as they happen, so a lifetime
   * medal lands the moment it is earned rather than when the life ends.
   */
  function creditProfiles(events: readonly GameEvent[]) {
    const deltas = new Map<number, { kills: number; deaths: number; medals: MedalId[]; weaponKills: WeaponId[]; zkills: number; zom?: ZomDelta }>();
    const delta = (id: number) => {
      let d = deltas.get(id);
      if (!d) deltas.set(id, (d = { kills: 0, deaths: 0, medals: [], weaponKills: [], zkills: 0 }));
      return d;
    };
    if (mode === 'ZOM') for (const [id, zom] of watchZombies(zomWatch, world, events)) delta(id).zom = zom;
    for (const e of events) {
      if (e.e === 'medal') delta(e.id).medals.push(e.medal);
      if (e.e === 'kill' && e.killerId !== null && e.killerId !== e.victimId) {
        delta(e.killerId).kills++;
        const gun = GUN_BY_NAME.get(e.weapon);
        if (gun) delta(e.killerId).weaponKills.push(GUNS[gun].base);
      }
      if (e.e === 'kill' && !e.knock) delta(e.victimId).deaths++;
      if (e.e === 'zkill' && e.by !== null) delta(e.by).zkills++;
    }
    for (const c of joined()) {
      const p = world.players.get(c.playerId);
      if (!p) continue;
      const d = deltas.get(c.playerId);
      if (d) profile(p.id, { ...d, streak: p.lifeKills });
      const w = walked.get(p.id);
      const step = w ? Math.hypot(p.x - w.x, p.y - w.y) : 0;
      // A respawn's jump is not a walk.
      const px = (w?.px ?? 0) + (p.life.k === 'alive' && step < WORLD.baseSpeed ? step : 0);
      if (px >= WALK_FLUSH_PX) { profile(p.id, { distance: px }); walked.set(p.id, { x: p.x, y: p.y, px: 0 }); }
      else walked.set(p.id, { x: p.x, y: p.y, px });
    }
  }

  function handle(client: Client, msg: ClientMsg, rewindCapMs: number) {
    if (client.k === 'lobby') {
      if (msg.t !== 'join') return;
      if (joined().length >= humanCap) {
        send(client.ws, { t: 'error', message: 'Room full' });
        client.ws.close(1013, 'room full');
        return;
      }
      const account = msg.token ? accounts.nameForToken(msg.token) : null;
      if (account) freeName(account);
      const takenByAnotherAccount = (n: string) => registered(n) && n.toLowerCase() !== account?.toLowerCase();
      const name = uniqueName(account ?? (moderator.isClean(msg.name) ? msg.name : 'Player'), names(), takenByAnotherAccount);
      const p = mode === 'BR' ? seatHuman(name, msg.loadout) : addPlayer(world, name, msg.loadout, { kind: 'human', team: teamForHuman() });
      // Sitting out the rest of the night means leaving and rejoining cannot get a downed or bled-out player up early.
      if (world.run?.phase.k === 'night') p.life = { k: 'dead', respawnAt: Infinity };
      // A guest name with no profile yet would make a permanent one: each address may make only so many (LIMITS.newProfile*).
      const unrecorded = !account && !practice && !registered(name) && profiles.get(name) === null && newProfiles !== null && !newProfiles.take(client.ip, Date.now());
      const joinedClient: Extract<Client, { k: 'joined' }> = { k: 'joined', ws: client.ws, playerId: p.id, account, guest: account || unrecorded ? null : name, lastChatAt: -Infinity, lastEmoteAt: -Infinity, lastRadioAt: -Infinity, aspect: msg.aspect, look: null, lookAt: world.now, since: world.now, encode: makeSnapshotEncoder(), inputs: newInputQueue() };
      const key = profileKey(joinedClient, name);
      // The guest who makes a name's profile is its owner: their claim token is what carries it into an account they register.
      const guestClaim = key && !account && !practice ? profiles.adoptGuest(key) : null;
      p.badge = key ? profiles.featured(key) : null;
      clients.set(client.ws, joinedClient);
      seatsChanged();
      send(client.ws, { t: 'welcome', id: p.id, mode, worldSize: MAPS[world.map].size, map: world.map, walls: wallViews(world), account, ...(guestClaim && { guest: guestClaim }) });
      if (radioStation) send(client.ws, { t: 'radio', station: radioStation, by: null });
      if (unrecorded) send(client.ws, { t: 'chat', from: '', text: UNRECORDED_NOTICE, team: null });
      // An account and a guest who held its name are different players.
      const once = account ? `@${account.toLowerCase()}` : name.toLowerCase();
      if (!practice && !counted.has(once)) {
        counted.add(once);
        if (account) accounts.credit(account, { kills: 0, deaths: 0, score: 0, games: 1 });
        profile(p.id, { games: 1 });
      }
      if (key) {
        // Looking is free in practice; changing a profile, or reading its news (which clears it), is not.
        if (msg.cosmetics && !practice) profiles.equip(key, msg.cosmetics);
        p.cos = profiles.cos(key);
        const state = practice ? null : profiles.state(key);
        if (state) send(client.ws, state);
      }
      return;
    }
    const id = client.playerId;
    switch (msg.t) {
      case 'join': return;
      case 'view': client.aspect = msg.aspect; return;
      case 'input': enqueueInput(client.inputs, { seq: msg.seq, input: msg.input, viewAt: msg.viewAt, rewindCapMs, arrivedTick: world.tick }); return;
      case 'pick': choosePick(world, id, msg.level, msg.option); return;
      case 'respawn': respawn(world, id, msg.loadout); return;
      case 'build': {
        const refused = 'cells' in msg ? buildLine(world, id, msg.kind, msg.cells, msg.lv) : [build(world, id, msg.kind, msg.cx, msg.cy, msg.lv, msg.dir)];
        const built = refused.filter((r) => r === null).length;
        if (built) profile(id, { zom: { built } });
        return;
      }
      case 'demolish': demolish(world, id, msg.cx, msg.cy); return;
      case 'upgrade': {
        if (upgrade(world, id, msg.cx, msg.cy) !== null) return;
        const b = world.buildings.find((o) => o.cx === msg.cx && o.cy === msg.cy);
        if ((b?.lv ?? 1) >= MAX_LEVEL) profile(id, { zom: { maxed: 1 } });
        return;
      }
      case 'ready': toggleReady(world, id); return;
      case 'range': { const refused = applyRangeMsg(world, id, msg); if (refused) send(client.ws, { t: 'error', message: refused }); return; }
      case 'equip': {
        const p = world.players.get(id);
        const key = p && profileKey(client, p.name);
        if (!p || !key) { send(client.ws, { t: 'error', message: 'Sign in or pick another name to change your look' }); return; }
        // Looking is free in practice; changing a profile is not (a range skips the new-profile gate, so this would make one per name).
        if (practice) { send(client.ws, { t: 'error', message: 'Change your look from a match, not the range' }); return; }
        const r = profiles.equip(key, { [msg.slot]: msg.id }, true);
        p.cos = profiles.cos(key);
        send(client.ws, { t: 'equipped', equipped: r.equipped });
        if (!r.ok) send(client.ws, { t: 'error', message: 'That item is locked' });
        return;
      }
      case 'emote': {
        const now = Date.now();
        const p = world.players.get(id);
        // Too fast, or from a body that is not standing: dropped without a word, so spamming gets nothing back.
        if (!p || p.life.k !== 'alive' || now - client.lastEmoteAt < EMOTE_INTERVAL_MS) return;
        client.lastEmoteAt = now;
        sendEmote(p, msg.id);
        if (!practice) noteHumanEmote(social, p.id, msg.id);
        return;
      }
      case 'radio': {
        // Only the squad's room and the range have a radio; anything else, or a client tuning too fast, is dropped without a word.
        const now = Date.now();
        const p = world.players.get(id);
        if (!RADIO_MODES.includes(mode) || !p || now - client.lastRadioAt < RADIO_INTERVAL_MS) return;
        client.lastRadioAt = now;
        radioStation = msg.station;
        for (const c of joined()) send(c.ws, { t: 'radio', station: radioStation, by: p.name });
        return;
      }
      case 'friend': return friendMsg(client, msg.a, msg.id);
      case 'chat': {
        const now = Date.now();
        if (now - client.lastChatAt < CHAT_INTERVAL_MS) { send(client.ws, { t: 'error', message: 'Slow down' }); return; }
        client.lastChatAt = now;
        const p = world.players.get(id);
        if (!p) return;
        // A cheat code is applied and told only to its typist, never shown in chat (see cheats.ts).
        const cheat = cheatFor(msg.text);
        if (cheat) { send(client.ws, { t: 'chat', from: '', text: applyCheat(p, cheat), team: null }); return; }
        const text = moderator.mask(msg.text);
        sendChat(p, text);
        if (!practice) noteHumanChat(social, p.id, text);
        return;
      }
    }
  }

  /**
   * Friend invites waiting for an answer: whom each is to, from whom, and when it was sent. One unanswered for `FRIEND_INVITE_SHOWN_MS`
   * is gone (its plate left the invitee's screen then), so it can be sent again. Friendships themselves live in the world (`World.friends`).
   */
  const invites = new Map<number, Map<number, number>>();
  const asked = (to: number, from: number) => Date.now() - (invites.get(to)?.get(from) ?? -Infinity) < FRIEND_INVITE_SHOWN_MS;
  const lastInviteAt = new Map<number, number>();
  const clientOf = (id: number) => joined().find((c) => c.playerId === id) ?? null;
  const sendFriends = (id: number) => { const c = clientOf(id); if (c) send(c.ws, { t: 'friends', ids: friendsOf(world, id) }); };
  const friendNote = (id: number, text: string) => { const c = clientOf(id); if (c) send(c.ws, { t: 'friendNote', text }); };
  const dropInvite = (to: number, from: number) => { const set = invites.get(to); set?.delete(from); if (set && !set.size) invites.delete(to); };

  /** Friends play on one side: in a team mode, whoever sent the invite crosses to the other's team (bots then even the sides out). */
  function sameSide(stay: Player, move: Player) {
    if ((mode !== 'TDM' && mode !== 'DOM') || practice || stay.team === null || move.team === stay.team) return;
    move.team = stay.team;
    // What the mover set down or fired is theirs on their new side: a claymore, cloud or pole of theirs no longer serves the old one.
    for (const t of world.thrown) if (t.owner === move.id) t.team = stay.team;
    for (const b of world.bullets) if (b.owner === move.id) b.team = stay.team;
    for (const b of world.barrels) if (b.by?.attacker === move.id) b.by.team = stay.team;
    // Old-side damage between the mover and their new teammates no longer counts for kills or assists.
    for (const q of world.players.values()) {
      if (q.id === move.id || q.team !== stay.team) continue;
      if (q.life.k === 'alive') q.life.hits = q.life.hits.filter((h) => h.by !== move.id);
      if (move.life.k === 'alive') move.life.hits = move.life.hits.filter((h) => h.by !== q.id);
    }
    friendNote(move.id, `You joined ${stay.name}'s team.`);
    seatsChanged();
  }

  /**
   * A friend invite, its answer, or the end of a friendship. An invite to a bot goes out like any other, as far as its sender can tell, and
   * simply never gets an answer, as one to a person who ignores it: nothing tells a player who in the room is a bot.
   */
  function friendMsg(client: Extract<Client, { k: 'joined' }>, action: FriendAction, other: number) {
    const id = client.playerId;
    const me = world.players.get(id), them = world.players.get(other);
    if (!me || other === id) return;
    switch (action) {
      case 'invite': {
        if (!them) { friendNote(id, 'Only players can be friends.'); return; }
        if (areFriends(world, id, other)) return;
        // They asked first: inviting them back is a yes.
        if (asked(id, other)) { friendMsg(client, 'accept', other); return; }
        const now = Date.now();
        if (now - (lastInviteAt.get(id) ?? -Infinity) < FRIEND_INVITE_MS) { friendNote(id, 'Slow down'); return; }
        lastInviteAt.set(id, now);
        if (asked(other, id)) { friendNote(id, `Already asked ${them.name}.`); return; }
        invites.set(other, (invites.get(other) ?? new Map()).set(id, now));
        const to = clientOf(other);
        if (to) send(to.ws, { t: 'friendInvite', from: id, name: me.name });
        friendNote(id, `Friend invite sent to ${them.name}.`);
        return;
      }
      case 'accept': {
        if (!asked(id, other)) return;
        dropInvite(id, other);
        dropInvite(other, id);
        if (!them) return;
        befriend(world, id, other);
        sameSide(me, them);
        // Whoever asked comes straight to their new friend's side, in every mode.
        joinFriend(world, them, me);
        sendFriends(id);
        sendFriends(other);
        friendNote(id, `You and ${them.name} are friends now.`);
        friendNote(other, `${me.name} accepted: you're friends now.`);
        return;
      }
      case 'decline':
        if (!asked(id, other)) return;
        dropInvite(id, other);
        if (them) friendNote(other, `${me.name} declined your friend invite.`);
        return;
      case 'remove':
        if (!areFriends(world, id, other)) return;
        unfriend(world, id, other);
        sendFriends(id);
        sendFriends(other);
        if (them) friendNote(other, `${me.name} is no longer your friend.`);
        return;
    }
  }

  function disconnect(ws: WebSocket) {
    const c = clients.get(ws);
    clients.delete(ws);
    backlogSince.delete(ws);
    if (c?.k !== 'joined') return;
    const left = world.players.get(c.playerId);
    if (mode === 'BR' && left && world.royale?.entrants.includes(left.id) && !world.royale.out.includes(left.id) && seatOpen(null)) takeSeat(world, addBot(null), left);
    const walk = walked.get(c.playerId);
    const key = left ? profileKey(c, left.name) : null;
    if (key && walk?.px && !practice) profiles.record(key, { distance: walk.px });
    const owed = mode === 'ZOM' ? settleLeaver(zomWatch, c.playerId) : null;
    if (key && owed && !practice) profiles.record(key, { zom: owed });
    walked.delete(c.playerId);
    const friends = friendsOf(world, c.playerId);
    invites.delete(c.playerId);
    for (const to of [...invites.keys()]) dropInvite(to, c.playerId);
    lastInviteAt.delete(c.playerId);
    removePlayer(world, c.playerId);
    for (const f of friends) sendFriends(f);
    creditLives(c);
    if (key && !practice) profiles.notice(key);
    seatsChanged();
  }

  function applyInputs() {
    for (const c of joined()) {
      const next = takeInput(c.inputs, world.tick);
      if (next) setInput(world, c.playerId, next.seq, next.input, next.viewAt, next.rewindCapMs);
    }
  }

  function advance(): GameEvent[] {
    const events: GameEvent[] = [];
    for (let i = 0; i < stepsPerTick; i++) {
      applyInputs();
      const t0 = performance.now();
      thinkBots(world, bots, botRand);
      if (!practice) socialTick(social, world, bots, botOut);
      const t1 = performance.now();
      step(world, TICK_MS);
      net.botMs += t1 - t0; net.stepMs += performance.now() - t1;
      events.push(...world.events);
      if (!practice) creditProfiles(world.events);
      creditLives();
    }
    if (practice) { /* nothing is paid */ } else if (mode === 'ZOM') payRun(); else payRound();
    // A round that starts (after a banner, or at once when the clock ran out with nobody to crown) brings a fresh lobby of bots.
    if (world.match !== seenMatch) {
      if (seenMatch && world.match.k === 'playing' && !practice && mode !== 'ZOM') nextLobby();
      seenMatch = world.match;
    }
    churn();
    seatTick();
    // Bots in a room are seen there: their records' last seen follows (botprofile.ts).
    if (world.tick % 1800 === 0) for (const id of bots.keys()) { const p = world.players.get(id); if (p) noteBotSeen(p.name); }
    for (const c of joined()) notify(c);
    return events;
  }

  balanceBots();
  let seatedRoyale = world.royale;
  let seatedEntrants = world.royale?.entrants.length ?? 0;
  /** Set by close(): a socket that reaches a closed room is turned away (one still finishing its close handshake was already let go). */
  let closed = false;

  return {
    id,
    world,
    connect(ws, ip = '') {
      if (closed) { ws.close(1001, 'room closed'); return; }
      clients.set(ws, { k: 'lobby', ws, ip });
      const allow = makeTokenBucket(limits.messagesPerSec, limits.messageBurst);
      const joinTimer = setTimeout(() => { if (clients.get(ws)?.k === 'lobby') ws.close(1008, 'join timeout'); }, limits.joinTimeoutMs);
      // A socket can die without a close frame (a dropped network, a proxy that lingers); unanswered pings are the only signal.
      let answeredPing = true;
      // The worst of the last few round trips, so ordinary jitter between pings does not shrink the rewind a shot needs.
      let rtts: number[] = [];
      let pinged: { id: number; at: number } | null = null;
      let pingId = 0;
      const ping = () => {
        pinged = { id: ++pingId, at: Date.now() };
        ws.ping(String(pinged.id));
      };
      ws.on('pong', (data) => {
        answeredPing = true;
        if (pinged === null || String(data) !== String(pinged.id)) return;
        rtts = [...rtts.slice(1 - RTT_SAMPLES), Date.now() - pinged.at];
        pinged = null;
      });
      const heartbeat = setInterval(() => {
        if (!answeredPing) { ws.terminate(); return; }
        answeredPing = false;
        ping();
      }, limits.heartbeatMs);
      const rttTimer = setInterval(ping, limits.rttPingMs);
      ws.on('message', (data, isBinary) => {
        if (!allow(Date.now())) { ws.close(1008, 'too many messages'); return; }
        const msg = isBinary ? null : parseClientMsg(data.toString());
        if (!msg) { send(ws, { t: 'error', message: 'Bad message' }); return; }
        const client = clients.get(ws);
        // Thrown here, inside the socket's event, a fault in one message would be an uncaught exception: the whole process, every room, gone.
        try {
          if (client) handle(client, msg, rewindCapFor(rtts.length > 0 ? Math.max(...rtts) : null));
        } catch (err) {
          fault(`room ${id} handling '${msg.t}'`, err);
        }
      });
      ws.on('close', () => { clearTimeout(joinTimer); clearInterval(heartbeat); clearInterval(rttTimer); disconnect(ws); });
      // ws emits 'error' for protocol violations like oversized frames; unhandled, it kills the process.
      ws.on('error', () => ws.terminate());
    },
    tick() {
      // A room nobody is playing in stands still: its bots would otherwise burn the server's whole CPU share around the clock.
      if (joined().length === 0) return;
      net.ticked++;
      const a0 = performance.now();
      const events = advance();
      net.advanceMs += performance.now() - a0;
      if (world.royale !== seatedRoyale || (world.royale && world.royale.entrants.length !== seatedEntrants)) {
        seatedRoyale = world.royale;
        balanceBots();
        seatedEntrants = world.royale?.entrants.length ?? 0;
      }
      if (world.wallsVersion !== wallsVersion) {
        wallsVersion = world.wallsVersion;
        const walls = wallViews(world);
        for (const c of joined()) send(c.ws, { t: 'walls', worldSize: MAPS[world.map].size, map: world.map, walls });
      }
      const now = Date.now();
      const s0 = performance.now();
      for (const c of joined()) {
        const ws = c.ws;
        if (ws.readyState !== ws.OPEN) continue;
        // A reader that has stopped (a throttled or frozen tab, a dead link) must not be fed: every queued snapshot is stale by the time it is read,
        // and the backlog is memory and write work the room keeps paying for. The encoder runs only for snapshots that go out, so its deltas stay true.
        if (ws.bufferedAmount > limits.maxBufferedBytes) {
          const since = backlogSince.get(ws) ?? now;
          backlogSince.set(ws, since);
          if (now - since >= limits.stallMs) ws.terminate();
          net.skipped++;
          continue;
        }
        backlogSince.delete(ws);
        // The aim look-ahead's widening is held per client as its camera eases (lookahead.ts), stepped only for snapshots that go out.
        const me = world.players.get(c.playerId);
        c.look = holdLook(c.look, me ? interestLook(world, me) : NO_LOOK, world.now - c.lookAt);
        c.lookAt = world.now;
        const data = c.encode(snapshotFor(world, c.playerId, events, c.aspect, c.look));
        net.bytes += data.length;
        net.snaps++;
        ws.send(data);
      }
      net.sendMs += performance.now() - s0;
    },
    info() {
      return { id, mode, map: world.map, players: world.players.size, humans: joined().length };
    },
    netStats() {
      const sizeOf = (v: unknown) => (Array.isArray(v) ? v.length : v instanceof Map || v instanceof Set ? v.size : null);
      const sizes: Record<string, number> = {};
      for (const [k, v] of Object.entries(world)) { const n = sizeOf(v); if (n !== null) sizes[k] = n; }
      for (const p of world.players.values()) for (const [k, v] of Object.entries(p)) { const n = sizeOf(v); if (n !== null) sizes[`p.${k}`] = (sizes[`p.${k}`] ?? 0) + n; }
      const out = { id, mode, humans: joined().length, players: world.players.size, queues: joined().map((c) => c.inputs.waiting.length), buffered: joined().map((c) => c.ws.bufferedAmount), botMemKb: Math.round(JSON.stringify([...bots.values()]).length / 1024), sizes, ...net };
      net.bytes = net.snaps = net.skipped = net.ticked = net.botMs = net.stepMs = net.advanceMs = net.sendMs = 0;
      return out;
    },
    forgetGuest(name) {
      for (const c of joined()) if (c.guest?.toLowerCase() === name.toLowerCase()) c.guest = null;
    },
    close() {
      // Seated players leave now, so their lives and walks are credited before a shutting-down server flushes and exits;
      // a 'close' event that comes later (or never, from a peer that ignores the close frame) then finds nothing to do.
      closed = true;
      for (const ws of [...clients.keys()]) {
        disconnect(ws);
        ws.close();
      }
    },
  };
}
