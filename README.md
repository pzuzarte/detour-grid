# Detour Grid

A step sequencer with conditional jumps between steps: a loop that goes to another step
every 2nd visit, three times, or half the time. Four voices play the steps, each with its
own speed, rhythm and synth.

- **Key** and **Scale** keep a pattern in a key, and move it to another.
- **Sync** shares play, stop and tempo with the other grids open in the same browser.
- **Outputs** gives each voice its own MIDI output and channel, or the built-in sound.
- **Copy to a grid** keeps the last bars you heard from one voice, to paste into the S-1,
  Protein, Bass Station, Minitaur or TD-3 grid.
- **Save** keeps patterns as `.detour` files in a library folder, or anywhere else.
- **Save session** keeps the board, every saved pattern, and the outputs in one file.
- **Keep what I just heard** saves up to the last 8 bars, from all four voices, as MIDI.
- Pattern codes from the original Detour artifact load here.

`detour.js` has the patterns, engine, note queue and takes, without the page, and
`detour-files.js` what the files hold. `sync.js`,
`music.js`, `grid-icons.js`, `pattern-clipboard.js`, `named-file.js`, `folder.js` and
`library-button.js` are the same files as in the other grids.

Run the tests with `npm test`.
