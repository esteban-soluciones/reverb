# Instructions for AI agents

Someone gave you this repository. Most likely they want one of these three things. If you can't tell which, ask them;
if they only said "install it", it is the first.

1. [Install Reverb for them](#1-install-reverb-for-a-person): nothing to download or build.
2. [Put up their own copy](#2-put-up-their-own-copy), at an address of theirs.
3. [Change the code](#3-change-the-code).

Reverb is a prompter for people who talk to a camera. It is a static web app: no server, no account, no build step, no
API keys, no environment variables. Talk to the person in their language and in plain words; many are not programmers.
Run the commands yourself when you can.

## 1. Install Reverb for a person

The app is already published. Installing it is opening one address in the browser of the device where they want it:

**<https://esteban-soluciones.github.io/reverb/app/>**

Don't clone anything, install Node or start a server for this. Ask which device they will use, and guide them:

| Device | What the person does |
| --- | --- |
| Android, in Chrome | Open the address. Menu ⋮ > **Add to Home screen** or **Install app** |
| Windows, Mac or Linux, in Chrome or Edge | Open the address. Press the install icon at the right end of the address bar |
| iPhone or iPad, in Safari | Open the address. **Share** > **Add to Home Screen** |

The app also has the button, in **Settings > The app > Install Reverb**.

Tell them these, which cause problems if nobody says them:

- Scripts and recordings are kept only in that browser, on that device. Clearing the browser's data deletes them.
  **Settings > Your data > Save a backup** makes a file that restores them anywhere.
- On an iPhone, the installed app starts empty, apart from what was made in Safari. Install it first, then write.
- **In your ear** needs earbuds, the permission for the microphone, and another device as the camera.
- It has been tried on Chrome, on a computer and on an Android phone. On iPhone, Safari, Firefox and Edge it has not.

It is done when it opens from its own icon, and opens again with the network off.

To only try it on a computer from the code, without the internet: Node 24 or later, `npm start`, and open
<http://127.0.0.1:8080/reverb/>. That address works only on that computer: a phone can't open it.

## 2. Put up their own copy

With a GitHub account, it is free on GitHub Pages. **This makes a public repository in their account: tell them, and
wait for their yes.** Agree on the name first: the address has it, and people's scripts and recordings belong to the
address. If it changes later, they don't follow.

You need `git` and the [GitHub CLI](https://cli.github.com). If `gh auth status` fails, ask the person to run
`gh auth login` themselves; never ask for their password or a token.

```sh
git clone https://github.com/esteban-soluciones/reverb.git my-reverb
cd my-reverb
gh repo create my-reverb --public --source=. --remote=mine --push
gh api --method POST repos/LOGIN/my-reverb/pages -f build_type=workflow
gh workflow run pages.yml --repo LOGIN/my-reverb
```

`LOGIN` is the user name of the person in GitHub, here and below: `gh api user --jq .login` tells it. The push starts a
first run of **Pages** that fails if Pages was not on yet. The one that counts is the one that the last command starts:

```sh
gh run list --workflow=pages.yml --repo LOGIN/my-reverb --limit 2
```

When it ends well, check both addresses before saying that it is done. Each has to answer 200:

```sh
curl -sI https://LOGIN.github.io/my-reverb/ | head -1
curl -sI https://LOGIN.github.io/my-reverb/app/ | head -1
```

Without GitHub: `npm run pages -- _site https://the.address/of/the/copy` leaves in `_site/` all that has to be uploaded
to any service that hosts static files over HTTPS. For the app alone, upload the folder `web/`, exactly as it is.

What to change, so that the copy is theirs:

- The address of the code: `repository` in `package.json`, `SOURCE` in `web/js/views/about.js`, and the link at the foot
  of `site/index.html` and `site/es/index.html`. A test checks that they are the same.
- The credit to Luma Solutions, if they change the app: `maker()` in `web/js/ui/nav.js`, `about.maker` in
  `web/js/strings/`, the foot of both pages of `site/`, and the pictures `site/img/share-*.jpg`. The license covers the
  code, and not the name or the logo of Luma Solutions. `LICENSE` stays, with its copyright line.
- After any change in `web/`: `npm run precache`, `npm test`, commit and push. It publishes by itself.

## 3. Change the code

```sh
npm ci                 # first time
npm start              # the app at http://127.0.0.1:8080/reverb/
npm run site           # the website at that address, with the app inside, in app/
npm test               # unit tests, in Node
npm run test:browser   # tests in the installed Chrome, headless. They take several minutes
npm run precache       # after any change in web/: the list of files that work offline
npm run icons          # draws the icons again from web/img/icon.svg; then precache
npm run pages -- _site https://someone.github.io/reverb   # what is published, in _site/
```

Node 24 or later, and Chrome installed (`CHROME_PATH` if it is not in the usual place). To run only some tests:
`node --test --test-name-pattern="words of the name" tests/browser/settings.test.js`.

### How it is built

- `web/` is the whole app: plain HTML, CSS and JavaScript modules. No server, no build step, no
  libraries, no other address. Paths are relative: it has to work in a subfolder.
- In `web/js/`, from the outside in:
  - `app.js` starts it; `router.js` says what each address means and `navigation.js` moves between them.
  - `views/`: one file per page or full screen: `record.js` records, with a script or without; `ear.js` films with
    your voice in your ear and `prompter.js` with the text on screen. `ui/`: the menu, sheets, messages and controls
    they share; `ear-panel.js` is what the page of a script has for In your ear, and `audio-files.js` turns audio
    files into recordings, and recordings into files.
  - `prompter/`: the text that moves (`scroller.js`) and all around it; `reading-box.js`, the one that is read while
    recording or listening; `floating.js`, its window.
  - `input/`: keys, remotes and the buttons of the earbuds.
  - `recorder.js`: the microphone, which stores each part as it arrives. `player.js` plays a recording, `sound.js`
    tells how long an audio is and `wave.js` sums up its volume. `modes.js` and `status.js` say in which mode a
    script opens and what it lacks.
  - `store.js`: the only door to the scripts, and `recordings.js` to their recordings, over `database.js`.
    `editing.js` and `drafts.js` look after what is being typed, `undo.js` after what is deleted, `backup.js` and
    `zip.js` after the backup.
  - `settings.js`: settings and taught buttons. `strings/`: all the words, in `en.js` and `es.js`.
- `site/` is the website, also plain files: `index.html` in English and `es/index.html` in Spanish. The words are in the
  HTML, and both pages have to have the same tags: change them together, `tests/unit/site.test.js` compares them. It
  is published with the app in a folder `app/` inside it. `js/water.js` draws the water behind the page.
- `web/sw.js` keeps the app offline with the list in `sw-files.js`, which `npm run precache` writes. A new
  version enters when the app is closed and opened again.
- The security policy in `web/index.html` blocks inline scripts, `style` attributes and every other
  address. Do not loosen it, in the app or in tests.
- `tools/serve.mjs`: the web server for development and tests. It is not part of the app.
  It and the tests replace `sw.js` with an empty worker, so that they always show the files on disk;
  `startApp(t, { worker: true })` gives the real one.
- `tests/browser/harness.js`: `startApp(t, options)` opens the app in its own Chrome, with a fake microphone. The
  test fails if any window, frame or worker had an error or asked for another address. A test that causes
  one on purpose checks `problems` and empties it.
- `tests/browser/checks.js`: axe, size of the buttons and cut text, for any page. A new page or sheet is added
  to `accessibility.test.js`, and its ways out to `journeys.test.js`.
- Look: ink blues, one blue as the only accent, amber for what needs attention, red only for
  delete and record; Oswald for titles and Manrope for text, self-hosted in `web/fonts/`.
- `tools/pages.mjs` puts together what GitHub Pages publishes, and `.github/workflows/pages.yml` publishes `main`.

### Conventions

- JavaScript: ES modules, no dependencies in `web/`. The only development ones are `puppeteer-core`
  and `axe-core`.
- A module with unit tests touches no browser object when it is imported.
- User text is always set as text, never as HTML. Interface text comes from the language files,
  never from the code.
- Touch targets are at least 44px; text contrast meets WCAG AA; everything works with a keyboard.
- Every change in behaviour comes with a test, written first.
- Comments say why, in plain English. Commits say what changes for the person who uses it.
- No personal data, private addresses or voice recordings in the repository.
