import Ajv2020 from 'ajv/dist/2020.js';
import {readFileSync} from 'node:fs';
const schema=JSON.parse(readFileSync(new URL('./schemas.json',import.meta.url),'utf8'));
const ajv=new Ajv2020({allErrors:true,strict:true});
ajv.addSchema(schema);
export function validate(name,value){
  if(!Object.hasOwn(schema.$defs,name)) throw new Error('Unknown protocol schema: '+name);
  const check=ajv.getSchema(schema.$id+'#/$defs/'+name);
  const valid=check(value);
  return {valid,errors:valid?[]:check.errors.map(({instancePath,keyword,message})=>({instancePath,keyword,message}))};
}
