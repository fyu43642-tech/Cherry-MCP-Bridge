import {z} from 'zod'
import {readFile} from 'node:fs/promises'

const policy=JSON.parse(await readFile(new URL('../../config/native-policy.json',import.meta.url),'utf8'))
export const nativeGrant=z.strictObject({
 acceptUnknownPrice:z.literal(true),maxExecutions:z.number().int().nonnegative().optional(),
 maxCorrections:z.number().int().min(0).max(3).optional(),seconds:z.number().int().positive().max(policy.maxSeconds).default(policy.maxSeconds),
 acceptModelChanges:z.boolean().default(false)
})
export function nativeAdmission(p,s,registry,time=Date.now()){
 const g=p.nativeGrant
 if(!g)return 'SCHEDULE_NATIVE_GRANT_REQUIRED'
 const attempts=p.steps.flatMap(x=>x.attempts)
 if(!(time<Date.parse(p.nativeUntil)))return 'SCHEDULE_NATIVE_EXPIRED'
 if(g.maxExecutions!=null&&attempts.length>=g.maxExecutions)return 'SCHEDULE_NATIVE_TURN_LIMIT'
 if(g.maxCorrections!=null&&s.status==='correcting'&&attempts.filter(a=>a.isCorrection).length>=g.maxCorrections)return 'SCHEDULE_NATIVE_CORRECTION_LIMIT'
 const latest=attempts.slice().sort((a,b)=>String(a.startedAt).localeCompare(String(b.startedAt))).filter(a=>a.sessionId===(s.nativeSessionId??p.sessionId)).map(a=>a.result?.observedModel).filter(Boolean)
 if(attempts.some(a=>a.executionId&&!a.result?.observedModel&&(a.result||!p.steps.some(x=>x.attempts.at(-1)===a&&['dispatching','running','waiting_result'].includes(x.status)))))return 'SCHEDULE_NATIVE_MISSING_MODEL'
 const match=(r,m)=>r.providerId===m.providerId&&r.modelId===m.modelId
 if(!g.acceptModelChanges&&latest.some(m=>!match(m,latest[0])))return 'SCHEDULE_NATIVE_MODEL_CHANGED'
 const block=constraints(s,time)
 if(block)return 'SCHEDULE_NATIVE_'+block
 const scope=s.verification?.scope,needs=new Set(requirements(s))
 if([...needs].every(c=>c==='text')&&!scope)return
 if(g.acceptModelChanges)return 'SCHEDULE_NATIVE_TOOL_MODEL_UNBOUND'
 if(!latest.length)return g.acceptUnknownPrice&&p.mode==='native'&&p.sessionId&&scope?.audit?undefined:'SCHEDULE_NATIVE_TOOL_MODEL_UNBOUND'
 const row=registry.models.find(r=>r.agentId===p.agentId&&r.workspaceId===p.workspaceId&&match(r,latest.at(-1)))
 if(!scope?.audit||capabilityGap(row,s))return 'SCHEDULE_NATIVE_CAPABILITY_UNVERIFIED'
}

export function requirements(step){
 const need=new Set(step.requires??['text']),scope=step.verification?.scope
 const text=[step.objective,step.input,step.output,step.acceptance,step.correction].filter(Boolean).join('\n')
 const detect=(cap,pattern)=>{if(pattern.test(text))need.add(cap)}
 detect('create',/(创建|新建|写入|生成|导出|保存).{0,14}(文件|目录|脚本|报告|\.[a-z0-9]+)|\b(create|write|save|export)\b.{0,24}(file|script|directory|\.\w+)/i)
 detect('edit',/(修改|编辑|更新|修复|追加).{0,15}(文件|源码|代码|脚本|\.\w+)|\b(edit|modify|append|patch)\b.{0,22}(file|script|code|\.\w+)/i)
 detect('read',/(读取|遍历|扫描).{0,14}(目录|文件|源码)|\bread (?:the )?(?:files?|directory)\b/i)
 detect('test',/(?:执行|运行|通过|编写|回归|跑).{0,6}(测试|断言)|\b(?:pytest|unittest|run tests?|npm test)\b/i)
 detect('run',/运行程序|执行脚本|运行脚本|启动软件|\brun (?:the )?(?:script|program)\b/i)
 detect('terminal',/调用终端|终端执行|使用终端|命令行运行|\b(terminal|powershell|bash|shell command)\b/i)
 detect('code',/编写.{0,10}(脚本|代码|程序)|\b(write code|implement|programming)\b/i)
 if(scope?.create?.length)need.add('create')
 if(scope?.modify?.length)need.add('edit')
 if(scope?.remove?.length||/删除文件|删除目录|\bdelete files?\b/i.test(text))need.add('remove')
 if(scope?.allowTerminal)need.add('terminal')
 if(step.software||need.has('test'))need.add('run')
 if(need.has('run'))need.add('terminal')
 if(need.has('edit'))need.add('read')
 if(/(?:执行|运行|调用|启动).{0,16}(?:\.py|pytest|python|终端|命令行)|(?:python|node|powershell)\s+(?:-m\s+|[^\n]{0,60}\.(?:py|js|mjs|ps1))|(?:终端|命令行).{0,10}(?:测试|调用|执行|运行)/i.test(text))for(const cap of ['run','terminal'])need.add(cap)
 if(/(?:创建|新建|实现|编写).{0,10}(?:程序|项目|脚本)|\b(?:create|implement) (?:a )?(?:program|project|script)\b/i.test(text))for(const cap of ['create','code'])need.add(cap)
 if(step.verification?.rules?.some(r=>r.kind==='python')&&need.has('code')&&scope?.allowTerminal)for(const c of ['test','run','terminal'])need.add(c)
 if(step.status==='correcting'&&[...need].some(x=>x!=='text'))need.add('correction')
 if(['create','edit','remove','read','terminal'].some(x=>need.has(x)))need.add('tools')
 return [...need]
}
export function constraints(s,time=Date.now()){
 const scope=s.verification?.scope,needs=requirements(s)
 if(needs.includes('remove'))return 'REMOVE_UNVERIFIED'
 if(needs.some(x=>x!=='text')&&(!scope||!scope.audit))return 'AUDITED_SCOPE_REQUIRED'
 if(needs.includes('create')&&!scope?.create.length||needs.includes('edit')&&!scope?.modify.length)return 'FILE_GRANT_REQUIRED'
 if(needs.includes('terminal')&&!scope?.allowTerminal)return 'TERMINAL_GRANT_REQUIRED'
 const text=[s.objective,s.input,s.output,s.acceptance,s.correction].join(' ')
 if(!s.software&&/(?:运行|调用|实测|创建|run|execute|open|render).{0,22}(?:blender|博途|tia portal|plcsim|plc工程)|(?:blender|博途|tia portal|plcsim).{0,24}(?:运行|调用|建模|渲染|编译|render|execute)/i.test(text))return 'SOFTWARE_NAME_REQUIRED'
 return null
}
// Unknown history is not a denial. Tool consent, current identity and payment consent are separate gates.
export function capabilityGap(row,step){
 if(row?.availability&&!['available','unknown','unverified'].includes(row.availability))return 'availability not confirmed'
 const blocked=requirements(step).filter(k=>['failed','unsupported','denied','unavailable',false].includes(row?.capabilities?.[k]))
 if(blocked.length)return 'unsupported: '+blocked.join(',')
}
export function evidenceAge(row,time=Date.now()){
 if(!row)return 'missing'
 if(row.expiresAt&&!(Date.parse(row.expiresAt)>time)||row.evidenceTTLms&&!(time-Date.parse(row.lastSuccess)<=row.evidenceTTLms))return 'historical'
 return 'recorded'
}
export function failureScope(reason){
 if(['quota','provider_unavailable'].includes(reason))return 'provider'
 if(reason==='model_not_found')return 'model'
 if(['permission','agent_permission','tool_permission'].includes(reason))return 'agent_permission'
 if(/workspace|outside_scope/i.test(reason))return 'workspace'
 if(/session/i.test(reason))return 'session'
 if(/tool/i.test(reason))return 'tool'
 if(/environment|dependency|not_installed/i.test(reason))return 'environment'
 return 'review'
}
export function identity(plan,step,receipt){
 const match=(a,b)=>a.providerId===b.providerId&&a.modelId===b.modelId
 const observed=receipt?.observedModel
 if(!observed?.providerId||!observed.modelId)return 'unknown'
 if(plan.allowNativeSessionModel){
  const prior=plan.steps.flatMap(x=>x.attempts).filter(a=>a.commandId!==step.attempts.at(-1)?.commandId&&a.sessionId===(step.nativeSessionId??plan.sessionId)&&a.result?.observedModel).sort((a,b)=>String(a.startedAt).localeCompare(String(b.startedAt))).at(-1)
  if((!plan.nativeGrant?.acceptModelChanges||requirements(step).some(k=>k!=='text'))&&prior&&!match(prior.result.observedModel,observed))return 'changed'
  return 'native_observed'
 }
 const expected=step.attempts.at(-1)?.model
 return expected&&match(expected,observed)&&receipt.modelRequirementMet!==false?'matched':'mismatch'
}

export function independentText(state,grant,text){
 if(grant.schedulerAttempt||grant.origin!=='standalone-text'||!grant.independent||grant.maxTurns!==1||!grant.acceptUnknownPrice)throw Error('TASK_EXPLICIT_INDEPENDENT_CONSENT_REQUIRED')
 if(Object.values(state.plans??{}).some(p=>p.enabled&&(p.workspaceId===grant.workspaceId||p.sessionId&&p.sessionId===grant.sessionId)))throw Error('TASK_USE_ORIGINAL_PLAN')
 if(Object.values(state.projects??{}).some(p=>grant.sessionId&&(p.mainSessionId===grant.sessionId||p.children?.some(x=>x.sessionId===grant.sessionId))))throw Error('TASK_PROJECT_SCHEDULE_REQUIRED')
 if(Object.values(state.plans??{}).some(p=>grant.sessionId&&(p.sessionId===grant.sessionId||p.steps.some(s=>s.attempts.some(a=>a.sessionId===grant.sessionId)))))throw Error('TASK_USE_ORIGINAL_PLAN')
 if(Object.values(state.tasks).some(t=>t.sessionId===grant.sessionId&&t.origin==='schedule'))throw Error('TASK_USE_ORIGINAL_PLAN')
 if(constraints({objective:text})||requirements({objective:text}).some(k=>k!=='text')||/software|工具调用|文件操作|执行命令|[A-Za-z]:[\\/]|(?:planId|budget|预算|硬上限|限定模型|仅限供应商)/i.test(text))throw Error('TASK_CONSTRAINED_PLAN_REQUIRED')
}
