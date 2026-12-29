/** Finger swipe with a sliding page, like the ebook reader's page layout. */
export function swipePages(
  target: HTMLElement,
  page: HTMLElement,
  turn: (dir: 1 | -1) => Promise<unknown> | null,
) {
  let start: { x: number; y: number; t: number } | null = null;
  let dx = 0;
  let busy = false;

  const move = (to: string, animate: boolean) => {
    page.style.transition = animate ? "transform 0.18s ease-out" : "none";
    page.style.transform = to;
  };
  const wait = () => new Promise((done) => window.setTimeout(done, 190));

  const release = async () => {
    const from = start;
    start = null;
    if (!from || !dx) return;
    const travelled = dx;
    dx = 0;
    const dir = travelled < 0 ? 1 : -1;
    const fast = Math.abs(travelled) / Math.max(1, Date.now() - from.t) > 0.5;
    if (Math.abs(travelled) < 60 && !(fast && Math.abs(travelled) > 20))
      return move("", true);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      move("", false);
      return void turn(dir);
    }
    busy = true;
    move(`translateX(${-dir * 100}%)`, true);
    await wait();
    const turning = turn(dir);
    if (!turning) {
      // First or last page: spring back.
      move("", true);
    } else {
      move(`translateX(${dir * 100}%)`, false);
      await turning.catch(() => undefined);
      page.getBoundingClientRect();
      move("", true);
    }
    busy = false;
  };

  // Screen coordinates stay true inside the scaled page frame.
  target.style.touchAction = "pan-y pinch-zoom";
  target.addEventListener("touchstart", (event) => {
    const touch = event.touches[0];
    dx = 0;
    start =
      !busy && event.touches.length === 1
        ? { x: touch.screenX, y: touch.screenY, t: Date.now() }
        : null;
  });
  target.addEventListener("touchmove", (event) => {
    if (!start) return;
    if (event.touches.length !== 1) {
      start = null;
      return move("", true);
    }
    const x = event.touches[0].screenX - start.x;
    const y = event.touches[0].screenY - start.y;
    if (!dx && (Math.abs(x) < 10 || Math.abs(x) < Math.abs(y))) return;
    dx = x;
    move(`translateX(${x}px)`, false);
  });
  target.addEventListener("touchend", () => void release());
  target.addEventListener("touchcancel", () => {
    start = null;
    dx = 0;
    move("", true);
  });
}
