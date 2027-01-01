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
 const running=runCall({key:'test_key',connect:()=>socket,client,audio,timer,signal:controller.signal,localWaitMs:100,reportDisplay:code=>diagnostics.push(code)});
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
