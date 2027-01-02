import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {WebSocketServer} from 'ws';
import {displayClient,runCall,runProvider} from '../live.mjs';
import {playback16k} from '../barge-in.mjs';
const {createFaceboard}=await import(pathToFileURL(process.env.FACEBOARD_INTEGRATION_SOURCE).href);
const until=async fn=>{for(let i=0;i<500;i++){const v=await fn();if(v)return v;await delay(10);}throw Error('timeout');};
const pcm=(n,fn)=>{const b=Buffer.alloc(n*2);for(let i=0;i<n;i++)b.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(fn(i)))),2*i);return b;};
const output=pcm(24000,i=>750*Math.sin(2*Math.PI*173*i/24000)+220*Math.sin(2*Math.PI*359*i/24000)),reference=playback16k(output);
const part=buffer=>({inlineData:{mimeType:'audio/pcm;rate=24000',data:buffer.toString('base64')}});

test('actual Faceboard HTTP + Bidi loopback: physical barge-in sends new speech once and never replays interrupted audio',{timeout:10000},async t=>{
 const controller=new AbortController(),logs=[],played=[];
 let provider,audio,clock=10000,flushes=0,queries=0,connections=0,staleToolDenied=false;
 const app=createFaceboard();app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
 const port=app.server.address().port,client=displayClient({port}),base='http://127.0.0.1:'+port;
 const wss=new WebSocketServer({host:'127.0.0.1',port:0});await once(wss,'listening');
 const url='ws://127.0.0.1:'+wss.address().port;
 t.after(async()=>{controller.abort();for(const ws of wss.clients)ws.terminate();if(provider)await provider.catch(()=>{});await new Promise(resolve=>wss.close(resolve));await app.close();});
 wss.on('connection',ws=>{
  connections++;
  const send=m=>ws.send(JSON.stringify(m));
  ws.on('message',raw=>{
   const m=JSON.parse(raw.toString());
   if(m.setup)send({setupComplete:{}});
   else if(m.realtimeInput?.audio){
    queries++;
    if(queries===1)send({serverContent:{inputTranscription:{text:'長い説明をお願いします',finished:true},outputTranscription:{text:'古い説明です。'},modelTurn:{parts:[part(output)]}}});
    if(queries===2){
     assert.ok(Buffer.from(m.realtimeInput.audio.data,'base64').length>=12*640);
     send({serverContent:{outputTranscription:{text:'古い残り。'},modelTurn:{parts:[part(output)]}}});
     send({toolCall:{functionCalls:[{id:'stale-board',name:'show_kpi',args:{title:'not authorized'}}]}});
     send({voiceActivity:{type:'ACTIVITY_START',audioOffset:'1s'}});
     send({serverContent:{inputTranscription:{text:'短く答えてください',finished:true}}});
     send({serverContent:{interrupted:true}});send({serverContent:{turnComplete:true}});
     send({serverContent:{outputTranscription:{text:'短く答えます。'},modelTurn:{parts:[part(pcm(960,i=>1200*Math.sin(i/6)))]},turnComplete:true}});
    }
   }else if(m.toolResponse){
    staleToolDenied=m.toolResponse.functionResponses.some(x=>x.id==='stale-board'&&x.response.error);
   }
  });
 });
 provider=runProvider({key:'fixture',client,signal:controller.signal,bargeIn:true,retryMs:10,local:{discover:async()=>({})},reportDisplay:code=>logs.push(code),
  call:opts=>runCall({...opts,now:()=>clock,connect:()=>new WebSocket(url),audioFactory:()=>audio={
   start(cb){this.input=cb;},play(data){played.push(data.length);},flush(){flushes++;},close(){this.closed=true;}
  }})});
 const overlay=()=>client.overlay();
 const press=async o=>{const r=await fetch(base+'/overlay/press',{method:'POST',headers:{'X-Faceboard':'1','Content-Type':'application/json'},body:JSON.stringify({id:'microphone',revision:o.revision})});assert.equal(r.status,200);};
 const idle=await until(async()=>{const o=await overlay();return o.buttons.some(b=>b.icon==='microphone'&&b.enabled)&&o;});
 await press(idle);await until(()=>audio?.input);
 audio.input(Buffer.alloc(3200,16));
 await until(async()=>(await overlay()).caption==='古い説明です。');
 for(let k=0;k<6;k++){
  clock=10080+80+(k+1)*20;audio.input(pcm(320,i=>reference[k*320+i]*1.4));
 }
 assert.equal(queries,1);assert.equal(flushes,0);
 for(let k=6;k<30&&!logs.includes('barge-in-local-detected');k++){
  clock=10080+80+(k+1)*20;const amp=[5200,7300,6000,7700,6500,8000][k%6];
  audio.input(pcm(320,i=>amp*(Math.sin(2*Math.PI*(220+k*5)*(k*320+i)/16000)+.27*Math.sin(2*Math.PI*510*(k*320+i)/16000))+.35*reference[k*320+i]));
 }
 await until(async()=>(await overlay()).caption==='短く答えます。');
 await until(()=>staleToolDenied);
 assert.equal(connections,1);assert.equal(queries,2);assert.equal(flushes,1);
 assert.deepEqual(played,[output.length,1920]);assert.ok(logs.includes('barge-in-old-turn-ended'));
 const calling=await until(async()=>{const o=await overlay();return o.buttons.some(b=>b.label==='×'&&b.enabled)&&o;});
 await press(calling);await until(()=>audio.closed);
 controller.abort();await provider;
});


test('actual Faceboard HTTP + loopback: no interruption acknowledgement reconnects within same microphone call in half-duplex',{timeout:10000},async t=>{
 const controller=new AbortController(),logs=[],played=[];
 let provider,audio,clock=10000,connections=0,queries=0,seeded=false;
 const app=createFaceboard();app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
 const port=app.server.address().port,client=displayClient({port}),base='http://127.0.0.1:'+port;
 const wss=new WebSocketServer({host:'127.0.0.1',port:0});await once(wss,'listening');
 const url='ws://127.0.0.1:'+wss.address().port;
 t.after(async()=>{controller.abort();for(const ws of wss.clients)ws.terminate();if(provider)await provider.catch(()=>{});await new Promise(resolve=>wss.close(resolve));await app.close();});
 wss.on('connection',ws=>{
  const n=++connections,send=m=>ws.send(JSON.stringify(m));
  ws.on('message',raw=>{
   const m=JSON.parse(raw.toString());
   if(m.setup)send({setupComplete:{}});
   else if(n===2&&m.clientContent){seeded=m.clientContent.turnComplete===false&&m.clientContent.turns[0].parts[0].text.includes('長い説明');}
   else if(m.realtimeInput?.audio){
    queries++;
    if(n===1&&queries===1)send({serverContent:{inputTranscription:{text:'長い説明をお願いします',finished:true},outputTranscription:{text:'古い説明です。'},modelTurn:{parts:[part(output)]}}});
    if(n===2)send({serverContent:{inputTranscription:{text:'続けてください',finished:true},outputTranscription:{text:'続きです。'},turnComplete:true}});
   }
  });
 });
 provider=runProvider({key:'fixture',client,signal:controller.signal,bargeIn:true,retryMs:10,local:{discover:async()=>({})},reportDisplay:code=>logs.push(code),
  call:opts=>runCall({...opts,bargeBoundaryMs:80,now:()=>clock,connect:()=>new WebSocket(url),audioFactory:()=>audio={
   start(cb){this.input=cb;},play(data){played.push(data.length);},flush(){},close(){this.closed=true;}
  }})});
 const overlay=()=>client.overlay();
 const press=async o=>{const r=await fetch(base+'/overlay/press',{method:'POST',headers:{'X-Faceboard':'1','Content-Type':'application/json'},body:JSON.stringify({id:'microphone',revision:o.revision})});assert.equal(r.status,200);};
 await press(await until(async()=>{const o=await overlay();return o.buttons.some(b=>b.icon==='microphone'&&b.enabled)&&o;}));await until(()=>audio?.input);
 audio.input(Buffer.alloc(3200,16));await until(async()=>(await overlay()).caption==='古い説明です。');
 for(let k=0;k<30&&!logs.includes('barge-in-local-detected');k++){
  clock=10080+80+(k+1)*20;const amp=[5200,7300,6000,7700,6500,8000][k%6];
  audio.input(pcm(320,i=>amp*(Math.sin(2*Math.PI*(220+k*5)*(k*320+i)/16000)+.27*Math.sin(2*Math.PI*510*(k*320+i)/16000))+.35*reference[k*320+i]));
 }
 await until(()=>seeded&&connections===2&&audio?.input&&!audio.closed);
 assert.equal(queries,2,'old speech not replayed');
 assert.ok(logs.includes('barge-in-fallback-half-duplex'));
 assert.equal(logs.filter(x=>x==='barge-in-physical-enabled').length,1);
 audio.input(Buffer.alloc(3200,16));
 await until(async()=>(await overlay()).caption==='続きです。');
 assert.equal(queries,3);
 const calling=await until(async()=>{const o=await overlay();return o.buttons.some(b=>b.label==='×'&&b.enabled)&&o;});
 await press(calling);await until(()=>audio.closed);
 controller.abort();await provider;
});
