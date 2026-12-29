import { fieldOf, paintWaterTile, TILE_PX, type WaterPrep } from './themes/harborwater.ts';

export type TileRequest = { key: string; tx: number; ty: number; init?: WaterPrep };
export type TileReply = { key: string; image: ImageBitmap | false; field?: Uint8Array };

const worker = self as unknown as {
  onmessage: (event: MessageEvent<TileRequest>) => void;
  postMessage(value: TileReply, transfer: Transferable[]): void;
  document?: unknown;
};
// fieldOf rasterizes the hull mask with a scratch 2D canvas.
worker.document ??= { createElement: () => new OffscreenCanvas(1, 1) };

let prep: WaterPrep;
const canvas = new OffscreenCanvas(TILE_PX, TILE_PX);
const g = canvas.getContext('2d')!;
const pixels = g.createImageData(TILE_PX, TILE_PX);
worker.onmessage = ({ data: { key, tx, ty, init } }) => {
  if (init) prep = init;
  // Keep the distance field for later tiles and give the page one copy for wavelets and reflections.
  const field = init ? fieldOf(prep).slice() : undefined;
  pixels.data.fill(0);
  const wet = paintWaterTile(prep, tx, ty, pixels.data);
  if (wet) g.putImageData(pixels, 0, 0);
  if (g.isContextLost?.()) throw new Error('water canvas lost');
  const image = wet && canvas.transferToImageBitmap();
  const transfer: Transferable[] = image ? [image] : [];
  if (field) transfer.push(field.buffer);
  worker.postMessage({ key, field, image }, transfer);
};
