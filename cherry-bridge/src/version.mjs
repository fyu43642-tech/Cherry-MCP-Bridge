// First import in server.mjs. Snapshot before the application modules evaluate.
import {readFileSync,readdirSync,existsSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {join,dirname} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
export const root=join(import.meta.dirname,'../..')
export const digest=v=>createHash('sha256').update(v).digest('hex')
export const read=f=>{try{return readFileSync(join(root,f))}catch{return null}}
export function json(f){try{return JSON.parse(read(f))}catch{return null}}
const start=performance.now()
export function disk(){
 const src='cherry-bridge/src/',pkg=json('cherry-bridge/package.json')
 const deps=Object.fromEntries(Object.keys(pkg?.dependencies??{}).sort().map(k=>[k,json('cherry-bridge/node_modules/'+k+'/package.json')?.version??null]))
 const files=readdirSync(join(root,src),{recursive:true}).filter(f=>/\.(mjs|ts)$/.test(f)&&!/^pair/.test(f)).sort()
 const hash=createHash('sha256')
 for(const f of files)hash.update(f).update(read(src+f)??'missing')
 return {version:pkg?.version,node:process.version,deps,hash:hash.update(JSON.stringify([pkg,deps])).digest('hex')}
}
export const boot=disk()
export const bootMs=performance.now()-start
export function reach(){
 const base='.agent-reach/',lib=join(root,base,'Lib/site-packages')
 const hash=f=>{const b=read(f);return b&&digest(b)}
 if(!existsSync(join(root,base)))return {optional:true,launcher:hash('tools/public_reach.py')}
 const meta=readdirSync(lib).filter(x=>/^agent_reach-.*\.dist-info$/i.test(x))
 return {version:meta.length===1?meta[0].slice(12,-10):null,launcher:hash('tools/public_reach.py'),cli:hash(base+'Scripts/agent-reach.exe'),python:existsSync(join(root,base,'Scripts/python.exe')),pythonOnPath:process.env.PATH.split(';').some(d=>d&&existsSync(join(d,'python.exe')))}
}
export async function windows(){
 const ps=String.raw`
 $ErrorActionPreference='SilentlyContinue'
 $apps=Get-ItemProperty HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*,HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\* | Where-Object DisplayName -eq 'Cherry Studio'
 $pkg=Get-ChildItem 'HKCU:\Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages' | Where-Object PSChildName -like 'OpenAI.Codex_*'
 $ch=Get-Process -Name 'Cherry Studio' | Sort-Object StartTime | Select-Object -First 1
 $app=Get-Process -Name Codex | Where-Object Path -like '*\WindowsApps\OpenAI.Codex_*' | Select-Object -First 1
 [ordered]@{installed=@($apps.DisplayVersion|Where-Object {$_}); running=if($ch){$v=$ch.MainModule.FileVersionInfo; if($v){[string]::Join('.',@($v.FileMajorPart,$v.FileMinorPart,$v.FileBuildPart,$v.FilePrivatePart))}}; pid=$ch.Id; started=$ch.StartTime.Ticks.ToString();codexInstalled=@($pkg|ForEach-Object {$_.PSChildName.Split('_')[1]});codexDesktop=$app.FileVersion}|ConvertTo-Json -Compress
`
 const {stdout}=await promisify(execFile)(join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-Command',ps],{windowsHide:true,timeout:6000})
 return JSON.parse(stdout)
}
