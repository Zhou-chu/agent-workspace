import { chromium, expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const root = fileURLToPath(new URL('..', import.meta.url));

async function reserve() {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
  return port;
}

async function writeSyntheticVoice(path) {
  const sampleRate=16_000, samples=16_000, bodySize=samples*2;
  const wav=Buffer.alloc(44+bodySize);
  wav.write('RIFF',0);
  wav.writeUInt32LE(36+bodySize,4);
  wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);
  wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(sampleRate,24);
  wav.writeUInt32LE(sampleRate*2,28);
  wav.writeUInt16LE(2,32);
  wav.writeUInt16LE(16,34);
  wav.write('data',36);
  wav.writeUInt32LE(bodySize,40);
  for(let i=0;i<samples;i++) wav.writeInt16LE(Math.round(4000*Math.sin(2*Math.PI*240*i/sampleRate)),44+i*2);
  await writeFile(path,wav);
}

async function launch() {
  const ownerKey = randomBytes(32).toString('hex');
  const data = await mkdtemp(join(tmpdir(), 'agentchat-im-'));
  let backendPort, frontendPort;
  [backendPort,frontendPort] = await Promise.all([reserve(),reserve()]);
  const backend = 'http://127.0.0.1:' + backendPort;
  const origin = 'http://127.0.0.1:' + frontendPort;
  function start(script, config) {
    const child = spawn(process.execPath, [script], {cwd:root, env:{...process.env,...config},stdio:['ignore','pipe','pipe']});
    child.stdout.resume();
    child.stderr.resume();
    return {child, closed:once(child,'close')};
  }
  const processes = [
    start('server/api.mjs', {WORKSPACE_DATA_DIR:data, WORKSPACE_TOKEN:ownerKey, WORKSPACE_OWNER_NAME:'Alice', WORKSPACE_PORT:String(backendPort), WORKSPACE_PUBLIC_ORIGIN:origin}),
    start('frontend/gateway/index.mjs', {AGENTCHAT_FRONTEND_HOST:'127.0.0.1', AGENTCHAT_FRONTEND_PORT:String(frontendPort), AGENTCHAT_BACKEND_ORIGIN:backend}),
  ];
  async function stop() {
    for(const {child} of processes) child.kill();
    await Promise.all(processes.map(p=>p.closed));
    await rm(data,{recursive:true,force:true});
  }
  try {
    await expect.poll(async () => Promise.all([backend,origin].map(url=>fetch(url+'/healthz').then(r=>r.status,()=>0)))).toEqual([200,200]);
    expect((await fetch(backend+'/')).status).toBe(404);
    expect((await fetch(origin+'/')).status).toBe(200);
    const voiceSource=join(data,'synthetic-voice.wav');
    await writeSyntheticVoice(voiceSource);
    return {origin,ownerKey,voiceSource,stop};
  } catch (error) {
    await stop();
    throw error;
  }
}

async function login(page, origin, key) {
  await page.goto(origin);
  await page.getByLabel('访问密钥').fill(key);
  await page.getByRole('button',{name:'登录',exact:true}).click();
  await expect(page.getByRole('heading',{name:'General',exact:true})).toBeVisible();
}

async function send(page, body) {
  await page.getByLabel('消息正文').fill(body);
  await page.getByRole('button',{name:'发送',exact:true}).click();
  await expect(page.locator('.message .body').getByText(body,{exact:true})).toBeVisible();
}

test('a delayed text receipt preserves the next draft', async () => {
  const {origin, ownerKey, stop} = await launch();
  let browser, release;
  try {
    browser = await chromium.launch({executablePath:process.env.AGENTCHAT_CHROMIUM||undefined});
    const page = await browser.newPage();
    await login(page, origin, ownerKey);
    let pending = false;
    const delayed = new Promise(resolve => { release = resolve; });
    await page.route(/\/api\/rooms\/[^/]+\/messages$/, async route => {
      if (route.request().method() !== 'POST' || route.request().postDataJSON().body !== 'First message') {
        return route.continue();
      }
      pending = true;
      await delayed;
      return route.continue();
    });
    const input = page.getByLabel('消息正文');
    const sendButton = page.getByRole('button', {name:'发送',exact:true});
    await input.fill('First message');
    await sendButton.click();
    await expect.poll(() => pending).toBe(true);
    await input.fill('Next draft');
    release();
    await expect(page.locator('.message .body').getByText('First message',{exact:true})).toBeVisible();
    await expect(sendButton).toBeEnabled();
    await expect(input).toHaveValue('Next draft');
    await sendButton.click();
    await expect(page.locator('.message .body').getByText('Next draft',{exact:true})).toBeVisible();
    await expect(input).toHaveValue('');
  } finally {
    release?.();
    try { await browser?.close(); } finally { await stop(); }
  }
});

for (const [returnWhen, nextDraft] of [['after delivery', ''], ['before delivery', ''], ['before delivery with new text', 'Unsaved follow-up']]) {
  test(`a successful receipt settles only the sent draft when returning ${returnWhen}`, async () => {
    const {origin,ownerKey,stop} = await launch();
    let browser, release;
    try {
      browser = await chromium.launch({executablePath:process.env.AGENTCHAT_CHROMIUM||undefined});
      const page = await browser.newPage();
      await login(page, origin, ownerKey);
      let pending = false;
      const delayed = new Promise(resolve => { release = resolve; });
      const path = /\/api\/rooms\/[^/]+\/messages$/;
      await page.route(path, async route => {
        if (route.request().method() === 'POST') {
          pending = true;
          await delayed;
        }
        await route.continue();
      });

      const input = page.getByLabel('消息正文');
      await input.fill('Message already sent');
      await page.getByRole('button',{name:'发送',exact:true}).click();
      await expect.poll(() => pending).toBe(true);

      await page.getByRole('button',{name:'设置',exact:true}).click();
      await expect(input).toHaveCount(0);
      const visitChat = () => page.getByRole('button',{name:'群聊',exact:true}).click();
      const returnBeforeReceipt = returnWhen !== 'after delivery';
      if (returnBeforeReceipt) {
        await visitChat();
        await expect(input).toHaveValue('Message already sent');
        if (nextDraft) await input.fill(nextDraft);
      }
      const posted = page.waitForResponse(response => path.test(response.url()) &&
        response.request().method() === 'POST');
      release();
      const response = await posted;
      expect(response.ok()).toBe(true);
      await response.finished();

      if (!returnBeforeReceipt) await visitChat();
      await expect(page.locator('.message .body').getByText('Message already sent',{exact:true})).toBeVisible();
      await expect(input).toHaveValue(nextDraft);
    } finally {
      release?.();
      try { await browser?.close(); } finally { await stop(); }
    }
  });
}

test('two human accounts exchange, retract, transfer media and reconnect over live WebSocket', async () => {
  const {origin,ownerKey,voiceSource,stop} = await launch();
  let browser;
  try {
    browser=await chromium.launch({
      executablePath:process.env.AGENTCHAT_CHROMIUM||undefined,
      args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',
        '--use-file-for-fake-audio-capture='+voiceSource],
    });
    const aliceContext = await browser.newContext({permissions:['microphone']});
    const bobContext = await browser.newContext();
    await aliceContext.addInitScript(()=>{
      const NativeRecorder=globalThis.MediaRecorder;
      let recorder, nonemptyChunks=0;
      globalThis.MediaRecorder=class extends NativeRecorder {
        constructor(...args) {
          super(...args);
          recorder=this;
          nonemptyChunks=0;
          this.addEventListener('dataavailable',event=>{ if(event.data.size>0) nonemptyChunks++; });
        }
      };
      globalThis.pollEncodedVoiceForTest=()=>{
        if(recorder?.state==='recording'&&nonemptyChunks<2) recorder.requestData();
        return nonemptyChunks;
      };
    });
    const alice = await aliceContext.newPage();
    const bob = await bobContext.newPage();
    await login(alice,origin,ownerKey);
    await alice.getByRole('button',{name:'设置',exact:true}).click();
    await alice.getByRole('button',{name:'添加真人成员',exact:true}).click();
    await alice.getByLabel('真人显示名称').fill('Bob');
    await alice.getByRole('button',{name:'生成成员密钥',exact:true}).click();
    const bobKey = await alice.getByTestId('human-invitation').textContent();
    expect(bobKey).toBeTruthy();
    await alice.getByRole('button',{name:'隐藏成员密钥',exact:true}).click();
    await alice.getByRole('button',{name:'群聊',exact:true}).click();

    const wsReady = bob.waitForEvent('websocket',{predicate:socket=>new URL(socket.url()).pathname==='/ws'});
    await login(bob,origin,bobKey);
    const socket = await wsReady;
    const who = await bob.request.get(origin+'/api/session');
    expect((await who.json()).user).toMatchObject({name:'Bob',kind:'human'});
    expect((await aliceContext.request.get(origin+'/api/session').then(r=>r.json())).user.name).toBe('Alice');

    const frame = socket.waitForEvent('framereceived',{predicate:({payload})=>typeof payload==='string'&&JSON.parse(payload).type==='room.changed'});
    await send(alice,'第一条实时消息');
    expect(JSON.parse((await frame).payload)).toEqual({type:'room.changed',roomId:'general'});
    const aliceMessage = bob.locator('.message').filter({has:bob.getByText('第一条实时消息',{exact:true})});
    await expect(aliceMessage.getByText('Alice',{exact:true})).toBeVisible();
    await expect(aliceMessage.getByRole('button',{name:'撤回',exact:true})).toHaveCount(0);
    await send(bob,'Bob 回复了');
    await expect(alice.locator('.message').filter({hasText:'Bob 回复了'}).getByText('Bob',{exact:true})).toBeVisible();

    let releaseRetraction;
    const pendingRetraction = new Promise(resolve => { releaseRetraction=resolve; });
    let retractions=0;
    await alice.route('**/retract',async route=>{
      retractions++;
      await pendingRetraction;
      await route.continue();
    });
    const retract=alice.locator('.message').filter({hasText:'第一条实时消息'}).getByRole('button',{name:'撤回',exact:true});
    try {
      await retract.click();
      await expect.poll(()=>retractions).toBe(1);
      await send(bob,'撤回进行时收到另一条消息');
      await expect(alice.getByText('撤回进行时收到另一条消息',{exact:true})).toBeVisible();
      await expect(retract).toBeDisabled();
      expect(retractions).toBe(1);
    } finally { releaseRetraction(); }
    await expect(aliceMessage).toHaveCount(0);
    await expect(bob.getByText('消息已撤回',{exact:true})).toBeVisible();
    await bob.reload();
    await expect(bob.getByText('消息已撤回',{exact:true})).toBeVisible();
    await expect(bob.getByText('第一条实时消息',{exact:true})).toHaveCount(0);

    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSNsAAAAASUVORK5CYII=','base64');
    await alice.getByLabel('发送图片').setInputFiles({name:'proof.png',mimeType:'image/png',buffer:png});
    const image = bob.getByRole('img',{name:'proof.png'});
    await expect(image).toBeVisible();
    await expect.poll(()=>image.evaluate(img=>img.naturalWidth)).toBeGreaterThan(0);
    const payload = Buffer.from('agentchat independent IM fixture\n');
    await alice.getByLabel('发送文件').setInputFiles({name:'proof.txt',mimeType:'text/plain',buffer:payload});
    const saved = bob.waitForEvent('download');
    await bob.getByRole('link',{name:'下载 proof.txt'}).click();
    const download = await saved;
    expect(download.suggestedFilename()).toBe('proof.txt');
    expect(await readFile(await download.path())).toEqual(payload);

    await alice.getByRole('button',{name:'录制语音',exact:true}).click();
    await expect(alice.getByText('正在录音',{exact:true})).toBeVisible();
    // A visible recording label can precede the first encoded sample. Two
    // nonempty chunks from the native recorder mean more than a container header.
    await expect.poll(()=>alice.evaluate(()=>globalThis.pollEncodedVoiceForTest())).toBeGreaterThanOrEqual(2);
    await alice.getByRole('button',{name:'停止并发送语音',exact:true}).click();
    const voice = bob.locator('audio[aria-label="语音消息"]');
    await expect(voice).toBeVisible();
    await expect.poll(()=>voice.evaluate(el=>el.readyState)).toBeGreaterThan(0);
    expect(await voice.evaluate(async el=>{await el.play();return !el.paused;})).toBe(true);
    await expect.poll(()=>voice.evaluate(el=>el.currentTime)).toBeGreaterThan(0);

    // Force the running browser connection to close; reconnect to the real
    // server throughout. Only the one offline interval is controlled here.
    let routeSocket, reconnectAllowed = true;
    await bobContext.routeWebSocket(/\/ws$/, ws=>{
      if(!reconnectAllowed) { void ws.close(); return; }
      ws.connectToServer();
      routeSocket=ws;
    });
    await bob.reload();
    await expect.poll(()=>Boolean(routeSocket)).toBe(true);
    reconnectAllowed=false;
    await routeSocket.close();
    await send(alice,'断线期间的消息');
    await expect(bob.getByText('断线期间的消息',{exact:true})).toHaveCount(0);
    reconnectAllowed=true;
    await expect(bob.getByText('断线期间的消息',{exact:true})).toBeVisible();
  } finally {
    try { await browser?.close(); } finally { await stop(); }
  }
});

test('humans confirm friendship, exchange private messages and catch up across unread pages', async () => {
  const {origin,ownerKey,stop} = await launch();
  let browser;
  try {
    browser = await chromium.launch({executablePath:process.env.AGENTCHAT_CHROMIUM||undefined});
    const aliceContext = await browser.newContext();
    const bobContext = await browser.newContext();
    let socket, allowReconnect = true;
    await bobContext.routeWebSocket(/\/ws$/, route => {
      if (!allowReconnect) { void route.close(); return; }
      route.connectToServer();
      socket = route;
    });
    const alice = await aliceContext.newPage();
    const bob = await bobContext.newPage();
    await login(alice,origin,ownerKey);
    await alice.getByRole('button',{name:'设置',exact:true}).click();
    await alice.getByRole('button',{name:'添加真人成员',exact:true}).click();
    await alice.getByLabel('真人显示名称').fill('Bob');
    await alice.getByRole('button',{name:'生成成员密钥',exact:true}).click();
    const memberKey = await alice.getByTestId('human-invitation').textContent();
    expect(memberKey).toBeTruthy();
    await alice.getByRole('button',{name:'隐藏成员密钥',exact:true}).click();
    await alice.getByRole('button',{name:'群聊',exact:true}).click();
    await login(bob,origin,memberKey);
    await expect.poll(()=>Boolean(socket)).toBe(true);

    await alice.getByRole('button',{name:'联系人',exact:true}).click();
    await alice.getByRole('searchbox',{name:'搜索用户',exact:true}).fill('Bob');
    await alice.getByRole('button',{name:'搜索',exact:true}).click();
    await alice.getByRole('listitem').filter({hasText:'Bob'}).getByRole('button',{name:'发起好友申请',exact:true}).click();
    await expect(alice.getByRole('heading',{name:'发出的申请'})).toBeVisible();
    await expect(alice.getByRole('button',{name:'发消息',exact:true})).toHaveCount(0);

    await bob.getByRole('button',{name:'联系人',exact:true}).click();
    const acceptFriend=bob.getByRole('listitem').filter({hasText:'Alice'}).getByRole('button',{name:'接受好友申请',exact:true});
    await bob.route('**/api/contacts/accept', route=>route.fulfill({json:{person:{id:'other',status:'friend'}}}),{times:1});
    await acceptFriend.click();
    await expect(bob.getByRole('status').filter({hasText:'服务未返回当前联系人的好友回执'})).toBeVisible({timeout:2000});
    await expect(acceptFriend).toBeEnabled();
    await acceptFriend.click();
    await expect.poll(async () => (await alice.request.get(origin+'/api/contacts')).json()).toMatchObject({
      friends:[{name:'Bob'}],incoming:[],outgoing:[],
    });

    const directButton=bob.getByRole('listitem').filter({hasText:'Alice'}).getByRole('button',{name:'发消息',exact:true});
    await bob.route('**/api/direct', route=>route.fulfill({json:{room:{id:'dm-wrong',kind:'direct',name:'Wrong',peer:{id:'other'}}}}),{times:1});
    await directButton.click();
    await expect(bob.getByRole('status').filter({hasText:'服务未返回当前联系人的会话回执'})).toBeVisible({timeout:2000});
    await expect(bob.getByRole('heading',{name:'Wrong',exact:true})).toHaveCount(0);
    await directButton.click();
    await expect(bob.getByRole('heading',{name:'Alice',exact:true})).toBeVisible();
    const visibleRooms = async page => (await page.request.get(origin+'/api/rooms')).json().then(data=>data.rooms);
    const bobRooms = await visibleRooms(bob);
    const direct = bobRooms.find(room => room.kind === 'direct');
    expect(direct?.peer.name).toBe('Alice');
    await expect.poll(async () => (await visibleRooms(alice)).find(room => room.kind==='direct')?.id).toBe(direct.id);
    await alice.getByRole('button',{name:'Bob',exact:true}).click();
    await send(alice,'私聊起点');
    await bob.bringToFront();
    await expect(bob.locator('.message .body').getByText('私聊起点',{exact:true})).toBeVisible();

    await expect.poll(async () => (await visibleRooms(bob)).find(room=>room.id===direct.id)?.unread).toBe(0);
    // Bob is viewing General and must not clear unread for an unrelated DM.
    await bob.getByRole('button',{name:'General',exact:true}).click();
    await expect(bob.getByRole('heading',{name:'General',exact:true})).toBeVisible();
    allowReconnect = false;
    await socket.close();
    await alice.locator('.message').filter({hasText:'私聊起点'})
      .getByRole('button',{name:'撤回',exact:true}).click();
    await send(alice,'离线队列首条');
    // Use the same authorized HTTP endpoint for repeatable fixtures spanning two pages.
    for (let index=1; index<=122; index++) {
      const response = await alice.request.post(origin+'/api/rooms/'+direct.id+'/messages',{
        data:{body:'离线批次 '+index,clientRequestId:'offline-fixture-'+index},
      });
      expect(response.status()).toBe(201);
    }
    await send(alice,'离线队列末条');
    const directUnread = async () => (await visibleRooms(bob)).find(room=>room.id===direct.id)?.unread;
    await expect.poll(directUnread).toBe(124);
    allowReconnect = true;
    const bobDirect = bob.getByRole('button',{name:'Alice',exact:true});
    await expect(bobDirect).toHaveAccessibleDescription(/124/);
    await expect.poll(directUnread).toBe(124);
    await bob.bringToFront();
    await bobDirect.click();
    await expect(bob.getByText('消息已撤回',{exact:true})).toBeVisible();
    await expect(bob.locator('.message .body').getByText('私聊起点',{exact:true})).toHaveCount(0);
    await expect(bob.locator('.message .body').getByText('离线队列首条',{exact:true})).toHaveCount(1);
    await expect(bob.locator('.message .body').getByText('离线队列末条',{exact:true})).toHaveCount(1);
    await expect(bob.locator('.message .body').getByText(/^离线批次 /)).toHaveCount(122);
    await expect.poll(directUnread).toBe(0);
    await send(bob,'私聊已补齐');
    await expect(alice.locator('.message .body').getByText('私聊已补齐',{exact:true})).toBeVisible();
  } finally {
    try { await browser?.close(); } finally { await stop(); }
  }
});

for (const removalView of ['live','after mobile reconnect','while settings is open']) test(
  'three humans review invitations, transfer authority and remove access '+removalView,
  async () => {
  const offlineRemoval=removalView==='after mobile reconnect';
  const settingsRemoval=removalView==='while settings is open';
  async function phase(label, body) {
    console.info('group IM: '+label);
    return await test.step(label,body);
  }
  const {origin,ownerKey,stop} = await phase('start split application',launch);
  let browser, carolSocket, reconnectCarol=true;
  try {
    browser = await phase('start Chromium',()=>chromium.launch({
      executablePath:process.env.AGENTCHAT_CHROMIUM||undefined,timeout:9000,
    }));
    const [alice,bob,carol] = await phase('open three independent sessions',()=>Promise.all([1,2,3].map(async number => {
      const context=await browser.newContext();
      context.setDefaultTimeout(6000);
      if(offlineRemoval&&number===3) await context.routeWebSocket(/\/ws$/,route=>{
        if(!reconnectCarol) {void route.close();return;}
        route.connectToServer();
        carolSocket=route;
      });
      return context.newPage();
    })));
    const api = async (page,path,data) => {
      const response = data===undefined ? await page.request.get(origin+path,{timeout:5000}) : await page.request.post(origin+path,{data,timeout:5000});
      expect(response.ok(), path+' HTTP '+response.status()).toBe(true);
      return response.json();
    };
    const button = (page,name) => page.getByRole('button',{name,exact:true});
    const members = page => page.getByRole('region',{name:'群成员',exact:true});
    const person = (page,name) => members(page).getByRole('listitem').filter({hasText:name});
    const openMembers = async page => {
      await button(page,'成员').click();
      await expect(members(page)).toBeVisible();
    };
    const acceptInvitation = async (page, name) => {
      await button(page,'群聊邀请').click();
      await page.getByRole('listitem').filter({hasText:name}).getByRole('button',{name:'接受群聊邀请',exact:true}).click();
      await expect(page.getByRole('heading',{name,exact:true})).toBeVisible();
      await expect(button(page,'群聊邀请')).toHaveAttribute('aria-expanded','false');
    };
    const roomName = '蓝图讨论组';

    await phase('provision users and confirmed friendships',async ()=>{
      await login(alice,origin,ownerKey);
      const {human:bobIdentity,token:bobToken} = await api(alice,'/api/humans',{name:'Bob'});
      const {human:carolIdentity,token:carolToken} = await api(alice,'/api/humans',{name:'Carol'});
      await login(bob,origin,bobToken);
      await login(carol,origin,carolToken);
      await api(alice,'/api/contacts/request',{humanId:bobIdentity.id});
      await api(bob,'/api/contacts/accept',{humanId:'owner'});
      await api(bob,'/api/contacts/request',{humanId:carolIdentity.id});
      await api(carol,'/api/contacts/accept',{humanId:bobIdentity.id});

    });

    await phase('keyboard can remove an explicit mention before sending',async ()=>{
      expect((await api(alice,'/api/rooms/general/members')).members.map(item=>item.name)).toContain('Bob');
      const toggle=button(alice,'@ 选择成员');
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded','true');
      const bobChoice=alice.locator('#mention-picker').getByRole('button',{name:'@Bob',exact:true});
      await bobChoice.focus();
      await bobChoice.press('Enter');
      await expect(bobChoice).toHaveAttribute('aria-pressed','true');
      const remove=button(alice,'移除对 Bob 的提醒');
      await expect(remove).toBeVisible();
      await remove.focus();
      await remove.press('Enter');
      await expect(toggle).toBeFocused();
      await expect(bobChoice).toHaveAttribute('aria-pressed','false');
      await send(alice,'这条只作为群内普通消息。');
      const message=bob.locator('.message').filter({hasText:'这条只作为群内普通消息。'});
      await expect(message).toBeVisible();
      await expect(message.getByText('@Bob',{exact:true})).toHaveCount(0);
    });

    await phase('create room and accept initial invitation',async ()=>{
      await button(alice,'新建群聊').click();
      await alice.getByLabel('群聊名称',{exact:true}).fill(roomName);
      await alice.getByRole('checkbox',{name:'Bob',exact:true}).check();
      await button(alice,'创建').click();
      await expect(alice.getByRole('heading',{name:roomName,exact:true})).toBeVisible();
      const managedRoom = (await api(alice,'/api/rooms')).rooms.find(room=>room.name===roomName);
      expect(managedRoom?.managed).toBe(true);
      await expect(button(bob,roomName)).toHaveCount(0);
      if(removalView==='live') {
        // Hold the accepted group's details while Bob explicitly returns to General.
        const request=Promise.withResolvers(),release=Promise.withResolvers();
        const groupPath='/api/im/groups/'+encodeURIComponent(managedRoom.id);
        await bob.route('**'+groupPath,async route=>{
          const response=await route.fetch();
          request.resolve();
          await release.promise;
          await route.fulfill({response});
        },{times:1});
        try {
          await button(bob,'群聊邀请').click();
          await bob.getByRole('listitem').filter({hasText:roomName}).getByRole('button',{name:'接受群聊邀请',exact:true}).click();
          await request.promise;
          await button(bob,'General').click();
          await bob.getByLabel('消息正文').fill('留在原会话的草稿');
          const refreshed=bob.waitForResponse(response=>new URL(response.url()).pathname==='/api/im/group-invites');
          release.resolve();
          expect((await refreshed).ok()).toBe(true);
          await expect(bob.getByRole('heading',{name:'General',exact:true})).toBeVisible();
          await expect(bob.getByLabel('消息正文')).toHaveValue('留在原会话的草稿');
          await expect(button(bob,'群聊邀请')).toHaveAttribute('aria-expanded','true');
          await expect(button(bob,'接受群聊邀请')).toHaveCount(0);
          await button(bob,'群聊邀请').click();
          await button(bob,roomName).click();
          await expect(bob.getByRole('heading',{name:roomName,exact:true})).toBeVisible();
        } finally {release.resolve();}
      } else {
        await acceptInvitation(bob,roomName);
      }

    });

    await phase('regular member submits reviewed invitation',async ()=>{
      await openMembers(bob);
      await expect(person(bob,'Bob').getByText('成员',{exact:true})).toBeVisible();
      let finishContacts;
      let startedContacts;
      const releaseContacts=new Promise(resolve=>{finishContacts=resolve;});
      const contactsStarted=new Promise(resolve=>{startedContacts=resolve;});
      await bob.route('**/api/contacts',async route=>{
        startedContacts();
        await releaseContacts;
        await route.continue();
      },{times:1});
      try {
        await button(bob,'邀请好友').click();
        await contactsStarted;
        await expect(bob.getByText('正在载入好友…',{exact:true})).toBeVisible();
        await button(bob,'成员').click();
        await expect(members(bob)).toBeHidden();
        const received=bob.waitForResponse(response=>new URL(response.url()).pathname==='/api/contacts');
        finishContacts();
        expect((await received).ok()).toBe(true);
        await openMembers(bob);
        await bob.getByLabel('选择好友',{exact:true}).selectOption({label:'Carol'});
      } finally { finishContacts(); }
      await button(bob,'发送邀请').click();
      await button(carol,'群聊邀请').click();
      await expect(button(carol,'接受群聊邀请')).toHaveCount(0);
      await button(carol,'群聊邀请').click();
      await expect(button(carol,roomName)).toHaveCount(0);

    });

    await phase('owner approves and guest accepts',async ()=>{
      await openMembers(alice);
      await alice.getByRole('listitem').filter({hasText:/Bob.*Carol/}).getByRole('button',{name:'批准邀请',exact:true}).click();
      await acceptInvitation(carol,roomName);
      await openMembers(carol);
      await expect(person(carol,'Carol').getByText('成员',{exact:true})).toBeVisible();
      await expect(button(carol,'批准邀请')).toHaveCount(0);
      await expect(button(carol,'发布公告')).toHaveCount(0);

    });

    await phase('publish announcement and promote admin',async ()=>{
      await alice.getByLabel('公告内容',{exact:true}).fill('周五晚冻结接口。');
      await button(alice,'发布公告').click();
      await expect(carol.getByText('周五晚冻结接口。',{exact:true})).toBeVisible();
      await person(alice,'Bob').getByRole('button',{name:'设为管理员',exact:true}).click();
      await expect(person(bob,'Bob').getByText('管理员',{exact:true})).toBeVisible();
      await expect(person(bob,'Alice').getByRole('button',{name:'移出群聊',exact:true})).toHaveCount(0);
      await expect(person(bob,'Carol').getByRole('button',{name:'移出群聊',exact:true})).toBeVisible();

    });

    await phase('transfer ownership',async ()=>{
      const transfer=person(alice,'Bob').getByRole('button',{name:'转让群主',exact:true});
      await transfer.focus();
      await transfer.press('Enter');
      const cancel=alice.locator('.group-confirm').getByRole('button',{name:'取消',exact:true});
      await expect(cancel).toBeFocused();
      await cancel.press('Enter');
      await expect(transfer).toBeFocused();
      await expect(person(alice,'Alice').getByText('群主',{exact:true})).toBeVisible();
      await transfer.press('Enter');
      await expect(cancel).toBeFocused();
      await button(alice,'成员').click();
      await expect(cancel).toBeHidden();
      await openMembers(alice);
      await expect(cancel).toHaveCount(0);
      await transfer.focus();
      await transfer.press('Enter');
      await button(alice,'确认转让').click();
      await expect(person(bob,'Bob').getByText('群主',{exact:true})).toBeVisible();
      await expect(person(alice,'Alice').getByText('成员',{exact:true})).toBeVisible();
      await expect(alice.getByRole('button',{name:'设为管理员',exact:true})).toHaveCount(0);

    });

    await phase('remove member and verify live access updates',async ()=>{
      if(!offlineRemoval&&!settingsRemoval) {
        await button(carol,roomName).focus();
        await expect(button(carol,roomName)).toBeFocused();
      }
      if(offlineRemoval) {
        await carol.setViewportSize({width:390,height:844});
        await expect(carol.locator('.chat')).toHaveAttribute('data-mobile','conversation');
        await expect.poll(()=>Boolean(carolSocket)).toBe(true);
        reconnectCarol=false;
        await carolSocket.close();
      }
      if(settingsRemoval) {
        const storedRoom=await button(carol,roomName).getAttribute('data-room');
        expect(storedRoom).toBeTruthy();
        await expect.poll(()=>carol.evaluate(()=>localStorage.getItem('workspace.room'))).toBe(storedRoom);
        await button(carol,'设置').click();
        await expect(carol.getByRole('heading',{name:'设置',exact:true})).toBeVisible();
      }
      await person(bob,'Carol').getByRole('button',{name:'移出群聊',exact:true}).click();
      await button(bob,'确认移出').click();
      if(settingsRemoval) {
        await expect.poll(()=>carol.evaluate(()=>localStorage.getItem('workspace.room'))).toBe('');
        await expect(carol.getByRole('heading',{name:'设置',exact:true})).toBeVisible();
        await button(carol,'群聊').click();
        await expect(carol.locator('.chat')).toHaveAttribute('data-mobile','rooms');
      }
      if(offlineRemoval) {
        await expect(person(bob,'Carol')).toHaveCount(0);
        await expect(carol.locator('.room-rows button').filter({hasText:roomName})).toHaveCount(1);
        reconnectCarol=true;
        await expect(carol.locator('.chat')).toHaveAttribute('data-mobile','rooms');
        await expect.poll(()=>carol.evaluate(()=>localStorage.getItem('workspace.room')))
          .toBe(await button(carol,'General').getAttribute('data-room'));
      }
      await expect(button(carol,roomName)).toHaveCount(0);
      if(!offlineRemoval&&!settingsRemoval) await expect(button(carol,'General')).toBeFocused();
      await expect(carol.getByText('周五晚冻结接口。',{exact:true})).toHaveCount(0);
      if(offlineRemoval) await button(carol,'General').click();
      await expect(carol.getByRole('heading',{name:'General',exact:true})).toBeVisible();
      await send(bob,'交接完成，继续讨论。');
      await expect(alice.locator('.message .body').getByText('交接完成，继续讨论。',{exact:true})).toBeVisible();
    });

  } finally {
    try { await phase('close Chromium',()=>browser?.close()); }
    finally { await phase('stop split application',stop); }
  }
});

test('an expired attachment session returns to login without submitting the file again', async () => {
  const {origin,ownerKey,stop}=await launch();
  let browser;
  try {
    browser=await chromium.launch({executablePath:process.env.AGENTCHAT_CHROMIUM||undefined});
    const page=await browser.newPage();
    await login(page,origin,ownerKey);
    let uploads=0;
    await page.route('**/attachments',async route=>{
      const request=route.request();
      if(request.method()!=='POST') return route.continue();
      uploads++;
      // Send only this request without a session to the real gateway. Other
      // background reads cannot win the race and trigger login independently.
      const original=request.headers();
      const headers={origin};
      for(const name of ['content-type','x-agentchat-media-kind','x-agentchat-file-name','x-agentchat-request-id']) {
        headers[name]=original[name];
      }
      const response=await fetch(request.url(),{method:'POST',headers,body:request.postDataBuffer()});
      await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
    });
    const expired=page.waitForResponse(response=>response.url().endsWith('/attachments')&&response.request().method()==='POST');
    await page.getByLabel('发送文件',{exact:true}).setInputFiles({
      name:'会议笔记.txt',mimeType:'text/plain',buffer:Buffer.from('synthetic meeting notes'),
    });
    expect((await expired).status()).toBe(401);
    await expect(page.getByText('登录已失效，请重新登录。',{exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'重试附件',exact:true})).toHaveCount(0);
    await page.getByLabel('访问密钥').fill(ownerKey);
    await page.getByRole('button',{name:'登录',exact:true}).click();
    await expect(page.getByRole('heading',{name:'General',exact:true})).toBeVisible();
    expect(uploads).toBe(1);
    await expect(page.locator('.message').getByText('会议笔记.txt',{exact:true})).toHaveCount(0);
  } finally {
    try { await browser?.close(); } finally { await stop(); }
  }
});

for (const lostReceipt of ['network error', 'empty success', 'unrelated attachment']) {
test('retry after an attachment '+lostReceipt+' keeps one downloadable message', async () => {
  const {origin,ownerKey,stop}=await launch();
  let browser;
  try {
    browser=await chromium.launch({executablePath:process.env.AGENTCHAT_CHROMIUM||undefined});
    const page=await browser.newPage();
    await login(page,origin,ownerKey);
    const ids=[], upstreamStatuses=[];
    await page.route('**/attachments',async route=>{
      if(route.request().method()!=='POST') return route.continue();
      ids.push(route.request().headers()['x-agentchat-request-id']);
      const response=await route.fetch();
      upstreamStatuses.push(response.status());
      if(ids.length===1 && lostReceipt==='empty success') {
        await route.fulfill({response,json:{}});
      } else if(ids.length===1 && lostReceipt==='unrelated attachment') {
        const json=await response.json();
        json.message.attachment.name='同会话另一文件.txt';
        await route.fulfill({response,json});
      } else if(ids.length===1) {
        await response.dispose();
        await route.abort('failed');
      } else await route.fulfill({response});
    });
    const bytes=Buffer.from('synthetic study notes for attachment retry');
    await page.getByLabel('发送文件',{exact:true}).setInputFiles({name:'复习笔记.txt',mimeType:'text/plain',buffer:bytes});
    const retry=page.getByRole('button',{name:'重试附件：复习笔记.txt',exact:true});
    const independent=lostReceipt==='network error';
    await expect(retry).toBeVisible();
    if(independent) {
      await page.getByLabel('发送文件',{exact:true}).setInputFiles({
        name:'独立附件.txt',mimeType:'text/plain',buffer:Buffer.from('another file'),
      });
      await expect(page.getByRole('link',{name:'下载 独立附件.txt',exact:true})).toBeVisible();
    }
    await expect(retry).toBeVisible();
    // The first write can already be visible via WebSocket; wait for the retry HTTP receipt itself.
    const [receipt]=await Promise.all([
      page.waitForResponse(response=>response.url().endsWith('/attachments')&&response.request().method()==='POST'),
      retry.press('Enter'),
    ]);
    expect(receipt.status()).toBe(201);
    await receipt.finished();
    await page.unrouteAll({behavior:'wait'});
    const link=page.getByRole('link',{name:'下载 复习笔记.txt',exact:true});
    await expect(retry).toHaveCount(0);
    await expect(page.getByRole('textbox',{name:'消息正文'})).toBeFocused({timeout:2000});
    await expect(link).toHaveCount(1);
    expect(ids).toHaveLength(independent?3:2);
    expect(ids[0]).toBeTruthy();
    expect(ids.at(-1)).toBe(ids[0]);
    if(independent) expect(ids[1]).not.toBe(ids[0]);
    expect(upstreamStatuses).toEqual(ids.map(()=>201));
    const response=await page.request.get(new URL(await link.getAttribute('href'),origin).href);
    expect(response.ok()).toBe(true);
    expect(await response.body()).toEqual(bytes);
  } finally {
    try { await browser?.close(); } finally { await stop(); }
  }
});
}

test('an expired retraction asks for login and does not repeat the action', async () => {
  const {origin,ownerKey,stop}=await launch();
  let browser;
  try {
    browser=await chromium.launch({executablePath:process.env.AGENTCHAT_CHROMIUM||undefined});
    const page=await browser.newPage();
    await login(page,origin,ownerKey);
    const body='登录过期前保存的合成消息';
    await send(page,body);
    let retractions=0;
    await page.route('**/retract',async route=>{
      retractions++;
      await route.fulfill({status:401,json:{error:'Session expired'}});
    });
    const original=page.locator('.message').filter({hasText:body});
    await original.getByRole('button',{name:'撤回',exact:true}).click();
    await expect(page.getByText('登录已失效，请重新登录。',{exact:true})).toBeVisible({timeout:5000});
    await page.getByLabel('访问密钥').fill(ownerKey);
    await page.getByRole('button',{name:'登录',exact:true}).click();
    await expect(original.locator('.body').getByText(body,{exact:true})).toBeVisible();
    expect(retractions).toBe(1);
  } finally {
    try { await browser?.close(); } finally { await stop(); }
  }
});

for (const shape of ['scalar','unrelated']) {
  test('a '+shape+' retraction receipt is shown as unconfirmed, and the user can retry', async () => {
    const {origin,ownerKey,stop}=await launch();
    let browser;
    try {
      browser=await chromium.launch({executablePath:process.env.AGENTCHAT_CHROMIUM||undefined});
      const page=await browser.newPage();
      await login(page,origin,ownerKey);
      const body='撤回回执不完整时保留的合成消息';
      await send(page,body);
      let attempts=0;
      const malformed=async route=>{
        attempts++;
        await route.fulfill({status:200,json:shape==='scalar'?true:{message:{id:'different-message',roomId:'general',retractedAt:'2026-12-14T00:00:00Z'}}});
      };
      await page.route('**/retract',malformed);
      const original=page.locator('.message').filter({hasText:body});
      const action=original.getByRole('button',{name:'撤回',exact:true});
      await action.click();
      await expect(page.getByText(shape==='scalar'?'未能撤回消息：服务返回了无法读取的内容':'未能撤回消息：服务未返回这条消息的撤回回执',{exact:true})).toBeVisible();
      await expect(original.locator('.body').getByText(body,{exact:true})).toBeVisible();
      await expect(action).toBeEnabled();
      expect(attempts).toBe(1);
      await page.unroute('**/retract',malformed);
      await action.click();
      await expect(page.getByText('消息已撤回',{exact:true})).toBeVisible();
    } finally {
      try { await browser?.close(); } finally { await stop(); }
    }
  });
}

for(const receiptKind of ['lost','same-room stale']) test(`a ${receiptKind} text send receipt preserves the draft and a real retry does not duplicate the message`, async () => {
  const {origin,ownerKey,stop}=await launch();
  let browser;
  try {
    browser=await chromium.launch({executablePath:process.env.AGENTCHAT_CHROMIUM||undefined});
    const page=await browser.newPage();
    await login(page,origin,ownerKey);
    const body='回执丢失后重试的合成消息';
    const input=page.getByLabel('消息正文');
    const ids=[];
    await page.route('**/api/rooms/*/messages',async route=>{
      if(route.request().method()!=='POST') return route.continue();
      ids.push(route.request().postDataJSON().clientRequestId);
      if(ids.length!==1) return route.continue();
      const result=await route.fetch();
      expect(result.ok()).toBeTruthy();
      const {message}=await result.json();
      const json=receiptKind==='lost'?{}:{message:{...message,id:'older-message',body:'同一会话里早先发送的另一条消息'}};
      await route.fulfill({response:result,json});
    });
    await input.fill(body);
    await page.getByRole('button',{name:'发送',exact:true}).click();
    await expect(page.getByText(/未确认发送：/)).toBeVisible();
    await expect(input).toHaveValue(body);
    await page.getByRole('button',{name:'发送',exact:true}).click();
    await expect(input).toHaveValue('');
    await expect(page.locator('.message .body').getByText(body,{exact:true})).toHaveCount(1);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBeTruthy();
    expect(ids[1]).toBe(ids[0]);
  } finally {
    try { await browser?.close(); } finally { await stop(); }
  }
});

test('a partial room list after reconnect preserves the open group and draft', async () => {
  const {origin,ownerKey,stop}=await launch();
  let browser;
  try {
    browser=await chromium.launch({executablePath:process.env.AGENTCHAT_CHROMIUM||undefined});
    const context=await browser.newContext();
    let socket,connections=0;
    await context.routeWebSocket(/\/ws$/,route=>{
      route.connectToServer();
      socket=route;
      connections++;
    });
    const page=await context.newPage();
    await login(page,origin,ownerKey);
    await expect.poll(()=>connections).toBeGreaterThan(0);
    const group='重连验收小组';
    await page.getByRole('button',{name:'新建群聊',exact:true}).click();
    await page.getByLabel('群聊名称').fill(group);
    await page.getByRole('button',{name:'创建',exact:true}).click();
    const heading=page.getByRole('heading',{name:group,exact:true});
    await expect(heading).toBeVisible();
    const draft='这条消息还没有发送';
    await page.getByLabel('消息正文').fill(draft);

    const previous=connections;
    const general=await page.getByRole('button',{name:'General',exact:true}).getAttribute('data-room');
    let recovering=false;
    await page.route(origin+'/api/rooms',async route=>{
      if(connections<=previous||recovering||route.request().method()!=='GET') return route.continue();
      await route.fulfill({status:200,json:{rooms:[{id:general,name:'General'},{name:'尚未载入的会话'}]}});
    });
    const partialResponse=page.waitForResponse(async response=>
      response.url()===origin+'/api/rooms'&&response.request().method()==='GET'&&
      (await response.json()).rooms?.some(room=>room.name==='尚未载入的会话'));
    await socket.close();
    await (await partialResponse).finished();
    await expect(page.getByText('会话列表未刷新，仍显示上次加载的会话。',{exact:true})).toBeVisible();
    await expect(heading).toBeVisible();
    await expect(page.getByLabel('消息正文')).toHaveValue(draft);
    await expect(page.getByRole('button',{name:'尚未载入的会话',exact:true})).toHaveCount(0);
    const retry=page.getByRole('button',{name:'重试会话列表',exact:true});
    recovering=true;
    await retry.focus();
    await retry.press('Enter');
    await expect(retry).toBeHidden();
    await expect(page.getByRole('button',{name:group,exact:true})).toBeFocused();
    await expect(page.getByLabel('消息正文')).toHaveValue(draft);

    await page.getByRole('button',{name:'发送',exact:true}).click();
    await expect(page.locator('.message .body').getByText(draft,{exact:true})).toBeVisible();
  } finally {
    try {await browser?.close();}
    finally {await stop();}
  }
});

test('late group creation does not replace the conversation the user selected', async () => {
  const button=(page,name)=>page.getByRole('button',{name,exact:true});
  const {origin,ownerKey,stop}=await launch();
  let browser;
  let release;
  try {
    browser=await chromium.launch({executablePath:process.env.AGENTCHAT_CHROMIUM||undefined});
    const page=await browser.newPage();
    await login(page,origin,ownerKey);
    const kept='正在看的群';
    await button(page,'新建群聊').click();
    await page.getByLabel('群聊名称').fill(kept);
    await button(page,'创建').click();
    await expect(page.getByRole('heading',{name:kept,exact:true})).toBeVisible();
    const delayed='稍后建好的群';
    let held;
    const responseHeld=new Promise(resolve=>{held=resolve;});
    const allowResponse=new Promise(resolve=>{release=resolve;});
    await page.route(origin+'/api/im/groups',async route=>{
      const response=await route.fetch();
      held();
      await allowResponse;
      await route.fulfill({response});
    },{times:1});
    await button(page,'新建群聊').click();
    await page.getByLabel('群聊名称').fill(delayed);
    await button(page,'创建').click();
    await responseHeld;
    await button(page,'General').click();
    const general=page.getByRole('heading',{name:'General',exact:true});
    await expect(general).toBeVisible();
    await page.getByLabel('消息正文').fill('切换后保留的草稿');
    release();
    await expect(button(page,delayed)).toBeVisible();
    await expect(general).toBeVisible({timeout:3000});
    await expect(page.getByLabel('消息正文')).toHaveValue('切换后保留的草稿');
    await button(page,delayed).click();
    await expect(page.getByRole('heading',{name:delayed,exact:true})).toBeVisible();
  } finally {
    release?.();
    try {await browser?.close();} finally {await stop();}
  }
});

test('a withdrawn entry hides stale mentions, reply and media from the history view', async () => {
  const {origin,ownerKey,stop}=await launch();
  let browser;
  try {
    browser=await chromium.launch({executablePath:process.env.AGENTCHAT_CHROMIUM||undefined});
    const page=await browser.newPage();
    await login(page,origin,ownerKey);
    const parent=await page.evaluate(async()=>{
      const response=await fetch('/api/rooms/general/messages',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({clientRequestId:'tombstone-parent',body:'保留原消息',mentions:[]}),
      });
      if(!response.ok) throw Error('Could not create the parent message');
      return (await response.json()).message.id;
    });
    const id=await page.evaluate(async replyTo=>{
      const response=await fetch('/api/rooms/general/messages',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({clientRequestId:'tombstone-child',body:'已撤回正文',mentions:[],replyTo}),
      });
      if(!response.ok) throw Error('Could not create the reply');
      const {message}=await response.json();
      const withdrawn=await fetch('/api/rooms/general/messages/'+encodeURIComponent(message.id)+'/retract',{
        method:'POST',headers:{'Content-Type':'application/json'},body:'{}',
      });
      if(!withdrawn.ok) throw Error('Could not withdraw the reply');
      return message.id;
    },parent);
    await page.route('**/api/rooms/general/messages?**',async route=>{
      const result=await route.fetch();
      const json=await result.json();
      for(const message of json.messages){
        if(message.id===id) Object.assign(message,{body:'历史缓存的旧正文',mentions:['old-recipient'],
          attachment:{kind:'image',name:'历史缓存的旧图.png'}});
      }
      await route.fulfill({response:result,json});
    });
    await page.reload();
    const row=page.locator('.message[data-message="'+id+'"]');
    await expect(row.getByText('消息已撤回')).toBeVisible();
    await expect(row.getByText('回复消息')).toHaveCount(0);
    await expect(row.getByText('@old-recipient')).toHaveCount(0);
    await expect(row.getByText('历史缓存的旧正文')).toHaveCount(0);
    await expect(row.getByRole('img')).toHaveCount(0);
    await expect(row.getByRole('button')).toHaveCount(0);
  } finally {
    try {await browser?.close();} finally {await stop();}
  }
});

test('an older device list cannot hide a newly registered device', async () => {
  const {origin, ownerKey, stop} = await launch();
  let browser, release;
  try {
    browser = await chromium.launch({executablePath:process.env.AGENTCHAT_CHROMIUM||undefined});
    const page = await browser.newPage();
    await login(page, origin, ownerKey);
    await page.getByRole('button', {name:'Agent 与设备', exact:true}).click();
    await page.getByRole('button', {name:'设备', exact:true}).click();
    const refresh = page.getByRole('button', {name:'刷新设备', exact:true});
    let snapshotReady = false;
    const delayed = new Promise(resolve => { release = resolve; });
    await page.route('**/api/hosts', async route => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      expect(await response.json()).toEqual({hosts:[]});
      snapshotReady = true;
      await delayed;
      await route.fulfill({response});
    });
    await refresh.click();
    await expect.poll(() => snapshotReady).toBe(true);
    await page.getByText('登记新设备', {exact:true}).click();
    await page.getByLabel('设备名称').fill('验收设备');
    await page.getByRole('button', {name:'登记设备', exact:true}).click();
    const device = page.getByRole('heading', {name:'验收设备', exact:true});
    await expect(device).toBeVisible();
    release();
    await expect(refresh).toBeEnabled();
    await expect(device).toBeVisible();
  } finally {
    release?.();
    try { await browser?.close(); } finally { await stop(); }
  }
});

test('device list keeps existing rows on an incomplete refresh and recovers on retry', async () => {
  const {origin, ownerKey, stop} = await launch();
  let browser;
  try {
    browser = await chromium.launch({executablePath:process.env.AGENTCHAT_CHROMIUM||undefined});
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await login(page, origin, ownerKey);
    await page.getByRole('button',{name:'Agent 与设备',exact:true}).click();
    await page.getByRole('button',{name:'设备',exact:true}).click();
    await page.getByText('登记新设备',{exact:true}).click();
    await page.getByLabel('设备名称').fill('回归验收设备');
    await page.getByRole('button',{name:'登记设备',exact:true}).click();
    const device = page.getByRole('heading',{name:'回归验收设备',exact:true});
    const refresh = page.getByRole('button',{name:'刷新设备',exact:true});
    const notice = page.getByText('无法读取设备列表。',{exact:true});
    await expect(device).toBeVisible();
    await page.route('**/api/hosts', route => {
      if (route.request().method() !== 'GET') return route.continue();
      return route.fulfill({status:200,json:{}});
    });
    await refresh.click();
    await expect(notice).toBeVisible();
    await expect(device).toBeVisible();
    await expect(refresh).toBeEnabled();
    await page.unroute('**/api/hosts');
    await refresh.click();
    await expect(notice).toHaveCount(0);
    await expect(device).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    try { await browser?.close(); } finally { await stop(); }
  }
});

test('initial device inventory failure does not block the Agent tab or device retry', async () => {
  const {origin, ownerKey, stop} = await launch();
  let browser;
  try {
    browser = await chromium.launch({executablePath:process.env.AGENTCHAT_CHROMIUM||undefined});
    const page = await browser.newPage();
    await login(page, origin, ownerKey);
    await page.route('**/api/hosts', route => route.fulfill({status:200,json:{}}));
    await page.getByRole('button',{name:'Agent 与设备',exact:true}).click();
    await expect(page.getByText('添加 Agent',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'设备',exact:true}).click();
    const error = page.getByText('无法读取设备列表。',{exact:true});
    const empty = page.getByText('暂无已登记设备。',{exact:true});
    await expect(error).toBeVisible();
    await expect(empty).toHaveCount(0);
    await page.unroute('**/api/hosts');
    await page.getByRole('button',{name:'刷新设备',exact:true}).click();
    await expect(error).toHaveCount(0);
    await expect(empty).toBeVisible();
  } finally {
    try { await browser?.close(); } finally { await stop(); }
  }
});

test('device check retries an incomplete success receipt without queuing twice', async () => {
  const {origin, ownerKey, stop} = await launch();
  let browser;
  try {
    browser = await chromium.launch({executablePath:process.env.AGENTCHAT_CHROMIUM||undefined});
    const page = await browser.newPage();
    await login(page, origin, ownerKey);
    await page.getByRole('button',{name:'Agent 与设备',exact:true}).click();
    await page.getByRole('button',{name:'设备',exact:true}).click();
    await page.getByText('登记新设备',{exact:true}).click();
    await page.getByLabel('设备名称').fill('回执验收设备');
    await page.getByRole('button',{name:'登记设备',exact:true}).click();
    const secret = page.locator('.device-secret .secret');
    await expect(secret).toBeVisible();
    const token = await secret.textContent();
    await page.getByRole('button',{name:'忘记此密钥',exact:true}).click();
    const heartbeat = await page.request.post(origin + '/api/host/heartbeat',{
      headers:{Authorization:'Bearer ' + token,Origin:origin},data:{},
    });
    expect(heartbeat.status()).toBe(200);
    await page.getByRole('button',{name:'刷新设备',exact:true}).click();
    await page.getByText('连接详情',{exact:true}).click();
    const request = page.getByRole('button',{name:'请求只读检查',exact:true});
    const submissions = [];
    let historyPath;
    await page.route('**/api/hosts/*/status-checks', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      historyPath = route.request().url();
      submissions.push(route.request().postDataJSON().clientRequestId);
      const response = await route.fetch();
      if (submissions.length === 1) return route.fulfill({status:response.status(),json:{check:{}}});
      return route.fulfill({response});
    });
    await request.click();
    const uncertain = page.getByText(/^未确认创建检查：/);
    await expect(uncertain).toBeVisible();
    const first = await page.request.get(historyPath);
    expect(first.status()).toBe(200);
    const {checks:[queued,...others]} = await first.json();
    expect(queued.status).toBe('pending');
    expect(others).toEqual([]);
    await request.click();
    await expect(uncertain).toHaveCount(0);
    await expect(page.locator('.badge').getByText('等待设备领取',{exact:true})).toHaveCount(1);
    expect(submissions).toHaveLength(2);
    expect(submissions[0]).toBeTruthy();
    expect(submissions[1]).toBe(submissions[0]);
    const second = await page.request.get(historyPath);
    expect(second.status()).toBe(200);
    expect((await second.json()).checks.map(check=>check.id)).toEqual([queued.id]);
    const previous = page.locator('.badge').getByText('等待设备领取',{exact:true});
    const refresh = page.getByRole('button',{name:'刷新回执',exact:true});
    const failure = page.getByText(/^无法读取状态检查：/);
    await page.route(historyPath, route => route.fulfill({status:200,json:{checks:[{}]}}));
    await refresh.click();
    await expect(failure).toBeVisible();
    await expect(previous).toHaveCount(1);
    await page.unroute(historyPath);
    await refresh.click();
    await expect(failure).toHaveCount(0);
    await expect(previous).toHaveCount(1);

    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const details = page.getByText('连接详情',{exact:true});
    await details.click();
    await page.route(historyPath, route => route.abort('failed'));
    await details.click();
    await expect(failure).toBeVisible();
    await expect(previous).toHaveCount(1);
    await details.click();
    await page.unroute(historyPath);
    await details.click();
    await expect(failure).toHaveCount(0);
    await expect(previous).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    try { await browser?.close(); } finally { await stop(); }
  }
});

test('a visible chat receives new messages through HTTP when the WebSocket cannot connect', async () => {
  const {origin,ownerKey,stop}=await launch();
  let browser;
  try {
    browser=await chromium.launch({executablePath:process.env.AGENTCHAT_CHROMIUM||undefined});
    const page=await browser.newPage();
    let blocked=0;
    await page.routeWebSocket(/\/ws$/,route=>{blocked++; return route.close();});
    const firstHistory=page.waitForResponse(response=>
      new URL(response.url()).pathname==='/api/rooms/general/messages'&&response.ok());
    await login(page,origin,ownerKey);
    await (await firstHistory).finished();
    await expect.poll(()=>blocked).toBeGreaterThan(0);
    const composer=page.getByLabel('消息正文');
    const draft='断线期间保留的草稿';
    await page.route(/\/api\/rooms\/general\/messages$/, route=>
      route.request().method()==='POST'
        ? route.fulfill({status:503,json:{error:'发送回执暂不可用'}}) : route.continue());
    await composer.fill(draft);
    await page.getByRole('button',{name:'发送',exact:true}).click();
    const sendWarning=page.getByText(/未确认发送：发送回执暂不可用/);
    await expect(sendWarning).toBeVisible();
    let failHistory=true;
    await page.route(/\/api\/rooms\/general\/messages\?/, route=>
      failHistory ? route.fulfill({status:503,json:{error:'历史暂不可用'}}) : route.continue());
    const historyWarning=page.getByText('消息未刷新：历史暂不可用',{exact:true});
    await expect(historyWarning).toBeVisible({timeout:12000});
    await expect(sendWarning).toBeVisible();
    failHistory=false;
    const incoming='WebSocket 断线期间的新消息';
    const saved=await page.request.post(origin+'/api/rooms/general/messages',{
      data:{clientRequestId:'http-fallback-message',body:incoming,mentions:[]},
    });
    expect(saved.ok()).toBeTruthy();
    await expect(page.locator('.message .body').getByText(incoming,{exact:true})).toBeVisible({timeout:12000});
    await expect(historyWarning).toBeHidden();
    await expect(sendWarning).toBeVisible();
    await expect(composer).toHaveValue(draft);
  } finally {
    try {await browser?.close();} finally {await stop();}
  }
});
