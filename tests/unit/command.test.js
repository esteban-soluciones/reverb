import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const run = async (file) => (await promisify(execFile)(process.execPath, [file])).stdout.trim();

test('a tool knows it was run, also through a link to its folder, and that it was only imported', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'reverb-command-'));
  t.after(() => rm(root, { recursive: true }));
  await mkdir(join(root, 'real'));
  await symlink(join(root, 'real'), join(root, 'link'), 'junction');
  const helper = pathToFileURL(join(import.meta.dirname, '../../tools/command.mjs'));
  await writeFile(
    join(root, 'real', 'tool.mjs'),
    `import { isCommand } from '${helper}';\nconsole.log(isCommand(import.meta.filename));\n`,
  );
  await writeFile(join(root, 'real', 'other.mjs'), "import './tool.mjs';\n");
  assert.equal(await run(join(root, 'real', 'tool.mjs')), 'true');
  assert.equal(await run(join(root, 'link', 'tool.mjs')), 'true');
  assert.equal(await run(join(root, 'link', 'other.mjs')), 'false');
});
