import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
const {createFaceboard}=await import(pathToFileURL(process.env.FACEBOARD_INTEGRATION_SOURCE).href);
import {displayClient,runCall,runProvider} from '../live.mjs';
const until=async fn=>{for(let i=0;i<150;i++){const result=await fn();if(result)return result;await delay(10);}throw Error('Timeout');};
class Peer extends EventTarget{
  readyState=0;bufferedAmount=0;sent=[];
  open(){this.readyState=1;this.dispatchEvent(new Event('open'));}
  message(data){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(data)}));}
  send(value){this.sent.push(JSON.parse(value));}
  close(){this.readyState=3;this.dispatchEvent(new Event('close'));}
}
test('actual Faceboard API: microphone -> Gemini protocol -> caption/Board JSON -> stop',async t=>{
  // Exercise actual execFile and the Faceboard HTTP API in this same peer
  // session. The Surface focus helper itself is examined on real hardware.
  const home=await mkdtemp(path.join(tmpdir(),'faceboard-focus-integration-'));
  const previous=process.env.HOME;process.env.HOME=home;
  const bin=path.join(home,'.local','bin'),record=path.join(home,'focus.txt');
  await mkdir(bin,{recursive:true});
  await writeFile(path.join(bin,'surface-web-focus'),'#!/bin/sh\nprintf "%s" "$1" > "'+record+'"\n',{mode:0o700});
  t.after(async()=>{if(previous===undefined)delete process.env.HOME;else process.env.HOME=previous;await rm(home,{recursive:true,force:true});});
  const app=createFaceboard();app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const client=displayClient({port:app.server.address().port}),base='http://127.0.0.1:'+app.server.address().port;
  const controller=new AbortController(),peer=new Peer();
  let connected=false,recording=false,played=false,finished=false;
  const p=runProvider({key:'fixture',client,signal:controller.signal,retryMs:10,call:opts=>runCall({...opts,connect:()=>{connected=true;setImmediate(()=>peer.open());return peer;},audio:{start(){recording=true;},play(){played=true;},flush(){},close(){finished=true;}}})});
  t.after(async()=>{controller.abort();await p;});
  const press=async overlay=>{
    const res=await fetch(base+'/overlay/press',{method:'POST',headers:{'X-Faceboard':'1','Content-Type':'application/json'},body:JSON.stringify({id:'microphone',revision:overlay.revision})});assert.equal(res.status,200);
  };
  const idle=await until(async()=>{const o=await client.overlay();return o.buttons.some(b=>b.icon==='microphone'&&b.enabled)&&o;});
  assert.equal(connected,false);await press(idle);
  await until(()=>peer.sent.length);
  assert.equal(peer.sent[0].setup.model,'models/gemini-live-1');assert.equal(recording,false);
  peer.message({setupComplete:{}});await until(()=>recording);
  peer.message({serverContent:{outputTranscription:{text:'テストの表示です。'},modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:'ABAAEA=='}}]}}});
  await until(async()=>(await client.overlay()).caption==='テストの表示です。');
  await until(()=>played);
  peer.message({toolCall:{functionCalls:[{id:'demo',name:'show_kpi',args:{title:'Test',primary:{label:'Now',value:10},secondary:[{label:'Next',value:20}]}}]}});
  await until(()=>peer.sent.some(m=>m.toolResponse));
  assert.ok(peer.sent.find(m=>m.toolResponse).toolResponse.functionResponses[0].response.result.ok);
  const snapshot=await (await fetch(base+'/state')).json();assert.equal(snapshot.screen.layout,'content');assert.ok(snapshot.screen.board);
  peer.message({serverContent:{inputTranscription:{text:'Faceboardに戻ってください',finished:true}}});
  peer.message({toolCall:{functionCalls:[{id:'focus',name:'focus_browser_tab',args:{target:'home'}}]}});
  const focusReply=await until(()=>peer.sent.flatMap(m=>m.toolResponse?.functionResponses??[]).find(m=>m.id==='focus'));
  assert.deepEqual(focusReply.response,{result:{ok:true,focused:'home'}});
  assert.equal(await readFile(record,'utf8'),'home');
  // Returning to an existing tab must not replace the board already rendered.
  assert.deepEqual((await (await fetch(base+'/state')).json()).screen.board,snapshot.screen.board);
  const calling=await until(async()=>{const o=await client.overlay();return o.buttons.some(b=>b.label==='×'&&b.enabled)&&o;});
  await press(calling);await until(()=>finished);assert.equal(peer.readyState,3);
  await until(async()=>(await client.overlay()).buttons.some(b=>b.icon==='microphone'&&b.enabled));
  controller.abort();await p;
});

test('grounded answer uses real Faceboard HTTP screen even with no model tool call',async t=>{
 const app=createFaceboard();app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
 const client=displayClient({port:app.server.address().port}),base='http://127.0.0.1:'+app.server.address().port;
 const controller=new AbortController(),peer=new Peer(),focused=[],sources=[];
 let recording=false,input;
 const running=runCall({key:'fixture',client,signal:controller.signal,search:true,connect:()=>peer,audio:{start(onAudio){input=onAudio;recording=true;},play(){},flush(){},close(){}},searchDisplay:{show:async(...args)=>sources.push(args)},focus:async target=>{focused.push(target);return {ok:true,focused:target};}});
 t.after(async()=>{controller.abort();await running;});
 peer.open();peer.message({setupComplete:{}});await until(()=>recording);
 const recipe='鶏ひき肉300g、卵1個。弱火で5分。返して3分。';
 peer.message({serverContent:{inputTranscription:{text:'のし鶏を検索してFaceboardに表示してください'}}});
 peer.message({serverContent:{outputTranscription:{text:recipe},groundingMetadata:{searchEntryPoint:{renderedContent:'<div>検索候補</div>'}},turnComplete:true}});
 await until(()=>focused.length===1);
 const snapshot=await (await fetch(base+'/state')).json();
 assert.equal(snapshot.screen.layout,'content');
 assert.equal(snapshot.screen.board.objects.find(o=>o.id==='answer-0').text,recipe);
 assert.deepEqual(focused,['home']);assert.equal(sources.length,1);
 // Gemini can hear native speech and invoke a tool before (or without)
 // delivering a separate input transcript. Returning home preserves the board.
 input(Buffer.from([0,16,0,16]));
 peer.message({toolCall:{functionCalls:[{id:'home-voice',name:'focus_browser_tab',args:{target:'home'}}]}});
 const response=await until(()=>peer.sent.flatMap(m=>m.toolResponse?.functionResponses??[]).find(m=>m.id==='home-voice'));
 assert.deepEqual(response.response,{result:{ok:true,focused:'home'}});
 assert.deepEqual(focused,['home','home']);
 assert.deepEqual((await (await fetch(base+'/state')).json()).screen.board,snapshot.screen.board);
 controller.abort();await running;
});

test('voice timer outlives the call and posts real Faceboard elapsed notification',async t=>{
 const {createDeviceTimer}=await import('../timer.mjs');
 const app=createFaceboard();app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
 const client=displayClient({port:app.server.address().port}),timer=createDeviceTimer({notify:()=>client.patch({caption:'タイマー終了'})});
 t.after(()=>timer.close());
 const controller=new AbortController(),peer=new Peer();
 let recording=false;
 const running=runCall({key:'fixture',client,timer,signal:controller.signal,connect:()=>peer,audio:{start(){recording=true;},play(){},flush(){},close(){}}});
 t.after(async()=>{controller.abort();await running;});
 peer.open();peer.message({setupComplete:{}});await until(()=>recording);
 peer.message({serverContent:{inputTranscription:{text:'1秒タイマーお願いします',finished:true}}});
 peer.message({toolCall:{functionCalls:[{id:'timer',name:'cooking_timer',args:{action:'start',seconds:1}}]}});
 const reply=await until(()=>peer.sent.flatMap(m=>m.toolResponse?.functionResponses??[]).find(m=>m.id==='timer'));
 assert.equal(reply.response.result.state,'running');assert.equal(reply.response.result.remainingSeconds,1);
 controller.abort();await running;
 await until(async()=>((await client.overlay()).caption==='タイマー終了'));
 assert.equal(timer.call({action:'status'}).state,'elapsed');
});
