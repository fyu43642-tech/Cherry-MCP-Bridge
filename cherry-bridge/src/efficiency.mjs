import {appendFileSync,readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {AsyncLocalStorage} from 'node:async_hooks'
const path=fileURLToPath(new URL('../../logs/batch5b-performance.jsonl',import.meta.url))
export const efficiency=JSON.parse(readFileSync(new URL('../../config/efficiency.json',import.meta.url),'utf8'))
const stats={},context=new AsyncLocalStorage()
export const byteCount=x=>Buffer.byteLength(JSON.stringify(x??null))
export function metric(kind,name,ms=0,extra={}){
 const id=kind+'/'+name,row={kind,name,ms,...extra,pid:process.pid,time:new Date().toISOString(),...context.getStore()}
 const c=stats[id]??={count:0,ms:0,requestBytes:0,responseBytes:0,errors:0}
 c.count++;c.ms+=ms;c.requestBytes+=extra.requestBytes??0;c.responseBytes+=extra.responseBytes??0;c.errors+=extra.error?1:0
 try{appendFileSync(path,JSON.stringify(row)+'\n')}catch{}
}
export function metrics(){return {pid:process.pid,stats:structuredClone(stats)}}
export function withMetricContext(value,fn){return context.run(value,fn)}
