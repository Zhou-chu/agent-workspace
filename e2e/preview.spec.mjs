import {chromium, expect, test} from '@playwright/test';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {once} from 'node:events';
import {buildPreview} from '../frontend/build-preview.mjs';
import {tmpdir} from 'node:os';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';

test('static preview operates against isolated memory without an API or credentials',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'agentchat-static-preview-'));
  await buildPreview(directory);
  const assets=new Map();
  for(const file of ['index.html','styles.css','api-client.mjs','app.mjs','chat-model.mjs','host-model.mjs','icons.mjs','managed-groups.mjs']) {
    assets.set('/'+file,[await readFile(join(directory,file)),file.endsWith('.html')?'text/html':file.endsWith('.css')?'text/css':'text/javascript']);
  }
  const server=createServer((req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname;
    const asset=assets.get(path==='/'?'/index.html':path);
    if(!asset) {res.writeHead(404).end();return;}
    res.writeHead(200,{'Content-Type':asset[1]}).end(asset[0]);
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  let browser;
  try {
    browser=await chromium.launch(process.env.PREVIEW_CHROMIUM_PATH?{executablePath:process.env.PREVIEW_CHROMIUM_PATH}:{});
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    const requests=[],errors=[];
    page.on('request',r=>requests.push(r.url()));
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(origin);
    await expect(page.getByLabel('模拟预览')).toBeVisible();
    await expect(page.getByText('这里是设计验收区',{exact:false})).toBeVisible();
    await page.getByRole('button',{name:'收藏会话'}).click();
    await expect(page.getByText('已收藏',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'私聊',exact:true}).click();
    await expect(page.getByRole('button',{name:'产品讨论（示例）'})).toHaveCount(0);
    await page.getByRole('button',{name:'林同学（示例）'}).click();
    await expect(page.getByText('你好！可以试用私聊、发送与撤回。')).toBeVisible();
    await page.getByRole('searchbox',{name:'搜索会话'}).fill('产品');
    await page.getByRole('button',{name:'产品讨论（示例）'}).click();
    await page.getByRole('button',{name:'搜索当前会话'}).click();
    await page.getByRole('searchbox',{name:'搜索已加载消息'}).fill('设计验收');
    await page.getByRole('button',{name:/林同学.*这里是设计验收区/}).click();
    await expect(page.getByRole('searchbox',{name:'搜索已加载消息'})).toBeHidden();
    await page.getByRole('button',{name:'文件',exact:true}).click();
    await expect(page.getByText('暂无附件。')).toBeVisible();
    await page.getByRole('button',{name:'消息',exact:true}).click();
    await page.getByRole('searchbox',{name:'搜索会话'}).fill('');
    await page.screenshot({path:test.info().outputPath('desktop-light.png')});
    await page.setViewportSize({width:1024,height:768});
    await page.screenshot({path:test.info().outputPath('tablet-light.png')});
    await page.setViewportSize({width:1440,height:900});
    await page.getByRole('textbox',{name:'消息正文'}).fill('浏览器验证消息');
    await page.getByRole('textbox',{name:'消息正文'}).selectText();
    await page.getByRole('button',{name:'粗体',exact:true}).click();
    await page.getByRole('button',{name:'发送',exact:true}).click();
    await expect(page.locator('.body strong').filter({hasText:'浏览器验证消息'})).toBeVisible();
    await expect(page.getByText('浏览器验证消息',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'撤回',exact:true}).click();
    await expect(page.getByText('已撤回',{exact:false})).toBeVisible();
    await page.getByRole('button',{name:'项目任务'}).click();
    await expect(page.getByText('确认前端布局',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'标记处理中'}).click();
    await expect(page.getByText('处理中',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'Agent 与设备'}).click();
    await expect(page.getByText('整理助手（模拟）',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'待处理'}).click();
    await page.getByRole('button',{name:'深色'}).click();
    await expect(page.getByText('已选：深色',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'设置'}).click();
    await page.getByLabel('本设备主题').selectOption('dark');
    await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
    await page.goto(origin+'/?scenario=empty');
    await expect(page.getByText('暂无会话。',{exact:true})).toBeVisible();
    await page.goto(origin+'/?scenario=error');
    await expect(page.getByText('模拟服务暂时不可用，请重试',{exact:true})).toBeVisible();
    await page.goto(origin+'/?scenario=expired');
    await expect(page.getByRole('heading',{name:'演示会话已结束'})).toBeVisible();
    await expect(page.locator('input[type=password]')).toHaveCount(0);
    await page.setViewportSize({width:390,height:844});
    await page.goto(origin);
    await page.getByRole('button',{name:'产品讨论（示例）'}).click();
    await expect(page.getByRole('textbox',{name:'消息正文'})).toBeVisible();
    await page.screenshot({path:test.info().outputPath('phone-dark.png')});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    expect(requests.every(url=>url.startsWith(origin+'/')&&!url.includes('/api/'))).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
    await rm(directory,{recursive:true,force:true});
  }
});
