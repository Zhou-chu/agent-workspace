import process from 'node:process';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildFrontend } from './build.mjs';

const policy = "connect-src 'none'; form-action 'none'; base-uri 'none'";
const banner = '合成数据预览（只读）';

function replaceOnce(content, search, replacement) {
  const parts = content.split(search);
  if (parts.length !== 2) throw new Error('Cannot isolate the synthetic preview entry');
  return parts.join(replacement);
}

export async function buildPreview(out) {
  const staged = await mkdtemp(join(tmpdir(), 'agentchat-preview-'));
  try {
    await buildFrontend(staged);
    const app = join(staged, 'app.mjs');
    const html = join(staged, 'index.html');
    await writeFile(app, replaceOnce(await readFile(app, 'utf8'),
      "from './api-client.mjs';", "from './preview-client.mjs';"));
    const header = `<head>\n  <meta http-equiv="Content-Security-Policy" content="${policy}">\n  <meta name="robots" content="noindex, nofollow">`;
    const body = `<body>\n  <aside aria-label="预览说明"><strong>${banner}</strong></aside>`;
    await writeFile(html, replaceOnce(replaceOnce(await readFile(html, 'utf8'), '<head>', header), '<body>', body));
    await copyFile(new URL('./preview/client.mjs', import.meta.url), join(staged, 'preview-client.mjs'));
    const assets = await readdir(staged);
    await mkdir(out, { recursive: true });
    if ((await readdir(out, { withFileTypes: true })).some(entry => !entry.isFile() || !assets.includes(entry.name))) {
      throw new Error('Unexpected synthetic preview output file');
    }
    await Promise.all(assets.map(asset => copyFile(join(staged, asset), join(out, asset))));
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.env.VERCEL_ENV === 'production') throw new Error('Synthetic preview must not deploy to production');
  await buildPreview(fileURLToPath(new URL('./preview-dist/', import.meta.url)));
}
