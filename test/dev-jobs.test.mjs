import test from 'node:test';
import assert from 'node:assert/strict';
import {devJobClient,permitDevJob} from '../dev-jobs.mjs';
import {capabilityClient,declarationsFor} from '../capabilities.mjs';
import {toolResponse} from '../live.mjs';
const id='12345678-1234-4123-8123-123456789abc',args={repoAlias:'Fixture',task:'Append the approved fixture README line and verify it.'};
test('dev jobs require exact user task and alias, explicit action and job ID',()=>{
 assert.ok(permitDevJob('submit_dev_job',args,'Fixture: start '+args.task));
 assert.ok(!permitDevJob('submit_dev_job',{...args,task:'different'},'Fixture: start '+args.task));
 assert.ok(!permitDevJob('submit_dev_job',args,'Fixture: do not start '+args.task));
 assert.ok(permitDevJob('job_status',{jobId:id},'status '+id));
 assert.ok(permitDevJob('cancel_job',{jobId:id},'cancel '+id));
 assert.ok(!permitDevJob('cancel_job',{jobId:id},'cancel that'));
 assert.equal(declarationsFor({devJobs:true},true).length,0);
 assert.equal(declarationsFor({devJobs:true},false).length,3);
});
test('fixture response is exact status, stable request id, no raw data or real PR',async()=>{
 const calls=[];const dev=devJobClient({ready:()=>true,run:async request=>{calls.push(request);return request.operation==='discover'?{ok:true,devJobs:true,mode:'fixture'}:{ok:true,jobId:id,status:'succeeded',summary:'SECRET',prUrl:null};}});
 assert.equal(await dev.discover(),true);
 const r=await dev.run('submit_dev_job',args);assert.deepEqual(r,{ok:true,jobId:id,status:'succeeded',summary:'Approved fixture work completed and verified; no GitHub request.',prUrl:null});
 await dev.run('submit_dev_job',args);assert.equal(calls[1].requestId,calls[2].requestId);
 assert.match(calls[1].requestId,/^[0-9a-f-]{36}$/);
 await dev.run('job_status',{jobId:id});await dev.run('cancel_job',{jobId:id});
 await assert.rejects(dev.run('submit_dev_job',{...args,task:'bad\ncommand'}));
 await assert.rejects(dev.run('job_status',{jobId:'bad'}));
 const bad=devJobClient({ready:()=>true,run:async()=>({ok:true,jobId:id,status:'succeeded',prUrl:'https://github.com/freddiefujiwara/foo/pull/1'})});
 await assert.rejects(bad.run('job_status',{jobId:id}));
 const local=capabilityClient({available:()=>false,dev});assert.equal((await local.discover()).devJobs,true);
 const response=await toolResponse([{id:'fixture',name:'submit_dev_job',args}],async()=>{throw Error('display');},{capabilities:{devJobs:true},local,permitLocal:()=>true});
 assert.equal(response.toolResponse.functionResponses[0].response.result.status,'succeeded');
 await assert.rejects(local.run('submit_dev_job',args,{devJobs:true},{search:true}));
});

test('installed helper receives fixture task on stdin, not argv or inherited credentials',async()=>{
 const {mkdtemp,mkdir,writeFile,chmod,rm}=await import('node:fs/promises');
 const {tmpdir}=await import('node:os');const path=(await import('node:path')).default;
 const {execFile}=await import('node:child_process');const {promisify}=await import('node:util');
 const home=await mkdtemp(path.join(tmpdir(),'faceboard-dev-fixture-'));
 try{
  const bin=path.join(home,'.local','bin');await mkdir(bin,{recursive:true});
  const file=path.join(bin,'faceboard-dev-job');
  await writeFile(file,`#!/usr/bin/env node
if(process.env.GEMINI_API_KEY||process.env.GH_TOKEN)process.exit(9);
if(process.argv[2]==='discover'){console.log(JSON.stringify({ok:true,devJobs:true,mode:'fixture'}));process.exit(0);}
if(process.argv.length!==3||process.argv[2]!=='submit')process.exit(8);
let input='';for await(const chunk of process.stdin)input+=chunk;
const r=JSON.parse(input);if(r.repoAlias!=='Fixture'||r.task!==${JSON.stringify(args.task)}||!r.requestId)process.exit(7);
console.log(JSON.stringify({ok:true,jobId:${JSON.stringify(id)},status:'queued',prUrl:null}));
`);await chmod(file,0o755);
  const code=`import {devJobClient} from ${JSON.stringify(new URL('../dev-jobs.mjs',import.meta.url).href)};const c=devJobClient();if(!await c.discover())process.exit(8);console.log(JSON.stringify(await c.run('submit_dev_job',${JSON.stringify(args)})));`;
  const {stdout}=await promisify(execFile)(process.execPath,['--input-type=module','-e',code],{env:{...process.env,HOME:home,GEMINI_API_KEY:'FIXTURE',GH_TOKEN:'FIXTURE'},timeout:5000});
  assert.equal(JSON.parse(stdout).status,'queued');
 }finally{await rm(home,{force:true,recursive:true});}
});

test('local README discovery enables only registered task and review status, no PR',async()=>{
 const calls=[];
 const dev=devJobClient({select:()=> 'local-readme',ready:mode=>mode==='local-readme',run:async (request,_signal,mode)=>{
  calls.push([request,mode]);
  return request.operation==='discover'?{ok:true,devJobs:true,mode}:
   {ok:true,jobId:id,status:'awaiting_review',summary:'UNTRUSTED RAW PRIVATE RESULT',prUrl:null};
 }});
 const local=capabilityClient({available:()=>false,dev});
 const caps=await local.discover();
 assert.equal(caps.devJobs,true);assert.equal(caps.devMode,'local-readme');
 assert.match(declarationsFor(caps,false)[0].description,/README-only/);
 assert.deepEqual(declarationsFor(caps,true),[]);
 const response=await toolResponse([{id:'local',name:'submit_dev_job',args}],async()=>{throw Error('display');},{capabilities:caps,local,permitLocal:()=>true});
 assert.deepEqual(response.toolResponse.functionResponses[0].response.result,{ok:true,jobId:id,status:'awaiting_review',summary:'README change verified; operator review required. No GitHub write.',prUrl:null});
 assert.equal(calls[1][1],'local-readme');
 await assert.rejects(local.run('job_status',{jobId:id},{devJobs:true}));
 const mismatched=devJobClient({select:()=> 'local-readme',ready:()=>true,run:async()=>({ok:true,devJobs:true,mode:'fixture'})});
 assert.equal(await mismatched.discover(),false);
 const forged=devJobClient({select:()=> 'local-readme',ready:()=>true,run:async r=>r.operation==='discover'?{ok:true,devJobs:true,mode:'local-readme'}:{ok:true,jobId:id,status:'awaiting_review',prUrl:'https://github.com/freddiefujiwara/fixture/pull/1'}});
 assert.equal(await forged.discover(),true);await assert.rejects(forged.run('job_status',{jobId:id}));
});

test('actual local helper subprocess takes precedence, fixture remains separate',async()=>{
 const {mkdtemp,mkdir,writeFile,chmod,rm}=await import('node:fs/promises');
 const {tmpdir}=await import('node:os');const path=(await import('node:path')).default;
 const {execFile}=await import('node:child_process');const {promisify}=await import('node:util');
 const home=await mkdtemp(path.join(tmpdir(),'faceboard-dev-local-test-'));
 try{
  const bin=path.join(home,'.local','bin');await mkdir(bin,{recursive:true});
  const fixture=path.join(bin,'faceboard-dev-job'),file=path.join(bin,'faceboard-dev-local-job');
  await writeFile(fixture,'#!/bin/sh\nexit 99\n');await chmod(fixture,0o755);
  await writeFile(file,`#!/usr/bin/env node
if(process.env.GEMINI_API_KEY||process.env.GH_TOKEN)process.exit(9);
if(process.argv[2]==='discover'){console.log(JSON.stringify({ok:true,devJobs:true,mode:'local-readme'}));process.exit(0);}
if(process.argv.length!==3||process.argv[2]!=='submit')process.exit(8);
let input='';for await(const chunk of process.stdin)input+=chunk;
const r=JSON.parse(input);if(r.repoAlias!=='Fixture'||r.task!==${JSON.stringify(args.task)}||!r.requestId)process.exit(7);
console.log(JSON.stringify({ok:true,jobId:${JSON.stringify(id)},status:'awaiting_review',prUrl:null}));
`);await chmod(file,0o755);
  const code=`import {devJobClient} from ${JSON.stringify(new URL('../dev-jobs.mjs',import.meta.url).href)};const c=devJobClient();if(!await c.discover())process.exit(8);console.log(JSON.stringify(await c.run('submit_dev_job',${JSON.stringify(args)})));`;
  const {stdout}=await promisify(execFile)(process.execPath,['--input-type=module','-e',code],{env:{...process.env,HOME:home,GEMINI_API_KEY:'FIXTURE',GH_TOKEN:'FIXTURE'},timeout:5000});
  assert.equal(JSON.parse(stdout).status,'awaiting_review');
 }finally{await rm(home,{force:true,recursive:true});}
});

test('local status returns only canonical operator-approved PR URL, not raw receipt',async()=>{
 const repo='freddiefujiwara/fixture',url='https://github.com/'+repo+'/pull/27';
 const client=(receipt,mode='local-readme')=>devJobClient({select:()=>mode,ready:()=>true,run:async r=>r.operation==='discover'?{ok:true,devJobs:true,mode}:{ok:true,jobId:id,...receipt}});
 const verified=client({status:'published',repository:repo,prUrl:url,summary:'raw receipt hidden'});
 assert.equal(await verified.discover(),true);
 assert.deepEqual(await verified.run('job_status',{jobId:id}),{ok:true,jobId:id,status:'published',summary:'Operator-approved GitHub pull request verified; merge is separate.',prUrl:url});
 for(const receipt of [
  {status:'awaiting_review',prUrl:url,repository:repo},
  {status:'published',prUrl:url},
  {status:'published',prUrl:url,repository:'freddiefujiwara/other'},
  {status:'published',prUrl:url+'?token=fixture',repository:repo},
  {status:'published',prUrl:'https://evil.example/'+repo+'/pull/27',repository:repo},
  {status:'published',prUrl:'https://github.com/other/repo/pull/27',repository:'other/repo'},
  {status:'published',prUrl:null,repository:repo},
 ]){const bad=client(receipt);assert.equal(await bad.discover(),true);await assert.rejects(bad.run('job_status',{jobId:id}));}
 const fixture=client({status:'published',repository:repo,prUrl:url},'fixture');assert.equal(await fixture.discover(),true);await assert.rejects(fixture.run('job_status',{jobId:id}));
});
