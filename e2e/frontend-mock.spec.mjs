import { chromium, expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createProtocolMock, fixtureOrigin } from '../frontend/test/support/protocol-mock.mjs';

const fixtures=JSON.parse(readFileSync(new URL('../protocol/fixtures.json',import.meta.url),'utf8'));
const rooms={rooms:[{...fixtures.Rooms.rooms[0],id:'general',managed:false}]};
const browserFixtures={...fixtures,Rooms:rooms,Session:{...fixtures.Session,managedGroups:false}};
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.mjs':'text/javascript; charset=utf-8'};

async function isolatedFrontend({empty=false,unavailable=false,expired=false}={}, check) {
  // No backend is started. Only named, built frontend assets can be served.
  const manifest=['index.html','styles.css','app.mjs','icons.mjs','chat-attachment-status-view.mjs','chat-contacts-view.mjs','chat-feed-view.mjs','chat-group-form.mjs','chat-mention-view.mjs','chat-message-view.mjs','chat-model.mjs','chat-reply-view.mjs','chat-room-list-view.mjs','decision-card-view.mjs','host-model.mjs','managed-groups.mjs','task-artifact-model.mjs','task-artifact-view.mjs','task-create-view.mjs','task-status-view.mjs','api-client.mjs','workspace-navigation.mjs','workspace-settings.mjs','workspace-shell.mjs'];
  const assets=new Map(manifest.map(name=>['/'+name,{
    type:mime[name.slice(name.lastIndexOf('.'))],
    bytes:readFileSync(new URL('../frontend/dist/'+name,import.meta.url)),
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
    const page=await browser.newPage();
    const mock=createProtocolMock(browserFixtures,{empty});
    const sockets=[];
    const missed=[];
    if(unavailable) mock.setUnavailable(true);
    if(expired) mock.expireSession();
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin){missed.push(url.origin);return route.abort();}
      const {pathname,search}=url;
      if(!pathname.startsWith('/api/'))return route.continue();
      const method=route.request().method();
      try {
        const response=await mock.fetch(new URL(pathname+search,fixtureOrigin).href,{method});
        return route.fulfill({status:response.status,json:await response.json()});
      } catch {
        missed.push(method+' '+pathname);
        return route.abort();
      }
    });
    await page.routeWebSocket('**/ws',socket=>sockets.push(socket));
    await check({page,origin,sockets,mock});
    expect(missed).toEqual([]);
  } finally {
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
  }
}

test('frontend-only browser renders shared history, handles a service error and reconnects', async () => {
  await isolatedFrontend({},async({page,origin,sockets,mock})=>{
    await page.goto(origin);
    await expect(page.getByRole('heading',{name:'Demo group'})).toBeVisible();
    await expect(page.locator('.message .body')).toContainText(fixtures.MessagePage.messages[0].body);
    await expect.poll(()=>sockets.length).toBe(1);
    mock.setUnavailable(true);
    sockets[0].send(JSON.stringify(fixtures.RealtimeEvent));
    await expect(page.getByText('消息未刷新：Fixture service unavailable')).toBeVisible();
    mock.setUnavailable(false);
    await sockets[0].close();
    await expect.poll(()=>sockets.length).toBe(2);
    sockets[1].send(JSON.stringify(fixtures.RealtimeEvent));
    await expect(page.getByText('消息未刷新：Fixture service unavailable')).not.toBeVisible();
    await expect(page.locator('.message .body')).toHaveCount(1);
  });
});

test('frontend-only browser cancels a reply without dropping the draft or keyboard focus', async()=>{
  await isolatedFrontend({},async({page,origin})=>{
    await page.goto(origin);
    const input=page.getByRole('textbox',{name:'消息正文'});
    await input.fill('这段草稿保留');
    await page.getByRole('button',{name:'回复',exact:true}).click();
    await expect(input).toBeFocused();
    await expect(page.locator('.composer-context')).toContainText('不自动 @');
    await page.getByRole('button',{name:'取消回复',exact:true}).press('Enter');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('这段草稿保留');
    await expect(page.getByRole('button',{name:'取消回复',exact:true})).toHaveCount(0);
  });
});

test('frontend-only browser keeps the selected theme across reloads', async () => {
  await isolatedFrontend({}, async ({ page, origin }) => {
    await page.goto(origin);
    const settings = page.getByRole('button', { name: '设置', exact: true });
    await settings.click();
    await page.getByLabel('本设备主题').selectOption('dark');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await settings.click();
    await expect(page.getByLabel('本设备主题')).toHaveValue('dark');
  });
});

test('frontend-only browser distinguishes empty room history from an expired session',async()=>{
  await isolatedFrontend({empty:true},async({page,origin})=>{
    await page.goto(origin);
    await expect(page.getByRole('heading',{name:'Demo group'})).toBeVisible();
    await expect(page.locator('.message .body')).toHaveCount(0);
    await expect(page.getByLabel('消息正文')).toBeVisible();
  });
  await isolatedFrontend({expired:true},async({page,origin})=>{
    await page.goto(origin);
    await expect(page.getByRole('heading',{name:'AgentChat'})).toBeVisible();
    await expect(page.getByLabel('访问密钥')).toBeVisible();
    await expect(page.getByLabel('消息正文')).toHaveCount(0);
  });
});

test('a backwards group history cursor keeps the timeline and recovers after a later notification', async () => {
  await isolatedFrontend({}, async ({page,origin,sockets,mock}) => {
    const original=fixtures.MessagePage.messages[0];
    const joined={...original,id:'startup-reconcile',body:'实时连接已同步'};
    let initialReads=0;
    mock.setHistoryResponse(()=>{
      initialReads++;
      // The initial load and websocket-open reconciliation both fetch history.
      // Only the reconciliation result introduces this message.
      return {...fixtures.MessagePage,messages:initialReads===1?[original]:[original,joined]};
    });
    await page.goto(origin);
    const message=page.locator('.message .body').getByText(original.body,{exact:true});
    await expect(message).toBeVisible();
    await expect.poll(()=>sockets.length).toBe(1);
    await expect(page.locator('.message .body').getByText(joined.body,{exact:true})).toBeVisible();

    const cursors=[];
    const stale={...original,id:'uncommitted-history',body:'这批历史不应显示'};
    mock.setHistoryResponse(cursor=>{
      cursors.push(cursor);
      return cursor===null
        ? {messages:[stale],nextCursor:'10',hasMore:true}
        : {messages:[],nextCursor:'9',hasMore:false};
    });
    sockets[0].send(JSON.stringify(fixtures.RealtimeEvent));
    const error=page.getByText('消息未刷新：会话分页未能继续，请重试。',{exact:true});
    await expect(error).toBeVisible();
    await expect(message).toBeVisible();
    await expect(page.getByText(stale.body,{exact:true})).toHaveCount(0);
    expect(cursors).toEqual([null,'10']);

    const recovered={...original,id:'m2',body:'历史已恢复'};
    mock.setHistoryResponse(cursor=>{
      cursors.push(cursor);
      return {messages:[original,joined,recovered],nextCursor:'8',hasMore:false};
    });
    sockets[0].send(JSON.stringify(fixtures.RealtimeEvent));
    await expect(page.locator('.message .body').getByText(recovered.body,{exact:true})).toBeVisible();
    await expect(error).not.toBeVisible();
    await expect(message).toBeVisible();
    expect(cursors).toEqual([null,'10',null]);
  });
});

test('manual load-more rejects a backwards page and retries from the last good cursor', async () => {
  await isolatedFrontend({},async({page,origin,mock})=>{
    const original=fixtures.MessagePage.messages[0];
    const synchronized={...original,id:'load-more-sync',body:'连接后的历史记录'};
    let initialReads=0;
    mock.setHistoryResponse(()=>({
      ...fixtures.MessagePage,messages:++initialReads===1?[original]:[original,synchronized],
    }));
    await page.goto(origin);
    await expect(page.getByText(synchronized.body,{exact:true})).toBeVisible();
    const requested=[];
    const more={...original,id:'load-more-prior',body:'已确认的下一页'};
    const stale={...original,id:'load-more-stale',body:'倒退的历史页'};
    const recovered={...original,id:'load-more-recovered',body:'已恢复的历史页'};
    mock.setHistoryResponse(cursor=>{
      requested.push(cursor);
      if(requested.length===1) return {messages:[more],nextCursor:'8',hasMore:true};
      if(requested.length===2) return {messages:[stale],nextCursor:'6',hasMore:false};
      return {messages:[recovered],nextCursor:'9',hasMore:false};
    });
    await page.getByRole('button',{name:'刷新',exact:true}).click();
    await expect(page.getByText(more.body,{exact:true})).toBeVisible();
    const loadMore=page.getByRole('button',{name:'加载更多消息'});
    await loadMore.click();
    const error=page.getByText('消息未刷新：会话分页未能继续，请重试。',{exact:true});
    await expect(error).toBeVisible({timeout:3000});
    await expect(page.getByText(stale.body,{exact:true})).toHaveCount(0);
    await loadMore.focus();
    await loadMore.press('Enter');
    await expect(page.getByText(recovered.body,{exact:true})).toBeVisible();
    await expect(error).toHaveCount(0);
    await expect(loadMore).toHaveCount(0);
    await expect(page.getByRole('list',{name:'群聊消息'})).toBeFocused();
    expect(requested).toEqual(['7','8','8']);
  });
});

test('reopened contacts load fresh results without waiting for an old response',async()=>{
  await isolatedFrontend({},async({page,origin})=>{
    let count=0;
    const old=Promise.withResolvers();
    await page.route('**/api/contacts',async route=>{
      if(++count===1){
        await old.promise;
        return route.fulfill({json:{friends:[{id:'old',name:'Former list'}],incoming:[],outgoing:[]}});
      }
      return route.fulfill({json:{friends:[{id:'alice',name:'Current friend'}],incoming:[],outgoing:[]}});
    });
    try{
      await page.goto(origin);
      const toggle=page.getByRole('button',{name:'联系人',exact:true});
      await toggle.click();
      await expect.poll(()=>count).toBe(1);
      await toggle.click();
      await toggle.click();
      const panel=page.getByRole('region',{name:'联系人',exact:true});
      await expect(panel.getByText('Current friend')).toBeVisible({timeout:5000});
      const returned=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/contacts');
      old.resolve();
      await returned;
      await expect(panel.getByText('Current friend')).toBeVisible();
      await expect(panel.getByText('Former list')).toHaveCount(0);
    } finally {
      old.resolve();
    }
  });
});

test('failed contact list refresh preserves cached friends and keyboard retry recovers',async()=>{
  await isolatedFrontend({},async({page,origin})=>{
    let requests=0;
    await page.route('**/api/contacts',route=>{
      requests++;
      return requests===2
        ? route.fulfill({status:503,json:{detail:'temporary failure'}})
        : route.fulfill({json:{friends:[{id:'alice',name:'Current friend'}],incoming:[],outgoing:[]}});
    });
    await page.goto(origin);
    const toggle=page.getByRole('button',{name:'联系人',exact:true});
    await toggle.click();
    const panel=page.getByRole('region',{name:'联系人',exact:true});
    await expect(panel.getByText('Current friend')).toBeVisible();
    await toggle.click();
    await toggle.click();
    const retry=panel.getByRole('button',{name:'重试联系人列表'});
    await expect(retry).toBeVisible();
    await expect(panel.getByText('Current friend')).toBeVisible();
    const query=panel.getByRole('searchbox',{name:'搜索用户'});
    await query.fill('保留输入');
    await retry.focus();
    await retry.press('Enter');
    await expect(retry).toBeHidden();
    await expect(query).toBeFocused();
    await expect(query).toHaveValue('保留输入');
    await expect(panel.getByText('Current friend')).toBeVisible();
    expect(requests).toBe(3);
  });
});

test('task artifact refresh keeps downloadable receipts and retries without resubmitting',async()=>{
  await isolatedFrontend({},async({page,origin})=>{
    const id='fixture-task', path='/api/tasks/'+id+'/artifacts';
    const old={id:'old',name:'old.md',bytes:12}, fresh={id:'new',name:'new.md',bytes:24};
    let reads=0, writes=0;
    await page.route('**/api/tasks',route=>route.fulfill({json:{tasks:[{
      id,title:'验收任务',status:'open',version:0,roomId:'general',createdAt:'2026-12-01T00:00:00Z',
    }]}}));
    await page.route('**'+path,route=>{
      if(route.request().method()==='POST') {writes++;return route.fulfill({status:201,json:{artifact:fresh}});}
      if(++reads===2) return route.fulfill({status:503,json:{error:'服务暂未恢复'}});
      return route.fulfill({json:{artifacts:reads===1?[old]:[old,fresh]}});
    });
    await page.goto(origin);
    await page.getByRole('button',{name:'项目任务',exact:true}).click();
    await page.getByText('任务产物',{exact:true}).click();
    const oldLink=page.getByRole('link',{name:'old.md'});
    await expect(oldLink).toHaveAttribute('href',path+'/old');
    await page.getByLabel('文件名').fill('new.md');
    await page.getByLabel('产物正文').fill('验收说明');
    await page.getByRole('button',{name:'添加产物'}).click();
    const retry=page.getByRole('button',{name:'重试加载产物'});
    await expect(retry).toBeVisible();
    await expect(page.getByText('产物已提交。',{exact:true})).toBeVisible();
    await expect(oldLink).toBeVisible();
    await retry.press('Enter');
    const newLink=page.getByRole('link',{name:'new.md'});
    await expect(newLink).toHaveAttribute('href',path+'/new');
    await expect(oldLink).toBeFocused();
    expect(writes).toBe(1);
  });
});

test('task creation shows the receipt without dropping the next draft',async()=>{
  await isolatedFrontend({},async({page,origin})=>{
    let writes=0,visible=false;
    let release;
    const receipt=new Promise(resolve=>{release=resolve;});
    const task={id:'created-task',title:'第一份任务',description:'原始目标',
      status:'open',version:1,roomId:'general',createdAt:'2026-12-01T00:00:00Z'};
    await page.route('**/api/tasks',async route=>{
      if(route.request().method()==='GET') return route.fulfill({json:{tasks:visible?[task]:[]}});
      writes++;
      await receipt;
      visible=true;
      return route.fulfill({status:201,json:{task}});
    });
    await page.goto(origin);
    await page.getByRole('button',{name:'项目任务',exact:true}).click();
    await page.getByText('新建任务',{exact:true}).click();
    const title=page.getByLabel('标题',{exact:true}), goal=page.getByLabel('目标',{exact:true});
    await title.fill(task.title);await goal.fill(task.description);
    await page.getByRole('button',{name:'创建任务',exact:true}).click();
    await expect.poll(()=>writes).toBe(1);
    await title.fill('下一份草稿');await goal.fill('新目标');
    await title.evaluate(input=>input.form.dispatchEvent(new Event('submit',{cancelable:true})));
    release();
    await expect(page.getByRole('heading',{name:task.title,exact:true})).toBeVisible();
    await expect(title).toHaveValue('下一份草稿');
    await expect(goal).toHaveValue('新目标');
    expect(writes).toBe(1);
  });
});

test('task status receipts update the existing card without clearing either draft',async()=>{
  await isolatedFrontend({},async({page,origin})=>{
    const task={id:'moving-task',title:'状态验收任务',status:'open',version:1,
      roomId:'general',createdAt:'2026-12-01T00:00:00Z'};
    const requests=[];
    await page.route('**/api/tasks',route=>route.fulfill({json:{tasks:[task]}}));
    await page.route('**/api/tasks/moving-task/artifacts',route=>route.fulfill({json:{artifacts:[]}}));
    await page.route('**/api/tasks/moving-task',route=>{
      const data=route.request().postDataJSON();
      requests.push(data);
      task.status=data.status;task.version++;
      return route.fulfill({json:{task}});
    });
    await page.goto(origin);
    await page.getByRole('button',{name:'项目任务',exact:true}).click();
    await page.getByText('新建任务',{exact:true}).click();
    await page.getByLabel('标题',{exact:true}).fill('未提交的任务');
    await page.getByText('任务产物',{exact:true}).click();
    await page.getByLabel('产物正文').fill('另一个未提交的草稿');
    await page.getByRole('button',{name:'标记处理中',exact:true}).click();
    await expect(page.getByRole('button',{name:'请求验收',exact:true})).toBeVisible();
    await expect(page.getByLabel('标题',{exact:true})).toHaveValue('未提交的任务');
    await expect(page.getByLabel('产物正文')).toHaveValue('另一个未提交的草稿');
    await page.getByRole('button',{name:'请求验收',exact:true}).click();
    await expect(page.getByRole('button',{name:'验收通过',exact:true})).toBeVisible();
    expect(requests).toEqual([{status:'in_progress',expectedVersion:1},{status:'review_requested',expectedVersion:2}]);
  });
});

test('resolving a decision preserves the open decision draft',async()=>{
  await isolatedFrontend({},async({page,origin})=>{
    const decision={id:'decision-one',roomId:'general',question:'采用哪种方案？',status:'pending',options:['方案甲','方案乙']};
    const answers=[];
    await page.route('**/api/decisions',route=>route.fulfill({json:{decisions:[decision]}}));
    await page.route('**/api/decisions/decision-one/resolve',route=>{
      const {response}=route.request().postDataJSON();
      answers.push(response);
      Object.assign(decision,{status:'resolved',response});
      return route.fulfill({json:{decision}});
    });
    await page.goto(origin);
    await page.getByRole('button',{name:'待处理',exact:true}).click();
    await page.getByText('新建决定事项',{exact:true}).click();
    await page.getByLabel('问题',{exact:true}).fill('另一件待讨论的事');
    await page.getByLabel('可选答案',{exact:true}).fill('先做\n后做');
    await page.getByRole('button',{name:'方案甲',exact:true}).click();
    await expect(page.getByText('已选：方案甲',{exact:true})).toBeVisible();
    await expect(page.getByLabel('问题',{exact:true})).toHaveValue('另一件待讨论的事');
    await expect(page.getByLabel('可选答案',{exact:true})).toHaveValue('先做\n后做');
    await expect(page.getByRole('button',{name:'方案乙',exact:true})).toHaveCount(0);
    expect(answers).toEqual(['方案甲']);
  });
});

test('creating a decision retries a lost acknowledgement without creating a second item',async()=>{
  await isolatedFrontend({},async({page,origin})=>{
    const calls=[],records=new Map();
    await page.route('**/api/decisions',route=>{
      if(route.request().method()==='GET')
        return route.fulfill({json:{decisions:[...records.values()]}});
      const body=route.request().postDataJSON();
      calls.push(body);
      if(!records.has(body.clientRequestId)) records.set(body.clientRequestId,{
        id:'created-'+records.size,roomId:body.roomId,question:body.question,options:body.options,status:'pending',
      });
      if(calls.length===1) return route.abort('failed');
      return route.fulfill({status:201,json:{decision:records.get(body.clientRequestId)}});
    });
    await page.goto(origin);
    await page.getByRole('button',{name:'待处理',exact:true}).click();
    await page.getByText('新建决定事项',{exact:true}).click();
    await page.getByLabel('问题',{exact:true}).fill('选择版本');
    await page.getByLabel('可选答案',{exact:true}).fill('第一版\n第二版');
    const create=page.getByRole('button',{name:'创建事项',exact:true});
    await create.click();
    await expect(page.locator('form [role=alert]')).not.toBeEmpty();
    await expect(page.getByLabel('问题',{exact:true})).toHaveValue('选择版本');
    await create.click();
    await expect(page.getByRole('heading',{name:'选择版本',exact:true})).toHaveCount(1);
    expect(calls).toHaveLength(2);
    expect(calls[0].clientRequestId).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(calls[1]).toEqual(calls[0]);
    expect(records.size).toBe(1);
  });
});

test('a decision settled by someone else shows their result after refresh',async()=>{
  await isolatedFrontend({},async({page,origin})=>{
    const decision={id:'settled-elsewhere',roomId:'general',question:'选择发布方案',status:'pending',options:['先上线','先复核']};
    let requests=0;
    await page.route('**/api/decisions',route=>route.fulfill({json:{decisions:[decision]}}));
    await page.route('**/api/decisions/settled-elsewhere/resolve',route=>{
      requests++;
      Object.assign(decision,{status:'resolved',response:'先复核'});
      return route.fulfill({status:409,json:{error:'Decision is already resolved'}});
    });
    await page.goto(origin);
    await page.getByRole('button',{name:'待处理',exact:true}).click();
    await page.getByRole('button',{name:'先上线',exact:true}).click();
    await expect(page.getByRole('alert')).toHaveText('其他人已处理此事项，请刷新查看结果。');
    await expect(page.getByRole('button',{name:'先复核',exact:true})).toBeDisabled();
    await page.getByRole('button',{name:'刷新',exact:true}).click();
    await expect(page.getByText('已选：先复核',{exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'先上线',exact:true})).toHaveCount(0);
    expect(requests).toBe(1);
  });
});
