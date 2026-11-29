// The demo clip's voice and music, made with ElevenLabs:  node scripts/demo-voice.js [--voice "Jessica"] [--redo]
// Reads ELEVENLABS_API_KEY from the environment (it is never printed), writes mp3s and audio.json to
// tests/out/demo/audio, and skips a file that's already there so a rerun spends no credits (--redo remakes them all).
// scripts/demo-clip.js mixes them in. Each line's `at` is when it starts, in seconds, timed to the frames in tests/ui/demo.js.
const fs = require("fs");
const path = require("path");

const DIR = path.join(__dirname, "..", "tests", "out", "demo", "audio");
const LINES = [
  [0.2, "Remember buddy lists?"],
  [3.0, "Now the buddies are AI."],
  [5.15, "They message you first."],
  [7.8, "They have days of their own."],
  [10.3, "Say anything back."],
  [13.45, "They remember what you tell them."],
  [15.8, "Or put three of them in one room."],
  [19.2, "Pick your look."],
  [21.8, "Netpals. Free for Windows and Mac. Runs on your own computer."],
];
const MUSIC = "Upbeat instrumental from the early 2000s instant messenger era: bouncy pop-punk meets bright electronic, light drums, clean guitar and soft synth bells, about 100 bpm, friendly and nostalgic, no vocals";
const MUSIC_SECONDS = 28;
const TTS_MODEL = "eleven_v4";

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1] ?? true; };
const wanted = flag("--voice") || "Chris";
const redo = args.includes("--redo");
const key = process.env.ELEVENLABS_API_KEY;
if (!key) { console.error("ELEVENLABS_API_KEY isn't set."); process.exit(1); }

async function call(url, body) {
  const r = await fetch(`https://api.elevenlabs.io${url}`, { method: body ? "POST" : "GET", headers: { "xi-api-key": key, "content-type": "application/json" }, body: body && JSON.stringify(body) });
  if (!r.ok) throw new Error(`${url} answered ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r;
}
const save = async (r, file) => fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));

(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  const { voices } = await (await call("/v2/voices?page_size=100")).json();
  const voice = voices.find((v) => v.name.toLowerCase().startsWith(wanted.toLowerCase()) && v.category === "premade");
  if (!voice) throw new Error(`No premade voice starts with "${wanted}".`);
  console.log(`voice: ${voice.name}`);
  const voiceFiles = [];
  for (const [i, [at, text]] of LINES.entries()) {
    const file = path.join(DIR, `voice-${voice.name.split(" ")[0].toLowerCase()}-${String(i + 1).padStart(2, "0")}.mp3`);
    if (redo || !fs.existsSync(file)) {
      await save(await call(`/v1/text-to-speech/${voice.voice_id}?output_format=mp3_44100_128`, { text, model_id: TTS_MODEL }), file);
      console.log(`  ${at}s "${text}"`);
    }
    voiceFiles.push({ file: path.relative(path.join(DIR, ".."), file).replace(/\\/g, "/"), at, text });
  }
  const music = path.join(DIR, "music.mp3");
  if (redo || !fs.existsSync(music)) {
    await save(await call("/v1/music?output_format=mp3_44100_128", { prompt: MUSIC, music_length_ms: MUSIC_SECONDS * 1000 }), music);
    console.log(`music: ${MUSIC_SECONDS} s`);
  }
  fs.writeFileSync(path.join(DIR, "..", "audio.json"), JSON.stringify({ voice: voiceFiles, music: "audio/music.mp3" }, null, 2));
})().catch((e) => { console.error(e.message); process.exit(1); });
