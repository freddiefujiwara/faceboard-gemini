import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {permitMergeExecute,mergeExplicitCommandDetected} from '../merge-worker.mjs';
import {setupMessage,runCall} from '../live.mjs';
const target={repository:'freddiefujiwara/faceboard-gemini',number:32};
const phrase='フェイスボードハイフンジェミニの、PR32をマージしてください';
test('exact Japanese merge imperative, no scope guessing or generic yes',()=>{
 for(const text of [phrase,'페이스포드 Gemini のプルリクエスト32番をマージしてもらえますか','フェイスボードゼミニのPR32をマージお願いします','フェイスボード・ジェミニのPR３２をマージしてください','faceboard-gemini PR32をマージしてください','フェイスボード ハイフン ジェミニのピーアール32をマージしてください'])assert.equal(permitMergeExecute(target,text),true,text);
 for(const text of ['フェイスボードハイフンセットアップのPR32をマージしてください','フェイスボードハイフンジェミニのPR33をマージしてください','フェイスボードハイフンジェミニのPR3,2をマージしてください','フェイスボードハイフンジェミニのPR3 2をマージしてください','フェイスボードハイフンジェミニのPR32とPR33をマージしてください','フェイスボードハイフンジェミニとセットアップのPR32をマージしてください','フェイスボードハイフンジェミニのPR32をマージしないで','フェイスボードハイフンジェミニのPR32のマージ可否を確認して','「'+phrase+'」と言いました','お願いします','承認しました','フェイスボードハイフンジェミニのPR32を強制マージしてください'])assert.equal(permitMergeExecute(target,text),false,text);
 assert.equal(permitMergeExecute({...target,force:true},phrase),false);assert.equal(mergeExplicitCommandDetected(phrase),true);
 assert.match(setupMessage({capabilities:{mergeWorker:true}}).setup.systemInstruction.parts[0].text,/dedicated merge capability is declared/);
 assert.doesNotMatch(setupMessage({capabilities:{mergeWorker:true},search:true}).setup.systemInstruction.parts[0].text,/dedicated merge capability is declared/);
});
const until=async f=>{for(let i=0;i<1000;i++){if(f())return;await delay(1);}throw Error('Timeout');};
class Socket extends EventTarget{
 readyState=0;bufferedAmount=0;sent=[];
 open(){this.readyState=1;this.dispatchEvent(new Event('open'));}
 send(s){this.sent.push(JSON.parse(s));}
 message(v){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(v)}));}
 close(){this.readyState=3;this.dispatchEvent(new Event('close'));}
}
test('Bidi exact fresh merge voice gate calls mock approved worker once, denies wrong or missing speech, reports no-call and verified result',async t=>{
 const socket=new Socket(),controller=new AbortController(),codes=[],calls=[];
 const audio={start(cb){this.input=cb;},play(){},flush(){},close(){}};
 const client={status:async()=>{},patch:async()=>{},tool:async()=>{throw Error('not display');}};
 let operatorApproved=false;
 const local={run:async(name,args,caps,{signal})=>{calls.push({name,args,aborted:signal.aborted});if(!operatorApproved)return {ok:false,status:'approval_or_preflight_denied'};operatorApproved=false;return {ok:true,status:'remote_merge_verified',mergeCommitSha:'a'.repeat(40)};}};
 const running=runCall({key:'test_key',client,audio,connect:()=>socket,signal:controller.signal,capabilities:{mergeWorker:true},local,approvedWaitMs:60,reportDisplay:c=>codes.push(c)});
 t.after(()=>controller.abort());socket.open();socket.message({setupComplete:{}});await until(()=>audio.input);
 const call=async id=>{const n=socket.sent.length;socket.message({toolCall:{functionCalls:[{id,name:'merge_approved_pr',args:target}]}});await until(()=>socket.sent.length>n);return socket.sent.at(-1).toolResponse.functionResponses[0].response;};
 const input=(text,finished)=>socket.message({serverContent:{inputTranscription:{text,finished}}});
 const next=()=>socket.message({serverContent:{turnComplete:true}});
 input(phrase,false);assert.ok((await call('partial')).error);assert.equal(calls.length,0);
 next();input(phrase.replace('32','33'),true);assert.ok((await call('wrong')).error);assert.equal(calls.length,0);
 next();input(phrase,true);assert.equal((await call('unapproved')).result.ok,false);assert.equal(calls.length,1);
 next();input(phrase,true);next();await until(()=>codes.includes('merge-voice-model-no-tool-call'));assert.equal(calls.length,1);
 operatorApproved=true;input(phrase,true);assert.equal((await call('legacy')).result.status,'remote_merge_verified');assert.equal(calls.length,2);
 assert.ok((await call('same-turn')).error);assert.equal(calls.length,2);
 next();operatorApproved=true;socket.message({voiceActivity:{type:'ACTIVITY_START',audioOffset:'1s'}});
 const pending=call('modern');socket.message({voiceActivity:{type:'ACTIVITY_END',audioOffset:'2s'}});
 socket.message({serverContent:{inputTranscription:{text:phrase,startOffset:'1s',endOffset:'2s'}}});
 assert.equal((await pending).result.status,'remote_merge_verified');assert.equal(calls.length,3);
 next();await delay(5);operatorApproved=true;audio.input(Buffer.from([0,16,0,16]));input('페이스포드 Gemini のプルリクエスト32番をマージしてもらえますか');assert.equal((await call('unmarked-fresh-current')).result.status,'remote_merge_verified');assert.equal(calls.length,4);
 next();await delay(5);input(phrase);assert.ok((await call('unmarked-no-mic')).error);assert.equal(calls.length,4);
 next();await delay(5);audio.input(Buffer.from([0,16,0,16]));input(phrase.replace('32','33'));assert.ok((await call('unmarked-wrong-target')).error);assert.equal(calls.length,4);
 next();await delay(5);audio.input(Buffer.from([0,16,0,16]));input(phrase);audio.input(Buffer.from([0,16,0,16]));assert.ok((await call('unmarked-new-audio')).error);assert.equal(calls.length,4);
 next();input(phrase,false);const n=socket.sent.length;socket.message({toolCall:{functionCalls:[{id:'cancel',name:'merge_approved_pr',args:target}]}});
 socket.message({toolCallCancellation:{ids:['cancel']}});input(phrase,true);await delay(90);
 assert.equal(calls.length,4);assert.equal(socket.sent.length,n);
 controller.abort();await running;
 assert.ok(codes.includes('merge-voice-attempted'));assert.ok(codes.includes('merge-voice-transcript-blocked'));assert.ok(codes.includes('merge-voice-intent-rejected'));assert.ok(codes.includes('merge-voice-gate-accepted'));assert.ok(codes.includes('merge-voice-result-verified'));assert.ok(codes.includes('merge-voice-result-not-verified'));assert.ok(!JSON.stringify(codes).includes(phrase));
 assert.ok(calls.every(c=>c.name==='merge_approved_pr'&&c.aborted===false&&c.args.number===32));
});
