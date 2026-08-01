# Loopsmith

A pattern-based DAW that runs entirely in the browser. Five genre drum kits built from
real recordings, physically modelled guitar, bass and keys, an insert rack and two send
buses per mix, and a desk of floating windows you arrange yourself.

Run **`start.cmd`** on Windows, or **`./start.sh`** on macOS and Linux — either serves the
folder on port `8123` and opens the studio. Then click **Open Studio**.

The server listens on every interface and prints two addresses: one for this machine and
one for anything else on the same network, so you can open the studio on a tablet or a
second computer. Windows usually asks to let Python through the firewall the first time
— allow it on private networks. See [Phones and tablets](#phones-and-tablets) first,
though: the interface wants a mouse.

You can still open `index.html` directly and everything works — except the recorded kit,
because a browser refuses to read files off disk from a `file://` page. Those pads fall
back to the synthesised kit and the studio tells you so.

## Layout

| Panel | What it does |
|---|---|
| **Toolbar** | Transport, position/tempo LCDs (drag the tempo to change it), snap, count-in, song length, master |
| **Channel Rack** | One row per channel with LED, name, mute/solo/arm, pan and volume knobs, and a 1/16 step grid. A drum channel expands into a lane per pad — click the `4`/`16` button to show every pad |
| **Playlist** | The whole arrangement. Drag the ruler to set the cycle, click it to move the playhead, right-click a note to erase, Ctrl+scroll to zoom |
| **Instrument** | The playable surface for the selected channel, plus its preset |
| **Piano Roll** | The note editor |
| **Mixer** | A strip per channel: pan, sends, fader, meter, mute/solo |
| **Effects** | Inserts for the selected channel, and the two shared send buses |

### Windows

Every panel is a window on a desk. Drag it by its title bar, resize it from any edge or
corner, and stack them however you work — the mixer next to the piano roll, or the
instrument on its own filling the screen.

| | |
|---|---|
| `—` | roll the window up into its title bar |
| `□` | maximise / restore (or double-click the title bar) |
| `×` | close — the taskbar brings it back |
| **taskbar** | click a name to open it, click again to raise it, again to hide it |
| **TILE** | lay every open window out in a grid |
| **RESET** | put everything back where it started |

The layout is saved as you change it, so the desk you set up is the one you come back to.

## Playing

**Drums** — a drawn kit you play by clicking the drums, or with the key printed on each
one. Strike a drum low, near its rim, for a harder hit. The snare's hoop is its own
sound: that's the rimshot. Hand percussion is racked to the right of the kit.

**Guitar** — 8 diatonic chords for the selected key. Click a chord (or press `1`–`8`) to
strum down, hold Shift for an up-stroke; the strings are offset in time like a real
strum. `A S D F G H` then pick individual strings of that chord. You can also click any
fret, or drag across the fretboard to rake the strings.

**Bass** — same fretboard; `A S D F G H J K L` play the scale, `W E T Y U` the sharps.

**Keys** — `A S D F G H J K L ;` are the white keys, `W E T Y U O P` the black ones,
`Z` / `X` shift octave.

## Phones and tablets

The studio is reachable from any device on your network, but it is built for a mouse and
it has not been ported to touch. Every control listens for mouse events, and while a
mobile browser fakes those for a simple tap, it does not fake them for a drag — it scrolls
the page instead.

So on a touchscreen: **tapping works** — pads, keys, chords, step buttons, the taskbar,
transport. **Dragging does not** — the knobs and faders, moving or resizing windows, the
tempo LCD, painting across the step grid, and moving or resizing notes in the piano roll.

That makes a phone usable for playing and for tapping in a pattern, and frustrating for
mixing or arranging. Making it genuinely touch-native means moving the interface from
mouse events to pointer events, which is a real port and has not been done.

## Making a song

- **Steps** — click the grid in the channel rack. Drag across it to paint.
- **Piano roll** — click to draw, drag the body to move, drag the right edge to resize,
  right-click to erase, Alt+drag to set velocity. Drum channels get a lane per pad.
- **Recording** — arm a channel with `●`, hit record, play through the count-in. With
  **Cycle** on, each pass overdubs, so you can build a part one sound at a time.
  Incoming notes snap to the toolbar's **Snap** setting.

Everything writes to the same note list, so a part you record shows up as lit steps in
the rack and as notes in the piano roll.

## Shortcuts

| | |
|---|---|
| `Space` | play / stop |
| `Shift`+`Space` | record |
| `Enter` | return to start |
| `Shift`+`L` | cycle on/off |
| `Shift`+`K` | metronome |
| `Tab` | next channel |
| `F5` … `F10` | playlist / rack / piano roll / instrument / mixer / effects |
| `Ctrl`+`S` | save |

Letter keys are deliberately left free for playing, which is why the transport
shortcuts take a modifier.

## Saving and exporting

The project auto-saves to browser storage and reopening offers to restore it.
**Export** writes a project file, **Import** reads one back. **Render WAV** re-renders
the whole arrangement offline (faster than real time, metronome excluded) and downloads
a 16-bit stereo WAV.

## How the sound is made

### The recorded kits

Five of the seven drum presets play actual recordings — **MuldjordKit**, a rock/metal kit
tracked by Lars Muldjord in 2009 with close mics, overheads and room mics, mixed to
stereo by FreePats and released under CC BY 4.0. Each drum holds three or four of the
recorded velocity layers, each with two alternate takes, so velocity selects the take
that was genuinely struck that hard and repeated hits are never clones.

**If you release music made with them, the licence requires the line
`Drum samples provided by DrumGizmo.org` in your credits.** Full details in
[`samples/rock/CREDITS.txt`](samples/rock/CREDITS.txt).

All five play the same room full of drums. That is not a shortcut — it is what a genre
kit *is*: one kit, and the choices an engineer makes around it.

| Kit | What makes it that |
|---|---|
| **Rock** | The kit as recorded. Light glue compression, a touch of presence, a small room |
| **Metal** | China instead of a crash, tighter toms, scooped 700 Hz, +5 dB of stick at 4.2 k, 6:1 with a 2 ms attack, almost no room — and a player who never touches a soft layer |
| **Punk** | Second crash, the alternate snare, everything hit flat out, thinned low end, overheads up, hard drive, more room |
| **Funk** | A light touch that lands on the *quiet* layers, fast 7:1 so ghost notes survive, hats well up |
| **Jazz** | The quiet end of the same kit: softest layers, ride-led, gentle 2:1, and the room left wide open |

Velocity is how a genre hits, not a volume knob — a metal kit biases every stroke toward
the hardest recorded layer, a jazz kit toward the softest. Side stick, cowbell, clap,
shaker and tambourine were not part of the session, so those five pads stay synthesised
in every kit.

### Everything else

The synthesised kits and the piano are built in JavaScript and rendered into a buffer
once, then cached. The synth drums are layered: a pitched body (partials with their own
pitch envelopes), a broadband contact transient, and — for cymbals — inharmonic
resonators driven by a few milliseconds of noise rather than by an impulse, because a
stick delivers a scrape to a plate, not a spike. The piano uses **modal synthesis**: a
bank of two-pole resonators struck by a short excitation pulse.

| Instrument | Model |
|---|---|
| Kick, snare, toms (synth) | a pitched body whose partials each drop in pitch as a struck head relaxes, a filtered contact transient, and a noise bed — the snare's wires answer late and buzz on after the head |
| Hats, cymbals, tambourine (synth) | inharmonic resonator banks driven by a short noise burst, under a filtered wash |
| Electro kit | classic drum-machine oscillator recipes — an 808 genuinely *is* a synthesiser |
| Guitar, bass | extended Karplus–Strong string with a fractional-delay loop, plus pick noise, run through a body EQ or an amp/cab chain with a `tanh` waveshaper |
| Piano | 18 stretched partials (string stiffness → inharmonicity), two detuned strings per partial for unison beating, struck by a felt-hammer pulse that widens toward the bass |
| Electric piano, bells | 2-operator FM |
| Organ | eight drawbars through a rotary-ish modulated delay |
| Pad, lead | detuned saws through an enveloped filter |

Three details do a lot of the work:

- **Round-robin variants.** The recorded kit alternates takes; the synth kits render
  2–4 different strikes, picked at random without immediate repeats, so a hi-hat line
  doesn't machine-gun.
- **Velocity changes tone, not just level.** Every hit and note passes through a
  velocity-dependent lowpass.
- **The kit sits in a room and across a stage.** Each synth drum is panned where it sits
  under the overheads, and a short convolution reverb in the drum chain puts them in one
  space — most of what makes a synthesised kit read as *a kit* rather than as separate
  noises. The recorded kit needs neither: its mics already captured both.

## Effects

Two kinds, because a mix has two kinds.

Every instrument has its own independent insert rack. Reach it from the **FX** button on
that channel — in the channel rack or on its mixer strip — or switch between instruments
with the channel tabs along the top of the Effects window. An FX button lights up when
that instrument has something switched on, so you can see what is being processed
without opening them one at a time.

**Inserts** live on one channel and change what that instrument *is*. Every channel has
the same three, always built and bypassed by a crossfade rather than by rewiring — a
live graph clicks when you rewire it, and a gain ramp does not.

| | |
|---|---|
| **Distortion** | Pre-gain into a `tanh` waveshaper, then a tone tilt. Drive, tone, and a wet/dry mix so you can park it parallel |
| **Equaliser** | Low shelf, sweepable mid bell, high shelf — ±18 dB |
| **Chorus** | Two delay lines driven by one LFO and its inversion, panned hard apart, so the two voices never detune the same way at the same moment |

**Sends** are shared buses every channel feeds, which is what makes a mix sound like one
place rather than six. **Reverb** has size, decay, a low cut and a return level; changing
its size rebuilds the impulse response, because that is the only honest way to change a
room's size. **Delay** follows the tempo — its time knob snaps to musical divisions from
1/16 to a bar — with feedback, a tone control on the repeats, and a return level.

Everything is plain data on the song, so it saves, loads and lands in the rendered WAV.

Two implementation notes that matter:

The string model is rendered in JavaScript rather than with a `DelayNode` feedback loop
because a Web Audio feedback loop adds a 128-sample block delay, which would put every
note noticeably out of tune. Measured tuning error is under ~4 cents across the range.

A two-pole resonator's impulse response scales as `1/sin(ω)`, which buries every partial
above the first. The piano sets `ampNorm` to cancel that, so the gains written in its
spec are the gains you actually hear; the drums are voiced against the raw response.

Long cymbals and low piano notes render at half sample rate — they have no content near
Nyquist, and it keeps a crash from blocking the main thread for a sixth of a second.
Instrument buffers are warmed in the background on load; the rack header shows progress.

## Files

```
index.html
css/style.css
js/audio.js        audio context, mixer/bus graph, caches, WAV encoder
js/instruments.js  modal renderer + all synthesis
js/project.js      song model, per-channel runtime, save/load, offline render
js/transport.js    clock, look-ahead scheduler, live note routing
js/widgets.js      rotary knobs and faders
js/surfaces.js     playable instrument UIs
js/pianoroll.js    note editor
js/mixer.js        mixer strips
js/fx.js           the effects window: inserts and send buses
js/windows.js      the floating window manager
js/ui.js           toolbar, channel rack, playlist
js/main.js         boot and keyboard routing
```

```
samples/rock/      the recorded kit (CC BY 4.0 — see its CREDITS.txt)
start.cmd          serves the folder so the recorded kits can load (Windows)
start.sh           the same, for macOS and Linux
```

No dependencies and no bundler — the scripts are plain globals. The only reason the page
wants a server at all is that browsers will not read the sample files from a `file://`
page.

There is no test suite. If you change anything that touches the song model, the check
that matters is a round trip: make a song that uses the thing you changed, **Export**,
reload the page, **Import**, and confirm it comes back identical — tempo, snap, swing,
master, per-channel sends and inserts, and every note. Most of what can quietly break in
a project like this breaks there.

## Licence

The software — `index.html`, `css/`, `js/` and the launch scripts — is
[MIT licensed](LICENSE).

The recordings in `samples/` are **not** ours to relicense. They are MuldjordKit by Lars
Muldjord, in the FreePats stereo assembly, under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), and they stay under it here.
That permits use, redistribution and modification, commercially included, as long as the
attribution travels with them.

**If you release music made with the recorded kit, the licence requires the line
`Drum samples provided by DrumGizmo.org` in your credits.** Provenance and the list of
changes made: [`samples/rock/CREDITS.txt`](samples/rock/CREDITS.txt).
