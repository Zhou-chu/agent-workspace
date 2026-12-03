import {test} from 'node:test';
import assert from 'node:assert/strict';
import {artifactDisposition} from '../server/artifacts.mjs';
import {mediaDisposition} from '../server/im-attachments.mjs';

test('ordinary task downloads preserve the original name and fallback extension',()=>{
  assert.equal(artifactDisposition({name:'Meeting notes.txt',kind:'text'}),
    "attachment; filename=\"artifact.txt\"; filename*=UTF-8''Meeting%20notes.txt");
  assert.equal(artifactDisposition({name:'学习笔记.md',kind:'markdown'}),
    "attachment; filename=\"artifact.md\"; filename*=UTF-8''%E5%AD%A6%E4%B9%A0%E7%AC%94%E8%AE%B0.md");
});

test('ordinary attachments distinguish file download from inline image and voice',()=>{
  for(const [kind,name,mode] of [['file','report.pdf','attachment'],['image','photo.png','inline'],['voice','voice.webm','inline']]){
    assert.equal(mediaDisposition({kind,name}),mode+"; filename=\"agentchat-media\"; filename*=UTF-8''"+name);
  }
});

test('download names preserve ordinary punctuation in a report title',()=>{
  assert.equal(artifactDisposition({name:"Team's report (draft).md",kind:'markdown'}),
    "attachment; filename=\"artifact.md\"; filename*=UTF-8''Team%27s%20report%20%28draft%29.md");
});
