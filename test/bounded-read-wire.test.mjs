import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {runCall} from '../live.mjs';
const repo='freddiefujiwara/faceboard-gemini',github={repository:repo,operation:'pr_view',id:'30'},ghPhrase='フェイスボード、ジェミニのPR30の状態って教えてください',tabPhrase='開いているタブを教えて';
const until=async f=>{for(let i=0;i<1000;i++){if(f())return;await delay(1);}throw Error('Timeout');};
class Socket extends EventTarget{
 readyState=0;bufferedAmount=0;sent=[];
 open(){this.readyState=1;this.dispatchEvent(new Event('open'));}
 send(s){this.sent.push(JSON.parse(s));}
 message(v){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(v)}));}
 close(){this.readyState=3;this.dispatchEvent(new Event('close'));}
}
test('actual Bidi read-only wire: unmarked same-turn fresh audio and tool call followed by turnComplete, no mutation',async t=>{
 const socket=new Socket(),controller=new AbortController(),codes=[],calls=[];
 const audio={start(cb){this.input=cb;},play(){},flush(){},close(){}};
 const client={status:async()=>{},patch:async()=>{},tool:async()=>{throw Error('not display');}};
 const local={run:async(name,args)=>{calls.push({name,args});if(name==='merge_approved_pr')return {ok:false,status:'approval_or_preflight_denied'};return name==='list_browser_tabs'?{ok:true,tabs:[]}:{ok:true,untrustedMetadata:{state:'MERGED'}};}};
 const running=runCall({key:'test_key',client,audio,connect:()=>socket,signal:controller.signal,capabilities:{githubRead:true,browserTabs:true,mergeWorker:true},local,localWaitMs:25,approvedWaitMs:25,reportDisplay:c=>codes.push(c)});
 t.after(()=>controller.abort());socket.open();socket.message({setupComplete:{}});await until(()=>audio.input);
 const mic=()=>audio.input(Buffer.from([0,16,0,16]));
 const input=(text,finished)=>socket.message({serverContent:{inputTranscription:{text,...(finished===undefined?{}:{finished})}}});
 const next=()=>socket.message({serverContent:{turnComplete:true}});
 const call=async(id,name,args,after)=>{socket.message({toolCall:{functionCalls:[{id,name,args}]}});after?.();await until(()=>socket.sent.some(m=>m.toolResponse?.functionResponses?.some(r=>r.id===id)));return socket.sent.find(m=>m.toolResponse?.functionResponses?.some(r=>r.id===id)).toolResponse.functionResponses[0].response;};
 // A finalized flag is not supplied in this observed wire. The actual loud
 // mic input and stable current transcript are still required.
 mic();input(tabPhrase);assert.deepEqual((await call('tabs','list_browser_tabs',{},next)).result,{ok:true,tabs:[]});
 mic();input(ghPhrase);assert.equal((await call('gh','github_read',github,next)).result.untrustedMetadata.state,'MERGED');
 mic();input('페이스포드 Gemini のプルリクエスト 30番の状態を教えてください。');assert.equal((await call('gh-tail','github_read',github,()=>{mic();next();})).result.untrustedMetadata.state,'MERGED');
 assert.equal(calls.length,3);
 // No fresh actual audio, explicit false, revised segments, wrong number,
 // cancellation and new speech in a subsequent turn fail closed.
 input(ghPhrase);assert.ok((await call('no-audio','github_read',github,next)).error);
 mic();input(ghPhrase,false);assert.ok((await call('partial','github_read',github,next)).error);
 mic();input(ghPhrase);input(ghPhrase.replace('30','31'));assert.ok((await call('revised','github_read',github,next)).error);
 mic();input(ghPhrase);assert.ok((await call('late-interim','github_read',github,()=>{socket.message({serverContent:{interimInputTranscription:{text:'別の番号'}}});next();})).error);
 mic();input(ghPhrase.replace('30','31'));assert.ok((await call('wrong','github_read',github,next)).error);
 mic();input('開いているタブを見せないで');assert.ok((await call('negative','list_browser_tabs',{},next)).error);
 mic();input(tabPhrase);assert.ok((await call('cancel','list_browser_tabs',{},()=>{socket.message({toolCallCancellation:{ids:['cancel']}});next();})).error);
 mic();input(ghPhrase);assert.ok((await call('new-speech','github_read',github,()=>{next();mic();input('別の話です');})).error);next();await delay(2);
 mic();input('タブ2に切り替えて');assert.ok((await call('select','select_browser_tab',{number:2},next)).result.ok);
 mic();input('フェイスボードハイフンジェミニのPR30をマージしてください');const refused=await call('merge','merge_approved_pr',{repository:repo,number:30},next);assert.ok(refused.error||refused.result?.ok===false);
 assert.equal(calls.filter(c=>c.name!=='merge_approved_pr').length,4);assert.ok(calls.filter(c=>c.name==='merge_approved_pr').length<=1);
 controller.abort();await running;
 assert.ok(codes.includes('browser-local-list-gate-stable-same-turn'));assert.ok(codes.includes('github-gate-stable-same-turn'));assert.ok(codes.includes('github-gate-ended-same-turn'));assert.ok(codes.includes('github-transcript-revised'));assert.ok(!JSON.stringify(codes).includes(ghPhrase));
});

test('list tolerates a stable same-turn microphone tail but denies new turn audio',async t=>{
 const socket=new Socket(),controller=new AbortController(),codes=[],calls=[];
 const audio={start(cb){this.input=cb;},play(){},flush(){},close(){}},client={status:async()=>{},patch:async()=>{},tool:async()=>{throw Error('not display');}};
 const running=runCall({key:'test_key',client,audio,connect:()=>socket,signal:controller.signal,capabilities:{browserTabs:true},local:{run:async(name,args)=>{calls.push(name);return {ok:true,tabs:[]};}},localWaitMs:40,reportDisplay:c=>codes.push(c)});
 t.after(()=>controller.abort());socket.open();socket.message({setupComplete:{}});await until(()=>audio.input);
 const mic=()=>audio.input(Buffer.from([0,16,0,16])),input=()=>socket.message({serverContent:{inputTranscription:{text:tabPhrase}}}),next=()=>socket.message({serverContent:{turnComplete:true}});
 const call=async(id,after)=>{socket.message({toolCall:{functionCalls:[{id,name:'list_browser_tabs',args:{}}]}});after();await until(()=>socket.sent.some(m=>m.toolResponse?.functionResponses?.some(r=>r.id===id)));return socket.sent.find(m=>m.toolResponse?.functionResponses?.some(r=>r.id===id)).toolResponse.functionResponses[0].response;};
 mic();assert.ok((await call('late',()=>{mic();input();next();})).result.ok);
 mic();input();assert.ok((await call('same-turn-tail',()=>{mic();next();})).result.ok);
 mic();input();assert.ok((await call('new-turn-audio',()=>{next();mic();})).error);
 assert.deepEqual(calls,['list_browser_tabs','list_browser_tabs']);controller.abort();await running;
});

test('explicit home without Search, fixed destination and fresh stable transcript; no-call recovery only home',async t=>{
 const socket=new Socket(),controller=new AbortController(),focused=[],codes=[];
 const audio={start(cb){this.input=cb;},play(){},flush(){},close(){}},client={status:async()=>{},patch:async()=>{},tool:async()=>{throw Error('not display');}};
 const running=runCall({key:'test_key',client,audio,connect:()=>socket,signal:controller.signal,capabilities:{browserTabs:true},focus:async target=>{focused.push(target);return {ok:true,focused:target};},localWaitMs:30,openWaitMs:5,reportDisplay:c=>codes.push(c)});
 t.after(()=>controller.abort());socket.open();socket.message({setupComplete:{}});await until(()=>audio.input);
 const mic=()=>audio.input(Buffer.from([0,16,0,16])),input=text=>socket.message({serverContent:{inputTranscription:{text}}}),next=()=>socket.message({serverContent:{turnComplete:true}});
 const call=async(id,target,after)=>{socket.message({toolCall:{functionCalls:[{id,name:'focus_browser_tab',args:{target}}]}});after?.();await until(()=>socket.sent.some(m=>m.toolResponse?.functionResponses?.some(r=>r.id===id)));return socket.sent.find(m=>m.toolResponse?.functionResponses?.some(r=>r.id===id)).toolResponse.functionResponses[0].response;};
 mic();input('ホームに戻って');assert.equal((await call('home','home',next)).result.focused,'home');
 mic();input('ホームに戻らないで');assert.ok((await call('negative','home',next)).error);
 mic();input('ホームに戻って');assert.ok((await call('external','external',next)).error);
 mic();input('ホームに戻って');next();await until(()=>focused.length===2);
 assert.deepEqual(focused,['home','home']);assert.ok(codes.includes('focus-home-explicit-current'));assert.ok(codes.includes('focus-fallback-ok'));
 controller.abort();await running;
});

test('unmarked numbered selection uses the exact registered public tab number and denies ambiguity, negation, duplicate and newer speech',async t=>{
 const socket=new Socket(),controller=new AbortController(),focused=[],codes=[];
 const audio={start(cb){this.input=cb;},play(){},flush(){},close(){}},client={status:async()=>{},patch:async()=>{},tool:async()=>{throw Error('not display');}};
 const local={run:async(name,args)=>{assert.equal(name,'select_browser_tab');assert.deepEqual(args,{number:1});focused.push(args.number);return {ok:true,focused:args.number};}};
 const running=runCall({key:'test_key',client,audio,connect:()=>socket,signal:controller.signal,capabilities:{browserTabs:true},local,localWaitMs:25,reportDisplay:c=>codes.push(c)});
 t.after(()=>controller.abort());socket.open();socket.message({setupComplete:{}});await until(()=>audio.input);
 const mic=()=>audio.input(Buffer.from([0,16,0,16])),input=(text,finished)=>socket.message({serverContent:{inputTranscription:{text,...(finished===undefined?{}:{finished})}}}),next=()=>socket.message({serverContent:{turnComplete:true}});
 const call=async(id,after,args={number:1})=>{socket.message({toolCall:{functionCalls:[{id,name:'select_browser_tab',args}]}});after?.();await until(()=>socket.sent.some(m=>m.toolResponse?.functionResponses?.some(r=>r.id===id)));return socket.sent.find(m=>m.toolResponse?.functionResponses?.some(r=>r.id===id)).toolResponse.functionResponses[0].response;};
 mic();input('タブ１に切り替えて');assert.equal((await call('select',next)).result.focused,1);
 mic();input('1番のタブに移動して');assert.equal((await call('number-first',next)).result.focused,1);
 for(const [id,text] of [['wrong','タブ2に切り替えて'],['multiple','タブ1とタブ2に切り替えて'],['split','タブ1 0に切り替えて'],['negative','タブ1に切り替えないで'],['conditional','もしタブ1に切り替えて'],['generic','お願いします'],['compound','タブ1に切り替えてサイトを開いて']]){
  mic();input(text);assert.ok((await call(id,next)).error,id);
 }
 input('タブ1に切り替えて');assert.ok((await call('no-mic',next)).error);
 mic();input('タブ1に切り替えて',false);assert.ok((await call('partial',next)).error);
 mic();input('タブ1に切り替えて');assert.ok((await call('cancel',()=>{socket.message({toolCallCancellation:{ids:['cancel']}});next();})).error);
 mic();input('タブ1に切り替えて');assert.equal((await call('same-turn-tail',()=>{mic();next();})).result.focused,1);
 mic();input('タブ1に切り替えて');assert.ok((await call('new-turn-speech',()=>{next();mic();input('別の話です');})).error);next();await delay(3);
 mic();input('タブ1に切り替えて');assert.ok((await call('wrong-args',next,{number:1,url:'https://private.invalid'})).error);
 mic();input('タブ1に切り替えて');assert.equal((await call('one')).result.focused,1);assert.ok((await call('repeat',next)).error);
 assert.deepEqual(focused,[1,1,1,1]);assert.ok(codes.includes('browser-local-select-gate-stable-same-turn'));assert.ok(codes.includes('browser-local-select-intent-rejected'));assert.ok(codes.includes('browser-local-select-transcript-invalid-cancelled'));assert.ok(!JSON.stringify(codes).includes('タブ1'));
 controller.abort();await running;
});

test('numbered selection without model tool call recovers only exact fresh current utterances',async t=>{
 const socket=new Socket(),controller=new AbortController(),focused=[],codes=[];
 const audio={start(cb){this.input=cb;},play(){},flush(){},close(){}},client={status:async()=>{},patch:async()=>{},tool:async()=>{throw Error('not display');}};
 const local={run:async(name,args)=>{assert.equal(name,'select_browser_tab');focused.push(args.number);return {ok:true,focused:args.number};}};
 const running=runCall({key:'test_key',client,audio,connect:()=>socket,signal:controller.signal,capabilities:{browserTabs:true},local,localWaitMs:20,reportDisplay:c=>codes.push(c)});
 t.after(()=>controller.abort());socket.open();socket.message({setupComplete:{}});await until(()=>audio.input);
 const mic=()=>audio.input(Buffer.from([0,16,0,16])),input=(text,finished)=>socket.message({serverContent:{inputTranscription:{text,...(finished===undefined?{}:{finished})}}}),next=()=>socket.message({serverContent:{turnComplete:true}});
 mic();input('タブ一に切り替えてください。');next();await until(()=>focused.length===1);
 mic();input('2番のタブに移動して',true);next();await until(()=>focused.length===2);
 for(const text of ['タブ1に切り替えないで','タブ1とタブ2を見せて','タブ1に切り替えてからサイトを開いて','もしタブ1に切り替えて','タブ1 0に切り替えて']){
  mic();input(text);next();await delay(5);
 }
 input('タブ1に切り替えて');next();await delay(5);
 mic();input('タブ1に切り替えて',false);next();await delay(5);
 mic();input('タブ1に切り替えて');input('タブ2に切り替えて');next();await delay(5);
 mic();input('タブ1に切り替えて');mic();next();await until(()=>focused.length===3);
 mic();input('タブ1に切り替えて');socket.message({toolCall:{functionCalls:[{id:'wrong-number',name:'select_browser_tab',args:{number:2}}]}});next();
 await until(()=>socket.sent.some(m=>m.toolResponse?.functionResponses?.some(r=>r.id==='wrong-number')));
 assert.deepEqual(focused,[1,2,1]);assert.ok(codes.includes('browser-local-select-fallback-ok'));assert.ok(codes.includes('browser-local-select-intent-rejected'));
 controller.abort();await running;
});

test('registered tab and home recover exact provider transcript despite additional mic packets before turnComplete',async t=>{
 const socket=new Socket(),controller=new AbortController(),actions=[],codes=[];
 const audio={start(cb){this.input=cb;},play(){},flush(){},close(){}},client={status:async()=>{},patch:async()=>{},tool:async()=>{throw Error('not display');}};
 const local={run:async(name,args)=>{assert.equal(name,'select_browser_tab');actions.push(args.number);return {ok:true,focused:args.number};}};
 const running=runCall({key:'test_key',client,audio,connect:()=>socket,signal:controller.signal,capabilities:{browserTabs:true},local,focus:async target=>{actions.push(target);return {ok:true,focused:target};},localWaitMs:15,openWaitMs:15,reportDisplay:c=>codes.push(c)});
 t.after(()=>controller.abort());socket.open();socket.message({setupComplete:{}});await until(()=>audio.input);
 const mic=()=>audio.input(Buffer.from([0,16,0,16])),input=(text,finished)=>socket.message({serverContent:{inputTranscription:{text,...(finished===undefined?{}:{finished})}}}),next=()=>socket.message({serverContent:{turnComplete:true}});
 const call=async(id,name,args,extra)=>{socket.message({toolCall:{functionCalls:[{id,name,args}]}});extra?.();await until(()=>socket.sent.some(m=>m.toolResponse?.functionResponses?.some(r=>r.id===id)));return socket.sent.find(m=>m.toolResponse?.functionResponses?.some(r=>r.id===id)).toolResponse.functionResponses[0].response;};
 mic();input('タブ1に切り替えて',true);mic();assert.equal((await call('final','select_browser_tab',{number:1},mic)).result.focused,1);next();await delay(2);
 mic();input('タブ1に切り替えて');mic();assert.equal((await call('unmarked','select_browser_tab',{number:1},mic)).result.focused,1);next();await delay(2);
 mic();input('Faceboardに戻って');mic();assert.equal((await call('home','focus_browser_tab',{target:'home'},mic)).result.focused,'home');next();await delay(2);
 mic();input('Faceboardに戻って');mic();next();await until(()=>actions.length===4);
 mic();input('タブ1に切り替えて');assert.ok((await call('revised','select_browser_tab',{number:1},()=>{mic();input('タブ2に切り替えて');next();})).error);
 mic();input('タブ1に切り替えて');assert.ok((await call('new-turn','select_browser_tab',{number:1},()=>{next();mic();input('やめて');})).error);next();await delay(3);
 assert.deepEqual(actions,[1,1,'home','home']);controller.abort();await running;
});
