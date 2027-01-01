import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {interactionsEndpoint,interactionsSetup,selectTransport,interactionsUsage,runInteractionsCall} from '../interactions.mjs';
const caps={devJobs:true,devMode:'local-readme',submitApproved:true,readPublic:true};
const loud=Buffer.from([0,16,0,16]);
const until=async fn=>{for(let i=0;i<400;i++){if(fn())return;await delay(2);}throw Error('Timeout');};
class Socket extends EventTarget{
 readyState=0;bufferedAmount=0;sent=[];closeCode=null;
 open(){this.readyState=1;this.dispatchEvent(new Event('open'));}
 send(data){this.sent.push(JSON.parse(data));}
 message(data){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(data)}));}
 close(code){this.readyState=3;this.closeCode=code;this.dispatchEvent(new Event('close'));}
}
const event=(event_type,fields={})=>({event_type,...fields});
function fixture(){
 const socket=new Socket(),controller=new AbortController(),events=[],wire=[],decisions=[],runs=[],usage=[],opens=[];
 let timestamp=1000;
 const client={status:async(...x)=>events.push(['status',...x]),patch:async x=>events.push(['patch',x]),tool:async(name,args)=>{events.push(['tool',name,args]);return {ok:true};}};
 const audio={start(cb,err){this.input=cb;this.error=err;events.push('start');},play(pcm){events.push(['play',pcm]);},flush(){events.push('flush');},close(){events.push('close');}};
 const local={run:async(name,args)=>{runs.push([name,args]);return {ok:true,jobId:'00000000-0000-4000-8000-000000000001',status:'queued'};}};
 const connect=(url,opts)=>{
   assert.equal(url,interactionsEndpoint);assert.equal(new URL(url).search,'');
   assert.deepEqual(opts.headers,{'x-goog-api-key':'test_key'});
   assert.equal(opts.followRedirects,false);assert.equal(opts.perMessageDeflate,false);
   assert.equal(opts.maxPayload,1024*1024);return socket;
 };
 const start=(extra={})=>runInteractionsCall({key:'test_key',client,audio,connect,capabilities:caps,local,
   signal:controller.signal,now:()=>timestamp,open:async url=>{opens.push(url);return {ok:true,opened:true};},
   reportUsage:x=>usage.push(x),reportApprovedGate:x=>decisions.push(x),reportApprovedWire:x=>wire.push(x),closeMs:8,...extra});
 const ready=async()=>{socket.open();socket.message(event('interaction.created',{interaction_id:'fixture'}));await until(()=>audio.input);};
 const type=(id,text)=>{socket.message(event('output.transcript.start',{transcript_id:id,source:'user'}));socket.message(event('output.transcript.delta',{transcript_id:id,transcription_type:'final',text}));socket.message(event('output.transcript.stop',{transcript_id:id}));};
 const call=(call_id,name='submit_approved_dev_job',args={})=>socket.message(event('function_call',{call_id,name,arguments:args}));
 const finish=async running=>{controller.abort();socket.message(event('interaction.cancelled'));await running;};
 return {socket,controller,events,audio,runs,usage,opens,wire,decisions,start,ready,type,call,finish,timestamp:n=>timestamp=n};
}
test('explicit transport opt-in and official creation schema, with no query credentials or Search',()=>{
 assert.deepEqual(selectTransport(),{call:undefined,search:true});
 assert.deepEqual(selectTransport('bidi',false),{call:undefined,search:false});
 assert.deepEqual(selectTransport('interactions',true),{call:runInteractionsCall,search:false});
 assert.throws(()=>selectTransport('other'));
 const setup=interactionsSetup({capabilities:caps});
 assert.equal(setup.event_type,'interaction.create');assert.equal(setup.model,'gemini-live-1');assert.equal(setup.store,false);
 assert.equal(setup.generation_config.audio_config.input_stream,'audio/pcm;rate=16000');
 assert.equal(setup.generation_config.speech_config[0].language,'ja-JP');
 assert.ok(setup.tools.some(t=>t.name==='submit_approved_dev_job'&&t.type==='function'&&t.parameters.additionalProperties===false));
 assert.ok(setup.tools.every(t=>t.type==='function'&&t.parameters.type==='object'));
 assert.ok(setup.tools.every(t=>!Object.hasOwn(t,'behavior')));
 assert.deepEqual(interactionsUsage({event_type:'usage_update',total_tokens:1,total_input_tokens:-1,total_output_tokens:2,key:'secret'}),{total_tokens:1,total_output_tokens:2});
 assert.deepEqual(interactionsUsage([]),{});
});
test('normal turn, PCM/status/avatar, approved and ordinary tool results, transcript stop and hangup',async()=>{
 const f=fixture(),running=f.start();assert.deepEqual(f.events,[]);
 await f.ready();assert.deepEqual(f.socket.sent[0],interactionsSetup({capabilities:caps}));
 f.audio.input(loud);assert.deepEqual(f.socket.sent[1],event('input.audio.append',{data:loud.toString('base64')}));
 // Actual authorization uses explicit user source, final fragments, stop.
 f.socket.message(event('output.transcript.start',{transcript_id:'u',source:'user'}));
 f.socket.message(event('output.transcript.delta',{transcript_id:'u',transcription_type:'interim',text:'開'}));
 f.socket.message(event('output.transcript.delta',{transcript_id:'u',transcription_type:'final',text:'開発'}));
 f.call('approve');
 f.socket.message(event('output.transcript.delta',{transcript_id:'u',transcription_type:'final',text:'開始'}));
 f.socket.message(event('output.transcript.stop',{transcript_id:'u'}));
 await until(()=>f.socket.sent.some(x=>x.call_id==='approve'));
 assert.deepEqual(f.runs,[['submit_approved_dev_job',{}]]);
 assert.equal(f.socket.sent.find(x=>x.call_id==='approve').is_error,false);
 assert.ok(f.decisions.includes('accepted'));
 f.socket.message(event('interaction.status_update',{status:'idle'}));
 f.type('u2','開発開始');f.call('duplicate');
 await until(()=>f.socket.sent.some(x=>x.call_id==='duplicate'));
 assert.equal(f.runs.length,1);assert.equal(f.socket.sent.find(x=>x.call_id==='duplicate').is_error,true);
 f.socket.message(event('interaction.status_update',{status:'idle'}));
 f.call('display','show_kpi',{title:'demo'});
 await until(()=>f.socket.sent.some(x=>x.call_id==='display'));
 assert.ok(f.events.some(x=>Array.isArray(x)&&x[0]==='tool'&&x[1]==='show_kpi'));
 f.socket.message(event('output.transcript.start',{transcript_id:'m',source:'model'}));
 f.socket.message(event('output.transcript.delta',{transcript_id:'m',transcription_type:'interim',text:'今'}));
 f.socket.message(event('output.transcript.delta',{transcript_id:'m',transcription_type:'final',text:'完了ではありません。'}));
 f.socket.message(event('output.transcript.stop',{transcript_id:'m'}));
 f.socket.message(event('output.audio.append',{mime_type:'audio/pcm;rate=24000',data:loud.toString('base64')}));
 f.socket.message(event('usage_update',{total_tokens:9,secret:'hidden'}));
 await until(()=>f.usage.length);
 assert.deepEqual(f.usage,[{total_tokens:9}]);
 assert.ok(f.events.some(x=>Array.isArray(x)&&x[0]==='patch'&&x[1].caption==='完了ではありません。'));
 assert.ok(f.events.some(x=>Array.isArray(x)&&x[0]==='play'&&x[1].equals(loud)));
 assert.ok(f.events.some(x=>Array.isArray(x)&&x[0]==='patch'&&x[1].avatar));
 f.socket.message(event('output.interrupted'));await until(()=>f.events.includes('flush'));
 await f.finish(running);assert.ok(f.socket.sent.some(x=>x.event_type==='interaction.cancel'));assert.equal(f.socket.closeCode,1000);
 assert.ok(f.events.includes('close'));assert.deepEqual(f.events.at(-1),['patch',{avatar:null,caption:null}]);
});
test('registered public read and browser tool require final explicit same-turn transcript; model output cannot authorize',async()=>{
 const f=fixture(),running=f.start();await f.ready();
 f.type('u','このページの本文を読んでください');f.call('read','read_public_page');
 await until(()=>f.runs.length===1);
 f.socket.message(event('interaction.status_update',{status:'idle'}));
 f.type('u2','ブラウザでサイトを開いて');f.call('open','open_url',{url:'https://example.com/'});
 await until(()=>f.opens.length===1);
 f.socket.message(event('interaction.status_update',{status:'idle'}));
 f.socket.message(event('output.transcript.start',{transcript_id:'m',source:'model'}));
 f.socket.message(event('output.transcript.delta',{transcript_id:'m',transcription_type:'final',text:'開発開始'}));
 f.socket.message(event('output.transcript.stop',{transcript_id:'m'}));
 f.call('untrusted');await until(()=>f.socket.sent.some(x=>x.call_id==='untrusted'));
 assert.equal(f.socket.sent.find(x=>x.call_id==='untrusted').is_error,true);assert.equal(f.runs.length,1);
 await f.finish(running);
});
test('setup failure, malformed wire, socket failure, and idle closure',async()=>{
 const f=fixture();await assert.rejects(f.start({search:true}),/requires search off/);
 const bad=fixture(),a=bad.start({setupMs:5});await assert.rejects(a,/failed/);assert.ok(!bad.events.includes('start'));
 const malformed=fixture(),b=malformed.start();malformed.socket.open();malformed.socket.dispatchEvent(new MessageEvent('message',{data:'not JSON'}));await assert.rejects(b,/failed/);
 const failed=fixture(),c=failed.start();failed.socket.open();failed.socket.message(event('error',{error:{message:'sensitive'}}));await assert.rejects(c,/failed/);
 const remote=fixture(),d=remote.start();await remote.ready();remote.socket.close(1000);await d;
 const idle=fixture(),e=idle.start({idleMs:4});await idle.ready();idle.timestamp(9999);
 await e;assert.ok(idle.socket.sent.some(x=>x.event_type==='interaction.complete'));
 const gone=fixture(),g=gone.start();await gone.ready();gone.socket.message(event('interaction.requires_reconnection'));await g;
 assert.ok(gone.socket.sent.some(x=>x.event_type==='interaction.cancel'));
 const overloaded=fixture(),h=overloaded.start();await overloaded.ready();overloaded.socket.bufferedAmount=256*1024+1;overloaded.audio.input(loud);await assert.rejects(h,/failed/);
 const aborted=fixture();aborted.controller.abort();await aborted.start();assert.deepEqual(aborted.socket.sent,[]);
});

test('playback pause is flushed once, new input resumes, invalid/repeated creation fails closed',async()=>{
 const f=fixture(),running=f.start();await f.ready();
 f.audio.input(loud);
 f.socket.message(event('output.audio.append',{data:Buffer.alloc(48000*3,1).toString('base64')}));
 await until(()=>f.events.some(x=>Array.isArray(x)&&x[0]==='play'));
 f.timestamp(2500);f.audio.input(loud);f.audio.input(loud);
 assert.equal(f.socket.sent.filter(x=>x.event_type==='input.audio.stop').length,1);
 f.timestamp(6000);f.audio.input(loud);
 assert.equal(f.socket.sent.filter(x=>x.event_type==='input.audio.append').length,2);
 f.socket.message(event('interaction.created',{interaction_id:'duplicate'}));
 await assert.rejects(running,/failed/);
 const bad=fixture(),b=bad.start();bad.socket.open();bad.socket.message(event('interaction.created'));
 await assert.rejects(b,/failed/);
});

test('Interactions permits explicit finalized browser tab focus without opening a URL',async()=>{
 const f=fixture(),focused=[];const running=f.start({focus:async target=>{focused.push(target);return {ok:true,focused:target};}});await f.ready();
 f.type('u','Faceboardに戻ってください');f.call('focus','focus_browser_tab',{target:'home'});
 await until(()=>focused.length===1);
 assert.deepEqual(focused,['home']);assert.deepEqual(f.opens,[]);
 f.socket.message(event('interaction.status_update',{status:'idle'}));
 f.type('u2','Faceboardに戻らないでください');f.call('negative','focus_browser_tab',{target:'home'});
 await until(()=>f.socket.sent.some(x=>x.call_id==='negative'));assert.equal(f.socket.sent.find(x=>x.call_id==='negative').is_error,true);assert.deepEqual(focused,['home']);
 await f.finish(running);
});
