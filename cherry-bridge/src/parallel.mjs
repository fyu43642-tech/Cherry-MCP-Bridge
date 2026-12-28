import {readFile} from 'node:fs/promises'
import {resolve,relative,isAbsolute,sep} from 'node:path'
const config=JSON.parse(await readFile(new URL('../../config/parallel.json',import.meta.url),'utf8'))
if(!isAbsolute(config.workspacePath))throw Error('SCHEDULE_ABSOLUTE_WORKSPACE_REQUIRED')
export const limits=config
export const occupied=s=>['dispatching','running','waiting_result','verifying','awaiting_acceptance','uncertain','uncertain_verification'].includes(s.status)
const bindings=JSON.parse(await readFile(new URL('../../config/acceptance.json',import.meta.url),'utf8')).projectRoots??[]
export function resource(step,plan){
 const scope=step.verification?.scope
 if(!scope)return {root:null,write:false,textOnly:step.requires.every(x=>x==='text')&&step.verification?.rules.every(r=>r.kind==='reply'||r.kind==='semantic')}
 const binding=bindings.find(x=>x.workspaceId===plan?.workspaceId&&x.projectId===plan?.projectId)
 return {root:resolve(binding?.root??step.verification?.localRoot??config.workspacePath,scope.root).toLowerCase(),write:!!(scope.create.length||scope.modify.length||scope.remove.length||scope.allowTerminal||step.verification.rules.some(r=>r.kind==='python'))}
}
function contains(a,b){const r=relative(a,b);return r===''||(!isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+sep))}
export function conflict(a,b){
 if(!a.root||!b.root)return (!a.root&&!a.textOnly)||(!b.root&&!b.textOnly)
 return (contains(a.root,b.root)||contains(b.root,a.root))&&(a.write||b.write)
}
export function ready(plan){
 const active=plan.steps.filter(occupied), selected=[], waiting=[]
 let slots=plan.maxParallel-active.filter(s=>!['awaiting_acceptance','uncertain_verification'].includes(s.status)).length
 for(const step of plan.steps){
  if(!['pending','correcting','switching'].includes(step.status)||!step.dependsOn.every(id=>plan.steps.find(s=>s.id===id).status==='completed'))continue
  const r=resource(step,plan),blocks=[...active,...selected].filter(s=>conflict(r,resource(s,plan))||plan.allowNativeSessionModel&&(step.nativeSessionId??plan.sessionId)===(s.nativeSessionId??plan.sessionId)).map(s=>s.id)
  if(blocks.length||slots<=0||(!r.root&&!r.textOnly)){waiting.push({step:step.id,conflicts:blocks,reason:blocks.length?'resource_conflict':slots<=0?'concurrency_limit':'scope_required'});continue}
  selected.push(step);slots--
 }
 return {active:active.map(s=>s.id),selected:selected.map(s=>s.id),waiting}
}


// Grant revocation and resource ownership are deliberately independent.
export function pendingTask(t){
 return !!t&&t.receipt?.status!=='rejected'&&!(t.execution?.durable&&['completed','failed','cancelled','interrupted'].includes(t.execution.status))
}
export function unresolvedGrant(state,g){
 if(!g)return false
 if(g.createCommandId&&!g.sessionId&&!['rejected'].includes(g.createReceipt?.status))return true
 return Object.values(state.tasks).some(t=>t.scopeId===g.scopeId&&pendingTask(t))
}
export function held(state,p,s){
 const a=s.attempts?.at(-1)
 const grant=a&&Object.values(state.grants).find(g=>g.scopeId===a.scopeId||g.schedulerAttempt===a.commandId)
 return occupied(s)||!!(a&&(pendingTask(state.tasks[a.commandId])||unresolvedGrant(state,grant)))
}
export function unsafeEvidence(v){
 return v?.items?.some(i=>['scope','audit'].includes(i.kind)&&['failed','error'].includes(i.status))
}
export function safetyStop(p){
 return p.steps.some(x=>x.status==='uncertain_verification'||x.status==='uncertain'||
  unsafeEvidence(x.attempts.at(-1)?.verification))||unsafeEvidence(p.finalAcceptance)||p.finalAcceptance?.status==='verifying'
}
export function canDispatch(state,plan,step){
 // A fresh ledger read deserializes different objects, even for the very same turn.
 const p=state.plans?.[plan.planId]
 const s=p?.steps.find(x=>x.id===step?.id)
 if(!s||s.status!==step.status||s.attempts.at(-1)?.commandId!==step.attempts.at(-1)?.commandId)return false
 const busy=p.steps.filter(x=>x!==s&&occupied(x)&&!['awaiting_acceptance','uncertain_verification'].includes(x.status))
 if(busy.length>=(p.maxParallel??1))return false
 if(!p.enabled||p.cancelRequested||safetyStop(p))return false
 if(Object.values(state.grants).some(g=>!g.schedulerAttempt&&(g.enabled||unresolvedGrant(state,g))))return false
 if(!s.dependsOn.every(id=>p.steps.find(x=>x.id===id)?.status==='completed'))return false
 const last=s.attempts.at(-1)
 if(s.status!=='dispatching'&&held(state,p,s))return false
 for(const other of Object.values(state.plans??{})){
  if(other!==p&&(other.workspaceId===p.workspaceId||!other.workspaceId||!p.workspaceId)&&
    ((other.enabled&&safetyStop(other))||other.finalAcceptance?.status==='verifying'||(other.enabled&&other.steps.some(t=>t.status==='verifying'))))return false
  for(const x of other.steps){
   if(other===p&&x===s)continue
   if(!held(state,other,x))continue
   if(other!==p&&(conflict(resource(x,other),resource(s,p))||other.workspaceId===p.workspaceId&&safetyStop(other)))return false
   if(other===p&&conflict(resource(s,p),resource(x,p)))return false
   const sid=x.attempts.at(-1)?.sessionId??x.nativeSessionId
   if(sid&&sid===(last?.sessionId??s.nativeSessionId??p.sessionId))return false
  }
 }
 return true
}
