// Real local Faceboard HTTP entry point and loopback WebSockets. The provider
// mock keeps previous conversation state by opaque checkpoint, never replayed
// by the client; no external Gemini API, microphone or billing is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {WebSocketServer} from 'ws';
import {displayClient,runCall,runProvider} from '../live.mjs';
const {createFaceboard}=await import(pathToFileURL(process.env.FACEBOARD_INTEGRATION_SOURCE).href);
const until=async fn=>{for(let i=0;i<300;i++){const value=await fn();if(value)return value;await delay(10);}throw Error('Integration fixture timed out');};

test('actual Faceboard API + Bidi loopback resumes the immediately previous spoken turn with one microphone press',{timeout:10000},async t=>{
 const control=new AbortController(),peers=[],audio=[],log=[],checkpoints=new Map();
 const app=createFaceboard();app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
 const port=app.server.address().port,client=displayClient({port}),base='http://127.0.0.1:'+port;
 const wss=new WebSocketServer({host:'127.0.0.1',port:0,maxPayload:1024*1024});await once(wss,'listening');
 const url='ws://127.0.0.1:'+wss.address().port,context='のし鶏、弱火で7分。';
 let provider,active=0,peak=0,restored=null,secondInput=0;
 t.after(async()=>{control.abort();for(const peer of wss.clients)peer.terminate();if(provider)await provider.catch(()=>{});await new Promise(resolve=>wss.close(resolve));await app.close();});
 wss.on('connection',ws=>{
  active++;peak=Math.max(peak,active);ws.once('close',()=>active--);
  const index=peers.length,peer={ws,sent:[]};peers.push(peer);
  const send=value=>ws.send(JSON.stringify(value));
  ws.on('message',raw=>{
   const value=JSON.parse(raw.toString());peer.sent.push(value);
   if(value.setup){
    if(index===1)restored=checkpoints.get(value.setup.sessionResumption.handle);
    send({setupComplete:{}});
   }else if(value.realtimeInput?.audio){
    if(index===0){
     send({serverContent:{inputTranscription:{text:'のし鶏を作っていて次は弱火で7分'},outputTranscription:{text:'覚えました。'},turnComplete:true}});
     checkpoints.set('opaque-checkpoint',context);
     send({sessionResumptionUpdate:{resumable:true,newHandle:'opaque-checkpoint'}});
    }else{
     secondInput++;
     send({serverContent:{outputTranscription:{text:restored??'覚えていません。'},turnComplete:true}});
    }
   }
  });
 });
 provider=runProvider({key:'synthetic',client,signal:control.signal,retryMs:10,local:{discover:async()=>({})},connectionMs:600,
  reportDisplay:code=>log.push(code),call:opts=>runCall({...opts,maxMs:6000,
   connect:()=>new WebSocket(url),
   audioFactory:()=>{const a={start(cb){this.input=cb;},play(){},flush(){},close(){this.closed=true;}};audio.push(a);return a;}
  })});
 const press=async overlay=>{
  const res=await fetch(base+'/overlay/press',{method:'POST',headers:{'X-Faceboard':'1','Content-Type':'application/json'},body:JSON.stringify({id:'microphone',revision:overlay.revision})});assert.equal(res.status,200);
 };
 const idle=await until(async()=>{const o=await client.overlay();return o.buttons.some(b=>b.icon==='microphone'&&b.enabled)&&o;});
 assert.equal(peers.length,0);await press(idle);await until(()=>audio[0]?.input);
 audio[0].input(Buffer.alloc(3200,16));
 await until(async()=>(await client.overlay()).caption==='覚えました。');
 await until(()=>audio[1]?.input);
 assert.equal(audio[0].closed,true);assert.equal(peak,1,'old transport closed before new connection opened');
 assert.equal(peers[1].sent.length,1,'no prior speech or tools replayed');
 assert.equal(restored,context);
 audio[1].input(Buffer.alloc(1600,16));
 await until(async()=>(await client.overlay()).caption===context);
 assert.equal(secondInput,1);assert.ok(log.includes('session-connection-limit'));assert.ok(log.includes('session-resumed'));
 assert.ok(!log.some(code=>code.includes('opaque-checkpoint')||code.includes('のし鶏')));
 const calling=await until(async()=>{const o=await client.overlay();return o.buttons.some(b=>b.label==='×'&&b.enabled)&&o;});
 await press(calling);await until(()=>audio[1].closed);
 await until(async()=>(await client.overlay()).buttons.some(b=>b.icon==='microphone'&&b.enabled));
 assert.equal(peers.length,2,'close button ends logical call and cannot start another connection');
 control.abort();await provider;
});
