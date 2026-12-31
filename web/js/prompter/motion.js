// The sums behind the moving text. No browser objects here: Node tests import it.

/** Pixels per second for each unit of speed. */
export const PX_PER_SPEED = 2;
/** Height of a line, in sizes of the text. */
export const LINE_HEIGHT = 1.4;
/** How far down the line being read is, as a share of the height. */
export const MARKER = 0.38;
/** What a press of a button that moves the text by hand moves, and how fast. */
export const PUSH_LINES = 3;
export const PUSH_LINES_PER_SECOND = 8;

/** How many lines a press moves in this time: all of it while the button is held, and then only what is left. */
export function pushedLines({ lines, held }, seconds) {
  const most = PUSH_LINES_PER_SECOND * seconds;
  return held ? most : Math.min(lines, most);
}

/** Smallest margins beside the text: the marker needs its room at the left. */
const MARGIN = { share: 0.05, left: 28, right: 18 };

export function secondsFor(px, speed) {
  return px / (speed * PX_PER_SPEED);
}

/** The next multiple of `step` in a direction, 1 or -1, within the limits. */
export function step(value, direction, { min, max, step: size }) {
  const steps = direction > 0 ? Math.floor(value / size) + 1 : Math.ceil(value / size) - 1;
  return Math.min(max, Math.max(min, steps * size));
}

/** The room there is for the text. */
function room(stageWidth) {
  const left = Math.max(stageWidth * MARGIN.share, MARGIN.left);
  const right = Math.max(stageWidth * MARGIN.share, MARGIN.right);
  return { left, width: stageWidth - left - right };
}

/** Where the text goes, in px, when it takes `widthPercent` of the room between the margins. */
export function column(stageWidth, widthPercent) {
  const all = room(stageWidth);
  const width = (all.width * widthPercent) / 100;
  return { left: all.left + (all.width - width) / 2, width };
}

/** The whole percentage that puts an edge of the column at `x`. Both edges move, so either one will do. */
export function widthFromPointer(x, stageWidth, mirrored) {
  const all = room(stageWidth);
  const middle = all.left + all.width / 2;
  const half = Math.abs(x - (mirrored ? stageWidth - middle : middle));
  return Math.round(((half * 2) / all.width) * 100);
}
