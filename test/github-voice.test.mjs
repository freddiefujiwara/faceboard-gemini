import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {permitGithubRead,githubReadClient} from '../gh-read.mjs';
import {setupMessage,runCall} from '../live.mjs';
const repository='freddiefujiwara/faceboard-gemini',args={repository,operation:'pr_view',id:'30'};
const phrase='フェイスボード、ジェミニのPR30の状態って教えてください';
test('known Japanese repo alias, exact PR number and read-only scope',()=>{
 for(const text of [phrase,'페이스포드 Gemini のプルリクエスト 30番の状態を教えてください。','フェイスボードゼミニの PR 30の状態を教えてください。','フェイスボードジェミニのピーアール３０の状態を教えて','フェースボード・ジェミニ PR 30 を確認して'])assert.equal(permitGithubRead(args,text),true,text);
 for(const text of ['フェイスボードセットアップのPR30を教えて','フェイスボードジェミニのPR31と30分の状況を教えて','フェイスボードジェミニのPR30とPR31を確認して','フェイスボードジェミニとフェイスボードセットアップのPR30を確認して','フェイスボードジェミニのPR30をマージして結果を教えて','フェイスボードゼミニのPR30をマージして結果を教えて','フェイスボードジェミニのPR30は読まないで','フェイスボードジェミニのPR300を確認して'])assert.equal(permitGithubRead(args,text),false,text);
 const caps={githubRead:true};
 assert.match(setupMessage({capabilities:caps}).setup.systemInstruction.parts[0].text,/call github_read/);
 assert.doesNotMatch(setupMessage({capabilities:caps,search:true}).setup.systemInstruction.parts[0].text,/call github_read/);
 assert.doesNotMatch(setupMessage({}).setup.systemInstruction.parts[0].text,/call github_read/);
});
const until=async f=>{for(let i=0;i<1000;i++){if(f())return;await delay(1);}throw Error('Timeout');};
class Socket extends EventTarget{
 readyState=0;bufferedAmount=0;sent=[];
 open(){this.readyState=1;this.dispatchEvent(new Event('open'));}
 send(s){this.sent.push(JSON.parse(s));}
 message(v){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(v)}));}
 close(){this.readyState=3;this.dispatchEvent(new Event('close'));}
}
test('Bidi voice entry point: exact Japanese request reaches fake GH CLI and reports actual MERGED result',async t=>{
 const socket=new Socket(),controller=new AbortController(),codes=[],calls=[];
 const audio={start(cb){this.input=cb;},play(){},flush(){},close(){}},client={status:async()=>{},patch:async()=>{},tool:async()=>{throw Error('not display');}};
 const gh=githubReadClient({available:()=>true,repositories:()=>new Set([repository]),execImpl:async(file,argv)=>{calls.push(argv);return {stdout:JSON.stringify(argv[0]==='repo'?{nameWithOwner:repository,isPrivate:false,visibility:'PUBLIC',defaultBranchRef:{name:'main'},isArchived:false}:{number:30,title:'Fix',state:'MERGED',isDraft:false,body:'Completed',mergeStateStatus:'CLEAN',reviewDecision:'APPROVED',additions:1,deletions:0,changedFiles:1})};}});
 const local={run:async(name,a)=>{assert.equal(name,'github_read');return gh.run(a);}};
 const running=runCall({key:'test_key',client,audio,connect:()=>socket,signal:controller.signal,capabilities:{githubRead:true},local,localWaitMs:20,reportDisplay:c=>codes.push(c)});
 t.after(()=>controller.abort());socket.open();socket.message({setupComplete:{}});await until(()=>audio.input);
 const call=async id=>{const n=socket.sent.length;socket.message({toolCall:{functionCalls:[{id,name:'github_read',args}]}});await until(()=>socket.sent.length>n);return socket.sent.at(-1).toolResponse.functionResponses[0].response;};
 const input=(text,finished)=>socket.message({serverContent:{inputTranscription:{text,finished}}});
 const next=()=>socket.message({serverContent:{turnComplete:true}});
 input(phrase,false);assert.ok((await call('partial')).error);assert.equal(calls.length,0);
 next();input(phrase.replace('30','31'),true);assert.ok((await call('wrong')).error);assert.equal(calls.length,0);
 next();input(phrase,true);const result=await call('legacy');assert.equal(result.result.untrustedMetadata.state,'MERGED');assert.equal(calls.length,2);
 next();socket.message({voiceActivity:{type:'ACTIVITY_START',audioOffset:'1s'}});
 const pending=call('modern');socket.message({voiceActivity:{type:'ACTIVITY_END',audioOffset:'2s'}});
 socket.message({serverContent:{inputTranscription:{text:phrase,startOffset:'1s',endOffset:'2s'}}});
 assert.equal((await pending).result.untrustedMetadata.state,'MERGED');assert.equal(calls.length,4);
 next();socket.message({serverContent:{inputTranscription:{text:phrase}}});assert.ok((await call('missing')).error);assert.equal(calls.length,4);
 next();input(phrase,true);next();await until(()=>codes.includes('github-model-no-tool-call'));assert.equal(calls.length,4);
 controller.abort();await running;
 assert.ok(codes.includes('github-tool-attempt'));assert.ok(codes.includes('github-transcript-no-fresh-audio'));assert.ok(codes.includes('github-intent-rejected'));assert.ok(codes.includes('github-gate-accepted'));assert.ok(codes.includes('github-helper-ok'));assert.ok(!JSON.stringify(codes).includes(phrase));
});
