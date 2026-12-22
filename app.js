"use strict";
/* The Detour Grid page. Patterns and the engine are in detour.js, what
   files hold in detour-files.js, and playing in time with
   the other grids in sync.js. Notes are timed by performance.now(), the clock MIDI and
   sync.js use, and turned into the audio clock only for the built-in sound. */
const { BAR, DIRS, Engine, NN, Outbox, PACES, PICKS, PPQ, PRE, RULES, SCALES, SHORT, SOUNDS, clamp, cleanBpm, nname, norm } = Detour;
const $ = (id) => document.getElementById(id);
const VOICES = 4;
const AHEAD_MS = 130; // How far ahead notes are sent.
const LATE_MS = 300; // Later than this, such as after the computer slept, missed beats are skipped.

/* ---------- state, undo, storage ---------- */
const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(`detour-grid.${key}`)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(`detour-grid.${key}`, JSON.stringify(value)); return true; } catch { return false; } },
};
const copyOf = (value) => JSON.parse(JSON.stringify(value));

let S = norm(store.get("now", null) || copyOf(PRE[0]));
let sel = 0; // The step being edited.
let vi = 0; // The voice being edited.
let keyOctave = 4;
let entry = false;
let pick = null;
let undos = [];
let redos = [];
let lastKey = "";
let lastTime = 0;
let saved = [];
/* The file the pattern on the board belongs to, or null: { label, path } for one in the
   library folder, or { label, key } for one saved elsewhere (see named-file.js). label is
   the pattern's name when it was saved or opened, so a renamed one is saved as new.
   Undo brings this back with the pattern. */
let file = store.get("file", null);
let baseline = JSON.stringify(norm(JSON.parse(store.get("baseline", null) ?? JSON.stringify(S)))); // The pattern as last saved or loaded.
let lastKeyUsed = S.key || { root: 0, scale: "minor" }; // What Key or Scale turns on with.
const held = { hold: false, rev: false, lift: false, det: false, nudge: 0 };

function say(text, isError = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", isError);
}

const snapshot = () => ({ text: JSON.stringify(S), file, baseline });

// Changes the pattern, keeping the old one for Undo. Changes with the same key close
// together, such as dragging a slider, are undone as one.
function edit(change, key = "") {
  const now = Date.now();
  const before = snapshot();
  if (!key || key !== lastKey || now - lastTime > 900) {
    undos.push(before);
    if (undos.length > 150) undos.shift();
  }
  lastKey = key;
  lastTime = now;
  redos = [];
  change(S);
  if (!playing) forgetPlayed();
  draw();
}

// While Sync is on the tempo is shared, so loading or undoing a pattern leaves it alone.
function replacePattern(next) {
  const bpm = S.bpm;
  S = norm(next);
  if ($("sync").checked) S.bpm = bpm;
  sel = Math.min(sel, S.size - 1);
  forgetPlayed();
}

function moveHistory(from, to, message) {
  if (!from.length) return;
  to.push(snapshot());
  const back = from.pop();
  replacePattern(JSON.parse(back.text));
  ({ file, baseline } = back);
  lastKey = "";
  draw();
  say(message);
}
const undo = () => moveHistory(undos, redos, "Undone.");
const redo = () => moveHistory(redos, undos, "Redone.");

function setPattern(pattern, message, from = null) {
  const other = $("sync").checked && cleanBpm(pattern.bpm) !== S.bpm;
  edit(() => {
    replacePattern(copyOf(pattern));
    file = from;
    baseline = JSON.stringify(S);
  });
  say(message + (other ? ` The tempo stays at ${S.bpm}, as Sync is on.` : ""));
}

/* ---------- outputs ---------- */
/* Where each voice plays: "builtin", "none", or a MIDI output's name, and its channel.
   They belong to this computer's setup, so they're kept apart from the patterns. */
const BUILTIN = "builtin";
const NONE = "none";
const routes = Array.from({ length: VOICES }, (_, index) => {
  const kept = store.get("routes", [])?.[index] || {};
  return { out: typeof kept.out === "string" ? kept.out : BUILTIN, ch: clamp(kept.ch, 1, 16, index + 1) };
});
let noteInput = String(store.get("noteInput", ""));
let midi = null;

const ports = (kind) => (midi ? [...midi[kind].values()].filter((port) => port.state !== "disconnected") : []);
const portNamed = (name) => ports("outputs").find((port) => port.name === name) || null;

function saveRoutes() {
  store.set("routes", routes);
  renderPorts();
}

// Fills a menu with ports, keeping a chosen one that isn't connected.
function fillPorts(select, fixed, names, value) {
  const list = [...fixed, ...[...new Set(names)].map((name) => [name, name])];
  if (!list.some(([key]) => key === value)) list.push([value, `${value} (not connected)`]);
  select.replaceChildren(...list.map(([key, text]) => new Option(text, key)));
  select.value = value;
}

function renderPorts() {
  const names = ports("outputs").map((port) => port.name);
  routes.forEach((route, index) => {
    fillPorts($(`out-${index}`), [[BUILTIN, "Built-in sound"], [NONE, "No output"]], names, route.out);
    $(`ch-${index}`).value = route.ch;
    $(`ch-${index}`).disabled = route.out === BUILTIN || route.out === NONE;
  });
  fillPorts($("note-input"), [["", "None"]], ports("inputs").map((port) => port.name), noteInput);
  for (const port of midi ? midi.inputs.values() : []) port.onmidimessage = port.name === noteInput ? receiveMidi : null;
  if (midi) {
    $("midi-state").textContent = names.length ? `MIDI: ${names.length} ${names.length === 1 ? "output" : "outputs"}` : "MIDI: no outputs";
    $("midi-state").className = `pill ${names.length ? "ok" : "warn"}`;
  }
}

function receiveMidi(event) {
  const [status, number, velocity] = event.data;
  if ((status & 0xF0) === 0x90 && velocity) enterNote(number, velocity);
}

async function connectMidi() {
  if (!navigator.requestMIDIAccess) {
    $("midi-state").textContent = "MIDI needs Chrome or Edge";
    $("midi-state").className = "pill warn";
    return;
  }
  try {
    midi = await navigator.requestMIDIAccess();
  } catch {
    $("midi-state").textContent = "MIDI blocked";
    $("midi-state").className = "pill warn";
    say("The browser blocked MIDI. Click the icon left of the address, allow MIDI devices, then click Allow MIDI.", true);
    return;
  }
  $("midi-connect").hidden = true;
  midi.onstatechange = renderPorts;
  renderPorts();
}

/* ---------- built-in sound ---------- */
let audio = null;
let bus = null;
let audioOffset = null;
const sounding = new Set();

function setVolume() {
  if (bus) bus.gain.value = ($("vol").value / 100) ** 2;
}

// Browsers only let a page make sound once it's been clicked, so this can leave it waiting.
function wakeAudio() {
  if (!audio) {
    audio = new AudioContext();
    bus = audio.createGain();
    const squash = audio.createDynamicsCompressor();
    const delay = audio.createDelay(1);
    const feedback = audio.createGain();
    const wet = audio.createGain();
    delay.delayTime.value = 0.31;
    feedback.gain.value = 0.32;
    wet.gain.value = 0.2;
    bus.connect(squash);
    bus.connect(delay);
    delay.connect(feedback).connect(delay);
    delay.connect(wet).connect(squash);
    squash.connect(audio.destination);
    setVolume();
  }
  if (audio.state !== "running") audio.resume().catch(() => {});
}

// The audio clock's time for a moment. It moves in small jumps, so the difference between
// the clocks is kept, and only measured again once it's really out.
function audioTime(ms) {
  const offset = audio.currentTime - performance.now() / 1000;
  if (audioOffset === null || Math.abs(offset - audioOffset) > 0.02) audioOffset = offset;
  return Math.max(audio.currentTime, ms / 1000 + audioOffset);
}

const SYNTH = {
  pluck: { o: [["triangle", 1, 1], ["sawtooth", 1, 0.25]], a: 0.004, d: 0.28, s: 0.25, r: 0.12, c: 3200 },
  bass: { o: [["sawtooth", 1, 0.6], ["sine", 1, 0.8]], a: 0.005, d: 0.25, s: 0.5, r: 0.08, c: 700 },
  bell: { o: [["sine", 1, 0.9], ["sine", 2.76, 0.28], ["sine", 5.4, 0.1]], a: 0.002, d: 0.7, s: 0.05, r: 0.5, c: 9000 },
  pad: { o: [["sawtooth", 0.997, 0.35], ["sawtooth", 1.004, 0.35], ["triangle", 1, 0.4]], a: 0.25, d: 0.5, s: 0.8, r: 0.7, c: 1400 },
  square: { o: [["square", 1, 0.4]], a: 0.002, d: 0.15, s: 0.45, r: 0.05, c: 4200 },
};

function tone(note, at, durationMs, velocity, sound) {
  if (audio?.state !== "running") return;
  const t = audioTime(at);
  const y = SYNTH[sound];
  const gain = audio.createGain();
  const filter = audio.createBiquadFilter();
  const peak = (velocity / 127) ** 1.5 * 0.3;
  const hz = 440 * 2 ** ((note - 69) / 12);
  const end = t + Math.max(durationMs / 1000, y.a);
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(Math.min(18000, y.c + hz * 2), t);
  filter.frequency.setTargetAtTime(Math.min(16000, y.c * 0.5 + hz), t, y.d);
  gain.gain.setValueAtTime(0, t);
  gain.gain.linearRampToValueAtTime(peak, t + y.a);
  gain.gain.setTargetAtTime(peak * y.s, t + y.a, y.d / 2);
  gain.gain.setTargetAtTime(0, end, y.r / 3);
  filter.connect(gain).connect(bus);
  const oscillators = y.o.map(([type, multiple, level]) => {
    const oscillator = audio.createOscillator();
    const amount = audio.createGain();
    oscillator.type = type;
    oscillator.frequency.value = hz * multiple;
    amount.gain.value = level;
    oscillator.connect(amount).connect(filter);
    oscillator.start(t);
    oscillator.stop(end + y.r * 2);
    return oscillator;
  });
  const voice = { gain, oscillators };
  sounding.add(voice);
  oscillators[0].onended = () => {
    sounding.delete(voice);
    gain.disconnect();
  };
}

function hushTones() {
  if (!audio) return;
  const t = audio.currentTime;
  for (const { gain, oscillators } of sounding) {
    gain.gain.cancelScheduledValues(t);
    gain.gain.setTargetAtTime(0, t, 0.02);
    for (const oscillator of oscillators) try { oscillator.stop(t + 0.15); } catch { /* Already stopped. */ }
  }
}

/* ---------- playing ---------- */
const outbox = new Outbox();
let playing = false;
let engine = null;
let nextTime = 0; // When the engine's next tick falls.
let shown = []; // What the board shows, once its time comes.
let played = []; // The last bars' notes, for Copy.
let playedFrom = 0; // The first tick a take of this pattern can start from.
let heardFrom = 0; // The first tick that what was heard can be kept from.
let heardBpm = 120;

const msPerTick = () => 60000 / S.bpm / PPQ;

function queueNote(voice, note, velocity, at, durationMs) {
  const { out, ch } = routes[voice];
  if (out === NONE) return;
  if (out === BUILTIN) {
    const sound = S.voices[voice].snd;
    outbox.add({ t: at, dur: durationMs, key: `builtin|${voice}|${note}`, on: (t) => tone(note, t, durationMs, velocity, sound) });
    return;
  }
  const port = portNamed(out);
  if (!port) return;
  const send = (bytes, t) => { try { port.send(bytes, t); } catch { /* Unplugged since. */ } };
  outbox.add({
    t: at, dur: durationMs, key: `${port.id}|${ch}|${note}`,
    on: (t) => send([0x90 | (ch - 1), note, velocity], t),
    off: (t) => send([0x80 | (ch - 1), note, 0], t),
  });
}

// Copy only takes this pattern, so it starts again from here. Keep what I just heard
// still has everything that played.
function forgetPlayed() {
  playedFrom = playing ? Math.ceil(engine.tick / BAR) * BAR : Infinity;
}

function skipMissedBeats(now) {
  const beat = msPerTick() * PPQ;
  const beats = Math.ceil((now - nextTime) / beat);
  engine.tick += beats * PPQ;
  nextTime += beats * beat;
  forgetPlayed();
  heardFrom = playedFrom;
}

function pump() {
  const now = performance.now();
  const horizon = now + AHEAD_MS;
  if (playing) {
    if (nextTime < now - LATE_MS) skipMissedBeats(now);
    while (nextTime < horizon) {
      const ms = msPerTick();
      const out = engine.run();
      for (const event of out.ev) {
        played.push({ tick: out.tick, ...event });
        for (const note of event.n) queueNote(event.i, note, event.vel, nextTime + event.off * ms, event.dur * ms);
      }
      if (out.moved || out.vt.length) shown.push({ t: nextTime, ...out });
      nextTime += ms;
    }
    heardBpm = S.bpm;
    while (played.length && played[0].tick < engine.tick - 9 * BAR) played.shift();
  }
  outbox.flush(horizon);
}

function start({ startAt = null, fromLink = false } = {}) {
  wakeAudio();
  const linked = fromLink ? startAt : link.announcePlay(S.bpm);
  engine = new Engine(() => S, held);
  held.nudge = 0;
  nextTime = linked ?? performance.now() + 80;
  shown = [];
  played = [];
  playedFrom = 0;
  heardFrom = 0;
  playing = true;
  $("play").textContent = "Stop";
  pump();
  requestAnimationFrame(show);
}

function stop({ fromLink = false } = {}) {
  if (!playing) return;
  if (!fromLink) link.announceStop();
  playing = false;
  outbox.clear(performance.now());
  hushTones();
  $("play").textContent = "Play";
  document.querySelectorAll(".now, .hit, #pat .t").forEach((element) => element.classList.remove("now", "hit", "t"));
}

const togglePlay = () => (playing ? stop() : start());

// A worker's timer keeps running in a background tab, where a page's own slows down.
const ticker = new Worker(URL.createObjectURL(new Blob(["setInterval(() => postMessage(0), 25);"], { type: "text/javascript" })));
ticker.onmessage = pump;

function show() {
  if (!playing) return;
  let step = null;
  let rhythm = null;
  let jump = -1;
  const now = performance.now();
  while (shown.length && shown[0].t <= now) {
    const item = shown.shift();
    if (item.moved) {
      step = item.pos;
      jump = item.jump;
    }
    for (const [voice, position] of item.vt) if (voice === vi) rhythm = position;
  }
  if (step !== null) {
    document.querySelector(".st.now")?.classList.remove("now");
    $("steps").children[step]?.classList.add("now");
    document.querySelectorAll(".hit").forEach((element) => element.classList.remove("hit"));
    if (jump >= 0) $(`a${jump}`)?.classList.add("hit");
  }
  if (rhythm !== null) {
    document.querySelector("#pat .t")?.classList.remove("t");
    $("pat").children[rhythm]?.classList.add("t");
  }
  requestAnimationFrame(show);
}

/* ---------- playing with the other grids ---------- */
const CLIP = Detour.CLIP; // The grids count 960 to a beat, and the engine 96.

function renderPeers(names) {
  const pill = $("sync-peers");
  pill.hidden = !$("sync").checked;
  pill.textContent = names.length ? `Linked: ${names.join(", ")}` : "Not linked";
  pill.className = `pill ${names.length ? "ok" : ""}`;
  pill.title = names.length ? "Play, stop and tempo are shared with this page." : "No other grid is open in this browser with Sync on.";
}

// A tempo from another page. It isn't an edit here, so Undo leaves it alone.
function followTempo(bpm) {
  S.bpm = cleanBpm(bpm);
  $("bpm").value = S.bpm;
  store.set("now", S);
}

const link = Sync.connect({
  startOff: true, // Each visit starts with Sync off.
  name: "Detour Grid",
  checkbox: $("sync"),
  storageKey: "detour-grid-sync",
  start({ bpm, at }) {
    if (playing) stop({ fromLink: true });
    followTempo(bpm);
    start({ startAt: at, fromLink: true });
    return true;
  },
  stop: () => stop({ fromLink: true }),
  tempo({ bpm, at, pulse }) {
    followTempo(bpm);
    if (!playing || !Number.isFinite(pulse)) return;
    nextTime = Sync.aligned({ nextTime, nextPulse: engine.tick * CLIP, at, pulse, msPerPulse: msPerTick() / CLIP, pulsesPerBeat: PPQ * CLIP });
  },
  status: (message, isError) => say(message, isError),
  peers: renderPeers,
});
renderPeers([]);

function setBpm(value) {
  edit(() => { S.bpm = cleanBpm(value); }, "bpm");
  link.announceTempo({ bpm: S.bpm, nextTime, nextPulse: playing ? engine.tick * CLIP : 0 });
}

// Puts what one voice played on the clipboard the grids share.
function copyTake() {
  const voice = Number($("take-voice").value);
  const bars = Number($("take-bars").value);
  const end = engine ? Math.floor(engine.tick / BAR) * BAR : 0;
  const from = end - bars * BAR;
  const heard = from >= playedFrom;
  const { pace } = S.voices[voice];
  const take = heard ? Detour.take(played, voice, bars, { from, pace }) : Detour.take(Detour.roll(S, bars), voice, bars, { pace });
  if (!take.notes.length) {
    say(S.voices[voice].on ? `Voice ${voice + 1} has no notes there, so nothing was copied.` : `Voice ${voice + 1} is off, so nothing was copied.`, true);
    return;
  }
  if (!PatternClipboard.write("detour", take.span, take.notes, { triplet: take.triplet })) {
    say("This browser wouldn't keep the copy.", true);
    return;
  }
  const length = bars === 1 ? "bar" : `${bars} bars`;
  say(`Copied ${heard ? `the last ${length} you heard` : `a fresh ${bars === 1 ? "bar" : `run of ${bars} bars`}`} from voice ${voice + 1}: ${take.notes.length} ${take.notes.length === 1 ? "note" : "notes"}. Press Paste in another grid.`);
}

/* ---------- drawing ---------- */
const options = (id, list) => $(id).replaceChildren(...list.map(([value, text]) => new Option(text, value)));

function stepHtml(step, index, now) {
  const { d, m, n } = step;
  const name = m === "rest" ? "Rest" : m === "skip" ? "Skip" : n.length ? nname(n[0]) + (n.length > 1 ? `+${n.length - 1}` : "") : "–";
  const height = m === "note" && n.length ? Math.max(8, Math.min(100, (n.at(-1) - 24) * 1.4)) : 0;
  const rule = d && S.size < 33 && innerWidth > 560 ? ` ${SHORT(d.r)}` : "";
  return `<button type="button" class="st ${m}${index === sel ? " sel" : ""}${index === now ? " now" : ""}" data-i="${index}" aria-label="Step ${index + 1}, ${name}${d ? `, detour to ${d.to + 1}` : ""}">`
    + `<i style="height:${height}%"></i><span>${index + 1}</span><b>${name}</b><em class="${d ? "d" : ""}">${d ? `→${d.to + 1}${rule}` : ""}</em></button>`;
}

function draw() {
  sel = Math.min(sel, S.size - 1);
  const rows = S.size / 8;
  const now = [...$("steps").children].findIndex((element) => element.classList.contains("now"));
  const focused = document.activeElement?.dataset?.i;
  $("steps").style.setProperty("--h", rows <= 2 ? "84px" : rows <= 4 ? "70px" : "60px");
  $("steps").innerHTML = S.steps.slice(0, S.size).map((step, index) => stepHtml(step, index, now)).join("");
  if (focused !== undefined) $("steps").children[focused]?.focus({ preventScroll: true });
  drawArcs();

  const step = S.steps[sel];
  const { d } = step;
  $("steph").textContent = `Step ${sel + 1}: ${step.n.length ? step.n.map(nname).join(" ") : "no notes"}`;
  document.querySelectorAll("#mode button").forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.m === step.m)));
  const list = S.steps.slice(0, S.size).map((_, index) => [index, `Step ${index + 1}`]);
  options("dto", list);
  options("del", [["", "Carry on"], ...list]);
  $("drule").value = d?.r || "";
  document.querySelectorAll(".dd").forEach((element) => { element.hidden = !d; });
  if (d) {
    $("dto").value = d.to;
    $("del").value = d.el ?? "";
  }
  $("dsay").textContent = !d ? "A detour sends the loop to another step when its rule is met."
    : d.to >= S.size ? `Step ${d.to + 1} is beyond the end, so this detour is off.` : `After step ${sel + 1}, the loop can jump to step ${d.to + 1}.`;

  const voice = S.voices[vi];
  $("vtabs").innerHTML = S.voices.map((item, index) => `<button type="button" data-v="${index}" aria-pressed="${index === vi}" class="${item.on ? "" : "voice-off"}">${index + 1}</button>`).join("");
  $("von").textContent = voice.on ? "On" : "Off";
  $("von").setAttribute("aria-pressed", String(voice.on));
  for (const key of ["snd", "pace", "pick", "oct", "plen", "len", "vel", "prob"]) $(`v_${key}`).value = voice[key];
  $("pat").innerHTML = [...voice.pat].map((on, index) => `<button type="button" data-k="${index}" aria-pressed="${on === "1"}" class="${index < voice.plen ? "" : "off"}" aria-label="Rhythm ${index + 1}">${index + 1}</button>`).join("");
  for (const key of ["size", "pace", "dir", "swing", "lift"]) $(`s_${key}`).value = S[key];
  if (document.activeElement !== $("bpm")) $("bpm").value = S.bpm;
  $("liftlab").textContent = `${S.lift < 0 ? "down" : "up"} ${Math.abs(S.lift)}`;
  if (document.activeElement !== $("name")) $("name").value = S.name;
  $("undo").disabled = !undos.length;
  $("redo").disabled = !redos.length;
  $("root").value = S.key ? S.key.root : "off";
  $("scale").value = S.key ? S.key.scale : "off";
  drawKeys();
  drawPatterns();
  store.set("now", S);
  store.set("file", file);
  store.set("baseline", baseline);
}

function drawArcs() {
  const steps = $("steps").children;
  let html = '<defs><marker id="ah" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4" markerHeight="4" orient="auto"><path d="M0 0L10 5L0 10z"/></marker></defs>';
  S.steps.slice(0, S.size).forEach((step, index) => {
    if (!step.d || step.d.to >= S.size) return;
    const from = steps[index];
    const to = steps[step.d.to];
    const width = from.offsetWidth;
    const x1 = from.offsetLeft + width * 0.5;
    const y1 = from.offsetTop + 3;
    const x2 = to.offsetLeft + width * (from === to ? 0.8 : 0.5);
    const y2 = to.offsetTop + 3;
    const top = Math.min(y1, y2) - 14 - Math.min(26, Math.abs(x1 - x2) * 0.05);
    html += `<path id="a${index}" class="${index === sel ? "s" : ""}" marker-end="url(#ah)" d="M${x1} ${y1}C${x1 + (x2 - x1) * 0.15} ${top} ${x2 - (x2 - x1) * 0.15} ${top} ${x2} ${y2}"/>`;
  });
  $("arcs").innerHTML = html;
}

function drawKeys() {
  const base = 12 * keyOctave;
  const notes = S.steps[sel].n;
  let html = "";
  let whites = 0;
  for (let index = 0; index < 24 && base + index < 128; index += 1) {
    const note = base + index;
    const black = [1, 3, 6, 8, 10].includes(index % 12);
    html += `<button type="button" data-n="${note}" class="${black ? "k" : "w"}${notes.includes(note) ? " has" : ""}${Detour.isInKey(note, S.key) ? "" : " out"}" aria-label="${nname(note)}"${black ? ` style="left:${(whites / 14) * 100}%"` : ""}>${index % 12 === 0 ? nname(note) : ""}</button>`;
    if (!black) whites += 1;
  }
  $("kb").innerHTML = html;
  $("kbhelp").textContent = entry ? `Each note fills step ${sel + 1} and moves on to the next.`
    : `Notes switch on and off in step ${sel + 1}; pick several for a chord. Step entry fills steps one after another.`;
}

// The Load menu, and whether the pattern on the board is saved.
function drawPatterns() {
  const select = $("patch");
  select.textContent = "";
  const add = (label, items, key) => {
    if (!items.length) return;
    const group = document.createElement("optgroup");
    group.label = label;
    items.forEach((item, index) => group.append(new Option(item.name, key + index)));
    select.append(group);
  };
  add("Starters", PRE, "p");
  add("Library folder", library.items, "l");
  add("Saved in this browser", saved, "s");
  const named = (list) => list.findIndex((item) => item.name === S.name);
  const changed = JSON.stringify(S) !== baseline;
  const inFolder = file?.path ? library.items.findIndex((item) => item.name === file.path) : -1;
  const own = file ? -1 : named(saved);
  const starter = file ? -1 : named(PRE);
  select.value = inFolder >= 0 ? `l${inFolder}` : own >= 0 ? `s${own}` : starter >= 0 && !changed ? `p${starter}` : ""; // So an edited starter can be picked again.
  $("delp").hidden = own < 0;

  const kept = file || own >= 0;
  $("name-state").textContent = kept ? (changed ? "Edited" : "Saved") : starter >= 0 && !changed ? "Starter" : "Not saved";
  $("name-state").className = `pill ${kept && !changed ? "ok" : changed ? "warn" : ""}`;
}

/* ---------- editing ---------- */
function preview(notes, velocity) {
  wakeAudio();
  const now = performance.now();
  for (const note of notes) queueNote(vi, note, velocity, now, 250);
  outbox.flush(now + 1);
}

const hearStep = (step) => { if (!playing && step.m === "note" && step.n.length) preview(step.n, 85); };

function chooseStep(index) {
  if (pick) {
    const which = pick;
    setPick(null);
    edit(() => { const { d } = S.steps[sel]; if (d) d[which] = index; });
    say(`Step ${sel + 1} now points to step ${index + 1}.`);
    return;
  }
  sel = index;
  draw();
  hearStep(S.steps[index]);
}

function setPick(which) {
  pick = which;
  $("board").classList.toggle("pick", Boolean(which));
  document.querySelectorAll("[data-pick]").forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.pick === which)));
  if (which) say("Now click a step on the board.");
}

function enterNote(note, velocity = 90) {
  if (note < 0 || note > 127) return;
  preview([note], velocity);
  edit(() => {
    const step = S.steps[sel];
    if (entry) {
      step.n = [note];
      step.m = "note";
      sel = (sel + 1) % S.size;
      return;
    }
    step.n = step.n.includes(note) ? step.n.filter((other) => other !== note) : [...step.n, note].sort((a, b) => a - b).slice(0, 8);
    if (step.n.length) step.m = "note";
  });
}

// By a step of the scale, or an octave.
function shiftPitch(by) {
  edit(() => {
    const step = S.steps[sel];
    const octave = Math.abs(by) === 12;
    if (!octave) step.n = Detour.stepNotes(step.n, by, S.key);
    else if (step.n.every((note) => note + by >= 0 && note + by < 128)) step.n = step.n.map((note) => note + by);
  }, `pitch${sel}`);
  hearStep(S.steps[sel]);
}

// "D minor", but "D Dorian", as the modes are named after places.
function keyName({ root, scale }) {
  const { name } = SCALES[scale];
  return `${NN[root]} ${/^(Dorian|Phrygian|Lydian|Mixolydian|Locrian)$/.test(name) ? name : name.toLowerCase()}`;
}

// Changes the pattern's key, moving its notes into it if Move notes is on. null is no key.
function setKey(next) {
  const from = S.key;
  if (from?.root === next?.root && from?.scale === next?.scale) return;
  if (next) lastKeyUsed = next;
  const move = Boolean(next) && $("move-notes").checked;
  let moved = 0;
  edit(() => {
    S.key = next;
    if (!move) return;
    for (const step of S.steps) {
      const notes = Detour.moveToKey(step.n, from, next);
      if (String(notes) !== String(step.n)) moved += 1;
      step.n = notes;
    }
  });
  if (!next) say("Key off. Notes stay where they are.");
  else if (!move) say(`Key: ${keyName(next)}. Notes weren't moved.`);
  else say(moved ? `Key: ${keyName(next)}. Moved the notes in ${count(moved, "step")} to fit. Undo brings them back.` : `Key: ${keyName(next)}. Every note already fits it.`);
}

const clearStep = () => edit(() => { S.steps[sel] = { n: [], m: "note", d: null }; });

function moveKeys(by) {
  keyOctave = Math.max(1, Math.min(8, keyOctave + by));
  drawKeys();
}

const PERFORM = ["hold", "nudge", "rev", "lift", "det"];
function perform(which, on) {
  if (which === "nudge") {
    if (on) held.nudge += 1;
  } else held[which] = on;
  document.querySelector(`[data-p=${which}]`).classList.toggle("on", on);
}

/* ---------- saving ---------- */
const patternFiles = NamedFile.create({ db: "detour-grid-files", id: "detour-pattern", extension: ".detour", description: "Detour patterns", mime: "application/json" });
const sessionFiles = NamedFile.create({ db: "detour-grid-files", id: "detour-session", extension: ".detoursession", description: "Detour sessions", mime: "application/json" });
const library = SoundFolder.create({ db: "detour-grid-library", extension: ".detour", check: DetourFiles.readPattern, deep: true });
const libraryReady = () => library.status === "ready";
const count = (number, thing) => `${number} ${thing}${number === 1 ? "" : "s"}`;
const { baseOf, dirOf } = SoundFolder;

// Runs something that uses files, saying so if it fails. Only one runs at a time.
let filing = false;
async function withFiles(job) {
  if (filing) {
    say("Still finishing with the last file. Try again in a moment.");
    return;
  }
  filing = true;
  try {
    await job();
  } catch (error) {
    // Chrome only opens its file dialogs straight after a click, and a question about
    // permission in between can use that up.
    say(error.name === "SecurityError" ? "Chrome needs another click for that. Press the button again." : `That didn't work: ${error.message}`, true);
  } finally {
    filing = false;
  }
}

// Ties the pattern on the board to the file it was just saved in, under the file's name.
function savedTo(name, where) {
  S.name = name.slice(0, 40);
  file = { label: S.name, ...where };
  baseline = JSON.stringify(S);
  draw();
}

function renderLibrary() {
  LibraryButton.render($("library-folder"), $("library-where"), library.status, library.folder?.name);
  drawPatterns();
}

/* Patterns saved in the browser move into the library folder once there is one. Each is
   only taken out of the browser after its file has been read back. */
async function moveIntoLibrary() {
  if (!libraryReady() || !saved.length) return 0;
  const incoming = saved.map((pattern) => ({ name: SoundFolder.cleanName(pattern.name) || "Untitled", pattern }));
  for (const { name, pattern } of DetourFiles.missing(incoming, libraryPatterns())) await library.add(name, DetourFiles.packPattern(pattern));
  await library.refresh();
  const left = DetourFiles.missing(incoming, libraryPatterns()).map((item) => item.pattern);
  const moved = saved.length - left.length;
  saved = left;
  store.set("saved", saved);
  return moved;
}

const libraryPatterns = () => library.items.map((item) => ({ name: item.name, pattern: DetourFiles.readPattern(item.bytes) }));
const moveNote = (moved) => (moved ? ` ${count(moved, "pattern")} saved in this browser moved into it.` : "");

async function chooseLibrary() {
  if (!await library.choose({ another: libraryReady() })) return;
  const moved = await moveIntoLibrary();
  renderLibrary();
  say(libraryReady() ? `Your library is "${library.folder.name}", with ${count(library.items.length, "pattern")}.${moveNote(moved)}` : "That folder couldn't be read. Choose it again.", !libraryReady());
}

async function restoreLibrary() {
  await library.restore();
  const moved = await moveIntoLibrary();
  renderLibrary();
  if (moved) say(`Your library is "${library.folder.name}".${moveNote(moved)}`);
}

// Saves in the browser, for browsers that can't save files.
function saveInBrowser() {
  const name = S.name.trim();
  if (!name || PRE.some((item) => item.name === name)) {
    say(name ? "That name belongs to a starter. Choose another." : "Give the pattern a name first.", true);
    $("name").focus();
    return;
  }
  const index = saved.findIndex((item) => item.name === name);
  if (index < 0) saved.push(copyOf(S));
  else saved[index] = copyOf(S);
  const kept = store.set("saved", saved);
  if (kept) baseline = JSON.stringify(S);
  draw();
  say(kept ? `Saved ${name} in this browser.` : "This browser would not save it. Copy the pattern code instead.", !kept);
}

/* Save goes back to the pattern's own file. A new or renamed pattern goes in the library
   folder under its name, if that's free. Otherwise the Save dialog asks. */
async function savePattern() {
  const name = S.name.trim();
  const same = file && file.label === S.name;
  // The folder may need allowing again, which has to follow straight from the click.
  if (library.status === "permission" && !(same && file.key)) {
    if (!await library.choose()) return;
    renderLibrary();
  }
  if (same && file.path && libraryReady()) {
    const item = library.items.find((other) => other.name === file.path);
    if (item) {
      await library.update(item, DetourFiles.packPattern(S));
      savedTo(S.name, { path: item.name });
      say(`Saved "${S.name}" in your library.`);
      return;
    }
  }
  if (same && file.key) {
    const done = await patternFiles.save(file.key, () => DetourFiles.packPattern(S));
    if (done) {
      savedTo(S.name, { key: file.key });
      if (libraryReady()) await library.refresh();
      renderLibrary();
      say(`Saved "${S.name}".`);
      return;
    }
  }
  const clean = SoundFolder.cleanName(name);
  const taken = [...library.items, ...PRE].some((item) => item.name.toLowerCase() === clean.toLowerCase());
  if (libraryReady() && clean && !taken) {
    const path = await library.add(clean, DetourFiles.packPattern({ ...S, name: clean.slice(0, 40) }));
    savedTo(baseOf(path), { path });
    say(`Saved "${S.name}" in your library.`);
    return;
  }
  await savePatternAs();
}

async function savePatternAs() {
  if (!patternFiles.supported()) {
    saveInBrowser();
    return;
  }
  const key = NamedFile.newKey();
  const done = await patternFiles.saveAs(key, SoundFolder.cleanName(S.name), () => DetourFiles.packPattern(S), libraryReady() ? { startIn: library.folder } : {});
  if (!done) return;
  // The file's name is the pattern's, so it's written once more with that inside.
  savedTo(done.name, { key });
  await patternFiles.write(done.handle, DetourFiles.packPattern(S));
  if (libraryReady()) {
    await library.refresh();
    const path = await library.folder.resolve(done.handle);
    if (path) savedTo(S.name, { path: patternFiles.withoutExtension(path.join("/")) });
  }
  renderLibrary();
  say(`Saved "${S.name}".`);
}

// Asks for a file, in browsers without the Open dialog the grids use.
function askForFile(extension) {
  return new Promise((resolve) => {
    const input = $("file-input");
    input.value = "";
    input.accept = extension;
    input.oncancel = () => resolve(null);
    input.onchange = async () => {
      const [chosen] = input.files;
      resolve(chosen ? { name: chosen.name.replace(/\.[^.]+$/, ""), bytes: new Uint8Array(await chosen.arrayBuffer()) } : null);
    };
    input.click();
  });
}

async function openPattern() {
  const key = NamedFile.newKey();
  const canSave = patternFiles.supported();
  const opened = canSave ? await patternFiles.open(key, libraryReady() ? { startIn: library.folder } : {}) : await askForFile(".detour");
  if (!opened) return;
  const name = opened.name.slice(0, 40);
  setPattern({ ...DetourFiles.readPattern(opened.bytes), name }, `Opened "${name}". Undo brings back what you had.`, canSave ? { label: name, key } : null);
}

function loadChosen(value) {
  const index = Number(value.slice(1));
  if (value[0] === "l") {
    const item = library.items[index];
    const name = baseOf(item.name).slice(0, 40);
    setPattern({ ...DetourFiles.readPattern(item.bytes), name }, `Loaded "${name}". Undo brings back what you had.`, { label: name, path: item.name });
    return;
  }
  const pattern = (value[0] === "p" ? PRE : saved)[index];
  if (pattern) setPattern(pattern, `Loaded "${pattern.name}". Undo brings back what you had.`);
}

function deletePattern() {
  const { name } = S;
  if (!window.confirm(`Delete "${name}" from the patterns saved in this browser? It stays on the board.`)) return;
  saved = saved.filter((item) => item.name !== name);
  store.set("saved", saved);
  drawPatterns();
  say(`Deleted "${name}" from this browser. It is still on the board.`);
}

/* ---------- sessions ---------- */
let sessionName = "Detour session";

async function saveSession() {
  // Without the folder's patterns, the session would be missing them.
  if (library.status === "permission") {
    if (!await library.choose()) return;
    renderLibrary();
  }
  if (libraryReady()) await library.refresh();
  const patterns = [...libraryPatterns(), ...saved.map((pattern) => ({ name: pattern.name, pattern }))];
  const bytes = DetourFiles.packSession({ board: S, patterns, routes, noteInput, volume: Number($("vol").value) });
  if (sessionFiles.supported()) {
    const done = await sessionFiles.saveAs("session", sessionName, bytes, libraryReady() ? { startIn: library.folder } : {});
    if (!done) return;
    sessionName = done.name;
  } else download(`${sessionName}.detoursession`, bytes, "application/json");
  say(`Saved the session "${sessionName}": the board, ${count(patterns.length, "saved pattern")}, and your outputs.`);
}

async function openSession() {
  const opened = sessionFiles.supported() ? await sessionFiles.open("session", libraryReady() ? { startIn: library.folder } : {}) : await askForFile(".detoursession");
  if (!opened) return;
  const session = DetourFiles.readSession(opened.bytes);
  const existing = [...libraryPatterns(), ...saved.map((pattern) => ({ name: pattern.name, pattern }))];
  const extra = DetourFiles.missing(session.patterns, existing);
  const place = libraryReady() ? "your library folder" : "this browser";
  if (!window.confirm(`Open the session "${opened.name}"?\n\nIt replaces the pattern on the board, which Undo brings back, and sets each voice's output and channel.${extra.length ? ` It also adds ${count(extra.length, "pattern")} to ${place}.` : ""}`)) return;
  sessionName = opened.name;
  for (const { name, pattern } of extra) {
    if (libraryReady()) await library.add(baseOf(name), DetourFiles.packPattern(pattern), {}, dirOf(name));
    else saved.push({ ...pattern, name: SoundFolder.uniqueName(baseOf(name).slice(0, 36), saved.map((item) => item.name)) });
  }
  const kept = libraryReady() || store.set("saved", saved);
  session.routes.forEach((route, index) => Object.assign(routes[index], route));
  ({ noteInput } = session);
  store.set("noteInput", noteInput);
  $("vol").value = session.volume;
  store.set("vol", session.volume);
  setVolume();
  saveRoutes();
  setPattern(session.board, `Opened the session "${opened.name}"${extra.length ? `, and added ${count(extra.length, "pattern")} to ${place}` : ""}.${kept ? "" : " This browser wouldn't keep the added patterns, so they'll go when you close the page."}`);
}

/* ---------- MIDI files and codes ---------- */
function download(name, bytes, type) {
  const anchor = document.createElement("a");
  anchor.href = URL.createObjectURL(new Blob([bytes], { type }));
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(anchor.href), 10000);
}

const channels = () => routes.map((route) => route.ch);
const fileName = () => SoundFolder.cleanName(S.name) || "Detour";

// Saves the last whole bars that played, up to 8, from every voice.
async function keepHeard() {
  const end = engine ? Math.floor(engine.tick / BAR) * BAR : 0;
  const from = Math.max(heardFrom, end - 8 * BAR);
  const bars = (end - from) / BAR;
  const heard = played.filter((event) => event.tick >= from && event.tick < end);
  if (!(bars >= 1) || !heard.length) {
    say(bars >= 1 ? "Those bars had no notes, so there's nothing to keep." : "Play at least one whole bar first.", true);
    return;
  }
  const now = new Date();
  const two = (value) => String(value).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}.${two(now.getMinutes())}.${two(now.getSeconds())}`;
  const name = `${fileName()} ${stamp}`;
  const bytes = Detour.midiFile(heard, heardBpm, { from, channels: channels() });
  if (libraryReady()) await (await library.subfolder("Takes", ".mid")).write(name, bytes);
  else download(`${name}.mid`, bytes, "audio/midi");
  say(`Kept the last ${bars === 1 ? "bar" : `${bars} bars`} you heard as "${name}.mid", in ${libraryReady() ? "the Takes folder in your library" : "Downloads"}.`);
}

function exportMidi() {
  download(`${fileName()}.mid`, Detour.smf(S, Number($("bars").value), channels()), "audio/midi");
  say(`Exported ${fileName()}.mid. Chance rules were rolled afresh for it.`);
}

async function copyCode() {
  $("code").value = JSON.stringify(S);
  try {
    await navigator.clipboard.writeText($("code").value);
    say("Pattern code copied.");
  } catch {
    $("code").select();
    say("Select and copy the code in the box.");
  }
}

function loadCode() {
  let pattern = null;
  try { pattern = JSON.parse($("code").value); } catch { /* Reported below. */ }
  if (Array.isArray(pattern?.steps)) setPattern(pattern, "Pattern loaded.");
  else say("That is not a pattern code.", true);
}

function randomNotes() {
  const key = S.key || Detour.guessKey(S) || { root: 0, scale: "minorPentatonic" };
  const { root } = key;
  const scale = SCALES[key.scale].intervals;
  edit(() => S.steps.slice(0, S.size).forEach((step) => {
    if (step.m === "skip") return;
    step.m = Math.random() < 0.14 ? "rest" : "note";
    const degree = Math.floor(Math.random() * scale.length * 2);
    step.n = [48 + root + scale[degree % scale.length] + 12 * Math.floor(degree / scale.length)];
  }));
  say(`New notes in ${keyName(key)}. Undo brings the old ones back.`);
}

function randomDetours() {
  const rules = ["x1", "x2", "x3", "n2", "n3", "p50", "p25"];
  const any = (count) => Math.floor(Math.random() * count);
  edit(() => {
    S.steps.forEach((step) => { step.d = null; });
    for (let count = Math.max(2, Math.floor(S.size / 5)); count > 0; count -= 1) {
      const from = any(S.size);
      let to = any(S.size);
      if (to === from) to = (to + 1) % S.size;
      S.steps[from].d = { r: rules[any(rules.length)], to, el: null };
    }
  });
  say("New detours. Undo brings the old ones back.");
}

/* ---------- wiring ---------- */
const on = (id, type, handler) => $(id).addEventListener(type, handler);
const numbers = (count, from = 1) => Array.from({ length: count }, (_, index) => [index + from, index + from]);
const signed = (value) => (value > 0 ? `+${value}` : String(value));

options("drule", RULES);
options("v_snd", SOUNDS);
options("v_pace", PACES);
options("s_pace", PACES);
options("s_dir", DIRS);
options("v_pick", PICKS);
options("v_oct", [3, 2, 1, 0, -1, -2, -3].map((value) => [value, signed(value)]));
options("v_plen", numbers(16));
options("s_size", [4, 8, 12, 16, 24, 32, 48, 64].map((value) => [value, value]));
options("s_lift", Array.from({ length: 49 }, (_, index) => [24 - index, `${signed(24 - index)} semitones`]));
options("root", [["off", "Off"], ...NN.map((name, index) => [index, name])]);
options("scale", [["off", "Off"], ...Object.entries(SCALES).map(([id, scale]) => [id, scale.name])]);
options("bars", [4, 8, 16, 32, 64].map((bars) => [bars, `${bars} bars`]));
options("take-voice", numbers(VOICES).map(([number]) => [number - 1, `Voice ${number}`]));
options("take-bars", [1, 2, 4, 8].map((bars) => [bars, bars === 1 ? "1 bar" : `${bars} bars`]));
$("take-bars").value = 4;

$("route-list").innerHTML = routes.map((_, index) => `<div class="route"><label for="out-${index}">Voice ${index + 1}</label><select id="out-${index}"></select><select id="ch-${index}" aria-label="Voice ${index + 1} MIDI channel">${numbers(16).map(([number]) => `<option value="${number}">Ch ${number}</option>`).join("")}</select></div>`).join("");
routes.forEach((route, index) => {
  on(`out-${index}`, "change", (event) => { route.out = event.target.value; saveRoutes(); });
  on(`ch-${index}`, "change", (event) => { route.ch = Number(event.target.value); saveRoutes(); });
});
on("note-input", "change", (event) => {
  noteInput = event.target.value;
  store.set("noteInput", noteInput);
  renderPorts();
});
on("midi-connect", "click", connectMidi);

on("play", "click", togglePlay);
on("bpm", "input", (event) => { const value = Number(event.target.value); if (value >= 20 && value <= 300) setBpm(value); });
on("bpm", "change", (event) => { event.target.value = S.bpm; });
on("root", "change", (event) => setKey(event.target.value === "off" ? null : { ...lastKeyUsed, ...S.key, root: Number(event.target.value) }));
on("scale", "change", (event) => setKey(event.target.value === "off" ? null : { ...lastKeyUsed, ...S.key, scale: event.target.value }));
on("move-notes", "change", () => store.set("moveNotes", $("move-notes").checked));
on("undo", "click", undo);
on("redo", "click", redo);
on("take", "click", copyTake);
on("patch", "change", (event) => loadChosen(event.target.value));
on("name", "input", (event) => edit(() => { S.name = event.target.value; }, "name"));
on("steps", "click", (event) => { const step = event.target.closest(".st"); if (step) chooseStep(Number(step.dataset.i)); });
on("kb", "pointerdown", (event) => {
  const key = event.target.closest("button");
  if (!key || event.pointerType === "touch") return;
  event.preventDefault();
  enterNote(Number(key.dataset.n));
});
on("kb", "click", (event) => {
  const key = event.target.closest("button");
  if (key && (event.detail === 0 || event.pointerType === "touch")) enterNote(Number(key.dataset.n));
});
on("entry", "click", () => { entry = !entry; $("entry").setAttribute("aria-pressed", String(entry)); drawKeys(); });
on("octd", "click", () => moveKeys(-1));
on("octu", "click", () => moveKeys(1));
on("mode", "click", (event) => { const { m } = event.target.dataset; if (m) edit(() => { S.steps[sel].m = m; }); });
on("drule", "change", (event) => {
  const r = event.target.value;
  edit(() => { const step = S.steps[sel]; step.d = r ? { r, to: step.d?.to ?? 0, el: step.d?.el ?? null } : null; });
});
on("dto", "change", (event) => edit(() => { S.steps[sel].d.to = Number(event.target.value); }));
on("del", "change", (event) => edit(() => { S.steps[sel].d.el = event.target.value === "" ? null : Number(event.target.value); }));
document.querySelectorAll("[data-pick]").forEach((button) => button.addEventListener("click", () => setPick(pick === button.dataset.pick ? null : button.dataset.pick)));
on("up", "click", () => shiftPitch(1));
on("down", "click", () => shiftPitch(-1));
on("clr", "click", clearStep);
on("vtabs", "click", (event) => {
  const { v } = event.target.dataset;
  if (v === undefined) return;
  vi = Number(v);
  $("take-voice").value = v;
  draw();
});
on("von", "click", () => edit(() => { S.voices[vi].on = !S.voices[vi].on; }));
on("pat", "click", (event) => {
  const { k } = event.target.dataset;
  if (k === undefined) return;
  edit(() => {
    const voice = S.voices[vi];
    const steps = [...voice.pat];
    steps[k] = steps[k] === "1" ? "0" : "1";
    voice.pat = steps.join("");
    if (Number(k) >= voice.plen) voice.plen = Number(k) + 1;
  });
});
for (const key of ["snd", "pick"]) on(`v_${key}`, "change", (event) => edit(() => { S.voices[vi][key] = event.target.value; }));
for (const key of ["pace", "oct", "plen"]) on(`v_${key}`, "change", (event) => edit(() => { S.voices[vi][key] = Number(event.target.value); }));
for (const key of ["len", "vel", "prob"]) on(`v_${key}`, "input", (event) => edit(() => { S.voices[vi][key] = Number(event.target.value); }, key + vi));
for (const key of ["size", "pace", "lift"]) on(`s_${key}`, "change", (event) => edit(() => { S[key] = Number(event.target.value); }));
on("s_dir", "change", (event) => edit(() => { S.dir = event.target.value; }));
on("s_swing", "input", (event) => edit(() => { S.swing = Number(event.target.value); }, "swing"));
on("vol", "input", () => { setVolume(); store.set("vol", Number($("vol").value)); });
on("rnotes", "click", randomNotes);
on("rdet", "click", randomDetours);
on("save", "click", () => withFiles(savePattern));
on("save-as", "click", () => withFiles(savePatternAs));
on("open", "click", () => withFiles(openPattern));
on("library-folder", "click", () => withFiles(chooseLibrary));
on("session-save", "click", () => withFiles(saveSession));
on("session-open", "click", () => withFiles(openSession));
on("keep", "click", () => withFiles(keepHeard));
on("delp", "click", deletePattern);
on("mid", "click", exportMidi);
on("copy", "click", copyCode);
on("load", "click", loadCode);
on("help-open", "click", () => $("help").showModal());
on("help-close", "click", () => $("help").close());

document.querySelectorAll("[data-p]").forEach((button) => {
  const which = button.dataset.p;
  button.addEventListener("pointerdown", (event) => {
    try { button.setPointerCapture(event.pointerId); } catch { /* It still works without. */ }
    perform(which, true);
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture", "blur"]) button.addEventListener(type, () => perform(which, false));
  button.addEventListener("contextmenu", (event) => event.preventDefault());
});

// The theme is shared by all the grids.
const THEME_KEY = "midi-grids-theme";
function setTheme(theme) {
  if (theme === "light") document.documentElement.dataset.theme = "light";
  else delete document.documentElement.dataset.theme;
  $("theme-toggle").textContent = theme === "light" ? "☾" : "☀";
}
on("theme-toggle", "click", () => {
  const theme = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  setTheme(theme);
  try { localStorage.setItem(THEME_KEY, theme); } catch { /* It lasts for this visit. */ }
});
addEventListener("storage", (event) => { if (event.key === THEME_KEY && event.newValue) setTheme(event.newValue); });
setTheme(document.documentElement.dataset.theme === "light" ? "light" : "dark");

/* Space plays unless you've tabbed to a button, where it presses the button as usual. */
let tabbed = false;
addEventListener("pointerdown", () => { tabbed = false; }, true);
const KEYS = "awsedftgyhujk";
const isTyping = ({ target, key }) => /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)
  && !((target.type === "range" && !key.startsWith("Arrow")) || target.type === "checkbox");

addEventListener("keydown", (event) => {
  if (event.key === "Tab") tabbed = true;
  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && key === "s") {
    event.preventDefault();
    if (!event.repeat) withFiles(event.shiftKey ? savePatternAs : savePattern);
    return;
  }
  if (isTyping(event) || $("help").open) return;
  if ((event.ctrlKey || event.metaKey) && key === "z") {
    event.preventDefault();
    if (event.shiftKey) redo();
    else undo();
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const which = event.target.dataset?.p;
  if (which && tabbed && (key === " " || key === "enter")) {
    event.preventDefault();
    if (!event.repeat) perform(which, true);
  } else if (key === " ") {
    if (tabbed && /^(BUTTON|SUMMARY|INPUT|A)$/.test(event.target.tagName)) return;
    event.preventDefault();
    if (!event.repeat) togglePlay();
  } else if (key === "escape") setPick(null);
  else if (key === "?") $("help").showModal();
  else if (key === "arrowleft" || key === "arrowright") {
    event.preventDefault();
    sel = (sel + (key === "arrowleft" ? -1 : 1) + S.size) % S.size;
    draw();
    if (document.activeElement?.classList.contains("st")) $("steps").children[sel].focus();
  } else if (key === "arrowup" || key === "arrowdown") {
    event.preventDefault();
    shiftPitch((key === "arrowup" ? 1 : -1) * (event.shiftKey ? 12 : 1));
  } else if (key === "backspace" || key === "delete") {
    event.preventDefault();
    clearStep();
  } else if (event.repeat) return;
  else if (/^[1-5]$/.test(key)) perform(PERFORM[key - 1], true);
  else if (key === "z") moveKeys(-1);
  else if (key === "x") moveKeys(1);
  else if (key.length === 1 && KEYS.includes(key)) enterNote(12 * (keyOctave + 1) + KEYS.indexOf(key));
});
addEventListener("keyup", (event) => {
  if (event.key === " " && !tabbed && /^(BUTTON|INPUT|SUMMARY)$/.test(event.target.tagName) && event.target.type !== "text") event.preventDefault();
  if (/^[1-5]$/.test(event.key)) perform(PERFORM[event.key - 1], false);
  const which = event.target.dataset?.p;
  if (which && (event.key === " " || event.key === "Enter")) perform(which, false);
});
const letGo = () => PERFORM.forEach((which) => perform(which, false));
addEventListener("blur", letGo);
addEventListener("pagehide", () => stop({ fromLink: true }));

const kept = store.get("saved", []);
saved = (Array.isArray(kept) ? kept : []).map(norm);
$("move-notes").checked = store.get("moveNotes", true) !== false;
$("vol").value = clamp(store.get("vol", 70), 0, 100, 70);
draw();
renderPorts();
withFiles(restoreLibrary);
let wide = innerWidth > 560;
new ResizeObserver(() => {
  if (innerWidth > 560 === wide) drawArcs();
  else {
    wide = !wide;
    draw();
  }
}).observe($("steps"));
// Connects by itself once MIDI has been allowed for the site, as the other grids need it too.
navigator.permissions?.query({ name: "midi" }).then((permission) => { if (permission.state === "granted") connectMidi(); }).catch(() => {});
