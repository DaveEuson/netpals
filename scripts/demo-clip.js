// Turns the frames from `npm test -- demo` (tests/out/demo) into docs/netpals-demo.mp4 and docs/images/demo.gif (silent,
// for the README). The mp4 has the app's own door and IM sounds; with a voice and music from `node scripts/demo-voice.js`
// (tests/out/demo/audio.json) it has those too, the music ducking under the voice. Needs ffmpeg on the PATH.
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const DIR = path.join(ROOT, "tests", "out", "demo");
const MP4 = path.join(ROOT, "docs", "netpals-demo.mp4");
const GIF = path.join(ROOT, "docs", "images", "demo.gif");
const { frames } = JSON.parse(fs.readFileSync(path.join(DIR, "cues.json"), "utf8"));
const audio = fs.existsSync(path.join(DIR, "audio.json")) && !process.argv.includes("--no-voice") ? JSON.parse(fs.readFileSync(path.join(DIR, "audio.json"), "utf8")) : null;

const VOICE_GAIN = 2, MUSIC_GAIN = 0.25; // the voice comes out of ElevenLabs quiet (-22 LUFS); the music sits about 10 dB under it, and lower while it talks
const ffmpeg = (args) => {
  const r = spawnSync("ffmpeg", ["-y", "-v", "error", ...args], { stdio: "inherit" });
  if (r.status) process.exit(r.status || 1);
};

// Each frame is a looped picture that stays up for its seconds; each sound plays at its frame's start plus `at`.
const cues = [];
let t = 0;
for (const f of frames) { for (const s of f.sounds) cues.push({ file: path.join(ROOT, "assets", s.file), at: t + s.at }); t += f.secs; }
t = Math.round(t * 100) / 100;

const pictures = frames.flatMap((f) => ["-loop", "1", "-framerate", "30", "-t", String(f.secs), "-i", path.join(DIR, f.file)]);
const n = frames.length;
const sources = [...cues]; // every audio input after the pictures, in order
const voices = audio ? audio.voice.map((v) => ({ file: path.join(DIR, v.file), at: v.at })) : [];
const nFx = cues.length, nVoice = voices.length;
sources.push(...voices);
if (audio) sources.push({ file: path.join(DIR, audio.music), at: 0 });
const input = (i) => `[${n + i}:a]`;
const delayed = (from, count, tag) => Array.from({ length: count }, (_, k) => `${input(from + k)}adelay=${Math.round(sources[from + k].at * 1000)}:all=1[${tag}${k}]`);
const join = (count, tag, out) => `${Array.from({ length: count }, (_, k) => `[${tag}${k}]`).join("")}amix=inputs=${count}:normalize=0:duration=longest[${out}]`;

// The door and IM sounds as they are. With a voice: the voice on top, and the music under both, ducked while the voice talks.
const graph = [
  ...frames.map((_, i) => `[${i}:v]scale=1280:720:flags=lanczos,setsar=1[p${i}]`),
  `${frames.map((_, i) => `[p${i}]`).join("")}concat=n=${n}:v=1:a=0,format=yuv420p[v]`,
  ...delayed(0, nFx, "f"), join(nFx, "f", "fx"),
  ...(audio ? [
    ...delayed(nFx, nVoice, "v"), join(nVoice, "v", "vo0"), `[vo0]volume=${VOICE_GAIN}[vo]`, "[vo]asplit=2[vo1][vo2]",
    `${input(nFx + nVoice)}atrim=0:${t},volume=${MUSIC_GAIN},afade=t=in:d=0.6,afade=t=out:st=${t - 2.5}:d=2.5[mu]`,
    "[mu][vo2]sidechaincompress=threshold=0.02:ratio=10:attack=15:release=400[md]",
    "[fx][vo1][md]amix=inputs=3:normalize=0:duration=longest,alimiter=limit=0.89:level=0,apad[a]",
  ] : ["[fx]apad[a]"]),
];
fs.mkdirSync(path.dirname(GIF), { recursive: true });
ffmpeg([...pictures, ...sources.flatMap((s) => ["-i", s.file]), "-filter_complex", graph.join(";"),
  "-map", "[v]", "-map", "[a]", "-r", "30", "-t", String(t), "-c:v", "libx264", "-crf", "20", "-preset", "slow",
  "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", MP4]);
ffmpeg(["-i", MP4, "-an", "-vf", "fps=10,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=none",
  "-loop", "0", GIF]);
const kb = (f) => `${Math.round(fs.statSync(f).size / 1024)} KB`;
console.log(`${path.relative(ROOT, MP4)} ${kb(MP4)}, ${path.relative(ROOT, GIF)} ${kb(GIF)}, ${t.toFixed(1)} s${audio ? ", with voice and music" : ""}`);
