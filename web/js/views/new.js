import { h, icon } from '../dom.js';
import { ACCEPTED_AUDIO, ACCEPTED_TEXT, explainFile, FileError, kindOf, pickFile, readTextFile } from '../files.js';
import { t } from '../i18n.js';
import { currentRoute, go, redraw, whileHere } from '../navigation.js';
import { canRecord } from '../recorder.js';
import { createScript, StoreError } from '../store.js';
import { guessLanguage, plainBreaks, shortened, titleFromText } from '../text.js';
import { addAudioFile } from '../ui/audio-files.js';
import { button } from '../ui/controls.js';
import { pageHead } from '../ui/nav.js';
import { toast, toastNow } from '../ui/toast.js';
import { writeNew } from './edit.js';

let opening = false; // a file is being read
const queue = []; // the ones that wait for their turn
let problems = []; // why some of the last ones were not opened: `{code, name}`

export function show() {
  const title = t('new.title');
  const picker = pickFile(`${ACCEPTED_TEXT},${ACCEPTED_AUDIO}`, (file) => open([file]));
  const zone = h('div', { class: 'opts' }, writeOption(), typeHere(), recordOption(), fileOption(picker), problemNote());
  const hint = h('p', { class: 'small dim only-wide' }, t('new.dropHint'));
  whileHere(
    acceptDrops((over) => {
      zone.classList.toggle('drop', over);
      hint.textContent = t(over ? 'new.dropActive' : 'new.dropHint');
    }),
  );
  document.addEventListener('paste', paste);
  whileHere(() => document.removeEventListener('paste', paste));

  return {
    title,
    leave: () => (problems = []),
    el: h(
      'div',
      { class: 'page' },
      pageHead(title),
      h('div', { class: 'stack' }, h('p', null, t('new.question')), zone, picker, hint),
    ),
  };
}

/** The first way, where there is no room to write right here. */
function writeOption() {
  return option('write', 'edit', { kind: 'raised only-narrow', details: t('new.write.desc'), on: () => writeNew() });
}

/** On a computer the first way is the page itself: Edit goes on with what is typed or pasted here. */
function typeHere() {
  let started = false;
  const start = () => {
    if (started || area.value.trim() === '') return;
    started = true; // browsers don't agree on which event comes last, and this one page begins one script
    writeNew(area.value);
  };
  const area = h('textarea', {
    class: 'field',
    id: 'new-text',
    'data-key': 'new-text',
    'aria-label': t('new.write'),
    placeholder: t('edit.text.placeholder'),
    // A letter with an accent can take two keys: it counts when it is finished.
    oninput: ({ isComposing }) => {
      if (!isComposing) start();
    },
    oncompositionend: start,
  });
  return h(
    'div',
    { class: 'opt raised first only-wide', onclick: () => area.focus() },
    h('span', { class: 'badge' }, icon('edit')),
    h('b', null, t('new.write')),
    h('span', { class: 'details' }, t('new.write.desc')),
    area,
  );
}

/** Without a microphone it stays, and says why it does nothing. */
function recordOption() {
  const canUseMic = canRecord() === 'yes';
  const el = option('record', 'mic', {
    kind: 'panel',
    details: t(canUseMic ? 'new.record.desc' : 'new.recordNeedsMic'),
    on: () => canUseMic && go('/record'),
  });
  if (!canUseMic) el.setAttribute('aria-disabled', 'true'); // not `disabled`: the keyboard has to get to the reason
  return el;
}

function fileOption(picker) {
  const details = opening ? t('common.loading') : [t('new.file.desc'), h('small', null, t('new.file.formats'))];
  return option('file', 'file', { kind: 'panel', details, on: () => picker.click() });
}

function option(name, drawing, { kind, details, on }) {
  const arrow = icon('go');
  arrow.classList.add('go');
  return h(
    'button',
    { type: 'button', class: `opt ${kind}`, 'data-key': `new-${name}`, onclick: on },
    h('span', { class: 'badge' }, icon(drawing)),
    h('b', null, t(`new.${name}`)),
    h('span', { class: 'details' }, details),
    arrow,
  );
}

function problemNote() {
  const note = h('div', { class: 'note warn', role: 'alert' });
  if (problems.length === 0) return note;
  note.append(
    icon('alert'),
    h(
      'div',
      null,
      reasons(problems).map((reason) => h('p', null, reason)),
      problems.some(({ code }) => code === 'fileDoc') &&
        button(t('new.write'), { kind: 'text', on: () => writeNew(), key: 'write-instead' }),
    ),
  );
  return note;
}

/** Each one once: without space, all the files say the same. */
function reasons(failed) {
  return [...new Set(failed.map(({ code, name }) => explainFile(code, name)))];
}

function paste(event) {
  const text = event.clipboardData.getData('text/plain');
  if (text.trim() === '') return;
  event.preventDefault();
  writeNew(plainBreaks(text));
}

/** A file can be dropped anywhere in the window. Returns how to stop. */
function acceptDrops(show) {
  const hasFiles = ({ dataTransfer }) => dataTransfer.types.includes('Files');
  const listeners = {
    dragover(event) {
      if (!hasFiles(event)) return;
      event.preventDefault();
      show(true);
    },
    dragleave({ relatedTarget }) {
      if (relatedTarget === null) show(false); // out of the window, not onto something else in it
    },
    drop(event) {
      if (!hasFiles(event)) return;
      event.preventDefault();
      show(false);
      open(event.dataTransfer.files);
    },
  };
  for (const [name, listener] of Object.entries(listeners)) document.addEventListener(name, listener);
  return () => {
    for (const [name, listener] of Object.entries(listeners)) document.removeEventListener(name, listener);
  };
}

/**
 * Makes a script with each file: its text, or its audio as the recording. The ones that come while others open wait
 * for their turn. If the person goes somewhere else meanwhile, they stay there.
 */
async function open(files) {
  queue.push(...files);
  if (opening || queue.length === 0) return;
  opening = true;
  problems = [];
  redraw();
  document.getElementById('live').textContent = t('common.loading');
  const opened = [];
  const failed = [];
  while (queue.length > 0) {
    const file = queue.shift();
    try {
      const path = kindOf(file) === 'audio' ? await openAudio(file) : await openText(file);
      opened.push({ name: file.name, path });
    } catch (error) {
      if (error instanceof FileError || error instanceof StoreError) failed.push({ code: error.code, name: file.name });
      else reportError(error); // and the page does not stay loading
    }
  }
  opening = false;
  const isHere = currentRoute().name === 'new';
  if (isHere && opened.length > 0 && failed.length === 0) {
    go(opened.length === 1 ? opened[0].path : '/library');
  } else if (isHere) {
    problems = failed;
    redraw();
  }
  const names = opened.map(({ name }) => shortened(name)).join(', ');
  const said = opened.length > 0 ? [t('toast.fileOpened', { name: names })] : [];
  if (isHere || failed.length === 0) {
    if (said.length > 0) toast(said.join(' '));
  } else {
    toastNow([...said, ...reasons(failed)].join(' '));
  }
}

async function openAudio(file) {
  const { script } = await addAudioFile(null, file);
  return `/script/${script}/ear`;
}

async function openText(file) {
  const { title, text } = await readTextFile(file);
  return `/script/${await store({ title: title || titleFromText(text), text })}`;
}

async function store(words) {
  const lang = guessLanguage(words.text);
  try {
    return (await createScript({ ...words, ...(lang && { lang }) })).id;
  } catch (error) {
    if (!error.script) throw error;
    return error.script.id; // it is in memory, and the line of its page says that it is not stored
  }
}
