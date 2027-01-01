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
