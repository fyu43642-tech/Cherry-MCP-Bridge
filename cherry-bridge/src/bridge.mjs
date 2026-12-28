import { readFile, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { networkInterfaces } from 'node:os'
import { WebSocket } from 'ws'
import { createDeviceIdentity, deviceIdentityId, connectSecureChannel, RemoteSocketStream } from '@cherrystudio/remote-transport'
import { pairingQrSchema, directEndpointUrl, connectionMethods, pairingMethods, remoteAuthorizationSchema } from '@cherrystudio/remote-protocol'
import { agentMethods } from '@cherrystudio/remote-protocol/agent'
import { JsonRpcClient } from './rpc/jsonRpcClient.ts'
import { toRemoteSocket } from './rpc/wsAdapter.ts'
import {efficiency,metric,byteCount} from './efficiency.mjs'
import {clearCatalog} from './catalog-cache.mjs'
const root = fileURLToPath(new URL('../', import.meta.url))
const store = join(root,'credentials')
const methods = {...connectionMethods(remoteAuthorizationSchema), ...pairingMethods(remoteAuthorizationSchema), ...agentMethods}
const allowed = new Set(['agent.agents.list','agent.workspaces.list','agent.sessions.list','agent.sessions.get','agent.models.list'])
const logger = Object.assign(()=>{}, {error:()=>{},trace:()=>{},enabled:false,newScope:()=>logger})
// Upstream RPC warnings may quote peer-controlled values. Suppress them; callers report fixed stage errors.
console.warn = () => {}
function checkStore(initialize=false) {
  execFileSync('powershell.exe',['-NoProfile','-File',join(root,'secure-store.ps1'),...(initialize?['-Initialize']:[])],{stdio:'ignore',windowsHide:true,env:Object.fromEntries(Object.entries(process.env).filter(([k])=>k.toLowerCase()!=='psmodulepath'))})
}
export async function identity() {
  checkStore(true)
  const path = join(store,'identity.key')
  try { return new Uint8Array(await readFile(path)) }
  catch(e) {
    if(e.code!=='ENOENT') throw e
    const key=await createDeviceIdentity()
    try { await writeFile(path,key,{flag:'wx',mode:0o600}) }
    catch(e) { if(e.code==='EEXIST') return identity(); throw e }
    checkStore()
    return key
  }
}
export async function identityReady() { return Boolean(deviceIdentityId(await identity())) }
function localEndpoint(endpoint) {
  const addresses=Object.values(networkInterfaces()).flat().filter(Boolean).map(i=>i.address)
  return addresses.includes(endpoint.host) && !endpoint.host.includes('%')
}
async function connect(endpoint, pin, key) {
  const started=performance.now()
  if(!localEndpoint(endpoint)) throw Error('ENDPOINT_NOT_LOCAL')
  const ws=new WebSocket(directEndpointUrl(endpoint),{followRedirects:false,handshakeTimeout:5000})
  ws.on('error',()=>{})
  const controller=new AbortController()
  const timer=setTimeout(()=>{controller.abort();ws.terminate()},8000)
  let rpc,stage='local_transport'
  try {
    await new Promise((resolve,reject)=>{
      ws.once('open',resolve); ws.once('error',reject); ws.once('close',()=>reject(Error('SOCKET_CLOSED')))
    })
    stage='secure_channel'
    const channel=await connectSecureChannel(new RemoteSocketStream(toRemoteSocket(ws),logger,'outbound'), {
      identity:key,logger:{forComponent:()=>logger},protocolVersions:[1],remoteIdentity:pin,signal:controller.signal
    })
    rpc=new JsonRpcClient(channel,{timeoutMs:10000,maxInFlight:1})
    const call=async(method,params,options)=>{
      const schema=methods[method]
            const start=performance.now()
      try{const data=schema.result.parse(await rpc.request(method,schema.params.parse(params),options));metric('rpc',method,performance.now()-start,{requestBytes:byteCount(params),responseBytes:byteCount(data)});return data}
      catch(error){metric('rpc',method,performance.now()-start,{requestBytes:byteCount(params),error:true});throw error}
    }
    stage='hello'
    const hello=await call('connection.hello',{protocolVersions:[1]})
    if(hello.protocolVersion!==1)throw Error('UNSUPPORTED_PROTOCOL')
    const capabilities=Object.fromEntries(Object.entries(hello).filter(([k,v])=>/^(protocolVersion|agent[A-Z]|connection[A-Z])/.test(k)&&['boolean','number'].includes(typeof v)).sort())
        let handler=()=>{}
    rpc.onNotification((method,params)=>handler(method,params))
    metric('connection','established',performance.now()-started)
    return {call,capabilities,isOpen:()=>ws.readyState===WebSocket.OPEN,onNotification:fn=>{handler=fn},close(){handler=()=>{};rpc.dispose();ws.terminate()}}
  } catch(cause) {rpc?.dispose();ws.terminate();throw Object.assign(Error('DIRECT_HANDSHAKE_FAILED'),{bridgeStage:stage,cause})}
  finally {clearTimeout(timer)}
}
function hasGrant(auth){return auth.grants.some(g=>g.domain==='agent')}
async function readRecord(){
  checkStore()
  try {return JSON.parse(await readFile(join(store,'device.json'),'utf8'))}
  catch(e){if(e.code==='ENOENT') return null;throw e}
}
export async function devices(){
  const record=await readRecord()
  return record?[{deviceId:record.deviceId,name:'Cherry MCP Bridge'}]:[]
}
export async function pair(raw,onCode){
  const key=await identity()
  if(await readRecord()) throw Error('ALREADY_PAIRED')
  if(Buffer.byteLength(raw)>32768) throw Error('INVITATION_TOO_LARGE')
  let qr
  try{qr=pairingQrSchema.parse(JSON.parse(raw))}catch{throw Error('INVALID_INVITATION')}
  if(!qr.protocolVersions.includes(1)) throw Error('UNSUPPORTED_PROTOCOL')
  const endpoints=(qr.v===2?qr.ips.map(host=>({host,port:qr.port,security:'ws'})):qr.endpoints).filter(localEndpoint)
  let link, endpoint
  for(const target of endpoints){
    try{link=await connect(target,qr.desktopIdentity,key);endpoint=target;break}catch{}
  }
  if(!link) throw Error('NO_LOCAL_DIRECT_CONNECTION')
  try {
    const claim=await link.call('pairing.claim',{invitationId:qr.invitationId,invitationSecret:qr.invitationSecret,deviceName:'Cherry MCP Bridge',platform:'desktop',capabilities:['agent']})
    onCode(claim.verificationCode)
    const deadline=Date.now()+120000
    while(Date.now()<deadline){
      const result=await link.call('pairing.get',{claimId:claim.claimId})
      if(result.status==='approved'){
        if(!hasGrant(result.authorization)) throw Error('AGENT_GRANT_MISSING')
        const record={deviceId:result.deviceId,endpoint,pin:qr.desktopIdentity}
        await writeFile(join(store,'device.json'),JSON.stringify(record),{flag:'wx',mode:0o600})
        checkStore()
        return {paired:true}
      }
      if(result.status!=='pending') throw Error('PAIRING_'+result.status.toUpperCase())
      await new Promise(r=>setTimeout(r,1000))
    }
    throw Error('PAIRING_TIMEOUT')
  } finally{link.close()}
}
let shared=null,tail=Promise.resolve(),generation=0
export function linkState(){
 return {open:!!shared?.link.isOpen(),generation,hello:shared?.link.capabilities}
}
export async function disconnectShared(){
 const prior=tail;let release;tail=new Promise(r=>{release=r});await prior
 try{if(shared){shared.link.close();shared=null;metric('connection','explicit_close')}}finally{release()}
}
export async function authenticated(action){
 const prior=tail;let release;tail=new Promise(r=>{release=r});await prior
 let link
 try{
  const now=Date.now()
  if(shared&&(!shared.link.isOpen()||now-shared.lastUsed>efficiency.connectionIdleMs||now-shared.created>efficiency.connectionMaxAgeMs)){shared.link.close();shared=null;metric('connection','expired')}
  if(!shared){
   const record=await readRecord()
   if(!record)throw Error('NOT_PAIRED')
   link=await connect(record.endpoint,record.pin,await identity())
   const started=performance.now()
   let auth
   try{auth=await link.call('connection.authenticate',{deviceId:record.deviceId})}
   catch(cause){throw Object.assign(Error('AUTH_OR_CONNECTION_FAILED'),{bridgeStage:'authentication',cause})}
   metric('connection','authenticated',performance.now()-started)
   if(!hasGrant(auth.authorization))throw Error('AGENT_GRANT_MISSING')
   generation++;shared={link,created:Date.now(),lastUsed:Date.now()}
  }else{link=shared.link;metric('connection','reused')}
  const deadline=performance.now()+35000
  return await action({...link,call:(method,params)=>link.call(method,params,{deadline})})
 }catch(error){
  if(link)link.close()
  if(shared?.link===link)shared=null
  clearCatalog();metric('connection','operation_error',0,{error:true})
  throw error // no business operation replay; next caller reconnects
 }finally{
  if(link){link.onNotification(()=>{});if(shared?.link===link)shared.lastUsed=Date.now()}
  if(!efficiency.reuseConnection&&shared){shared.link.close();shared=null}
  release()
 }
}
export async function status(){
  try{return await authenticated(async link=>{try{await link.call('agent.agents.list',{limit:1})}catch{throw Object.assign(Error('AUTH_OR_CONNECTION_FAILED'),{bridgeStage:'agent_query'})};return {connected:true,authenticated:true,encrypted:true}})}
  catch(e){return {connected:false,diagnostic:diagnosis(e),reason:['NOT_PAIRED','ENDPOINT_NOT_LOCAL','DIRECT_HANDSHAKE_FAILED'].includes(e.message)?e.message:'AUTH_OR_CONNECTION_FAILED'}}
}
export async function query(method,params){
  if(!allowed.has(method)) throw Error('METHOD_NOT_ALLOWED')
  return authenticated(link=>link.call(method,params))
}







const hints={
 plan_id:['缺少计划编号','从原计划回执取得 planId，再提交原操作'],
 plan:['指定计划不存在','核对原计划编号和当前账本，不要新建同名计划'],
 closed:['计划已关闭','只读查询历史状态，核实授权后再安排新工作'],
 parameter:['参数缺失或不符合任务合同','按工具合同核对 action 和必填参数'],
 busy:['任务控制或资源正在使用','读取原计划状态与资源占用，不强制解锁'],
 model:['模型不可用或无法保证指定身份','核对授权模型目录、实际身份及选择模式'],
 project:['项目映射缺失或不一致','只读核对项目绑定及工作区'],

 local_transport:['本地直连未建立','核对 Cherry 运行状态、直连地址和网络，不能据此断定应用已退出'],
 secure_channel:['安全通道建立未完成','检查设备身份和直连链路，不自动更换配对'],
 hello:['协议握手未完成','核对协议兼容性及对端状态'],
 authentication:['设备认证未获得成功回执','核对原设备配对状态与网络，不自动重新配对'],
 agent_query:['认证后的 Agent 查询失败','核查会话控制权限及连接状态'],
 pairing:['未找到配对记录','核查原配对及当前运行用户'],
 endpoint:['地址不符合本地直连要求','核实本地直连设置'],
 grant:['缺少 Agent 域授权','检查 Cherry 设备授权'],
 session:['会话状态、绑定或模型证据未满足要求','只读核对绑定、会话版本及执行身份'],
 workspace:['工作区校验未通过','检查已注册工作区和任务范围'],
 evidence:['历史证据尚未可靠读取','按原执行和消息版本复核，禁止拼接旧页'],
 pending:['前次任务状态未确认','按原命令标识对账，保留预留与资源保护'],
 environment:['本地访问被拒绝','核对当前用户的文件和执行权限'],
 acceptance:['验收条件异常','保留现场，核对验收器与缺陷证据'],
 authorization:['授权或预算条件不满足','复核已有授权范围、预算及预留'],
 unknown:['现有证据不足以定位','核对原命令回执与故障阶段']
}
export function diagnosis(e){
 if(e?.message==='COMPAT_CHECK_REQUIRED')return {layer:'compatibility',fact:'只读自检未通过，已阻止新派发',userAction:'检查 cherry_ping.compatibility，先查询原命令，不重发'}
 const code=e?.message
 const stage=e?.bridgeStage
 const layer=code==='DIRECT_HANDSHAKE_FAILED'&&['local_transport','secure_channel','hello'].includes(stage)?stage:
  code==='AUTH_OR_CONNECTION_FAILED'&&['authentication','agent_query'].includes(stage)?stage:
  code==='SCHEDULE_PLAN_ID_REQUIRED'?'plan_id':code==='SCHEDULE_NOT_FOUND'?'plan':
  code==='SCHEDULE_CLOSED'?'closed':
  /^(TASK_CONTROL_BUSY|SCHEDULE_(RUN_ALREADY_ACTIVE|ACTIVE_TASKS|DISPATCH_BLOCKED|BUSY))$/.test(code)?'busy':
  /^(AGENT_MODEL_NOT_FOUND|SCHEDULE_MODEL_PIN_UNAVAILABLE)$/.test(code)?'model':
  /^SCHEDULE_PROJECT_(NOT_FOUND|CONFLICT|CONFIRM_REQUIRED)$/.test(code)?'project':
  code==='NOT_PAIRED'?'pairing':code==='ENDPOINT_NOT_LOCAL'?'endpoint':code==='AGENT_GRANT_MISSING'?'grant':
  code==='PRIOR_TASK_UNCONFIRMED'?'pending':
  /^(MESSAGE_REVISION_EXPIRED|PAGINATION_|CHECKPOINT_|CONTENT_INTEGRITY_FAILED|EVENT_GAP|SUBSCRIPTION_RESET_REQUIRED)/.test(code)?'evidence':
  /^(SESSION_|SCHEDULE_PROJECT_SESSION_|SCHEDULE_NATIVE_SESSION_)/.test(code)?'session':
  /^(WORKSPACE_NOT_FOUND|SCHEDULE_WORKSPACE_)/.test(code)?'workspace':
  /^(TASK_SCOPE_NOT_AUTHORIZED|OUTSIDE_TEST_SCOPE|SCHEDULE_(.*_NOT_AUTHORIZED|NATIVE_GRANT_REQUIRED|BUDGET_))/.test(code)?'authorization':
  e?.name==='ZodError'||/^SCHEDULE_(INVALID_|DUPLICATE_|.*_REQUIRED$)/.test(code)?'parameter':
  /^ACCEPTANCE_/.test(code)?'acceptance':
  ['EPERM','EACCES'].includes(e?.code)&&['open','mkdir','rename','spawn','stat','scandir'].includes(e.syscall)?'environment':'unknown'
 const [fact,userAction]=hints[layer]
 return {layer,fact,userAction,recovery:['plan_id','plan','closed','parameter','project'].includes(layer)?'先核对参数与绑定，无需重连或重发':'先只读核查，不重发原任务'}
}
