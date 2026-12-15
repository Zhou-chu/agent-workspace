import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalStorage, MAX_OBJECT_BYTES } from '../index.mjs';

test('local storage exposes a frozen byte-store interface for valid configuration', () => {
  const adapter = createLocalStorage({ directory: 'fixture-store' });
  assert.equal(Object.isFrozen(adapter), true);
  assert.deepEqual(Object.keys(adapter).sort(), ['delete', 'get', 'put']);
  for (const method of Object.values(adapter)) assert.equal(typeof method, 'function');
  assert.equal(MAX_OBJECT_BYTES, 10 * 1024 * 1024);
  assert.doesNotThrow(() => createLocalStorage({ directory: 'fixture-store', maxBytes: 1 }));
});

test('configuration rejects absent directory and invalid capacity before disk access', () => {
  for (const configuration of [undefined, {}, { directory: '' }, { directory: ' ' },
    { directory: 12 }, { directory: 'fixture-store', maxBytes: 0 },
    { directory: 'fixture-store', maxBytes: 1.5 }, { directory: 'fixture-store', maxBytes: MAX_OBJECT_BYTES + 1 }]) {
    assert.throws(() => createLocalStorage(configuration), /Invalid local object store configuration/);
  }
});

const key='a'.repeat(64);
const failure=code=>Object.assign(new Error(code),{code});
const cfg={directory:'fixture-store',maxBytes:8};

test('a read uses explicit offsets and rejects growth or a premature EOF before closing',async()=>{
  for(const scenario of ['grew','stable','truncated','oversize','not a file']){
    const reads=[];
    const bytes=Buffer.from(scenario==='grew'?'abcX':'abc');
    let closed=0;
    const storage=createLocalStorage(cfg,{open:async()=>({
      async stat(){return {size:scenario==='oversize'?9:3,isFile:()=>scenario!=='not a file'};},
      async read(buffer,offset,length,position){
        reads.push([offset,length,position]);
        const bytesRead=position>=bytes.length||(scenario==='truncated'&&position>0)?0:1;
        if(bytesRead) buffer[offset]=bytes[position];
        return {bytesRead};
      },
      async close(){closed++;},
    })});
    const result=storage.get(key);
    if(scenario==='stable') assert.deepEqual(await result,Buffer.from('abc'));
    else if(scenario==='oversize') await assert.rejects(result,{code:'OBJECT_TOO_LARGE'});
    else if(scenario==='not a file') await assert.rejects(result,/regular file/);
    else await assert.rejects(result,/changed during read/);
    assert.equal(closed,1);
    if(scenario==='stable') assert.deepEqual(reads,[[0,3,0],[1,2,1],[2,1,2],[0,1,3]]);
    if(['oversize','not a file'].includes(scenario)) assert.deepEqual(reads,[]);
  }
});

test('write stages a snapshot and fsyncs before a no-replace commit; cleanup cannot reverse a commit',async()=>{
  for(const stage of ['none','write','sync','link','cleanup']){
    const actions=[];
    const mark=operation=>{
      actions.push(operation);
      if(stage===operation) throw failure(operation);
    };
    let resume;
    const blocked=new Promise(resolve=>{resume=resolve;});
    const make=createLocalStorage(cfg,{
      async mkdir(_path,opts){assert.deepEqual(opts,{recursive:true,mode:0o700});await blocked;},
      async open(path,mode,permissions){
        assert.match(path,/\.partial-/);
        assert.equal(mode,'wx');
        assert.equal(permissions,0o600);
        return {
          async writeFile(buffer){assert.deepEqual(buffer,Buffer.from('old'));mark('write');},
          async sync(){mark('sync');},
          async close(){mark('close');},
        };
      },
      async link(path,destination){assert.notEqual(path,destination);assert.ok(destination.endsWith(key));mark('link');},
      async unlink(path){assert.match(path,/\.partial-/);mark('cleanup');},
    });
    const original=Buffer.from('old');
    const result=make.put(key,original);
    original.fill(0);
    resume();
    if(['none','cleanup'].includes(stage)) assert.deepEqual(await result,{size:3});
    else await assert.rejects(result,{code:stage});
    const expected={write:['write','close','cleanup'],sync:['write','sync','close','cleanup']};
    assert.deepEqual(actions,expected[stage]??['write','sync','close','link','cleanup']);
  }
});

test('missing objects are idempotent but real read and delete failures propagate',async()=>{
  for(const code of ['ENOENT','EACCES']){
    const error=failure(code);
    const storage=createLocalStorage(cfg,{async open(){throw error;},async unlink(){throw error;}});
    if(code==='ENOENT'){
      assert.equal(await storage.get(key),null);
      assert.equal(await storage.delete(key),false);
    }else{
      await assert.rejects(storage.get(key),value=>value===error);
      await assert.rejects(storage.delete(key),value=>value===error);
    }
  }
});
