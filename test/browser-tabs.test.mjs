import test from 'node:test';
import assert from 'node:assert/strict';
import {capabilityClient,declarationsFor,permitLocalRequest} from '../capabilities.mjs';
import {toolResponse} from '../live.mjs';
const caps={browserTabs:true};
test('tab tools require fresh explicit numbered voice request; no inferred numbers or negations',()=>{
 assert.deepEqual(declarationsFor(caps).map(x=>x.name),['select_browser_tab_by_host','list_browser_tabs','select_browser_tab']);
 assert.equal(declarationsFor({}).length,0);
 for(const utterance of ['タブの一覧を教えて','開いているタブを教えて','今開いてるタブは何？'])assert.equal(permitLocalRequest('list_browser_tabs',{},utterance),true);
 for(const text of ['タブの一覧を表示しないで','こんにちは','タブの一覧は不要'])assert.equal(permitLocalRequest('list_browser_tabs',{},text),false);
 for(const text of ['タブ２に切り替えて','2番のタブに移動して','switch to tab 2'])assert.equal(permitLocalRequest('select_browser_tab',{number:2},text),true);
 for(const text of ['タブ2に切り替えないで','タブ102に切り替えて','タブ2とタブ3を表示して','検索して','2分のタイマーをセットして','タブ番号を聞いて'])assert.equal(permitLocalRequest('select_browser_tab',{number:2},text),false);
 assert.equal(permitLocalRequest('select_browser_tab',{number:2,url:'secret'},'タブ2に切り替えて'),false);
});
test('exact helper argv, stable number, strict result and safe default',async()=>{
 const calls=[];
 const client=capabilityClient({available:()=>true,dev:{discover:async()=>false},execImpl:async(_file,args)=>{
 calls.push(args);return {stdout:JSON.stringify(args[0]==='discover'?{ok:true,browserTabs:true}:args[0]==='list-tabs'?{ok:true,tabs:[{number:2,host:'example.org'}]}:{ok:true,focused:2})};
 }});
 assert.equal((await client.discover()).browserTabs,true);
 assert.deepEqual(await client.run('list_browser_tabs',{},caps),{ok:true,tabs:[{number:2,host:'example.org'}]});
 assert.deepEqual(await client.run('select_browser_tab',{number:2},caps),{ok:true,focused:2});
 assert.deepEqual(calls,[['discover'],['list-tabs'],['select-tab','2']]);
 await assert.rejects(client.run('select_browser_tab',{number:'2'},caps));
 await assert.rejects(client.run('list_browser_tabs',{},{}));
 const malformed=capabilityClient({available:()=>true,execImpl:async()=>({stdout:JSON.stringify({ok:true,tabs:[{number:2,host:'example.org',url:'private'}]})})});
 await assert.rejects(malformed.run('list_browser_tabs',{},caps));
 const result=await toolResponse([{id:'fixture',name:'select_browser_tab',args:{number:2}}],()=>{throw Error('bad');},{capabilities:caps,local:client});
 assert.ok(result.toolResponse.functionResponses[0].response.error);
});
test('one-shot anonymous site read requires a single exact user-named public root',async()=>{
 const args={url:'https://example.org/'};
 for(const text of ['example.orgの内容を読んで','https://example.org/ を要約して','Read example.org'])assert.equal(permitLocalRequest('read_public_site',args,text),true,text);
 for(const text of ['サイトを読んで','example.orgを開いて','example.orgを読まないで','http://example.org/を読んで','example.org/privateを読んで','https://example.org/?secret=xを読んで','example.org@other.orgを読んで','example.orgとother.orgを読んで','other.orgを読んで','example.orgについて話して'])assert.equal(permitLocalRequest('read_public_site',args,text),false,text);
 assert.equal(permitLocalRequest('read_public_site',{url:'https://127.0.0.1/'},'127.0.0.1を読んで'),false);
 assert.equal(permitLocalRequest('read_public_site',{url:'https://example.org/secret'},'https://example.org/secretを読んで'),false);
 const calls=[];const client=capabilityClient({available:()=>true,dev:{discover:async()=>false},execImpl:async(_file,args)=>{
  calls.push(args);return {stdout:JSON.stringify(args[0]==='discover'?{ok:true,readPublicSite:true}:{ok:true,text:'anonymous public text'})};
 }});
 const caps=await client.discover();assert.equal(caps.readPublicSite,true);
 assert.deepEqual(await client.run('read_public_site',args,caps),{ok:true,text:'anonymous public text'});
 assert.deepEqual(calls,[['discover'],['read-public-site','https://example.org/']]);
 await assert.rejects(client.run('read_public_site',{url:'https://example.org/?token=x'},caps));
});

test('empty managed tab list is a successful helper result',async()=>{
 const diagnostics=[],result=await toolResponse([{id:'fixture',name:'list_browser_tabs',args:{}}],()=>{throw Error('unexpected');},{capabilities:caps,local:{run:async()=>({ok:true,tabs:[]})},permitLocal:()=>true,reportBrowser:code=>diagnostics.push(code)});
 assert.deepEqual(result.toolResponse.functionResponses[0].response,{result:{ok:true,tabs:[]}});
 assert.deepEqual(diagnostics,['browser-local-list-attempted','browser-local-list-gate-accepted','browser-local-list-result-ok','browser-local-list-result-empty']);
});
