import { pair } from './bridge.mjs'
let input=''
for await(const chunk of process.stdin) {input+=chunk;if(input.length>32768) throw Error('Invitation too large')}
try{await pair(input.trim(),code=>console.error('请在 Cherry Studio 核对六位验证码：'+code)); console.log('配对记录已保存。')}
catch(e){console.error('配对失败，阶段：'+(/^[A-Z_]+$/.test(e.message)?e.message:'PROTOCOL_OR_STORAGE_ERROR'));process.exitCode=1}
