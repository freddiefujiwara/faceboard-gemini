import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {WebSocketServer} from 'ws';
import {displayClient,runCall,runProvider,createRecentCallMemory} from '../live.mjs';
const {createFaceboard}=await import(pathToFileURL(process.env.FACEBOARD_INTEGRATION_SOURCE).href);
const until=async fn=>{for(let i=0;i<500;i++){const x=await fn();if(x)return x;await delay(10);}throw Error('timeout');};

test('actual Faceboard settings: off suppresses carryover and recording, on restores unexpired history with mic only',{timeout:20000},async t=>{
 const app=createFaceboard();app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
 const port=app.server.address().port,base='http://127.0.0.1:'+port,client=displayClient({port});
 if(!(await client.conversationMemory()).supported){t.skip('requires the matching local Faceboard settings candidate');return;}
 const controller=new AbortController(),peers=[],audios=[];
 const wss=new WebSocketServer({host:'127.0.0.1',port:0});await once(wss,'listening');
 const url='ws://127.0.0.1:'+wss.address().port;
 const memory=createRecentCallMemory();
 let provider;
 t.after(async()=>{controller.abort();for(const ws of wss.clients)ws.terminate();if(provider)await provider.catch(()=>{});await new Promise(resolve=>wss.close(resolve));});
 wss.on('connection',ws=>{
  const index=peers.length,peer={sent:[],context:null};peers.push(peer);
  const send=m=>ws.send(JSON.stringify(m));
  ws.on('message',raw=>{
   const m=JSON.parse(raw.toString());peer.sent.push(m);
   if(m.setup)send({setupComplete:{}});
   else if(m.clientContent){peer.context=JSON.parse(m.clientContent.turns[0].parts[0].text.split('Historical conversation (JSON): ')[1]);}
   else if(m.realtimeInput?.audio){
    const user=['のし鶏を作ります','別の話です','前の料理は','前の会話を忘れてください'][index];
    const answer=['弱火で7分','この話は保持しない','弱火で7分',''][index];
    send({serverContent:{inputTranscription:{text:user,finished:true},outputTranscription:{text:answer},turnComplete:true}});
   }
  });
 });
 provider=runProvider({key:'fixture',client,signal:controller.signal,rememberCalls:true,callMemory:memory,retryMs:10,local:{discover:async()=>({})},
  call:opts=>runCall({...opts,connect:()=>new WebSocket(url),audioFactory:()=>{const audio={start(cb){this.input=cb;},play(){},flush(){},close(){this.closed=true;}};audios.push(audio);return audio;}})});
 const post=async(route,body)=>{const r=await fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json','X-Faceboard':'1'},body:JSON.stringify(body)});assert.equal(r.status,200);return r.json();};
 const idle=()=>until(async()=>{const o=await client.overlay();return o.buttons.some(b=>b.id==='microphone'&&b.icon==='microphone'&&b.enabled)&&o;});
 const calling=()=>until(async()=>{const o=await client.overlay();return o.buttons.some(b=>b.id==='microphone'&&b.label==='×'&&b.enabled)&&o;});
 const open=async i=>{const o=await idle();assert.ok(!o.buttons.some(b=>b.id==='gemini-fresh-call'));await post('/overlay/press',{id:'microphone',revision:o.revision});await until(()=>audios[i]?.input);};
 const close=async i=>{const o=await calling();await post('/overlay/press',{id:'microphone',revision:o.revision});await until(()=>audios[i].closed);};
 const speak=i=>audios[i].input(Buffer.alloc(3200,16));
 await open(0);speak(0);await until(async()=>(await client.overlay()).caption==='弱火で7分');await close(0);
 await idle();await post('/settings',{action:'conversationMemory',enabled:false});await open(1);
 assert.equal(peers[1].context,null);speak(1);await until(async()=>(await client.overlay()).caption==='この話は保持しない');await close(1);
 assert.deepEqual(memory.snapshot(),[],"OFF does not expose retained history");
 await idle();await post('/settings',{action:'conversationMemory',enabled:true});await open(2);
 assert.equal(peers[2].context.at(-1).assistant,'弱火で7分');assert.ok(!JSON.stringify(peers[2].context).includes('この話は保持しない'));
 speak(2);await until(async()=>(await client.overlay()).caption==='弱火で7分');await close(2);
 await idle();await post('/settings',{action:'conversationMemory',enabled:false});await open(3);
 speak(3);await until(()=>audios[3].closed);assert.deepEqual(memory.snapshot(),[],'explicit voice forget still works with carryover off');
 controller.abort();await provider;
});
