import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {WebSocketServer} from 'ws';
import {displayClient,runCall,runProvider,createRecentCallMemory} from '../live.mjs';
import {createCallMemoryStore} from '../call-memory-store.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const {createFaceboard}=await import(pathToFileURL(process.env.FACEBOARD_INTEGRATION_SOURCE).href);
const until=async fn=>{for(let i=0;i<500;i++){const v=await fn();if(v)return v;await delay(10);}throw Error('timeout');};

for(const persistent of [false,true])test('actual Faceboard HTTP: '+(persistent?'persistent provider restart':'opt-in distinct ×/mic calls')+'; voice and new-call controls forget',{timeout:20000},async t=>{
 let controller=new AbortController();const peers=[],audio=[],log=[],calls=[];
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'faceboard-memory-integration-'));fs.chmodSync(dir,0o700);
 const file=path.join(dir,'recent.json');
 const app=createFaceboard();app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
 const port=app.server.address().port,client=displayClient({port}),base='http://127.0.0.1:'+port;
 const wss=new WebSocketServer({host:'127.0.0.1',port:0,maxPayload:1024*1024});await once(wss,'listening');
 const url='ws://127.0.0.1:'+wss.address().port;
 let provider;
 t.after(async()=>{controller.abort();for(const ws of wss.clients)ws.terminate();if(provider)await provider.catch(()=>{});await new Promise(resolve=>wss.close(resolve));await app.close();fs.rmSync(dir,{recursive:true,force:true});});
 const fact='のし鶏、次は弱火で7分。',nextFact='次はフルーツを用意します。';
 wss.on('connection',ws=>{
  const index=peers.length,peer={ws,sent:[],audioTurns:0,context:null};peers.push(peer);
  const send=message=>ws.send(JSON.stringify(message));
  ws.on('message',raw=>{
   const m=JSON.parse(raw.toString());peer.sent.push(m);
   if(m.setup)send({setupComplete:{}});
   else if(m.clientContent){
    const text=m.clientContent.turns[0].parts[0].text;
    peer.context=JSON.parse(text.split('Historical conversation (JSON): ')[1]);
    // Attempt stale execution before actual newly spoken input: must deny.
    send({toolCall:{functionCalls:[{id:'old-tool',name:'show_kpi',args:{title:'old authorization must not replay'}}]}});
   }else if(m.realtimeInput?.audio){
    peer.audioTurns++;
    if(index===0)send({serverContent:{inputTranscription:{text:'のし鶏を作ります。弱火で7分ですね。',finished:true},outputTranscription:{text:fact},turnComplete:true}});
    else if(index===1&&peer.audioTurns===1)send({serverContent:{inputTranscription:{text:'何を作っていて次は何分でしたか',finished:true},outputTranscription:{text:peer.context?.at(-1)?.assistant??'不明です。'},turnComplete:true}});
    else if(index===1)send({serverContent:{inputTranscription:{text:'前の会話を忘れてください',finished:true}}});
    else if(index===2)send({serverContent:{inputTranscription:{text:'フルーツを用意します。',finished:true},outputTranscription:{text:nextFact},turnComplete:true}});
   }
  });
 });
 const start=()=>runProvider({key:'fixture',client,signal:controller.signal,rememberCalls:true,callMemory:persistent?createRecentCallMemory({store:createCallMemoryStore(dir)}):undefined,retryMs:10,local:{discover:async()=>({})},
  reportDisplay:code=>log.push(code),call:opts=>{
   calls.push(opts.callMemory);
   return runCall({...opts,connect:()=>new WebSocket(url),
    audioFactory:()=>{const a={start(cb){this.input=cb;},play(){},flush(){},close(){this.closed=true;}};audio.push(a);return a;}});
  }});
 provider=start();
 const press=async(id,overlay)=>{
  const res=await fetch(base+'/overlay/press',{method:'POST',headers:{'X-Faceboard':'1','Content-Type':'application/json'},body:JSON.stringify({id,revision:overlay.revision})});assert.equal(res.status,200);
 };
 const idle=()=>until(async()=>{const o=await client.overlay();return o.buttons.some(b=>b.id==='microphone'&&b.icon==='microphone'&&b.enabled)&&o.buttons.some(b=>b.id==='gemini-fresh-call'&&b.enabled)&&o;});
 const calling=()=>until(async()=>{const o=await client.overlay();return o.buttons.some(b=>b.id==='microphone'&&b.label==='×'&&b.enabled)&&o;});
 const speak=i=>audio[i].input(Buffer.alloc(3200,16));
 const open=async(id,i)=>{await press(id,await idle());await until(()=>audio[i]?.input);};
 const close=async i=>{await press('microphone',await calling());await until(()=>audio[i]?.closed);};
 await open('microphone',0);assert.equal(peers[0].sent.some(m=>m.clientContent),false);
 speak(0);await until(async()=>(await client.overlay()).caption===fact);
 await close(0);
 if(persistent){controller.abort();await provider;assert.ok(fs.existsSync(file));controller=new AbortController();provider=start();}
 await open('microphone',1);
 assert.equal(peers[0].ws.readyState,3);
 if(persistent)assert.notEqual(calls[0],calls[1]);else assert.equal(calls[0],calls[1]);
 const seed=peers[1].sent.find(m=>m.clientContent);assert.equal(seed.clientContent.turnComplete,false);
 assert.equal(peers[1].context.at(-1).assistant,fact);
 assert.deepEqual(peers[1].sent[0].setup.sessionResumption,{});
 const denied=await until(()=>peers[1].sent.find(m=>m.toolResponse));assert.match(denied.toolResponse.functionResponses[0].response.error,/not a new user request/);
 speak(1);await until(async()=>(await client.overlay()).caption===fact);
 speak(1);await until(()=>audio[1].closed);
 assert.ok(log.includes('call-memory-cleared-voice'));if(persistent)assert.ok(!fs.existsSync(file));
 await open('microphone',2);assert.equal(peers[2].sent.some(m=>m.clientContent),false,'voice forget removed prior calls');
 speak(2);await until(async()=>(await client.overlay()).caption===nextFact);
 await close(2);await open('gemini-fresh-call',3);
 assert.ok(log.includes('call-memory-cleared-ui'));if(persistent)assert.ok(!fs.existsSync(file));
 assert.equal(peers[3].sent.some(m=>m.clientContent),false,'new call button must forget old context before connecting');
 assert.ok(log.includes('call-memory-context-selected'));
 assert.equal(log.some(x=>x.includes('のし鶏')||x.includes('フルーツ')),false);
 await close(3);controller.abort();await provider;
 assert.deepEqual(calls[0].snapshot(),[],'provider shutdown clears RAM');
});

