// Starts the app.

import { on } from './bus.js';
import { keepFilesOut } from './files.js';
import { setLang, t } from './i18n.js';
import { watchTaps } from './input/double-tap.js';
import { startRemote } from './input/remote.js';
import { watchInstall } from './install.js';
import { redraw, startNavigation } from './navigation.js';
import { keepOffline } from './offline.js';
import { openRecordings } from './recordings.js';
import { followOtherTabs, getSettings } from './settings.js';
import { openStore } from './store.js';
import { toast } from './ui/toast.js';
import { clearAbandoned } from './undo.js';
import * as about from './views/about.js';
import * as ear from './views/ear.js';
import * as edit from './views/edit.js';
import { guarded } from './views/guarded.js';
import * as help from './views/help.js';
import * as home from './views/home.js';
import * as library from './views/library.js';
import * as newScript from './views/new.js';
import * as prompter from './views/prompter.js';
import * as record from './views/record.js';
import * as script from './views/script.js';
import * as settings from './views/settings.js';

// The language is a setting like the others; i18n.js only speaks it.
const speak = () => setLang(getSettings().lang);
speak();
on('settings', speak);
on('lang', () => {
  redraw();
  document.getElementById('live').textContent = t('lang.changed');
});
followOtherTabs();
on('copied', () => toast(t('toast.copied')));
watchTaps();
keepFilesOut(window);
watchInstall();
keepOffline();

openStore();
openRecordings();
clearAbandoned();
startNavigation({
  home: guarded(home, { needsScripts: true }),
  library: guarded(library, { needsScripts: true }),
  new: guarded(newScript),
  write: guarded(edit),
  settings: guarded(settings),
  help: guarded(help),
  about: guarded(about),
  script: guarded(script, { needsScripts: true }),
  edit: guarded(edit, { needsScripts: true }),
  ear,
  prompter,
  record,
});
startRemote();
