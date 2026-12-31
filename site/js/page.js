// The page itself: the menu, what appears when it is reached, the steps, and the language.

const root = document.documentElement;
const all = (query) => [...document.querySelectorAll(query)];

export function startPage() {
  startMenu();
  startReveal();
  startSteps();
  startDock();
  keepPlace();
}

function startMenu() {
  const menu = document.getElementById('menu');
  const key = document.getElementById('menu-key');
  const isOpen = () => root.classList.contains('menu-open');
  const open = (on) => {
    root.classList.toggle('menu-open', on);
    key.setAttribute('aria-expanded', String(on));
  };
  key.addEventListener('click', () => open(!isOpen()));
  menu.addEventListener('click', () => open(false));
  addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !isOpen()) return;
    open(false);
    key.focus();
  });
  // The bar at the top gets a background once there is something to pass under it.
  new IntersectionObserver(([entry]) => root.classList.toggle('scrolled', !entry.isIntersecting), {
    rootMargin: '-40px 0px 0px',
  }).observe(document.querySelector('.hero .eyebrow'));
}

function startReveal() {
  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        target.classList.add('seen');
        observer.unobserve(target);
      }
    },
    { rootMargin: '0px 0px -8%' },
  );
  for (const el of all('[data-reveal]')) observer.observe(el);
}

/** On a wide window one phone stays beside the steps, with the screen of the one that is being read. */
function startSteps() {
  const steps = all('[data-step]');
  const pictures = all('.device [data-file]');
  const show = (name) => {
    for (const el of steps) el.classList.toggle('now', el.dataset.step === name);
    for (const el of pictures) el.classList.toggle('now', el.dataset.file === name);
  };
  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) if (isIntersecting) show(target.dataset.step);
    },
    { rootMargin: '-50% 0px -50% 0px' },
  );
  for (const el of steps) observer.observe(el);
  show(steps[0].dataset.step);
}

/** On a phone the button to open Reverb stays at hand while the ones of the page are out of sight. */
function startDock() {
  const dock = document.getElementById('dock');
  const near = new Set();
  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) near[isIntersecting ? 'add' : 'delete'](target);
    dock.classList.toggle('up', near.size === 0);
  });
  for (const el of all('.hero, .last')) observer.observe(el);
}

/** The other language opens at the part of the page that is being read. */
function keepPlace() {
  const sections = all('main section');
  for (const link of all('.lang a')) {
    link.addEventListener('click', () => {
      const here = sections.findLast((section) => section.getBoundingClientRect().top < innerHeight / 2);
      link.hash = here && here !== sections[0] ? here.id : '';
    });
  }
}
