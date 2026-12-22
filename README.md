# Detour Grid

A step sequencer with conditional jumps between steps: a loop that goes to another step
every 2nd visit, three times, or half the time. Four voices play the steps, each with its
own speed, rhythm and synth.

- **Sync** shares play, stop and tempo with the other grids open in the same browser.
- **Outputs** gives each voice its own MIDI output and channel, or the built-in sound.
- **Copy to a grid** keeps the last bars you heard from one voice, to paste into the S-1,
  Protein, Bass Station, Minitaur or TD-3 grid.
- Pattern codes from the original Detour artifact load here.

`detour.js` has the patterns, engine, note queue and takes, without the page. `sync.js`,
`grid-icons.js` and `pattern-clipboard.js` are the same files as in the other grids.

Run the tests with `npm test`.
