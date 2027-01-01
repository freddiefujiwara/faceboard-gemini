import test from 'node:test';
import assert from 'node:assert/strict';
import {openEchoAudio} from '../echo-audio.mjs';
const suffix='a'.repeat(32),source='faceboard_aec_'+suffix,sink=source+'_out';
function fake({fail=false,change=false,never=false}={}){
 let loaded=false,unloads=0;const calls=[];
 const exec=async(command,args,options)=>{
  assert.equal(command,'pactl');assert.equal(options.timeout,2500);calls.push(args);
  const [op,kind]=args;
  if(op==='get-default-source')return {stdout:change&&loaded?source:'alsa_input.default'};
  if(op==='get-default-sink')return {stdout:change&&loaded?sink:'alsa_output.default'};
  if(op==='load-module'){
   assert.deepEqual(args,['load-module','module-echo-cancel','source_name='+source,'sink_name='+sink,'source_master=alsa_input.default','sink_master=alsa_output.default','aec_method=webrtc']);
   if(fail)throw Error('unavailable');
   loaded=true;return {stdout:'123\n'};
  }
  if(op==='list'&&args[2]==='sources')return {stdout:loaded&&!never?'12\t'+source+'\tPipeWire':''};
  if(op==='list'&&args[2]==='sinks')return {stdout:loaded&&!never?'13\t'+sink+'\tPipeWire':''};
  if(op==='list'&&args[2]==='modules')return {stdout:''};
  if(op==='unload-module'){assert.equal(kind,'123');loaded=false;unloads++;return {stdout:''};}
  throw Error('Unexpected call');
 };
 return {exec,calls,get loaded(){return loaded;},get unloads(){return unloads;}};
}
test('isolated WebRTC device pair is verified, then unloaded once',async()=>{
 const p=fake(),echo=await openEchoAudio({execImpl:p.exec,nonce:()=>suffix});
 assert.equal(echo.source,source);assert.equal(echo.sink,sink);assert.equal(p.loaded,true);
 await echo.close();await echo.close();assert.equal(p.loaded,false);assert.equal(p.unloads,1);
 assert.ok(!p.calls.some(x=>x[0].startsWith('set-default')));
});
test('missing, incomplete, cancelled or default-changing echo graph fails closed and cleans up',async()=>{
 for(const options of [{fail:true},{change:true},{never:true}]){
  const p=fake(options);
  await assert.rejects(openEchoAudio({execImpl:p.exec,nonce:()=>suffix,sleep:async()=>{}}),/unavailable/);
  assert.equal(p.loaded,false);
  if(!options.fail)assert.equal(p.unloads,1);
 }
 const c=new AbortController();c.abort();const p=fake();
 await assert.rejects(openEchoAudio({execImpl:p.exec,nonce:()=>suffix,signal:c.signal}),/cancelled/);assert.equal(p.calls.length,0);
 await assert.rejects(openEchoAudio({execImpl:p.exec,nonce:()=>';bad'}),/Invalid/);
});
