// Starts what moves in the website. Without it the page can still be read whole: all the words are in the HTML.

import { startEcho } from './echo.js';
import { startPage } from './page.js';
import { startPrompter } from './prompter.js';
import { startWater } from './water.js';

/** The person asked their device for less movement: nothing starts by itself. */
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

document.documentElement.classList.add('js');
startPage();
startPrompter({ calm });
const water = startWater({ calm });
startEcho({ calm, onHold: water.hold });
