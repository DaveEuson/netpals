// lib/llm.js — one chat() over five providers:
//   local      → Ollama (:11434) or LM Studio (:1234), baseUrl ends in /v1, OpenAI chat-completions
//   openrouter → https://openrouter.ai/api/v1 with a Bearer key, OpenAI chat-completions
//   anthropic  → Claude, through Anthropic's SDK with an API key (Claude's subscription plans can't sign in to other apps)
//   openai     → ChatGPT's models, OpenAI chat-completions with an API key (CLOUD below)
//   gemini     → Gemini, through Google's OpenAI-compatible chat-completions with an API key (CLOUD below)
// Adapted from Good Day Sunshine ai.js, trimmed to non-streaming (buddies send 1–2 sentences; nothing to stream).
const Anthropic = require("@anthropic-ai/sdk");
const { HOME } = require("./github");
const OPENROUTER = "https://openrouter.ai/api/v1";
// OpenRouter's app attribution (openrouter.ai/docs/app-attribution): the page is what gives Netpals an app page and a
// place in OpenRouter's public rankings, the title is its name there, and roleplay is its category (character chat).
// They name the app, never the person.
const ATTRIBUTION = { "HTTP-Referer": HOME, "X-OpenRouter-Title": "Netpals", "X-OpenRouter-Categories": "roleplay" };
const OPENROUTER_MODEL = "google/gemini-2.5-flash"; // what OpenRouter starts on: quick, cheap, and the most human in check:chat
// NETPALS_ANTHROPIC points Claude somewhere else (the tests point it at the fake model).
const ANTHROPIC = process.env.NETPALS_ANTHROPIC || "https://api.anthropic.com";
const CLAUDE_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]; // what Setup suggests; the first is the default
// Models that take `fallbacks: "default"`: when a safety check declines a line, Anthropic answers it with another model.
const FALLBACKS = /^claude-(opus-5|fable-5-1|sonnet-5-5)/;
// Models that take output_config.effort (older ones, typed into Setup's Model box, would refuse it).
const EFFORT = /^claude-(fable|mythos|opus-5|sonnet-5|haiku-5|opus-4-[5-8]|sonnet-4-6)/;
// ChatGPT's models through OpenAI's API, and Gemini through Google's OpenAI-compatible one, each with an API key
// (ChatGPT Plus and Google's app plans can't sign in to other apps). `models`: what Setup suggests, the first the
// default, cheap and quick. Their docs disagree about which model takes which reasoning setting, so the lowest is
// tried first and a refused one steps up through `efforts`; the one that worked is remembered per model. `tokens`:
// what each calls the reply's length cap. NETPALS_OPENAI and NETPALS_GEMINI point them elsewhere (the tests: the fake).
const CLOUD = {
  openai: { name: "ChatGPT", maker: "OpenAI", base: process.env.NETPALS_OPENAI || "https://api.openai.com/v1", key: "openaiKey", env: "OPENAI_API_KEY",
    models: ["gpt-5.6-luna", "gpt-6-astra"], keys: "https://platform.openai.com/api-keys", hint: "sk-…", chat: /^(gpt-|chatgpt-|o\d)/i,
    efforts: ["none", "minimal", "low"], tokens: "max_completion_tokens" },
  gemini: { name: "Gemini", maker: "Google", base: process.env.NETPALS_GEMINI || "https://generativelanguage.googleapis.com/v1beta/openai", key: "geminiKey", env: "GEMINI_API_KEY",
    models: ["gemini-3.5-flash-lite", "gemini-4-hydrogen"], keys: "https://aistudio.google.com/apikey", hint: "AIza…", chat: /^gemini-/i,
    efforts: ["none", "minimal", "low"], tokens: "max_tokens" },
};
// Listed models that can't write an IM: speech, pictures, search, embeddings and the like.
const NOT_CHAT = /embed|tts|audio|realtime|transcri|whisper|image|dall-e|search|moderation|computer|codex|live|veo|imagen|aqa|learnlm|robotics/i;
// Ollama first, then LM Studio. NETPALS_OLLAMA points at an Ollama somewhere else (the tests point it at a fake).
const LOCAL_HOSTS = [process.env.NETPALS_OLLAMA || "http://localhost:11434", "http://localhost:1234"];
const OLLAMA = LOCAL_HOSTS[0];
// What Setup offers to download, and the one the welcome screen suggests (the first). Sizes are Ollama's downloads.
const RECOMMENDED = [
  { id: "llama3.1:8b", gb: 4.9, note: "the cleanest, a good first pick" },
  { id: "mistral-nemo", gb: 7.1, note: "the most human-sounding" },
  { id: "gemma3:4b", gb: 3.3, note: "small and quick, sees pictures" },
  { id: "gemma3:12b", gb: 8.1, note: "sees pictures, wants a good graphics card" },
];
const TIMEOUT_MS = Number(process.env.NETPALS_ANSWER_MS) || 90_000;
// Loading a model onto the graphics card can take minutes while another program is using it, and a request given up
// mid-load makes Ollama drop the load, so the next message would start it again from nothing and never get there.
// So a model that isn't loaded yet gets Ollama's own five minutes to load, before an answer's 90 s start.
// NETPALS_LOAD_MS and NETPALS_ANSWER_MS shorten both for the tests.
const LOAD_MS = Number(process.env.NETPALS_LOAD_MS) || 300_000;

// Asks of a model on this computer that are under way, and when the last one ended: going away while the graphics
// card is busy (main/account.js) mustn't count Netpals' own model at work, so it reads the card only when this is quiet.
let localAsks = 0, localDone = 0;
const localQuietFor = () => (localAsks ? 0 : Date.now() - localDone);

// cfg: { provider: "local" | "openrouter" | "anthropic", baseUrl, model, apiKey }
async function chat(opts, cfg) {
  if (cfg.provider !== "local") return ask(opts, cfg);
  localAsks++;
  try { return await ask(opts, cfg); } finally { localAsks--; localDone = Date.now(); }
}
async function ask({ system, messages, temperature = 0.8, maxTokens = 300 }, cfg) {
  if (cfg.provider === "anthropic") return claude({ system, messages }, cfg);
  if (CLOUD[cfg.provider]) return cloud({ system, messages, temperature, maxTokens }, cfg);
  if (cfg.provider === "openrouter" && !cfg.apiKey) throw new Error("No OpenRouter API key. Add one in Settings.");
  const headers = { "Content-Type": "application/json", ...(cfg.provider === "openrouter" ? ATTRIBUTION : {}) };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  const body = { model: cfg.model, temperature, max_tokens: maxTokens, messages: [{ role: "system", content: system }, ...messages] };
  // Reasoning models (qwen3, deepseek-r1) would otherwise burn the whole budget thinking about a one-line IM.
  // Verified on Ollama 0.35: /v1 ignores `think` but honours reasoning_effort "none"; "/no_think" does nothing.
  // Local only: OpenRouter rejects "none" for some models, and Gemini Flash is quick enough as-is.
  if (cfg.provider === "local") { body.reasoning_effort = "none"; await load(cfg); }
  const r = await fetch(`${cfg.baseUrl}/chat/completions`, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) })
    .catch((e) => {
      throw new Error(e.name === "TimeoutError" ? `${cfg.model} took longer than ${TIMEOUT_MS / 1000} s to answer` : `nothing answered at ${cfg.baseUrl}`);
    });
  if (!r.ok) throw new Error(`${cfg.provider} ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const text = (await r.json()).choices?.[0]?.message?.content ?? "";
  return unthink(text);
}
// Reasoning a model wrote into its answer: a whole <think> block; everything before a lone </think> (its chat template
// opened the block, so only the close arrives); and a block the length cap cut off before it closed.
const unthink = (text) => String(text).replace(/<think>[\s\S]*?<\/think>/g, "").replace(/^[\s\S]*<\/think>/, "").replace(/<think>[\s\S]*$/, "").trim();

// Ollama lists the models it has loaded at /api/ps, and loads one when asked to generate with no prompt. LM Studio
// answers neither, and loads a model within the answer itself. A model that isn't downloaded (404) is left for the
// answer to report, as before.
async function load(cfg) {
  const host = cfg.baseUrl.replace(/\/v1\/?$/, "");
  const ps = await fetch(`${host}/api/ps`, { signal: AbortSignal.timeout(2500) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!Array.isArray(ps?.models) || ps.models.some((m) => m.name === cfg.model || m.name === `${cfg.model}:latest`)) return;
  const failed = (why) => new Error(`Ollama couldn't load ${cfg.model}${why}. If another program is using the graphics card, try again when it's done.`);
  const r = await fetch(`${host}/api/generate`, { method: "POST", body: JSON.stringify({ model: cfg.model, stream: false }), signal: AbortSignal.timeout(LOAD_MS) })
    .catch((e) => { throw e.name === "TimeoutError" ? failed(` in ${LOAD_MS / 60_000} minutes`) : new Error(`nothing answered at ${cfg.baseUrl}`); });
  const said = await r.json().catch(() => ({}));
  if (r.ok || r.status === 404) return;
  throw failed(`: ${String(said.error || r.status).slice(0, 160)}`);
}

// Claude. Pictures arrive as OpenAI image_url parts (data URLs) and go out as Claude image blocks. Current Claude models
// always think a little and take no temperature, so: low effort (an IM is a line or two), room for the thinking in
// max_tokens, and the caller's length cap left to prompts.cleanMessage. Errors come back in plain words.
const toClaude = (m) => (typeof m.content === "string" ? m : { role: m.role, content: m.content.map((p) => {
  const data = p.type === "image_url" && p.image_url.url.match(/^data:(image\/[\w+.-]+);base64,(.*)$/);
  return data ? { type: "image", source: { type: "base64", media_type: data[1], data: data[2] } } : { type: "text", text: p.text ?? "" };
}) });
async function claude({ system, messages }, cfg) {
  if (!cfg.apiKey) throw new Error("No Anthropic API key. Add one in Setup.");
  const client = new Anthropic({ apiKey: cfg.apiKey, baseURL: ANTHROPIC, timeout: TIMEOUT_MS, maxRetries: 1 });
  const params = { model: cfg.model, max_tokens: 4096, system, messages: messages.map(toClaude) };
  if (EFFORT.test(cfg.model)) params.output_config = { effort: "low" };
  let r;
  try {
    r = FALLBACKS.test(cfg.model)
      ? await client.beta.messages.create({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" })
      : await client.messages.create(params);
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error("Anthropic didn't take that API key. Check it in Setup.");
    if (e instanceof Anthropic.PermissionDeniedError) throw new Error("That Anthropic key can't use this model.");
    if (e instanceof Anthropic.NotFoundError) throw new Error(`Anthropic has no model called ${cfg.model}.`);
    if (e instanceof Anthropic.RateLimitError) throw new Error("Anthropic says that's too many messages. Try again in a minute.");
    if (e instanceof Anthropic.APIConnectionTimeoutError) throw new Error(`${cfg.model} took longer than ${TIMEOUT_MS / 1000} s to answer`);
    if (e instanceof Anthropic.APIConnectionError) throw new Error("Couldn't reach Anthropic. Check your internet connection.");
    if (e instanceof Anthropic.APIError) throw new Error(`anthropic ${e.status}: ${String(e.message).slice(0, 200)}`);
    throw e;
  }
  if (r.stop_reason === "refusal") throw new Error("Claude declined to answer that one.");
  return r.content.filter((b) => b.type === "text").map((b) => b.text).join("").trim();
}

// ChatGPT or Gemini. With reasoning off, the caller's cap and temperature as for any model; when a model insists on
// thinking, room for it in the cap (it counts against it), and no temperature for OpenAI (its reasoning models refuse
// one). Errors come back in plain words.
const effortOf = new Map(); // "openai gpt-…" -> the lowest reasoning setting it took
async function cloud({ system, messages, temperature, maxTokens }, cfg) {
  const c = CLOUD[cfg.provider], id = `${cfg.provider} ${cfg.model}`;
  if (!cfg.apiKey) throw new Error(`No ${c.maker} API key. Add one in Setup.`);
  for (let i = Math.max(0, c.efforts.indexOf(effortOf.get(id))); i < c.efforts.length; i++) {
    const effort = c.efforts[i];
    const body = { model: cfg.model, messages: [{ role: "system", content: system }, ...messages], reasoning_effort: effort,
      [c.tokens]: effort === "none" ? maxTokens : 4096 };
    if (effort === "none" || cfg.provider === "gemini") body.temperature = temperature;
    const r = await fetch(`${c.base}/chat/completions`, { method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` } })
      .catch((e) => { throw new Error(e.name === "TimeoutError" ? `${cfg.model} took longer than ${TIMEOUT_MS / 1000} s to answer` : `Couldn't reach ${c.maker}. Check your internet connection.`); });
    if (!r.ok) {
      const raw = await r.text();
      let said = raw;
      try { const j = JSON.parse(raw); said = (Array.isArray(j) ? j[0] : j)?.error?.message || raw; } catch { /* plain text */ }
      if (r.status === 400 && /reasoning|effort|thinking/i.test(said) && i < c.efforts.length - 1) continue; // a setting this model won't take
      if (r.status === 401 || (r.status === 403 && /key/i.test(said))) throw new Error(`${c.maker} didn't take that API key. Check it in Setup.`);
      if (r.status === 404 || /does not exist|not found/i.test(said)) throw new Error(`${c.maker} has no model called ${cfg.model} for this key.`);
      if (r.status === 429) throw new Error(`${c.maker} says that's too many messages, or the account is out of credit. Try again in a minute.`);
      throw new Error(`${cfg.provider} ${r.status}: ${String(said).slice(0, 200)}`);
    }
    effortOf.set(id, effort);
    const text = (await r.json()).choices?.[0]?.message?.content ?? "";
    return unthink(text);
  }
  throw new Error(`${cfg.model} wouldn't take any reasoning setting Netpals knows.`);
}

// The models a ChatGPT or Gemini key can use for IMs, and the one to start on: the first of `models` there, else a
// small quick one, else the first. { models, pick } or { error } in plain words.
async function listCloud(provider, apiKey) {
  const c = CLOUD[provider];
  if (!c || !apiKey) return { error: c ? `Paste your ${c.maker} API key first.` : "Not ChatGPT or Gemini." };
  try {
    const r = await fetch(`${c.base}/models`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(10_000) });
    if (r.status === 401 || r.status === 403) return { error: `${c.maker} didn't take that API key.` };
    if (!r.ok) return { error: `${c.maker} answered ${r.status}.` };
    const j = await r.json();
    const models = [...new Set((j.data || j.models || []).map((m) => String(m.id || m.name || "").replace(/^models\//, "")))]
      .filter((id) => c.chat.test(id) && !NOT_CHAT.test(id)).sort();
    const pick = c.models.find((m) => models.includes(m)) || models.find((m) => /luna|nano|mini|lite|flash/i.test(m)) || models[0] || "";
    return { models, pick };
  } catch {
    return { error: `Couldn't reach ${c.maker}. Check your internet connection.` };
  }
}

// Can this model look at a picture? true / false, or null when there's no way to ask (LM Studio): then we just try.
// Ollama says so in /api/show; OpenRouter lists input modalities; Claude always can. Remembered per model for the session.
const sight = new Map();
async function canSee(cfg) {
  const key = `${cfg.baseUrl} ${cfg.model}`;
  if (sight.has(key)) return sight.get(key);
  let v = null;
  try {
    if (cfg.provider === "anthropic" || CLOUD[cfg.provider]) v = true; // every current Claude, ChatGPT and Gemini model sees pictures
    else if (cfg.provider === "openrouter") {
      const m = (await (await fetch(`${OPENROUTER}/models`, { signal: AbortSignal.timeout(6000) })).json()).data?.find((x) => x.id === cfg.model);
      v = m ? (m.architecture?.input_modalities || []).includes("image") : null;
    } else if (/:11434\/v1/.test(cfg.baseUrl)) {
      const show = cfg.baseUrl.replace(/\/v1\/?$/, "/api/show");
      const r = await fetch(show, { method: "POST", body: JSON.stringify({ model: cfg.model }), signal: AbortSignal.timeout(6000) });
      v = r.ok ? ((await r.json()).capabilities || []).includes("vision") : null;
    }
  } catch { v = null; }
  sight.set(key, v);
  return v;
}

// ---- auto-detect -----------------------------------------------------------------------------
// "7.6B" | "qwen2.5-7b-instruct" | "llama3.1:8b" → 7.6 | 7 | 8. null when no size in the string.
const paramsB = (s = "") => { const m = String(s).match(/(\d+(?:\.\d+)?)\s*b\b/i); return m ? +m[1] : null; };
// Not a chat model, or not one you want writing IMs.
const UNFIT = /embed|coder|\bcode\b|vision|llava|ocr|whisper|tts|-text\b|base|r1\b|reason/i;

// Probe one host. Ollama answers /api/tags (richer); LM Studio only /v1/models. null → nothing listening.
async function listLocal(host) {
  const get = (p) => fetch(host + p, { signal: AbortSignal.timeout(2500) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const tags = await get("/api/tags");
  if (tags?.models) return tags.models.map((m) => ({ id: m.name, b: paramsB(m.details?.parameter_size) ?? paramsB(m.name) }));
  const v1 = await get("/v1/models");
  return v1?.data ? v1.data.map((m) => ({ id: m.id, b: paramsB(m.id) })) : null;
}

// Smallest instruct model ≥7B, from a family that's good at staying in character when there is one (check:models
// showed Qwen and Gemma clean, Mistral 7B rambling and breaking character); failing that the largest instruct model
// there is, marked `small` so the welcome screen can point at RigMatch. null when nothing usable.
const GOOD = /qwen3(?!\.5)|qwen2\.5|gemma3|llama3\.1|mistral-nemo/i;
function pickModel(models) {
  const fit = models.filter((m) => !UNFIT.test(m.id));
  const good = fit.filter((m) => GOOD.test(m.id));
  const big = (good.some((m) => m.b >= 7) ? good : fit).filter((m) => m.b >= 7).sort((a, b) => a.b - b.b)[0];
  const any = fit.sort((a, b) => (b.b ?? 0) - (a.b ?? 0))[0];
  return big ? { ...big, small: false } : any ? { ...any, small: true } : null;
}

// First-launch detection. Resolves to a cfg, plus for the welcome screen the model list, `small`, and whether Ollama
// answered at all (so it can offer a download). `prefer` wins when it's there: the model just downloaded.
async function detect(prefer) {
  let ollama = false;
  for (const host of LOCAL_HOSTS) {
    const models = await listLocal(host);
    if (host === OLLAMA) ollama = Boolean(models);
    const want = prefer && models?.find((m) => m.id === prefer || m.id === `${prefer}:latest`);
    const pick = want ? { ...want, small: want.b != null && want.b < 7 } : models && pickModel(models);
    if (pick) return { provider: "local", baseUrl: `${host}/v1`, model: pick.id, apiKey: "", models: models.map((m) => m.id), small: pick.small, ollama };
  }
  return { provider: "openrouter", baseUrl: OPENROUTER, model: OPENROUTER_MODEL, apiKey: "", models: [], small: false, ollama };
}

// Download a model into Ollama: llama3.1:8b, mistral-nemo, anything in ollama.com/library. Ollama streams one JSON
// line per step; a model comes in a few layers, each with its own total. onProgress({ status, done, total }) in bytes.
// Stopping (signal) keeps what Ollama already has, so the next pull of the same model picks up from there.
const MODEL_NAME = /^[a-z0-9][\w.\-/]{0,79}(:[\w.\-]{1,40})?$/i;
async function pull(name, { onProgress = () => {}, signal } = {}) {
  if (!MODEL_NAME.test(name || "")) throw new Error("That doesn't look like a model name. Try one like llama3.1:8b.");
  const nope = (msg) => new Error(/does not exist|not found/i.test(msg) ? `Ollama has no model called ${name}. Check the name on ollama.com/library.`
    : /dial tcp|no such host|i\/o timeout|connection refused|network/i.test(msg) ? "Ollama couldn't reach its model library. Check your internet connection and try again."
    : `Ollama said: ${msg}`);
  const r = await fetch(`${OLLAMA}/api/pull`, { method: "POST", body: JSON.stringify({ model: name, name, stream: true }), signal })
    .catch((e) => { throw e.name === "AbortError" ? e : new Error("Ollama isn't running. Install it from ollama.com, or start it, and try again."); });
  if (!r.ok) { const t = await r.text(); let m = t; try { m = JSON.parse(t).error || t; } catch { /* plain text */ } throw nope(m.slice(0, 200)); }
  const layers = new Map(), dec = new TextDecoder();
  let buf = "";
  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const line of lines) {
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (m.error) throw nope(m.error);
      if (m.digest && m.total) layers.set(m.digest, [m.completed || 0, m.total]);
      let done = 0, total = 0;
      for (const [d, t] of layers.values()) { done += d; total += t; }
      onProgress({ status: m.status || "", done, total });
      if (m.status === "success") return;
    }
  }
  throw new Error("Ollama stopped before the download finished. Try again: it picks up where it left off.");
}

// The brain really is on this computer: local, and its address is this computer's (not a leftover from OpenRouter).
const isLocal = (s) => s.provider === "local" && /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//i.test(String(s.baseUrl || ""));

module.exports = { chat, load, localQuietFor, canSee, detect, listLocal, listCloud, pickModel, pull, isLocal, LOCAL_HOSTS, RECOMMENDED, CLAUDE_MODELS, CLOUD, OPENROUTER, OPENROUTER_MODEL };
