import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,chmod,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {jobHistory,permitHistory} from '../job-history.mjs';
import {capabilityClient,permitLocalRequest,declarationsFor} from '../capabilities.mjs';
import {toolResponse} from '../live.mjs';
import {devJobClient} from '../dev-jobs.mjs';
const id='3b5d1901-abca-4d8d-8abc-0123456789ab';
const other='3b5d1901-abca-4d8d-8abc-0123456789ac';
test('explicit current history/latest request cannot grant job start or cancel',()=>{
 for(const [name,text] of [['job_status_latest','直近の開発ジョブの進捗を教えて'],['job_status_latest','前回のバックグラウンドタスクの結果を確認して'],['job_history','開発ジョブの履歴を見せて']])assert.equal(permitHistory(name,{},text),true);
 for(const text of ['開発開始','前回の開発ジョブを再実行して','直近の開発ジョブの進捗を確認しないで','PR24を確認して','直近のジョブを確認して'])assert.equal(permitHistory('job_status_latest',{},text),false,text);
 assert.equal(permitLocalRequest('submit_approved_dev_job',{},'直近の開発ジョブの進捗を教えて'),false);
 assert.equal(permitHistory('job_history',{id},'開発ジョブの履歴を見せて'),false);
});
test('accepted worker job can keep running after voice abort; new call retrieves exact durable reference',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'faceboard-job-history-'));
 try{
  let status='queued',time=100,calls=[];
  const make=()=>capabilityClient({available:()=>false,github:{discover:()=>false},history:jobHistory({enabled:()=>true,home:()=>home,now:()=>time}),dev:{
    discover:async()=>true,mode:()=> 'local-readme',submitApproved:()=>true,
    run:async(name,args)=>{calls.push({name,args});return {ok:true,jobId:id,status,prUrl:null,summary:'fixed result'};}
  }});
  const first=make(),caps=await first.discover(),voice=new AbortController();
  const invoke=async(local,caps,name,text,signal,search=false)=>(await toolResponse([{id:'call',name,args:{}}],()=>{throw Error('unexpected display');},{capabilities:caps,local,signal,search,permitLocal:(op,a)=>permitLocalRequest(op,a,text)})).toolResponse.functionResponses[0].response;
  const started=await invoke(first,caps,'submit_approved_dev_job','開発開始',voice.signal);
  assert.equal(started.result.trackingSaved,true);voice.abort();status='running';time=200;
  const next=make(),nextCaps=await next.discover();
  assert.ok(declarationsFor(nextCaps).some(x=>x.name==='job_status_latest'));
  assert.equal(declarationsFor(nextCaps,true).length,0);
  const history=await invoke(next,nextCaps,'job_history','開発ジョブの履歴を見せて');
  assert.equal(history.result.cached,true);assert.equal(history.result.items[0].status,'queued');
  const live=await invoke(next,nextCaps,'job_status_latest','直近の開発ジョブの進捗を教えて');
  assert.equal(live.result.status,'running');assert.equal(live.result.cached,false);
  assert.equal((await invoke(next,nextCaps,'job_history','開発ジョブの履歴を見せて')).result.items[0].status,'running');
  assert.deepEqual(calls,[{name:'submit_approved_dev_job',args:{}},{name:'job_status',args:{jobId:id}}]);
  assert.ok((await invoke(next,nextCaps,'job_status_latest','開発開始')).error);
  assert.ok((await invoke(next,nextCaps,'job_status_latest','直近の開発ジョブの進捗を教えて',undefined,true)).error);
  const raw=await readFile(path.join(home,'.local','state','faceboard','job-history-v1','local-readme-'+id+'.json'),'utf8');
  assert.deepEqual(JSON.parse(raw),{mode:'local-readme',jobId:id,status:'running',createdAt:100,observedAt:200});
  assert.ok(!raw.includes('fixed result'));assert.ok(!raw.includes('prUrl'));
 }finally{await rm(home,{recursive:true,force:true});}
});
test('disabled index, nonregistered status and invalid records fail closed',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'faceboard-job-history-'));
 try{
  const disabled=jobHistory({enabled:()=>false,home:()=>home});assert.equal(disabled.save('fixture',{ok:true,jobId:id,status:'queued'},true),false);
  const h=jobHistory({enabled:()=>true,home:()=>home,now:()=>100});
  assert.deepEqual(h.list(),[]);assert.equal(h.save('fixture',{ok:true,jobId:id,status:'queued'},false),false);
  assert.equal(h.save('fixture',{ok:true,jobId:id,status:'published'},true),false);
  assert.equal(h.save('fixture',{ok:true,jobId:id,status:'queued'},true),true);
  assert.equal(h.save('fixture',{ok:true,jobId:other,status:'running'},false),false);
  assert.equal(h.latest().jobId,id);
  const file=path.join(home,'.local','state','faceboard','job-history-v1','fixture-'+id+'.json');await chmod(file,0o644);
  assert.throws(()=>h.list(),/unavailable/);
 }finally{await rm(home,{recursive:true,force:true});}
});
test('mismatched worker job ID is never forwarded as the requested status',async()=>{
 const d=devJobClient({ready:()=>true,select:()=> 'fixture',run:async r=>r.operation==='discover'?{ok:true,devJobs:true,mode:'fixture'}:{ok:true,jobId:other,status:'running',prUrl:null}});
 assert.equal(await d.discover(),true);
 await assert.rejects(d.run('job_status',{jobId:id}),/Invalid job response/);
});
test('tracking failure never implies accepted work failed or resubmits it',async()=>{
 let calls=0;
 const dev={discover:async()=>true,mode:()=> 'local-readme',submitApproved:()=>true,run:async()=>{calls++;return {ok:true,jobId:id,status:'queued',prUrl:null};}};
 const history={enabled:()=>true,save:()=>false,latest:()=>null,list:()=>[]};
 const local=capabilityClient({available:()=>false,dev,history,github:{discover:()=>false}}),caps=await local.discover();
 const r=await local.run('submit_approved_dev_job',{},caps);
 assert.equal(r.ok,true);assert.equal(r.trackingSaved,false);assert.equal(r.jobId,id);assert.equal(calls,1);
 assert.deepEqual(await local.run('job_status_latest',{},caps),{ok:true,found:false});
 assert.equal(calls,1);
});
