import assert from 'node:assert/strict';
import {test} from 'node:test';
import {validateAttachment} from '../server/im-attachment-metadata.mjs';

const fixture={id:'attachment_a',name:'会议记录.pdf',mime:'application/pdf',kind:'file',size:12,sha256:'a'.repeat(64)};
test('ordinary images, files and voice preserve trusted metadata only',()=>{
  for (const [name,mime,kind] of [
    ['图.png','image/png','image'],
    ['会议记录.pdf','application/pdf','file'],
    ['语音.webm','audio/webm','voice'],
    ['图.png','image/png','file'],
  ]) {
    const metadata={...fixture,name,mime,kind};
    assert.deepEqual(validateAttachment({...metadata,bytes:'not metadata'}),metadata);
  }
  assert.equal(validateAttachment(null),null);
});

test('incomplete or mismatched media metadata is rejected consistently',()=>{
  for (const metadata of [
    {id:''},{name:' '},{mime:''},{kind:'video'},
    {kind:'image',mime:'audio/webm'},{kind:'voice',mime:'image/png'},
    {size:0},{size:1.5},{sha256:''},
  ]) {
    assert.throws(()=>validateAttachment({...fixture,...metadata}),
      {status:400,message:'Invalid attachment metadata'});
  }
});
