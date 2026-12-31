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
