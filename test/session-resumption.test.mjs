import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {CALL_MAX_MS,CONNECTION_MAX_MS,runCall,runProvider,setupMessage} from '../live.mjs';
const heard=Buffer.from([0,16,0,16]);
const wait=async check=>{for(let i=0;i<1000;i++){if(check())return;await delay(1);}throw Error('Timed out');};
class Socket extends EventTarget{
  readyState=0;bufferedAmount=0;sent=[];
  open(){this.readyState=1;this.dispatchEvent(new Event('open'));}
  send(wire){const value=JSON.parse(wire);this.sent.push(value);this.receive?.(value);}
  message(value){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(value)}));}
  close(code){this.readyState=3;const event=new Event('close');Object.defineProperty(event,'code',{value:code});this.dispatchEvent(event);}
}
function fixture(extra={}){
  const sockets=[],audio=[],log=[],captions=[],tools=[],states=[];
  const controller=new AbortController();
  const client={status:async(...args)=>states.push(args),patch:async x=>{if(x.caption)captions.push(x.caption);},
    tool:async(name,args)=>{tools.push({name,args});return {ok:true};}};
  const opts={key:'fixture',client,signal:controller.signal,reportDisplay:code=>log.push(code),setupMs:500,idleMs:500,
    connect:()=>{const socket=new Socket();sockets.push(socket);return socket;},
    audioFactory:()=>{const value={start(cb){this.input=cb;},close(){this.closed=true;},play(){},flush(){}};audio.push(value);return value;},...extra};
  const ready=async index=>{await wait(()=>sockets[index]);const socket=sockets[index];socket.open();socket.message({setupComplete:{}});await wait(()=>audio[index]?.input);return socket;};
  return {sockets,audio,log,captions,tools,states,controller,client,opts,ready,start:()=>runCall(opts)};
}
const checkpoint=(socket,value)=>socket.message({sessionResumptionUpdate:{resumable:true,newHandle:value}});
const completed=(socket,text='準備できました。')=>socket.message({serverContent:{outputTranscription:{text},turnComplete:true}});

test('normal cap is 60 minutes and setup enables compression plus official resume handle',()=>{
  assert.equal(CALL_MAX_MS,3600000);assert.ok(CONNECTION_MAX_MS<CALL_MAX_MS);
  assert.deepEqual(setupMessage().setup.contextWindowCompression,{slidingWindow:{}});
  assert.deepEqual(setupMessage().setup.sessionResumption,{});
  assert.deepEqual(setupMessage({resumeHandle:'opaque-fixture'}).setup.sessionResumption,{handle:'opaque-fixture'});
});

test('short connection boundary preserves the latest recipe turn through the provider entry point',async()=>{
  const f=fixture({connectionMs:30,maxMs:1000});
  // A mock provider stores conversation state exclusively on its side, keyed
  // by opaque handle. No transcript or old audio is supplied by the client
  // on the second socket. The next answer depends on the preceding turn.
  const checkpoints=new Map(),expected='のし鶏、次は弱火で7分。';
  let press=true,waits=0;
  const client={...f.client,mic:async(...args)=>f.states.push(['mic',...args]),overlay:async()=>({buttons:[{id:'microphone'}]}),
    wait:async signal=>{await delay(2,undefined,{signal});waits++;if(press){press=false;return {id:'microphone'};}return {};}};
  const running=runProvider({key:'fixture',client,signal:f.controller.signal,retryMs:1,connectionMs:30,
    reportDisplay:f.opts.reportDisplay,local:{discover:async()=>({})},
    call:args=>runCall({...f.opts,...args,maxMs:1000,connect:f.opts.connect,audioFactory:f.opts.audioFactory})});
  try{
    await wait(()=>f.sockets[0]);const first=f.sockets[0];
    first.receive=value=>{
      if(value.realtimeInput?.audio){
        first.message({serverContent:{inputTranscription:{text:'のし鶏を作っています。次は弱火で7分ですね。'},outputTranscription:{text:expected},turnComplete:true}});
        checkpoints.set('opaque-latest',expected);checkpoint(first,'opaque-latest');
      }
    };
    await f.ready(0);f.audio[0].input(heard);await wait(()=>f.captions.includes(expected));
    await wait(()=>f.sockets[1]);const second=f.sockets[1];
    assert.equal(first.readyState,3);assert.equal(f.audio[0].closed,true);
    let restored;
    second.receive=value=>{
      if(value.setup)restored=checkpoints.get(value.setup.sessionResumption.handle);
      if(value.realtimeInput?.audio)completed(second,restored??'不明です。');
    };
    await f.ready(1);
    assert.equal(second.sent.length,1,'no audio, transcript or tool replay on setup');
    assert.deepEqual(second.sent[0].setup.sessionResumption,{handle:'opaque-latest'});
    assert.equal(restored,expected);
    const before=f.captions.filter(x=>x===expected).length;
    f.audio[1].input(heard);await wait(()=>f.captions.filter(x=>x===expected).length===before+1);
    assert.ok(f.log.includes('session-connection-limit'));assert.ok(f.log.includes('session-resumed'));
    assert.equal(f.log.some(x=>x.includes('opaque')||x.includes('のし鶏')),false);
    assert.equal(f.states.filter(x=>x[0]==='idle').length,1,'no idle reset or second microphone press');
    assert.ok(waits>=1);
  }finally{f.controller.abort();await running;}
});

test('GoAway during an ongoing turn waits for a new completed checkpoint, never reuses stale state',async()=>{
  const f=fixture(),running=f.start();
  try{
    const socket=await f.ready(0);checkpoint(socket,'stale');
    f.audio[0].input(heard);
    socket.message({sessionResumptionUpdate:{resumable:false}});
    socket.message({goAway:{timeLeft:'2s'}});
    await wait(()=>f.log.includes('session-goaway'));
    assert.equal(f.sockets.length,1);
    completed(socket,'直前の手順は混ぜること。');
    checkpoint(socket,'latest');
    await wait(()=>f.sockets[1]);const next=await f.ready(1);
    assert.deepEqual(next.sent[0].setup.sessionResumption,{handle:'latest'});
    assert.ok(f.log.includes('session-resume-checkpoint'));
  }finally{f.controller.abort();await running;}
});

test('unsafe missing or invalid latest checkpoint leaves the user in control, not a fresh automatic call',async()=>{
  for(const mode of ['no-handle','stale','incomplete-tool','explicit-close','idle','quota','transport-in-turn']){
    const f=fixture({idleMs:mode==='idle'?20:500}),running=f.start();
    const socket=await f.ready(0);
    if(mode!=='no-handle')checkpoint(socket,'old');
    if(mode==='stale'||mode==='transport-in-turn')f.audio[0].input(heard);
    if(mode==='incomplete-tool')socket.message({toolCall:{functionCalls:[{id:'pending',name:'show_kpi',args:{title:'x'}}]}});
    if(mode==='explicit-close')f.controller.abort();
    else if(mode==='quota')socket.close(1011);
    else if(mode==='transport-in-turn')socket.close(1006);
    else if(mode!=='idle')socket.message({goAway:{}});
    await running;
    assert.equal(f.sockets.length,1,mode);
    assert.equal(f.audio[0].closed,true,mode);
  }
});

test('a clean transport loss resumes once and prevents duplicate tool execution from previous connection',async()=>{
  const f=fixture(),running=f.start();
  try{
    const socket=await f.ready(0);
    const tool={id:'same-id',name:'show_kpi',args:{title:'first'}};
    socket.message({toolCall:{functionCalls:[tool]}});await wait(()=>socket.sent.length===2);
    completed(socket);checkpoint(socket,'safe');await delay(5);
    socket.dispatchEvent(new Event('error'));socket.close(1006);
    const next=await f.ready(1);
    assert.deepEqual(next.sent[0].setup.sessionResumption,{handle:'safe'});
    next.message({toolCall:{functionCalls:[tool]}});
    await wait(()=>next.sent.length===2);
    assert.equal(f.tools.length,1);
    assert.match(next.sent[1].toolResponse.functionResponses[0].response.error,/already seen/);
    assert.ok(f.log.includes('session-transport-reconnect'));
  }finally{f.controller.abort();await running;}
});

test('logical deadline does not reset after a successful reconnect',async()=>{
  const f=fixture({connectionMs:50,maxMs:180}),running=f.start();
  try{
    const socket=await f.ready(0);checkpoint(socket,'first');
    const second=await f.ready(1);assert.deepEqual(second.sent[0].setup.sessionResumption,{handle:'first'});
    await running;
    assert.equal(f.sockets.length,2);
    assert.ok(f.log.includes('session-end-max'));
    assert.equal(second.readyState,3);
  }finally{f.controller.abort();await running;}
});

test('short reconnect cannot extend the inactivity deadline',async()=>{
  let now=1000;
  const f=fixture({connectionMs:10,maxMs:500,idleMs:40,now:()=>now}),running=f.start();
  try{
    const socket=await f.ready(0);checkpoint(socket,'prior');
    now=1020;
    const second=await f.ready(1);
    now=1050;
    await running;
    assert.ok(f.log.includes('session-end-idle'));
    assert.equal(second.readyState,3);
  }finally{f.controller.abort();await running;}
});

test('no official handle: completed conversation is seeded as user-only data, never as a tool or fresh utterance',async()=>{
  const f=fixture({connectionMs:25,maxMs:3000,idleMs:2500}),running=f.start();
  try{
    const first=await f.ready(0),record='のし鶏、直前は弱火で7分。';
    first.message({serverContent:{inputTranscription:{text:'のし鶏を作っています。弱火で7分'},outputTranscription:{text:record},turnComplete:true}});
    first.message({sessionResumptionUpdate:{resumable:false}});
    await wait(()=>f.captions.includes(record));
    f.audio[0].input(heard);
    await wait(()=>f.sockets[1]);const second=f.sockets[1];
    assert.equal(first.readyState,3);assert.equal(f.audio[0].closed,true);
    second.open();second.message({setupComplete:{}});
    await wait(()=>second.sent.some(m=>m.clientContent));
    await wait(()=>f.audio[1]?.input);
    assert.deepEqual(second.sent[0].setup.sessionResumption,{});assert.ok(second.sent[0].setup.tools[0].functionDeclarations.length);
    assert.equal(second.sent[0].setup.historyConfig,undefined);
    const seed=second.sent[1].clientContent;
    assert.equal(seed.turnComplete,false,'quoted context never triggers generation');assert.equal(seed.turns.length,1);assert.equal(seed.turns[0].role,'user');
    const contents=JSON.parse(seed.turns[0].parts[0].text.split('Historical conversation (JSON): ')[1]);
    assert.equal(contents.at(-1).assistant,record);assert.match(contents.at(-1).user,/のし鶏/);
    const historicalTool={id:'replay-new-id',name:'show_kpi',args:{title:'should not be shown'}};
    second.message({toolCall:{functionCalls:[historicalTool]}});
    await wait(()=>second.sent.some(m=>m.toolResponse));
    assert.equal(f.tools.length,0);assert.match(second.sent.at(-1).toolResponse.functionResponses[0].response.error,/not a new user request/);
    second.message({serverContent:{outputTranscription:{text:'READY'},modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:'ABAAEA=='}}]},turnComplete:true}});
    await wait(()=>f.audio[1]?.input);
    assert.ok(!f.captions.includes('READY'),'seed speech is not shown');
    assert.ok(!second.sent.some(m=>m.contextUpdate),'normal tools are declared on the initial setup');
    f.audio[1].input(heard); // even background energy does not authorize a tool
    second.message({toolCall:{functionCalls:[{...historicalTool,id:'late-replay'}]}});
    await wait(()=>second.sent.filter(m=>m.toolResponse).length===2);
    assert.equal(f.tools.length,0,'no stale execution before fresh provider speech evidence');
    f.audio[1].input(Buffer.alloc(4));
    second.message({voiceActivity:{type:'ACTIVITY_START',audioOffset:'0s'}});
    second.message({serverContent:{inputTranscription:{text:'次は何でしたか'},outputTranscription:{text:contents.at(-1).assistant},turnComplete:true}});
    await wait(()=>f.captions.filter(x=>x===record).length===2);
    assert.ok(f.log.includes('session-handle-unavailable'));
    assert.ok(f.log.includes('session-history-fallback'));assert.ok(f.log.includes('session-history-context-sent'));
    assert.ok(!f.log.some(x=>x.includes('のし鶏')));
  }finally{f.controller.abort();await running;}
});

test('GoAway fallback omits unfinished turns and bounds the completed-text record',async()=>{
  const f=fixture({maxMs:3000,idleMs:2500}),running=f.start();
  try{
    const first=await f.ready(0);
    for(let i=0;i<10;i++)first.message({serverContent:{inputTranscription:{text:'手順'+i},outputTranscription:{text:'完了した手順'+i+'。'},turnComplete:true}});
    await wait(()=>f.captions.includes('完了した手順9。'));
    first.message({serverContent:{inputTranscription:{text:'未完了発話は含めない'}}});
    first.message({goAway:{timeLeft:'0.5s'}});
    await wait(()=>f.sockets[1]);const second=f.sockets[1];second.open();second.message({setupComplete:{}});
    await wait(()=>second.sent.some(m=>m.clientContent));
    const payload=second.sent.at(-1).clientContent.turns[0].parts[0].text.split('Historical conversation (JSON): ')[1],history=JSON.parse(payload);
    assert.ok(history.length<=6);assert.ok(payload.length<=6000);
    assert.ok(payload.includes('完了した手順9'));assert.ok(!payload.includes('未完了発話'));assert.ok(!payload.includes('完了した手順0'));
    assert.ok(f.log.includes('session-history-incomplete-omitted'));
    second.message({serverContent:{turnComplete:true}});await wait(()=>f.audio[1]?.input);
  }finally{f.controller.abort();await running;}
});

test('fallback setup timeout keeps the microphone off and never starts more connections',async()=>{
  const f=fixture({connectionMs:10,maxMs:2000,idleMs:1800,setupMs:500}),running=f.start();
  const first=await f.ready(0);
  first.message({serverContent:{inputTranscription:{text:'料理'},outputTranscription:{text:'次は7分。'},turnComplete:true}});
  await wait(()=>f.sockets[1]);const second=f.sockets[1];second.open();
  assert.equal(f.audio[1].input,undefined);
  await assert.rejects(running,error=>error.resumeUnavailable===true);
  assert.equal(f.sockets.length,2);assert.equal(f.audio[1].input,undefined);
});
