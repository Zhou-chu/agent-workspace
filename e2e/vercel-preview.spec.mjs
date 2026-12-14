import { chromium, expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { extname } from 'node:path';

const preview=new URL('../frontend/preview-dist/',import.meta.url);
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.mjs':'text/javascript; charset=utf-8'};

for (const width of [1440,390]) {
  test(`shipped frontend preview is read-only and offline at ${width}px`,async()=>{
    const assets=new Map(readdirSync(preview).map(name=>['/'+name,{
      bytes:readFileSync(new URL(name,preview)),
      type:mime[extname(name)],
    }]));
    const server=createServer((req,res)=>{
      const asset=assets.get(req.url==='/'?'/index.html':req.url);
      if(!asset){res.writeHead(404).end();return;}
      res.writeHead(200,{'Content-Type':asset.type}).end(asset.bytes);
    }).listen(0,'127.0.0.1');
    let browser;
    try {
      await once(server,'listening');
      const origin='http://127.0.0.1:'+server.address().port;
      browser=await chromium.launch({executablePath:process.env.AGENTCHAT_CHROMIUM||undefined});
      const page=await browser.newPage({viewport:{width,height:900}});
      const unexpected=[], errors=[];
      page.on('pageerror',error=>errors.push(String(error)));
      page.on('websocket',socket=>unexpected.push(socket.url()));
      page.on('request',request=>{
        const url=new URL(request.url());
        if(url.origin!==origin||url.pathname.startsWith('/api/')||url.pathname==='/ws') unexpected.push(url.pathname);
      });
      await page.goto(origin);
      await expect(page.getByText('合成数据预览（只读）',{exact:true})).toBeVisible();
      const history=page.getByText('这是合成的示例消息。',{exact:false});
      if(width===390&&!(await history.isVisible())) await page.getByRole('button',{name:/产品讨论/}).first().click();
      await expect(history).toBeVisible();
      await page.getByLabel('消息正文').fill('This is an unsent example');
      await page.getByRole('button',{name:'发送',exact:true}).click();
      await expect(page.getByText('合成数据预览不支持发送、上传或更改真实数据。',{exact:false})).toBeVisible();
      await expect(history).toBeVisible();
      expect(unexpected).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await browser?.close();
      await new Promise(resolve=>server.close(resolve));
    }
  });
}
