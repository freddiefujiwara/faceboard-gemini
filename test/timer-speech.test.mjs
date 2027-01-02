import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {runCall} from '../live.mjs';
import {createDeviceTimer} from '../timer.mjs';

class Socket extends EventTarget {
 readyState=0;bufferedAmount=0;sent=[];
 open(){this.readyState=1;this.dispatchEvent(new Event('open'));}
 send(data){this.sent.push(JSON.parse(data));}
 message(data){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(data)}));}
 close(){this.readyState=3;this.dispatchEvent(new Event('close'));}
}
const until=async predicate=>{for(let i=0;i<500;i++){if(predicate())return;await delay(2);}throw Error('Timeout');};
test('spoken cooking timer: late same-turn polite request works exactly once, guessed duration and unrelated speech stay denied',async()=>{
 const socket=new Socket(),controller=new AbortController(),events=[],diagnostics=[];
 const timer=createDeviceTimer({report:code=>events.push(code)});
 const audio={start(cb){this.input=cb;},play(){},flush(){},close(){}};
 const client={status:async()=>{},patch:async()=>{},tool:async()=>({ok:true})};
 const running=runCall({key:'test_key',connect:()=>socket,client,audio,timer,signal:controller.signal,localWaitMs:100,timerWaitMs:100,reportDisplay:code=>diagnostics.push(code)});
 const beginCall=(id,args)=>socket.message({toolCall:{functionCalls:[{id,name:'cooking_timer',args}]}});
 const response=async id=>{
   const match=()=>socket.sent.flatMap(message=>message.toolResponse?.functionResponses??[]).find(result=>result.id===id);
   await until(()=>match());return match().response;
 };
 const call=async(id,args)=>{beginCall(id,args);return response(id);};
 const user=text=>socket.message({serverContent:{inputTranscription:{text,finished:true}}});
 const end=()=>socket.message({serverContent:{turnComplete:true}});
 try{
   socket.open();socket.message({setupComplete:{}});await until(()=>audio.input);
   socket.message({serverContent:{outputTranscription:{text:'5分タイマーを開始します'},groundingMetadata:{}}});
   assert.ok((await call('model-only',{action:'start',seconds:300})).error);
   end();
   for(const [id,spoken] of [['decimal','タイマーを1.5分でお願いします'],['negated','タイマーを5分セットしないでください'],['recipe','鶏肉を5分焼くんですか']]){
     user(spoken);
     assert.ok((await call(id,{action:'start',seconds:300})).error);
     end();
   }
   assert.equal(events.includes('started'),false);
   // The Live API may send a function call before final transcription.
   beginCall('valid',{action:'start',seconds:180});
   await delay(5);
   user('はい、じゃあ、3分間のタイマーをセットしてもらっていいですか？');
   assert.equal((await response('valid')).result.ok,true);
   assert.equal(timer.call({action:'status'}).remainingSeconds,180);
   assert.ok((await call('repeat',{action:'start',seconds:180})).error);
   end();
   assert.equal(events.filter(e=>e==='started').length,1);
   assert.ok(diagnostics.includes('timer-input-recognized'));
   user('タイマーをキャンセルしてもらえますか');
   await until(()=>events.includes('cancelled'));
   end();
   // Wrong model arguments cannot replace an exact local timer.
   user('一分と三十秒後に教えてもらえますか');
   await until(()=>events.filter(e=>e==='started').length===2);
   assert.ok((await call('wrong-duration',{action:'start',seconds:60})).error);
   assert.equal((await call('right-duration',{action:'start',seconds:90})).result.ok,true);
   assert.equal(timer.call({action:'status'}).remainingSeconds,90);
   end();
 }finally{
   controller.abort();await running;timer.close();
 }
});

function confirmationFixture(timerWaitMs=50,timerConfirmationMs=20000){
 const socket=new Socket(),controller=new AbortController(),events=[],diagnostics=[],captions=[],played=[];
 const timer=createDeviceTimer({report:code=>events.push(code)});
 const audio={start(cb){this.input=cb;},play(pcm){played.push(pcm);},flush(){},close(){}};
 const client={status:async()=>{},patch:async values=>captions.push(values.caption),tool:async()=>({ok:true})};
 const running=runCall({key:'test_key',connect:()=>socket,client,audio,timer,signal:controller.signal,localWaitMs:5,timerWaitMs,timerConfirmationMs,reportDisplay:code=>diagnostics.push(code)});
 const beginCall=(id,args)=>socket.message({toolCall:{functionCalls:[{id,name:'cooking_timer',args}]}});
 const response=async id=>{
   const match=()=>socket.sent.flatMap(message=>message.toolResponse?.functionResponses??[]).find(result=>result.id===id);
   await until(()=>match());return match().response;
 };
 const call=async(id,args)=>{beginCall(id,args);return response(id);};
 const user=(text,finished=true)=>socket.message({serverContent:{inputTranscription:{text,finished}}});
 const end=()=>socket.message({serverContent:{turnComplete:true}});
 return {socket,controller,events,diagnostics,timer,running,beginCall,response,call,user,end,captions,played,async ready(){socket.open();socket.message({setupComplete:{}});await until(()=>audio.input);},async close(){controller.abort();await running;timer.close();}};
}
test('timer confirmation cannot turn ordinary recipe time, yes or stale speech into a timer',async()=>{
 const f=confirmationFixture();
 const start=seconds=>({action:'start',seconds});
 try{
   await f.ready();
   f.user('今はのし鶏を作っています。次は弱火で7分です。');
   assert.match((await f.call('recipe',start(420))).error,/repeat the complete/);
   assert.ok(f.diagnostics.some(x=>x.startsWith('timer-denied-unrecognized turn=1 input=complete')));
   assert.equal(f.diagnostics.some(x=>x.startsWith('timer-confirmation-requested')),false);
   f.end();
   f.user('7分でお願いします');
   assert.ok((await f.call('recipe-answer',start(420))).error);
   f.end();
   f.user('タイマーをセットしてください');
   assert.match((await f.call('clarify',start(420))).error,/exact duration in a new turn/);
   assert.equal(f.events.includes('started'),false);
   f.end();
   f.user('はい');
   assert.ok((await f.call('yes',start(420))).error);
   f.end();
   f.user('10秒でお願いします');
   assert.ok((await f.call('stale',start(10))).error);
   f.end();
   assert.equal(f.events.includes('started'),false);
   f.user('タイマーをセットしてください');
   assert.match((await f.call('clarify-again',start(420))).error,/exact duration in a new turn/);
   f.end();
   f.user('10秒でお願いします');
   await until(()=>f.events.includes('started'));
   assert.ok((await f.call('wrong',start(420))).error);
   assert.equal((await f.call('right',start(10))).result.remainingSeconds,10);
   assert.ok((await f.call('duplicate',start(10))).error);
   f.end();
   assert.equal(f.events.filter(x=>x==='started').length,1);
   assert.ok(f.diagnostics.some(x=>x.startsWith('timer-confirmation-consumed')));
   assert.ok(f.diagnostics.some(x=>x.startsWith('timer-denied-mismatch')));
   assert.ok(f.diagnostics.some(x=>x.startsWith('timer-denied-duplicate')));
   assert.ok(!JSON.stringify(f.diagnostics).includes('のし鶏'));
 }finally{await f.close();}
});
test('timer waits for delayed same-turn final speech, but never starts from a partial or ambiguous duration',async()=>{
 const f=confirmationFixture(150);
 try{
   await f.ready();
   f.beginCall('delayed',{action:'start',seconds:10});
   await delay(30);
   f.user('10秒',false);
   f.user('10 秒タイマーをセットしてください');
   assert.equal((await f.response('delayed')).result.remainingSeconds,10);
   f.end();
   f.user('タイマーをキャンセルしてください');await until(()=>f.events.includes('cancelled'));
   f.end();
   f.user('タイマーを5分セットしてください',false);
   assert.ok((await f.call('partial',{action:'start',seconds:300})).error);
   f.end();
   await delay(15);
   assert.ok(f.diagnostics.some(x=>x.startsWith('timer-denied-unfinalized')));
   assert.equal(f.events.filter(x=>x==='started').length,1);
 }finally{await f.close();}
});
test('timer confirmation is invalidated by a new unrelated/interrupted turn, and cannot cross calls',async()=>{
 const f=confirmationFixture();
 try{
   await f.ready();
   f.user('タイマーお願いします');
   assert.match((await f.call('clarify',{action:'start',seconds:300})).error,/exact duration in a new turn/);
   f.end();
   f.socket.message({serverContent:{interrupted:true,inputTranscription:{text:'5分でお願いします',finished:true},turnComplete:true}});
   await delay(10);
   f.user('5分でお願いします');
   assert.ok((await f.call('later',{action:'start',seconds:300})).error);
   f.end();
   assert.equal(f.events.includes('started'),false);
   f.user('タイマーお願いします');
   assert.match((await f.call('clarify-again',{action:'start',seconds:300})).error,/exact duration in a new turn/);
   f.end();
 }finally{await f.close();}
 const next=confirmationFixture();
 try{
   await next.ready();next.user('5分でお願いします');
   assert.ok((await next.call('after-reconnect',{action:'start',seconds:300})).error);
   assert.equal(next.events.includes('started'),false);
 }finally{await next.close();}
});

test('timer follow-up deadline and a cancelled tool cannot authorize a delayed start',async()=>{
 const f=confirmationFixture(50,15);
 try{
   await f.ready();
   f.user('タイマーお願いします');
   assert.match((await f.call('ask',{action:'start',seconds:300})).error,/exact duration in a new turn/);
   f.end();
   await delay(30);
   f.user('5分でお願いします');
   assert.ok((await f.call('expired',{action:'start',seconds:300})).error);
   f.end();
   f.beginCall('cancelled-before-speech',{action:'start',seconds:10});
   f.socket.message({toolCallCancellation:{ids:['cancelled-before-speech']}});
   f.user('10秒タイマーをセットしてください');
   assert.ok((await f.response('cancelled-before-speech')).error);
   f.end();
   await delay(10);
   assert.equal(f.events.includes('started'),false);
   assert.ok(f.diagnostics.some(x=>x.startsWith('timer-denied-cancelled')));
 }finally{await f.close();}
});

const functionResponse=(f,id)=>f.socket.sent.flatMap(message=>message.toolResponse?.functionResponses??[]).find(result=>result.id===id);
const responseCount=(f,id)=>f.socket.sent.flatMap(message=>message.toolResponse?.functionResponses??[]).filter(result=>result.id===id).length;
test('actual 9-second delayed legacy final: nonblocking timer returns one verified result, not premature failure',{timeout:18000},async()=>{
 const f=confirmationFixture(15000);
 try{
   await f.ready();
   const declaration=f.socket.sent[0].setup.tools.flatMap(x=>x.functionDeclarations??[]).find(x=>x.name==='cooking_timer');
   assert.equal(declaration.behavior,'NON_BLOCKING');
   // The production wire had one input chunk, then the tool call, and
   // the completion marker only 9–11 seconds later (no new text needed).
   f.socket.message({serverContent:{inputTranscription:{text:'10秒タイマーをセットしてください'}}});
   f.beginCall('late-confirmed',{action:'start',seconds:10});
   await until(()=>f.diagnostics.some(x=>x.startsWith('timer-tool-pending')));
   // Any speculative model speech before the result must not be played
   // or overwrite the local checking caption.
   f.socket.message({serverContent:{outputTranscription:{text:'タイマーが動いていません'},modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:Buffer.from([0,16,0,16]).toString('base64')}}]}}});
   await delay(9000);
   assert.equal(responseCount(f,'late-confirmed'),0,'no premature tool error after old 3.5 s timeout');
   assert.equal(f.events.includes('started'),false,'must wait for finalized speech');
   f.end();
   const result=await f.response('late-confirmed');
   assert.equal(result.result.ok,true);
   assert.equal(result.timerStatus.state,'running');
   assert.equal(result.timerStatus.remainingSeconds,10);
   assert.equal(result.timerStatus.pending,false);
   assert.equal(functionResponse(f,'late-confirmed').scheduling,'INTERRUPT');
   await delay(10);
   assert.equal(f.events.filter(x=>x==='started').length,1);
   assert.equal(responseCount(f,'late-confirmed'),1);
   assert.equal(f.played.length,0);
   assert.ok(!f.captions.some(x=>x?.includes('動いていません')));
   assert.ok(f.diagnostics.some(x=>x.startsWith('timer-tool-result-ok')));
 }finally{await f.close();}
});
test('a rejected timed-out timer request never silently starts on late same-turn final; read-only status is authoritative',async()=>{
 const f=confirmationFixture(25);
 try{
   await f.ready();
   f.user('10秒タイマーをセットしてください',false);
   const refused=await f.call('timed-out',{action:'start',seconds:10});
   assert.ok(refused.error);
   assert.equal(refused.timerStatus.state,'idle');
   assert.equal(refused.timerStatus.pending,false);
   assert.equal(functionResponse(f,'timed-out').scheduling,'WHEN_IDLE');
   f.user('10秒タイマーをセットしてください',true);
   f.end();
   await delay(20);
   assert.equal(f.events.includes('started'),false,'late final after tool denial cannot start independently');
   const read=await f.call('status-after-denial',{action:'status'});
   assert.equal(read.result.state,'idle');
   assert.equal(read.timerStatus.state,'idle');
   f.end();
   assert.equal(responseCount(f,'timed-out'),1);
 }finally{await f.close();}
});
test('mismatched mutation has no fallback, matching new tool response starts exactly once, and a denied request reports existing timer state',async()=>{
 const f=confirmationFixture(150);
 try{
   await f.ready();
   f.beginCall('wrong-before-final',{action:'start',seconds:420});
   await delay(5);f.user('10秒タイマーをセットしてください');
   const wrong=await f.response('wrong-before-final');
   assert.ok(wrong.error);assert.equal(wrong.timerStatus.state,'idle');
   await delay(10);
   assert.equal(f.events.includes('started'),false);
   const right=await f.call('right-after-denial',{action:'start',seconds:10});
   assert.equal(right.result.ok,true);
   assert.equal(right.timerStatus.state,'running');
   f.beginCall('right-after-denial',{action:'start',seconds:10});
   await delay(10);
   assert.equal(responseCount(f,'right-after-denial'),1,'duplicate ID cannot return a second result or execute');
   assert.equal(f.events.filter(x=>x==='started').length,1);
   f.end();
   f.user('弱火で7分です');
   const rejected=await f.call('recipe-while-running',{action:'start',seconds:420});
   assert.ok(rejected.error);
   assert.equal(rejected.timerStatus.state,'running','denied new operation cannot falsely imply all timers are stopped');
   const status=await f.call('read-existing',{action:'status'});
   assert.equal(status.result.state,'running');
   assert.equal(status.result.ok,true);
   f.end();
 }finally{await f.close();}
});
test('explicit cancellation while delayed timer result is pending never commits',async()=>{
 const f=confirmationFixture(100);
 try{
   await f.ready();
   f.user('10秒タイマーをセットしてください',false);
   f.beginCall('interrupted-async',{action:'start',seconds:10});
   await until(()=>f.diagnostics.some(x=>x.startsWith('timer-tool-pending')));
   f.socket.message({serverContent:{interrupted:true}});
   f.user('10秒タイマーをセットしてください',true);
   f.end();
   const result=await f.response('interrupted-async');
   assert.ok(result.error);
   assert.equal(result.timerStatus.state,'idle');
   assert.equal(f.events.includes('started'),false);
 }finally{await f.close();}
});
test('connection rotation cannot reuse a checkpoint preceding a late asynchronous timer response',async()=>{
 const controller=new AbortController(),sockets=[],events=[],diagnostics=[];
 const timer=createDeviceTimer({report:code=>events.push(code)});
 const audioFactory=()=>({start(cb){this.input=cb;},play(){},flush(){},close(){}});
 const client={status:async()=>{},patch:async()=>{},tool:async()=>({ok:true})};
 const running=runCall({key:'test_key',connect:()=>{const next=new Socket();sockets.push(next);return next;},client,audioFactory,timer,signal:controller.signal,connectionMs:40,maxMs:3000,timerWaitMs:500,reportDisplay:code=>diagnostics.push(code)});
 try{
   await until(()=>sockets.length===1);
   const first=sockets[0];
   first.open();first.message({setupComplete:{}});
   await until(()=>diagnostics.some(x=>x==='session-connection-limit')||first.sent.length===1);
   first.message({serverContent:{inputTranscription:{text:'10秒タイマーをセットしてください'}}});
   first.message({toolCall:{functionCalls:[{id:'rotation-timer',name:'cooking_timer',args:{action:'start',seconds:10}}]}});
   await until(()=>diagnostics.some(x=>x==='session-connection-limit'));
   first.message({serverContent:{turnComplete:true}});
   first.message({sessionResumptionUpdate:{resumable:true,newHandle:'stale-before-timer-result'}});
   await until(()=>first.sent.some(m=>m.toolResponse?.functionResponses[0]?.id==='rotation-timer'));
   await delay(150);
   assert.equal(sockets.length,1,'no rotation with a checkpoint made before the timer result');
   assert.equal(events.filter(x=>x==='started').length,1);
   first.message({serverContent:{outputTranscription:{text:'10秒タイマーが動作中です。'},turnComplete:true}});
   first.message({sessionResumptionUpdate:{resumable:true,newHandle:'after-timer-result'}});
   await until(()=>sockets.length===2);
   sockets[1].open();
   assert.equal(sockets[1].sent[0].setup.sessionResumption.handle,'after-timer-result');
 }finally{controller.abort();await running;timer.close();}
});
