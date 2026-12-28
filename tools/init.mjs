import {mkdirSync,realpathSync,statSync,existsSync,writeFileSync,readFileSync} from 'node:fs'
import {resolve,join,parse,isAbsolute} from 'node:path'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
const root=fileURLToPath(new URL('../',import.meta.url))
process.chdir(root)
const [folder,agentId,workspaceId,...extra]=process.argv.slice(2)
if(process.platform!=='win32'||!folder||!isAbsolute(folder)||!!agentId!==!!workspaceId||extra.length)
 throw Error('Windows: node tools/init.mjs ABSOLUTE_WORKSPACE [AGENT_ID WORKSPACE_ID]')
const workspacePath=realpathSync(folder)
const inside=(a,b)=>a.toLowerCase().startsWith(b.toLowerCase()+'\\')||a.toLowerCase()===b.toLowerCase()
if(!statSync(workspacePath).isDirectory()||workspacePath===parse(workspacePath).root||inside(workspacePath,resolve(root))||inside(resolve(root),workspacePath))
 throw Error('Choose a dedicated workspace separate from the repository')
const python=execFileSync('python',['-I','-B','-c','import sys;assert sys.version_info >= (3,10);print(sys.executable)'],{encoding:'utf8'}).trim()
const config={
 'task-defaults':{agentId,workspaceId},
 acceptance:{workspaceId:workspaceId??null,workspacePath,python,maxFiles:2000,maxBytes:33554432,projectRoots:[],trustedPython:[]},
 parallel:{workspaceId:workspaceId??null,workspacePath,defaultMaxParallel:2,maxParallel:3},
 'model-capabilities':{models:[]},'batch3-task-scope':{enabled:false}
}
for(const k of ['efficiency','native-policy'])config[k]=JSON.parse(readFileSync('tools/'+k+'.json','utf8'))
if(existsSync('config'))throw Error('Existing config: edit locally. Never overwrite live settings.')
mkdirSync('logs',{recursive:true})
mkdirSync('config')
for(const [name,value] of Object.entries(config))writeFileSync('config/'+name+'.json',JSON.stringify(value,null,2)+'\n',{flag:'wx'})
console.log(JSON.stringify({command:process.execPath,args:[join(root,'cherry-bridge/src/server.mjs')]},null,2))
