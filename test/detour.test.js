"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Detour = require("../detour.js");
const DetourFiles = require("../detour-files.js");
const { BAR, Engine, Outbox, PRE, norm } = Detour;

const calm = () => ({ hold: false, rev: false, lift: false, det: false, nudge: 0 });
// A plain pattern: eight steps of an eighth note each, one voice playing each step once.
function plain(changes = {}, voice = {}) {
  const steps = [60, 62, 64, 65, 67, 69, 71, 72].map((note) => ({ n: [note], m: "note", d: null }));
  const off = { on: false };
  return norm({ size: 8, pace: 48, steps, voices: [{ on: true, pace: 48, pat: "1", plen: 1, len: 100, vel: 127, ...voice }, off, off, off], ...changes });
}
function visits(pattern, count, held = calm()) {
  const engine = new Engine(() => pattern, held);
  const seen = [];
  while (seen.length < count) {
    const out = engine.run();
    if (out.moved) seen.push(out.pos + 1);
  }
  return seen;
}
function withDetour(step, d, changes) {
  const pattern = plain(changes);
  pattern.steps[step - 1].d = { to: d.to - 1, r: d.r, el: d.el ? d.el - 1 : null };
  return pattern;
}

test("steps play in order and loop", () => {
  assert.deepEqual(visits(plain(), 10), [1, 2, 3, 4, 5, 6, 7, 8, 1, 2]);
});

test("a detour jumps by its rule, and otherwise carries on or goes where it's told", () => {
  assert.deepEqual(visits(withDetour(2, { r: "x1", to: 1 }), 8), [1, 2, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(visits(withDetour(2, { r: "n2", to: 6 }, { size: 8 }), 11), [1, 2, 3, 4, 5, 6, 7, 8, 1, 2, 6]);
  assert.deepEqual(visits(withDetour(2, { r: "held", to: 1, el: 8 }), 4), [1, 2, 8, 1]);
  assert.deepEqual(visits(withDetour(2, { r: "held", to: 1 }), 4, { ...calm(), det: true }), [1, 2, 1, 2]);
});

test("a detour past the end is off, and skipped steps take no time", () => {
  assert.deepEqual(visits(withDetour(2, { r: "always", to: 9 }, { size: 4 }), 5), [1, 2, 3, 4, 1]);
  const pattern = plain();
  pattern.steps[1].m = "skip";
  assert.deepEqual(visits(pattern, 3), [1, 3, 4]);
});

test("a pattern survives its code, and a damaged one is made safe", () => {
  for (const pattern of PRE) assert.deepEqual(norm(JSON.parse(JSON.stringify(pattern))), pattern);
  const made = norm({ bpm: "fast", size: 7, steps: [{ n: [400, "x"], d: { r: "nope" } }], voices: "no" });
  assert.equal(made.bpm, 112);
  assert.equal(made.size, 16);
  assert.equal(made.steps.length, 64);
  assert.equal(made.steps[0].d, null);
});

test("every tempo the other grids allow is kept", () => {
  for (const bpm of [20, 92.5, 300]) assert.equal(norm({ bpm }).bpm, bpm);
});

test("a take has the grids' timing, for one voice only", () => {
  const pattern = plain();
  pattern.voices[1] = { ...pattern.voices[0], pace: 96 };
  const take = Detour.take(Detour.roll(pattern, 1), 0, 1, { pace: 48 });
  assert.equal(take.span, 3840);
  assert.equal(take.triplet, false);
  assert.deepEqual(take.notes.map((note) => note.time), [0, 480, 960, 1440, 1920, 2400, 2880, 3360]);
  assert.deepEqual(take.notes[0], { time: 0, length: 480, note: 60, velocity: 1 });
});

test("a take can start partway, and its notes stay inside it without overlapping themselves", () => {
  const pattern = plain({}, { len: 200 });
  for (const step of pattern.steps) step.n = [60];
  const played = Detour.roll(pattern, 3);
  const take = Detour.take(played, 0, 1, { from: BAR, pace: 48 });
  assert.equal(take.notes.length, 8);
  assert.equal(take.notes[0].time, 0);
  for (const note of take.notes) assert.equal(note.length, 480);
  assert.equal(Detour.take(played, 0, 1, { pace: 32 }).triplet, true);
});

function recorder() {
  const log = [];
  const note = (t, dur, key) => ({ t, dur, key, on: (at) => log.push([at, "on", key]), off: (at) => log.push([at, "off", key]) });
  return { log, note };
}

test("notes go out in order, and only once they're due", () => {
  const { log, note } = recorder();
  const outbox = new Outbox();
  outbox.add(note(200, 50, "b"));
  outbox.add(note(100, 50, "a"));
  outbox.flush(120);
  assert.deepEqual(log, [[100, "on", "a"]]);
  outbox.flush(300);
  assert.deepEqual(log, [[100, "on", "a"], [150, "off", "a"], [200, "on", "b"], [250, "off", "b"]]);
});

test("a long note ends before the same one starts again, so the second isn't cut short", () => {
  const { log, note } = recorder();
  const outbox = new Outbox();
  outbox.add(note(100, 150, "a"));
  outbox.add(note(200, 150, "a"));
  outbox.flush(1000);
  assert.deepEqual(log, [[100, "on", "a"], [199, "off", "a"], [200, "on", "a"], [350, "off", "a"]]);
});

test("stopping drops the notes still waiting and ends the rest", () => {
  const { log, note } = recorder();
  const outbox = new Outbox();
  outbox.add(note(100, 500, "a"));
  outbox.add(note(400, 50, "b"));
  outbox.flush(200);
  outbox.clear(150);
  outbox.flush(2000);
  assert.deepEqual(log, [[100, "on", "a"], [150, "off", "a"]]);
});

test("a MIDI file has a tempo track and uses each voice's channel", () => {
  const bytes = Detour.smf(plain(), 1, [7, 2, 3, 4]);
  assert.equal(String.fromCharCode(...bytes.slice(0, 4)), "MThd");
  assert.equal(bytes[11], 2);
  assert.equal([...bytes].filter((byte) => byte === 0x96).length, 8);
});

// Every note in a MIDI file, as [track, start, length, note], from its own reading.
function readMidi(bytes) {
  const notes = [];
  let at = 14;
  for (let track = 0; at < bytes.length; track += 1) {
    const end = at + 8 + ((bytes[at + 4] << 24) | (bytes[at + 5] << 16) | (bytes[at + 6] << 8) | bytes[at + 7]);
    at += 8;
    let time = 0;
    const open = new Map();
    while (at < end) {
      let delta = 0;
      let byte;
      do { byte = bytes[at++]; delta = delta * 128 + (byte & 127); } while (byte & 128);
      time += delta;
      const status = bytes[at++];
      if (status === 0xFF) { at += 1; const size = bytes[at++]; at += size; continue; }
      const note = bytes[at++];
      at += 1;
      if ((status & 0xF0) === 0x90) { assert.ok(!open.has(note), "a note started twice"); open.set(note, time); } else {
        assert.ok(open.has(note), "a note ended before it started");
        notes.push([track, open.get(note), time - open.get(note), note]);
        open.delete(note);
      }
    }
    assert.equal(open.size, 0);
  }
  return notes;
}

test("what was heard is kept as it played, from the bar it starts on", () => {
  const played = Detour.roll(plain({}, { len: 50 }), 3);
  const notes = readMidi(Detour.midiFile(played.filter((event) => event.tick < 2 * BAR), 120, { from: BAR }));
  assert.deepEqual(notes.map((note) => note[1]), [0, 48, 96, 144, 192, 240, 288, 336]);
  assert.deepEqual(notes.map((note) => note[3]), [60, 62, 64, 65, 67, 69, 71, 72]);
});

test("long repeated notes don't overlap in a MIDI file", () => {
  const pattern = plain({}, { len: 200 });
  for (const step of pattern.steps) step.n = [60];
  const notes = readMidi(Detour.smf(pattern, 1));
  assert.equal(notes.length, 8);
  assert.ok(notes.slice(0, 7).every((note) => note[2] === 48));
});

test("a pattern file gives the same pattern back, and is a pattern code too", () => {
  const bytes = DetourFiles.packPattern(PRE[1]);
  assert.deepEqual(DetourFiles.readPattern(bytes), PRE[1]);
  assert.ok(Array.isArray(JSON.parse(new TextDecoder().decode(bytes)).steps));
  assert.throws(() => DetourFiles.readPattern(new TextEncoder().encode("hello")));
  assert.throws(() => DetourFiles.readPattern(new TextEncoder().encode("{}")));
});

const session = (changes = {}) => ({
  board: PRE[0], patterns: [{ name: "Acid/Squelch", pattern: PRE[2] }],
  routes: [{ out: "S-1", ch: 3 }, { out: "builtin", ch: 2 }, { out: "none", ch: 3 }, { out: "Moog Minitaur", ch: 1 }],
  noteInput: "Key Step", volume: 40, ...changes,
});

test("a session gives everything back", () => {
  assert.deepEqual(DetourFiles.readSession(DetourFiles.packSession(session())), session());
});

test("a session from elsewhere is checked, and its names can't lead outside the library", () => {
  const read = DetourFiles.readSession(DetourFiles.packSession(session({
    patterns: [{ name: "../../Sneaky", pattern: PRE[2] }, { name: "..", pattern: PRE[2] }, { name: "Broken" }, null], routes: "no", volume: 900,
  })));
  assert.deepEqual(read.patterns.map((item) => item.name), ["Sneaky"]);
  assert.equal(read.routes[3].out, "builtin");
  assert.equal(read.volume, 100);
  assert.throws(() => DetourFiles.readSession(DetourFiles.packPattern(PRE[0])));
  assert.throws(() => DetourFiles.readPattern(DetourFiles.packSession(session())));
});

test("only patterns that aren't there already are added", () => {
  const item = (name, pattern) => ({ name, pattern });
  const existing = [item("Road", PRE[0]), item("Fog 2", PRE[4])];
  const incoming = [item("Road", PRE[0]), item("Road", PRE[1]), item("Fog", PRE[4]), item("New", PRE[2])];
  assert.deepEqual(DetourFiles.missing(incoming, existing), [incoming[1], incoming[3]]);
});

const DMINOR = { root: 2, scale: "minor" };

test("a pattern's key is kept, and one that isn't real is dropped", () => {
  assert.deepEqual(norm({ key: DMINOR }).key, DMINOR);
  assert.deepEqual(norm({ key: { root: 0, scale: "wholeTone" } }).key, { root: 0, scale: "wholeTone" });
  for (const key of [undefined, "D", { root: 12, scale: "minor" }, { root: 1, scale: "nope" }, { root: 1, scale: "toString" }]) assert.equal(norm({ key }).key, null);
  assert.ok(PRE.every((pattern) => pattern.key === null));
});

test("changing key keeps a melody's shape, and from no key goes to the nearest notes", () => {
  // D F A in D minor is F A C in F Dorian's places: F A-flat C.
  assert.deepEqual(Detour.moveToKey([50, 53, 57], DMINOR, { root: 5, scale: "dorian" }), [53, 56, 60]);
  assert.deepEqual(Detour.moveToKey([60, 61, 64], null, { root: 0, scale: "major" }), [60, 64]);
  assert.deepEqual(Detour.moveToKey([61], DMINOR, null), [61]);
});

test("every note is in the key after moving to it, whatever the scale", () => {
  const all = Array.from({ length: 48 }, (_, index) => 40 + index);
  for (const scale of Object.keys(Detour.SCALES)) {
    for (let root = 0; root < 12; root += 1) {
      const key = { root, scale };
      assert.ok(Detour.moveToKey(all, null, key).every((note) => Detour.isInKey(note, key)), `${root} ${scale}`);
      let notes = [60];
      for (let step = 0; step < 5; step += 1) {
        const next = Detour.stepNotes(notes, 1, key);
        assert.ok(next[0] > notes[0] && Detour.isInKey(next[0], key), `up in ${root} ${scale}`);
        notes = next;
      }
    }
  }
});

test("pitch steps through the scale, or by semitones with no key", () => {
  assert.deepEqual(Detour.stepNotes([52, 57], 1, DMINOR), [53, 58]);
  assert.deepEqual(Detour.stepNotes([51], 1, DMINOR), [52]);
  assert.deepEqual(Detour.stepNotes([51], -1, DMINOR), [50]);
  assert.deepEqual(Detour.stepNotes([51], 1, null), [52]);
  assert.deepEqual(Detour.stepNotes([127], 1, null), [127]);
});

test("the key a pattern sounds like is found, and there's none without notes", () => {
  assert.equal(Detour.guessKey(PRE[5]), null);
  assert.deepEqual(Detour.guessKey(PRE[0]), DMINOR);
});
