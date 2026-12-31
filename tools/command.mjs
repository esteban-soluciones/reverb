import { realpathSync } from 'node:fs';

/**
 * Whether a tool was run as a command, and not imported.
 *
 * @param {string} file the tool's own `import.meta.filename`. It is the real path, and the one that was typed can go
 *   through a link to the folder
 */
export function isCommand(file) {
  return process.argv[1] !== undefined && realpathSync(process.argv[1]) === file;
}
