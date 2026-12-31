// The script to try the app with.

import { getLang, t } from './i18n.js';
import { getMeta, getScript, ignoreUnsaved, restoreDeleted, setMeta, startScript, updateScript } from './store.js';
import { canComeBack } from './undo.js';

/** In `meta`, its id. */
const PRACTICE = 'practice';

/**
 * The practice script, in the language of the app. There is only one: whoever has it, also with other words, gets
 * that one. Also whoever has just deleted it, while Undo can still bring it back.
 *
 * @returns {Promise<Script>} at once. If it can't be stored, the line of its page says so
 */
export async function practiceScript() {
  const known = getMeta(PRACTICE);
  if (canComeBack(known)) restoreDeleted([known]).catch(ignoreUnsaved);
  const before = getScript(known);
  if (before) return before;
  const script = startScript({ title: t('practice.title'), text: t('practice.text'), lang: getLang(), langSet: true });
  Promise.all([setMeta(PRACTICE, script.id), updateScript(script.id, {})]).catch(ignoreUnsaved);
  return script;
}
