import {independentText} from './native-policy.mjs'
import {unresolvedGrant} from './parallel.mjs'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { agentNotificationSchema, encodeAgentCheckpointPage, encodeAgentCommand } from '@cherrystudio/remote-protocol/agent'
import { authenticated, query } from './bridge.mjs'
import { assertDispatch, activeGrant, locked, readState, taskFor, sessionKnown, saveObservation, saveResult } from './task-state.mjs'
const root=fileURLToPath(new URL('../../',import.meta.url))
const journal=join(root,'logs','batch3-commands')
const hash=data=>createHash('sha256').update(data).digest('hex')
const terminal=new Set(['completed','failed','cancelled','interrupted'])
async function scope(){
  const s=JSON.parse(await readFile(join(root,'config','batch3-task-scope.json'),'utf8'))
  if(s.enabled!==true || !['two-round-text','batch3c2-file-test'].includes(s.mode) || typeof s.agentId!=='string' || typeof s.workspaceId!=='string' || typeof s.createCommandId!=='string' || !Array.isArray(s.turns) || (s.mode==='two-round-text'?s.turns.length!==2:s.turns.length<3||s.turns.length>12||[1,2,3].some(task=>s.turns.filter(turn=>turn.task===task).length<1||s.turns.filter(turn=>turn.task===task).length>4))) throw Error('TEST_SCOPE_NOT_VERIFIED')
  const w=await query('agent.workspaces.list',{agentId:s.agentId,limit:100})
  if(!w.items.some(x=>x.workspaceId===s.workspaceId&&x.name===s.workspaceName)) throw Error('TEST_SCOPE_NOT_VERIFIED')
  return s
}
async function checkedSession(link,sessionId,s){
  const {session}=await link.call('agent.sessions.get',{sessionId})
  if(session.agentId!==s.agentId||session.workspaceId!==s.workspaceId||session.sessionId!==s.sessionId||session.title!==s.title) throw Error('OUTSIDE_TEST_SCOPE')
  return session
}
async function submit(link,method,params,allowNew=true){
  await mkdir(journal,{recursive:true})
  const path=join(journal,params.commandId+'.json')
  const digest=hash(encodeAgentCommand(method,params))
  if(!allowNew){
    let previous
    try{previous=JSON.parse(await readFile(path,'utf8'))}catch{throw Error('SESSION_NOT_IDLE_OR_REVISION_CHANGED')}
    if(previous.digest!==digest) throw Error('COMMAND_ID_CONFLICT')
    try{return await link.call('agent.commands.get',{commandId:params.commandId})}
    catch{return {commandId:params.commandId,status:'unconfirmed',retryPolicy:'lookup_only'}}
  }
  try{await writeFile(path,JSON.stringify({method,digest}),{flag:'wx'})}
  catch(e){
    if(e.code!=='EEXIST') throw e
    const previous=JSON.parse(await readFile(path,'utf8'))
    if(previous.digest!==digest) throw Error('COMMAND_ID_CONFLICT')
    try{return await link.call('agent.commands.get',{commandId:params.commandId})}
    catch{return {commandId:params.commandId,status:'unconfirmed',retryPolicy:'lookup_only'}}
  }
  try{return await link.call(method,params)}
  catch{
    try{return await link.call('agent.commands.get',{commandId:params.commandId})}
    catch{return {commandId:params.commandId,status:'unconfirmed',retryPolicy:'lookup_only'}}
  }
}
function matchesGrant(args,g){
 return !!g.model&&args.agentId===g.agentId&&args.workspaceId===g.workspaceId&&args.model.providerId===g.model.providerId&&args.model.modelId===g.model.modelId&&args.title===g.title
}
export async function createSession(args,scopeId){
 const state=await readState()
 if(!state.active&&!scopeId){
  if(Object.values(state.plans??{}).some(p=>p.enabled))throw Error('TASK_USE_ORIGINAL_PLAN')
  const s=await scope()
  if(!matchesGrant(args,s)||args.commandId!==s.createCommandId)throw Error('TEXT_SCOPE_ONLY')
  return authenticated(link=>submit(link,'agent.sessions.create',args))
 }
 return locked(async(state,persist)=>{
  const g=activeGrant(state,scopeId)
  if(!matchesGrant(args,g)||g.createCommandId&&g.createCommandId!==args.commandId||g.sessionId&&!g.createCommandId)throw Error('OUTSIDE_TEST_SCOPE')
  if(g.schedulerAttempt)assertDispatch(state,g.schedulerAttempt,g)
  if(!g.schedulerAttempt)independentText(state,g,g.objective)
  else if(!Object.values(state.plans).some(p=>p.steps.some(s=>s.attempts.at(-1)?.commandId===g.schedulerAttempt&&s.attempts.at(-1).createId===args.commandId)))throw Error('SCHEDULE_CREATE_BINDING')
  g.createCommandId=args.commandId
  await persist(state)
  const receipt=await authenticated(link=>submit(link,'agent.sessions.create',args))
  verifyReceipt(receipt,args.commandId,'agent.sessions.create')
  if(receipt.status==='applied'&&receipt.sessionId)g.sessionId=receipt.sessionId
  g.createReceipt=receipt
  await persist(state)
  return {...receipt,scopeId:g.scopeId}
 })
}
export async function sendMessage(args,scopeId){
 const state=await readState()
 if(!state.active&&!scopeId){
  if(Object.values(state.plans??{}).some(p=>p.enabled))throw Error('TASK_USE_ORIGINAL_PLAN')
  const s=await scope()
  if(!s.turns.some(turn=>turn.commandId===args.commandId&&turn.text===args.text))throw Error('TEXT_SCOPE_ONLY')
  return authenticated(async link=>{const session=await checkedSession(link,args.sessionId,s);return submit(link,'agent.messages.send',args,session.idleRevision===args.expectedIdleRevision)})
 }
 return locked(async(state,persist)=>{
  const g=activeGrant(state,scopeId)
  if(!g.sessionId||g.sessionId!==args.sessionId)throw Error('OUTSIDE_TEST_SCOPE')
  const digest=hash(encodeAgentCommand('agent.messages.send',args))
  let task=state.tasks[args.commandId]
  if(task){
   if(g.schedulerAttempt&&g.schedulerAttempt!==args.commandId)throw Error('SCHEDULE_COMMAND_CHANGED')
   if(!g.schedulerAttempt)independentText(state,g,g.objective+'\n'+args.text)
   if(task.digest!==digest||task.scopeId!==g.scopeId)throw Error('COMMAND_ID_CONFLICT')
   if(task.receipt?.status==='applied'||task.receipt?.status==='rejected')return {...task.receipt,taskId:task.commandId,duplicate:true}
  }else{
   const prior=Object.values(state.tasks).filter(t=>t.scopeId===g.scopeId)
   if(g.schedulerAttempt){
    const plan=Object.values(state.plans).find(p=>p.steps.some(s=>s.attempts.at(-1)?.commandId===g.schedulerAttempt))
    const step=plan?.steps.find(s=>s.attempts.at(-1)?.commandId===g.schedulerAttempt)
    if(!step||g.schedulerAttempt!==args.commandId||step.attempts.at(-1).text!==args.text)throw Error('SCHEDULE_PAYLOAD_CHANGED')
   }else independentText(state,g,g.objective+'\n'+args.text)
   if(prior.length>=g.maxTurns)throw Error('TASK_TURN_LIMIT')
   if(g.model&&prior.some(t=>t.receipt?.status==='applied'))throw Error('SESSION_MODEL_UNVERIFIED')
   if(prior.some(t=>t.receipt?.status!=='rejected'&&!(t.execution?.durable&&terminal.has(t.execution.status))))throw Error('PRIOR_TASK_UNCONFIRMED')
   task={origin:g.schedulerAttempt?'schedule':'standalone-text',planId:g.planId,taskId:args.commandId,commandId:args.commandId,scopeId:g.scopeId,sessionId:g.sessionId,agentId:g.agentId,workspaceId:g.workspaceId,model:g.model,title:g.title,digest,createdAt:new Date().toISOString()}
  }
  const receipt=await authenticated(async link=>{
   const session=await checkedSession(link,args.sessionId,g)
   const isNew=!state.tasks[args.commandId]
   if(isNew){
    if(g.schedulerAttempt)assertDispatch(state,args.commandId,g)
    else if(Object.values(state.grants).some(x=>x.scopeId!==g.scopeId&&unresolvedGrant(state,x)))throw Error('PRIOR_TASK_UNCONFIRMED')
    if(g.nativeUntil&&!(Date.now()<Date.parse(g.nativeUntil)))throw Error('SCHEDULE_NATIVE_EXPIRED')
    if((g.authorizedRevision&&g.authorizedRevision!==session.idleRevision)||(g.workspaceCheck==='system_session'&&session.workspaceKind!=='system')||session.idleRevision!==args.expectedIdleRevision||session.activeExecutionId)throw Error('SESSION_NOT_IDLE_OR_REVISION_CHANGED')
    state.tasks[args.commandId]=task
    await persist(state)
   }
   return submit(link,'agent.messages.send',args,session.idleRevision===args.expectedIdleRevision)
  })
  verifyReceipt(receipt,args.commandId,'agent.messages.send',g.sessionId)
  task.receipt=receipt
  task.executionId=receipt.executionId
  task.userMessageId=receipt.result?.userMessageId
  task.assistantMessageId=receipt.result?.messageId
  await persist(state)
  return {...receipt,taskId:args.commandId}
 })
}
function verifyReceipt(r,id,method,sessionId){
 if(!r||r.commandId!==id||r.status!=='unconfirmed'&&r.method!==method||
    sessionId&&r.sessionId&&r.sessionId!==sessionId||
    r.executionId&&r.result?.executionId&&r.executionId!==r.result.executionId)
  throw Error('SCHEDULE_RECEIPT_MISMATCH')
}
// Read only: never issue an Agent command when a local intent already exists.
export async function lookupAttempt(plan,attempt,state){
 const grant=Object.values(state.grants).find(g=>g.schedulerAttempt===attempt.commandId)
 if(!grant||grant.agentId!==plan.agentId||grant.workspaceId!==plan.workspaceId||attempt.scopeId&&attempt.scopeId!==grant.scopeId)
  throw Error('SCHEDULE_GRANT_CHANGED')
 const t=state.tasks[attempt.commandId]
 const method=t?'agent.messages.send':'agent.sessions.create'
 const commandId=t?attempt.commandId:grant.createCommandId
 const base={commandId:commandId??attempt.commandId,method,sessionId:grant.sessionId,executionId:t?.executionId,messageId:t?.assistantMessageId}
 if(!t&&!commandId)return {...base,status:'no_intent'}
 if(t&&(t.scopeId!==grant.scopeId||!grant.sessionId||t.sessionId!==grant.sessionId||t.agentId!==plan.agentId||t.workspaceId!==plan.workspaceId||t.commandId!==commandId||attempt.sessionId&&attempt.sessionId!==t.sessionId)||
    !t&&attempt.createId!==commandId)throw Error('SCHEDULE_COMMAND_BINDING_MISMATCH')
 let receipt=t?t.receipt:grant.createReceipt
 if(!['applied','rejected'].includes(receipt?.status)){
  try{receipt=await authenticated(link=>link.call('agent.commands.get',{commandId}))}
  catch{return {...base,status:'unconfirmed'}}
 }
 verifyReceipt(receipt,commandId,method,t?.sessionId)
 if(receipt.status==='rejected'){
  if(t?.executionId||attempt.executionId)throw Error('SCHEDULE_RECEIPT_MISMATCH')
  return {...base,status:'rejected',receipt}
 }
 if(receipt.status!=='applied')return {...base,status:'unconfirmed'}
 if(!t){
  if(!receipt.sessionId||grant.sessionId&&grant.sessionId!==receipt.sessionId)return {...base,status:'unconfirmed'}
  return {...base,sessionId:receipt.sessionId,status:'session_only',receipt}
 }
 if(!receipt.executionId||receipt.sessionId!==t.sessionId)return {...base,status:'unconfirmed'}
 if([attempt.executionId,t.executionId].some(x=>x&&x!==receipt.executionId)||t.assistantMessageId&&receipt.result?.messageId!==t.assistantMessageId)
  throw Error('SCHEDULE_RECEIPT_MISMATCH')
 return {...base,status:'confirmed',receipt,executionId:receipt.executionId,messageId:receipt.result?.messageId}
}
export async function cancelTask(args){
 const state=await readState()
 const matches=Object.values(state.grants).filter(g=>g.parallel&&g.enabled&&g.sessionId===args.sessionId)
 const s=matches.length===1?activeGrant(state,matches[0].scopeId):state.active?activeGrant(state):await scope()
 return authenticated(async link=>{
  const session=await checkedSession(link,args.sessionId,s)
  return submit(link,'agent.executions.cancel',args,session.activeExecutionId===args.expectedExecutionId)
 })
}
export function readOriginal(sessionId,executionId){
 return inSession(sessionId,link=>observe(link,sessionId,executionId,0))
}
async function inSession(sessionId,fn){
 const state=await readState()
 if(sessionKnown(state,sessionId))return authenticated(async link=>{
  const {session}=await link.call('agent.sessions.get',{sessionId})
  const known=Object.values(state.tasks).find(t=>t.sessionId===sessionId)||Object.values(state.grants).find(g=>g.sessionId===sessionId)
  if(session.agentId!==known.agentId||session.workspaceId!==known.workspaceId)throw Error('OUTSIDE_TEST_SCOPE')
  return fn(link,session,state)
 })
 const s=await scope()
 return authenticated(async link=>fn(link,await checkedSession(link,sessionId,s)))
}
// Checkpoint integrity is verified before interpreting execution state. One subscription per wait, bounded pages.
async function observe(link,sessionId,executionId,waitMs){
  const buffer=[]
  link.onNotification((method,params)=>{
    if(method==='agent.events'||method==='agent.subscriptions.resetRequired'){
      const parsed=agentNotificationSchema.safeParse({jsonrpc:'2.0',method,params})
      if(parsed.success) buffer.push(parsed.data)
    }
  })
  const sub=await link.call('agent.sessions.subscribe',{sessionId})
  try{
    if(sub.mode!=='checkpoint') throw Error('CHECKPOINT_REQUIRED')
    const d=sub.checkpoint
    if(d.pageCount>32||BigInt(d.byteLength)>2097152n) throw Error('CHECKPOINT_TOO_LARGE')
    let pageCursor, execution, bytes=[]
    for(let i=0;i<d.pageCount;i++){
      const page=await link.call('agent.checkpoints.read',{subscriptionId:sub.subscriptionId,checkpointId:d.checkpointId,...(pageCursor?{pageCursor}:{})})
      const data=Buffer.from(encodeAgentCheckpointPage(page))
      if(page.pageIndex!==i||page.checkpointId!==d.checkpointId||hash(data)!==page.pageDigest) throw Error('CHECKPOINT_INTEGRITY_FAILED')
      bytes.push(data)
      for(const item of page.items) if(item.kind==='execution'&&item.value.executionId===executionId) execution=item.value
      pageCursor=page.nextCursor
    }
    const all=Buffer.concat(bytes)
    if(pageCursor!==null||BigInt(all.length)!==BigInt(d.byteLength)||hash(all)!==d.sha256) throw Error('CHECKPOINT_INTEGRITY_FAILED')
    if(execution&&(terminal.has(execution.status)||execution.status==='awaiting-approval')||waitMs===0) return {execution:execution??null,timedOut:false,cursor:d.cursor}
    await link.call('agent.subscriptions.activate',{subscriptionId:sub.subscriptionId,appliedCursor:d.cursor})
    let cursor=d.cursor
    const end=Date.now()+waitMs
    while(Date.now()<end){
      for(const n of buffer.splice(0)){
        if(n.params.subscriptionId!==sub.subscriptionId) continue
        if(n.method!=='agent.events'||n.params.streamEpoch!==cursor.streamEpoch||n.params.sessionId!==sessionId) throw Error('SUBSCRIPTION_RESET_REQUIRED')
        for(const e of n.params.events){
          if(BigInt(e.seq)<=BigInt(cursor.seq)) continue
          if(BigInt(e.seq)!==BigInt(cursor.seq)+1n) throw Error('EVENT_GAP')
          cursor={...cursor,seq:e.seq}
          if(e.kind==='execution.updated'&&e.payload.executionId===executionId) execution=e.payload
        }
        await link.call('agent.subscriptions.ack',{subscriptionId:sub.subscriptionId,cursor})
      }
      if(execution&&(terminal.has(execution.status)||execution.status==='awaiting-approval')) return {execution,timedOut:false,cursor}
      await new Promise(r=>setTimeout(r,250))
    }
    return {execution:execution??null,timedOut:true,cursor}
  } finally {try{await link.call('agent.subscriptions.close',{subscriptionId:sub.subscriptionId})}catch{}}
}
function executionSummary(r){
  const e=r.execution
  return {execution:e?{executionId:e.executionId,status:e.status,durable:e.durable,messageId:e.messageId,history:e.history,failure:e.failure?{reasonCode:e.failure.failure.reasonCode,retryable:e.failure.retryable}:undefined,persistenceFailure:Boolean(e.persistenceFailure)}:null,timedOut:r.timedOut,cursor:r.cursor}
}
async function resolveExecution(link,sessionId,executionId,waitMs,knownState,readOnly=false){
 const task=taskFor(knownState??await readState(),sessionId,executionId)
 if(task?.execution?.durable&&terminal.has(task.execution.status))return {execution:task.execution,timedOut:false,recovery:{status:'persisted_observation',taskId:task.taskId,observedAt:task.observedAt}}
 const r=await observe(link,sessionId,executionId,waitMs)
 if(r.execution){
  if(!readOnly)await saveObservation(sessionId,r.execution)
  return {...r,recovery:{status:'live_projection'}}
 }
 return {...r,recovery:{status:task?.assistantMessageId?'history_only':'unconfirmed',taskId:task?.taskId,messageId:task?.assistantMessageId,reason:'Execution absent from current projection; never resend automatically'}}
}
export async function executionStatus({sessionId,executionId,waitMs=0}){
 const task=taskFor(await readState(),sessionId,executionId)
 if(task?.execution?.durable&&terminal.has(task.execution.status))return {...executionSummary({execution:task.execution,timedOut:false}),recovery:{status:'persisted_observation',taskId:task.taskId,observedAt:task.observedAt}}
 return inSession(sessionId,async link=>{const r=await resolveExecution(link,sessionId,executionId,waitMs);return {...executionSummary(r),recovery:r.recovery}})
}
export function messages({sessionId,cursor,limit}){
  return inSession(sessionId,async(link,session)=>{
    const p=await link.call('agent.messages.list',{sessionId,historyRevision:session.historyRevision,partsMode:'paged',...(cursor!==undefined?{cursor}:{}),limit})
    return {items:p.items.map(m=>({messageId:m.messageId,revision:m.revision,role:m.role,status:m.status,model:m.model,usage:m.usage})),nextCursor:p.nextCursor,historyRevision:session.historyRevision}
  })
}
async function publicText(link,sessionId,content,cap=65536){
  if(!content)return null
  if('text'in content)return {text:content.text.slice(0,cap),truncated:content.text.length>cap}
  const ref=content.ref
  if(BigInt(ref.byteLength)>BigInt(cap)*4n)return {text:null,truncated:true,byteLength:ref.byteLength}
  const chunks=[];let offset='0',eof=false
  while(!eof){
    const r=await link.call('agent.content.read',{sessionId,contentId:ref.contentId,revision:ref.revision,offset,maxBytes:24000})
    const b=Buffer.from(r.dataBase64,'base64')
    if(r.offset!==offset||r.contentId!==ref.contentId||r.revision!==ref.revision||BigInt(r.nextOffset)!==BigInt(offset)+BigInt(b.length)||(!r.eof&&!b.length))throw Error('CONTENT_INTEGRITY_FAILED')
    chunks.push(b);offset=r.nextOffset;eof=r.eof
    if(BigInt(offset)>BigInt(cap)*4n)throw Error('CONTENT_TOO_LARGE')
  }
  const all=Buffer.concat(chunks)
  if(BigInt(all.length)!==BigInt(ref.byteLength)||hash(all)!==ref.sha256)throw Error('CONTENT_INTEGRITY_FAILED')
  return {text:all.toString('utf8').slice(0,cap),truncated:all.toString('utf8').length>cap}
}
// C1/2: an obsolete message revision cannot be repaired by shrinking the page.
// Preserve the caller's cursor contract. Never merge pages from two revisions.
export async function partPage(link,params){
 try{return await link.call('agent.parts.list',params)}
 catch(error){
  if(error.code===1000&&error.message==='Message revision expired')throw Error('MESSAGE_REVISION_EXPIRED')
  throw error
 }
}
export function records({sessionId,messageId,messageRevision,cursor,limit,metadataOnly=false}){
  return inSession(sessionId,async link=>{
    const p=await partPage(link,{sessionId,messageId,messageRevision,...(cursor!==undefined?{cursor}:{}),limit})
    const items=[]
    for(const part of p.items){
      if(part.kind==='reasoning')continue
      items.push({partId:part.partId,kind:part.kind,executionId:part.executionId,toolCallId:part.toolCallId,toolName:part.toolName,state:part.state,name:part.name,content:metadataOnly?undefined:await publicText(link,sessionId,part.content)})
    }
    return {items,nextCursor:p.nextCursor}
  })
}
export async function readFinalParts(link,sessionId,messageId,messageRevision,limit=10,audit){
 const text=[],recordRefs=[],files=[]
 const seen=new Set()
 let cursor,truncated=false,total=0
 for(let n=0;n<128;n++){
  const p=await partPage(link,{sessionId,messageId,messageRevision,limit,...(cursor?{cursor}:{})})
  for(const part of p.items){
   if(part.kind==='reasoning')continue
   if(part.kind==='text'){
    const x=await publicText(link,sessionId,part.content)
    total+=x?.text?.length??0
    if(total>262144)throw Error('RESULT_TOO_LARGE')
    if(x?.truncated)truncated=true
    text.push(x)
   }else{
    if(audit&&['tool-input','tool-output'].includes(part.kind)){
     audit.push({partId:part.partId,kind:part.kind,toolName:part.toolName,toolCallId:part.toolCallId,state:part.state,content:await publicText(link,sessionId,part.content)})
    }
    recordRefs.push({partId:part.partId,kind:part.kind,toolName:part.toolName,toolCallId:part.toolCallId})
    if(part.kind==='tool-input'&&part.content?.text&&['write','edit','read'].includes(part.toolName)){
     try{const input=JSON.parse(part.content.text);if(typeof input.path==='string')files.push({path:input.path,toolName:part.toolName,source:'tool_input_unverified'})}catch{}
    }
   }
  }
  if(!p.nextCursor)return {text,recordRefs,files,truncated,nextCursor:null,pages:n+1}
  if(seen.has(p.nextCursor))throw Error('PAGINATION_CURSOR_STALLED')
  seen.add(p.nextCursor)
  cursor=p.nextCursor
 }
 throw Error('PAGINATION_LIMIT')
}
export async function result(args,audit){
 // Restart at most once, from the durable execution and a fresh history anchor.
 try{return await anchoredResult(args,audit)}
 catch(error){
  if(error.message!=='MESSAGE_REVISION_EXPIRED')throw error
  return anchoredResult(args,audit)
 }
}
// Keep only the last complete result. Always revalidate the live session and message.
let recentParts
function anchoredResult({sessionId,executionId,pageSize=10,readOnly=false},audit){
 return inSession(sessionId,async(link,session,state)=>{
  const r=await resolveExecution(link,sessionId,executionId,0,state,readOnly)
  const e=r.execution
  if(!e||e.status!=='completed'||!e.durable||!e.messageId||!e.history)return {ready:false,execution:e?{status:e.status,durable:e.durable}:null,recovery:r.recovery}
  // Verify the exact anchor exists in the latest persisted history. Never substitute another turn.
  const visited=new Set()
  let cursor,anchor
  for(let n=0;n<30;n++){
   const p=await link.call('agent.messages.list',{sessionId,historyRevision:session.historyRevision,partsMode:'paged',limit:100,...(cursor?{cursor}:{})})
   anchor=p.items.find(m=>m.messageId===e.messageId)
   if(anchor||!p.nextCursor)break
   if(visited.has(p.nextCursor))throw Error('PAGINATION_CURSOR_STALLED')
   visited.add(p.nextCursor)
   cursor=p.nextCursor
  }
  if(!anchor||anchor.role!=='assistant'||anchor.status!=='success'||BigInt(anchor.revision)<BigInt(e.history.messageRevision))return {ready:false,execution:{status:e.status,durable:e.durable},recovery:{status:'anchor_unverified',messageId:e.messageId}}
  const pinned=taskFor(readOnly&&state?state:await readState(),sessionId,executionId)
  if(pinned?.assistantMessageId&&pinned.assistantMessageId!==e.messageId)throw Error('SCHEDULE_MESSAGE_ANCHOR_MISMATCH')
  const key=JSON.stringify([session.agentId,session.workspaceId,sessionId,executionId,e.messageId,e.history.messageRevision,session.historyRevision,anchor.revision,pageSize])
  const reusable=pinned?.execution?.durable&&session.historyRevision!=null&&anchor.revision!=null
  const hit=reusable&&recentParts?.key===key
  if(!hit)recentParts=undefined
  const collected=Array.isArray(audit)&&!hit?[]:undefined
  const parts=hit?structuredClone(recentParts.parts):await readFinalParts(link,sessionId,e.messageId,anchor.revision,pageSize,collected)
  if(collected)for(const row of collected)audit.push(row)
  const ready=parts.text.some(x=>x?.text)&&!parts.truncated
  const task=pinned
  if(!readOnly)await saveResult(sessionId,executionId,ready,anchor.model,anchor.usage,anchor.revision)
  if(!hit&&ready&&reusable&&Buffer.byteLength(JSON.stringify(parts))<=1048576)recentParts={key,parts:structuredClone(parts)}
  return {ready,identityStatus:!anchor.model?.providerId||!anchor.model.modelId?'unknown':!task?.model?'native_observed':task.model.providerId===anchor.model.providerId&&task.model.modelId===anchor.model.modelId?'matched':'mismatch',observedModel:anchor.model,modelRequirementMet:task?.model&&anchor.model?task.model.providerId===anchor.model.providerId&&task.model.modelId===anchor.model.modelId:null,messageId:e.messageId,messageRevision:anchor.revision,observedTerminalRevision:e.history.messageRevision,anchorRevisionChanged:anchor.revision!==e.history.messageRevision,execution:{status:e.status,durable:e.durable},recovery:r.recovery,usage:anchor.usage,usageScope:'anchor_message',...parts}
 })
}
export function interactions({sessionId,cursor,limit}){
  return inSession(sessionId,async link=>{
    const p=await link.call('agent.interactions.list',{sessionId,...(cursor!==undefined?{cursor}:{}),limit})
    return {items:p.items.map(i=>({interactionId:i.interactionId,executionId:i.executionId,status:i.status,toolName:i.toolName,summary:i.summary.slice(0,1000)})),nextCursor:p.nextCursor}
  })
}
