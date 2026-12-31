# Reverb

![Reverb: say it to the camera without memorizing it](site/img/share-en.jpg)

A free, open source prompter for people who talk to a camera. It has two ways to follow your script:

- **In your ear.** Record yourself reading once. Then hear it in your earbuds while you film, and say each
  line after it. Your eyes stay on the lens.
- **On screen.** The text moves at your pace and you read it, like in a teleprompter.

**[Open Reverb](https://esteban-soluciones.github.io/reverb/app/)** · [See what it is](https://esteban-soluciones.github.io/reverb/) ·
[En español](https://esteban-soluciones.github.io/reverb/es/)

It is a web app: it opens in the browser, and can be installed from there like any other app. There is no account
and nothing to pay. Your scripts and recordings stay on your device. The interface is in English and
Spanish.

## Install it

Open <https://esteban-soluciones.github.io/reverb/app/> on the device where you will use it, and then:

- **Android, in Chrome:** menu ⋮ > **Add to Home screen**.
- **Computer, in Chrome or Edge:** the install icon in the address bar.
- **iPhone or iPad, in Safari:** **Share** > **Add to Home Screen**.

### Let an AI agent do it

Give this to Claude Code, Codex, Cursor, or the one that you use:

```text
Read AGENTS.md in https://github.com/esteban-soluciones/reverb and install Reverb for me.
```

If you want a copy of your own, at your own address, say so: the instructions are there too.

## What it does

- Keeps a library of scripts. You write them, paste them, or open TXT and MD files.
- Records your voice while you read the script. If you record it again, you choose which one stays.
- Opens a recording that you already have: MP3, M4A, WAV, WEBM or OGG.
- Plays the recording while you film, slower or faster, and goes back or forward 10 seconds.
- Shows the text on the full screen, moving at the speed you choose, after a countdown. You can also
  change the text size and the width of the column.
- Reverses the text for the glass of a teleprompter.
- Works with Bluetooth remotes, clickers and pedals that act as a keyboard: you show it your buttons once.
- On a computer, opens in a small floating window that you can put next to the camera.
- Works without internet after the first visit.
- Saves a backup of your scripts and recordings in one file, and restores it.

Reverb doesn't record video: you film with your camera, as always. With **In your ear**, the camera has to be
another device: a phone can pause the sound while its own camera records.

## How to use it

Press **New script**, write or paste your text, and press **Done**. Then choose one of the two ways.

In your ear:

1. Take your earbuds out, press **Record your voice** and read your script aloud. Press **Stop** at the end.
2. Put your earbuds in and press **Listen** to check how it sounds.
3. Start your camera, press **Start**, and say each line after you hear it.

On screen:

1. Set the speed, the text size and the column width. The preview shows how it will look.
2. Press **Start**. Tap the screen to pause, and drag the text to move it.

To try it without writing anything, press **Try it with a practice script** the first time.

On a computer you can also use the keyboard:

| Key | On screen | In your ear |
| --- | --- | --- |
| Space | Play or pause | Play or pause |
| ← → | Column width | 10 seconds back or forward |
| ↑ ↓ | Speed | |
| + − | Text size | |
| M, V | Mirror, flip | |
| R | Go back to the beginning | |
| Esc | Exit | Exit |

## Where your scripts and recordings are

Only in the browser where you made them, on that device. Nothing is sent anywhere, so nobody can
get them back for you:

- Clearing the browser's data deletes them. The browser itself may also do it if the device runs out
  of space: Reverb asks it not to, but it can refuse.
- Nothing goes from your computer to your phone by itself.

Save a backup now and then, in **Settings > Your data**. The same file takes your scripts and
recordings to another device or browser. It doesn't carry the settings or the buttons of your remote.

Reverb has no tracking. Like any website, the service that hosts it sees the IP address of whoever
opens it.

## Which browsers

| Where | State |
| --- | --- |
| Chrome on a computer | Tested, automatically, in both languages |
| Chrome on Android | **In your ear** and the backup, tried by hand on one phone. The rest, tested only in a phone-sized window on a computer |
| Microphone | Tried on that phone with a real voice. Automatically, with a fake one that beeps |
| Earbuds | Tried with one pair, and its button, on that phone |
| Bluetooth remotes | Tested only with keys sent by a program, not yet with a real one |
| Edge | Should work like Chrome; not tested |
| iPhone, Safari, Firefox | Not tested |

On iPhone and in Safari, the installed app has a storage of its own and starts empty: save a backup
first, and restore it there. The floating window stays above other programs only where the browser
allows it, as Chrome and Edge do; elsewhere it is an ordinary window.

## Try it on your computer

You need [Node](https://nodejs.org) 24 or later. In the folder of the project:

```sh
npm start
```

Then open <http://127.0.0.1:8080/reverb/>. Only that computer can open it.

To run the tests you also need Chrome:

```sh
npm ci                 # once
npm test
npm run test:browser   # takes several minutes
```

To see the website too, with the app inside:

```sh
npm run site
```

It opens at the same address, and the app at <http://127.0.0.1:8080/reverb/app/>. The two commands use the same port:
stop one before starting the other.

## Publish your own copy

It is yours to change and publish. The easy way is GitHub Pages: copy this repository to your account, choose
**Settings > Pages > Source: GitHub Actions**, and run the **Pages** workflow in the **Actions** tab. From then on, each
change in `main` publishes itself. [AGENTS.md](AGENTS.md#2-put-up-their-own-copy) has the commands, and what to change
to make it yours.

Elsewhere, the app is the `web/` folder, exactly as it is. There is nothing to build. Any service that hosts
static files over HTTPS will do, and it can be in a subfolder. Without HTTPS it can't be installed or
work offline.

**Choose the final address before anyone installs it.** Installed copies, with their scripts and
recordings, belong to the address. If you change it, they don't follow: each person has to save a backup
in the old one and restore it in the new one.

**Give it an address of its own if you can.** Two copies on one address, even in different folders,
share their scripts, recordings and settings, and any other page there could read them.

To publish a version:

1. If you changed anything in `web/`, run `npm run precache` and commit the result. It writes the list
   of files that work offline. If the list and the files don't match, installed copies stay on the
   version they had.
2. Upload `web/` from a clean checkout, so that no stray file goes with it.

A new version downloads by itself and enters the next time the app is closed and opened again.

**If a version comes out wrong,** don't delete anything from the server. Correct it, or go back to the
files of the last good version, run `npm run precache` and publish again. Each installed copy gets it
the same way: it opens once more with the bad version while the corrected one downloads, and has it
after closing every window of the app and opening it again. Don't remove `sw.js` or rename it: it is
how installed copies find out that there is something new.

### The website

`npm run pages -- _site https://your.address/here` leaves the website and the app together in `_site/`, ready to upload.

`site/` is the page that presents Reverb, in English and in Spanish (`site/es/`). You don't need it for a copy of
your own. It is plain files too. The app goes in a folder called `app/` inside it, which is where the buttons of the page look
for it. The page keeps nothing in the browser, so it doesn't touch the scripts of the app.

## License

[MIT](LICENSE): use it, change it, share it and sell it, if you keep the license. The name and the logo of Luma Solutions are
not part of it.

## Credits

Reverb is a product by Luma Solutions.

The fonts are Oswald and Manrope, and Playfair Display in the website, under the SIL Open Font License 1.1. Their
licenses are in `web/fonts/` and `site/fonts/`.
