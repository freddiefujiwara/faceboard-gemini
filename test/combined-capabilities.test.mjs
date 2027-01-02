import test from 'node:test';
import assert from 'node:assert/strict';
import {capabilityClient,declarationsFor,permitLocalRequest} from '../capabilities.mjs';
import {setupMessage,toolResponse} from '../live.mjs';
import {interactionsSetup} from '../interactions.mjs';
const ghArgs={repository:'freddiefujiwara/faceboard-gemini',operation:'pr_view',id:'24'};
test('combined discovery and both voice transports retain separate browser, GitHub and approved worker permissions',async()=>{
 const calls=[];
 const local=capabilityClient({
  available:()=>true,
  execImpl:async(file,args)=>{
   calls.push(args[0]);return {stdout:JSON.stringify(args[0]==='discover'?{ok:true,browserTabs:true,readPublicSite:true}:args[0]==='list-tabs'?{ok:true,tabs:[{number:24,host:'example.org'}]}:args[0]==='read-public-site'?{ok:true,text:'fixture public text'}:{ok:true,focused:24})};
  },
  github:{discover:()=>true,run:async()=>{calls.push('gh');return {ok:true,operation:'pr_view'};}},
  dev:{discover:async()=>true,mode:()=> 'local-readme',submitApproved:()=>true,run:async()=>{calls.push('dev');return {ok:true};}}
 });
 const caps=await local.discover();assert.equal(caps.browserTabs,true);assert.equal(caps.readPublicSite,true);assert.equal(caps.githubRead,true);assert.equal(caps.submitApproved,true);
 const names=declarationsFor(caps).map(x=>x.name);
 for(const name of ['list_browser_tabs','select_browser_tab','read_public_site','github_read','submit_approved_dev_job'])assert.ok(names.includes(name));
 const searchNames=declarationsFor(caps,true).map(x=>x.name);assert.ok(searchNames.includes('list_browser_tabs'));assert.ok(!searchNames.includes('github_read'));assert.ok(!searchNames.includes('submit_approved_dev_job'));
 assert.ok(setupMessage({capabilities:caps,timer:true}).setup.tools[0].functionDeclarations.some(x=>x.name==='cooking_timer'));
 assert.ok(interactionsSetup({capabilities:caps}).tools.some(x=>x.name==='github_read'));
 const requests=[
  ['select_browser_tab',{number:24},'タブ24に切り替えて'],
  ['github_read',ghArgs,'faceboard-geminiのPR24を確認して'],
  ['read_public_site',{url:'https://example.org/'},'example.orgの内容を読んで'],
  ['submit_approved_dev_job',{},'開発開始']
 ];
 const invoke=async(name,args,text,search=false)=>{
  const result=await toolResponse([{id:'fixture',name,args}],()=>{throw Error('unexpected display');},{capabilities:caps,local,search,permitLocal:(op,a)=>permitLocalRequest(op,a,text)});
  return result.toolResponse.functionResponses[0].response;
 };
 for(const [name,args,text] of requests){
  for(const [other,_,foreignText] of requests)if(other!==name)assert.ok((await invoke(name,args,foreignText)).error);
  assert.equal((await invoke(name,args,text)).result.ok,true);
 }
 assert.ok((await invoke('github_read',ghArgs,requests[1][2],true)).error);
 assert.ok((await invoke('submit_approved_dev_job',{},'開発開始',true)).error);
 assert.deepEqual(calls,['discover','select-tab','gh','read-public-site','dev']);
});
