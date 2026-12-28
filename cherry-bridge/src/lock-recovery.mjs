import {open,readFile,unlink,appendFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
const dir=fileURLToPath(new URL('../../logs/task-state/',import.meta.url))
export async function recoverLocks(){
 const guard=join(dir,'recovery.lock')
 const handle=await open(guard,'wx')
 try{
  const results=[]
  for(const name of ['mutation.lock','scheduler.lock']){
   const path=join(dir,name)
   let owner
   try{owner=JSON.parse(await readFile(path,'utf8'))}catch(e){
    results.push({name,status:e.code==='ENOENT'?'absent':'unconfirmed'})
    continue
   }
   if(!Number.isSafeInteger(owner.pid)||owner.pid<=0){results.push({name,status:'unconfirmed'});continue}
   try{process.kill(owner.pid,0);results.push({name,status:'live_or_reused_pid'});continue}
   catch(e){if(e.code!=='ESRCH'){results.push({name,status:'unconfirmed'});continue}}
   // Only this recovery operation can remove a dead owner's lock; live owners never reach this branch.
   const current=JSON.parse(await readFile(path,'utf8'))
   if(current.pid!==owner.pid||current.time!==owner.time){results.push({name,status:'changed'});continue}
   await appendFile(join(dir,'lock-recovery.jsonl'),JSON.stringify({name,owner,time:new Date().toISOString(),action:'remove_dead_owner_lock'})+'\n')
   await unlink(path)
   results.push({name,status:'recovered'})
  }
  return {results}
 }finally{await handle.close();await unlink(guard)}
}
