import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createWorkspaceServer} from '../../server/index.mjs';
import {openWorkspace} from '../../server/workspace.mjs';
import {createImRealtime} from '../../server/im-realtime.mjs';
import {localImStorage} from '../../server/im-attachments.mjs';
import {validate} from '../index.mjs';

test('normal file upload metadata, bytes, HEAD and retry conform to the attachment contract',{timeout:7000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'agentchat-contract-'));
  const store=openWorkspace(':memory:','Owner');
  const token=randomBytes(32).toString('hex');
  const server=createWorkspaceServer({store,ownerToken:token,webDir:null,imObjects:localImStorage(dir),createRealtime:createImRealtime});
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(async()=>{server.stopImRealtime();await new Promise(resolve=>server.close(resolve));store.close();await rm(dir,{recursive:true,force:true});});
  const origin='http://127.0.0.1:'+server.address().port;
  const login=await fetch(origin+'/api/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({token})});
  assert.equal(login.status,200);
  const Cookie=login.headers.get('set-cookie').split(';')[0];
  const base=origin+'/api/rooms/general';
  const bytes=Buffer.from('synthetic file contents');
  async function send(){
    const result=await fetch(base+'/attachments',{method:'POST',headers:{Origin:origin,Cookie,'Content-Type':'text/plain','X-AgentChat-Media-Kind':'file','X-AgentChat-File-Name':'sample.txt','X-AgentChat-Request-Id':'file1'},body:bytes});
    assert.equal(result.status,201);
    const receipt=await result.json();
    const report=validate('MessageReceipt',receipt);
    assert.equal(report.valid,true,JSON.stringify(report.errors));
    return receipt.message;
  }
  const message=await send();
  assert.equal((await send()).id,message.id);
  assert.equal(message.attachment.size,bytes.length);
  const url=base+'/messages/'+message.id+'/attachment';
  const downloaded=await fetch(url,{headers:{Cookie}});
  assert.equal(downloaded.status,200);
  assert.equal(downloaded.headers.get('content-type'),'application/octet-stream');
  assert.equal(Number(downloaded.headers.get('content-length')),bytes.length);
  assert.match(downloaded.headers.get('content-disposition'),/^attachment;/);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),bytes);
  const head=await fetch(url,{method:'HEAD',headers:{Cookie}});
  assert.equal(head.status,200);
  assert.equal(head.headers.get('content-length'),String(bytes.length));
  assert.equal((await head.arrayBuffer()).byteLength,0);
});
