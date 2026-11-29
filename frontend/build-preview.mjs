import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { buildFrontend } from './build.mjs';

export async function buildPreview(out) {
  await buildFrontend(out);
  await copyFile(new URL('./preview/api-client.mjs',import.meta.url),join(out,'api-client.mjs'));
  const html=await readFile(join(out,'index.html'),'utf8');
  const preview=html.replace('<title>AgentChat</title>','<title>AgentChat · 模拟预览</title>')
    .replace('<body>','<body class="preview"><aside class="preview-banner" aria-label="模拟预览">纯前端模拟 · 不连接真实账户、Agent、服务器 · 数据仅在此标签页 <a href="/">重置</a> <a href="/?scenario=empty">空状态</a> <a href="/?scenario=error">错误</a> <a href="/?scenario=expired">会话失效</a></aside>')
    .replace('<meta charset="utf-8">','<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'; style-src \'self\'; connect-src \'none\'; img-src \'self\' data:; media-src \'none\'; object-src \'none\'; base-uri \'none\'; form-action \'none\'">');
  await writeFile(join(out,'index.html'),preview);
  const css=await readFile(join(out,'styles.css'),'utf8');
  await writeFile(join(out,'styles.css'),css+'\nbody.preview { height: 100dvh; display: flex; flex-direction: column; }\n.preview-banner { padding: .4rem .8rem; font-size: .82rem; border-bottom: 1px solid var(--line); background: var(--index); }\n.preview-banner a { margin-left: .65rem; }\nbody.preview main { flex: 1; min-height: 0; }\nbody.preview .shell { height: 100%; }\nbody.preview .launch, body.preview .login { min-height: 100%; }\n');
}
if (process.argv[1]===fileURLToPath(import.meta.url)) {
  await buildPreview(fileURLToPath(new URL('./preview-dist/',import.meta.url)));
}
