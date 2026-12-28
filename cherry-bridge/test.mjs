import assert from 'node:assert/strict'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {json,boot} from './src/version.mjs'
import {dispatchContext,validatePlan} from './src/scheduler.mjs'
import {conflict} from "./src/parallel.mjs"
import {classify,changes} from './src/compat.mjs'
import {join} from 'node:path'
import {existsSync} from 'node:fs'
const here=import.meta.dirname
if(existsSync(join(here,'credentials/device.json'))||existsSync(join(here,'../logs/task-state/state.json')))throw Error('Test only before pairing in a clean install')
assert.deepEqual(json('config/model-capabilities.json').models,[])
assert.equal(json('config/batch3-task-scope.json').enabled,false)
for(const allowTerminal of [true,false])for(const audit of [true,false])for(const marked of [true,false]){
 const step={requires:['terminal'],attempts:[],dependsOn:[],verification:{scope:{allowTerminal,audit},rules:[]}}
 assert.equal(!!dispatchContext({authorization:marked?'@public-reach':''},step,{}).context.publicReach,allowTerminal&&audit&&marked)
}
const step={objective:'sample',output:'ok',acceptance:'exact match'}
const plan={request:'text',objective:'test',authorization:'offline',deliverables:'ok',allowedModels:[{providerId:'example',modelId:'sample'}],steps:[step]}
assert.equal(validatePlan(plan).steps.length,1)
assert.throws(()=>validatePlan({...plan,steps:[{...step,dependsOn:['main']}]}),/CYCLE/)
assert.equal(classify(Error('MESSAGE_REVISION_EXPIRED')),'revision_changed')
assert.equal(classify(Error('UNSUPPORTED_PROTOCOL')),'protocol_or_method')
assert(changes({boot,os:{}},{boot:{...boot,hash:'modified'},os:{}}).remote)
const a={root:here,write:true}
assert(conflict(a,{root:join(here,'src'),write:false}))
assert(!conflict(a,{root:join(here,'../tools'),write:true}))
const guide=(await import('node:fs')).readFileSync(join(here,'../docs/guide.md'),'utf8')
const example=JSON.parse(guide.split('```json')[1].split('```')[0])
assert.equal(validatePlan({...example,allowedModels:plan.allowedModels}).steps[0].verification.autoCorrect,false)
const client=new Client({name:'offline-smoke',version:'1'})
try{
 await client.connect(new StdioClientTransport({command:process.execPath,args:[join(here,'src/server.mjs')],env:process.env}))
 const {tools}=await client.listTools()
 for(const t of tools)assert(guide.includes(t.name),t.name)
 assert.equal(new Set(tools.map(t=>t.name)).size,19)
 assert(tools.find(t=>t.name==='cherry_schedule').description.includes('@public-reach'))
 const call=async name=>(await client.callTool({name,arguments:{}})).structuredContent
 const r=(await call('cherry_ping')).compatibility
 assert.equal(r.loaded,boot.hash);assert.equal(r.reloadRequired,false)
 assert.equal(r.errors.connection.kind,'NOT_PAIRED');assert(r.blocked)
 assert.equal(r.checks.publicReach,'ok')
 assert.deepEqual((await call('cherry_list_devices')).items,[])
 assert.equal((await call('cherry_connection_status')).connected,false)
 console.log('PASS: 19 tools, empty device list, unpaired guard, version, schedule, retrieval authorization')
}finally{await client.close()}
