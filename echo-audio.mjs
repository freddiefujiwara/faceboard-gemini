// A call-owned PipeWire/PulseAudio WebRTC echo-cancel graph. The default
// user audio devices are never changed for normal operation and no streams
// are captured by the Gemini provider while waiting for a call.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
const exec=promisify(execFile);
const deviceName=s=>typeof s==='string'&&/^[a-zA-Z0-9_.:-]{1,160}$/u.test(s);
const listed=(text,name)=>text.split('\n').some(line=>line.split(/\s+/u)[1]===name);
const attempt=async(fn)=>{try{return await fn();}catch{return undefined;}};

export async function openEchoAudio({execImpl=exec,nonce=()=>randomUUID().replaceAll('-',''),sleep=delay,signal}={}){
 const run=async(...args)=>{
   const result=await execImpl('pactl',args,{timeout:2500,maxBuffer:65536,windowsHide:true});
   return String(result.stdout).trim();
 };
 if(signal?.aborted)throw Error('Echo audio cancelled');
 const suffix=nonce();
 if(!/^[a-f0-9]{32}$/u.test(suffix))throw Error('Invalid echo identity');
 const source='faceboard_aec_'+suffix,sink=source+'_out';
 const input=await run('get-default-source'),output=await run('get-default-sink');
 if(!deviceName(input)||!deviceName(output)||input.endsWith('.monitor')||input.startsWith('faceboard_aec_')||output.startsWith('faceboard_aec_'))throw Error('No safe physical audio pair');
 let moduleId,closed=false;
 const cleanup=async()=>{
   if(closed)return;closed=true;
   if(!moduleId){
     // If loading timed out, a uniquely named module may still exist.
     const modules=await attempt(()=>run('list','short','modules'));
     const names=modules?.split('\n').filter(line=>line.includes('source_name='+source+' ')||line.endsWith('source_name='+source));
     if(names?.length===1&&/^\d+$/u.test(names[0].split(/\s+/u)[0]))moduleId=names[0].split(/\s+/u)[0];
   }
   if(moduleId)await attempt(()=>run('unload-module',moduleId));
   // Do not override a user's independent default-device selection. Only
   // restore the original if our own named device somehow became default.
   const currentSource=await attempt(()=>run('get-default-source'));
   if(currentSource===source)await attempt(()=>run('set-default-source',input));
   const currentSink=await attempt(()=>run('get-default-sink'));
   if(currentSink===sink)await attempt(()=>run('set-default-sink',output));
 };
 try{
   // Use an explicit physical pair and explicit private endpoints. No
   // model-provided argument or shell interpolation.
   const id=await run('load-module','module-echo-cancel','source_name='+source,'sink_name='+sink,'source_master='+input,'sink_master='+output,'aec_method=webrtc');
   if(!/^\d+$/u.test(id))throw Error('Echo module unidentified');
   moduleId=id;
   let ready=false;
   for(let i=0;i<8;i++){
     if(signal?.aborted)throw Error('Echo audio cancelled');
     const [sources,sinks]=await Promise.all([run('list','short','sources'),run('list','short','sinks')]);
     if(listed(sources,source)&&listed(sinks,sink)){ready=true;break;}
     await sleep(60);
   }
   if(!ready||signal?.aborted)throw Error('Echo endpoints unavailable');
   if(await run('get-default-source')!==input||await run('get-default-sink')!==output)throw Error('Audio defaults changed');
   return Object.freeze({source,sink,close:cleanup});
 }catch{
   await cleanup();throw Error('Echo audio unavailable');
 }
}
