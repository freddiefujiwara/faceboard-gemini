// Real local Faceboard HTTP API and loopback WebSocket transport. Synthetic
// PCM, transcripts and approval only; never connect a real Google endpoint.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {mkdtemp,mkdir,writeFile,chmod,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {WebSocket,WebSocketServer} from 'ws';
import {displayClient,runProvider} from '../live.mjs';
import {runInteractionsCall} from '../interactions.mjs';

const {createFaceboard}=await import(pathToFileURL(process.env.FACEBOARD_INTEGRATION_SOURCE).href);
const until=async fn=>{
 for(let i=0;i<400;i++){const value=await fn();if(value)return value;await delay(10);}
 throw Error('Integration fixture timed out');
};
const jobId='12345678-1234-4123-8123-123456789abc';
const key='SYNTHETIC_INTERACTIONS_KEY';
const phrase='承認済みの開発を始めてください';

test('actual Faceboard API + loopback Live Interactions: PCM, display, final approved start, one fixed helper, stop', {timeout:20000}, async t=>{
 const home=await mkdtemp(path.join(tmpdir(),'faceboard-interactions-home-'));
 const keys=['HOME','GEMINI_API_KEY','GH_TOKEN','SSH_AUTH_SOCK'];
 const original=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 const controller=new AbortController();
 let provider,app,wss,peer,recording,played,closed=false,connected=0,handshake;
 const sent=[],gate=[],wire=[];
 t.after(async()=>{
  controller.abort();
  for(const client of wss?.clients??[])client.terminate();
  if(provider)await provider.catch(()=>{});
  if(wss)await new Promise(resolve=>wss.close(resolve));
  if(app)await app.close();
  for(const k of keys){if(original[k]===undefined)delete process.env[k];else process.env[k]=original[k];}
  await rm(home,{recursive:true,force:true});
 });
 const localDir=path.join(home,'.local'),bin=path.join(localDir,'bin');
 await mkdir(localDir,{mode:0o700});await mkdir(bin,{mode:0o700});
 const helper=path.join(bin,'faceboard-dev-local-job-v2'),marker=path.join(localDir,'fixture-submitted');
 await writeFile(helper,`#!/usr/bin/env node
import {appendFileSync} from 'node:fs';
import path from 'node:path';
if(process.env.GEMINI_API_KEY||process.env.GH_TOKEN||process.env.SSH_AUTH_SOCK)process.exit(9);
if(process.argv.length!==3)process.exit(8);
if(process.argv[2]==='discover'){
 console.log(JSON.stringify({ok:true,devJobs:true,mode:'local-readme',submitApproved:true}));process.exit(0);
}
if(process.argv[2]!=='submit-approved')process.exit(7);
let input='';for await(const chunk of process.stdin)input+=chunk;
if(input!=='')process.exit(6);
appendFileSync(path.join(process.env.HOME,'.local','fixture-submitted'),'accepted\\n',{mode:0o600});
console.log(JSON.stringify({ok:true,jobId:${JSON.stringify(jobId)},status:'queued',summary:'Fixture accepted.',prUrl:null}));
`);await chmod(helper,0o700);
 Object.assign(process.env,{HOME:home,GEMINI_API_KEY:'DO_NOT_PASS_FIXTURE_KEY',GH_TOKEN:'DO_NOT_PASS_FIXTURE_TOKEN',SSH_AUTH_SOCK:'DO_NOT_PASS_FIXTURE_SOCKET'});
 const count=async()=>{try{return (await readFile(marker,'utf8')).trim().split('\n').filter(Boolean).length;}catch(e){if(e.code==='ENOENT')return 0;throw e;}};
 app=createFaceboard();app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
 const client=displayClient({port:app.server.address().port}),base='http://127.0.0.1:'+app.server.address().port;
 wss=new WebSocketServer({host:'127.0.0.1',port:0,maxPayload:1024*1024,perMessageDeflate:false});await once(wss,'listening');
 const loopback='ws://127.0.0.1:'+wss.address().port+'/v1beta/interactions/live';
 wss.on('connection',(socket,request)=>{
  peer=socket;handshake=request;
  socket.on('message',raw=>{
   const value=JSON.parse(raw.toString('utf8'));sent.push(value);
   if(value.event_type==='interaction.complete')socket.send(JSON.stringify({event_type:'interaction.completed'}));
   if(value.event_type==='interaction.cancel')socket.send(JSON.stringify({event_type:'interaction.cancelled'}));
  });
 });
 const connect=(url,options)=>{
  assert.equal(url,'wss://generativelanguage.googleapis.com/v1beta/interactions/live');
  assert.equal(options.headers['x-goog-api-key'],key);
  connected++;
  return new WebSocket(loopback,options); // only this loopback address is contacted
 };
 provider=runProvider({key,client,signal:controller.signal,retryMs:20,search:false,
  reportApprovedGate:code=>gate.push(code),reportApprovedWire:code=>wire.push(code),
  call:opts=>runInteractionsCall({...opts,connect,audio:{
   start(cb){recording=cb;},play(pcm){played=Buffer.from(pcm);},flush(){},close(){closed=true;}
  }})});
 const press=async overlay=>{
  const response=await fetch(base+'/overlay/press',{method:'POST',headers:{'X-Faceboard':'1','Content-Type':'application/json'},
   body:JSON.stringify({id:'microphone',revision:overlay.revision})});
  assert.equal(response.status,200);
 };
 const idle=await until(async()=>{const overlay=await client.overlay();return overlay.buttons.some(b=>b.icon==='microphone'&&b.enabled)&&overlay;});
 assert.equal(connected,0);assert.equal(await count(),0);await press(idle);
 const create=await until(()=>sent.find(x=>x.event_type==='interaction.create'));
 assert.equal(connected,1);assert.equal(handshake.headers['x-goog-api-key'],key);
 assert.equal(handshake.url,'/v1beta/interactions/live');
 assert.equal(create.model,'gemini-live-1');assert.equal(create.store,false);
 assert.equal(create.generation_config.audio_config.input_stream,'audio/pcm;rate=16000');
 assert.equal(create.generation_config.audio_config.vad_mode,'auto');
 const approved=create.tools.find(x=>x.name==='submit_approved_dev_job');
 assert.equal(approved.type,'function');assert.deepEqual(approved.parameters.properties,{});
 assert.ok(!create.tools.some(x=>x.name==='submit_dev_job'||x.type==='google_search'));
 assert.ok(!JSON.stringify(create).includes(key));assert.equal(recording,undefined);
 const send=value=>peer.send(JSON.stringify(value));
 send({event_type:'interaction.created',interaction_id:'fixture_interaction'});
 await until(()=>recording);
 const pcm=Buffer.alloc(3200,16);recording(pcm);
 const append=await until(()=>sent.find(x=>x.event_type==='input.audio.append'));
 assert.equal(append.data,pcm.toString('base64'));

 send({event_type:'output.audio.start',stream_id:'fixture_audio',mime_type:'audio/pcm;rate=24000'});
 send({event_type:'output.audio.append',stream_id:'fixture_audio',data:'ABAAEA==',mime_type:'audio/pcm;rate=24000'});
 send({event_type:'output.audio.stop',stream_id:'fixture_audio'});
 send({event_type:'output.transcript.start',transcript_id:'model-caption',source:'model'});
 send({event_type:'output.transcript.delta',transcript_id:'model-caption',transcription_type:'final',text:'テストの表示です。'});
 send({event_type:'output.transcript.stop',transcript_id:'model-caption'});
 await until(()=>played);assert.deepEqual(played,Buffer.from('ABAAEA==','base64'));
 await until(async()=>(await client.overlay()).caption==='テストの表示です。');

 send({event_type:'function_call',call_id:'display',name:'show_kpi',arguments:{title:'Test',primary:{label:'Now',value:10},secondary:[{label:'Next',value:20}]}});
 const display=await until(()=>sent.find(x=>x.event_type==='function_result'&&x.call_id==='display'));
 assert.equal(display.name,'show_kpi');assert.equal(display.is_error,false);assert.equal(display.result.ok,true);
 const snapshot=await (await fetch(base+'/state')).json();
 assert.equal(snapshot.screen.layout,'content');assert.ok(snapshot.screen.board);

 send({event_type:'interaction.status_update',status:'idle'});
 send({event_type:'output.transcript.start',transcript_id:'user-approved',source:'user'});
 send({event_type:'output.transcript.delta',transcript_id:'user-approved',transcription_type:'interim',text:'承認済みの'});
 send({event_type:'output.transcript.delta',transcript_id:'user-approved',transcription_type:'final',text:phrase});
 send({event_type:'output.transcript.stop',transcript_id:'user-approved'});
 send({event_type:'function_call',call_id:'approved',name:'submit_approved_dev_job',arguments:{}});
 const job=await until(()=>sent.find(x=>x.event_type==='function_result'&&x.call_id==='approved'));
 assert.equal(job.name,'submit_approved_dev_job');assert.equal(job.is_error,false);
 assert.equal(job.result.jobId,jobId);assert.equal(job.result.status,'queued');assert.equal(job.result.prUrl,null);
 assert.equal(await count(),1);

 // A second call to the same approved start in this live session cannot
 // repeat the fixed local action, even after another explicit transcript.
 send({event_type:'interaction.status_update',status:'idle'});
 send({event_type:'output.transcript.start',transcript_id:'user-repeat',source:'user'});
 send({event_type:'output.transcript.delta',transcript_id:'user-repeat',transcription_type:'final',text:phrase});
 send({event_type:'output.transcript.stop',transcript_id:'user-repeat'});
 send({event_type:'function_call',call_id:'repeat',name:'submit_approved_dev_job',arguments:{}});
 const repeat=await until(()=>sent.find(x=>x.event_type==='function_result'&&x.call_id==='repeat'));
 assert.equal(repeat.is_error,true);
 assert.equal(await count(),1);
 assert.ok(!JSON.stringify([...gate,...wire]).includes(phrase));

 send({event_type:'interaction.status_update',status:'idle'});
 const calling=await until(async()=>{const overlay=await client.overlay();return overlay.buttons.some(b=>b.label==='×'&&b.enabled)&&overlay;});
 await press(calling);await until(()=>closed&&peer.readyState===WebSocket.CLOSED);
 assert.ok(sent.some(m=>['interaction.complete','interaction.cancel'].includes(m.event_type)));
 await until(async()=>(await client.overlay()).buttons.some(b=>b.icon==='microphone'&&b.enabled));
 assert.equal(connected,1);assert.equal(await count(),1);
 controller.abort();await provider;
});
