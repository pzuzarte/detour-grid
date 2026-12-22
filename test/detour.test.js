"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Detour = require("../detour.js");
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
