import {classifyWorkspace,requireWorkspace,modelEvidence} from './session-evidence.mjs'
import {randomUUID} from 'node:crypto'
import {query,authenticated} from './bridge.mjs'
import {locked,readState} from './task-state.mjs'
import {cachedCatalog,clearCatalog} from './catalog-cache.mjs'

const fail=message=>{throw Error(message)}
const now=()=>new Date().toISOString()
const normalize=s=>s?.trim().normalize('NFKC').toLowerCase()
const names=p=>[p.name,...p.aliases]
const sessions=p=>[p.mainSessionId,...p.children.map(c=>c.sessionId)].filter(Boolean)
const clean=s=>{
 const title=s?.trim()
 if(!title||title.length>100||/^Schedule\s/i.test(title)||/\b(?:sk-[\w-]{12,}|Bearer\s+\S+)|(?:password|api[_ -]?key|token|密码|密钥|令牌)\s*[:=：]\s*\S+/i.test(title))fail('SCHEDULE_INVALID_TITLE')
 return title
}
export function taskTitle(plan,step){
 if(step.title)return clean(step.title)
 const concise=s=>s?.split(/[，。；;：:\r\n]/)[0].trim()
 const project=plan.projectName??concise(plan.request)
 const task=step.taskName??concise(step.objective)
 return clean(project===task?project:project+'－'+task)
}
export function findProject(state,{projectId,projectName}){
 const all=Object.values(state.projects??{})
 const byId=projectId&&state.projects?.[projectId]
 const byName=projectName&&all.filter(p=>names(p).some(n=>normalize(n)===normalize(projectName)))
 if(projectId&&!byId||byName?.length>1||byId&&projectName&&!byName?.includes(byId))fail('SCHEDULE_PROJECT_CONFLICT')
 return byId||byName?.[0]
}
export function verifyAssociation(state,project,session){
 if(session.agentId!==project.agentId||session.workspaceId!==project.workspaceId)fail('SCHEDULE_PROJECT_SESSION_MISMATCH')
 if(Object.values(state.projects??{}).some(p=>p.projectId!==project.projectId&&sessions(p).includes(session.sessionId)))fail('SCHEDULE_PROJECT_SESSION_CONFLICT')
}
export async function currentAgentModel(id){
 const agent=(await all('agent.agents.list',{})).find(a=>a.agentId===id)
 if(!agent?.model?.providerId||!agent.model.modelId)fail('SCHEDULE_AGENT_MODEL_UNKNOWN')
 return {providerId:agent.model.providerId,modelId:agent.model.modelId}
}
export async function registeredWorkspace(agentId,workspaceId){
 const workspaces=await all("agent.workspaces.list",{agentId})
 return workspaces.find(w=>w.workspaceId===workspaceId)
}
async function all(method,args){
 let cursor,items=[]
 for(let i=0;i<20;i++){
  const r=await query(method,{...args,limit:100,...(cursor?{cursor}:{})})
  items.push(...r.items)
  if(!r.nextCursor)return items
  if(cursor===r.nextCursor)fail('PAGINATION_CURSOR_STALLED')
  cursor=r.nextCursor
 }
 fail('PAGINATION_LIMIT')
}
export async function inspectProject(project,history=true){
 const agents=await cachedCatalog('agent.agents.list',{},()=>all('agent.agents.list',{}))
 const agent=agents.find(a=>a.agentId===project.agentId)
 if(!agent)fail('SCHEDULE_PROJECT_AGENT_MISSING')
 const workspaces=await all('agent.workspaces.list',{agentId:project.agentId})
 const registered=workspaces.some(w=>w.workspaceId===project.workspaceId)
 let session
 if(project.mainSessionId){
  try{session=(await query('agent.sessions.get',{sessionId:project.mainSessionId})).session}
  catch(e){if(e.code==='NOT_FOUND'||e.message==='NOT_FOUND')fail('SCHEDULE_PROJECT_SESSION_MISSING');throw e}
 }
 if(session)verifyAssociation(await readState(),project,session)
 const workspaceCheck=classifyWorkspace(registered,session,project.agentId,project.workspaceId)
 // Only message headers. Never fetch message parts for routing or infer the next selection.
 let recent,visible=null,historyStatus='not_applicable'
 if(session&&history){
  try{
   const page=await authenticated(link=>link.call('agent.messages.list',{sessionId:session.sessionId,historyRevision:session.historyRevision,partsMode:'paged',limit:6}))
   recent=page.items.find(m=>m.role==='assistant'&&m.status==='success')
   historyStatus=recent?.model?'observed':'unknown_in_recent_page'
  }catch{historyStatus='metadata_unavailable'}
 }
 const lookup=recent?.model??agent.model
 if(lookup&&history){
  const args={agentId:project.agentId,search:lookup.modelId}
  try{
   const catalog=await cachedCatalog('agent.models.list',args,()=>all('agent.models.list',args))
   visible=catalog.some(m=>m.modelId===lookup.modelId&&m.providerId===lookup.providerId)
   if(!visible)clearCatalog()
  }catch{clearCatalog()}
 }
 const evidence={...modelEvidence(agent,session,recent,visible),historyStatus,lookupModel:lookup,modelSource:recent?.model?'last_execution':agent.model?'agent_default':'unknown'}
 return {...project,workspaceName:workspaces.find(w=>w.workspaceId===project.workspaceId)?.name,workspaceCheck,modelEvidence:evidence,restriction:'Exact model cannot be pinned on send. Native reuse requires separate explicit unrestricted-model authorization.',agentName:agent.name,agentModel:agent.model,mainTitle:session?.title??project.mainTitle,session,workspaceRegistered:registered,availableForDispatch:!session&&registered,nativeReady:!!session&&!session.activeExecutionId&&!!session.idleRevision&&['registered','system_session'].includes(workspaceCheck),modelConstraint:'unknown_until_execution',checkedAt:now()}
}
export async function projectOperation(action,args){
 const state=await readState()
 if(action==='project_list')return {items:Object.values(state.projects??{})}
 const existing=findProject(state,action==='project_bind'&&args.projectId?{projectId:args.projectId}:args)
 if(action==='project_resolve'||action==='project_refresh'){
  if(!existing)fail('SCHEDULE_PROJECT_NOT_FOUND')
  const inspected=await inspectProject(existing)
  if(action==='project_refresh')await locked(async(s,save)=>{const p=s.projects?.[existing.projectId];if(!p||p.mainSessionId!==existing.mainSessionId||p.agentId!==existing.agentId||p.workspaceId!==existing.workspaceId)fail('SCHEDULE_PROJECT_CONFLICT');p.mainTitle=inspected.mainTitle;p.agentName=inspected.agentName;p.checkedAt=inspected.checkedAt;await save(s)})
  return inspected
 }
 if(action==='project_unbind'){
  if(!existing)fail('SCHEDULE_PROJECT_NOT_FOUND')
  return locked(async(s,save)=>{if(Object.values(s.plans??{}).some(p=>p.enabled&&p.projectId===existing.projectId))fail('SCHEDULE_PROJECT_ACTIVE');delete s.projects[existing.projectId];await save(s);return {projectId:existing.projectId,unbound:true}})
 }
 if(action!=='project_bind')fail('SCHEDULE_PROJECT_NOT_FOUND')
 const project={projectId:existing?.projectId??randomUUID(),name:clean(args.projectName??existing?.name),aliases:args.aliases??existing?.aliases??[],agentId:args.agentId??existing?.agentId,workspaceId:args.workspaceId??existing?.workspaceId,mainSessionId:args.sessionId??existing?.mainSessionId,children:existing?.children??[],source:existing?.source??'explicit',createdAt:existing?.createdAt??now()}
 if(!project.agentId||!project.workspaceId)fail('SCHEDULE_PROJECT_CONFIRM_REQUIRED')
 if(existing?.children.length&&(existing.agentId!==project.agentId||existing.workspaceId!==project.workspaceId))fail('SCHEDULE_PROJECT_SESSION_MISMATCH')
 project.aliases.forEach(clean)
 const inspected=await inspectProject(project)
 return locked(async(s,save)=>{
  s.projects??={}
  if(Object.values(s.plans??{}).some(p=>p.enabled&&p.projectId===project.projectId))fail('SCHEDULE_PROJECT_ACTIVE')
  if(Object.values(s.projects).some(p=>p.projectId!==project.projectId&&names(p).some(n=>names(project).some(m=>normalize(n)===normalize(m)))))fail('SCHEDULE_PROJECT_CONFLICT')
  if(inspected.session)verifyAssociation(s,project,inspected.session)
  const saved={...project,modelPreference:existing&&existing.mainSessionId===project.mainSessionId&&existing.agentId===project.agentId&&existing.workspaceId===project.workspaceId?existing.modelPreference:undefined,agentName:inspected.agentName,mainTitle:inspected.mainTitle,checkedAt:inspected.checkedAt}
  if(existing?.workspaceRoot&&existing.mainSessionId===project.mainSessionId&&existing.agentId===project.agentId&&existing.workspaceId===project.workspaceId)saved.workspaceRoot=existing.workspaceRoot
  s.projects[project.projectId]=saved;await save(s);return saved
 })
}
export async function routePlan(raw){
 const state=await readState()
 let project=findProject(state,raw)
 if(!project&&raw.sessionId){
  const owners=Object.values(state.projects??{}).filter(p=>sessions(p).includes(raw.sessionId))
  if(owners.length>1||owners.length&&raw.projectName&&normalize(owners[0].name)!==normalize(raw.projectName))fail('SCHEDULE_PROJECT_SESSION_CONFLICT')
  project=owners[0]
 }
 if(project){
  if(raw.agentId&&raw.agentId!==project.agentId||raw.workspaceId&&raw.workspaceId!==project.workspaceId||raw.sessionId&&!sessions(project).includes(raw.sessionId))fail('SCHEDULE_PROJECT_SESSION_MISMATCH')
  const inspected=await inspectProject(project,!raw.allowNativeSessionModel)
  requireWorkspace(inspected.workspaceCheck)
  if(inspected.workspaceCheck==='system_session'&&(raw.sessionMode==='child'||raw.steps.some(s=>s.verification?.scope)||raw.finalVerification?.scope))fail('SCHEDULE_SYSTEM_SCOPE_UNVERIFIED')
  if(raw.workspaceRoot&&project.workspaceRoot&&raw.workspaceRoot!==project.workspaceRoot)fail('SCHEDULE_WORKSPACE_CONFIG_MISMATCH')
  const workspaceRoot=raw.workspaceRoot??(raw.allowNativeSessionModel&&(raw.steps.some(s=>s.verification?.scope)||raw.finalVerification?.scope)?project.workspaceRoot:undefined)
  return {...raw,workspaceRoot,projectId:project.projectId,projectName:project.name,agentId:project.agentId,workspaceId:project.workspaceId,route:{source:'project',workspaceName:inspected.workspaceName,workspaceCheck:inspected.workspaceCheck,modelEvidence:inspected.modelEvidence,agentName:inspected.agentName,mainSessionId:project.mainSessionId,mainTitle:inspected.mainTitle}}
 }
 if(raw.sessionId){
  const session=(await query('agent.sessions.get',{sessionId:raw.sessionId})).session
  if(raw.agentId&&raw.agentId!==session.agentId||raw.workspaceId&&raw.workspaceId!==session.workspaceId)fail('SCHEDULE_PROJECT_SESSION_MISMATCH')
  raw={...raw,agentId:session.agentId,workspaceId:session.workspaceId}
 }
 if(raw.projectName){
  if(raw.allowNativeSessionModel&&!raw.sessionId)fail('SCHEDULE_NATIVE_SESSION_REQUIRED')
  if(!raw.agentId||!raw.workspaceId)fail('SCHEDULE_PROJECT_CONFIRM_REQUIRED')
  project=await projectOperation('project_bind',{projectName:raw.projectName,agentId:raw.agentId,workspaceId:raw.workspaceId,sessionId:raw.sessionId})
  return routePlan({...raw,projectId:project.projectId})
 }
 return {...raw,route:{source:raw.sessionId?'explicit_session':raw.agentId?'explicit_agent':'legacy_default'}}
}
export async function selectSession(plan,step,state,previous,sameSession,selectedModel){
 const project=state.projects?.[plan.projectId]
 if(plan.projectId&&!project)fail('SCHEDULE_PROJECT_NOT_FOUND')
 const preferred=step.nativeSessionId??(step.status==='correcting'&&sameSession?previous?.sessionId:plan.sessionMode==='child'?undefined:plan.sessionId??project?.mainSessionId)
 const candidate=preferred??(sameSession&&plan.sessionMode!=='child'?previous?.sessionId:undefined)
 if(!candidate&&plan.allowNativeSessionModel)fail('SCHEDULE_NATIVE_SESSION_REQUIRED')
 if(!candidate)return {title:taskTitle(plan,step),reason:'new_session'}
 if(project&&!plan.sessionId&&plan.maxParallel>1&&step.status!=='correcting'&&!step.dependsOn.length&&plan.steps.some(s=>s.id!==step.id&&!s.dependsOn.length&&s.attempts.some(a=>a.sessionId===candidate)))return {title:taskTitle(plan,step),reason:'parallel_child'}
 const session=(await query('agent.sessions.get',{sessionId:candidate})).session
 verifyAssociation(state,project??{projectId:undefined,agentId:plan.agentId,workspaceId:plan.workspaceId},session)
 const reserved=Object.values(state.grants).some(g=>g.enabled&&g.sessionId===candidate)
 if(session.activeExecutionId||!session.idleRevision||reserved){
  if(!plan.sessionId&&plan.maxParallel>1&&plan.steps.some(s=>s.id!==step.id&&s.attempts.at(-1)?.sessionId===candidate&&['dispatching','running','waiting_result','verifying','awaiting_acceptance'].includes(s.status)))return {title:taskTitle(plan,step),reason:'parallel_child'}
  fail('SCHEDULE_PROJECT_SESSION_BUSY')
 }
 if(selectedModel)fail('SESSION_MODEL_UNVERIFIED')
 return {sessionId:candidate,title:session.title,reason:'existing_session'}
}
export function rememberSession(state,plan,sessionId,title,model){
 const project=state.projects?.[plan.projectId]
 if(!project)return
 if(!project.mainSessionId&&plan.sessionMode!=='child'){project.mainSessionId=sessionId;project.mainTitle=title;if(model)project.mainModel=model}
 else if(project.mainSessionId===sessionId){project.mainTitle=title;if(model)project.mainModel=model}
 else if(!project.children.some(c=>c.sessionId===sessionId))project.children.push({sessionId,title,model,planId:plan.planId})
 project.lastUsed=now()
}
