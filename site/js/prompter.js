// A small teleprompter that works, to try it before opening the app.

/** Where the line that is being read is, from the top: the same as the arrow in the style sheet. */
const READ_AT = 0.4;

/**
 * @param {object} options
 * @param {boolean} options.calm it doesn't start by itself
 */
export function startPrompter({ calm }) {
  const [stage, text, play, mirror, speed, size, width] = ['stage', 'text', 'play', 'mirror', 'speed', 'size', 'width'].map(
    (id) => document.getElementById(id),
  );
  let y = 0;
  let runs = false;
  let visible = false;
  let before = 0;
  let turn = 0;

  function place() {
    text.style.transform = `translateY(${stage.clientHeight * READ_AT - y - size.value * 0.45}px)`;
  }

  function step(now) {
    y += (Math.min(100, now - before) / 1000) * speed.value * (size.value / 40);
    before = now;
    if (y > text.offsetHeight) y = 0;
    place();
    turn = requestAnimationFrame(step);
  }

  /** Nobody can read it when it is out of sight: it waits where it was. */
  function move() {
    cancelAnimationFrame(turn);
    before = performance.now();
    if (runs && visible) turn = requestAnimationFrame(step);
  }

  function run(on) {
    runs = on;
    play.textContent = runs ? play.dataset.pause : play.dataset.play;
    move();
  }

  /** What changes the lines keeps the place in the text. */
  function shape() {
    const part = text.offsetHeight ? y / text.offsetHeight : 0;
    text.style.fontSize = `${size.value}px`;
    text.style.width = `${width.value}%`;
    y = part * text.offsetHeight;
    place();
  }

  play.addEventListener('click', () => run(!runs));
  size.addEventListener('input', shape);
  width.addEventListener('input', shape);
  mirror.addEventListener('click', () => {
    mirror.setAttribute('aria-pressed', String(stage.classList.toggle('mirrored')));
  });
  // Not on `resize`: a phone hides its address bar while scrolling, and that changes nothing here.
  new ResizeObserver(shape).observe(stage);
  document.fonts.ready.then(shape);

  new IntersectionObserver((entries) => {
    visible = entries.at(-1).isIntersecting;
    move();
  }).observe(stage);
  if (!calm) {
    const first = new IntersectionObserver(
      (entries) => {
        if (!entries.at(-1).isIntersecting) return;
        first.disconnect();
        if (!runs) run(true);
      },
      { threshold: 0.6 },
    );
    first.observe(stage);
  }

  if (innerWidth < 640) size.value = 32;
  shape();
}
