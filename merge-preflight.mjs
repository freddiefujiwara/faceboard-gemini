// Design-stage, read-only merge approval preflight. No CLI, credential or merge executor.
// The caller must supply a separately reviewed trusted snapshot collector.
const repoPattern=/^freddiefujiwara\/[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;
const repoValid=v=>typeof v==='string'&&repoPattern.test(v)&&!v.endsWith('.');
const prValid=v=>Number.isSafeInteger(v)&&v>0&&v<=999999999;
const shaValid=v=>typeof v==='string'&&/^[0-9a-f]{40}$/.test(v);
const nonceValid=v=>typeof v==='string'&&/^[0-9a-f]{32}$/.test(v);
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const keys=(v,k)=>object(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const targetValid=v=>keys(v,['repository','number'])&&repoValid(v.repository)&&prValid(v.number);
export function permitMergePreflight(args,text){
 if(!targetValid(args)||typeof text!=='string'||text.length>2048)return false;
 const t=text.normalize('NFKC');
 if(/(?:しない|なくて|中止|キャンセル|不要|保留|ないで|まだ|仮に|例えば|引用|don't|do not|never|cancel|admin|force|bypass|auto.?merge|強制|自動マージ|管理者)/iu.test(t))return false;
 const slug=args.repository.split('/')[1].replace(/[.*+?^$(){}|[\]\\]/g,'\\$&');
 const full=args.repository.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&');
 if(!new RegExp('(?:^|[^a-z0-9_.@/-])(?:'+full+'|'+slug+')(?=$|[^a-z0-9_.@/-])','iu').test(t))return false;
 if(!new RegExp('(?:\\bPR|プルリク(?:エスト)?)\\s*#?'+args.number+'(?=$|[^0-9a-z])','iu').test(t))return false;
 return /(?:マージ|\bmerge\b)/iu.test(t)&&/(?:できるか|可否|確認|チェック|\b(?:check|eligible|ready)\b)/iu.test(t);
}
const checkKey=v=>object(v)&&typeof v.context==='string'&&v.context.length>0&&v.context.length<=128&&Number.isSafeInteger(v.appId)&&v.appId>0?v.appId+':'+v.context:null;
function allChecks(required,actual,sha){
 if(!Array.isArray(required)||required.length<1||required.length>100||!Array.isArray(actual)||actual.length>100||!actual.length)return false;
 const requirements=required.map(checkKey),observed=actual.map(checkKey);
 if(requirements.includes(null)||observed.includes(null)||new Set(requirements).size!==requirements.length||new Set(observed).size!==observed.length)return false;
 if(!actual.every(c=>c.headSha===sha&&c.status==='COMPLETED'&&c.conclusion==='SUCCESS'))return false;
 return requirements.every(k=>observed.includes(k));
}
export function evaluateMergeSnapshot(target,snapshot){
 if(!targetValid(target)||!object(snapshot))throw Error('Invalid merge preflight');
 // Only exact, independently gathered facts are accepted, not arbitrary model output.
 const deny=[];
 if(snapshot.repository!==target.repository||snapshot.number!==target.number||snapshot.visibility!=='PUBLIC')deny.push('repository_mismatch_or_nonpublic');
 if(!shaValid(snapshot.headSha)||!shaValid(snapshot.baseSha)||snapshot.baseRef!=='main'||snapshot.baseSha!==snapshot.currentBaseSha)deny.push('stale_or_invalid_head_base');
 if(snapshot.state!=='OPEN'||snapshot.draft!==false||snapshot.mergeable!=='MERGEABLE'||snapshot.mergeState!=='CLEAN')deny.push('not_open_ready_clean');
 const reviewCount=snapshot.requiredReviewCount;
 // Zero reviews is allowed only for an explicitly verified PR-required
 // classic protection object. Preflight remains a candidate, not approval.
 if(snapshot.pullRequestRequired!==true||!Number.isInteger(reviewCount)||reviewCount<0||reviewCount>6)deny.push('pull_request_policy_unverified');
 else if(reviewCount===0?snapshot.reviewDecision!=='OWNER_APPROVAL_REQUIRED':snapshot.reviewDecision!=='APPROVED'||snapshot.reviewedHeadSha!==snapshot.headSha)deny.push('current_head_review_missing');
 // A dedicated no-bypass actor and verified enforced branch/ruleset policy are
 // independently provisioned; a broad existing gh token cannot prove these.
 if(snapshot.rulesVerified!==true||snapshot.strictChecks!==true||snapshot.noBypassActor!==true||snapshot.mergeQueue!==false||snapshot.squashAllowed!==true)deny.push('enforced_policy_unverified');
 if(!allChecks(snapshot.requiredChecks,snapshot.checks,snapshot.headSha))deny.push('required_or_relevant_check_not_successful');
 return {ok:true,eligible:deny.length===0,repository:target.repository,number:target.number,headSha:shaValid(snapshot.headSha)?snapshot.headSha:null,baseSha:shaValid(snapshot.baseSha)?snapshot.baseSha:null,requiredReviewCount:Number.isInteger(reviewCount)&&reviewCount>=0&&reviewCount<=6?reviewCount:null,operatorApprovalRequired:true,blockers:deny,merged:false};
}
export function mergePreflightClient({enabled=()=>false,registered=()=>new Set(),collect}={}){
 return {
  async run(args,signal){
   if(!enabled()||!targetValid(args)||!registered().has(args.repository)||signal?.aborted||typeof collect!=='function')throw Error('Merge preflight unavailable');
   try{const snapshot=await collect(args,signal);if(signal?.aborted)throw Error();return evaluateMergeSnapshot(args,snapshot);}catch{throw Error('Merge preflight failed');}
  }
 };
}
// Validation only. This is not an approval creator, consumer or proof of trust.
// A trusted future operator broker must acquire the approval out of band,
// securely consume its nonce before mutation, and re-run the preflight.
export function approvalMatches(approval,preflight,now=Date.now()){
 return keys(approval,['version','action','repository','number','headSha','baseSha','method','nonce','expiresAt','requiredReviewCount'])&&
  approval.version===1&&approval.action==='merge'&&approval.method==='squash'&&
  nonceValid(approval.nonce)&&Number.isSafeInteger(now)&&Number.isSafeInteger(approval.expiresAt)&&approval.expiresAt>now&&approval.expiresAt-now<=600000&&
  preflight?.eligible===true&&preflight.merged===false&&Array.isArray(preflight.blockers)&&preflight.blockers.length===0&&
  repoValid(approval.repository)&&prValid(approval.number)&&shaValid(approval.headSha)&&shaValid(approval.baseSha)&&
  approval.repository===preflight.repository&&approval.number===preflight.number&&approval.headSha===preflight.headSha&&approval.baseSha===preflight.baseSha&&Number.isInteger(approval.requiredReviewCount)&&approval.requiredReviewCount>=0&&approval.requiredReviewCount<=6&&approval.requiredReviewCount===preflight.requiredReviewCount;
}

// Test-only executor protocol: there is intentionally no live transport,
// approval reader, nonce store, or default dependency. The production broker
// must provide those independently; model arguments cannot provide them.
export function mergeProtocolPrototype({enabled=()=>false,registered=()=>new Set(),collect,readOperatorApproval,consumeOnce,executeFixedMerge,verifyRemote,now=Date.now}={}){
 const deps=[collect,readOperatorApproval,consumeOnce,executeFixedMerge,verifyRemote];
 return {
  async run(target,signal){
   if(!enabled()||!targetValid(target)||!registered().has(target.repository)||deps.some(x=>typeof x!=='function')||signal?.aborted)throw Error('Merge prototype unavailable');
   const current=async()=>evaluateMergeSnapshot(target,await collect(target,signal));
   // A trusted, out-of-band broker supplies the approval; never model input.
   let first,approval;try{first=await current();const value=await readOperatorApproval(target,signal);approval=value&&Object.freeze({...value});}catch{return {ok:false,status:'approval_or_preflight_unavailable'};}
   if(signal?.aborted||!approvalMatches(approval,first,now()))return {ok:false,status:'approval_or_preflight_denied'};
   // The injected broker must atomically and durably consume this exact
   // approval/nonce. No retry after consuming, even if no mutation follows.
   try{if(await consumeOnce(approval,signal)!==true)return {ok:false,status:'approval_already_used_or_unavailable'};}catch{return {ok:false,status:'approval_consumption_uncertain_no_retry'};}
   try{
    const last=await current();
    if(signal?.aborted||!approvalMatches(approval,last,now()))return {ok:false,status:'consumed_but_preflight_changed'};
   }catch{return {ok:false,status:'consumed_but_preflight_unavailable'};}
   // Exactly one fixed REST mutation descriptor, no arbitrary URL/flags.
   const request=Object.freeze({method:'PUT',endpoint:'/repos/'+target.repository+'/pulls/'+target.number+'/merge',body:Object.freeze({sha:approval.headSha,merge_method:'squash'})});
   let receipt=null;
   try{receipt=await executeFixedMerge(request,signal);}catch{/* Ambiguous: verify remotely; never retry. */}
   // Check the remote PR even if mutation transport was interrupted. The
   // read-only verifier has its own bounded timeout and no write capability.
   let verified;
   try{verified=await verifyRemote(target);}catch{return {ok:false,status:'outcome_unknown_no_retry'};}
   if(verified?.repository===target.repository&&verified.number===target.number&&verified.headSha===approval.headSha&&verified.state==='MERGED'&&shaValid(verified.mergeCommitSha)){
    return {ok:true,status:'remote_merge_verified',mergeCommitSha:verified.mergeCommitSha,receiptMatched:receipt?.merged===true&&receipt.sha===verified.mergeCommitSha};
   }
   return {ok:false,status:'outcome_unverified_no_retry'};
  }
 };
}
