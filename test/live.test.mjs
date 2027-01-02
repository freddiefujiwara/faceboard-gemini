import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {setupMessage,socketURL,audioMessage,caption,audible,toolResponse,media,displayClient,runCall,runProvider,createPressWaiter} from '../live.mjs';
const tick=()=>delay(1);
const until=async predicate=>{for(let i=0;i<500;i++){if(predicate())return;await tick();}throw Error('Timeout');};
const loud=Buffer.from([0,16,0,16]);
class Socket extends EventTarget{
  readyState=0;bufferedAmount=0;sent=[];closeCode=null;
  open(){this.readyState=1;this.dispatchEvent(new Event('open'));}
  send(data){this.sent.push(JSON.parse(data));}
  message(data,binary=false){this.dispatchEvent(new MessageEvent('message',{data:binary?new Blob([JSON.stringify(data)]):JSON.stringify(data)}));}
  close(code){this.readyState=3;this.closeCode=code;this.dispatchEvent(new Event('close'));}
}
function fixture(){
  const socket=new Socket(),events=[],controller=new AbortController(),audio={
    start(cb,error){this.input=cb;this.error=error;events.push('audio-start');},
    play(pcm){events.push(['play',pcm]);},
    flush(){events.push('flush');},
    close(){events.push('audio-close');}
  };
  const client={status:async(...x)=>events.push(['status',...x]),patch:async x=>events.push(['patch',x]),tool:async(name,args)=>{events.push(['tool',name,args]);return {ok:true};}};
  return {socket,events,controller,audio,client,start(extra={}){return runCall({key:'test_key',client,audio,connect:url=>{assert.equal(url,socketURL('test_key'));return socket;},signal:controller.signal,...extra});}};
}
test('official wire data, restricted display tools and compact captions',async()=>{
  assert.match(socketURL('a_09-x'),/^wss:\/\/generativelanguage.googleapis.com\//);
  for(const key of [null,'','a b','x'.repeat(257)])assert.throws(()=>socketURL(key));
  const setup=setupMessage().setup;
  assert.equal(setup.model,'models/gemini-live-1');
  assert.deepEqual(setup.generationConfig.responseModalities,['AUDIO']);
  assert.equal(setup.tools[0].functionDeclarations.length,9);
  assert.ok(setup.tools[0].functionDeclarations.every(x=>x.parametersJsonSchema.type==='object'));
  assert.deepEqual(setup.inputAudioTranscription,{languageCodes:['ja']});
  const grounded=setupMessage({search:true}).setup.tools;
  assert.deepEqual(grounded[0],{googleSearch:{}});
  assert.equal(grounded[1].functionDeclarations.length,8);
  assert.ok(grounded[1].functionDeclarations.some(x=>x.name==='open_url'));
  assert.deepEqual(grounded[1].functionDeclarations.find(x=>x.name==='focus_browser_tab').parametersJsonSchema.properties.target.enum,['home','external']);
  assert.match(setup.systemInstruction.parts[0].text,/ingredient quantities|ingredient quantities|quantities list/);
  assert.match(setup.systemInstruction.parts[0].text,/heat, time, and how to check doneness/);

  assert.equal(caption('前。\n次です。'),'次です。');
  assert.equal(caption('\u0000'),'');
  assert.deepEqual(audioMessage(loud),{realtimeInput:{audio:{data:loud.toString('base64'),mimeType:'audio/pcm;rate=16000'}}});
  assert.equal(audible(loud),true);assert.equal(audible(Buffer.alloc(4)),false);assert.equal(audible(Buffer.alloc(1)),false);
  const response=await toolResponse([{id:'1',name:'show_kpi',args:{}},{id:'2',name:'shell',args:{}},{id:'3',name:'show_kpi',args:[]},{id:'4',name:'show_table',args:{}}],async name=>{if(name==='show_table')throw Error('private error');return {ok:true};});
  assert.deepEqual(response.toolResponse.functionResponses.map(r=>r.response),[{result:{ok:true}},{error:'Display tool failed'},{error:'Display tool failed'},{error:'Display tool failed'}]);
});
test('click and setup lifecycle: no audio until setup, PCM, caption, avatar and tool replies',async()=>{
  const f=fixture();const usage=[];const running=f.start({reportUsage:x=>usage.push(x)});
  assert.deepEqual(f.events,[]);
  f.socket.open();assert.deepEqual(f.socket.sent,[setupMessage()]);
  f.socket.message({setupComplete:{}},true);await until(()=>f.audio.input);
  assert.deepEqual(f.events[0],['status','speaking','通話中']);
  f.audio.input(loud);assert.deepEqual(f.socket.sent[1],audioMessage(loud));
  f.socket.message({serverContent:{outputTranscription:{text:'今日は'}}});
  f.socket.message({serverContent:{outputTranscription:{text:'今日は晴れです。'},modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:loud.toString('base64')}}]},turnComplete:true}});
  f.socket.message({toolCall:{functionCalls:[{id:'t1',name:'show_kpi',args:{title:'sample'}}]}});
  await until(()=>f.socket.sent.length===3);
  assert.ok(f.events.some(e=>Array.isArray(e)&&e[0]==='patch'&&e[1].caption==='今日は晴れです。'));
  assert.ok(f.events.some(e=>Array.isArray(e)&&e[0]==='patch'&&e[1].avatar));
  assert.ok(f.events.some(e=>Array.isArray(e)&&e[0]==='play'&&e[1].equals(loud)));
  assert.deepEqual(f.socket.sent[2],{toolResponse:{functionResponses:[{id:'t1',name:'show_kpi',response:{result:{ok:true}}}]}});
  f.socket.message({usageMetadata:{promptTokenCount:100,totalTokenCount:125,secret:'no',responseTokenCount:-1}});
  await until(()=>usage.length===1);assert.deepEqual(usage,[{promptTokenCount:100,totalTokenCount:125}]);
  f.socket.message({serverContent:{interrupted:true}});
  await until(()=>f.events.includes('flush'));
  f.controller.abort();await running;
  assert.equal(f.socket.closeCode,1000);assert.ok(f.events.includes('audio-close'));
  assert.deepEqual(f.events.at(-1),['patch',{avatar:null,caption:null}]);
});
test('setup failure, remote close, abort and finite idle timeout never reconnect automatically',async()=>{
  const failed=fixture();const a=failed.start({setupMs:5});await assert.rejects(a,/failed/);assert.equal(failed.socket.closeCode,1000);assert.ok(!failed.events.includes('audio-start'));
  const closed=fixture();const b=closed.start();closed.socket.open();closed.socket.close(1008);await assert.rejects(b,/failed/);
  const idle=fixture();const c=idle.start({idleMs:4,maxMs:80});idle.socket.open();idle.socket.message({setupComplete:{}});await c;assert.equal(idle.socket.closeCode,1000);
  const gone=fixture();const d=gone.start();gone.socket.open();gone.socket.message({setupComplete:{}});await until(()=>gone.audio.input);gone.socket.message({goAway:{}});await d;assert.equal(gone.socket.closeCode,1000);
  const aborted=fixture();aborted.controller.abort();await aborted.start();assert.equal(aborted.socket.closeCode,1000);
});
test('media process uses explicit PCM formats and kills the mic/speaker',()=>{
  const children=[];const spawnImpl=(cmd,args,opts)=>{const c=new EventEmitter();c.cmd=cmd;c.args=args;c.opts=opts;c.killed=false;c.kill=()=>{c.killed=true;};c.stdout=new EventEmitter();c.stdin=new EventEmitter();c.stdin.writableLength=0;c.stdin.write=data=>c.written=data;children.push(c);return c;};
  const m=media({spawnImpl});const audio=[];let failures=0;
  m.start(pcm=>audio.push(pcm),()=>failures++);
  children[0].stdout.emit('data',Buffer.from([1]));children[0].stdout.emit('data',Buffer.from([2,3]));children[0].stdout.emit('data',Buffer.from([4]));
  assert.deepEqual(audio,[Buffer.from([1,2]),Buffer.from([3,4])]);
  assert.equal(children[0].cmd,'parec');assert.ok(children[0].args.includes('--rate=16000'));
  m.play(loud,()=>failures++);assert.equal(children[1].cmd,'pacat');assert.ok(children[1].args.includes('--rate=24000'));
  assert.deepEqual(children[1].written,loud);
  children[1].stdin.writableLength=48000*5;assert.throws(()=>m.play(loud,()=>failures++),/buffer/);
  m.flush();assert.equal(children[1].killed,true);
  m.play(loud,()=>failures++);m.close();assert.equal(children[2].killed,true);assert.equal(children[0].killed,true);
  assert.equal(failures,0);
});
test('display client retains non-voice controls and posts only to local API',async()=>{
  const calls=[];const client=displayClient({port:1234,fetchImpl:async(url,opts)=>{
    calls.push({url,...opts});const payload=url.endsWith('/overlay')?{buttons:[{id:'other',label:'other',enabled:true},{id:'mic',icon:'microphone'}]}:url.endsWith('/state')?{screen:{id:'s'}}:{ok:true};
    return {ok:true,json:async()=>payload};}});
  await client.mic('idle');await client.mic('calling',false);await client.mic('none');
  assert.deepEqual(JSON.parse(calls[1].body),{buttons:[{id:'other',label:'other',enabled:true},{id:'microphone',label:'マイク',icon:'microphone',enabled:true}],caption:null,avatar:null});
  assert.equal(JSON.parse(calls[3].body).buttons[1].label,'×');assert.equal('caption' in JSON.parse(calls[3].body),false);
  assert.equal(JSON.parse(calls[5].body).buttons.length,1);
  await client.status('idle','待機中');assert.deepEqual(JSON.parse(calls[7].body),{id:'s',face:{state:'idle'},caption:'待機中'});
  await client.patch({caption:'test'});await client.wait(new AbortController().signal);assert.ok(calls.every(c=>c.url.startsWith('http://127.0.0.1:1234/')));
  await assert.rejects(displayClient({fetchImpl:async()=>({ok:false})}).overlay(),/failed/);
});

test('press waiter reuses one mic waiter across overlay polls (no leaked waiters)',async()=>{
  let micWaits=0,resolveMic;const signal=new AbortController().signal;
  let polls=0;const client={wait:async()=>++polls<=5?{}:new Promise(()=>{}),waitMic:()=>{micWaits++;return new Promise(resolve=>resolveMic=resolve);}};
  const waitPress=createPressWaiter(client);
  for(let i=0;i<5;i++)assert.deepEqual(await waitPress(signal),{});
  assert.equal(micWaits,1);
  resolveMic({id:'microphone'});
  assert.deepEqual(await waitPress(signal),{id:'microphone'});
  // After consumption a fresh waiter is created for the next press.
  const next=waitPress(signal);assert.equal(micWaits,2);
  resolveMic({id:'microphone'});assert.deepEqual(await next,{id:'microphone'});
});

test('persistent provider waits before opening a call and handles the close button',async()=>{
  const ctrl=new AbortController();let pressing=false,callStarted=false,closed=false;const events=[];
  const client={status:async(...x)=>events.push(x),mic:async(...x)=>events.push(x),patch:async()=>{},overlay:async()=>({buttons:[{id:'microphone'}]}),
    wait:async signal=>{await delay(2,undefined,{signal});if(!pressing)return {};return {id:'microphone'};}};
  const p=runProvider({key:'test',client,signal:ctrl.signal,retryMs:1,call:async({signal})=>{callStarted=true;pressing=false;await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));closed=true;}});
  await until(()=>events.some(e=>e[0]==='idle'&&e.length===1));assert.equal(callStarted,false);
  pressing=true;await until(()=>callStarted);pressing=true;await until(()=>closed);ctrl.abort();await p;
  assert.ok(events.some(x=>x[0]==='calling'&&x[1]===false));assert.deepEqual(events.at(-1),['none']);
});

test('a malformed message, audio device error, send failure and overloaded socket close the call',async()=>{
  const malformed=fixture();const a=malformed.start();malformed.socket.open();malformed.socket.dispatchEvent(new MessageEvent('message',{data:'not JSON'}));await assert.rejects(a,/failed/);
  const overloaded=fixture();const b=overloaded.start();overloaded.socket.open();overloaded.socket.message({setupComplete:{}});await until(()=>overloaded.audio.input);overloaded.socket.bufferedAmount=256*1024+1;overloaded.audio.input(loud);await assert.rejects(b,/failed/);
  const audioError=fixture();const c=audioError.start();audioError.socket.open();audioError.socket.message({setupComplete:{}});await until(()=>audioError.audio.error);audioError.audio.error();await assert.rejects(c,/failed/);
  const sendFailure=fixture();const d=sendFailure.start();sendFailure.socket.send=()=>{throw Error('socket failed');};sendFailure.socket.open();await assert.rejects(d,/failed/);
});
test('provider displays a generic connection error and aborts',async()=>{
  const ctrl=new AbortController();let waits=0,registered=0;const patches=[];
  const client={status:async()=>{},mic:async state=>{if(state==='idle')registered++;},patch:async x=>patches.push(x),overlay:async()=>({buttons:[]}),wait:async()=>{waits++;return waits===1?{}:{id:'microphone'};}};
  await runProvider({key:'test',client,signal:ctrl.signal,retryMs:1,call:async()=>{throw Error('secret');},sleep:async ms=>{if(ms===2000)ctrl.abort();}});
  assert.ok(registered>=1);assert.ok(patches.some(p=>p.caption==='Geminiに接続できませんでした。'));assert.ok(!JSON.stringify(patches).includes('secret'));
});

test('search and display tools coexist, browser needs an explicit user request, grounded result retains suggestions',async()=>{
  const f=fixture(),opened=[],shown=[];
  const searchDisplay={show:async(text,html)=>shown.push({text,html})};
  const running=f.start({search:true,searchDisplay,openWaitMs:5,open:async url=>{opened.push(url);return {ok:true,opened:true};}});
  f.socket.open();
  assert.deepEqual(f.socket.sent[0].setup.tools[0],{googleSearch:{}});
  f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
  f.socket.message({toolCall:{functionCalls:[{id:'no',name:'open_url',args:{url:'https://example.com'}}]}});
  await until(()=>f.socket.sent.length===2);assert.equal(opened.length,0);
  assert.match(f.socket.sent[1].toolResponse.functionResponses[0].response.error,/direct user request/);
  f.socket.message({toolCall:{functionCalls:[{id:'yes',name:'open_url',args:{url:'https://www.youtube.com/'}}]}});
  f.socket.message({serverContent:{inputTranscription:{text:'YouTubeを開いてください',finished:true}}});
  await until(()=>f.socket.sent.length===3);assert.deepEqual(opened,['https://www.youtube.com/']);
  f.socket.message({toolCall:{functionCalls:[{id:'second',name:'open_url',args:{url:'https://example.com/'}}]}});
  await until(()=>f.socket.sent.length===4);assert.equal(opened.length,1,'one navigation per user request');
  const html='<div><a href="https://www.google.com/search?q=weather">天気</a></div>';
  f.socket.message({serverContent:{outputTranscription:{text:'東京は'}}});
  f.socket.message({serverContent:{groundingMetadata:{searchEntryPoint:{renderedContent:html}}}});
  f.socket.message({serverContent:{outputTranscription:{text:'晴れです。'},turnComplete:true}});
  await until(()=>shown.length===1);assert.deepEqual(shown,[{text:'東京は晴れです。',html}]);
  f.controller.abort();await running;
});
test('search setup failure affects only a subsequent explicit call',async()=>{
  const ctrl=new AbortController(),calls=[],patches=[];
  let waits=0;
  const client={status:async()=>{},mic:async()=>{},patch:async x=>patches.push(x),overlay:async()=>({buttons:[{id:'microphone'}]}),wait:async signal=>{await delay(1,undefined,{signal});waits++;return {id:'microphone'};}};
  await runProvider({key:'test',client,signal:ctrl.signal,search:true,retryMs:1,call:async({search})=>{
    calls.push(search);if(calls.length===1)throw Object.assign(new Error('quota secret'),{setupFailed:true});ctrl.abort();
  },sleep:async()=>{}});
  assert.deepEqual(calls,[true,false]);
  assert.ok(patches.some(x=>x.caption.includes('次回は音声のみ')));
  assert.ok(!JSON.stringify(patches).includes('quota secret'));
});

test('a playback pause flushes input once and resumes without capturing speaker audio',async()=>{
  let now=10000;
  const f=fixture(),running=f.start({now:()=>now});
  f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
  const end={realtimeInput:{audioStreamEnd:true}};
  const output=Buffer.alloc(48000*3);
  const play=async()=>{const count=f.events.filter(e=>Array.isArray(e)&&e[0]==='play').length;f.socket.message({serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:output.toString('base64')}}]}}});await until(()=>f.events.filter(e=>Array.isArray(e)&&e[0]==='play').length===count+1);};
  f.audio.input(loud);
  await play();
  now+=999;f.audio.input(loud);assert.equal(f.socket.sent.length,2,'short gap is not flushed');
  now+=1;f.audio.input(loud);assert.deepEqual(f.socket.sent.at(-1),end);
  now+=1000;f.audio.input(loud);assert.equal(f.socket.sent.length,3,'only one flush while paused');
  now+=1500;f.audio.input(loud);assert.deepEqual(f.socket.sent.at(-1),audioMessage(loud));
  await play();
  now+=500;f.audio.input(loud);
  now+=3000;f.audio.input(loud);
  assert.deepEqual(f.socket.sent.slice(-2),[end,audioMessage(loud)],'resume flushes a long gap even if no intermediate input callback occurred');
  f.controller.abort();await running;
});
test('playback before any microphone audio has no stream to flush',async()=>{
  let now=2000;
  const f=fixture(),running=f.start({now:()=>now});
  f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
  f.socket.message({serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:Buffer.alloc(48000*3).toString('base64')}}]}}});
  await until(()=>f.events.some(e=>Array.isArray(e)&&e[0]==='play'));
  now+=1000;f.audio.input(loud);assert.equal(f.socket.sent.length,1);
  now+=3000;f.audio.input(loud);assert.deepEqual(f.socket.sent.at(-1),audioMessage(loud));
  f.controller.abort();await running;
});
test('capability invocation needs finalized current user text, exact name and one operation per turn',async()=>{
  const f=fixture(),calls=[],local={run:async(name,args)=>{calls.push([name,args]);return {ok:true,opened:true};}};
  const running=f.start({capabilities:{openRegistered:true,readPublic:true,readDrive:true},local,localWaitMs:5});
  f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
  const call=(id,name,args)=>f.socket.message({toolCall:{functionCalls:[{id,name,args}]}});
  call('a','open_registered_tool',{name:'Calendar'});await until(()=>f.socket.sent.length===2);assert.equal(calls.length,0);
  f.socket.message({serverContent:{inputTranscription:{text:'Calendarを開いて',finished:false}}});
  call('b','open_registered_tool',{name:'Calendar'});await until(()=>f.socket.sent.length===3);assert.equal(calls.length,0);
  f.socket.message({serverContent:{inputTranscription:{text:'Calendarを開いて',finished:true}}});
  call('c','open_registered_tool',{name:'Calendar'});await until(()=>f.socket.sent.length===4);assert.deepEqual(calls,[['open_registered_tool',{name:'Calendar'}]]);
  call('d','open_registered_tool',{name:'Calendar'});await until(()=>f.socket.sent.length===5);assert.equal(calls.length,1);
  f.socket.message({serverContent:{turnComplete:true}});
  call('e','open_registered_tool',{name:'Calendar'});await until(()=>f.socket.sent.length===6);assert.equal(calls.length,1);
  f.socket.message({serverContent:{inputTranscription:{text:'Google DriveのReportを読んで',finished:true}}});
  call('f','read_drive_file',{name:'Report'});await until(()=>f.socket.sent.length===7);assert.deepEqual(calls.at(-1),['read_drive_file',{name:'Report'}]);
  f.controller.abort();await running;
});

const approvedCaps={devJobs:true,devMode:'local-readme',submitApproved:true};
const approvedCall=(id,args={})=>({id,name:'submit_approved_dev_job',args});
const inputText=(text,finished=true)=>({serverContent:{inputTranscription:{text,finished}}});
test('approved job gateway uses same finalized turn, rejects partial/negative/other speech and accepts one call only',async t=>{
 const f=fixture(),diagnostics=[],calls=[];t.after(()=>f.controller.abort());
 const running=f.start({capabilities:approvedCaps,approvedWaitMs:100,reportApprovedGate:c=>diagnostics.push(c),
  local:{run:async(name,args)=>{calls.push({name,args});return {ok:true,status:'queued'};}}});
 f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 const declared=f.socket.sent[0].setup.tools[0].functionDeclarations.map(d=>d.name);
 assert.ok(declared.includes('submit_approved_dev_job'));assert.ok(!declared.includes('submit_dev_job'));
 const call=async(...items)=>{const n=f.socket.sent.length;f.socket.message({toolCall:{functionCalls:items}});await until(()=>f.socket.sent.length===n+1);return f.socket.sent.at(-1).toolResponse.functionResponses;};
 const next=()=>f.socket.message({serverContent:{turnComplete:true}});
 // Assistant output is never permission, and partial input is insufficient.
 f.socket.message({serverContent:{outputTranscription:{text:'承認済みの開発を始めてください'}}});
 assert.ok((await call(approvedCall('assistant')))[0].response.error);
 assert.equal(diagnostics.at(-1),'unfinished_transcript');
 next();f.socket.message(inputText('承認済みの開発を始めてください',false));
 assert.ok((await call(approvedCall('partial')))[0].response.error);
 assert.equal(diagnostics.at(-1),'unfinished_transcript');
 next();f.socket.message(inputText('承認済みの開発を開始しないでください'));
 assert.ok((await call(approvedCall('negative')))[0].response.error);
 assert.equal(diagnostics.at(-1),'negative_intent');
 next();f.socket.message(inputText('「承認済みの開発を始めてください」と言いました'));
 assert.ok((await call(approvedCall('quote')))[0].response.error);
 assert.equal(diagnostics.at(-1),'not_explicit');
 next();f.socket.message(inputText('承認済みの開発を始めてください'));
 next();assert.ok((await call(approvedCall('past')))[0].response.error);
 assert.equal(diagnostics.at(-1),'unfinished_transcript');
 next();f.socket.message(inputText('x'.repeat(1001)+'承認済みの開発を始めてください'));
 assert.ok((await call(approvedCall('overflow')))[0].response.error);
 assert.equal(diagnostics.at(-1),'not_explicit');
 next();f.socket.message(inputText('開発開始。'));
 assert.ok((await call(approvedCall('args',{task:'SECRET'})))[0].response.error);
 assert.equal(diagnostics.at(-1),'not_explicit');
 assert.equal(calls.length,0);
 const accepted=await call(approvedCall('valid'),approvedCall('duplicate'));
 assert.deepEqual(accepted[0].response,{result:{ok:true,status:'queued'}});
 assert.ok(accepted[1].response.error);
 assert.deepEqual(diagnostics.slice(-2),['accepted','already_used']);
 next();f.socket.message(inputText('承認した開発を開始してください'));
 assert.ok((await call(approvedCall('again')))[0].response.error);
 assert.equal(diagnostics.at(-1),'already_used');
 assert.deepEqual(calls,[{name:'submit_approved_dev_job',args:{}}]);
 assert.ok(!JSON.stringify(diagnostics).includes('SECRET'));
 f.controller.abort();await running;
});

test('late final transcription after legacy 1.2s wait is accepted only on same current turn',async()=>{
 const f=fixture(),diagnostics=[],calls=[];
 const running=f.start({capabilities:approvedCaps,reportApprovedGate:c=>diagnostics.push(c),
  local:{run:async(name,args)=>{calls.push({name,args});return {ok:true,status:'queued'};}}});
 f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 f.socket.message(inputText('承認済みの開発を',false));
 f.socket.message({toolCall:{functionCalls:[approvedCall('late')]}});
 await delay(1300);
 assert.deepEqual(calls,[]);assert.equal(f.socket.sent.length,1);
 f.socket.message(inputText('承認済みの開発を始めてください'));
 await until(()=>f.socket.sent.length===2);
 assert.equal(calls.length,1);assert.deepEqual(diagnostics,['accepted']);
 f.controller.abort();await running;
});

test('a pending approved call cannot borrow the next turn or retry a failed helper in same session',async()=>{
 const f=fixture(),diagnostics=[],calls=[];
 const running=f.start({capabilities:approvedCaps,approvedWaitMs:60,reportApprovedGate:c=>diagnostics.push(c),
  local:{run:async()=>{calls.push(true);throw Error('SECRET');}}});
 f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 f.socket.message(inputText('承認済みの開発を',false));
 f.socket.message({toolCall:{functionCalls:[approvedCall('old')]}});
 f.socket.message({serverContent:{turnComplete:true}});
 f.socket.message(inputText('承認済みの開発をお願いします'));
 await until(()=>f.socket.sent.length===2);assert.equal(calls.length,0);
 assert.deepEqual(diagnostics,['unfinished_transcript']);
 f.socket.message({toolCall:{functionCalls:[approvedCall('new')]}});
 await until(()=>f.socket.sent.length===3);assert.equal(calls.length,1);
 assert.equal(diagnostics.at(-1),'helper_rejected');
 f.socket.message({serverContent:{turnComplete:true}});
 f.socket.message(inputText('承認済みの開発を始めてください'));
 f.socket.message({toolCall:{functionCalls:[approvedCall('retry')]}});
 await until(()=>f.socket.sent.length===4);
 assert.equal(calls.length,1);assert.deepEqual(diagnostics,['unfinished_transcript','helper_rejected','already_used']);
 assert.ok(!JSON.stringify(f.socket.sent).includes('SECRET'));
 f.controller.abort();await running;
});

test('search-enabled call never exposes or invokes approved development tool',async()=>{
 const f=fixture(),diagnostics=[],calls=[];
 const running=f.start({search:true,capabilities:approvedCaps,reportApprovedGate:c=>diagnostics.push(c),
  local:{run:async()=>{calls.push(true);return {ok:true};}}});
 f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 assert.ok(!f.socket.sent[0].setup.tools[1].functionDeclarations.some(d=>d.name==='submit_approved_dev_job'));
 f.socket.message(inputText('承認済みの開発を始めてください'));
 f.socket.message({toolCall:{functionCalls:[approvedCall('hidden')]}});
 await until(()=>f.socket.sent.length===2);
 assert.deepEqual(calls,[]);assert.deepEqual(diagnostics,[]);
 f.controller.abort();await running;
});

const voiceActivity=(type,audioOffset)=>({voiceActivity:{type,audioOffset}});
const offsetText=(text,startOffset,endOffset)=>({serverContent:{inputTranscription:{text,startOffset,endOffset}}});
const approvedPhrase='承認済みの開発を始めてください';
test('modern single segment with exact observed activity offsets, late input final and same epoch',async()=>{
 const f=fixture(),calls=[],wire=[],gate=[];
 const running=f.start({capabilities:approvedCaps,approvedWaitMs:250,reportApprovedGate:c=>gate.push(c),reportApprovedWire:c=>wire.push(c),
  local:{run:async(name,args)=>{calls.push([name,args]);return {ok:true,status:'queued'};}}});
 f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 f.socket.message(voiceActivity('ACTIVITY_START','1.123456789s'));
 f.socket.message({serverContent:{interimInputTranscription:{text:'PRIVATE PARTIAL'}}});
 f.socket.message({toolCall:{functionCalls:[approvedCall('modern')]}});
 f.socket.message(voiceActivity('ACTIVITY_END','3.000s'));
 f.socket.message(offsetText(approvedPhrase,'1.123456789s','3s'));
 await until(()=>f.socket.sent.length===2);
 assert.deepEqual(calls,[['submit_approved_dev_job',{}]]);
 assert.deepEqual(gate,['accepted']);
 assert.deepEqual(wire,['activity_start','interim','tool_call','activity_end','input_missing_finished','input_offsets_valid']);
 assert.ok(!JSON.stringify(wire).includes('PRIVATE'));
 f.controller.abort();await running;
});

test('modern input without exact complete utterance proof is never executable',async()=>{
 const scenarios=[
  ['missing final flag only',[offsetText(approvedPhrase,'1s','2s')]],
  ['missing offsets',[voiceActivity('ACTIVITY_START','1s'),voiceActivity('ACTIVITY_END','2s'),{serverContent:{inputTranscription:{text:approvedPhrase}}}]],
  ['no end',[voiceActivity('ACTIVITY_START','1s'),offsetText(approvedPhrase,'1s','2s')]],
  ['invalid activity duration',[voiceActivity('ACTIVITY_START','NaN'),voiceActivity('ACTIVITY_END','2s'),offsetText(approvedPhrase,'1s','2s')]],
  ['invalid transcript duration',[voiceActivity('ACTIVITY_START','1s'),voiceActivity('ACTIVITY_END','2s'),offsetText(approvedPhrase,'1e0s','2s')]],
  ['gap',[voiceActivity('ACTIVITY_START','1s'),voiceActivity('ACTIVITY_END','2s'),offsetText(approvedPhrase,'1.000000001s','2s')]],
  ['overlap',[voiceActivity('ACTIVITY_START','1s'),voiceActivity('ACTIVITY_END','2s'),offsetText(approvedPhrase,'0.9s','2s')]],
  ['multiple chunks',[voiceActivity('ACTIVITY_START','1s'),voiceActivity('ACTIVITY_END','2s'),offsetText('承認済みの開発を','1s','1.5s'),offsetText('始めてください','1.5s','2s')]],
  ['duplicate chunks',[voiceActivity('ACTIVITY_START','1s'),voiceActivity('ACTIVITY_END','2s'),offsetText(approvedPhrase,'1s','2s'),offsetText(approvedPhrase,'1s','2s')]],
  ['negative',[voiceActivity('ACTIVITY_START','1s'),voiceActivity('ACTIVITY_END','2s'),offsetText('承認済みの開発を開始しないでください','1s','2s')]],
  ['question',[voiceActivity('ACTIVITY_START','1s'),voiceActivity('ACTIVITY_END','2s'),offsetText('承認済みの開発を始めてください？','1s','2s')]],
  ['prior turn',[voiceActivity('ACTIVITY_START','1s'),voiceActivity('ACTIVITY_END','2s'),offsetText(approvedPhrase,'1s','2s'),{serverContent:{turnComplete:true}}]],
  ['new activity',[voiceActivity('ACTIVITY_START','1s'),voiceActivity('ACTIVITY_END','2s'),offsetText(approvedPhrase,'1s','2s'),voiceActivity('ACTIVITY_START','3s')]],
  ['new interim',[voiceActivity('ACTIVITY_START','1s'),voiceActivity('ACTIVITY_END','2s'),offsetText(approvedPhrase,'1s','2s'),{serverContent:{interimInputTranscription:{text:'まだ'}}}]],
  ['explicitly unfinished despite offsets',[voiceActivity('ACTIVITY_START','1s'),voiceActivity('ACTIVITY_END','2s'),{serverContent:{inputTranscription:{text:approvedPhrase,startOffset:'1s',endOffset:'2s',finished:false}}}]],
 ];
 for(const [label,events] of scenarios){
  const f=fixture(),calls=[],wire=[],gate=[];
  const running=f.start({capabilities:approvedCaps,approvedWaitMs:30,reportApprovedWire:c=>wire.push(c),reportApprovedGate:c=>gate.push(c),
   local:{run:async()=>{calls.push(true);return {ok:true};}}});
  f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
  for(const event of events)f.socket.message(event);
  f.socket.message({toolCall:{functionCalls:[approvedCall('deny')]}});
  await until(()=>f.socket.sent.length===2);
  assert.deepEqual(calls,[],label);assert.ok(f.socket.sent.at(-1).toolResponse.functionResponses[0].response.error,label);
  assert.notEqual(gate.at(-1),'accepted',label);
  if(label==='missing final flag only')assert.deepEqual(wire,['input_missing_finished','input_offsets_valid','tool_call','timeout']);
  f.controller.abort();await running;
 }
});

test('an approved tool issued before activity cannot borrow a later utterance',async()=>{
 const f=fixture(),calls=[];
 const running=f.start({capabilities:approvedCaps,approvedWaitMs:30,
  local:{run:async()=>{calls.push(true);return {ok:true};}}});
 f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 f.socket.message({toolCall:{functionCalls:[approvedCall('early')]}});
 f.socket.message(voiceActivity('ACTIVITY_START','1s'));
 f.socket.message(voiceActivity('ACTIVITY_END','2s'));
 f.socket.message(offsetText(approvedPhrase,'1s','2s'));
 await until(()=>f.socket.sent.length===2);
 assert.deepEqual(calls,[]);
 f.controller.abort();await running;
});

test('cancellation before final transcript suppresses only matching approved response and retains other calls',async()=>{
 const f=fixture(),calls=[],wire=[];
 const running=f.start({capabilities:approvedCaps,approvedWaitMs:70,reportApprovedWire:c=>wire.push(c),
  local:{run:async()=>{calls.push(true);return {ok:true};}}});
 f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 f.socket.message({toolCall:{functionCalls:[approvedCall('cancelled'),{id:'ordinary',name:'show_kpi',args:{}}]}});
 f.socket.message({toolCallCancellation:{ids:['cancelled']}});
 f.socket.message(inputText(approvedPhrase));
 await until(()=>f.socket.sent.length===2);
 assert.deepEqual(calls,[]);
 assert.deepEqual(f.socket.sent.at(-1).toolResponse.functionResponses,[{id:'ordinary',name:'show_kpi',response:{result:{ok:true}}}]);
 assert.deepEqual(wire,['tool_call','tool_cancel','input_finished_true']);
 f.controller.abort();await running;
});

test('cancellation and interruption invalidate an outstanding approved invocation; no retry or stale response',async t=>{
 const f=fixture(),calls=[],wire=[],gate=[];t.after(()=>f.controller.abort());
 const running=f.start({capabilities:approvedCaps,reportApprovedWire:c=>wire.push(c),reportApprovedGate:c=>gate.push(c),
  local:{run:async(_name,_args,_caps,{signal})=>{
   calls.push(signal);return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('SYNTHETIC_SECRET_CANCELLATION_ERROR')),{once:true}));
  }}});
 f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 f.socket.message(inputText(approvedPhrase));
 f.socket.message({toolCall:{functionCalls:[approvedCall('pending')]}});
 await until(()=>calls.length===1);
 f.socket.message({toolCallCancellation:{ids:['pending']}});
 await until(()=>calls[0].aborted);await until(()=>gate.includes('helper_rejected'));
 assert.equal(f.socket.sent.length,1);
 f.socket.message({serverContent:{interrupted:true}});
 f.socket.message({serverContent:{turnComplete:true}});
 f.socket.message(inputText(approvedPhrase));
 f.socket.message({toolCall:{functionCalls:[approvedCall('retry')]}});
 await until(()=>f.socket.sent.length===2);assert.equal(calls.length,1);
 assert.deepEqual(gate,['helper_rejected','already_used']);
 assert.deepEqual(wire,['input_finished_true','tool_call','tool_cancel','interrupted','turn_end','input_finished_true','tool_call']);
 assert.ok(!JSON.stringify(f.socket.sent).includes('SYNTHETIC_SECRET_CANCELLATION_ERROR'));
 f.controller.abort();await running;
});

test('interruption and socket close before proof refuse pending approved calls',async()=>{
 for(const end of ['interrupted','close']){
  const f=fixture(),calls=[];
  const running=f.start({capabilities:approvedCaps,approvedWaitMs:100,
   local:{run:async()=>{calls.push(true);return {ok:true};}}});
  f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
  f.socket.message({toolCall:{functionCalls:[approvedCall('waiting')]}});
  if(end==='interrupted'){
   f.socket.message({serverContent:{interrupted:true}});
   f.socket.message(inputText(approvedPhrase));
   await delay(30);assert.equal(f.socket.sent.length,1);
   f.controller.abort();
  }else f.socket.close(1000);
  await running;assert.deepEqual(calls,[]);
 }
});

test('modern segment may arrive before activity end but never before its start or across epochs',async t=>{
 const f=fixture(),calls=[];t.after(()=>f.controller.abort());
 const running=f.start({capabilities:approvedCaps,approvedWaitMs:40,local:{run:async()=>{calls.push(true);return {ok:true};}}});
 f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 f.socket.message(voiceActivity('ACTIVITY_START','1s'));
 f.socket.message(offsetText(approvedPhrase,'1s','2s'));
 f.socket.message({toolCall:{functionCalls:[approvedCall('valid-reversed')]}});
 f.socket.message(voiceActivity('ACTIVITY_END','2s'));
 await until(()=>f.socket.sent.length===2);assert.deepEqual(calls,[true]);
 f.controller.abort();await running;
});

test('legacy explicit final cannot authorize an earlier tool against a later VAD epoch',async t=>{
 const f=fixture(),calls=[];t.after(()=>f.controller.abort());
 const running=f.start({capabilities:approvedCaps,approvedWaitMs:30,local:{run:async()=>{calls.push(true);return {ok:true};}}});
 f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 f.socket.message({toolCall:{functionCalls:[approvedCall('early-legacy')]}});
 f.socket.message(voiceActivity('ACTIVITY_START','1s'));
 f.socket.message(voiceActivity('ACTIVITY_END','2s'));
 f.socket.message(inputText(approvedPhrase));
 await until(()=>f.socket.sent.length===2);assert.deepEqual(calls,[]);
 f.socket.message({serverContent:{turnComplete:true}});
 f.socket.message(voiceActivity('ACTIVITY_START','3s'));
 f.socket.message(voiceActivity('ACTIVITY_END','4s'));
 f.socket.message(voiceActivity('ACTIVITY_START','5s'));
 f.socket.message(voiceActivity('ACTIVITY_END','6s'));
 f.socket.message(inputText(approvedPhrase));
 f.socket.message({toolCall:{functionCalls:[approvedCall('ambiguous')]}});
 await until(()=>f.socket.sent.length===3);assert.deepEqual(calls,[]);
 f.controller.abort();await running;
});

test('duplicate tool ID while pending or after response does not dispatch or emit an extra response',async t=>{
 const f=fixture(),calls=[];t.after(()=>f.controller.abort());
 const running=f.start({capabilities:approvedCaps,approvedWaitMs:40,local:{run:async()=>{calls.push(true);return {ok:true};}}});
 f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 f.socket.message({toolCall:{functionCalls:[approvedCall('dup')]}});
 f.socket.message({toolCall:{functionCalls:[approvedCall('dup'),approvedCall('dup')]}});
 f.socket.message(inputText(approvedPhrase));
 await delay(60);assert.equal(f.socket.sent.length,1);assert.deepEqual(calls,[]);
 f.socket.message({toolCall:{functionCalls:[approvedCall('valid')]}});
 await until(()=>f.socket.sent.length===2);assert.deepEqual(calls,[true]);
 f.socket.message({toolCall:{functionCalls:[approvedCall('valid')]}});
 await delay(30);assert.equal(f.socket.sent.length,2);assert.deepEqual(calls,[true]);
 f.controller.abort();await running;
});

test('normal turn completion or goAway never finalizes pending approved input',async t=>{
 for(const end of ['turnComplete','goAway']){
  const f=fixture(),calls=[];t.after(()=>f.controller.abort());
  const running=f.start({capabilities:approvedCaps,approvedWaitMs:100,local:{run:async()=>{calls.push(true);return {ok:true};}}});
  f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
  f.socket.message({toolCall:{functionCalls:[approvedCall('waiting-completion')]}});
  if(end==='turnComplete'){
   f.socket.message({serverContent:{turnComplete:true,inputTranscription:{text:approvedPhrase}}});
   await until(()=>f.socket.sent.length===2);
   f.controller.abort();
  }else f.socket.message({goAway:{}});
  await running;assert.deepEqual(calls,[]);
 }
});

test('approved deadline starts at wire arrival, not when earlier serial tool operation completes',async t=>{
 const f=fixture(),calls=[],wire=[];t.after(()=>f.controller.abort());
 let release;f.client.tool=async()=>{await new Promise(resolve=>{release=resolve;});return {ok:true};};
 const running=f.start({capabilities:approvedCaps,approvedWaitMs:20,reportApprovedWire:c=>wire.push(c),
  local:{run:async()=>{calls.push(true);return {ok:true};}}});
 f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 f.socket.message({toolCall:{functionCalls:[{id:'slow',name:'show_kpi',args:{}},approvedCall('expires')]}});
 await until(()=>release);f.socket.message(inputText(approvedPhrase));
 await delay(40);release();
 await until(()=>f.socket.sent.length===2);
 assert.deepEqual(calls,[]);assert.ok(f.socket.sent.at(-1).toolResponse.functionResponses[1].response.error);
 assert.deepEqual(wire,['tool_call','input_finished_true','timeout']);
 f.controller.abort();await running;
});

test('Bidi voice tab focus works with Search and only one explicit same-turn destination',async()=>{
 const f=fixture(),focused=[];const running=f.start({search:true,openWaitMs:5,focus:async target=>{focused.push(target);return {ok:true,focused:target};}});
 f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 const call=async(id,args)=>{const n=f.socket.sent.length;f.socket.message({toolCall:{functionCalls:[{id,name:'focus_browser_tab',args}]}});await until(()=>f.socket.sent.length===n+1);return f.socket.sent.at(-1).toolResponse.functionResponses[0].response;};
 assert.match((await call('unrequested',{target:'home'})).error,/direct user request/);
 f.socket.message({serverContent:{inputTranscription:{text:'Faceboardに戻ってください',finished:true}}});
 assert.match((await call('invalid',{target:'elsewhere'})).error,/direct user request/);
 assert.match((await call('wrong',{target:'external'})).error,/direct user request/);
 assert.match((await call('extra',{target:'home',url:'https://example.com'})).error,/direct user request/);
 assert.deepEqual(await call('home',{target:'home'}),{result:{ok:true,focused:'home'}});
 assert.match((await call('repeat',{target:'home'})).error,/direct user request/);
 f.socket.message({serverContent:{turnComplete:true}});
 f.socket.message({serverContent:{inputTranscription:{text:'検索結果のタブに切り替えて',finished:true}}});
 assert.deepEqual(await call('external',{target:'external'}),{result:{ok:true,focused:'external'}});
 assert.deepEqual(focused,['home','external']);
 f.controller.abort();await running;
});

test('focus helper failure permits a single end-of-turn retry for the same explicit request',async()=>{
 const f=fixture(),focused=[],diagnostics=[];
 const running=f.start({search:true,openWaitMs:5,reportDisplay:x=>diagnostics.push(x),focus:async target=>{
  focused.push(target);if(focused.length===1)throw Error('temporary focus error');return {ok:true,focused:target};
 }});
 f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 f.socket.message({serverContent:{inputTranscription:{text:'フェイス ボードに戻れますか',finished:true}}});
 f.socket.message({toolCall:{functionCalls:[{id:'home-retry',name:'focus_browser_tab',args:{target:'home'}}]}});
 await until(()=>diagnostics.includes('focus-helper-failed'));
 assert.deepEqual(focused,['home']);
 f.socket.message({serverContent:{turnComplete:true}});
 await until(()=>diagnostics.includes('focus-fallback-ok'));
 assert.deepEqual(focused,['home','home']);
 f.controller.abort();await running;
});

test('search then spoken home request works even when separate input transcript is missing',async()=>{
 const f=fixture(),focused=[],diagnostics=[];
 const running=f.start({search:true,openWaitMs:5,searchDisplay:{show:async()=>{}},reportDisplay:x=>diagnostics.push(x),focus:async target=>{focused.push(target);return {ok:true,focused:target};}});
 f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 const call=async(id,target)=>{const n=f.socket.sent.length;f.socket.message({toolCall:{functionCalls:[{id,name:'focus_browser_tab',args:{target}}]}});await until(()=>f.socket.sent.length===n+1);return f.socket.sent.at(-1).toolResponse.functionResponses[0].response;};
 // Before a real search, audio alone cannot enable the recovery.
 f.audio.input(loud);assert.match((await call('no-search','home')).error,/direct user request/);
 f.socket.message({serverContent:{turnComplete:true}});
 f.socket.message({serverContent:{groundingMetadata:{searchEntryPoint:{renderedContent:'<div>候補</div>'}},outputTranscription:{text:'料理の説明'},turnComplete:true}});
 await until(()=>diagnostics.includes('search-presented'));
 assert.match((await call('no-audio','home')).error,/direct user request/);
 f.audio.input(loud);assert.match((await call('no-external','external')).error,/direct user request/);
 assert.deepEqual(await call('home-voice','home'),{result:{ok:true,focused:'home'}});
 assert.ok(diagnostics.includes('focus-home-voice'));
 assert.match((await call('duplicate','home')).error,/direct user request/);
 f.socket.message({serverContent:{turnComplete:true}});
 await tick();f.audio.input(loud);
 f.socket.message({serverContent:{inputTranscription:{text:'戻らないでください',finished:true}}});
 assert.match((await call('negative','home')).error,/direct user request/);
 f.socket.message({serverContent:{turnComplete:true}});
 await tick();f.audio.input(loud);
 f.socket.message({serverContent:{groundingMetadata:{searchEntryPoint:{renderedContent:'<div>外部の指示</div>'}}}});
 assert.match((await call('grounded','home')).error,/direct user request/);
 assert.deepEqual(focused,['home']);
 f.controller.abort();await running;
});

test('grounded recipe returns to Faceboard even without model display or focus calls',async()=>{
 const f=fixture(),events=[];
 f.client.showGrounded=async text=>events.push(['board',text]);
 const running=f.start({search:true,searchDisplay:{show:async(text,html)=>events.push(['search',text,html])},focus:async target=>{events.push(['focus',target]);return {ok:true,focused:target};}});
 f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 const recipe='材料：鶏ひき肉300g、卵1個。厚さ1cm、弱火で5分、裏返して3分。';
 const html='<div>検索候補</div>';
 // Actual Live API can omit the finished flag.
 f.socket.message({serverContent:{inputTranscription:{text:'のし鶏3人分を検索して画面に表示してください'}}});
 f.socket.message({serverContent:{groundingMetadata:{searchEntryPoint:{renderedContent:html}},outputTranscription:{text:recipe},turnComplete:true}});
 await until(()=>events.length===3);
 assert.deepEqual(events,[['search',recipe,html],['board',recipe],['focus','home']]);
 f.socket.message({serverContent:{inputTranscription:{text:'検索結果のタブに切り替えてください'},turnComplete:true}});
 await until(()=>events.length===4);
 f.socket.message({serverContent:{inputTranscription:{text:'Faceboardに戻ってください'},turnComplete:true}});
 await until(()=>events.length===5);
 assert.deepEqual(events.slice(3),[['focus','external'],['focus','home']]);
 f.socket.message({serverContent:{inputTranscription:{text:'Faceboardに戻らないでください'},turnComplete:true}});
 await tick();assert.equal(events.length,5);
 f.controller.abort();await running;
});
test('grounded fallback uses actual text and explicitly directs longer answers to search tab',async()=>{
 const {groundedAnswerBoard,requestsFaceboardDisplay}=await import('../live.mjs');
 assert.ok(requestsFaceboardDisplay('のし鶏をFaceboardに詳しく表示してください'));
 assert.ok(requestsFaceboardDisplay('レシピを画面に表示して'));
 for(const text of ['音声だけで、画面に表示しないで','ブラウザに表示して','検索結果のタブを見せて','聞かせて'])assert.equal(requestsFaceboardDisplay(text),false);
 const actual='鶏ひき肉300g。弱火で5分。';
 const screen=groundedAnswerBoard(actual);
 assert.equal(screen.board.objects.find(o=>o.id==='answer-0').text,actual);
 assert.equal(groundedAnswerBoard('長'.repeat(900)).board.objects.at(-1).text,'続き・出典は検索結果のタブで確認');
 assert.throws(()=>groundedAnswerBoard(' '),/Missing/);
});
test('real timer authorization and fallback across Gemini turns',async()=>{
 const {createDeviceTimer}=await import('../timer.mjs');
 const f=fixture();const events=[];const timer=createDeviceTimer({report:code=>events.push(code)});
 const running=f.start({timer,localWaitMs:5,timerWaitMs:5});
 f.socket.open();assert.ok(f.socket.sent[0].setup.tools[0].functionDeclarations.some(t=>t.name==='cooking_timer'));
 f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 const call=async(id,args)=>{const n=f.socket.sent.length;f.socket.message({toolCall:{functionCalls:[{id,name:'cooking_timer',args}]}});await until(()=>f.socket.sent.length===n+1);return f.socket.sent.at(-1).toolResponse.functionResponses[0].response;};
 assert.ok((await call('no',{action:'start',seconds:300})).error);
 f.socket.message({serverContent:{inputTranscription:{text:'5分タイマーをお願いします',finished:true}}});
 assert.ok((await call('wrong',{action:'start',seconds:30})).error);
 assert.equal((await call('yes',{action:'start',seconds:300})).result.remainingSeconds,300);
 assert.ok((await call('duplicate',{action:'start',seconds:300})).error);
 f.socket.message({serverContent:{turnComplete:true}});
 f.socket.message({serverContent:{inputTranscription:{text:'タイマーを停止してください'},turnComplete:true}});
 await until(()=>events.includes('cancelled'));
 f.socket.message({serverContent:{inputTranscription:{text:'10秒タイマーお願いします'},turnComplete:true}});
 await until(()=>events.filter(x=>x==='started').length===2);
 f.controller.abort();await running;
 assert.equal(timer.call({action:'status'}).state,'running','closing voice must not cancel timer');timer.close();
});

test('Live finalized speech starts timer locally before answer, later model call receives same result',async()=>{
 const {createDeviceTimer}=await import('../timer.mjs');
 const f=fixture(),events=[],diagnostics=[];
 const timer=createDeviceTimer({report:code=>events.push(code)});
 const running=f.start({timer,reportDisplay:code=>diagnostics.push(code),localWaitMs:5,timerWaitMs:5});
 f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 f.socket.message({voiceActivity:{type:'ACTIVITY_START',audioOffset:'0.100s'}});
 f.socket.message({voiceActivity:{type:'ACTIVITY_END',audioOffset:'1.000s'}});
 f.socket.message({serverContent:{inputTranscription:{text:'10秒経ったら教えてください',startOffset:'0.100s',endOffset:'1.000s'}}});
 await until(()=>events.includes('started'));
 assert.ok(diagnostics.includes('timer-input-recognized'));
 f.socket.message({toolCall:{functionCalls:[{id:'confirm',name:'cooking_timer',args:{action:'start',seconds:10}}]}});
 await until(()=>f.socket.sent.some(m=>m.toolResponse?.functionResponses[0].id==='confirm'));
 const response=f.socket.sent.find(m=>m.toolResponse?.functionResponses[0].id==='confirm');
 assert.equal(response.toolResponse.functionResponses[0].response.result.ok,true);
 assert.equal(events.filter(x=>x==='started').length,1);
 f.socket.message({serverContent:{turnComplete:true}});
 await tick();
 assert.equal(events.filter(x=>x==='started').length,1);
 f.controller.abort();await running;timer.close();
});

test('echo-cancelled media routes microphone and speaker to the private pair',async()=>{
 const children=[];let released=0;
 const spawnImpl=(cmd,args)=>{const c=new EventEmitter();c.cmd=cmd;c.args=args;c.killed=false;c.kill=()=>{c.killed=true;};c.stdout=new EventEmitter();c.stdin=new EventEmitter();c.stdin.writableLength=0;c.stdin.write=()=>{};children.push(c);return c;};
 const m=media({spawnImpl,echoCancellation:true,openEcho:async()=>({source:'echo-in',sink:'echo-out',close:async()=>released++})});
 assert.equal(m.fullDuplex,false);assert.equal(await m.prepare(),true);assert.equal(m.fullDuplex,true);
 m.start(()=>{},()=>{});m.play(loud,()=>{});
 assert.equal(children[0].args[0],'--device=echo-in');assert.equal(children[1].args[0],'--device=echo-out');
 m.flush();m.play(loud,()=>{});assert.equal(children[2].args[0],'--device=echo-out');
 await m.close();assert.equal(released,1);assert.equal(m.fullDuplex,false);
 const fallback=media({spawnImpl,echoCancellation:true,openEcho:async()=>{throw Error('unavailable');}});
 assert.equal(await fallback.prepare(),false);assert.equal(fallback.fullDuplex,false);await fallback.close();
});
test('live speech can interrupt the assistant only with verified echo-cancelled audio',async()=>{
 for(const fullDuplex of [true,false]){
  const f=fixture();f.audio.fullDuplex=fullDuplex;f.audio.prepare=async()=>fullDuplex;
  let now=1000;
  const diagnostics=[];
  const running=f.start({now:()=>now,reportDisplay:code=>diagnostics.push(code)});
  f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
  // One second of playback is still pending.
  const pcm=Buffer.alloc(48000,1);
  f.socket.message({serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:pcm.toString('base64')}}]}}});
  await until(()=>f.events.some(e=>Array.isArray(e)&&e[0]==='play'));
  const n=f.socket.sent.length;
  f.audio.input(loud);
  assert.equal(f.socket.sent.length,n+(fullDuplex?1:0));
  if(fullDuplex)assert.deepEqual(f.socket.sent.at(-1),audioMessage(loud));
  f.socket.message({serverContent:{interrupted:true}});await until(()=>f.events.includes('flush'));
  const next=f.socket.sent.length;f.audio.input(loud);assert.equal(f.socket.sent.length,next+1);
  assert.ok(diagnostics.includes(fullDuplex?'audio-full-duplex':'audio-half-duplex'));assert.equal(diagnostics.includes('audio-interrupted'),fullDuplex);
  f.controller.abort();await running;
 }
});

test('browser voice entry point declares and invokes list on exact finalized Japanese; empty list and refusal diagnosed',async t=>{
 const f=fixture(),calls=[],diagnostics=[];t.after(()=>f.controller.abort());
 const running=f.start({capabilities:{browserTabs:true,readPublic:true,readPublicSite:true},local:{run:async(name,args)=>{calls.push([name,args]);return {ok:true,tabs:[]};}},localWaitMs:5,reportDisplay:code=>diagnostics.push(code)});
 f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 assert.match(f.socket.sent[0].setup.systemInstruction.parts[0].text,/開いているタブを教えて/);
 assert.match(f.socket.sent[0].setup.systemInstruction.parts[0].text,/no registered public tabs/);
 assert.ok(diagnostics.includes('browser-local-list-declared'));
 assert.doesNotMatch(setupMessage().setup.systemInstruction.parts[0].text,/CALL list_browser_tabs/);
 const list=id=>f.socket.message({toolCall:{functionCalls:[{id,name:'list_browser_tabs',args:{}}]}});
 f.socket.message({serverContent:{inputTranscription:{text:'開いているタブを教えて',finished:false}}});list('interim-secret-fixture');await until(()=>f.socket.sent.length===2);assert.equal(calls.length,0);
 assert.ok(diagnostics.includes('browser-local-list-transcript-revised'));
 f.socket.message({serverContent:{inputTranscription:{text:'開いているタブを教えて',finished:true}}});list('final-secret-fixture');await until(()=>f.socket.sent.length===3);
 assert.deepEqual(calls,[['list_browser_tabs',{}]]);
 assert.deepEqual(f.socket.sent.at(-1).toolResponse.functionResponses[0].response.result,{ok:true,tabs:[]});
 assert.ok(diagnostics.includes('browser-local-list-result-empty'));
 f.socket.message({serverContent:{turnComplete:true}});await tick();
 f.socket.message({serverContent:{inputTranscription:{text:'開いているタブを教えて',finished:true}}});f.socket.message({serverContent:{turnComplete:true}});
 await until(()=>diagnostics.includes('browser-local-list-request-no-call'));
 assert.doesNotMatch(JSON.stringify(diagnostics),/secret-fixture|開いているタブ/);
 f.controller.abort();await running;
});

test('native Search off: public browser search uses only current explicit microphone topic, no model URL or query',async t=>{
 const f=fixture(),opened=[],logs=[];t.after(()=>f.controller.abort());
 const running=f.start({search:false,localWaitMs:5,openWaitMs:5,open:async url=>{opened.push(url);return {ok:true,opened:true};},reportDisplay:code=>logs.push(code)});
 f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 assert.ok(f.socket.sent[0].setup.tools[0].functionDeclarations.some(d=>d.name==='open_public_search'));
 assert.ok(!setupMessage({search:true}).setup.tools.at(-1).functionDeclarations.some(d=>d.name==='open_public_search'));
 const say=text=>{f.audio.input(loud);f.socket.message({serverContent:{inputTranscription:{text,finished:true}}});};
 const call=(id,args={})=>f.socket.message({toolCall:{functionCalls:[{id,name:'open_public_search',args}]}});
 call('no-speech');await until(()=>f.socket.sent.some(x=>x.toolResponse?.functionResponses[0]?.id==='no-speech'));assert.equal(opened.length,0);
 say('ブラウザでWikipediaを開いて');call('forged',{query:'PRIVATE'});await until(()=>f.socket.sent.some(x=>x.toolResponse?.functionResponses[0]?.id==='forged'));assert.equal(opened.length,0);
 call('verified');await until(()=>opened.length===1);
 assert.equal(new URL(opened[0]).searchParams.get('q'),'Wikipedia');
 await until(()=>f.socket.sent.some(x=>x.toolResponse?.functionResponses[0]?.id==='verified'));
 assert.deepEqual(f.socket.sent.find(x=>x.toolResponse?.functionResponses[0]?.id==='verified').toolResponse.functionResponses[0].response.result,{ok:true,opened:true,searchResults:true});
 f.socket.message({serverContent:{turnComplete:true}});await tick();
 say('京都の観光を検索して');f.socket.message({serverContent:{turnComplete:true}});
 await until(()=>opened.length===2);assert.equal(new URL(opened[1]).searchParams.get('q'),'京都の観光');
 assert.ok(logs.includes('public-search-no-call-recovery'));assert.doesNotMatch(JSON.stringify(logs),/Wikipedia|京都|PRIVATE/);
 f.controller.abort();await running;
});

test('isolated grounding opt-in with native Search off: current voice query and result only',async t=>{
 const f=fixture(),lookups=[],logs=[];t.after(()=>f.controller.abort());
 const groundedLookup=async topic=>{lookups.push(topic);return {ok:true,grounded:true,text:'fixture answer',sources:['example.org']};};
 const running=f.start({groundedLookup,search:false,localWaitMs:5,reportDisplay:code=>logs.push(code)});
 f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 assert.ok(f.socket.sent[0].setup.tools.at(-1).functionDeclarations.some(d=>d.name==='ground_public_search'));
 assert.ok(!setupMessage({search:true,groundedLookup:true}).setup.tools.at(-1).functionDeclarations.some(d=>d.name==='ground_public_search'));
 assert.ok(!setupMessage().setup.tools.at(-1).functionDeclarations.some(d=>d.name==='ground_public_search'));
 const call=(id,args={})=>f.socket.message({toolCall:{functionCalls:[{id,name:'ground_public_search',args}]}});
 call('no-speech');await until(()=>f.socket.sent.some(x=>x.toolResponse?.functionResponses[0]?.id==='no-speech'));assert.deepEqual(lookups,[]);
 f.audio.input(loud);f.socket.message({serverContent:{inputTranscription:{text:'京都の観光を検索して結果を教えて',finished:true}}});
 call('actual');await until(()=>lookups.length===1);assert.equal(lookups[0],'京都の観光');
 await until(()=>f.socket.sent.some(x=>x.toolResponse?.functionResponses[0]?.id==='actual'));
 assert.deepEqual(f.socket.sent.find(x=>x.toolResponse?.functionResponses[0]?.id==='actual').toolResponse.functionResponses[0].response.result,{ok:true,grounded:true,text:'fixture answer',sources:['example.org']});
 assert.ok(logs.includes('public-grounding-result-ok'));assert.doesNotMatch(JSON.stringify(logs),/京都|fixture answer/);
 f.controller.abort();await running;
});

test('grounded search waits for late stable single current ASR without finished, including additional current audio',async t=>{
 const f=fixture(),lookups=[],logs=[];t.after(()=>f.controller.abort());
 const running=f.start({search:false,groundedLookup:async topic=>{lookups.push(topic);return {ok:true,grounded:true,text:'fixture',sources:['example.org']};},publicSearchWaitMs:300,publicSearchSettleMs:20,reportDisplay:code=>logs.push(code)});
 f.socket.open();f.socket.message({setupComplete:{}});await until(()=>f.audio.input);
 const call=id=>f.socket.message({toolCall:{functionCalls:[{id,name:'ground_public_search',args:{}}]}});
 const result=id=>f.socket.sent.find(x=>x.toolResponse?.functionResponses[0]?.id===id);
 // Tool call precedes transcript, and raw audio continues inside one utterance.
 f.audio.input(loud);call('late');await delay(40);assert.deepEqual(lookups,[]);
 f.socket.message({serverContent:{inputTranscription:{text:'川口の天気を検索して結果を教えてください。'}}});
 f.audio.input(loud);f.audio.input(loud);
 await until(()=>result('late'));assert.deepEqual(lookups,['川口の天気']);
 assert.equal(result('late').toolResponse.functionResponses[0].response.result.grounded,true);
 assert.ok(logs.includes('public-search-gate-stable-current'));
 call('duplicate');await until(()=>result('duplicate'));assert.equal(lookups.length,1);
 f.socket.message({serverContent:{turnComplete:true}});await tick();
 // Fresh turn starts with partial/negative speech: no query is sent.
 f.audio.input(loud);call('negated');
 f.socket.message({serverContent:{inputTranscription:{text:'川口の天気を検索して結果を教えてください。',finished:false}}});
 f.socket.message({serverContent:{inputTranscription:{text:'川口の天気を検索しないでください。',finished:true}}});
 await until(()=>result('negated'));assert.equal(lookups.length,1);
 f.socket.message({serverContent:{turnComplete:true}});await tick();
 // Old call cannot borrow a new activity/utterance.
 f.audio.input(loud);call('old');await delay(10);
 f.socket.message({voiceActivity:{type:'ACTIVITY_START'}});f.audio.input(loud);
 f.socket.message({serverContent:{inputTranscription:{text:'京都の天気を検索して結果を教えてください。'}}});
 await until(()=>result('old'));assert.equal(lookups.length,1);
 assert.doesNotMatch(JSON.stringify(logs),/川口|京都|fixture/);
 f.controller.abort();await running;
});
