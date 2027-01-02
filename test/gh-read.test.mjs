import test from 'node:test';
import assert from 'node:assert/strict';
import {githubReadClient,permitGithubRead,githubDeclaration} from '../gh-read.mjs';
import {capabilityClient,permitLocalRequest,declarationsFor} from '../capabilities.mjs';
const repository='freddiefujiwara/faceboard-gemini';
const req=(operation,id)=>({repository,operation,...(id===undefined?{}:{id})});
const repo={nameWithOwner:repository,isPrivate:false,visibility:'PUBLIC',defaultBranchRef:{name:'main'},isArchived:false};
test('fresh explicit repo, target and operation only',()=>{
 for(const [args,text] of [
  [req('repo'),'faceboard-gemini リポジトリの状態を確認して'],
  [req('issue_list'),'faceboard-geminiのIssue一覧を見せて'],
  [req('issue_view','12'),'faceboard-geminiのIssue12を調べて'],
  [req('pr_list'),'faceboard-geminiのPR一覧を見せて'],
  [req('pr_view','24'),'freddiefujiwara/faceboard-geminiのPR24を確認して'],
  [req('pr_checks','24'),'faceboard-geminiのPR24のCI状況を教えて'],
  [req('pr_diff','24'),'faceboard-geminiのPR24の変更ファイルを見せて'],
  [req('run_list'),'faceboard-geminiの最新CI結果を確認して'],
  [req('run_view','12345'),'faceboard-geminiのrun12345の状況を確認して']
 ])assert.equal(permitGithubRead(args,text),true,text);
 for(const [args,text] of [
  [req('pr_view','24'),'faceboard-setupのPR24を確認して'],
  [req('pr_view','24'),'faceboard-geminiのPR240を確認して'],
  [req('pr_view','24'),'other/faceboard-geminiのPR24を確認して'],
  [req('pr_view','24'),'faceboard-geminiのPR24をマージして結果を確認して'],
  [req('pr_view','24'),'faceboard-geminiのPR24を確認しないで'],
  [req('pr_view','24'),'開発開始'],
  [req('pr_list'),'faceboard-geminiのPR24を確認して'],
  [req('pr_view','24'),'faceboard-geminiのIssue24を確認して'],
  [req('pr_checks','24'),'faceboard-geminiのPR24を確認して'],
  [{...req('pr_view','24'),flags:'--web'},'faceboard-gemini PR24を確認して'],
  [req('pr_view','--web'),'faceboard-gemini PR --webを確認して'],
  [req('merge','24'),'faceboard-geminiのPR24を確認して']
 ])assert.equal(permitGithubRead(args,text),false,text);
});
test('public registered scope, exact argv and bounded projection',async()=>{
 const calls=[];
 const client=githubReadClient({available:()=>true,repositories:()=>new Set([repository]),execImpl:async(file,args,options)=>{
  calls.push({file,args,options});
  return {stdout:JSON.stringify(args[0]==='repo'?repo:{number:24,title:'Timer fix',state:'OPEN',isDraft:false,body:'Summary\nToken: ghp_1234567890abcdefghijklmnopqrstuvwxyz\n```js\nsecret\n```',mergeStateStatus:'CLEAN',reviewDecision:'APPROVED',additions:3,deletions:1,changedFiles:1,private:'DO NOT FORWARD'})};
 }});
 const signal=new AbortController().signal;
 const r=await client.run(req('pr_view','24'),signal);
 assert.equal(r.untrustedMetadata.title,'Timer fix');
 assert.equal(r.untrustedMetadata.bodyExcerpt,'Summary\n[redacted]\n[code omitted]');
 assert.ok(!JSON.stringify(r).includes('DO NOT FORWARD'));
 assert.ok(!JSON.stringify(r).includes('ghp_'));
 assert.deepEqual(calls.map(c=>c.args),[
  ['repo','view','github.com/'+repository,'--json','nameWithOwner,isPrivate,visibility,defaultBranchRef,isArchived'],
  ['pr','view','24','--repo','github.com/'+repository,'--json','number,title,state,isDraft,mergeStateStatus,reviewDecision,additions,deletions,changedFiles,body']
 ]);
 assert.ok(calls.every(c=>c.file==='/usr/bin/gh'&&c.options.signal===signal&&!('shell' in c.options)&&!('GH_TOKEN' in c.options.env)&&!('GOOGLE_API_KEY' in c.options.env)));
 await assert.rejects(client.run({...req('pr_list'),repository:'freddiefujiwara/faceboard-setup'}),/unavailable/);
 await assert.rejects(client.run(req('pr_view','24'),AbortSignal.abort()),/unavailable/);
 assert.equal(calls.length,2);
});
test('private, renamed or failed repository fails before any detail request',async()=>{
 for(const first of [{...repo,isPrivate:true},{...repo,visibility:'INTERNAL'},{...repo,nameWithOwner:'another/repo'},null]){
  let calls=0;
  const c=githubReadClient({available:()=>true,repositories:()=>new Set([repository]),execImpl:async()=>{calls++;return {stdout:JSON.stringify(first)}}});
  await assert.rejects(c.run(req('pr_view','24')),/unavailable/);assert.equal(calls,1);
 }
 const failure=githubReadClient({available:()=>true,repositories:()=>new Set([repository]),execImpl:async()=>{throw Error('sensitive error')}});
 await assert.rejects(failure.run(req('pr_view','24')),error=>error.message==='GitHub read failed');
});
test('checks and diff summaries omit raw content; no unsafe field forwarded',async()=>{
 const c=githubReadClient({available:()=>true,repositories:()=>new Set([repository]),execImpl:async(f,args)=>({stdout:JSON.stringify(args[0]==='repo'?repo:{number:24,additions:2,deletions:1,changedFiles:2,files:[{path:'timer.mjs',additions:2,deletions:1,patch:'SECRET raw patch'}],statusCheckRollup:[{name:'test',status:'COMPLETED',conclusion:'SUCCESS',detailsUrl:'https://secret.invalid'}]})})});
 const diff=await c.run(req('pr_diff','24'));assert.deepEqual(diff.untrustedMetadata.files,[{path:'timer.mjs',additions:2,deletions:1}]);assert.ok(!JSON.stringify(diff).includes('SECRET'));
 const checks=await c.run(req('pr_checks','24'));assert.deepEqual(checks.untrustedMetadata.checks,[{name:'test',status:'COMPLETED',conclusion:'SUCCESS'}]);
});
test('capabilities integrate without altering approved development grant or Search isolation',async()=>{
 const result={ok:true};
 const github={discover:()=>true,run:async()=>result};
 const dev={discover:async()=>true,mode:()=> 'local-readme',submitApproved:()=>true,run:async()=>({ok:true,jobId:'existing'})};
 const client=capabilityClient({available:()=>false,github,dev});
 const caps=await client.discover();
 assert.equal(caps.githubRead,true);assert.equal(caps.submitApproved,true);
 assert.ok(declarationsFor(caps).some(d=>d.name===githubDeclaration().name));
 assert.ok(declarationsFor(caps).some(d=>d.name==='submit_approved_dev_job'));
 assert.equal(declarationsFor(caps,true).length,0);
 assert.equal(permitLocalRequest('submit_approved_dev_job',{},'faceboard-geminiのPR24を確認して'),false);
 assert.equal(permitLocalRequest('github_read',req('pr_view','24'),'開発開始'),false);
 assert.equal(permitLocalRequest('github_read',req('pr_view','24'),'faceboard-geminiのPR24を確認して'),true);
 assert.equal(await client.run('github_read',req('pr_view','24'),caps),result);
 await assert.rejects(client.run('github_read',req('pr_view','24'),caps,{search:true}),/unavailable/);
});
test('remaining typed reads use fixed JSON field sets and project bounded metadata',async()=>{
 const calls=[];
 const c=githubReadClient({available:()=>true,repositories:()=>new Set([repository]),execImpl:async(f,a)=>{
  calls.push(a);
  const value=a[0]==='repo'?repo:a[0]==='issue'?a[1]==='list'?[{number:12,title:'Example',state:'OPEN'}]:{number:12,title:'Example',state:'OPEN',body:'A useful description'}:a[0]==='pr'?[{number:24,title:'Example',state:'OPEN',isDraft:true}]:a[1]==='list'?[{databaseId:12345,workflowName:'CI',status:'completed',conclusion:'success'}]:{databaseId:12345,workflowName:'CI',status:'completed',conclusion:'success',jobs:[{name:'unit tests',status:'completed',conclusion:'success',steps:['secret log']}]};
  return {stdout:JSON.stringify(value)};
 }});
 assert.equal((await c.run(req('repo'))).untrustedMetadata.defaultBranch,'main');
 assert.equal((await c.run(req('issue_list'))).untrustedMetadata.items[0].number,12);
 assert.equal((await c.run(req('issue_view','12'))).untrustedMetadata.bodyExcerpt,'A useful description');
 assert.equal((await c.run(req('pr_list'))).untrustedMetadata.items[0].draft,true);
 assert.equal((await c.run(req('run_list'))).untrustedMetadata.items[0].conclusion,'success');
 const r=await c.run(req('run_view','12345'));
 assert.deepEqual(r.untrustedMetadata.jobs,[{name:'unit tests',status:'completed',conclusion:'success'}]);
 assert.ok(!JSON.stringify(r).includes('secret log'));
 assert.ok(calls.filter(a=>a[1]==='list').every(a=>a.includes('--limit')&&a.includes('10')));
});
