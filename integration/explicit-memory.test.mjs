import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {WebSocketServer} from 'ws';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createCallMemoryStore} from '../call-memory-store.mjs';
import {displayClient,runCall,runProvider,createRecentCallMemory} from '../live.mjs';
const {createFaceboard}=await import(pathToFileURL(process.env.FACEBOARD_INTEGRATION_SOURCE).href);
const until=async fn=>{for(let i=0;i<500;i++){const x=await fn();if(x)return x;await delay(10);}throw Error('timeout');};


test('Faceboard mic explicit remember: user fact survives separate provider restart and recent expiry, OFF suppresses and voice clear deletes',{timeout:20000},async t=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'faceboard-explicit-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const app=createFaceboard();app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
 const port=app.server.address().port,base='http://127.0.0.1:'+port,client=displayClient({port});
 if(!(await client.conversationMemory()).supported){t.skip('requires matching settings core');return;}
 let controller=new AbortController(),fakeTime=10000,provider;
 const peers=[],audios=[],logs=[];
 const wss=new WebSocketServer({host:'127.0.0.1',port:0});await once(wss,'listening');
 const url='ws://127.0.0.1:'+wss.address().port;
 t.after(async()=>{controller.abort();for(const ws of wss.clients)ws.terminate();if(provider)await provider.catch(()=>{});await new Promise(resolve=>wss.close(resolve));});
 wss.on('connection',ws=>{
  const index=peers.length,peer={seed:null};peers.push(peer);const send=m=>ws.send(JSON.stringify(m));
  ws.on('message',raw=>{
   const m=JSON.parse(raw.toString());
   if(m.setup)send({setupComplete:{}});
   else if(m.clientContent){peer.seed=m.clientContent.turns[0].parts[0].text;send({toolCall:{functionCalls:[{id:'old-action',name:'show_kpi',args:{title:'must not replay'}}]}});}
   else if(m.toolResponse)peer.denied=m.toolResponse.functionResponses.some(r=>r.response.error);
   else if(m.realtimeInput?.audio){
    const user=['のし鶏を作ったことを覚えてください','昔作ったものは？','果物を覚えてください','前の会話を忘れてください'][index];
    const answer=['覚えました','のし鶏','覚えました',''][index];
    send({serverContent:{inputTranscription:index===0?{text:user}:{text:user,finished:true},outputTranscription:{text:answer},turnComplete:true}});
   }
  });
 });
 const start=()=>runProvider({key:'fixture',client,signal:controller.signal,rememberCalls:true,
  callMemory:createRecentCallMemory({store:createCallMemoryStore(directory),explicitStore:createCallMemoryStore(directory,{kind:'facts'}),now:()=>fakeTime}),
  retryMs:10,local:{discover:async()=>({})},reportDisplay:code=>logs.push(code),
  call:opts=>runCall({...opts,connect:()=>new WebSocket(url),audioFactory:()=>{const audio={start(cb){this.input=cb;},play(){},flush(){},close(){this.closed=true;}};audios.push(audio);return audio;}})});
 provider=start();
 const post=async(route,body)=>{const r=await fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json','X-Faceboard':'1'},body:JSON.stringify(body)});assert.equal(r.status,200);return r.json();};
 const idle=()=>until(async()=>{const o=await client.overlay();return o.buttons.some(b=>b.id==='microphone'&&b.icon==='microphone'&&b.enabled)&&o;});
 const calling=()=>until(async()=>{const o=await client.overlay();return o.buttons.some(b=>b.id==='microphone'&&b.label==='×'&&b.enabled)&&o;});
 const open=async i=>{const o=await idle();await post('/overlay/press',{id:'microphone',revision:o.revision});await until(()=>audios[i]?.input);};
 const close=async i=>{const o=await calling();await post('/overlay/press',{id:'microphone',revision:o.revision});await until(()=>audios[i].closed);};
 const speak=i=>audios[i].input(Buffer.alloc(3200,16));
 await open(0);speak(0);await until(()=>logs.includes('call-memory-explicit-saved'));await close(0);
 controller.abort();await provider;fakeTime+=3*24*60*60*1000;controller=new AbortController();provider=start();
 await open(1);assert.match(peers[1].seed,/のし鶏を作った/);assert.match(peers[1].seed,/Historical conversation \(JSON\): \[\]/);assert.ok(peers[1].denied);
 speak(1);await until(async()=>(await client.overlay()).caption==='のし鶏');await close(1);
 await idle();await post('/settings',{action:'conversationMemory',enabled:false});await open(2);assert.equal(peers[2].seed,null);
 speak(2);await until(async()=>(await client.overlay()).caption==='長期記憶には保存しませんでした。');await close(2);
 assert.equal(JSON.parse(fs.readFileSync(path.join(directory,'facts.json'),'utf8')).entries.length,1);
 await open(3);speak(3);await until(()=>audios[3].closed);assert.ok(!fs.existsSync(path.join(directory,'facts.json')));
 controller.abort();await provider;
});
