import {readFileSync} from 'node:fs';
import {execFileSync,spawnSync} from 'node:child_process';
const entries=JSON.parse(readFileSync(new URL('./test-layers.json',import.meta.url),'utf8'));
const comparePath=(a,b)=>a<b?-1:a>b?1:0;
const tracked=execFileSync('git',['ls-files','-z','*test.mjs','*spec.mjs','*test.ps1'],{encoding:'utf8'}).split('\0').filter(Boolean).sort(comparePath);
const layers=new Set(['unit','component','integration','e2e']);
if (JSON.stringify(Object.keys(entries).sort(comparePath))!==JSON.stringify(tracked) ||
    Object.values(entries).some(layer=>!layers.has(layer))) {
  throw new Error('Test inventory differs from tracked tests; classify every test before reporting unit coverage');
}
const unit=tracked.filter(path=>entries[path]==='unit');
console.log('Test layers:',Object.fromEntries([...layers].map(layer=>[layer,tracked.filter(p=>entries[p]===layer).length])));
if (!unit.length) throw new Error('No independently classified unit tests');
const coverageIncludes=['server/*.mjs','frontend/public/*.mjs','frontend/gateway/*.mjs','frontend/build.mjs','connector/*.mjs','deploy/*.mjs','scripts/*.mjs','storage/index.mjs','protocol/*.mjs'];
const result=spawnSync(process.execPath,['node_modules/c8/bin/c8.js','--all','--extension=.mjs',...coverageIncludes.map(p=>'--include='+p),'--exclude=**/*.test.mjs','--reporter=text','--reporter=json-summary','--reports-dir=coverage/strict-unit','--check-coverage','--lines=90','--branches=90',process.execPath,'--test',...unit],{stdio:'inherit'});
if(result.error)throw result.error;
process.exitCode=result.status??1;
