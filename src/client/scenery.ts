/**
 * In plain 2D Auto can give the browser the small opaque scenery canvas directly.
 * The game canvas stays at native resolution for the players, HUD and input. This
 * avoids filtering a screen-sized copy on the main thread on every slow frame.
 */
export function createSceneryLayer() {
  let active: { game: HTMLCanvasElement; base: HTMLCanvasElement; previous: string; w: number; h: number } | null = null;

  function detach(game?: HTMLCanvasElement) {
    // A small replay can be drawn on its own canvas while the match is still visible.
    if (!active || (game && game !== active.game)) return;
    active.base.remove();
    active.game.style.willChange = active.previous;
    active = null;
  }

  function attach(game: HTMLCanvasElement, base: HTMLCanvasElement, w: number, h: number): boolean {
    if (game.id !== 'game' || !game.isConnected) return false;
    if (!active || active.game !== game || active.base !== base) {
      detach();
      active = { game, base, previous: game.style.willChange, w: 0, h: 0 };
      base.id = 'scenery';
      base.setAttribute('aria-hidden', 'true');
      base.style.cssText = 'position:fixed;inset:0;display:block;pointer-events:none;will-change:transform';
      game.style.willChange = 'transform';
      game.before(base);
    }
    // The camera uses the visible CSS box, which can be shorter than 100vh on mobile.
    if (w !== active.w) { base.style.width = w + 'px'; active.w = w; }
    if (h !== active.h) { base.style.height = h + 'px'; active.h = h; }
    return true;
  }
  return { attach, detach };
}
