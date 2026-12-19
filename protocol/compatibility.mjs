import {createHash} from 'node:crypto';
const methods=new Set(['get','put','post','delete','options','head','patch','trace']);
const ordered=value=>Array.isArray(value)?value.map(ordered):value!==null&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort((left,right)=>left<right?-1:left>right?1:0).map(key=>[key,ordered(value[key])])):value;
const hash=value=>createHash('sha256').update(JSON.stringify(ordered(value))).digest('hex');
function* contractEntries(api,schema){
  for(const [path,definition] of Object.entries(api.paths)){
    yield ['path:'+path,Object.fromEntries(Object.entries(definition).filter(([key])=>!methods.has(key))),api];
    for(const [method,operation] of Object.entries(definition))if(methods.has(method))yield ['operation:'+method+' '+path,operation,api];
  }
  for(const [name,definition] of Object.entries(schema.$defs))yield ['schema:'+name,definition,schema];
  for(const [key,value] of Object.entries(api))if(!['info','paths'].includes(key))yield ['api:'+key,value,api];
  yield ['schema:dialect',schema.$schema,schema];
}
export function protocolEntries(api,schema){
  return ordered(Object.fromEntries(Array.from(contractEntries(api,schema),([key,value])=>[key,hash(value)])));
}

const dataKeywords=new Set(['example','examples','default','const','enum']);
const schemaMaps=new Set(['properties','patternProperties','dependentSchemas','$defs','definitions','schemas']);
function* references(value){
  if(value===null||typeof value!=='object')return;
  for(const [key,child] of Object.entries(value)){
    if(key==='$ref')yield child;
    // Members of a schema map are application names, not schema keywords.
    else if(schemaMaps.has(key)&&child&&typeof child==='object'){
      for(const member of Object.values(child))yield* references(member);
    }else if(!dataKeywords.has(key))yield* references(child);
  }
}
function resolvesReference(ref,root,schema){
  if(typeof ref!=='string') return false;
  const shared='./schemas.json#';
  const target=ref.startsWith(shared)?schema:root;
  const fragment=ref.startsWith(shared)?ref.slice(shared.length):ref.startsWith('#')?ref.slice(1):null;
  if(fragment===null)return false;
  try {
    const pointer=decodeURIComponent(fragment);
    if(pointer==='')return true;
    if(!pointer.startsWith('/'))return false;
    let item=target;
    for(const token of pointer.slice(1).split('/')){
      if(/~(?![01])/.test(token))return false;
      const key=token.replaceAll('~1','/').replaceAll('~0','~');
      if(item===null||typeof item!=='object'||!Object.hasOwn(item,key))return false;
      item=item[key];
    }
    return item!==null&&(typeof item==='object'||typeof item==='boolean');
  } catch {
    return false;
  }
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
  for(const [entry,value,root] of contractEntries(api,schema)){
    for(const ref of new Set(references(value)))if(!resolvesReference(ref,root,schema))
      violations.push({entry,reason:'unresolved schema reference: '+String(ref)});
  }
  const added=Object.keys(current).filter(key=>!Object.hasOwn(baseline.entries,key));
  const order=compareVersions(api.info?.version,baseline.version);
  if(order===null||order<0)violations.push({entry:'api:version',reason:'invalid or regressed version'});
  else if(added.length&&order===0)violations.push({entry:'api:version',reason:'additive change requires version increment'});
  return {violations,added};
}
