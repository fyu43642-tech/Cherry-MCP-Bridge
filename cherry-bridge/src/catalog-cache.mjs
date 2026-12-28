import {readFile,stat} from 'node:fs/promises'
import {efficiency,metric} from './efficiency.mjs'
const catalog=new Map()
let registry
export function clearCatalog(){catalog.clear();registry=null;metric('cache','refresh')}
export async function cachedCatalog(method,args,load){
 const key=JSON.stringify([method,args]),hit=catalog.get(key)
 if(hit&&Date.now()-hit.at<efficiency.catalogTtlMs){metric('cache',method+'_hit');return structuredClone(hit.data)}
 const data=await load()
 catalog.set(key,{at:Date.now(),data:structuredClone(data)})
 if(catalog.size>100)catalog.delete(catalog.keys().next().value)
 metric('cache',method+'_miss')
 return data
}
export async function cachedRegistry(path){
 const st=await stat(path)
 if(registry?.path===path&&registry.mtime===st.mtimeMs&&registry.size===st.size&&Date.now()-registry.at<efficiency.catalogTtlMs){metric('cache','capabilities_hit');return structuredClone(registry.data)}
 const data=JSON.parse(await readFile(path,'utf8'))
 registry={path,mtime:st.mtimeMs,size:st.size,at:Date.now(),data}
 metric('cache','capabilities_miss')
 return structuredClone(data)
}
