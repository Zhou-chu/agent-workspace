import { constants } from 'node:fs';
import { copyFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../', import.meta.url));
// Keep this release allowlist explicit. Do not stage arbitrary local files.
const files = [
  'server/api.mjs', 'server/artifacts.mjs', 'server/group-invitation-state.mjs',
  'server/host-status.mjs', 'server/hosts.mjs', 'server/im-attachment-metadata.mjs',
  'server/im-attachments.mjs', 'server/im-contacts.mjs', 'server/im-group-http.mjs',
  'server/im-groups.mjs', 'server/im-realtime.mjs', 'server/index.mjs',
  'server/session-bindings.mjs', 'server/workspace.mjs', 'server/package.json',
  'server/package-lock.json', 'server/README.md', 'server/test/backend.test.mjs',
  'storage/index.mjs',
];
const destination = process.argv[2] ?? (process.env.RUNNER_TEMP && join(process.env.RUNNER_TEMP, 'agentchat-backend'));
if (!destination || process.argv.length > 3) throw Error('Usage: node scripts/stage-backend.mjs <new destination>');
const root = resolve(destination);
// Requiring a new directory keeps stale artifacts from masking missing imports.
await mkdir(root);
await mkdir(join(root, 'server', 'test'), { recursive:true });
await mkdir(join(root, 'storage'));
for (const file of files) await copyFile(join(source, file), join(root, file), constants.COPYFILE_EXCL);
