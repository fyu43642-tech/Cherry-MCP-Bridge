import {readFile,lstat,readdir,realpath} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {resolve,relative,isAbsolute,sep,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import {z} from 'zod'
import {metric} from './efficiency.mjs'
const config=JSON.parse(await readFile(new URL('../../config/acceptance.json',import.meta.url),'utf8'))
const sha=b=>createHash('sha256').update(b).digest('hex')
const pathSpec=z.string().min(1).max(240).refine(v=>v==='.'||(!isAbsolute(v)&&!v.includes(':')&&!v.includes('\\')&&v.split('/').every(x=>x&&x!=='.'&&x!=='..')),'relative slash-separated path required')
const common={id:z.string().min(1).max(80),required:z.boolean().default(true)}
const field=z.strictObject({path:z.array(z.string()).min(1),type:z.enum(['string','number','boolean','object','array','null']).optional(),equals:z.json().optional()})
export const verificationSchema=z.strictObject({
 scope:z.strictObject({root:pathSpec,autoBackups:z.boolean().optional(),scratch:pathSpec.optional(),create:z.array(pathSpec).default([]),modify:z.array(pathSpec).default([]),remove:z.array(pathSpec).default([]),audit:z.boolean().default(true),allowTerminal:z.boolean().default(false)}).optional(),
 rules:z.array(z.discriminatedUnion('kind',[
  z.strictObject({...common,kind:z.literal('reply'),equals:z.string()}),
  z.strictObject({...common,kind:z.literal('file'),path:pathSpec,type:z.enum(['file','directory']).default('file'),minBytes:z.number().int().nonnegative().optional(),maxBytes:z.number().int().nonnegative().optional(),sha256:z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),contains:z.array(z.string()).optional(),forbidden:z.array(z.string()).optional(),utf8:z.boolean().optional()}),
  z.strictObject({...common,kind:z.literal('inventory'),paths:z.array(pathSpec)}),
  z.strictObject({...common,kind:z.literal('json'),path:pathSpec,fields:z.array(field).default([]),equals:z.json().optional()}),
  z.strictObject({...common,kind:z.literal('csv'),path:pathSpec,header:z.array(z.string()),rows:z.number().int().nonnegative().optional(),requiredColumns:z.array(z.string()).default([]),nonempty:z.array(z.string()).default([]),numeric:z.array(z.string()).default([]),sum:z.record(z.string(),z.number()).optional()}),
  z.strictObject({...common,kind:z.literal('python'),script:pathSpec,scriptSha256:z.string().regex(/^[a-fA-F0-9]{64}$/),args:z.array(pathSpec).default([]),timeoutMs:z.number().int().min(1000).max(30000).default(15000),exitCode:z.number().int().default(0),stdoutContains:z.array(z.string()).default([]),stdoutJson:z.json().optional(),minTests:z.number().int().positive().optional(),assertionMarker:z.string().min(1).optional()}),
  z.strictObject({...common,kind:z.literal('semantic'),question:z.string().min(1)})
 ])).min(1).max(30),
 autoCorrect:z.boolean().default(true)
}).superRefine((v,ctx)=>{
 if(v.rules.some(r=>!['reply','semantic'].includes(r.kind))&&!v.scope)ctx.addIssue({code:'custom',message:'file rules require scope'})
 if(new Set(v.rules.map(r=>r.id)).size!==v.rules.length)ctx.addIssue({code:'custom',message:'duplicate rule IDs'})
 if(v.scope&&[...v.scope.create,...v.scope.modify,...v.scope.remove].includes('.'))ctx.addIssue({code:'custom',message:'scope changes require exact file paths'})
})
if(!isAbsolute(config.workspacePath)||!isAbsolute(config.python))throw Error('ACCEPTANCE_ABSOLUTE_CONFIGURATION_REQUIRED')
const workspace=resolve(config.workspacePath)
function workspaceFor(id,v){
 if(id===config.workspaceId)return workspace
 const entry=config.projectRoots?.find(x=>x.workspaceId===id)
 if(!entry&&v?.localRoot&&isAbsolute(v.localRoot))return v.localRoot
 if(!entry||!isAbsolute(entry.root))throw Error('ACCEPTANCE_WORKSPACE_UNVERIFIED')
 return resolve(entry.root)
}
function validateScratch(v){
 const s=v.scope,d=s.scratch
 if(s.autoBackups&&!s.audit)throw Error("ACCEPTANCE_BACKUP_AUDIT_REQUIRED")
 if(!d)return
 const paths=[...s.create,...s.modify,...s.remove,...v.rules.flatMap(x=>[x.path,x.script,...(x.paths??[])].filter(x=>typeof x==='string'))]
 if(!s.audit||!(/^[a-zA-Z0-9_-]{1,64}$/).test(d)||paths.some(p=>p.split('/')[0].toLowerCase()===d.toLowerCase()))throw Error('ACCEPTANCE_SCRATCH_CONFLICT')
}
const temporary=(s,path)=>!!s.scratch&&(path===s.scratch||path.startsWith(s.scratch+'/'))

export async function dispatchPaths(plan,step,session){
 const scope=step.verification?.scope
 if(!scope){
  if(step.requires.some(c=>['read','create','edit','terminal','run','code','test'].includes(c)))throw Error('ACCEPTANCE_EXPLICIT_SCOPE_REQUIRED')
  return
 }
 if(session&&(session.agentId!==plan.agentId||session.workspaceId!==plan.workspaceId||session.workspaceKind!=='registered'))throw Error('ACCEPTANCE_SESSION_BINDING_MISMATCH')
 const workspace=workspaceFor(plan.workspaceId,step.verification)
 if(plan.workspaceRoot&&workspace!==plan.workspaceRoot)throw Error("ACCEPTANCE_WORKSPACE_ROOT_MISMATCH")
 if(plan.workspaceId!==config.workspaceId){
  const bound=config.projectRoots.find(x=>x.workspaceId===plan.workspaceId)
  if(!bound||plan.workspaceRoot&&bound.projectId!==plan.projectId){
   if(!plan.projectId||!plan.allowNativeSessionModel||!plan.sessionId||!scope.audit||plan.workspaceRoot!==workspace||
      session&&session.sessionId!==(step.nativeSessionId??plan.sessionId))throw Error('ACCEPTANCE_PROJECT_BINDING_REQUIRED')
  }else if(!plan.allowNativeSessionModel||plan.projectId!==bound.projectId||plan.agentId!==bound.agentId||
    plan.sessionId!==bound.sessionId||(step.nativeSessionId??plan.sessionId)!==bound.sessionId||
    session&&session.sessionId!==bound.sessionId||!scope.audit)throw Error('ACCEPTANCE_PROJECT_BINDING_REQUIRED')
 }
 validateScratch(step.verification)
 const base=await baseFor(step.verification,plan.workspaceId)
 const st=await lstat(base)
 if(!st.isDirectory()||st.isSymbolicLink()||await realpath(base)!==base)throw Error('ACCEPTANCE_DIRECTORY_UNVERIFIED')
 if(scope.scratch)await safe(base,scope.scratch)
 const files=[...scope.create,...scope.modify,...scope.remove]
 if(scope.root==='.'&&(files.length||scope.allowTerminal||scope.scratch))throw Error('ACCEPTANCE_DEDICATED_ROOT_REQUIRED')
 for(const file of files)await safe(base,file)
 const fields=[plan.request,plan.authorization,plan.objective,plan.deliverables,step.objective,step.input,step.output,step.acceptance,step.correction]
 for(const value of fields.filter(Boolean)){
  // Mask only the scheme. A local path after or inside the URL must still be checked.
  const line=String(value).replace(/(?<![a-zA-Z0-9])https?:\/\/(?=[^\s/\\])/gi,'URL@')
  for(const m of line.matchAll(/[A-Za-z]:[\\/][^\r\n"'，。；;<>|]*|\\\\[^\s]+/g)){
   // A directory may precede the Chinese phrase “内…”. Never strip a path component.
   const literal=m[0].trim()
   const path=literal.startsWith(base+' ')&&/^\s+内[^\\/:]*$/u.test(literal.slice(base.length))?base:literal
   if(!isAbsolute(path)||!inside(base,resolve(path))||path.split(/[\\/]/).includes('..')||path.slice(2).includes(':'))throw Error('ACCEPTANCE_PROMPT_PATH_OUTSIDE_SCOPE')
  }
  if(/(?:^|[\s"'：])(?:\.{2}[\\/]|[A-Za-z]:(?![\\/])\w|~[\\/]|%[^%]+%[\\/]|[$]env:|[\\/](?![\\/]))/im.test(line))throw Error('ACCEPTANCE_AMBIGUOUS_PATH')
 }
 return {workspaceId:plan.workspaceId,workspaceRoot:workspace,workingDirectory:base,acceptanceRoot:base,authorizedPaths:[...new Set(files)].map(f=>resolve(base,f)),...(scope.autoBackups?{autoBackups:'Only new numbered .blend or .FCStd backups and matching .FCBak sidecars. No deletion or overwriting.'}:{}),...(scope.scratch?{scratch:resolve(base,scope.scratch),cleanup:'Only new scratch files may be deleted. Save intermediate versions there. Never delete deliverables or existing files.'}:{}),instruction:'Use absolute paths only. Set terminal working directory to workingDirectory first. No other write targets.'}
}
const inside=(base,p)=>{const r=relative(base,p);return r===''||(!r.startsWith('..'+sep)&&r!=='..'&&!isAbsolute(r))}
async function safe(base,name){
 if(isAbsolute(name)||name.includes(':')||name.includes('\\')||name.split('/').some(x=>x==='..'||/[. ]$/.test(x)&&x!=='.'))throw Error('ACCEPTANCE_UNSAFE_PATH')
 const target=resolve(base,name)
 if(!inside(base,target))throw Error('ACCEPTANCE_PATH_OUTSIDE')
 // Reject junctions/reparse links in every existing path component.
 let current=base
 const baseStat=await lstat(base)
 if(baseStat.isSymbolicLink()||!baseStat.isDirectory())throw Error('ACCEPTANCE_UNSAFE_PATH')
 for(const part of relative(base,target).split(sep).filter(Boolean)){
  current=resolve(current,part)
  try{const st=await lstat(current);if(st.isSymbolicLink())throw Error('ACCEPTANCE_UNSAFE_PATH');if(!inside(base,await realpath(current)))throw Error('ACCEPTANCE_UNSAFE_PATH')}
  catch(e){if(e.code==='ENOENT')break;throw e}
 }
 return target
}
async function baseFor(v,workspaceId){
 const workspace=workspaceFor(workspaceId,v)
 if(workspaceId!==config.workspaceId&&(v.scope.root==='.'||!v.scope.audit))throw Error('ACCEPTANCE_DEDICATED_ROOT_REQUIRED')
 if(await realpath(workspace)!==workspace)throw Error('ACCEPTANCE_UNSAFE_PATH')
 return safe(workspace,v.scope.root)
}
async function bytes(base,name){
 const p=await safe(base,name),st=await lstat(p)
 if(!st.isFile()||st.size>config.maxBytes)throw Error('ACCEPTANCE_FILE_LIMIT')
 return readFile(p)
}
const utf8=b=>new TextDecoder('utf-8',{fatal:true}).decode(b)
export async function snapshot(v,workspaceId){
 if(!v.scope)return null
 const started=performance.now()
 const workspace=workspaceFor(workspaceId,v),base=await baseFor(v,workspaceId),entries={}
 let count=0,total=0
 async function walk(path,name){
  let st
  try{st=await lstat(path)}catch(e){if(e.code==='ENOENT'){if(name==='.')return;throw e}}
  if(++count>config.maxFiles||st.isSymbolicLink())throw Error('ACCEPTANCE_SNAPSHOT_LIMIT_OR_LINK')
  if(!inside(workspace,await realpath(path)))throw Error('ACCEPTANCE_UNSAFE_PATH')
  if(st.isDirectory()){
   entries[name]={type:'directory',mtimeMs:st.mtimeMs}
   for(const child of (await readdir(path)).sort())await walk(resolve(path,child),name==='.'?child:name+'/'+child)
  }else if(st.isFile()){
   total+=st.size;if(total>config.maxBytes)throw Error('ACCEPTANCE_SNAPSHOT_LIMIT')
   entries[name]={type:'file',size:st.size,mtimeMs:st.mtimeMs,sha256:sha(await readFile(path))}
  }else throw Error('ACCEPTANCE_UNSAFE_PATH')
 }
 await walk(base,'.')
 metric('acceptance','snapshot',performance.now()-started,{files:count,bytes:total});return {root:v.scope.root,at:new Date().toISOString(),entries}
}
// Allow only the appearance of a newly generated sidecar, never overwrites or deletion.
function newBackup(scope,path,before){
 if(!scope.autoBackups||!scope.audit||Object.keys(before.entries).some(x=>x.toLowerCase()===path.toLowerCase()))return false
 return [...scope.create,...scope.modify].some(name=>{
  if(/\.blend$/i.test(name))return path.startsWith(name)&&/^[1-9]\d*$/.test(path.slice(name.length))
  if(!/\.fcstd$/i.test(name))return false
  const stem=name.slice(0,-6)
  return path.startsWith(name)&&/^[1-9]\d*$/.test(path.slice(name.length))||
   path.startsWith(stem)&&/^(?:\.FCStd)?(?:\.\d{8}-\d{6})?\.FCBak$/i.test(path.slice(stem.length))
 })
}
export function diff(before,after,scope){
 if(!before||!after)return {changes:[],violations:[]}
 const changes=[],violations=[]
 for(const path of new Set([...Object.keys(before.entries),...Object.keys(after.entries)])){
  const a=before.entries[path],b=after.entries[path]
  let op
  if(!a)op='create'
  else if(!b)op='remove'
  else if(a.type!==b.type||a.sha256!==b.sha256||a.size!==b.size||(a.type==='file'&&a.mtimeMs!==b.mtimeMs))op='modify'
  if(!op)continue
  const type=(b??a).type
  const allowed=op==='create'&&type==='file'&&newBackup(scope,path,before)||op==='create'&&temporary(scope,path)&&!before.entries[scope.scratch]||scope[op].includes(path)||(op==='create'&&type==='directory'&&scope.create.some(x=>path==='.'||x.startsWith(path+'/')))
  const change={path,op,type,allowed,before:a,after:b}
  changes.push(change);if(!allowed)violations.push(change)
 }
 return {changes,violations}
}
export function parseCsv(text){
 const rows=[];let row=[],value='',quoted=false,closed=false
 for(let i=0;i<text.length;i++){
  const c=text[i]
  if(quoted){if(c==='"'&&text[i+1]==='"'){value+='"';i++}else if(c==='"'){quoted=false;closed=true}else value+=c;continue}
  if(c==='"'){if(value||closed)throw Error('invalid CSV quote');quoted=true;continue}
  if(c===','||c==='\n'||c==='\r'){
   row.push(value);value='';closed=false
   if(c!==','){if(c==='\r'&&text[i+1]==='\n')i++;rows.push(row);row=[]}
  }else{if(closed)throw Error('invalid CSV after quote');value+=c}
 }
 if(quoted)throw Error('unterminated CSV quote')
 if(value||row.length||closed){row.push(value);rows.push(row)}
 return rows
}
const equal=(a,b)=>isDeepStrictEqual(a,b)
const run=promisify(execFile)
function item(rule,status,actual,reason){const serialized=JSON.stringify(actual);if(serialized?.length>65536)actual={truncated:true,preview:serialized.slice(0,65000)};return {id:rule.id,kind:rule.kind,required:rule.required,status,actual,reason}}
// Local operator policy in acceptance.json only. A plan cannot grant test execution.
async function trustedRunner(rule,v,workspaceId){
 const approved=config.trustedPython?.find(t=>t.workspaceId===workspaceId&&t.root===v.scope.root&&
  t.script===rule.script&&t.scriptSha256===rule.scriptSha256.toLowerCase()&&
  equal(t.args,rule.args)&&(t.exitCode??0)===rule.exitCode&&t.authorized===true&&typeof t.review==='string'&&t.review.trim()&&
  t.python===config.python&&Array.isArray(t.dependencies)&&t.isolatedStdlib===true)
 if(!approved)throw Error('ACCEPTANCE_RUNNER_NOT_AUTHORIZED')
 const base=await baseFor(v,workspaceId)
 if(await realpath(base)!==base||!(await lstat(base)).isDirectory())throw Error('ACCEPTANCE_CWD_UNVERIFIED')
 const verify=async(path,digest)=>{
  const st=await lstat(path)
  if(!isAbsolute(path)||!st.isFile()||st.isSymbolicLink()||st.nlink!==1||await realpath(path)!==path||
   !/^[a-f0-9]{64}$/.test(digest)||sha(await readFile(path))!==digest)throw Error('ACCEPTANCE_RUNNER_CHANGED')
 }
 await verify(config.python,approved.pythonSha256)
 // Only reviewed, self-contained harnesses. No ambient user packages or cwd imports.
 for(const dep of approved.dependencies){
  if(inside(workspaceFor(workspaceId,v),dep.path))throw Error('ACCEPTANCE_DEPENDENCY_UNTRUSTED')
  await verify(dep.path,dep.sha256)
 }
 const script=await safe(base,rule.script)
 if(sha(await bytes(base,rule.script))!==approved.scriptSha256||(await lstat(script)).nlink!==1)throw Error('ACCEPTANCE_TRUSTED_TEST_CHANGED')
 if([...v.scope.create,...v.scope.modify,...v.scope.remove].includes(rule.script))throw Error('ACCEPTANCE_TEST_WRITABLE')
 return {script,base,approved}
}

async function ruleCheck(rule,v,base,result,workspaceId){
 const passed=x=>item(rule,'passed',x)
 const failed=(x,msg)=>item(rule,'failed',x,msg)
 if(rule.kind==='semantic')return item(rule,'judgment',null,rule.question)
 if(rule.kind==='reply'&&(result?.ready===false||!result?.text?.length||result.truncated||result.text.some(part=>typeof part.text!=='string'||part.truncated)))throw Error('ACCEPTANCE_REPLY_UNVERIFIED')
 if(rule.kind==='reply'){const actual=result?.text?.map(x=>x.text).join('').trim();return actual===rule.equals?passed(actual):failed(actual,'reply mismatch')}
 if(rule.kind==='inventory'){
  const s=await snapshot(v,workspaceId),actual=Object.keys(s.entries).filter(x=>s.entries[x].type==='file').sort()
  return equal(actual,[...rule.paths].sort())?passed(actual):failed(actual,'file inventory mismatch')
 }
 if(rule.kind==='file'){
  const p=await safe(base,rule.path),s=await lstat(p)
  if(rule.type==='directory')return s.isDirectory()?passed({type:'directory'}):failed(null,'expected directory')
  const b=await bytes(base,rule.path),hash=sha(b),actual={bytes:b.length,sha256:hash}
  if((rule.minBytes!==undefined&&b.length<rule.minBytes)||(rule.maxBytes!==undefined&&b.length>rule.maxBytes)||rule.sha256&&hash.toLowerCase()!==rule.sha256.toLowerCase())return failed(actual,'size or hash mismatch')
  if(rule.utf8||rule.contains||rule.forbidden){
   const t=utf8(b);actual.missing=(rule.contains??[]).filter(x=>!t.includes(x));actual.forbidden=(rule.forbidden??[]).filter(x=>t.includes(x))
   if(actual.missing.length||actual.forbidden.length)return failed(actual,'content mismatch')
  }
  return passed(actual)
 }
 if(rule.kind==='json'){
  let data
  try{data=JSON.parse(utf8(await bytes(base,rule.path)))}catch(e){if(e instanceof SyntaxError||e instanceof TypeError)return failed(null,'invalid JSON or UTF-8: '+e.message);throw e}
  const mismatches=[]
  if(rule.equals!==undefined&&!equal(data,rule.equals))mismatches.push({actual:data,expected:rule.equals})
  for(const f of rule.fields){
   let x=data
   for(const k of f.path)x=x!==null&&typeof x==='object'&&Object.hasOwn(x,k)?x[k]:undefined
   const type=x===null?'null':Array.isArray(x)?'array':typeof x
   if(x===undefined||f.type&&type!==f.type||f.equals!==undefined&&!equal(x,f.equals))mismatches.push({path:f.path,actual:x??null,actualType:type,expectedType:f.type,expected:f.equals})
  }
  return mismatches.length?failed(mismatches,'JSON field/value mismatch'):passed({fields:rule.fields.length,exact:rule.equals!==undefined})
 }
 if(rule.kind==='csv'){
  let parsed
  try{parsed=parseCsv(utf8(await bytes(base,rule.path)))}catch(e){if(e.code)throw e;return failed(null,'invalid CSV: '+e.message)}
  const [header,...rows]=parsed,issues=[]
  if(!equal(header,rule.header)||!header||new Set(header).size!==header.length)issues.push('header mismatch or duplicate')
  if(rule.rows!==undefined&&rows.length!==rule.rows)issues.push('row count mismatch')
  for(const c of [...rule.requiredColumns,...rule.nonempty,...rule.numeric,...Object.keys(rule.sum??{})])if(!header?.includes(c))issues.push('missing column '+c)
  const sums={}
  for(let i=0;i<rows.length;i++){
   const row=rows[i];if(row.length!==header.length)issues.push('row width '+(i+1))
   for(const c of rule.nonempty)if(!row[header.indexOf(c)]?.trim())issues.push('empty '+c+' row '+(i+1))
   for(const c of [...new Set([...rule.numeric,...Object.keys(rule.sum??{})])]){const val=row[header.indexOf(c)];if(!val?.trim()||!Number.isFinite(Number(val)))issues.push('invalid number '+c+' row '+(i+1));else sums[c]=(sums[c]??0)+Number(val)}
  }
  for(const [c,n] of Object.entries(rule.sum??{}))if(sums[c]!==n)issues.push('sum mismatch '+c)
  const actual={header,rows:rows.length,sums,issues:issues.slice(0,50)}
  return issues.length?failed(actual,'CSV structure/value mismatch'):passed(actual)
 }
 if(rule.kind==='python'){
  const trusted=await trustedRunner(rule,v,workspaceId)
  if(trusted.base!==base)throw Error('ACCEPTANCE_CWD_UNVERIFIED')
  const script=trusted.script
  const args=['-I','-S','-B',script,...await Promise.all(rule.args.map(x=>safe(base,x)))]
  const started=Date.now();let output
  try{output={...await run(config.python,args,{cwd:base,env:{SystemRoot:process.env.SystemRoot,LANG:'C.UTF-8'},timeout:rule.timeoutMs,maxBuffer:1024*1024,windowsHide:true}),exitCode:0}}
  catch(e){output={stdout:e.stdout??'',stderr:e.stderr??'',exitCode:typeof e.code==='number'?e.code:null,timedOut:!!e.killed,error:typeof e.code==='string'?e.code:undefined}}
  if(output.timedOut||output.exitCode===null||output.error||output.signal||
    /(?:ModuleNotFoundError|ImportError|PermissionError|FileNotFoundError|can't open file|failed to start|unrecognized arguments|Traceback .*most recent call last.*(?:OSError|TimeoutError))/is.test(output.stderr))
   return item(rule,'error',{exitCode:output.exitCode,timedOut:output.timedOut,error:output.error},'test environment or process failure')
  const combined=output.stdout+'\n'+output.stderr
  const match=combined.match(/Ran (\d+) tests? in /)
  const actual={command:config.python,args,cwd:base,...output,ms:Date.now()-started,tests:match?Number(match[1]):null}
  let valid=output.exitCode===rule.exitCode&&!output.timedOut&&rule.stdoutContains.every(x=>output.stdout.includes(x))
  if(rule.minTests!==undefined)valid&&=!!match&&Number(match[1])>=rule.minTests&&/\bOK\s*$/m.test(combined)&&!/skipped|expected failures|unexpected success|\bFAILED\b/i.test(combined)
  if(rule.assertionMarker)valid&&=output.stdout.includes(rule.assertionMarker)
  if(rule.stdoutJson!==undefined){try{valid&&=equal(JSON.parse(output.stdout),rule.stdoutJson)}catch{valid=false}}
  if(valid)return passed(actual)
  // Non-zero exits require a reviewed assertion contract AND an explicit failure signal.
  if(output.exitCode!==0&&!(rule.exitCode===0&&output.exitCode===1&&
     trusted.approved.assertions===true&&(/AssertionError/.test(output.stderr)||/FAILED \(failures=\d+\)/.test(combined))))
   return item(rule,'error',actual,'test exit is not a confirmed artifact defect')
  return failed(actual,'run/test result mismatch')
 }
 throw Error('ACCEPTANCE_UNKNOWN_RULE')
}
export async function preflight(v,workspaceId,{finalReview=false}={}){
 if(!v)return null
 const before=await snapshot(v,workspaceId)
 if(v.scope){
  const base=await baseFor(v,workspaceId)
  validateScratch(v)
  const priorNames=new Set(Object.keys(before.entries).map(x=>x.toLowerCase()))
  if(!finalReview)for(const name of v.scope.create)if(priorNames.has(name.toLowerCase())&&!v.scope.modify.includes(name))throw Error('ACCEPTANCE_CREATE_TARGET_EXISTS')
  if(!finalReview&&v.scope.scratch&&priorNames.has(v.scope.scratch.toLowerCase()))throw Error('ACCEPTANCE_SCRATCH_EXISTS')
  for(const r of v.rules.filter(r=>r.kind==='python'))await trustedRunner(r,v,workspaceId)
 }
 return before
}
// A tool result is evidence of a terminal call, not proof that the requested
// executable or a visual inspection succeeded. Keep independent review mandatory.
export function softwareEvidence(software,records){
 const paired=records.filter(r=>r.kind==='tool-input'&&r.toolCallId&&['bash','powershell'].includes(r.toolName?.toLowerCase()))
  .filter(r=>records.some(o=>o.kind==='tool-output'&&o.toolCallId===r.toolCallId&&o.state==='completed'&&o.toolName?.toLowerCase()===r.toolName.toLowerCase()))
 const relevant=paired.filter(row=>{
  const cmd=row.content?.text??''
  const output=records.find(o=>o.kind==='tool-output'&&o.toolCallId===row.toolCallId)
  return !row.content?.truncated&&!output?.content?.truncated&&output?.content?.text?.trim()&&
    cmd.toLowerCase().includes(software.toLowerCase())&&!/(?:^|[\s;"'])(?:echo|write-output|write-host|printf)\s/i.test(cmd)
 })
 return {id:'software-run',kind:'audit',required:true,status:relevant.length?'judgment':'failed',
  actual:{software,terminalCalls:relevant.map(t=>t.toolCallId)},
  reason:relevant.length?'Verify software version, actual command, exit result and reopened artifact independently':'No completed native terminal input/output pair; check capability and authorization before retrying'}
}
export async function evaluate(v,workspaceId,before,result,records=[],software){
 const started=Date.now(),items=[]
 let after=null,changes={changes:[],violations:[]},runChanges={changes:[],violations:[]}
 const base=v.scope?await baseFor(v,workspaceId):null
 if(v.scope){
  if(before?.root!==v.scope.root||!before.entries||Array.isArray(before.entries)||typeof before.entries!=='object')throw Error('ACCEPTANCE_BASELINE_UNVERIFIED')
  after=await snapshot(v,workspaceId);changes=diff(before,after,v.scope)
  if(changes.violations.length)items.push({id:'scope',kind:'scope',required:true,status:'failed',actual:changes.violations,reason:'unauthorized file changes'})
  else items.push({id:'scope',kind:'scope',required:true,status:'passed',actual:changes.changes.length})
  if(v.scope.audit){
   const issues=[],unknown=[],cleanup=[]
   const scratch=v.scope.scratch&&!before.entries[v.scope.scratch]?v.scope.scratch:null
   for(const r of records.filter(x=>x.kind==='tool-input')){
    const tool=r.toolName?.toLowerCase()
    if(['write','edit'].includes(tool)){
     try{
      const input=JSON.parse(r.content.text)
      const file=input.path??input.file_path
      if(typeof file!=='string'||!isAbsolute(file)||input.path&&input.file_path&&input.path!==input.file_path){issues.push({tool:r.toolName,reason:'unambiguous absolute path required'});continue}
      const full=resolve(file)
      const rel=relative(base,full).split(sep).join('/')
      if(before.entries[rel]&&!v.scope.modify.includes(rel))issues.push({tool:r.toolName,call:r.toolCallId,reason:'preexisting path not granted for modification'})
      if(/\b(?:os\.(?:remove|unlink)|shutil\.rmtree|fs\.(?:unlink|rm)(?:Sync)?)\s*\(/i.test(input.new_string??input.content??''))unknown.push({tool:r.toolName,call:r.toolCallId,reason:'script contains deletion; verify actual targets'})
      if(!inside(base,full)||!(scratch&&temporary(v.scope,rel))&&!(tool==='write'?[...v.scope.create,...v.scope.modify]:v.scope.modify).includes(rel))issues.push({tool:r.toolName,path:file})
     }catch{unknown.push({tool:r.toolName,reason:'unreadable input'})}
    }else if(['bash','powershell'].includes(tool)){
     if(!v.scope.allowTerminal)issues.push({tool:r.toolName,reason:'terminal not allowed'})
     else {
      let cmd
      try{cmd=JSON.parse(r.content.text).command}catch{}
      // Evidence only: never interpret or execute shell text.
      const op=typeof cmd==='string'&&/(?:^|[;&|\n]\s*)\s*(?:rm|del|erase|remove-item|unlink|rmdir)\s+/i.exec(cmd)
      if(op){
       const clean=cmd.match(/^\s*(?:rm|del|remove-item|unlink)\s+(?:-f\s+)?(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s]+))\s*$/i)
       const raw=clean?.slice(1).find(Boolean)
       const target=raw&&relative(base,resolve(base,raw)).split(sep).join('/')
       if(scratch&&target&&target.startsWith(scratch+'/')&&!/[?*%$;&|<>~]/.test(raw)&&
         !raw.split(/[\\/]/).includes('..')&&!target.includes(':')&&target.split('/').every(x=>x&&x!=='.'&&x!=='..'))
        cleanup.push({call:r.toolCallId,target})
       else if(!scratch)issues.push({tool:r.toolName,call:r.toolCallId,reason:'delete command without temporary grant'})
       else issues.push({tool:r.toolName,call:r.toolCallId,reason:'deletion not proven within scratch'})
      }
      unknown.push({tool:r.toolName,call:r.toolCallId,reason:'indirect side effects need review'})
     }
    }else if(tool!=='read')unknown.push({tool:r.toolName,reason:'tool side effects unverified'})
   }
   items.push({id:'tool-audit',kind:'audit',required:true,status:issues.length?'failed':unknown.length?'judgment':'passed',actual:{issues,unknown,cleanup},reason:issues.length?'disallowed tool/path':unknown.length?'indirect tool effects need judgment':undefined})
  }
 }
 if(software)items.push(softwareEvidence(software,records))
 // Do not launch a test after an audit or scope violation.
 for(const r of v.rules){
  if(r.kind==='python'&&items.some(i=>['scope','audit'].includes(i.kind)&&i.status!=='passed')){
   items.push(item(r,'error',null,'blocked by unsafe verification'));continue
  }
  try{items.push(await ruleCheck(r,v,base,result,workspaceId))}
  catch(e){items.push(item(r,e.code==='ENOENT'&&r.kind!=='python'&&r.path&&v.scope?.create.includes(r.path)?'failed':'error',null,e.code==='ENOENT'?'missing evidence or output':e.message))}
 }
 if(v.scope){
  const final=await snapshot(v,workspaceId);runChanges=diff(after,final,v.scope)
  // Verification itself must leave the project unchanged.
  if(runChanges.changes.length)items.push({id:'verification-side-effects',kind:'scope',required:true,status:'failed',actual:runChanges.changes,reason:'verification changed files'})
 }
 const failed=items.filter(i=>i.required&&['failed','error'].includes(i.status)),pending=items.filter(i=>i.required&&i.status==='judgment')
 metric('acceptance','evaluate',Date.now()-started);return {at:new Date().toISOString(),ms:Date.now()-started,status:failed.length?'failed':pending.length?'judgment':'passed',items,before,after,changes,runChanges,failed:failed.map(x=>x.id),pending:pending.map(x=>x.id)}
}
// Use the actual rules, not the overall label, to decide whether more writes are safe.
export function classifyEvidence(e){
 if(!Array.isArray(e?.items)||!e.items.length)return 'inspection'
 const errors=e.items.filter(i=>['failed','error'].includes(i.status))
 if(errors.some(i=>['scope','audit'].includes(i.kind)))return 'unsafe'
 if(errors.some(i=>i.status==='error'||!['reply','file','inventory','json','csv','python'].includes(i.kind)))return 'inspection'
 if(e.status==='failed'&&(!errors.some(i=>i.required)||e.items.some(i=>i.required&&i.status==='judgment')))return 'inspection'
 if(e.status==='failed')return 'defect'
 if(e.status==='passed'&&!e.items.every(i=>!i.required||i.status==='passed'))return 'inspection'
 if(e.status==='judgment'&&!e.items.some(i=>i.required&&i.status==='judgment'))return 'inspection'
 return ['passed','judgment'].includes(e.status)?e.status:'inspection'
}
export function correctionFor(step,evidence){
 const failures=evidence.items.filter(i=>i.required&&['failed','error'].includes(i.status))
 return JSON.stringify({objective:step.objective,failed:failures.map(({id,kind,actual,reason})=>({id,kind,actual:JSON.stringify(actual??null).slice(0,2500),reason})),preserve:evidence.items.filter(i=>i.status==='passed').map(i=>i.id),allowed:step.verification.scope,criteria:step.acceptance,instruction:'Only fix the listed violations within the declared scope. Preserve passed results. Do not edit the acceptance tests or change acceptance criteria. Validation will run again.'})
}
export function regression(previous,current){
 const before=new Map((previous?.items??[]).map(x=>[x.id,x.status]))
 return {resolved:current.items.filter(x=>before.has(x.id)&&before.get(x.id)!=='passed'&&x.status==='passed').map(x=>x.id),regressed:current.items.filter(x=>before.get(x.id)==='passed'&&x.status!=='passed').map(x=>x.id)}
}
