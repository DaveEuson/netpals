// Runnable check for lib/scheduler.js:  npm test -- scheduler   (add -- --live to also ping the real model)
// 1. Simulates 400 days of 5-minute ticks per chattiness level and checks each averages its daily target.
// 2. Checks the gates (quiet hours, 20-minute gap, away) and the weighted buddy pick.
// 3. Fires against a fake model to check message cleanup, the away-message handoff, what buddies know about you,
//    and the "still there?" check-in rules.
// 4. --live: one real ping per seeded buddy from the auto-detected model, checked against the same rules.
// Runs in a throwaway data folder, so your real netpals.db is never touched.
const fs = require("fs");
const os = require("os");
const path = require("path");
process.env.NETPALS_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "netpals-check-"));

const db = require("../../lib/db");
const llm = require("../../lib/llm");
const { createScheduler, inQuiet, fireChance, canPing, pickBuddy, TARGET, TICK_MS, GAP_MS } = require("../../lib/scheduler");

let failed = 0;
const check = (ok, label) => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}`); if (!ok) failed++; };
const at = (h, m = 0, dayOffset = 1) => { const d = new Date(); d.setDate(d.getDate() + dayOffset); d.setHours(h, m, 0, 0); return d; };
const sentences = (t) => (t.match(/[\s\S]*?(?:[.!?…]+["')\]]*(?=\s|$)|$)/g) || []).filter((x) => x.trim()).length;
const questions = (t) => (t.match(/\?+/g) || []).length;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(25)) if (ok()) return true; return false; };

(async () => {
  // 1. A simulated day hits each level's target.
  const base = { provider: "x", awayMessage: "", quietStart: 22, quietEnd: 8 };
  for (let level = 1; level <= 4; level++) {
    const s = { ...base, chattiness: level };
    const p = fireChance(level, 22, 8);
    let fires = 0;
    const DAYS = 400;
    for (let d = 0; d < DAYS; d++) {
      let last = -Infinity;
      for (let t = at(0, 0, d).getTime(); t < at(0, 0, d + 1).getTime(); t += TICK_MS) {
        if (canPing(s, new Date(t), last) && Math.random() < p) { fires++; last = t; }
      }
    }
    const avg = fires / DAYS;
    check(Math.abs(avg - TARGET[level]) / TARGET[level] < 0.12, `chattiness ${level}: ${avg.toFixed(1)} pings/day, target ${TARGET[level]} (p=${p.toFixed(3)} per tick)`);
  }
  check(fireChance(0, 22, 8) === 0, "chattiness 0 never fires");

  // 2. Gates and pick.
  const s = { ...base, chattiness: 4 };
  check(inQuiet(at(23), 22, 8) && inQuiet(at(7, 59), 22, 8) && !inQuiet(at(8), 22, 8) && !inQuiet(at(21, 59), 22, 8), "quiet hours 10pm-8am wrap past midnight");
  check(!canPing(s, at(23), 0), "no pings in quiet hours");
  check(!canPing(s, at(14), at(14).getTime() - GAP_MS + 60_000) && canPing(s, at(14), at(14).getTime() - GAP_MS), "20-minute gap holds, then releases");
  check(!canPing({ ...s, awayMessage: "lunch" }, at(14), 0), "no pings while you're away");
  const pool = [{ status: "online", cadenceWeight: 0.8 }, { status: "idle", cadenceWeight: 0.2 }, { status: "away", cadenceWeight: 1 }, { status: "offline", cadenceWeight: 1 }];
  const tally = [0, 0, 0, 0];
  for (let i = 0; i < 20_000; i++) tally[pool.indexOf(pickBuddy(pool))]++;
  check(tally[2] === 0 && tally[3] === 0 && Math.abs(tally[0] / 20_000 - 0.8) < 0.02, `pick follows cadenceWeight and skips away/offline (${tally.join("/")})`);

  // 3. Fake model: messy output is cleaned to the rules; the away message reaches the next buddy once.
  let lastSystem = "";
  const fake = async ({ system }) => { if (/tiny notebook/.test(system)) return "NONE"; lastSystem = system; return 'gordo_in_accounting: "hey! did you eat lunch? are you drinking water? here\'s a plan:\n1. eat\n2. sleep"'; };
  const sched = createScheduler({ chat: fake });
  const gordo = db.buddies().find((b) => b.screenName === "gordo_in_accounting");
  db.setSettings({ provider: "local", chattiness: 4 });
  sched.setAway("out to lunch");
  check(db.settings().awayMessage === "out to lunch", "away message saved");
  sched.setAway("");
  check(db.settings().lastAwayText === "out to lunch" && !db.settings().awayMessage, "coming back hands the away message on");
  let backs = 0;
  const timed = createScheduler({ chat: fake, onBack: () => backs++ });
  timed.setAway("coffee", 0.002); // about a tenth of a second
  check(db.settings().awayMessage === "coffee" && db.settings().awayUntil > Date.now(), "a come-back time is saved with the away message");
  await new Promise((r) => setTimeout(r, 300));
  check(!db.settings().awayMessage && db.settings().awayUntil === 0 && db.settings().lastAwayText === "coffee" && backs === 1, "the timer brings you back and tells the windows");
  timed.setAway("still here", 0);
  check(db.settings().awayMessage === "still here" && db.settings().awayUntil === 0, "no limit means no timer");
  timed.setAway("");
  db.setSettings({ lastAwayText: "out to lunch", lastAwayMinutes: 1 }); // the hand-off the prompt check below reads
  const msg = await sched.fire(gordo, at(14, 5));
  check(msg?.text === "hey! did you eat lunch?", `cleanup keeps 1-2 sentences, 1 question, no list or name prefix -> "${msg?.text}"`);
  check(prompts().cleanMessage("omg hiii 🎉🔥 u there?? i miss u!!", gordo) === "omg hiii u there??", "emoji stripped, emoticon-free text kept, stops at the question");
  check(prompts().cleanMessage("Hey! 👋🏼 Just saw you online!", gordo) === "Hey! Just saw you online!", "skin-tone leftovers go with the emoji");
  // pictures: image parts when the model can look, a line about the file when it can't
  let got = null;
  const looker = createScheduler({ chat: async ({ system, messages }) => { if (/tiny notebook/.test(system)) return "NONE"; got = messages[0].content; return "cute cat"; }, picture: async () => "data:image/jpeg;base64,AAAA" });
  db.addMessage(gordo.id, "me", "", Date.now(), "123-cat.jpg");
  await looker.reply(gordo.id);
  check(Array.isArray(got) && got[0].text === "(sent you a picture)" && got[1].image_url.url.startsWith("data:image/jpeg"), "a picture goes to a seeing model as an image part");
  const blind = createScheduler({ chat: async ({ system, messages }) => { if (/tiny notebook/.test(system)) return "NONE"; got = messages[0].content; return "cant see it"; } });
  db.addMessage(gordo.id, "me", "look", Date.now(), "124-dog.png");
  await blind.reply(gordo.id);
  check(typeof got === "string" && got.startsWith("look\n") && got.includes("dog.png") && got.includes("can't open pictures"), `a blind model hears about the file instead: ${JSON.stringify(got).slice(0, 60)}`);
  // Buddy Chat: one to three members answer in turn, then maybe one riffs on the last buddy line
  db.setSettings({ chatRoom: db.buddies().map((b) => b.id) });
  for (const b of db.buddies()) db.updateBuddy(b.id, { status: "online" });
  let roomSys = "";
  const room = createScheduler({ chat: async ({ system }) => { roomSys = system; return /riff on what/.test(system) ? "lol same" : "hey room"; } });
  db.addRoomMessage("me", "hey everyone");
  const n = await room.roomReply();
  const lines = db.roomMessages(10).filter((m) => m.role === "buddy");
  check(n >= 1 && n <= 3 && (lines.length === n || lines.length === n + 1) && new Set(lines.slice(0, n).map((m) => m.fromId)).size === n, `room: ${n} answered in turn${lines.length > n ? ", then one riffed" : ""}`);
  check(/in a chat room/.test(roomSys) && /the host: hey everyone/.test(roomSys) && /the host/.test(roomSys) && !/dialtone/.test(roomSys), "the room prompt names the room and the host's line, never your screen name");
  db.setSettings({ chatRoom: null });
  check(prompts().cleanMessage("Hey gordo_in_accounting, perks of being a night owl, huh?", gordo) === "Hey, perks of being a night owl, huh?" && prompts().cleanMessage("hey there Gordon! lunch?", gordo) === "hey, lunch?", "a buddy greeting you with their own name loses the name");
  check(prompts().cleanMessage("<note>Boss moved deadlines, huh. Guess you'll burn the midnight oil again.<br> Lemme know if you wanna grab a bite", gordo) === "Boss moved deadlines, huh. Guess you'll burn the midnight oil again.", "a reply wrapped in an unclosed note still gets through, minus the tags");
  check(prompts().cleanMessage("i <3 this. ok?", gordo) === "i <3 this. ok?", "<3 isn't a tag");
  check(prompts().cleanMessage('"<note>unclosed, but hey!! long day?', gordo) === "unclosed, but hey!! long day?", "a stray quote before an unclosed note doesn't swallow the reply");
  check(prompts().cleanMessage("omg seriously?! it's this flowy synth stuff, ya know? wait what are you up to??", gordo) === "omg seriously?! it's this flowy synth stuff, ya know?"
    && prompts().cleanMessage("u there?? i miss u!!", gordo) === "u there??", "an opening \"omg seriously?!\" doesn't end the message before the answer; a real question still does");
  check(prompts().cleanMessage("(11:43 AM) you: omg rad! what kinda beats?", gordo) === "omg rad! what kinda beats?"
    && prompts().cleanMessage("[11:43 AM] you (gordo_in_accounting): per my last IM, no.", gordo) === "per my last IM, no.", "a transcript prefix echoed in parentheses, or with the buddy's own label, comes off too");
  // Who said what: Tasha said she was making beats, you asked what kind, and she asked you about your music.
  const tasha0 = db.buddies().find((b) => b.screenName === "xXtashaRAWRxX");
  const beats = [{ role: "me", text: "hey dude- whats up", ts: Date.now() }, { role: "buddy", text: "just making some beats", ts: Date.now() }];
  const tsys = prompts().buddySystem(tasha0, { recent: beats, reply: true });
  check(tsys.includes("you (xXtashaRAWRxX): just making some beats") && tsys.includes("them: hey dude") && /answer it about yourself/.test(tsys),
    "a buddy's own lines carry their screen name, and they're told to answer about themselves");
  check(/slang people really said in 2006/.test(tsys) && !/slang people really said/.test(prompts().buddySystem({ ...gordo, era: 0 }, {})), "a buddy with an era is told to keep to its slang; a present-day one isn't");
  check(prompts().laterSlang("omg u r so on fleek!", tasha0) === "on fleek" && prompts().laterSlang("It's LIT!!", tasha0) === "it's lit"
    && prompts().laterSlang("i lit a candle and the fire alarm went off", tasha0) === "" && prompts().laterSlang("so on fleek", { ...tasha0, era: 2019 }) === ""
    && prompts().laterSlang("no cap", { ...tasha0, era: 0 }) === "", "slang from after a buddy's era is spotted; plain words, later eras and the present day aren't");
  let tries = 0, canned = [];
  const picky = createScheduler({ chat: async ({ system }) => (/tiny notebook/.test(system) ? "NONE" : canned[tries++]) });
  canned = ["omg u r so on fleek!", "omg that's so tight!! mostly crunk stuff"];
  db.addMessage(tasha0.id, "me", "No way- what kind of music?");
  check((await picky.reply(tasha0.id))?.text === "omg that's so tight!! mostly crunk stuff" && tries === 2, "slang from after her era gets one more try");
  tries = 0; canned = ["it's lit", "so lit"];
  db.addMessage(tasha0.id, "me", "and the drums?");
  check((await picky.reply(tasha0.id))?.text === "it's lit" && tries === 2, "and if the retry slips too, the first answer goes out: one retry, never a loop");
  check(prompts().appendNote("They have a cat named Pixel; Starts a library job Monday", "They have a cat") === "They have a cat named Pixel; Starts a library job Monday" && prompts().appendNote("They have a cat", "They have a cat named Pixel") === "They have a cat named Pixel", "a note that says less than one already kept is dropped; one that says more replaces it");
  const modern = { ...gordo, era: 0 };
  check(/present day/.test(prompts().buddySystem(modern, {})) && !/stuck in/.test(prompts().buddySystem(modern, {})) && prompts().usesEmoji(modern) && /stuck in 2003/.test(prompts().buddySystem(gordo, {})), "era 0 is the present day: no year, emoji allowed; Gordon stays stuck in 2003");
  const mk = (era) => prompts().toBuddy({ name: "A", screenName: "a_b", personaPrompt: "A test.", era }).era;
  check(mk("0") === 0 && mk(0) === 0 && mk("1970") === 1985 && mk(2999) === new Date().getFullYear() && mk("abc") === 2003, `era parsing: Today, floor 1985, ceiling this year, default 2003 (${[mk("0"), mk("1970"), mk(2999), mk("abc")]})`);
  const zoomer = { ...gordo, era: 2019 };
  check(prompts().cleanMessage("omg hiii 🎉 u there??", zoomer) === "omg hiii 🎉 u there??" && /emoji or two/.test(prompts().buddySystem(zoomer, {})) && /No emoji/.test(prompts().buddySystem(gordo, {})), "a 2019 buddy keeps emoji and is told they're fine; 2003 Gordon isn't");
  check(prompts().cleanAway('"Out gettin snacks!! back soon? 🍕"') === "Out gettin snacks!!", "away line: one sentence, no quotes or emoji");
  check(lastSystem.includes('"out to lunch"') && lastSystem.includes("2003") && !lastSystem.includes("about their day"), "prompt carries away text and era, and no day line with no calendar");
  check(db.settings().lastAwayText === "", "away handoff is used once");
  await sched.fire(gordo, at(14, 30));
  check(!lastSystem.includes("out to lunch") && lastSystem.includes("hey! did you eat lunch?"), "next prompt drops the away note and shows the thread");
  // a model that never writes <note> still leaves a memory, through the second call
  const forgetful = createScheduler({ chat: async ({ system }) => (/tiny notebook/.test(system) ? "Their cat Pixel knocked coffee on the keyboard." : "at least it's friday, right?") });
  db.updateBuddy(gordo.id, { notes: "" });
  db.addMessage(gordo.id, "me", "my cat pixel knocked my coffee onto the keyboard this morning, whole desk is sticky");
  await forgetful.reply(gordo.id);
  await wait(50); // the notebook call runs after the reply is out
  check(db.buddy(gordo.id).notes === "Their cat Pixel knocked coffee on the keyboard", `no <note> from the model: a second call keeps the memory anyway (${db.buddy(gordo.id).notes})`);
  let noteAsks = 0;
  const terse = createScheduler({ chat: async ({ system }) => { if (/tiny notebook/.test(system)) noteAsks++; return "ok"; } });
  db.addMessage(gordo.id, "me", "lol ok");
  await terse.reply(gordo.id);
  db.addMessage(gordo.id, "me", "quick question, whats the capital of australia these days");
  await terse.reply(gordo.id);
  check(noteAsks === 0 && prompts().cleanNote("NONE") === "" && prompts().cleanNote('"Starts a library job Monday."') === "Starts a library job Monday" && prompts().cleanNote("I'm a large language model designed to help") === "", "short lines and trivia questions skip the memory call; NONE, quotes and a model talking about itself are dropped");
  // What gemma4:12b's buddies noted in check-chat, 2026-11-15: "none", "they think i'm a bot", "it's 2026", the cat twice.
  check(prompts().cleanNote("none") === "" && prompts().cleanNote("they think i'm a bot") === "" && prompts().cleanNote("it's 2026") === ""
    && prompts().appendNote("Owns a cat named Pixel", "They have a cat") === "Owns a cat named Pixel"
    && prompts().appendNote("They have a cat", "Has a cat named Pixel who knocks things over") === "Has a cat named Pixel who knocks things over",
    "notes about the buddy or the date are dropped, and a note is known when its words already are");
  db.updateBuddy(gordo.id, { notes: "" });
  const tagged = createScheduler({ chat: async ({ system }) => (/tiny notebook/.test(system) ? "NONE" : "sure, lunch at noon <note>none</note>") });
  db.addMessage(gordo.id, "me", "i'm thinking about getting lunch at noon, you in?");
  await tagged.reply(gordo.id);
  check(db.buddy(gordo.id).notes === "", `a <note> in the reply goes through the same filter (${db.buddy(gordo.id).notes})`);
  check(prompts().cleanMessage("[9:25 AM] them: hey gordon [9:25 AM] you (gordo_in_accounting): lunch at noon?", gordo) === "lunch at noon?"
    && prompts().cleanMessage("lol pixel's a menace <3 note>pixel, their cat", gordo) === "lol pixel's a menace <3"
    && prompts().cleanMessage("love the <3 you sent", gordo) === "love the <3 you sent",
    "a reply that carries on the conversation log keeps only the buddy's own line; a half-written note tag goes; a heart stays");
  const omg = prompts().buddySystem(tasha0, { recent: [{ role: "me", text: "hey", ts: Date.now() }, { role: "buddy", text: "omg hiii!!", ts: Date.now() }], reply: true, you: {} });
  check(/started with "omg"\. Start this one with a different word/.test(omg) && /life of your own/.test(omg) && /Don't flatter them/.test(omg),
    "buddies are told to bring their own lives, not to flatter, and the word their last message started with");
  // The starting buddies' first personalities give way to today's, unless someone edited them.
  const FIRST_GORDO = "A dry-witted coworker two cubicles over. Deadpan, economical, secretly kind. You comment on the absurdity of the workday in one flat line and leave it there. 2003 texture: cubicles, the fax machine, a Blackberry that never stops, breakroom coffee, 'per my last IM'. Never cheer, never nag, never list. One question at most, and it's usually about lunch.";
  const tashaWas = db.buddy(tasha0.id).personaPrompt;
  db.updateBuddy(gordo.id, { personaPrompt: FIRST_GORDO });
  db.updateBuddy(tasha0.id, { personaPrompt: "A hype friend who has calmed down a little." });
  db.open(db.dir);
  check(/printer feud with marketing/.test(db.buddy(gordo.id).personaPrompt) && db.buddy(tasha0.id).personaPrompt === "A hype friend who has calmed down a little.",
    "an unedited starting personality is updated on open; an edited one is left alone");
  db.updateBuddy(tasha0.id, { personaPrompt: tashaWas });
  const seen = new Set();
  const drifter = createScheduler({ chat: async () => "gone fishin, brb", onPresence: (b) => seen.add(b.status) });
  for (let i = 0; i < 60; i++) await drifter.drift(at(14));
  check(seen.size >= 3, `presence drifts between states (${[...seen].join(", ")})`);

  // 3a. You: the prompt carries what you told setup; without a gender, buddies are told not to guess one.
  const you = { screenName: "dialtone_dave", age: 41, gender: "", about: "makes synth music, owns too many cables" };
  const sys = prompts().buddySystem(gordo, { you, recent: [] });
  check(!sys.includes("dialtone_dave") && sys.includes("41 years old") && sys.includes("too many cables") && sys.includes("don't know their gender"), "prompt carries your age and about (not your screen name); no gender guessing");
  check(!prompts().buddySystem(gordo, { you: { ...you, gender: "man" } }).includes("don't know their gender"), "a gender you give replaces the don't-guess rule");

  // 3b. "Still there?": one check-in after an unanswered IM, only from buddies who are the type, never twice in a row.
  let asked = "";
  const nudger = createScheduler({ chat: async ({ messages }) => { asked = messages[0].content; return "helloooo, earth to you :P"; } });
  const tasha = db.buddies().find((b) => b.screenName === "xXtashaRAWRxX");
  const mari = db.buddies().find((b) => b.screenName === "stillwaterMB");
  db.setSettings({ chattiness: 2, nudges: true, awayMessage: "" });
  for (const b of [tasha, mari]) db.updateBuddy(b.id, { status: "online" });
  db.addMessage(tasha.id, "me", "hey");
  const t0 = db.addMessage(tasha.id, "buddy", "omg guess what");
  const n1 = await nudger.checkIn(tasha.id, t0.id, at(14, 6));
  check(n1?.text === "helloooo, earth to you :P" && /haven't answered/.test(asked), `unanswered IM gets a check-in: "${n1?.text}"`);
  check((await nudger.checkIn(tasha.id, n1.id, at(14, 12))) === null, "never a second check-in in a row");
  db.addMessage(tasha.id, "me", "sorry, back");
  const t2 = db.addMessage(tasha.id, "buddy", "yay");
  db.addMessage(tasha.id, "me", "so anyway");
  check((await nudger.checkIn(tasha.id, t2.id, at(14, 20))) === null, "no check-in once you've answered");
  const t3 = db.addMessage(tasha.id, "buddy", "ok real question");
  const m0 = db.addMessage(mari.id, "buddy", "how's the afternoon?");
  check((await nudger.checkIn(mari.id, m0.id, at(14, 26))) === null, "a buddy who gives you space doesn't check in");
  db.setSettings({ nudges: false });
  check((await nudger.checkIn(tasha.id, t3.id, at(14, 30))) === null, "the global switch turns check-ins off");
  db.setSettings({ nudges: true, awayMessage: "lunch" });
  check((await nudger.checkIn(tasha.id, t3.id, at(14, 30))) === null, "no check-ins while you're away");
  db.setSettings({ awayMessage: "" });
  check((await nudger.checkIn(tasha.id, t3.id, at(23, 30))) === null, "no check-ins in quiet hours");
  check((await nudger.checkIn(tasha.id, t3.id, at(14, 30)))?.text === "helloooo, earth to you :P", "same IM, all clear: the check-in goes");

  // 3b2. A calendar (the fake's: a team sync every day from 1 to 3): no IM out of the blue and no check-in during a
  // meeting, and afterwards buddies know what was on.
  let calSystem = "";
  const pinger = createScheduler({ chat: async ({ system }) => { calSystem = system; return "so how'd it go?"; }, rand: () => 0 });
  db.setSettings({ calendarUrl: `${process.env.NETPALS_TEST_MODEL.replace(/\/v1\/?$/, "")}/calendar.ics`, chattiness: 4 });
  db.addMessage(tasha.id, "me", "ok ok");
  const t4 = db.addMessage(tasha.id, "buddy", "so??");
  check((await pinger.tick(at(14))) === null, "no IM out of the blue while a meeting's on");
  check((await nudger.checkIn(tasha.id, t4.id, at(14, 30))) === null, "no check-in while a meeting's on");
  check((await nudger.checkIn(tasha.id, t4.id, at(15, 5)))?.text === "helloooo, earth to you :P", "the check-in goes once it's over");
  const after = await pinger.tick(at(16));
  check(after?.text === "so how'd it go?" && /Already over: Team sync at 1(3)?:00/.test(calSystem) && /ask how it went/.test(calSystem), `after the meeting a buddy IMs, knowing what was on: "${calSystem.match(/From their calendar[^\n]*/)?.[0]}"`);
  db.setSettings({ calendarUrl: "", chattiness: 2 });

  // 3c. Feedback: thumbs nudge cadence, votes can be changed or taken back, the third 👎 of a day drops chattiness once.
  const tash = db.buddies().find((b) => b.screenName === "xXtashaRAWRxX");
  const ids = [1, 2, 3, 4].map((i) => db.addMessage(tash.id, "buddy", `ping ${i}`).id);
  const w0 = db.buddy(tash.id).cadenceWeight;
  const w = () => db.buddy(tash.id).cadenceWeight;
  db.vote(ids[0], 1);
  check(Math.abs(w() - (w0 + 0.05)) < 1e-9, `👍 nudges cadence up 0.05 (${w0} -> ${w()})`);
  db.vote(ids[0], 0);
  check(Math.abs(w() - w0) < 1e-9, "taking the 👍 back undoes it");
  db.vote(ids[0], -1);
  check(Math.abs(w() - (w0 - 0.1)) < 1e-9, `👎 nudges cadence down 0.1 (-> ${w()})`);
  db.vote(ids[0], 1);
  check(Math.abs(w() - (w0 + 0.05)) < 1e-9, "switching 👎 to 👍 swaps the nudge");
  check(db.vote(db.addMessage(tash.id, "me", "hi").id, 1) === null, "your own messages can't be voted on");
  db.setSettings({ chattiness: 4, lastDropDay: "" });
  const r2 = db.vote(ids[1], -1), r3 = db.vote(ids[2], -1);
  check(r2.chattiness === undefined && r3.chattiness === undefined && db.settings().chattiness === 4, "two 👎 today: chattiness stays");
  const r4 = db.vote(ids[3], -1);
  check(r4.chattiness === 3 && db.settings().chattiness === 3, "third 👎 today turns chattiness down a notch");
  db.vote(ids[0], -1);
  check(db.settings().chattiness === 3, "a fourth 👎 the same day doesn't drop it again");
  for (let i = 0; i < 20; i++) db.vote(db.addMessage(tash.id, "buddy", "x").id, -1);
  check(w() === 0.05, `cadence never drops below 0.05 (${w()})`);

  // 4. Live model.
  // lines saved in the same millisecond keep the order they were saved in
  const same = Date.now();
  ["first", "second", "third"].forEach((x) => db.addMessage(gordo.id, "me", `tie ${x}`, same));
  ["first", "second", "third"].forEach((x) => db.addRoomMessage("me", `tie ${x}`));
  check(db.lastMessages(gordo.id, 3).map((m) => m.text).join() === "tie first,tie second,tie third" &&
    db.roomMessages(3).map((m) => m.text).join() === "tie first,tie second,tie third", "lines with the same timestamp keep their order");
  // a Mac starts in Pinstripe and ignores dark mode until you choose; everywhere else starts in Dial-Up
  const mac = process.platform === "darwin";
  check(db.settings().theme === (mac ? "pinstripe" : "dialup") && db.settings().darkWithSystem === !mac, `this ${mac ? "Mac" : "PC"} starts in ${db.settings().theme}`);
  // a damaged settings value keeps its default instead of stopping the app
  require("better-sqlite3")(path.join(process.env.NETPALS_DATA, "netpals.db")).prepare("UPDATE settings SET value = '{oops' WHERE key = 'quietStart'").run();
  db.setSettings({ quietStart: 22 });
  require("better-sqlite3")(path.join(process.env.NETPALS_DATA, "netpals.db")).prepare("UPDATE settings SET value = '{oops' WHERE key = 'quietStart'").run();
  check(db.settings().quietStart === 22 && db.settings().chattiness !== undefined, "a damaged settings value falls back to its default");
  // a burst of lines gets one answer
  let burstCalls = 0;
  const burst = createScheduler({ replyPause: 300, chat: async ({ system }) => { if (!/tiny notebook/.test(system)) burstCalls++; return "ok ok, one at a time"; } });
  db.updateBuddy(gordo.id, { status: "online" });
  const answers = [];
  for (const line of ["hey", "you there", "?"]) { db.addMessage(gordo.id, "me", line); answers.push(burst.reply(gordo.id)); await new Promise((r) => setTimeout(r, 100)); }
  await Promise.all(answers);
  check(burstCalls === 1 && db.lastMessages(gordo.id, 1)[0].text === "ok ok, one at a time", `three quick lines, one answer (${burstCalls})`);
  // a line sent while they're writing: they start over and answer both, once
  const heard = [];
  const writer = createScheduler({ replyPause: 100, chat: async ({ system, messages }) => {
    if (/tiny notebook/.test(system)) return "NONE";
    heard.push(JSON.stringify(messages)); await wait(400); return "ha, both good questions";
  } });
  db.addMessage(gordo.id, "me", "hey gordon");
  const writing = writer.reply(gordo.id);
  await wait(250);
  db.addMessage(gordo.id, "me", "also, did you see the memo about friday?");
  const joined = writer.reply(gordo.id);
  await writing; await joined;
  check(heard.length === 2 && /memo about friday/.test(heard[1]) && db.lastMessages(gordo.id, 3).map((m) => m.role).join() === "me,me,buddy",
    `a line sent while they write gets answered too, in one reply (${db.lastMessages(gordo.id, 3).map((m) => m.role).join()})`);
  // a line sent right after their reply shows, while they're still noting something about you, gets its own answer
  const noter = createScheduler({ replyPause: 100, chat: async ({ system }) => {
    if (/tiny notebook/.test(system)) { await wait(800); return "Has a dog named Rex"; }
    return "lol poor rex";
  } });
  db.updateBuddy(gordo.id, { notes: "" });
  db.addMessage(gordo.id, "me", "my dog rex chewed through my laptop charger this morning lol");
  const first = noter.reply(gordo.id);
  await until(() => db.lastMessages(gordo.id, 1)[0].role === "buddy");
  db.addMessage(gordo.id, "me", "ok but seriously what's for lunch?");
  const second = await noter.reply(gordo.id);
  check(second && second.id !== (await first)?.id && db.lastMessages(gordo.id, 1)[0].role === "buddy", "a line sent right after their reply isn't lost while they jot a note");
  check(await until(() => /Rex/.test(db.buddy(gordo.id).notes)), `and the note still lands (${db.buddy(gordo.id).notes})`);
  // a check-in that crosses your line is dropped, and your line gets the answer
  let crossed = false;
  const crosser = createScheduler({ replyPause: 100, chat: async ({ system, messages }) => {
    if (/tiny notebook/.test(system)) return "NONE";
    if (!crossed) { crossed = true; await wait(500); return "helloooo earth to you"; }
    return "so basically my printer exploded";
  } });
  db.updateBuddy(gordo.id, { status: "online", nudge: 1 });
  db.setSettings({ nudges: true, awayMessage: "" });
  db.addMessage(gordo.id, "me", "hey");
  const hook = db.addMessage(gordo.id, "buddy", "omg guess what");
  const nudge = crosser.checkIn(gordo.id, hook.id, at(15, 30));
  await wait(200);
  db.addMessage(gordo.id, "me", "what?? tell me");
  const told = await crosser.reply(gordo.id);
  check((await nudge) === null && told?.text === "so basically my printer exploded" && db.lastMessages(gordo.id, 2).map((m) => m.role).join() === "me,buddy",
    "a check-in that crosses your line is dropped, and your line is answered");
  // a picture the model won't take: the reply goes out with the picture as words, and later replies aren't stuck
  let refusedErrors = 0;
  const refuser = createScheduler({ replyPause: 50, onError: () => refusedErrors++, picture: async () => "data:image/jpeg;base64,AAAA", chat: async ({ system, messages }) => {
    if (/tiny notebook/.test(system)) return "NONE";
    if (JSON.stringify(messages).includes("image_url")) throw new Error("this model can't take pictures");
    return "my computer cant open it but sounds cool";
  } });

  db.addMessage(gordo.id, "me", "", Date.now(), "snap.jpg");
  const pic = await refuser.reply(gordo.id);
  check(pic?.text === "my computer cant open it but sounds cool" && refusedErrors === 0, "a picture the model can't take goes as words, and the reply still comes");
  // removed while writing: nothing is saved for them, and the next buddy doesn't get their number
  const temp = db.addBuddy({ name: "Temp", screenName: "temp_buddy", emoji: "x", era: 2003, personaPrompt: "A test buddy." });
  const slow = createScheduler({ replyPause: 50, chat: async ({ system }) => { if (/tiny notebook/.test(system)) return "NONE"; await wait(300); return "hey"; } });
  db.addMessage(temp, "me", "hello?");
  const late = slow.reply(temp);
  await wait(150);
  db.removeBuddy(temp);
  check((await late) === null && db.lastMessages(temp, 5).length === 0, "a buddy removed while writing leaves no message behind");
  const next = db.addBuddy({ name: "Next", screenName: "next_buddy", emoji: "x", era: 2003, personaPrompt: "A test buddy." });
  check(next > temp, `a new buddy never reuses a removed buddy's number (${temp} -> ${next})`);
  db.removeBuddy(next);
  // drifting away while the graphics card is busy: no model call for the away message
  let driftAsks = 0;
  const still = createScheduler({ chat: async () => { driftAsks++; return "gone fishin"; }, rand: () => 0.5 });
  const list = db.buddies(), drifting = list[Math.floor(0.5 * list.length)];
  db.updateBuddy(drifting.id, { status: "online" });
  db.setSettings({ gpuAway: true });
  await still.drift(at(14));
  check(driftAsks === 0 && db.buddy(drifting.id).status === "away" && db.buddy(drifting.id).statusText === "be right back", "while the graphics card is busy, a buddy drifts away without asking the model");
  db.setSettings({ gpuAway: false });
  if (process.argv.includes("--live")) {
    const cfg = await llm.detect();
    if (cfg.provider === "openrouter") cfg.apiKey = process.env.OPENROUTER_API_KEY || "";
    console.log(`\nlive: ${cfg.provider} ${cfg.model}`);
    const live = createScheduler({ chat: (o) => llm.chat(o, cfg) });
    for (const b of db.buddies()) {
      db.updateBuddy(b.id, { status: "online" });
      const t0 = Date.now();
      const m = await live.fire(db.buddy(b.id), at(15, 20));
      const text = m?.text ?? "(no message)";
      console.log(`  ${b.emoji} ${b.screenName} (${b.era}, ${Date.now() - t0} ms): ${text}`);
      check(m && sentences(text) <= 2 && questions(text) <= 1, `${b.screenName}: 1-2 sentences, at most 1 question`);
    }
    const away = prompts().cleanAway(await llm.chat({ ...prompts().awayMessage(db.buddies()[1]), maxTokens: 40 }, cfg));
    console.log(`  away message sample: ${away}`);
    check(away && away.length <= 61 && !away.includes("?"), "away message: short statement, no question");
  }

  console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

function prompts() { return require("../../lib/prompts"); }
