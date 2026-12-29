/**
 * The vehicle baker, run in a worker (public/vehicles.js) so a big plane never stalls a frame: it builds the model for a
 * kind, livery and variant, renders it (vehiclemesh.ts) and posts the pixels back.
 */
import { bakeRaw, toCanvas, type Baked } from './vehiclemesh.ts';
import { modelOf, type VehicleKind } from './vehiclemodels.ts';

export type BakeJob = { id: number; kind: VehicleKind; livery: string; variant: string; number: string; rot: number; scale: number; res: number; ss: number; preview?: boolean; bitmap?: boolean };
export type BakeResult = { id: number } & (
  | { error: string }
  | ReturnType<typeof bakeRaw>
  | (Pick<Baked, 'ox' | 'oy' | 'res' | 'ms'> & { bitmap: ImageBitmap; blob?: Blob })
);

const scope = self as unknown as { fonts?: FontFaceSet; location: Location; onmessage: ((e: MessageEvent<BakeJob>) => void) | null; postMessage: (m: BakeResult, t?: Transferable[]) => void };
// The stencils on the airframes are set in the game's own condensed face.
const font = (async () => {
  try {
    const f = new FontFace('Barlow Condensed', `url(${new URL('fonts/barlow-condensed-latin-700-normal.woff2', scope.location.href)})`, { weight: '700' });
    await f.load();
    scope.fonts?.add(f);
  } catch { /* the fallback face will do */ }
})();

scope.onmessage = async (e) => {
  const j = e.data;
  try {
    await font;
    const r = bakeRaw(modelOf(j.kind, j.livery, j.variant, j.number), { rot: j.rot, scale: j.scale, res: j.res, ss: j.ss });
    // A page running an older bundle still expects pixels. On a capable browser, make the
    // sprite and its persistent-cache PNG here so neither blocks the next animation callback.
    if (j.bitmap && typeof OffscreenCanvas !== 'undefined' && typeof OffscreenCanvas.prototype.transferToImageBitmap === 'function') {
      let bitmap: ImageBitmap | undefined;
      try {
        const canvas = toCanvas(r).canvas as OffscreenCanvas;
        const blob = !j.preview && typeof canvas.convertToBlob === 'function' ? await canvas.convertToBlob().catch(() => undefined) : undefined;
        bitmap = canvas.transferToImageBitmap();
        scope.postMessage({ id: j.id, bitmap, blob, ox: r.ox, oy: r.oy, res: r.res, ms: r.ms }, [bitmap]);
        return;
      } catch { bitmap?.close(); } // The original pixels can still be transferred.
    }
    scope.postMessage({ id: j.id, ...r }, [r.px.buffer]);
  } catch (err) {
    // The page bakes this one itself.
    scope.postMessage({ id: j.id, error: String((err as Error)?.stack ?? err) });
  }
};
