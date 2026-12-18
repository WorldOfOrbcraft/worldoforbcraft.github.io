# Gesture history: late terrain and undo

`earthHistory` in `src/disturbances.ts` gives both `src/force-worker.ts` and the local fallback exactly the same
Orbcraft `createForceHistory` solver. The renderer can display a complete field while the next step is in flight.
The first gesture starts one worker. Clearing the field terminates it, discards obsolete replies and releases the
surface textures. Hosts without workers use the local solver. A worker failure replays the same edit batches and
time steps on the main thread when the bounded recovery journal still covers the session.

The provisional grid has 384 × 192 cells. The measured one has 512 × 256, reduced from the ETOPO overview.
When ETOPO is already available, `initialBed` skips the provisional grid. Both live motion and history use
`field.changing` including cloud transport, with a 1 cm threshold on the shoaled water signal.
The `disturbances()` facade exposes synchronous operations for direct tests and still captures.


## Behaviour

- The same gestures and frames give the same field on a busy machine and an idle one. The wall clock only spreads
  replay work over frames. The earlier site version compared `stepMs × steps left` with 6 s. On a loaded machine, a
  deep undo then fell back to re-applying every remaining gesture at time 0. That fallback is gone.
- Late ETOPO (`base`): the recorded steps are re-integrated on the measured field a little per frame while the
  provisional field keeps moving, then swapped in.
- Undo: a stroke-start snapshot (the last 2 strokes, about 26.5 MB each) restores at once. A deeper undo replays
  from the start while the shown field is held still. The animation clock keeps running from the undone moment.
- Limits (`capacity` 2^18 steps; optional `maxUndoReplaySteps`, `maxRebaseReplaySteps`) refuse instead of
  restarting, and `history()` reports `overflow`, `bedPending`, `refused` and `lastRefusal`.

## Measured (real ETOPO overview, default settings, `.local/disturbance-history/etopo.ts`)

Bun ran on the shared workstation. The session had a tsunami off Honshu at frame 0, an Atlantic storm at 60, two
Pacific impacts at 120 and heat at 180, with the bed arriving at 150. It ran to frame 420 at 1/60 s per frame. Then
came three undos and 60 more frames. The same operations ran on the real clock, on a clock reporting 8 × the elapsed
time (a busy machine: the step estimate reached 165 ms, which would have triggered the old 6 s fallback), and on a
clock that never advances (every replay finished inside the call).

| Check | Result |
| --- | --- |
| Late bed against a run with the bed from the start | identical on all three clocks |
| After 3 undos (2 from snapshots, the storm by replay) + 60 frames | identical on all three clocks and to an independent tsunami-only reference |
| Restarts / refusals | 0 / 0 |
| Old fallback on the same case (`restart()`) | relative RMS wave error 1.44, tsunami 1 s old instead of 2 s |
| `base` blocked | 5.4 to 8.5 ms (field creation) |
| Late-bed catch-up frames, real clock | median 22.6 ms, p95 64.6 ms, max 89.5 ms; pending for 150 frames |
| Snapshot undo | 1.4 to 2.2 ms |
| Undo that starts a replay | 4.3 to 8.1 ms blocked; then 12.4 ms median per frame for 30 frames (real clock), 9 ms for 60 frames (busy clock) |
| History memory (Orbcraft bench, same grid) | 82 MB live, 165 MB during a late-bed replay with full snapshots, 84 MB after |

The never-advancing clock is a correctness probe, not a latency figure. It finishes each catch-up inside one call,
up to 1.26 s.

## Limits

- See Orbcraft `docs/force-history.md`. While an undo replays, the shown field still shows the undone stroke, held
  still. Late-bed catch-up costs one provisional step plus at least two replay steps per frame.
- Steps the provisional field skipped while at rest, before ETOPO arrived, are not replayed.
- Without enough snapshots, a deep undo replays from time 0. The net replay rate is at least one step per frame.
