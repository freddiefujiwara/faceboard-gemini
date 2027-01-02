import test from 'node:test';
import assert from 'node:assert/strict';
import {createPhysicalBargeDetector,playback16k} from '../barge-in.mjs';

const pcm=(count,fn)=>{const b=Buffer.alloc(count*2);for(let i=0;i<count;i++)b.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(fn(i)))),2*i);return b;};
const model=()=>pcm(24000,i=>750*Math.sin(2*Math.PI*173*i/24000)+220*Math.sin(2*Math.PI*359*i/24000));
const reference=model(),resampled=playback16k(reference);
const nearEnd=(i,k)=>Math.sin(2*Math.PI*(220+k*5)*i/16000)+.27*Math.sin(2*Math.PI*510*i/16000);
test('physical detector rejects amplified/delayed playback echo, silence, a single impact, random noise and stationary tone',()=>{
 for(const variant of ['echo','silence','impact','noise','tone']){
  const detector=createPhysicalBargeDetector();detector.appendPlayback(reference,1000);
  let seed=17;
  for(let k=0;k<24;k++){
   const frame=pcm(320,i=>{
    const echo=resampled[k*320+i]??0;
    if(variant==='echo')return echo*2.1;
    if(variant==='silence')return 0;
    if(variant==='impact')return k===5&&i===10?25000:echo*.3;
    if(variant==='noise'){seed=(1664525*seed+1013904223)>>>0;return ((seed>>>16)-32768)/5;}
    return 4000*Math.sin(2*Math.PI*230*(k*320+i)/16000);
   });
   assert.equal(detector.pushMic(frame,1000+80+(k+1)*20),null,variant+' frame '+k);
  }
  detector.clear();
 }
});
test('near-end voiced speech with changing energy and mixed reference produces one bounded prefix',()=>{
 const detector=createPhysicalBargeDetector();detector.appendPlayback(reference,1000);
 let prefix=null,trigger=-1;
 for(let k=0;k<25;k++){
  const amp=[5200,7300,6000,7700,6500,8000][k%6];
  const frame=pcm(320,i=>amp*nearEnd(k*320+i,k)+.35*(resampled[k*320+i]??0));
  const result=detector.pushMic(frame,1100+k*20);
  if(result){assert.equal(prefix,null);prefix=result;trigger=k;}
 }
 assert.ok(prefix&&prefix.length>=12*640&&prefix.length<=15*640);
 assert.ok(trigger>=11&&trigger<=18);
 const rawEcho=pcm(320,i=>resampled[2000+i]*1.2);
 assert.ok(detector.tailMic(rawEcho,1000+80+2000/16+20).every(b=>b===0),'tail echo is not forwarded');
 detector.clear();
});


import {runCall,createRecentCallMemory} from '../live.mjs';
import {createDeviceTimer} from '../timer.mjs';
import {setTimeout as delay} from 'node:timers/promises';
class Socket extends EventTarget{
 readyState=0;bufferedAmount=0;sent=[];
 open(){this.readyState=1;this.dispatchEvent(new Event('open'));}
 send(data){this.sent.push(JSON.parse(data));}
 message(data){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(data)}));}
 close(){this.readyState=3;this.dispatchEvent(new Event('close'));}
}
const until=async fn=>{for(let i=0;i<800;i++){const v=fn();if(v)return v;await delay(2);}throw Error('timeout');};
function callFixture(){
 const socket=new Socket(),second=new Socket(),controller=new AbortController(),events=[],diagnostics=[],memory=createRecentCallMemory();
 let clock=10000,flushes=0;
 const timerEvents=[],timer=createDeviceTimer({report:code=>timerEvents.push(code)});
 const audio={start(cb){this.input=cb;},play(data){events.push(['play',data.length]);},flush(){flushes++;},close(){}};
 const client={status:async()=>{},patch:async x=>events.push(['patch',x]),tool:async(name,args)=>{events.push(['tool',name,args]);return {ok:true};}};
 const recoveredAudio={start(cb){this.input=cb;},play(){},flush(){flushes++;},close(){}};
 let connections=0;const running=runCall({key:'fixture',client,audio,audioFactory:()=>recoveredAudio,timer,connect:()=>{if(connections++===0)return socket;setTimeout(()=>second.open(),0);return second;},signal:controller.signal,now:()=>clock,bargeIn:true,callMemory:memory,timerWaitMs:50,bargeBoundaryMs:80,reportDisplay:code=>diagnostics.push(code)});
 const speech=()=>audio.input(pcm(320,i=>1800*Math.sin(i/4)));
 const playOld=async complete=>{
  socket.message({serverContent:{inputTranscription:{text:'のし鶏の手順を教えてください',finished:true},outputTranscription:{text:'未聴取の古い説明。'},modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:reference.toString('base64')}}]},turnComplete:complete}});
  await until(()=>events.some(e=>e[0]==='play'));
 };
 const feedEcho=n=>{for(let k=0;k<n;k++){clock=10080+80+(k+1)*20;audio.input(pcm(320,i=>(resampled[k*320+i]??0)*1.4));}};
 const feedNear=(from=6)=>{
  for(let k=from;k<from+24&&!diagnostics.includes('barge-in-local-detected');k++){
   clock=10080+80+(k+1)*20;
   const amp=[5200,7300,6000,7700,6500,8000][k%6];
   audio.input(pcm(320,i=>amp*nearEnd(k*320+i,k)+.35*(resampled[k*320+i]??0)));
  }
 };
 return {socket,second,recoveredAudio,audio,running,events,diagnostics,memory,timerEvents,timer,flushes:()=>flushes,advance:ms=>{clock+=ms;},speech,playOld,feedEcho,feedNear,
  async ready(){socket.open();socket.message({setupComplete:{}});await until(()=>audio.input);},
  async finish(){controller.abort();await running;timer.close();}};
}
test('actual Live call: echo stays muted, genuine speech flushes quickly, stale old output/tools are dropped, new timer request is once-only',async()=>{
 const f=callFixture();
 try{
  await f.ready();f.speech();await f.playOld(false);
  const oldAudioCount=f.socket.sent.filter(m=>m.realtimeInput?.audio).length;
  f.feedEcho(6);
  assert.equal(f.flushes(),0);assert.equal(f.socket.sent.filter(m=>m.realtimeInput?.audio).length,oldAudioCount);
  f.feedNear();await until(()=>f.diagnostics.includes('barge-in-local-detected'));
  assert.equal(f.flushes(),1);
  const prefix=f.socket.sent.filter(m=>m.realtimeInput?.audio);
  assert.equal(prefix.length,oldAudioCount+1,'new speech pre-roll forwarded once');
  assert.ok(Buffer.from(prefix.at(-1).realtimeInput.audio.data,'base64').length>=12*640);
  assert.equal(f.events.filter(e=>e[0]==='play').length,1);
  f.socket.message({serverContent:{outputTranscription:{text:'古い残りの説明。'},modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:reference.toString('base64')}}]}}});
  f.socket.message({toolCall:{functionCalls:[{id:'old-timer',name:'cooking_timer',args:{action:'start',seconds:420}},{id:'old-board',name:'show_kpi',args:{title:'stale'}}]}});
  await until(()=>f.socket.sent.some(m=>m.toolResponse?.functionResponses.some(x=>x.id==='old-timer')));
  assert.ok(!f.timerEvents.includes('started'));assert.ok(!f.events.some(e=>e[0]==='tool'));
  assert.equal(f.events.filter(e=>e[0]==='play').length,1);
  f.socket.message({voiceActivity:{type:'ACTIVITY_START',audioOffset:'1s'}});
  f.socket.message({serverContent:{inputTranscription:{text:'10秒タイマーをセットしてください',finished:true}}});
  // The server's acknowledgement and completion belong to the old answer,
  // not the newly spoken timer turn.
  f.socket.message({serverContent:{interrupted:true}});
  f.socket.message({serverContent:{turnComplete:true}});
  await until(()=>f.diagnostics.includes('barge-in-old-turn-ended'));
  f.socket.message({toolCall:{functionCalls:[{id:'new-timer',name:'cooking_timer',args:{action:'start',seconds:10}}]}});
  const response=await until(()=>f.socket.sent.flatMap(m=>m.toolResponse?.functionResponses??[]).find(x=>x.id==='new-timer'));
  assert.equal(response.response.result.remainingSeconds,10);assert.equal(f.timerEvents.filter(e=>e==='started').length,1);
  f.socket.message({serverContent:{outputTranscription:{text:'10秒タイマーです。'},turnComplete:true}});
  await until(()=>f.events.some(e=>e[0]==='patch'&&e[1].caption==='10秒タイマーです。'));
  assert.ok(!f.events.some(e=>e[0]==='patch'&&e[1].caption==='古い残りの説明。'));
  assert.ok(f.memory.snapshot().some(x=>x.user.includes('10秒タイマー')));
  assert.ok(f.memory.snapshot().every(x=>!x.assistant.includes('古い説明')));
 }finally{await f.finish();}
});
test('locally buffered playback can be interrupted after the server already completed its turn, without losing the new utterance',async()=>{
 const f=callFixture();
 try{
  await f.ready();f.speech();await f.playOld(true);
  assert.ok(f.memory.snapshot().some(x=>x.assistant.includes('古い説明')));
  f.feedEcho(4);f.feedNear(4);await until(()=>f.diagnostics.includes('barge-in-local-detected'));
  assert.equal(f.flushes(),1);
  assert.ok(f.memory.snapshot().some(x=>x.user.includes('のし鶏')));
  assert.ok(f.memory.snapshot().every(x=>!x.assistant.includes('古い説明')));
  f.socket.message({voiceActivity:{type:'ACTIVITY_START',audioOffset:'1s'}});
  f.socket.message({serverContent:{inputTranscription:{text:'次に進んでください',finished:true},outputTranscription:{text:'次の手順です。'},turnComplete:true}});
  await until(()=>f.events.some(e=>e[0]==='patch'&&e[1].caption==='次の手順です。'));
  assert.ok(!f.diagnostics.includes('barge-in-old-turn-ended'),'server had already completed the old turn');
 }finally{await f.finish();}
});


test('missing upstream interrupted-turn boundary recovers once in half-duplex, without replaying uncertain speech',async()=>{
 const f=callFixture();
 try{
  await f.ready();f.speech();await f.playOld(false);f.feedEcho(6);f.feedNear();
  await until(()=>f.diagnostics.includes('barge-in-local-detected'));
  f.socket.message({serverContent:{outputTranscription:{text:'古い説明を続ける。'},modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:reference.toString('base64')}}]}}});
  await until(()=>f.diagnostics.includes('barge-in-fallback-half-duplex'));
  assert.ok(f.diagnostics.includes('barge-in-boundary-timeout'));
  assert.equal(f.events.filter(e=>e[0]==='play').length,1);
  assert.equal(f.socket.readyState,3);
  await until(()=>f.second.sent.some(m=>m.setup));
  f.second.message({setupComplete:{}});await until(()=>f.second.sent.some(m=>m.clientContent));
  assert.ok(f.second.sent.find(m=>m.clientContent).clientContent.turns[0].parts[0].text.includes('のし鶏'));
  assert.ok(!f.second.sent.some(m=>m.realtimeInput?.audio),'ambiguous speech is not replayed');
  await until(()=>f.recoveredAudio.input);
  const before=f.flushes();f.recoveredAudio.input(Buffer.alloc(640,5));
  assert.equal(f.flushes(),before);
 }finally{await f.finish();}
});


test('delayed transcript without explicit fresh provider voice activity cannot authorize an interrupted turn timer or enter memory',async()=>{
 const f=callFixture();
 try{
  await f.ready();f.speech();await f.playOld(false);f.feedEcho(6);f.feedNear();
  await until(()=>f.diagnostics.includes('barge-in-local-detected'));
  f.socket.message({serverContent:{interrupted:true}});
  f.socket.message({serverContent:{turnComplete:true}});
  await until(()=>f.diagnostics.includes('barge-in-old-turn-ended'));
  f.socket.message({serverContent:{inputTranscription:{text:'5分タイマーをセットしてください',finished:true}}});
  f.socket.message({toolCall:{functionCalls:[{id:'late-timer',name:'cooking_timer',args:{action:'start',seconds:300}}]}});
  await until(()=>f.socket.sent.some(m=>m.toolResponse?.functionResponses.some(x=>x.id==='late-timer')));
  f.socket.message({serverContent:{outputTranscription:{text:'5分タイマーです。'},turnComplete:true}});
  await until(()=>f.diagnostics.includes('barge-in-voice-evidence-missing'));
  assert.ok(!f.timerEvents.includes('started'));
  assert.ok(!f.memory.snapshot().some(x=>x.user.includes('5分タイマー')));
  f.advance(250);f.speech();
  f.socket.message({voiceActivity:{type:'ACTIVITY_START',audioOffset:'2s'}});
  f.socket.message({serverContent:{inputTranscription:{text:'10秒タイマーをセットしてください',finished:true}}});
  f.socket.message({toolCall:{functionCalls:[{id:'valid-timer',name:'cooking_timer',args:{action:'start',seconds:10}}]}});
  const response=await until(()=>f.socket.sent.flatMap(m=>m.toolResponse?.functionResponses??[]).find(x=>x.id==='valid-timer'));
  assert.equal(response.response.result.remainingSeconds,10);
  assert.equal(f.timerEvents.filter(e=>e==='started').length,1);
 }finally{await f.finish();}
});


test('long reverberant, delayed, nonlinear mixed speaker echo with background noise remains muted',()=>{
 const extended=pcm(24000*3,i=>{
  const j=i/24000, env=.3+.7*Math.abs(Math.sin(2*Math.PI*2.1*j));
  return env*(2300*Math.sin(2*Math.PI*(155*j+7*j*j))+1300*Math.sin(2*Math.PI*(321*j+16*j*j))+700*Math.sin(2*Math.PI*740*j));
 });
 const source=playback16k(extended), detector=createPhysicalBargeDetector();detector.appendPlayback(extended,1000);
 let seed=17;
 for(let k=0;k<130;k++){
  const frame=pcm(320,i=>{
   const n=k*320+i;const get=delay=>source[Math.max(0,Math.floor(n-delay-n*.001))]??0;
   seed=(1664525*seed+1013904223)>>>0;
   const x=1.1*get(32)+.65*get(141)+.45*get(563)+.18*get(2500);
   return Math.max(-2800,Math.min(2800,x))+((seed>>>16)-32768)/130;
  });
  assert.equal(detector.pushMic(frame,1000+137+(k+1)*20),null,'echo frame '+k);
 }
 detector.clear();
});
test('short loud independent speech-like burst cannot stop playback',()=>{
 const detector=createPhysicalBargeDetector();detector.appendPlayback(reference,1000);
 for(let k=0;k<10;k++)assert.equal(detector.pushMic(pcm(320,i=>7000*nearEnd(k*320+i,k)),1000+80+(k+1)*20),null);
 for(let k=10;k<24;k++)assert.equal(detector.pushMic(Buffer.alloc(640),1000+80+(k+1)*20),null);
 detector.clear();
});
