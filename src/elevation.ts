import {fetchVerified} from '@dajiaohuang/orbcraft/data/verified'
import {decodeInt16Grid} from '@dajiaohuang/orbcraft/terrain/grid'

// The small, area-averaged grid feeds the quick preview, CPU renderer and forces.
// All point readings, close-ups and ocean access come from the shared hydro reader.
export async function loadOverview(signal: AbortSignal) {
  const bytes = 1024 * 512 * 2
  const grid = await fetchVerified({
    url: 'assets/elevation/overview.i16', bytes,
    sha256: 'bc21d3ba39b9bc04dfd41988637b839d11d373aa922f55d3a08f904efabe3677',
  }, {signal, maximumBytes: bytes, timeoutMs: 15_000})
  signal.throwIfAborted()
  return decodeInt16Grid(grid, 1024, 512)
}
