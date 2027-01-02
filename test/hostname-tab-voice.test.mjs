import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {capabilityClient,exactHostTabSelection,permitLocalRequest,authorizedHostSelection} from '../capabilities.mjs';
import {runCall,setupMessage} from '../live.mjs';
const phrase='time.isのタブに切り替えて',args={host:'time.is'},caps={browserTabs:true};
test('exact hostname plus positive tab switch only, no URL/private/IP/ambiguous site inference',()=>{
 for(const p of [phrase,'ＴＩＭＥ．ＩＳのタブに切り替えてください','time.is タブへ移動して','Time is にタブに切り替えてください。','time dot is のタブに切り替えて','time ドット isのタブに切り替えて','タイムイズのタブに切り替えて','タイム ドット イズにタブに移動して','タイムイズに切り替えて','time.isへ切り替えてください'])assert.deepEqual(exactHostTabSelection(p),args,p);
 for(const p of ['time.isを開いて','知らないサイトのタブに切り替えて','time is and example orgのタブに切り替えて','ホームページのタブに切り替えて','time.isとexample.orgのタブに切り替えて','time.isのタブに切り替えないで','https://time.is/のタブに切り替えて','time.is/pathのタブに切り替えて','127.0.0.1のタブに切り替えて','private.localのタブに切り替えて','time.is?token=xのタブに切り替えて','time.isのタブに切り替えて別のページを開いて','もしtime.isのタブに切り替えて'])assert.equal(exactHostTabSelection(p),null,p);
 assert.ok(permitLocalRequest('select_browser_tab_by_host',args,phrase));
 assert.deepEqual(exactHostTabSelection('YouTubeのタブに切り替えて'),{host:'youtube'});
 assert.deepEqual(exactHostTabSelection('ユーチューブのタブに切り替えて'),{host:'youtube'});
 assert.deepEqual(authorizedHostSelection({host:'www.youtube.com'},'YouTubeのタブに切り替えて'),{host:'youtube'});
 assert.equal(authorizedHostSelection({host:'other.com'},'YouTubeのタブに切り替えて'),null);
 assert.deepEqual(authorizedHostSelection({host:'time.is'},'に切り替えてください。'),args);
 assert.deepEqual(authorizedHostSelection(args,'切り替えてください。'),args);
 assert.deepEqual(authorizedHostSelection(args,'タイムズに切り替えてください。'),args);
 assert.deepEqual(authorizedHostSelection(args,'台湾に切り替えてください。'),args);
 for(const p of ['ホームに切り替えて','知らないサイトに切り替えて','他のタブに切り替えて','前の話のサイトに切り替えて','もし台湾に切り替えて','台湾に切り替えないで'])assert.equal(authorizedHostSelection(args,p),null,p);
 assert.deepEqual(authorizedHostSelection({host:'example.org'},'エグザンプルのタブに切り替えてください。'),{host:'example.org'});
 for(const p of ['切り替えないでください','に切り替えないで','に切り替えてから別のサイトを開いて','前の話のサイトを開いて','もしに切り替えてください','タブを開いて'])assert.equal(authorizedHostSelection(args,p),null,p);
 for(const host of ['private.local','time.is/path','https://time.is','127.0.0.1','localhost','home'])assert.equal(authorizedHostSelection({host},'に切り替えてください。'),null,host);
 assert.equal(permitLocalRequest('select_browser_tab_by_host',{host:'example.org'},phrase),false);
 assert.equal(permitLocalRequest('select_browser_tab_by_host',{host:'time.is',number:1},phrase),false);
 assert.match(setupMessage({capabilities:caps}).setup.systemInstruction.parts[0].text,/select_browser_tab_by_host/);
});
function fake(tabs){
 const calls=[];
 const local=capabilityClient({available:()=>true,dev:{discover:async()=>false},github:{discover:()=>false},merger:{discover:()=>false},execImpl:async(_file,argv)=>{
  calls.push(argv);
  return {stdout:JSON.stringify(argv[0]==='discover'?{ok:true,browserTabs:true}:argv[0]==='list-tabs'?{ok:true,tabs:tabs.rows}:argv[0]==='select-tab'?{ok:true,focused:Number(argv[1])}:{ok:false})};
 }});
 return {local,calls};
}
test('helper resolves unique exact registered host, duplicate/missing refuses and never opens',async()=>{
 const tabs={rows:[{number:1,host:'example.org'},{number:7,host:'time.is'}]},f=fake(tabs);
 assert.deepEqual(await f.local.run('select_browser_tab_by_host',args,caps),{ok:true,focused:7,host:'time.is'});
 assert.deepEqual(f.calls,[['list-tabs'],['select-tab','7']]);
 tabs.rows.push({number:8,host:'time.is'});
 assert.deepEqual(await f.local.run('select_browser_tab_by_host',args,caps),{ok:false,status:'ambiguous_host',numbers:[7,8]});
 tabs.rows=[{number:1,host:'wtime.is'}];
 assert.deepEqual(await f.local.run('select_browser_tab_by_host',args,caps),{ok:false,status:'host_not_found',numbers:[]});
 await assert.rejects(f.local.run('select_browser_tab_by_host',{host:'time.is/path'},caps),/hostname/);
 await assert.rejects(f.local.run('select_browser_tab_by_host',args,{}),/unavailable/);
 assert.deepEqual(f.calls,[['list-tabs'],['select-tab','7'],['list-tabs'],['list-tabs']]);
});
const until=async f=>{for(let i=0;i<1000;i++){if(f())return;await delay(1);}throw Error('Timeout');};
class Socket extends EventTarget{
 readyState=0;bufferedAmount=0;sent=[];
 open(){this.readyState=1;this.dispatchEvent(new Event('open'));}
 send(s){this.sent.push(JSON.parse(s));}
 message(v){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(v)}));}
 close(){this.readyState=3;this.dispatchEvent(new Event('close'));}
}
test('Bidi exact hostname tool call and deterministic no-call fallback; duplicate offers numbers without switching',async t=>{
 const socket=new Socket(),controller=new AbortController(),codes=[],captions=[];
 const audio={start(cb){this.input=cb;},play(){},flush(){},close(){}},client={status:async()=>{},patch:async v=>{if(v.caption)captions.push(v.caption);},tool:async()=>{throw Error('not display');}};
 const tabs={rows:[{number:7,host:'time.is'}]},f=fake(tabs);
 const running=runCall({key:'test_key',client,audio,connect:()=>socket,signal:controller.signal,capabilities:caps,local:f.local,localWaitMs:25,reportDisplay:c=>codes.push(c)});
 t.after(()=>controller.abort());socket.open();socket.message({setupComplete:{}});await until(()=>audio.input);
 const mic=()=>audio.input(Buffer.from([0,16,0,16])),input=text=>socket.message({serverContent:{inputTranscription:{text}}}),next=()=>socket.message({serverContent:{turnComplete:true}});
 const call=async(id,a,after)=>{socket.message({toolCall:{functionCalls:[{id,name:'select_browser_tab_by_host',args:a}]}});after();await until(()=>socket.sent.some(m=>m.toolResponse?.functionResponses?.some(r=>r.id===id)));return socket.sent.find(m=>m.toolResponse?.functionResponses?.some(r=>r.id===id)).toolResponse.functionResponses[0].response;};
 const asr='Time is にタブに切り替えてください。';
 mic();input(asr);assert.equal((await call('tool',args,()=>{mic();mic();next();})).result.focused,7);
 mic();input(asr);mic();mic();next();await until(()=>codes.includes('browser-local-select-host-fallback-ok'));
 assert.deepEqual(f.calls,[['list-tabs'],['select-tab','7'],['list-tabs'],['select-tab','7']]);
 tabs.rows.push({number:8,host:'time.is'});mic();input(phrase);next();await until(()=>captions.some(c=>c.includes('7、8')));
 assert.equal(f.calls.filter(x=>x[0]==='select-tab').length,2);
 mic();input(phrase);assert.ok((await call('wrong',{host:'example.org'},next)).error);
 mic();input('time.isのタブに切り替えないで');next();await delay(10);
 assert.equal(f.calls.filter(x=>x[0]==='select-tab').length,2);
 assert.ok(codes.includes('browser-local-select-host-ambiguous'));assert.ok(codes.includes('browser-local-select-host-intent-rejected'));
 tabs.rows=[{number:7,host:'time.is'}];
 mic();input('に切り替えてください。');assert.equal((await call('elided',args,next)).result.focused,7);
 mic();input('切り替えてください。');assert.equal((await call('bare',args,next)).result.focused,7);
 mic();input('タイムズに切り替えてください。');assert.equal((await call('kana',args,next)).result.focused,7);
 mic();input('台湾に切り替えてください。');assert.equal((await call('han',args,()=>{mic();next();})).result.focused,7);
 assert.deepEqual(f.calls.filter(x=>x[0]==='select-tab').at(-1),['select-tab','7']);
 controller.abort();await running;
});

test('site labels and omitted www match only one actual registered host',async()=>{
 const tabs={rows:[{number:11,host:'www.youtube.com'}]},f=fake(tabs);
 assert.deepEqual(await f.local.run('select_browser_tab_by_host',{host:'youtube.com'},caps),{ok:true,focused:11,host:'www.youtube.com'});
 assert.deepEqual(await f.local.run('select_browser_tab_by_host',{host:'youtube'},caps),{ok:true,focused:11,host:'www.youtube.com'});
 tabs.rows.push({number:12,host:'youtube.net'});
 assert.deepEqual(await f.local.run('select_browser_tab_by_host',{host:'youtube'},caps),{ok:false,status:'ambiguous_host',numbers:[11,12]});
 assert.equal(f.calls.filter(x=>x[0]==='select-tab').length,2);
});
test('model-supplied suffix never collapses ambiguous spoken site label; no-call uses same catalog',async t=>{
 const socket=new Socket(),controller=new AbortController(),codes=[],captions=[];
 const audio={start(cb){this.input=cb;},play(){},flush(){},close(){}},client={status:async()=>{},patch:async v=>{if(v.caption)captions.push(v.caption);},tool:async()=>{throw Error('not display');}};
 const tabs={rows:[{number:11,host:'www.youtube.com'},{number:12,host:'youtube.net'}]},f=fake(tabs);
 const running=runCall({key:'test_key',client,audio,connect:()=>socket,signal:controller.signal,capabilities:caps,local:f.local,localWaitMs:25,reportDisplay:c=>codes.push(c)});
 t.after(()=>controller.abort());socket.open();socket.message({setupComplete:{}});await until(()=>audio.input);
 const mic=()=>audio.input(Buffer.from([0,16,0,16])),input=text=>socket.message({serverContent:{inputTranscription:{text}}}),next=()=>socket.message({serverContent:{turnComplete:true}});
 mic();input('YouTubeのタブに切り替えて');socket.message({toolCall:{functionCalls:[{id:'label',name:'select_browser_tab_by_host',args:{host:'youtube.com'}}]}});mic();next();
 await until(()=>socket.sent.some(m=>m.toolResponse?.functionResponses?.some(r=>r.id==='label')));
 const r=socket.sent.find(m=>m.toolResponse?.functionResponses?.some(r=>r.id==='label')).toolResponse.functionResponses[0].response;
 assert.deepEqual(r.result,{ok:false,status:'ambiguous_host',numbers:[11,12]});assert.equal(f.calls.some(x=>x[0]==='select-tab'),false);
 tabs.rows=[{number:11,host:'www.youtube.com'}];mic();input('ユーチューブのタブに切り替えて');mic();next();await until(()=>codes.includes('browser-local-select-host-fallback-ok'));
 assert.deepEqual(f.calls.filter(x=>x[0]==='select-tab'),[['select-tab','11']]);controller.abort();await running;
});
