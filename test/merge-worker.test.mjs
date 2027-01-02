import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,chmod} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fixedRest,mergeWorker,permitMergeExecute,installationTokenFormat} from '../merge-worker.mjs';
import {capabilityClient,permitLocalRequest,declarationsFor} from '../capabilities.mjs';
import {toolResponse} from '../live.mjs';
const repository='freddiefujiwara/faceboard-gemini',target={repository,number:29},head='a'.repeat(40),base='b'.repeat(40),mergedSha='c'.repeat(40),root='/repos/'+repository;
function fakeGitHub({badRules=false,failMutation=false,reviewCount=1,noProtection=false,missingReviewPolicy=false,force=false,codeowners=false,dismissStale=true}={}){
 const calls=[];let merged=false;
 const fetchImpl=async(url,o)=>{
  const p=url.replace('https://api.github.com','');calls.push({p,method:o.method,body:o.body});
  assert.equal(o.redirect,'error');assert.equal(o.headers.Authorization,'Bearer synthetic');
  const pr={number:29,state:merged?'closed':'open',draft:false,mergeable:true,mergeable_state:'clean',head:{sha:head},base:{sha:base,ref:'main',repo:{full_name:repository}},user:{id:1},merged,merge_commit_sha:merged?mergedSha:null};
  const values={
   '/installation/repositories?per_page=100':{total_count:1,repositories:[{full_name:repository}]},
   [root]:{full_name:repository,private:false,visibility:'public',allow_squash_merge:true},
   [root+'/pulls/29']:pr,
   [root+'/branches/main']:{protected:true,commit:{sha:base}},
   [root+'/branches/main/protection']:{enforce_admins:{enabled:true},required_status_checks:{strict:true,contexts:['Node CI'],checks:[{context:'Node CI',app_id:42}]},allow_force_pushes:{enabled:force},allow_deletions:{enabled:false},required_pull_request_reviews:noProtection?null:{dismiss_stale_reviews:dismissStale,required_approving_review_count:reviewCount,require_code_owner_reviews:codeowners,...(!missingReviewPolicy?{require_last_push_approval:false}:{})}},
   [root+'/rulesets?includes_parents=true&per_page=100']:badRules?[{id:1}]:[],
   [root+'/rules/branches/main']:[],
   [root+'/pulls/29/reviews?per_page=100']:reviewCount===0?[]:[{id:10,user:{id:2},state:'APPROVED',commit_id:head}],
   [root+'/commits/'+head+'/check-runs?filter=latest&per_page=100']:{total_count:1,check_runs:[{name:'Node CI',app:{id:42},head_sha:head,status:'completed',conclusion:'success'}]},
   [root+'/commits/'+head+'/status']:{total_count:0,statuses:[]}
  };
  if(o.method==='PUT'){
   assert.equal(p,root+'/pulls/29/merge');assert.deepEqual(JSON.parse(o.body),{sha:head,merge_method:'squash'});
   if(failMutation)throw Error('synthetic secret');
   merged=true;return Response.json({merged:true,sha:mergedSha});
  }
  assert.ok(Object.hasOwn(values,p),p);return Response.json(values[p]);
 };
 return {fetchImpl,calls};
}
test('practical fake REST + private broker: prepare, approve exact SHA, execute once and verify',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'faceboard-merge-worker-'));
 try{
  const {fetchImpl,calls}=fakeGitHub();
  const w=mergeWorker({enabled:()=>true,load:()=>({dir,repositories:new Set([repository]),token:'synthetic'}),fetchImpl,now:()=>1000});
  assert.equal(w.discover(),true);assert.equal((await w.preflight(target)).eligible,true);
  assert.equal((await w.execute(target)).ok,false);assert.equal(calls.filter(x=>x.method==='PUT').length,0);
  await assert.rejects(w.approve(target,'d'.repeat(40),base),/mismatch/);
  assert.equal((await w.approve(target,head,base)).ok,true);
  const m=await w.execute(target);assert.equal(m.status,'remote_merge_verified');assert.equal(m.receiptMatched,true);
  assert.equal((await w.execute(target)).ok,false);assert.equal(calls.filter(x=>x.method==='PUT').length,1);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('ruleset uncertainty blocks approval; no live transport by default; fixed REST refuses arbitrary mutation',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'faceboard-merge-worker-'));
 try{
  const {fetchImpl,calls}=fakeGitHub({badRules:true});
  const w=mergeWorker({enabled:()=>true,load:()=>({dir,repositories:new Set([repository]),token:'synthetic'}),fetchImpl});
  assert.equal((await w.preflight(target)).eligible,false);
  await assert.rejects(w.approve(target,head,base),/mismatch/);
  assert.equal(calls.some(x=>x.method==='PUT'),false);
  assert.equal(mergeWorker({enabled:()=>false,load:()=>{throw Error('must not load');}}).discover(),false);
  const request=fixedRest({token:'synthetic',fetchImpl});
  await assert.rejects(request(root+'/pulls/29/merge',null,{body:{sha:head,merge_method:'merge'}}),/Invalid/);
  await assert.rejects(request('https://evil.example'),/Invalid/);
  await assert.rejects(request(root+'/issues/1',null,{body:{sha:head,merge_method:'squash'}}),/Invalid/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('uncertain merge consumes nonce; no retry even when PR remains open',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'faceboard-merge-worker-'));
 try{
  const {fetchImpl,calls}=fakeGitHub({failMutation:true});
  const w=mergeWorker({enabled:()=>true,load:()=>({dir,repositories:new Set([repository]),token:'synthetic'}),fetchImpl});
  await w.approve(target,head,base);
  assert.equal((await w.execute(target)).status,'outcome_unverified_no_retry');
  assert.equal((await w.execute(target)).status,'approval_already_used_or_unavailable');
  assert.equal(calls.filter(x=>x.method==='PUT').length,1);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('voice entry point exposes no approve, requires exact imperative, search disabled',async()=>{
 const calls=[];const merger={discover:()=>true,preflight:async a=>{calls.push('preflight');return {ok:true};},execute:async a=>{calls.push('execute');return {ok:true};}};
 const local=capabilityClient({available:()=>false,github:{discover:()=>false},dev:{discover:async()=>false},merger}),caps=await local.discover();
 assert.equal(caps.mergeWorker,true);assert.ok(!declarationsFor(caps).some(x=>x.name.includes('approve')&&x.name!=='merge_approved_pr'));assert.ok(!declarationsFor(caps,true).some(x=>x.name.startsWith('merge_')));
 assert.equal(permitMergeExecute(target,'faceboard-geminiのPR29をマージしてください'),true);
 for(const text of ['PR29をマージしてください','faceboard-gemini PR290をマージしてください','faceboard-gemini PR29マージ可否を確認して','承認しました','faceboard-gemini PR29を強制マージして'])assert.equal(permitMergeExecute(target,text),false,text);
 const invoke=async(name,text,search=false)=>(await toolResponse([{id:'call',name,args:target}],()=>{throw Error('unexpected');},{capabilities:caps,local,search,permitLocal:(op,a)=>permitLocalRequest(op,a,text)})).toolResponse.functionResponses[0].response;
 assert.ok((await invoke('merge_approved_pr','faceboard-gemini PR29マージ可否を確認して')).error);
 assert.equal((await invoke('merge_preflight','faceboard-gemini PR29マージ可否を確認して')).result.ok,true);
 assert.equal((await invoke('merge_approved_pr','faceboard-gemini PR29をマージしてください')).result.ok,true);
 assert.ok((await invoke('merge_approved_pr','faceboard-gemini PR29をマージしてください',true)).error);
 assert.deepEqual(calls,['preflight','execute']);
});
test('sole-owner repository: zero required GitHub reviews still requires exact operator approval and consumes it once',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'faceboard-merge-worker-'));
 try{
  const {fetchImpl,calls}=fakeGitHub({reviewCount:0,dismissStale:false});
  const w=mergeWorker({enabled:()=>true,load:()=>({dir,repositories:new Set([repository]),token:'synthetic'}),fetchImpl,now:()=>1000});
  const p=await w.preflight(target);assert.equal(p.eligible,true);assert.equal(p.requiredReviewCount,0);assert.equal(p.operatorApprovalRequired,true);
  assert.equal((await w.execute(target)).ok,false);assert.equal(calls.filter(x=>x.method==='PUT').length,0);
  const approval=await w.approve(target,head,base);assert.equal(approval.requiredReviewCount,0);
  assert.equal((await w.execute(target)).status,'remote_merge_verified');
  assert.equal((await w.execute(target)).ok,false);assert.equal(calls.filter(x=>x.method==='PUT').length,1);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('no PR-required protection, unknown review policy, force permission or unsupported review policy fail closed',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'faceboard-merge-worker-'));
 try{
  for(const opts of [{noProtection:true},{missingReviewPolicy:true},{force:true},{codeowners:true},{reviewCount:null},{reviewCount:7},{reviewCount:1,dismissStale:false}]){
   const {fetchImpl,calls}=fakeGitHub({reviewCount:0,...opts});
   const w=mergeWorker({enabled:()=>true,load:()=>({dir,repositories:new Set([repository]),token:'synthetic'}),fetchImpl});
   assert.equal((await w.preflight(target)).eligible,false,JSON.stringify(opts));
   await assert.rejects(w.approve(target,head,base),/mismatch/);
   assert.equal((await w.execute(target)).ok,false);assert.equal(calls.some(x=>x.method==='PUT'),false);
  }
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('accept both opaque and stateless installation token formats, never PAT/OAuth or malformed headers',()=>{
 const old='ghs_'+'a'.repeat(36),modern='ghs_123456_'+'a'.repeat(40)+'.'+'b_-'.repeat(100)+'.'+'c'.repeat(160);
 for(const v of [old,modern])assert.equal(installationTokenFormat(v),true);
 for(const v of [null,'ghp_'+'a'.repeat(36),'github_pat_'+'a'.repeat(36),'ghu_'+'a'.repeat(36),'gho_'+'a'.repeat(36),'ghr_'+'a'.repeat(36),'ghs_short','ghs_'+'a'.repeat(4090),modern+'\r\nAuthorization: other',modern+'.x',modern.replace('123456_','invalid_'),old+'.x','ghs_'+'.'+ 'a'.repeat(40)+'.x',modern+' '])assert.equal(installationTokenFormat(v),false);
});
