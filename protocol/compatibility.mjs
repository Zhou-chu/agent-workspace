import {createHash} from 'node:crypto';
const methods=new Set(['get','put','post','delete','options','head','patch','trace']);
const ordered=value=>Array.isArray(value)?value.map(ordered):value!==null&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort((left,right)=>left<right?-1:left>right?1:0).map(key=>[key,ordered(value[key])])):value;
const hash=value=>createHash('sha256').update(JSON.stringify(ordered(value))).digest('hex');
export function protocolEntries(api,schema){
  const entries={};
  for(const [path,definition] of Object.entries(api.paths)){
    entries['path:'+path]=hash(Object.fromEntries(Object.entries(definition).filter(([key])=>!methods.has(key))));
    for(const [method,operation] of Object.entries(definition))if(methods.has(method))entries['operation:'+method+' '+path]=hash(operation);
  }
  for(const [name,definition] of Object.entries(schema.$defs))entries['schema:'+name]=hash(definition);
  for(const [key,value] of Object.entries(api))if(!['info','paths'].includes(key))entries['api:'+key]=hash(value);
  entries['schema:dialect']=hash(schema.$schema);
  return ordered(entries);
}
function compareVersions(left,right){
  const parts=value=>{
    if(typeof value!=='string')return null;
    const components=value.split('.');
    if(components.length!==3||components.some(part=>!part||/\D/.test(part)||(part.length>1&&part.startsWith('0'))))return null;
    return components.map(Number);
  };
  const l=parts(left),r=parts(right);
  if(!l||!r||[...l,...r].some(v=>!Number.isSafeInteger(v)))return null;
  for(let i=0;i<3;i++)if(l[i]!==r[i])return Math.sign(l[i]-r[i]);
  return 0;
}
export function checkCompatibility(baseline,api,schema){
  const current=protocolEntries(api,schema), violations=[];
  for(const [entry,previous] of Object.entries(baseline.entries)){
    if(!Object.hasOwn(current,entry))violations.push({entry,reason:'removed'});
    else if(current[entry]!==previous)violations.push({entry,reason:'changed'});
  }
  const added=Object.keys(current).filter(key=>!Object.hasOwn(baseline.entries,key));
  const order=compareVersions(api.info?.version,baseline.version);
  if(order===null||order<0)violations.push({entry:'api:version',reason:'invalid or regressed version'});
  else if(added.length&&order===0)violations.push({entry:'api:version',reason:'additive change requires version increment'});
  return {violations,added};
}
