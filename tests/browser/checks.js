// What every page has to meet, whatever it shows: nothing for axe to find, room for a finger, and nothing cut off.
// Each check gives a list of what is wrong, in words, so that a failing test says where to look.

import axe from 'axe-core';

/**
 * Waits for what comes in or changes to stop: a colour half way through is not the one that people read. The drawing
 * of the countdown lasts as long as the countdown, and is not waited for.
 */
const settle = (page) =>
  page.evaluate(async () => {
    const short = document.getAnimations().filter((each) => each.effect.getComputedTiming().endTime < 1000);
    await Promise.all(short.map((each) => each.finished.catch(() => {})));
  });

/** What axe finds, of any gravity. */
export async function axeFaults(page) {
  await settle(page);
  // Not as a script of the page: the security policy would block it.
  if (!(await page.evaluate(() => 'axe' in window))) await page.evaluate(axe.source);
  return page.evaluate(async () => {
    const { violations } = await window.axe.run(document, { resultTypes: ['violations'] });
    // The language switch shows EN and is read "English", as the design asks.
    const asDesigned = (id, html) => id === 'label-content-name-mismatch' && />(EN|ES)<\/button>$/.test(html);
    return violations.flatMap(({ id, impact, nodes }) =>
      nodes.filter(({ html }) => !asDesigned(id, html)).map(({ html }) => `${id} (${impact}): ${html.slice(0, 160)}`),
    );
  });
}

/** What can be pressed and is under 44 px, either way. */
export async function smallControls(page) {
  await settle(page);
  return page.evaluate(() => {
    /** The size of what a finger can press: the link of a row covers the whole row with its `::after`. */
    const sizeOf = (control) => {
      const { width, height } = control.getBoundingClientRect();
      const cover = getComputedStyle(control, '::after');
      if (cover.content === 'none' || cover.position !== 'absolute') return [width, height];
      return [Math.max(width, parseFloat(cover.width)), Math.max(height, parseFloat(cover.height))];
    };
    return [...document.querySelectorAll('button, a[href], select, input, textarea')]
      .filter((each) => each.checkVisibility({ visibilityProperty: true }) && !each.closest('[inert]'))
      .map((each) => [sizeOf(each), each.outerHTML.slice(0, 160)])
      // Some sizes are a fraction, and can miss by a hair.
      .filter(([[width, height]]) => width < 43.9 || height < 43.9)
      .map(([[width, height], html]) => `${width.toFixed(1)} x ${height.toFixed(1)}: ${html}`);
  });
}

/**
 * Text that nobody can read whole: past the side of the window, wider than its button, or hidden by the edge of what
 * holds it. Not the text of the prompter, which passes by, nor names and excerpts that are cut on purpose.
 */
export async function cutOff(page) {
  await settle(page);
  return page.evaluate(() => {
    const found = [];
    if (document.documentElement.scrollWidth > innerWidth) {
      found.push(`the page is ${document.documentElement.scrollWidth} px wide in a window of ${innerWidth}`);
    }
    const hides = (overflow) => overflow === 'hidden' || overflow === 'clip';
    const scrolls = (overflow) => overflow === 'auto' || overflow === 'scroll';
    const isShortened = (style) => style.textOverflow === 'ellipsis' || style.webkitLineClamp !== 'none';

    /** Why this text can not be read whole, or null. */
    function problem(text) {
      const range = document.createRange();
      range.selectNodeContents(text);
      const { left, right, top, bottom } = range.getBoundingClientRect();
      const wider = (edge) => left < edge.left - 1 || right > edge.right + 1;
      const taller = (edge) => top < edge.top - 1 || bottom > edge.bottom + 1;
      let [across, down] = [true, true]; // what is inside something that scrolls can be reached
      for (let box = text.parentElement; box !== document.body; box = box.parentElement) {
        const style = getComputedStyle(box);
        const edge = box.getBoundingClientRect();
        if (isShortened(style) || edge.width <= 1) return null; // or it is only for screen readers
        if (box.matches('button, a') && wider(edge)) return 'wider than its button';
        if (across && hides(style.overflowX) && wider(edge)) return 'cut at the side';
        if (down && hides(style.overflowY) && taller(edge)) return 'cut above or below';
        across &&= !scrolls(style.overflowX);
        down &&= !scrolls(style.overflowY);
      }
      return across && wider({ left: 0, right: innerWidth }) ? 'past the side of the window' : null;
    }

    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const { currentNode: text } = texts;
      const parent = text.parentElement;
      if (text.data.trim() === '' || !parent.checkVisibility({ visibilityProperty: true })) continue;
      if (parent.closest('.copy, .excerpt, .skip, script, option, textarea')) continue;
      const why = problem(text);
      if (why) found.push(`${why}: ${text.data.trim().slice(0, 60)}`);
    }
    return found;
  });
}
