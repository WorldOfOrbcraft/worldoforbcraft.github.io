import type {Earth, EarthProjection} from './earth'

/** Keep a map under the vector and pointer layers while the driver is compiling.
 * An HTML canvas cannot change context type. Only the one currently in use is
 * attached to the page. Reserve the original canvas for WebGL and recovery. */
export function earthDisplay(world: HTMLCanvasElement, gpu: Earth | undefined,
  software: (canvas: HTMLCanvasElement) => Earth | undefined) {
  let current = world
  let bitmap: HTMLCanvasElement | undefined, cpu: Earth | undefined
  let disposed = false
  function show(canvas: HTMLCanvasElement) {
    if (canvas === current) return
    if (canvas.width !== current.width) canvas.width = current.width
    if (canvas.height !== current.height) canvas.height = current.height
    current.replaceWith(canvas)
    current = canvas
  }
  function dropPreview() {
    cpu?.dispose()
    cpu = undefined
    bitmap = undefined
  }
  return {
    get canvas() {return current},
    get webgl() {return !!gpu && current === world},
    select(projection: EarthProjection, lost = false, capture = false): Earth | undefined {
      if (disposed) return
      if (!lost && gpu) {
        if (capture) gpu.finishPrograms?.(projection)
        if ((gpu.programStatus?.(projection) ?? 'ready') === 'ready') {
          show(world)
          dropPreview()
          return gpu
        }
      }
      if (!cpu) {
        bitmap = world.cloneNode(false) as HTMLCanvasElement
        cpu = software(bitmap)
        if (!cpu) return
      }
      show(bitmap!)
      return cpu
    },
    dispose() {
      if (disposed) return
      disposed = true
      dropPreview()
      gpu?.dispose()
    },
  }
}
