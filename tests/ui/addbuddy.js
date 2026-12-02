// Add Buddy: no limit on buddies, Randomize and Build your own, and nothing in Setup locked.
const t = require("../harness");
const { db, check, win, js, sleep, until, click, text, set, open, snap, buddy } = t;
const main = t.start({ ...t.ACCOUNT });

async function addBuddyWindow() {
  await until(() => !win("addbuddy.html"), 5000);
  return open(main, "addbuddy");
}

t.run(async () => {
  await t.signedOn();
  let ab = await addBuddyWindow();
  check(db.buddies().length === 3 && (await text(ab, "status")) === "", "with 3 buddies, Add Buddy says nothing about a limit");
  check((await text(ab, "tab-random")) === "Randomize" && !(await js(ab, "document.getElementById('random').hidden")), "Add Buddy opens on Randomize");
  await click(ab, "tab-manual"); await sleep(200);
  await set(ab, { "m-name": "Kev", "m-sn": "kickflip_kev01", "m-persona": "A skater kid." });
  check(!(await js(ab, "document.getElementById('ok').disabled")), "Add is ready once the form is filled");
  await snap(ab, "addbuddy.png");
  await click(ab, "ok");
  check(await until(() => db.buddies().length === 4 && buddy("kickflip_kev01"), 3000), "Build your own adds a fourth buddy");
  check(await until(() => buddy("kickflip_kev01")?.profile.quote, 5000), "who writes their own profile in the background");
  ab = await addBuddyWindow();
  check((await text(ab, "status")) === "" && (await js(ab, "document.getElementById('m-name').value")) === "", "and Add Buddy opens fresh for a fifth");
  await set(ab, { vibe: "a goth kid from 2004 who bakes elaborate cakes" });
  await click(ab, "roll");
  check(await until(() => js(ab, "!document.getElementById('card').hidden"), 10_000) && (await text(ab, "c-sn")) === "goth_baker04", "Randomize rolls a whole buddy and shows the card");
  await click(ab, "ok");
  check(await until(() => db.buddies().length === 5 && buddy("goth_baker04"), 3000), "and adds them");

  const st = await open(main, "settings");
  check(await js(st, "[...document.getElementById('theme').options].every((o) => !o.disabled)"), "every theme can be picked");
  check(await js(st, "['load-theme', 'fy', 'fy-check'].every((id) => !document.getElementById(id).disabled)"), "and theme files and Fieldy are open");
});
