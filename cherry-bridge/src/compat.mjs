import {writeFileSync,renameSync} from 'node:fs'
import {join} from 'node:path'
import {root,boot,bootMs,disk,reach,windows,digest,json} from './version.mjs'
import {linkState,authenticated,query} from './bridge.mjs'
import {metrics} from './efficiency.mjs'
import {dispatchContext} from './scheduler.mjs'
import {readState} from './task-state.mjs'
import {result,records} from './tasks.mjs'

const file='logs/compat205-success.json'
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
// Keep the 204 tool contract independent of archival log retention.
const required='ping connection_status list_devices list_agents list_workspaces list_sessions get_session list_models create_session send_message get_execution_status get_messages get_execution_records wait_for_completion get_result cancel_task list_interactions task_scope schedule'.split(' ').map(k=>'cherry_'+k).sort()
const activeHash=boot.hash
export function classify(e){
 const x=e.cause??e
 if(x.message==='MESSAGE_REVISION_EXPIRED')return 'revision_changed'
 if(x.message==='UNSUPPORTED_PROTOCOL'||x.code===-32601)return 'protocol_or_method'
 if(x.name==='ZodError')return 'schema'
 if(x.code===429||['RATE_LIMITED','COOLDOWN'].includes(x.message))return 'rate_limit'
 if(x.message==='TRANSIENT_NETWORK')return 'network'
 if(['HTTP_403','PAGE_ACCESS_DENIED'].includes(x.message))return 'access_denied'
 if(['NOT_PAIRED','AGENT_GRANT_MISSING','ENDPOINT_NOT_LOCAL'].includes(e.message))return e.message
 if(e.bridgeStage==='authentication')return 'authentication_unconfirmed'
 if(e.bridgeStage==='secure_channel')return 'secure_channel_unconfirmed'
 if(e.bridgeStage==='hello')return 'hello_unconfirmed'
 if(e.bridgeStage==='local_transport'||x.name==='RequestTimeoutError'||/^(ETIMEDOUT|ECONN|EAI_|ENOTFOUND)/.test(x.code))return 'network'
 return 'unconfirmed'
}
export function changes(old,now){
 return {remote:!old||!equal(old.boot,now.boot)||!equal(old.hello,now.hello)||old.os.running!==now.os.running,
 client:!equal(old?.client,now.client)||!equal(old?.os.codexInstalled,now.os.codexInstalled),
 reach:!equal(old?.reach,now.reach),restarted:old?.os.started!==now.os.started}
}
export function dispatch(name,args){
 return ['cherry_create_session','cherry_send_message'].includes(name)||
  name==='cherry_schedule'&&['step','run','start'].includes(args.action)
}
function verify(ok){if(!ok)throw Error('SAMPLE_UNVERIFIED')}
function checkReach(r){
 verify(r?.launcher&&(r.optional||r.cli&&r.version&&r.python&&r.pythonOnPath))
 for(const audit of [true,false])for(const allowTerminal of [true,false])for(const marked of [true,false]){
  const step={requires:['terminal'],attempts:[],dependsOn:[],verification:{scope:{allowTerminal,audit},rules:[]}}
  const hint=dispatchContext({authorization:marked?'@public-reach':''},step,{}).context.publicReach
  verify(marked&&audit&&allowTerminal?hint?.launcher===join(root,'tools/public_reach.py'):!hint)
 }
}
async function sample(check){
 const db=await check('ledger',async()=>{
  const d=await readState()
  verify(d.tasks&&d.grants)
  return d
 })
 if(!db)return
 const t=Object.values(db.tasks).reverse().find(x=>x.resultRead&&x.execution?.durable&&x.execution.status==='completed'&&x.executionId&&x.assistantMessageId&&db.plans?.[x.planId])
 const p=t&&Object.values(db.projects??{}).find(x=>x.mainSessionId===t.sessionId||x.children?.some(y=>y.sessionId===t.sessionId))
 if(!t||!p){
  await check('agents',async()=>verify(Array.isArray((await query('agent.agents.list',{limit:1})).items)))
  return 'no_bound_history'
 }
 const {sessionId,agentId,workspaceId,executionId}=t
 await check('session',async()=>{
  const {session:s}=await query('agent.sessions.get',{sessionId})
  verify(s.sessionId===sessionId&&s.agentId===agentId&&p.agentId===agentId&&p.workspaceId===workspaceId&&s.workspaceId===workspaceId)
 })
 for(const [key,args] of [['agents',{}],['workspaces',{agentId}],['models',{agentId}]]){
  await check(key,async()=>verify(Array.isArray((await query('agent.'+key+'.list',{...args,limit:1})).items)))
 }
 const anchor=await check('result',async()=>{
  const r=await result({sessionId,executionId,readOnly:true})
  verify(r.ready&&r.messageId===t.assistantMessageId)
  return r
 })
 if(anchor)await check('records',async()=>verify(Array.isArray((await records({sessionId,messageId:anchor.messageId,messageRevision:anchor.messageRevision,limit:1,metadataOnly:true})).items)))
}
function rpc(){return Object.entries(metrics().stats).reduce((n,[k,v])=>n+(k.startsWith('rpc/')?v.count:0),0)}
function save(data){
 const dest=join(root,file),temp=dest+'.'+process.pid+'.tmp'
 writeFileSync(temp,JSON.stringify(data,null,2))
 renameSync(temp,dest)
}
export function monitor(server,names,io={}){
 const api={disk,windows,reach,linkState,save,sample,rpc,now:Date.now,
  connect:()=>authenticated(link=>link.capabilities),...io}
 let last=io.previous??json(file)
 if(!last?.os||!last.boot||!last.verifiedAt)last=null
 let sampled=last,forced=false,current,flight,dirty=false,lastLocal=0,lastOS=0,os,local,entry,gen,until=0
 const inspect=async(force)=>{
  const now=api.now(),started=performance.now(),before=api.rpc(),link=api.linkState()
  const reconnect=!link.open||gen!==link.generation
  if(!force&&!dirty&&current&&!reconnect&&now-lastLocal<10000)return {...current,mode:'cached',rpc:0,ms:performance.now()-started}
  const checks={},errors={}
  const check=async(key,fn)=>{
   try{const v=await fn();checks[key]='ok';return v}
   catch(e){errors[key]={kind:classify(e),stage:e.bridgeStage,code:/^[A-Z_]{2,60}$/.test(e.message)?e.message:undefined,rpcCode:typeof e.code==='number'?e.code:undefined};checks[key]='failed'}
  }
  local=await check('disk',api.disk);entry=await check('reachFiles',api.reach);lastLocal=now
  const stale=local?.hash!==activeHash
  if(stale)errors.reload={kind:'reload_when_idle'}
  if(!os||now-lastOS>=60000||reconnect||forced||!os.pid){os=await check('versions',api.windows);lastOS=now}
  if(!os?.pid)errors.process={kind:'local_process_not_observed'}
  const client={version:server.getClientVersion()??null,capabilities:digest(JSON.stringify(server.getClientCapabilities()??{})),tools:digest(JSON.stringify([...names].sort()))}
  if(!equal([...names].sort(),required))errors.tools={kind:'tool_set_changed'}
  const hello=await check('connection',async()=>{
   const h=await api.connect()
   if(h?.protocolVersion!==1)throw Error('UNSUPPORTED_PROTOCOL')
   return h
  })
  const snapshot={boot,client,os:os??{},hello,reach:entry}
  const delta=changes(last,snapshot)
  const full=!!hello&&(changes(sampled,snapshot).remote||forced)
  if(entry&&(delta.reach||delta.remote||dirty))await check('publicReach',()=>checkReach(entry))
  if(full){
   const beforeSample=Object.keys(errors).length
   if(await check('history',()=>api.sample(check))==='no_bound_history')checks.history='no_bound_history'
   if(Object.keys(errors).length===beforeSample){sampled=snapshot;forced=false}
  }
  gen=api.linkState().generation
  if(!os?.running||!client.version?.version||Object.values(boot.deps).includes(null))errors.versionEvidence={kind:'unknown'}
  if(!Object.keys(errors).length&&!equal(last&&{...last,verifiedAt:undefined},snapshot)){
   const next={...snapshot,verifiedAt:new Date().toISOString()}
   if(await check('persist',()=>{api.save(next);return true}))last=next
  }
  dirty=!!Object.keys(errors).length
  until=dirty?now+15000:0
  const blocked=['connection','tools','ledger','disk','history'].some(k=>errors[k])||
    Object.values(errors).some(v=>['network','authentication_unconfirmed','secure_channel_unconfirmed','NOT_PAIRED','AGENT_GRANT_MISSING'].includes(v.kind))||
    Object.entries(errors).some(([k,v])=>['session','agents','models','workspaces','result','records'].includes(k)&&['schema','protocol_or_method'].includes(v.kind))
  current={policy:'compat-205',pid:process.pid,mode:full?'sample':reconnect?'reconnect':'targeted',changes:Object.keys(delta).filter(k=>delta[k]),checks,errors,blocked,
   loaded:activeHash,disk:local?.hash,reloadRequired:stale,toolCount:names.size,client:client.version,os,hello,reachVersion:entry?.optional?'not_installed':entry?.version,
   bridge:boot.version,verifiedAt:last?.verifiedAt,bootMs,ms:performance.now()-started,rpc:api.rpc()-before}
  return current
 }
 return {
  fault(e){if(e.bridgeStage||['schema','network','protocol_or_method','AGENT_GRANT_MISSING','NOT_PAIRED'].includes(classify(e))){dirty=true;forced=true;until=0}},
  async before(name,args){
   const ping=name==='cherry_ping',write=dispatch(name,args)
   if(!ping&&!write&&name==='cherry_schedule'&&['close','pause','cancel_plan','metrics','status','run_status','detail','reconcile'].includes(args.action))return
   if(['cherry_cancel_task','cherry_wait_for_completion'].includes(name)||name==='cherry_task_scope'&&args.action==='close')return
   if(!flight)flight=(current&&api.now()<until&&!ping?Promise.resolve({...current,mode:'backoff',rpc:0,ms:0}):inspect(ping).catch(()=>({policy:'compat-205',errors:{monitor:{kind:'unconfirmed'}},blocked:true}))).finally(()=>{flight=null})
   const report=await flight
   if(write&&report.blocked)throw Object.assign(Error('COMPAT_CHECK_REQUIRED'),{compat:report.errors})
   return report
  }
 }
}
