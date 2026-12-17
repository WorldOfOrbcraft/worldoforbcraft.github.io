// Navigation of the Earth canvas: Orbcraft's globe navigation (`@dajiaohuang/orbcraft/view/navigation`) under the
// names this site has used. Pointer, touch and wheel gestures turn the camera of an EarthView and cast Orbcraft's
// planet forces; the page keeps the view object, calls `step(dt)` once per frame and redraws when `changed()` fires.
// `cancel()` abandons a force stroke being drawn (the host calls it when its tool key is released).
import {createGlobeNavigation, projectionFor as globeProjection} from '@dajiaohuang/orbcraft/view/navigation'
import type {GlobeNavigation, GlobeNavigationHooks, GlobeNavigationTool} from '@dajiaohuang/orbcraft/view/navigation'
import type {GeoProjection} from 'd3-geo'
import type {EarthView} from './earth'

export {anchorCamera, POLE_LIMIT, screenPoint, unprojectPoint, ZOOM_MAX, ZOOM_MIN} from '@dajiaohuang/orbcraft/view/navigation'
export type {ForceGestureEvent, PlanetForceKind} from '@dajiaohuang/orbcraft/view/navigation'
// The allocation-free inverse of the three maps that unprojectPoint uses, for CPU rasters (canvasEarth.ts).
export {createGlobeInverse, globeScale} from '@dajiaohuang/orbcraft/view/navigation'
export type {GlobeInverse} from '@dajiaohuang/orbcraft/view/navigation'
export type NavigationTool = GlobeNavigationTool
export type NavigationHooks = GlobeNavigationHooks<EarthView>
export type Navigation = GlobeNavigation

/** The d3 projection of the Earth canvas for this view: the one the renderer's shader inverts. */
export const projectionFor = (view: EarthView): GeoProjection => globeProjection(view)

export function createNavigation(canvas: HTMLCanvasElement, hooks: NavigationHooks): Navigation {
  return createGlobeNavigation(canvas, hooks)
}
