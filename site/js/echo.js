// How Reverb works, in the first screen: each line is heard in the earbuds and said to the camera a moment later.

const BARS = 58;
/** What the person takes to say what they hear, and the silence after each line, in milliseconds. */
const LATE = 1100;
const REST = 1500;

/**
 * @param {object} options
 * @param {boolean} options.calm it waits, with the first line complete, until somebody plays it
 * @param {(held: boolean) => void} options.onHold called when somebody pauses or plays it
 */
export function startEcho({ calm, onHold }) {
  const scene = document.getElementById('echo');
  const button = document.getElementById('hold');
  const lines = [...document.querySelectorAll('#tape li')].map((el) => el.textContent);
  const voices = [...scene.querySelectorAll('.voice')].map((el) => ({
    line: el.querySelector('.line'),
    wave: el.querySelector('.wave'),
  }));
  let index = 0;
  let spent = calm ? Infinity : 0;
  let held = calm;
  let visible = false;
  let before = 0;
  let turn = 0;

  const lasts = () => 700 + lines[index].length * 62;

  function setLine() {
    for (const { line, wave } of voices) {
      line.replaceChildren(...lines[index].split(' ').flatMap((word) => [element('span', word), ' ']));
      const [dim, lit] = [element('div'), element('div')];
      dim.append(...bars(index + 1));
      lit.append(...bars(index + 1));
      lit.className = 'lit';
      wave.replaceChildren(dim, lit);
    }
    light();
  }

  function light() {
    voices.forEach(({ line, wave }, i) => {
      const part = Math.max(0, Math.min(1, (spent - i * LATE) / lasts()));
      wave.style.setProperty('--p', `${part * 100}%`);
      const words = [...line.children];
      words.forEach((word, k) => word.classList.toggle('on', part > k / words.length));
    });
  }

  function tick(now) {
    spent += Math.min(100, now - before);
    before = now;
    if (spent > lasts() + LATE + REST) {
      spent = 0;
      index = (index + 1) % lines.length;
      setLine();
    } else light();
    turn = requestAnimationFrame(tick);
  }

  /** It only spends the battery when it can be seen. */
  function run() {
    cancelAnimationFrame(turn);
    before = performance.now();
    if (!held && visible) turn = requestAnimationFrame(tick);
  }

  function hold(on) {
    held = on;
    button.classList.toggle('held', held);
    button.setAttribute('aria-label', held ? button.dataset.play : button.dataset.pause);
    run();
  }

  button.addEventListener('click', () => {
    hold(!held);
    onHold(held);
  });
  new IntersectionObserver((entries) => {
    visible = entries.at(-1).isIntersecting;
    run();
  }).observe(scene);
  setLine();
  hold(held);
}

function element(tag, text = '') {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}

/** The shape of speech: a bump for each syllable or so, always the same for the same line. */
function bars(seed) {
  let x = seed * 7919 + 13;
  return Array.from({ length: BARS }, (_, i) => {
    x = (x * 16807) % 2147483647;
    const ends = Math.min(1, (i + 1) / 4, (BARS - i) / 5);
    const syllable = Math.abs(Math.sin(i * 0.41 + seed)) * 0.7 + 0.3;
    const bar = element('i');
    bar.style.height = `${Math.max(9, 100 * ends * syllable * (0.4 + (0.6 * x) / 2147483647))}%`;
    return bar;
  });
}
