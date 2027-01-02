import test from 'node:test';
import assert from 'node:assert/strict';
import {permitMergePreflight,evaluateMergeSnapshot,mergePreflightClient,approvalMatches,mergeProtocolPrototype} from '../merge-preflight.mjs';
const target={repository:'freddiefujiwara/faceboard-gemini',number:29};
const head='a'.repeat(40),base='b'.repeat(40);
const check={context:'Node CI',appId:42,headSha:head,status:'COMPLETED',conclusion:'SUCCESS'};
const snapshot={...target,visibility:'PUBLIC',headSha:head,baseSha:base,currentBaseSha:base,baseRef:'main',state:'OPEN',draft:false,mergeable:'MERGEABLE',mergeState:'CLEAN',reviewDecision:'APPROVED',reviewedHeadSha:head,pullRequestRequired:true,requiredReviewCount:1,rulesVerified:true,strictChecks:true,noBypassActor:true,mergeQueue:false,squashAllowed:true,requiredChecks:[{context:'Node CI',appId:42}],checks:[check]};
test('explicit repo + PR + preflight intent only',()=>{
 assert.equal(permitMergePreflight(target,'faceboard-gemini PR29 マージできるか確認して'),true);
 for(const t of ['faceboard-gemini PR290のマージ可否を確認','other/faceboard-gemini PR29 マージ可否を確認','faceboard-gemini PR29 マージして','faceboard-gemini PR29 強制マージ可否を確認','faceboard-gemini PR29 マージ可否を確認しないで'])assert.equal(permitMergePreflight(target,t),false,t);
});
test('preflight fails closed for every important prerequisite',()=>{
 assert.equal(evaluateMergeSnapshot(target,snapshot).eligible,true);
 for(const update of [{visibility:'PRIVATE'},{number:30},{baseRef:'dev'},{currentBaseSha:'c'.repeat(40)},{state:'CLOSED'},{draft:true},{mergeable:'CONFLICTING'},{mergeState:'BLOCKED'},{reviewDecision:'REVIEW_REQUIRED'},{reviewedHeadSha:'c'.repeat(40)},{rulesVerified:false},{strictChecks:false},{noBypassActor:false},{mergeQueue:true},{squashAllowed:false},{checks:[]},{requiredChecks:[]},{checks:[{...check,appId:43}]},{checks:[{...check,headSha:base}]},{checks:[{...check,conclusion:'SKIPPED'}]},{checks:[check,{...check,context:'integration',conclusion:'FAILURE'}]}]){
  const r=evaluateMergeSnapshot(target,{...snapshot,...update});assert.equal(r.eligible,false,JSON.stringify(update));assert.equal(r.merged,false);
 }
});
test('fake collector only; default off and unregistered/aborted targets rejected',async()=>{
 let count=0;const collect=async()=>{count++;return snapshot;};
 await assert.rejects(mergePreflightClient({collect}).run(target),/unavailable/);
 const c=mergePreflightClient({enabled:()=>true,registered:()=>new Set([target.repository]),collect});
 await assert.rejects(c.run({...target,repository:'freddiefujiwara/faceboard-setup'}),/unavailable/);
 await assert.rejects(c.run(target,AbortSignal.abort()),/unavailable/);
 assert.equal((await c.run(target)).eligible,true);assert.equal(count,1);
 assert.deepEqual(Object.keys(c),['run']); // No executable merge, approve, or write method.
});
test('operator approval is exact repo/PR/head/base/nonce/expiry and fixed method',()=>{
 const pre=evaluateMergeSnapshot(target,snapshot),now=1000,approval={version:1,action:'merge',...target,headSha:head,baseSha:base,method:'squash',requiredReviewCount:1,nonce:'1'.repeat(32),expiresAt:now+60000};
 assert.equal(approvalMatches(approval,pre,now),true);
 for(const update of [{number:30},{headSha:base},{baseSha:head},{method:'merge'},{action:'admin'},{nonce:'bad'},{expiresAt:now},{expiresAt:now+600001},{force:true}])assert.equal(approvalMatches({...approval,...update},pre,now),false);
 assert.equal(approvalMatches(approval,{...pre,eligible:false},now),false);
});
test('test-only protocol consumes a one-use approval, rechecks exact scope, sends one fixed REST descriptor and verifies',async()=>{
 const nonce='1'.repeat(32),now=1000,approval={version:1,action:'merge',...target,headSha:head,baseSha:base,method:'squash',requiredReviewCount:1,nonce,expiresAt:now+60000};
 const mergeCommitSha='c'.repeat(40),calls=[];let used=false;
 const prototype=mergeProtocolPrototype({enabled:()=>true,registered:()=>new Set([target.repository]),now:()=>now,
  collect:async()=>{calls.push('collect');return snapshot;},
  readOperatorApproval:async()=>{calls.push('approval');return approval;},
  consumeOnce:async a=>{calls.push('consume');assert.deepEqual(a,approval);if(used)return false;used=true;return true;},
  executeFixedMerge:async request=>{calls.push('mutate');assert.deepEqual(request,{method:'PUT',endpoint:'/repos/freddiefujiwara/faceboard-gemini/pulls/29/merge',body:{sha:head,merge_method:'squash'}});return {merged:true,sha:mergeCommitSha};},
  verifyRemote:async()=>{calls.push('verify');return {...target,headSha:head,state:'MERGED',mergeCommitSha};}
 });
 assert.deepEqual(await prototype.run(target),{ok:true,status:'remote_merge_verified',mergeCommitSha,receiptMatched:true});
 assert.deepEqual(calls,['collect','approval','consume','collect','mutate','verify']);
 assert.deepEqual(await prototype.run(target),{ok:false,status:'approval_already_used_or_unavailable'});
 assert.equal(calls.filter(x=>x==='mutate').length,1);
});
test('changed scope after nonce consumption prevents mutation; ambiguous execution never retries',async()=>{
 const approval={version:1,action:'merge',...target,headSha:head,baseSha:base,method:'squash',requiredReviewCount:1,nonce:'1'.repeat(32),expiresAt:61000};
 let reads=0,mutations=0;
 const options={enabled:()=>true,registered:()=>new Set([target.repository]),now:()=>1000,readOperatorApproval:async()=>approval,consumeOnce:async()=>true,
  executeFixedMerge:async()=>{mutations++;throw Error('sensitive transport failure');},verifyRemote:async()=>({...target,headSha:head,state:'OPEN'})};
 const changed=mergeProtocolPrototype({...options,collect:async()=>++reads===1?snapshot:{...snapshot,currentBaseSha:'d'.repeat(40)}});
 assert.deepEqual(await changed.run(target),{ok:false,status:'consumed_but_preflight_changed'});assert.equal(mutations,0);
 const failure=mergeProtocolPrototype({...options,collect:async()=>snapshot});
 assert.deepEqual(await failure.run(target),{ok:false,status:'outcome_unverified_no_retry'});assert.equal(mutations,1);
 const unavailable=mergeProtocolPrototype({...options,collect:async()=>snapshot,verifyRemote:async()=>{throw Error('offline');}});
 assert.deepEqual(await unavailable.run(target),{ok:false,status:'outcome_unknown_no_retry'});assert.equal(mutations,2);
});
test('review requirement count is explicit and bound to exact operator approval',()=>{
 const owner=evaluateMergeSnapshot(target,{...snapshot,requiredReviewCount:0,reviewDecision:'OWNER_APPROVAL_REQUIRED',reviewedHeadSha:null});
 assert.equal(owner.eligible,true);assert.equal(owner.operatorApprovalRequired,true);
 const now=1000,a={version:1,action:'merge',...target,headSha:head,baseSha:base,method:'squash',requiredReviewCount:0,nonce:'1'.repeat(32),expiresAt:now+60000};
 assert.equal(approvalMatches(a,owner,now),true);
 assert.equal(approvalMatches(a,evaluateMergeSnapshot(target,snapshot),now),false);
 assert.equal(evaluateMergeSnapshot(target,{...snapshot,requiredReviewCount:0,pullRequestRequired:false,reviewDecision:'OWNER_APPROVAL_REQUIRED'}).eligible,false);
 assert.equal(evaluateMergeSnapshot(target,{...snapshot,requiredReviewCount:null,reviewDecision:'OWNER_APPROVAL_REQUIRED'}).eligible,false);
});
