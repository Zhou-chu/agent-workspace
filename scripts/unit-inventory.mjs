import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

const comparePath=(a,b)=>a<b?-1:a>b?1:0;
const layers=new Set(['unit','component','integration','e2e']);

export function selectUnitTests(inventory,entries) {
  if(!inventory.endsWith('\0')) throw new Error('Missing or incomplete NUL-delimited tracked test inventory');
  const tracked=inventory.slice(0,-1).split('\0').sort(comparePath);
  if (JSON.stringify(Object.keys(entries).sort(comparePath))!==JSON.stringify(tracked) ||
      Object.values(entries).some(layer=>!layers.has(layer))) {
    throw new Error('Test inventory differs from tracked tests; classify every test before reporting unit coverage');
  }
  const unit=tracked.filter(path=>entries[path]==='unit');
  if (!unit.length) throw new Error('No independently classified unit tests');
  const counts=Object.fromEntries([...layers].map(layer=>[layer,tracked.filter(p=>entries[p]===layer).length]));
  return {unit,counts};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  const entries=JSON.parse(readFileSync(new URL('./test-layers.json',import.meta.url),'utf8'));
  const {unit,counts}=selectUnitTests(readFileSync(0,'utf8'),entries);
  console.log('Test layers:',counts);
  const coverageIncludes=['server/*.mjs','frontend/public/*.mjs','frontend/gateway/*.mjs','frontend/build.mjs','connector/*.mjs','deploy/*.mjs','scripts/*.mjs','storage/index.mjs','protocol/*.mjs'];
  const result=spawnSync(process.execPath,['node_modules/c8/bin/c8.js','--all','--extension=.mjs',...coverageIncludes.map(p=>'--include='+p),'--exclude=**/*.test.mjs','--reporter=text','--reporter=json-summary','--reports-dir=coverage/strict-unit','--check-coverage','--lines=90','--branches=90',process.execPath,'--test',...unit],{stdio:'inherit'});
  if(result.error)throw result.error;
  process.exitCode=result.status??1;
}
