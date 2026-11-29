// The frames for the demo clip, from the real app with a staged conversation:  npm test -- demo
// Writes tests/out/demo/*.png and cues.json (how long each frame stays up, and which sound plays on it), which
// scripts/demo-clip.js turns into docs/netpals-demo.mp4 and docs/images/demo.gif. Every buddy and line here is made up.
const path = require("path");
const fs = require("fs");
const { BrowserWindow, nativeImage } = require("electron");
const t = require("../harness");
const { db, sleep, until, buddy, open, ROOT } = t;
const OUT = path.join(ROOT, "tests", "out", "demo");
const main = t.start({ ...t.ACCOUNT, screenName: "modem_kid", theme: "dialup", chattiness: 2, autoAwayMinutes: 0 });

db.addBuddy({ name: "Rae", screenName: "goth_baker04", emoji: "🎂", era: 2004, personaPrompt: "A goth kid who bakes elaborate cakes.",
  profile: { quote: "black frosting is a lifestyle", listening: "The Dusk Ovens - 'Proofing'", link: "http://goth-bakes.tripod.com" } });
db.addBuddy({ name: "Dai", screenName: "skate_or_dai", emoji: "🛹", era: 2001, personaPrompt: "A skater kid who can't sit still.", profile: { quote: "the board knows." } });

const BLUE = "linear-gradient(160deg, #4f8fd8 0%, #2c63b0 55%, #1d4a8f 100%)";
const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const frames = [];

// One 1280x720 frame: a caption over a row of window shots, scaled together (from their pixel sizes) to fit.
async function frame(name, secs, caption, shots, sounds = []) {
  const px = shots.map((png) => nativeImage.createFromBuffer(png).getSize());
  const s = Math.min(1.5, (720 - 104 - 24) / Math.max(...px.map((p) => p.height)), (1280 - 80 - 36 * (shots.length - 1)) / px.reduce((a, p) => a + p.width, 0));
  const imgs = shots.map((png, i) => `<img src="data:image/png;base64,${png.toString("base64")}" style="width:${px[i].width * s}px;box-shadow:0 10px 28px rgba(0,0,0,.35);border-radius:4px 4px 0 0">`).join("");
  const body = `<body style="margin:0;width:1280px;height:720px;overflow:hidden;background:${BLUE};font-family:'Trebuchet MS','Segoe UI',sans-serif">
    <div style="position:absolute;top:28px;left:0;right:0;text-align:center;color:#fff;font-size:36px;font-weight:700;text-shadow:0 2px 6px rgba(0,0,0,.45)">${esc(caption)}</div>
    <div style="position:absolute;left:0;right:0;top:104px;bottom:24px;display:flex;align-items:center;justify-content:center;gap:36px">${imgs}</div></body>`;
  await write(name, secs, body, sounds);
}

// The last frame: the name and where to get it.
async function endCard(name, secs) {
  const icon = fs.readFileSync(path.join(ROOT, "assets", "icon.png")).toString("base64");
  const body = `<body style="margin:0;width:1280px;height:720px;overflow:hidden;background:${BLUE};font-family:'Trebuchet MS','Segoe UI',sans-serif;color:#fff;text-align:center;text-shadow:0 2px 6px rgba(0,0,0,.45)">
    <img src="data:image/png;base64,${icon}" style="width:120px;height:120px;margin-top:130px">
    <div style="font-size:92px;font-weight:700;margin-top:8px">Netpals</div>
    <div style="font-size:34px;margin-top:10px">A 2003-style buddy list where the buddies are AI</div>
    <div style="font-size:28px;margin-top:34px;opacity:.9">Free for Windows and Mac. Runs on Ollama or LM Studio.</div>
    <div style="font-size:34px;font-weight:700;margin-top:30px">github.com/DaveEuson/netpals</div></body>`;
  await write(name, secs, body, []);
}

async function write(name, secs, body, sounds) {
  const w = new BrowserWindow({ width: 1280, height: 720, show: false, frame: false, useContentSize: true });
  await w.loadURL(`data:text/html,${encodeURIComponent(body)}`);
  await sleep(700);
  fs.mkdirSync(OUT, { recursive: true });
  const file = `${String(frames.length + 1).padStart(2, "0")}-${name}.png`;
  fs.writeFileSync(path.join(OUT, file), (await w.capturePage()).toPNG());
  w.destroy();
  frames.push({ file, secs, sounds });
  console.log(`wrote tests/out/demo/${file}`);
}
const shot = async (w) => { await sleep(400); return (await w.capturePage()).toPNG(); };

t.run(async () => {
  const list = await t.signedOn();
  await until(() => db.buddies().every((b) => b.status === "online"), 30_000);
  const gordo = buddy("gordo_in_accounting"), tash = buddy("xXtashaRAWRxX"), mari = buddy("stillwaterMB"), dai = buddy("skate_or_dai");
  db.updateBuddy(tash.id, { status: "away", statusText: "brb mom needs the phone line!!" });
  db.updateBuddy(mari.id, { status: "idle", statusAt: Date.now() - 12 * 60_000 });
  db.updateBuddy(dai.id, { status: "offline" });
  db.updateBuddy(gordo.id, { status: "offline" });
  db.markRead(gordo.id);
  list.reload();
  await sleep(1200);
  await frame("list", 2.2, "Remember buddy lists?", [await shot(list)]);

  // Gordon signs on
  db.updateBuddy(gordo.id, { status: "online" });
  list.reload();
  await sleep(1200);
  await frame("signon", 2.9, "Now the buddies are AI.", [await shot(list)], [{ file: "door-open.wav", at: 0.1 }]);

  // the IM: he writes first, you answer, he answers
  const chat = await open(main, "chat", { id: String(gordo.id) });
  const say = (role, text) => { main.broadcast("message", { msg: db.addMessage(gordo.id, role, text), buddy: db.buddy(gordo.id) }); db.markRead(gordo.id); };
  const both = async () => { list.reload(); await sleep(700); return [await shot(list), await shot(chat)]; }; // the IM is open, so nothing's unread
  main.broadcast("typing", { id: gordo.id, on: true });
  await frame("typing", 1.9, "They message you first.", await both());
  main.broadcast("typing", { id: gordo.id, on: false });
  say("buddy", "per my last IM, the breakroom coffee has achieved sentience.");
  await frame("line1", 2.8, "They have days of their own.", await both(), [{ file: "im.wav", at: 0.1 }]);
  say("me", "lol is it friendly");
  await frame("line2", 1.8, "Say anything back.", await both(), [{ file: "im-send.wav", at: 0.1 }]);
  main.broadcast("typing", { id: gordo.id, on: true });
  await frame("typing2", 1.2, "Say anything back.", await both());
  main.broadcast("typing", { id: gordo.id, on: false });
  say("buddy", "it filed a complaint about the creamer :)");
  await frame("line3", 2.8, "Say anything back.", await both(), [{ file: "im.wav", at: 0.1 }]);
  chat.close();

  // Buddy Chat
  db.updateBuddy(tash.id, { status: "online" }); db.updateBuddy(mari.id, { status: "online" });
  const members = [tash.id, gordo.id, mari.id];
  db.setSettings({ chatRoom: members });
  members.forEach((id) => db.addRoomMessage("sys", `${db.buddy(id).screenName} has entered the room.`, id));
  [["me", "ok who's watching the game tonight", 0], ["buddy", "OMG me!!! i made a SIGN :)", tash.id],
    ["buddy", "i'll be watching the fax machine. it's more predictable.", gordo.id],
    ["buddy", "no worries, i'll bring snacks. slow tide, good game.", mari.id],
    ["buddy", "gordo ur such a grandpa lol", tash.id]].forEach(([role, text, from]) => db.addRoomMessage(role, text, from));
  const room = await open(main, "room");
  await sleep(500);
  await frame("room", 3.4, "Or put three of them in one room.", [await shot(room)]);
  room.close();

  // themes
  const shots = [];
  for (const theme of ["dialup", "midnight", "bubblegum"]) {
    main.broadcast("settings", { ...db.settings(), theme, darkWithSystem: false });
    await sleep(500);
    shots.push(await shot(list));
  }
  await frame("themes", 2.6, "Dial-Up, Midnight, Bubblegum.", shots);
  await endCard("end", 4.8);

  fs.writeFileSync(path.join(OUT, "cues.json"), JSON.stringify({ frames }, null, 2));
});
