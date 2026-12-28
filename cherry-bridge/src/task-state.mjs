import {hasFeeLimit} from './budget.mjs'
import {isDeepStrictEqual} from 'node:util'
import {independentText} from './native-policy.mjs'
import {unresolvedGrant,canDispatch,held} from './parallel.mjs'
import {classifyWorkspace,requireWorkspace,requireNativeConsent} from './session-evidence.mjs'
import { readFile, writeFile, mkdir, open, unlink, rename } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { authenticated, query } from './bridge.mjs'
import {cachedCatalog,clearCatalog} from './catalog-cache.mjs'
import {metric} from './efficiency.mjs'
const root=fileURLToPath(new URL('../../',import.meta.url))
const dir=join(root,'logs','task-state')
const file=join(dir,'state.json')
const lock=join(dir,'mutation.lock')
const defaults=join(root,'config','task-defaults.json')
export const terminal=new Set(['completed','failed','cancelled','interrupted'])
export async function readState(){
  try{return JSON.parse(await readFile(file,'utf8'))}
  catch(e){if(e.code==='ENOENT')return {version:1,active:null,grants:{},tasks:{}};throw e}
}
async function save(state){
  const started=performance.now()
  const temp=join(dir,randomUUID()+'.tmp')
  await writeFile(temp,JSON.stringify(state,null,2),{flag:'wx'})
  // Keep the same temp file and mutation lock. Never retry an RPC after a save error.
  for(let retry=0;;retry++){
    try{await rename(temp,file);break}
    catch(error){
      if(process.platform!=='win32'||!['EPERM','EBUSY','EACCES'].includes(error.code)||retry>=5)throw error
      await new Promise(resolve=>setTimeout(resolve,25*2**retry))
    }
  }
  metric('state','save',performance.now()-started)
}
export async function locked(fn){
  await mkdir(dir,{recursive:true})
  let handle
  try{handle=await open(lock,'wx')}
  catch(e){if(e.code==='EEXIST')throw Error('TASK_CONTROL_BUSY');throw e}
  try{
    await handle.writeFile(JSON.stringify({pid:process.pid,time:new Date().toISOString()}))
    return await fn(await readState(),save)
  }finally{await handle.close();await unlink(lock)}
}
export function activeGrant(state,scopeId){
  const g=scopeId?state.grants[scopeId]:state.active&&state.grants[state.active]
  if(!g||!g.enabled)throw Error('TASK_SCOPE_NOT_AUTHORIZED')
  return g
}
export function taskFor(state,sessionId,executionId){
  return Object.values(state.tasks).find(t=>t.sessionId===sessionId&&t.executionId===executionId)
}
export function sessionKnown(state,sessionId){
  return Object.values(state.grants).some(g=>g.sessionId===sessionId)||Object.values(state.tasks).some(t=>t.sessionId===sessionId)
}
async function pages(link,method,input){
  let cursor,items=[]
  for(let n=0;n<20;n++){
    const r=await link.call(method,{...input,limit:100,...(cursor?{cursor}:{})})
    items.push(...r.items)
    if(!r.nextCursor)return items
    if(r.nextCursor===cursor)throw Error('PAGINATION_CURSOR_STALLED')
    cursor=r.nextCursor
  }
  throw Error('PAGINATION_LIMIT')
}
const sameModel=(a,b)=>a&&b&&a.modelId===b.modelId&&a.providerId===b.providerId
export async function authorize(args){
  return locked(async(state,persist)=>{
    if(state.active&&state.grants[state.active]?.enabled)throw Error('TASK_SCOPE_ALREADY_ACTIVE')
    const parallel=Object.values(state.grants).filter(g=>g.parallel&&g.enabled)
    if(args.parallel?(!args.schedulerAttempt||parallel.length>=3):parallel.length>0)throw Error('TASK_SCOPE_ALREADY_ACTIVE')
    if(args.sessionId&&parallel.some(g=>g.sessionId===args.sessionId))throw Error('TASK_SCOPE_ALREADY_ACTIVE')
    if(!args.schedulerAttempt&&Object.values(state.grants).some(g=>unresolvedGrant(state,g)))throw Error('PRIOR_TASK_UNCONFIRMED')
    if(!args.schedulerAttempt&&Object.values(state.plans??{}).some(p=>p.steps.some(s=>held(state,p,s))||p.finalAcceptance?.status==='verifying'))throw Error('SCHEDULE_RESOURCES_HELD')
    if(args.schedulerAttempt)assertDispatch(state,args.schedulerAttempt)
    else {
     independentText(state,{...args,origin:'standalone-text'},args.objective)
     if(args.model||args.requirePinnedModel)throw Error('TASK_CANNOT_PIN_ON_SEND')
    }
    const configured=JSON.parse(await readFile(defaults,'utf8'))
    const selected=await authenticated(async link=>{
      const agents=await cachedCatalog('agent.agents.list',{},()=>pages(link,'agent.agents.list',{}))
      let session=null
      if(args.allowNativeSessionModel&&!args.schedulerAttempt&&!args.acceptUnknownPrice)throw Error('SESSION_MODEL_UNVERIFIED')
      if(args.allowNativeSessionModel&&!args.sessionId)throw Error('SESSION_MODEL_UNVERIFIED')
      if(args.sessionId)session=(await link.call('agent.sessions.get',{sessionId:args.sessionId})).session
      let agentId=args.agentId??session?.agentId
      if(!agentId&&args.model){
        const matches=agents.filter(a=>sameModel(a.model,args.model))
        if(matches.length!==1)throw Error(matches.length?'AMBIGUOUS_AGENT':'AGENT_MODEL_NOT_FOUND')
        agentId=matches[0].agentId
      }
      agentId??=configured.agentId
      const agent=agents.find(a=>a.agentId===agentId)
      if(!agent)throw Error('AGENT_MODEL_NOT_FOUND')
      const workspaceId=args.workspaceId??session?.workspaceId??configured.workspaceId
      const workspaces=await pages(link,'agent.workspaces.list',{agentId})
      const workspaceCheck=classifyWorkspace(workspaces.some(w=>w.workspaceId===workspaceId),session,agentId,workspaceId)
      requireWorkspace(workspaceCheck)
      if(session&&(session.agentId!==agentId||session.workspaceId!==workspaceId||session.activeExecutionId||!session.idleRevision))throw Error('OUTSIDE_TEST_SCOPE')
      if(session){
        requireNativeConsent(args,session)
        return {agentId,workspaceId,workspaceCheck,model:null,modelStatus:'native_unknown_explicit',title:session.title,sessionId:session.sessionId,authorizedRevision:session.idleRevision}
      }
      const model=args.model??agent.model
      if(!model)throw Error('AGENT_MODEL_NOT_FOUND')
      const options=await pages(link,'agent.models.list',{agentId,search:model.modelId})
      if(!options.some(m=>sameModel(m,model))){clearCatalog();throw Error('AGENT_MODEL_NOT_FOUND')}
      return {agentId,workspaceId,workspaceCheck,modelStatus:'creation_selection',model:{modelId:model.modelId,providerId:model.providerId},title:session?.title??args.title,sessionId:session?.sessionId}
    })
    if(!selected.title)throw Error('TASK_TITLE_REQUIRED')
    const scopeId=randomUUID()
    const owner=args.schedulerAttempt&&Object.values(state.plans).find(q=>q.steps.some(x=>x.attempts.at(-1)?.commandId===args.schedulerAttempt))
    const grant={scopeId,enabled:true,origin:owner?'schedule':'standalone-text',planId:owner?.planId,independent:!owner&&args.independent,acceptUnknownPrice:args.acceptUnknownPrice,nativeUntil:args.allowNativeSessionModel?(args.nativeUntil??new Date(Date.now()+300000).toISOString()):undefined,objective:args.objective,maxTurns:args.maxTurns,schedulerAttempt:args.schedulerAttempt,parallel:!!args.parallel,createdAt:new Date().toISOString(),...selected}
    if(!owner)independentText(state,grant,args.objective)
    state.grants[scopeId]=grant;if(!args.parallel)state.active=scopeId
    await persist(state)
    return grant
  })
}
export function assertDispatch(state,commandId,grant){
 const owner=Object.values(state.plans??{}).find(p=>p.steps.some(s=>s.attempts.at(-1)?.commandId===commandId))
 const step=owner?.steps.find(s=>s.attempts.at(-1)?.commandId===commandId)
 if(!owner||step.status!=='dispatching'||!canDispatch(state,owner,step))throw Error('SCHEDULE_DISPATCH_BLOCKED')
 if(owner.mode==='strict'||step.model||step.requirePinnedModel||hasFeeLimit(owner))throw Error('SCHEDULE_AUTHORIZATION_CHANGED')
 if(grant&&grant.schedulerAttempt&&grant.planId&&grant.planId!==owner.planId)throw Error('SCHEDULE_OWNER_CHANGED')
 if(grant&&(!grant.enabled||grant.schedulerAttempt!==commandId||step.attempts.at(-1).scopeId!==grant.scopeId||grant.agentId!==owner.agentId||grant.workspaceId!==owner.workspaceId))throw Error('SCHEDULE_GRANT_CHANGED')
}
export async function closeScope({scopeId}){
  return locked(async(state,persist)=>{
    const grant=activeGrant(state,scopeId)
    if(grant.scopeId!==scopeId)throw Error('OUTSIDE_TEST_SCOPE')
    const pending=unresolvedGrant(state,grant)
    grant.enabled=false;grant.closedAt=new Date().toISOString();if(state.active===scopeId)state.active=null
    await persist(state);return {scopeId,closed:true,executionPending:pending}
  })
}
export async function saveObservation(sessionId,execution){
  if(!execution)return
  await locked(async(state,persist)=>{
    const t=taskFor(state,sessionId,execution.executionId)
    if(!t)return
    if(t.assistantMessageId&&execution.messageId&&t.assistantMessageId!==execution.messageId)throw Error('SCHEDULE_MESSAGE_ANCHOR_MISMATCH')
    if(t.execution?.durable&&terminal.has(t.execution.status))return
    if(isDeepStrictEqual(t.execution,execution))return
    t.execution=execution
    t.observedAt=new Date().toISOString()
    if(terminal.has(execution.status))t.completedAt=t.observedAt
    await persist(state)
  })
}
export async function saveResult(sessionId,executionId,ready,observedModel,usage,messageRevision){
  await locked(async(state,persist)=>{
    const t=taskFor(state,sessionId,executionId)
    if(!t)return
    if(ready&&t.model&&observedModel&&!sameModel(t.model,observedModel))clearCatalog()
    const previous=t.executionEvidence
    if(ready&&t.resultRead?.ready&&messageRevision!=null&&previous?.messageRevision===messageRevision&&
       previous.messageId===t.execution?.messageId&&isDeepStrictEqual(previous.observedModel,observedModel)&&isDeepStrictEqual(previous.usage,usage))return
    t.resultRead={ready,time:new Date().toISOString()}
    if(ready){
      // The anchor attests to one completed execution only.
      t.executionEvidence={observedModel,usage,messageRevision,messageId:t.execution?.messageId,observedAt:t.resultRead.time,configuration:'unknown'}
    }
    await persist(state)
  })
}
