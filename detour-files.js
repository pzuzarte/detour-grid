"use strict";
/* What Detour Grid's files hold, kept apart from the page so it can be tested.

   A pattern file (.detour) is a pattern code with app and kind added, so its text can also
   be pasted into Load code, here or in the original Detour. A session file (.detoursession)
   has the pattern on the board, every saved pattern, and where each voice plays. */
const DetourFiles = (() => {
  const { clamp, norm } = typeof module !== "undefined" ? require("./detour.js") : Detour;
  const APP = "detour-grid";
  const VERSION = 1;
  const VOICES = 4;
  const MAX_PATTERNS = 2000;

  const toBytes = (data) => new TextEncoder().encode(JSON.stringify(data));

  function parse(bytes) {
    let data = null;
    try {
      data = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes)));
    } catch {
      throw new Error("It isn't a Detour file.");
    }
    if (!data || typeof data !== "object") throw new Error("It isn't a Detour file.");
    return data;
  }

  const packPattern = (pattern) => toBytes({ app: APP, kind: "pattern", ...pattern });

  function readPattern(bytes) {
    const data = parse(bytes);
    if (data.kind === "session") throw new Error("It's a session. Use Open session for it.");
    if (!Array.isArray(data.steps)) throw new Error("It isn't a Detour pattern.");
    return norm(data);
  }

  // patterns is [{ name, pattern }], where a name can have folders in it: "Acid/Squelch".
  function packSession({ board, patterns, routes, noteInput, volume }, now = new Date()) {
    return toBytes({ app: APP, kind: "session", version: VERSION, saved: now.toISOString(), board, patterns, routes, noteInput, volume });
  }

  // Names from a file are used as file names, so ones that could lead outside are tidied.
  const safePath = (name) => String(name).split("/").map((part) => part.trim()).filter((part) => part && !/^\.+$/.test(part)).join("/").slice(0, 200);

  function readSession(bytes) {
    const data = parse(bytes);
    if (data.app !== APP || data.kind !== "session") throw new Error("It isn't a Detour session.");
    if (data.version !== VERSION) throw new Error("It's from a different version of Detour Grid.");
    if (!Array.isArray(data.board?.steps)) throw new Error("Its pattern is damaged.");
    const patterns = (Array.isArray(data.patterns) ? data.patterns : []).slice(0, MAX_PATTERNS)
      .filter((item) => item && safePath(item.name ?? "") && Array.isArray(item.pattern?.steps))
      .map((item) => ({ name: safePath(item.name), pattern: norm(item.pattern) }));
    return {
      board: norm(data.board),
      patterns,
      routes: Array.from({ length: VOICES }, (_, index) => {
        const route = data.routes?.[index] || {};
        return { out: typeof route.out === "string" ? route.out.slice(0, 200) : "builtin", ch: clamp(route.ch, 1, 16, index + 1) };
      }),
      noteInput: typeof data.noteInput === "string" ? data.noteInput.slice(0, 200) : "",
      volume: clamp(data.volume, 0, 100, 70),
    };
  }

  const content = (pattern) => JSON.stringify({ ...pattern, name: "" });
  // A copy made beside one of the same name has a number after it: "Squelch 2".
  const plainName = (name) => name.toLowerCase().replace(/ \d+$/, "");

  // The patterns that aren't already there, by name and content.
  function missing(incoming, existing) {
    const have = new Set(existing.map((item) => `${plainName(item.name)}|${content(item.pattern)}`));
    return incoming.filter((item) => !have.has(`${plainName(item.name)}|${content(item.pattern)}`));
  }

  return { missing, packPattern, packSession, readPattern, readSession };
})();

if (typeof module !== "undefined") module.exports = DetourFiles;
