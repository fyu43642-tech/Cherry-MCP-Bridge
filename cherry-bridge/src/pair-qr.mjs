import { PNG } from 'pngjs'
import jsQR from 'jsqr'
import { pair } from './bridge.mjs'
try {
 let encoded=''
 for await (const chunk of process.stdin) {
   encoded+=chunk
   if(encoded.length>16000000) throw Error('IMAGE_TOO_LARGE')
 }
 const png=PNG.sync.read(Buffer.from(encoded.trim(),'base64'))
 const qr=jsQR(new Uint8ClampedArray(png.data),png.width,png.height)
 if(!qr) throw Error('QR_NOT_FOUND')
 await pair(qr.data,code=>console.error('请在 Cherry Studio 核对六位验证码：'+code))
 console.log('配对记录已保存。')
} catch(e) {
 console.error('配对失败，阶段：'+(/^[A-Z_]+$/.test(e.message)?e.message:'PROTOCOL_OR_IMAGE_ERROR'))
 process.exitCode=1
}
