// Turns the frames from `npm test -- demo` (tests/out/demo) into docs/netpals-demo.mp4 (with the app's own door and
// IM sounds) and docs/images/demo.gif (silent, for the README). Needs ffmpeg on the PATH.
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const DIR = path.join(ROOT, "tests", "out", "demo");
const MP4 = path.join(ROOT, "docs", "netpals-demo.mp4");
const GIF = path.join(ROOT, "docs", "images", "demo.gif");
const { frames } = JSON.parse(fs.readFileSync(path.join(DIR, "cues.json"), "utf8"));

const ffmpeg = (args) => {
  const r = spawnSync("ffmpeg", ["-y", "-v", "error", ...args], { stdio: "inherit" });
  if (r.status) process.exit(r.status || 1);
};

// Each frame is a looped picture that stays up for its seconds; each sound plays at its frame's start plus `at`.
const cues = [];
let t = 0;
for (const f of frames) { for (const s of f.sounds) cues.push({ file: s.file, ms: Math.round((t + s.at) * 1000) }); t += f.secs; }

const pictures = frames.flatMap((f) => ["-loop", "1", "-framerate", "30", "-t", String(f.secs), "-i", path.join(DIR, f.file)]);
const sounds = cues.flatMap((c) => ["-i", path.join(ROOT, "assets", c.file)]);
const n = frames.length;
const delays = cues.map((c, i) => `[${n + i}:a]adelay=${c.ms}|${c.ms}[a${i}]`).join(";");
const mix = `${cues.map((_, i) => `[a${i}]`).join("")}amix=inputs=${cues.length}:normalize=0:duration=longest,apad[a]`;
fs.mkdirSync(path.dirname(GIF), { recursive: true });
ffmpeg([...pictures, ...sounds,
  "-filter_complex", `${frames.map((_, i) => `[${i}:v]scale=1280:720:flags=lanczos,setsar=1[p${i}]`).join(";")};${frames.map((_, i) => `[p${i}]`).join("")}concat=n=${n}:v=1:a=0,format=yuv420p[v];${delays};${mix}`,
  "-map", "[v]", "-map", "[a]", "-r", "30", "-t", String(t), "-c:v", "libx264", "-crf", "20", "-preset", "slow",
  "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", MP4]);
ffmpeg(["-i", MP4, "-an", "-vf", "fps=10,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=none",
  "-loop", "0", GIF]);
const kb = (f) => `${Math.round(fs.statSync(f).size / 1024)} KB`;
console.log(`${path.relative(ROOT, MP4)} ${kb(MP4)}, ${path.relative(ROOT, GIF)} ${kb(GIF)}, ${t.toFixed(1)} s`);
