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

test('single approved start accepts only an exact explicit normalized imperative',async()=>{
 const {approvedDevIntent}=await import('../dev-jobs.mjs');
 for(const phrase of ['承認済みの開発を始めてください。','承認した開発を開始してください',
  '承認済みの開発をお願いします','承認済みの作業を開始して','承認済みの開発ジョブを実行してください',
  '承認済み の 開発 お願いします！','承認済みの、開発を始めてください。']){
  assert.equal(approvedDevIntent({},phrase),'accepted',phrase);
 }
 for(const phrase of ['承認済みの開発を開始しないでください','まだ承認済みの開発を始めないで',
  '承認済みの開発は保留','承認した開発を始めてください。待ってください']){
  assert.equal(approvedDevIntent({},phrase),'negative_intent',phrase);
 }
 for(const phrase of ['承認済みの開発を開始してもいいですか？','「承認済みの開発を開始してください」と言いました',
  '承認済みの開発を始めてください？','開発を始めてください','もし承認済みの開発を始めてください',
  '承認済みの開発を始めてください。別の作業もお願いします','承認済みの開発を始めてください'.repeat(100)]){
  assert.equal(approvedDevIntent({},phrase),'not_explicit',phrase.slice(0,60));
 }
 assert.equal(approvedDevIntent({repoAlias:'secret'},'承認済みの開発を始めてください'),'not_explicit');
 assert.equal(approvedDevIntent([],'承認済みの開発を始めてください'),'not_explicit');
});

test('new opt-in only on exact v2 discovery and never routes legacy submit',async()=>{
 const calls=[];
 const dev=devJobClient({select:()=> 'local-readme-v2',ready:selection=>selection==='local-readme-v2',
  run:async(request,_signal,selection)=>{calls.push([request,selection]);return request.operation==='discover'?
   {ok:true,devJobs:true,mode:'local-readme',submitApproved:true}:{ok:true,jobId:id,status:'queued',prUrl:null};}});
 const local=capabilityClient({available:()=>false,dev}),caps=await local.discover();
 assert.deepEqual(caps,{readPublic:false,openRegistered:false,readDrive:false,devJobs:true,devMode:'local-readme',submitApproved:true});
 assert.deepEqual(declarationsFor(caps,false).map(x=>x.name),['submit_approved_dev_job','job_status','cancel_job']);
 assert.deepEqual(declarationsFor(caps,false)[0].parametersJsonSchema,{type:'object',properties:{},additionalProperties:false});
 assert.deepEqual(declarationsFor(caps,true),[]);
 assert.equal((await local.run('submit_approved_dev_job',{},caps)).status,'queued');
 assert.deepEqual(calls.at(-1),[{version:1,operation:'submit_approved_dev_job'},'local-readme-v2']);
 await assert.rejects(local.run('submit_approved_dev_job',{task:'secret'},caps));
 await assert.rejects(local.run('submit_approved_dev_job',{},caps,{search:true}));
 await assert.rejects(local.run('submit_approved_dev_job',{}, {...caps,submitApproved:false}));
 await assert.rejects(local.run('submit_dev_job',args,caps));
 assert.equal(calls.length,2);
 const legacy=devJobClient({select:()=> 'local-readme-v2',ready:()=>true,run:async r=>r.operation==='discover'?
  {ok:true,devJobs:true,mode:'local-readme'}:{ok:true,jobId:id,status:'queued',prUrl:null}});
 const oldLocal=capabilityClient({available:()=>false,dev:legacy}),oldCaps=await oldLocal.discover();
 assert.equal(oldCaps.submitApproved,undefined);
 assert.equal(declarationsFor(oldCaps)[0].name,'submit_dev_job');
 assert.equal((await oldLocal.run('submit_dev_job',args,oldCaps)).status,'queued');
 await assert.rejects(oldLocal.run('submit_approved_dev_job',{},oldCaps));
 for(const reply of [{ok:true,devJobs:true,mode:'local-readme',submitApproved:'true'},
  {ok:true,devJobs:true,mode:'local-readme',submitApproved:true,secret:'raw'},
  {ok:true,devJobs:true,mode:'fixture',submitApproved:true}]){
  const malformed=devJobClient({select:()=> 'local-readme-v2',ready:()=>true,run:async()=>reply});
  assert.equal(await malformed.discover(),false);
 }
});

test('actual preferred v2 helper subprocess gets no task, stdin or credentials; unsafe v2 never downgrades',async()=>{
 const {mkdtemp,mkdir,writeFile,chmod,rm,symlink}=await import('node:fs/promises');
 const {tmpdir}=await import('node:os'),path=(await import('node:path')).default;
 const {execFile}=await import('node:child_process'),{promisify}=await import('node:util');
 const home=await mkdtemp(path.join(tmpdir(),'faceboard-approved-helper-'));
 try{
  const local=path.join(home,'.local'),bin=path.join(local,'bin');
  await mkdir(local,{mode:0o700});await mkdir(bin,{mode:0o700});
  const v2=path.join(bin,'faceboard-dev-local-job-v2'),v1=path.join(bin,'faceboard-dev-local-job');
  await writeFile(v1,'#!/bin/sh\necho \'{"ok":true,"devJobs":true,"mode":"local-readme"}\'\n');await chmod(v1,0o700);
  await writeFile(v2,`#!/usr/bin/env node
if(process.env.GEMINI_API_KEY||process.env.GH_TOKEN||process.env.SSH_AUTH_SOCK)process.exit(9);
if(process.argv[2]==='discover'){console.log(JSON.stringify({ok:true,devJobs:true,mode:'local-readme',submitApproved:true}));process.exit(0);}
if(process.argv.length!==3||process.argv[2]!=='submit-approved')process.exit(8);
let input='';for await(const chunk of process.stdin)input+=chunk;if(input!=='')process.exit(7);
console.log(JSON.stringify({ok:true,jobId:${JSON.stringify(id)},status:'queued',prUrl:null}));
`);await chmod(v2,0o700);
  const importURL=JSON.stringify(new URL('../dev-jobs.mjs',import.meta.url).href);
  const code=`import {devJobClient} from ${importURL};const c=devJobClient();const ready=await c.discover();console.log(JSON.stringify({ready,approved:c.submitApproved(),...(ready&&c.submitApproved()?{result:await c.run('submit_approved_dev_job',{})}:{})}));`;
  const invoke=async()=>JSON.parse((await promisify(execFile)(process.execPath,['--input-type=module','-e',code],{env:{...process.env,HOME:home,GEMINI_API_KEY:'FIXTURE',GH_TOKEN:'FIXTURE',SSH_AUTH_SOCK:'FIXTURE'},timeout:5000})).stdout);
  assert.deepEqual(await invoke(),{ready:true,approved:true,result:{ok:true,jobId:id,status:'queued',summary:'Local README job: queued',prUrl:null}});
  await chmod(v2,0o770);assert.deepEqual(await invoke(),{ready:false,approved:false});
  await chmod(v2,0o700);await chmod(bin,0o770);assert.deepEqual(await invoke(),{ready:false,approved:false});await chmod(bin,0o700);
  await rm(v2);await symlink(v1,v2);assert.deepEqual(await invoke(),{ready:false,approved:false});
  await rm(v2);assert.deepEqual(await invoke(),{ready:true,approved:false});
 }finally{await rm(home,{recursive:true,force:true});}
});

test('short complete approved-job start commands have no substring authority',async()=>{
 const {approvedDevIntent}=await import('../dev-jobs.mjs');
 for(const phrase of ['開発開始','開発を開始',' 開発 開始。','開発を開始！'])
  assert.equal(approvedDevIntent({},phrase),'accepted');
 for(const phrase of ['開発開始はまだ','開発開始しないで','開発開始の予定','「開発開始」','他の開発開始','開発開始？'])
  assert.notEqual(approvedDevIntent({},phrase),'accepted');
});
