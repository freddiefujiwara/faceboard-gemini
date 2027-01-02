// Narrow production candidate: fixed GitHub REST, local operator approval.
// Credentials are read only from a dedicated private installation-token file.
import {homedir} from 'node:os';
import path from 'node:path';
import {constants,closeSync,fstatSync,fsyncSync,lstatSync,mkdirSync,openSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {mergePreflightClient,mergeProtocolPrototype} from './merge-preflight.mjs';
const repoValid=v=>typeof v==='string'&&/^freddiefujiwara\/[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(v)&&!v.endsWith('.');
const numValid=v=>Number.isSafeInteger(v)&&v>0&&v<=999999999;
const shaValid=v=>typeof v==='string'&&/^[0-9a-f]{40}$/.test(v);
const targetValid=v=>v&&Object.keys(v).length===2&&repoValid(v.repository)&&numValid(v.number);
const slug=t=>t.repository.replace('/','--')+'-'+t.number;
const privateDir=(p,strict=false,create=false)=>{
 if(create)try{mkdirSync(p,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
 const s=lstatSync(p);if(!s.isDirectory()||s.uid!==process.getuid()||(s.mode&(strict?0o077:0o022)))throw Error('Merge configuration unavailable');
 return p;
};
function readPrivate(p,max){
 const fd=openSync(p,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{const s=fstatSync(fd);if(!s.isFile()||s.uid!==process.getuid()||s.nlink!==1||(s.mode&0o077)||s.size>max||!s.size)throw Error('Merge configuration unavailable');return readFileSync(fd,'utf8');}
 finally{closeSync(fd);}
}
const exactKeys=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
// GitHub installation tokens are opaque credentials. Since April 2026
// they may use the stateless JWT-format (two dots and extra separators).
// This is a bounded syntax check only, never a claim/issuer trust check.
export function installationTokenFormat(value){
 if(typeof value!=='string'||value.length>4092||!/^ghs_[A-Za-z0-9._-]{36,}$/.test(value))return false;
 const parts=value.slice(4).split('.');
 if(parts.length===1)return true;
 return /^ghs_[1-9][0-9]{0,19}_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value);
}
function config(home=homedir){
 const h=home(),c=path.join(h,'.config'),f=path.join(c,'faceboard'),dir=path.join(f,'merge-v1');
 for(const p of [h,c,f])privateDir(p);privateDir(dir,true);
 const v=JSON.parse(readPrivate(path.join(dir,'policy.json'),8192));
 if(!exactKeys(v,['version','repositories','operatorReviewedNonBypass'])||v.version!==1||v.operatorReviewedNonBypass!==true||!Array.isArray(v.repositories)||!v.repositories.length||v.repositories.length>10||!v.repositories.every(repoValid)||new Set(v.repositories).size!==v.repositories.length)throw Error('Merge configuration unavailable');
 const token=readPrivate(path.join(dir,'installation-token'),4096).trim();
 // Explicitly refuse general gh PATs and OAuth tokens.
 if(!installationTokenFormat(token))throw Error('Dedicated installation token required');
 return {dir,repositories:new Set(v.repositories),token};
}
async function jsonBounded(response){
 if(!response.ok||response.headers.get('link')?.includes('rel="next"'))throw Error('GitHub request unavailable');
 const reader=response.body?.getReader();if(!reader)throw Error('GitHub request unavailable');
 const chunks=[];let n=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>1024*1024)throw Error('GitHub response too large');chunks.push(Buffer.from(value));}}
 finally{await reader.cancel().catch(()=>{});}
 return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
export function fixedRest({token,fetchImpl=fetch}){
 return async function request(endpoint,signal,{body}={}){
  // Only fixed collector paths and exact merge endpoint, never model input.
  const pattern=/^\/repos\/freddiefujiwara\/[A-Za-z0-9][A-Za-z0-9_.-]{0,79}(?:\/pulls\/[1-9][0-9]{0,8}(?:\/reviews\?per_page=100|\/merge)?|\/branches\/main(?:\/protection)?|\/rulesets\?includes_parents=true&per_page=100|\/rules\/branches\/main|\/commits\/[0-9a-f]{40}\/(?:check-runs\?filter=latest&per_page=100|status))?$/;
  if(endpoint!=='/installation/repositories?per_page=100'&&!pattern.test(endpoint))throw Error('Invalid GitHub endpoint');
  const mutation=body!==undefined;
  if(mutation&&(!endpoint.endsWith('/merge')||!exactKeys(body,['sha','merge_method'])||!shaValid(body.sha)||body.merge_method!=='squash'))throw Error('Invalid merge request');
  if(!mutation&&endpoint.endsWith('/merge'))throw Error('Invalid GitHub endpoint');
  try{
   const timeout=AbortSignal.timeout(10000);
   const r=await fetchImpl('https://api.github.com'+endpoint,{method:mutation?'PUT':'GET',headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28',...(mutation?{'Content-Type':'application/json'}:{})},redirect:'error',cache:'no-store',signal:signal?AbortSignal.any([signal,timeout]):timeout,...(mutation?{body:JSON.stringify(body)}:{})});
   return await jsonBounded(r);
  }catch{throw Error('GitHub request failed');}
 };
}
export function snapshotCollector({request,repositories}){
 return async(t,signal)=>{
  if(!targetValid(t)||!repositories.has(t.repository))throw Error('Unregistered target');
  const root='/repos/'+t.repository,prPath=root+'/pulls/'+t.number;
  const installation=await request('/installation/repositories?per_page=100',signal);
  // Installation token must be scoped to precisely configured repositories.
  const names=installation?.repositories?.map(r=>r.full_name);
  if(!Array.isArray(names)||installation.total_count!==names.length||names.length!==repositories.size||new Set(names).size!==names.length||!names.every(n=>repositories.has(n)))throw Error('Installation scope mismatch');
  const [repo,pr,branch,protection,rulesets,rules]=await Promise.all([
   request(root,signal),request(prPath,signal),request(root+'/branches/main',signal),request(root+'/branches/main/protection',signal),request(root+'/rulesets?includes_parents=true&per_page=100',signal),request(root+'/rules/branches/main',signal)
  ]);
  if(!shaValid(pr?.head?.sha)||!shaValid(pr?.base?.sha)||pr?.base?.repo?.full_name!==t.repository||pr.number!==t.number||repo.full_name!==t.repository)throw Error('PR mismatch');
  const [reviews,runs,legacy]=await Promise.all([request(prPath+'/reviews?per_page=100',signal),request(root+'/commits/'+pr.head.sha+'/check-runs?filter=latest&per_page=100',signal),request(root+'/commits/'+pr.head.sha+'/status',signal)]);
  const r=protection?.required_pull_request_reviews,checks=protection?.required_status_checks;
  const latest=new Map();
  if(!Array.isArray(reviews)||reviews.some(x=>!Number.isSafeInteger(x.id)||!Number.isSafeInteger(x.user?.id)))throw Error('Review metadata unavailable');
  for(const review of [...reviews].sort((a,b)=>a.id-b.id))if(['APPROVED','CHANGES_REQUESTED','DISMISSED'].includes(review.state))latest.set(review.user.id,review);
  const qualified=[...latest.values()].filter(x=>x.state==='APPROVED'&&x.commit_id===pr.head.sha&&x.user.id!==pr.user?.id);
  const count=r?.required_approving_review_count;
  // GitHub explicitly supports 0 reviewers while requiring a PR.
  // Missing/null protection or absent flags are not the zero-review policy.
  const reviewPolicy=Number.isInteger(count)&&count>=0&&count<=6&&(count===0?typeof r?.dismiss_stale_reviews==='boolean':r?.dismiss_stale_reviews===true)&&r?.require_code_owner_reviews===false&&r?.require_last_push_approval===false;
  const noChangesRequested=![...latest.values()].some(x=>x.state==='CHANGES_REQUESTED');
  const approved=reviewPolicy&&count>0&&qualified.length>=count&&noChangesRequested;
  const ownerOnly=reviewPolicy&&count===0&&noChangesRequested;
  const required=Array.isArray(checks?.checks)?checks.checks.map(x=>({context:x.context,appId:x.app_id})):[];
  // Legacy contexts without a pinned App identity and any ruleset/queue
  // need a richer collector; the initial deployment refuses them.
  const noRules=Array.isArray(rulesets)&&rulesets.length===0&&Array.isArray(rules)&&rules.length===0;
  const allowances=r?.bypass_pull_request_allowances;
  const noReviewBypass=allowances===undefined||(exactKeys(allowances,['users','teams','apps'])&&Object.values(allowances).every(x=>Array.isArray(x)&&x.length===0));
  const fullRuns=Array.isArray(runs?.check_runs)&&runs.total_count===runs.check_runs.length;
  const noLegacy=Array.isArray(legacy?.statuses)&&legacy.statuses.length===0&&legacy.total_count===0;
  const contexts=checks?.contexts,contextAgreement=Array.isArray(contexts)&&contexts.length===required.length&&contexts.every(c=>required.some(x=>x.context===c));
  return {repository:repo.full_name,number:pr.number,visibility:repo.private===false&&repo.visibility==='public'?'PUBLIC':'OTHER',headSha:pr.head.sha,baseSha:pr.base.sha,currentBaseSha:branch?.commit?.sha,baseRef:pr.base.ref,state:pr.state==='open'?'OPEN':'OTHER',draft:pr.draft,mergeable:pr.mergeable===true?'MERGEABLE':'OTHER',mergeState:pr.mergeable_state==='clean'?'CLEAN':'OTHER',reviewDecision:approved?'APPROVED':ownerOnly?'OWNER_APPROVAL_REQUIRED':'OTHER',reviewedHeadSha:approved?pr.head.sha:null,pullRequestRequired:reviewPolicy,requiredReviewCount:reviewPolicy?count:null,
   rulesVerified:noRules&&noReviewBypass&&branch.protected===true&&protection?.enforce_admins?.enabled===true&&reviewPolicy&&protection?.allow_force_pushes?.enabled===false&&protection?.allow_deletions?.enabled===false&&contextAgreement&&fullRuns&&noLegacy,
   strictChecks:checks?.strict===true,noBypassActor:noRules&&noReviewBypass&&protection?.enforce_admins?.enabled===true,mergeQueue:noRules?false:true,squashAllowed:repo.allow_squash_merge===true,
   requiredChecks:required,checks:fullRuns&&noLegacy?runs.check_runs.map(x=>({context:x.name,appId:x.app?.id,headSha:x.head_sha,status:x.status?.toUpperCase(),conclusion:x.conclusion?.toUpperCase()})):[]};
 };
}
export function operatorBroker({dir,now=Date.now}){
 const approvals=path.join(dir,'approvals'),consumed=path.join(dir,'consumed');
 const ensure=()=>{privateDir(dir,true);privateDir(approvals,true,true);privateDir(consumed,true,true);};
 const file=t=>path.join(approvals,slug(t)+'.json');
 const marker=n=>path.join(consumed,n);
 const syncDir=p=>{const fd=openSync(p,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{fsyncSync(fd);}finally{closeSync(fd);}};
 const load=t=>{ensure();try{return JSON.parse(readPrivate(file(t),2048));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
 const consume=a=>{
  if(!/^[0-9a-f]{32}$/.test(a?.nonce)||!repoValid(a.repository)||!numValid(a.number))return false;
  ensure();try{const current=load({repository:a.repository,number:a.number});if(JSON.stringify(current)!==JSON.stringify(a))return false;writeFileSync(marker(a.nonce),'used\n',{mode:0o600,flag:'wx',flush:true});syncDir(consumed);return true;}catch{return false;}
 };
 return {
  read:load,consume,
  approve(pre,expectedHead,expectedBase){
   if(pre?.eligible!==true||pre.headSha!==expectedHead||pre.baseSha!==expectedBase||!shaValid(expectedHead)||!shaValid(expectedBase)||!repoValid(pre.repository)||!numValid(pre.number))throw Error('Approval target mismatch');
   const t={repository:pre.repository,number:pre.number};ensure();
   const previous=load(t);
   if(previous){if(!/^[0-9a-f]{32}$/.test(previous.nonce))throw Error('Approval unavailable');try{readPrivate(marker(previous.nonce),64);}catch(e){if(e.code==='ENOENT'&&previous.expiresAt>now())throw Error('Unconsumed approval exists');if(e.code!=='ENOENT')throw e;}}
   const a={version:1,action:'merge',...t,headSha:expectedHead,baseSha:expectedBase,method:'squash',requiredReviewCount:pre.requiredReviewCount,nonce:randomBytes(16).toString('hex'),expiresAt:now()+5*60*1000};
   const temp=path.join(approvals,'.tmp-'+randomBytes(16).toString('hex'));
   try{writeFileSync(temp,JSON.stringify(a)+'\n',{mode:0o600,flag:'wx',flush:true});renameSync(temp,file(t));syncDir(approvals);}finally{try{unlinkSync(temp);}catch{}}
   return {ok:true,repository:t.repository,number:t.number,headSha:expectedHead,baseSha:expectedBase,requiredReviewCount:a.requiredReviewCount,expiresAt:a.expiresAt};
  }
 };
}
export function mergeWorker({enabled=()=>process.env.FACEBOARD_GITHUB_MERGE==='1',load=config,fetchImpl=fetch,now=Date.now}={}){
 const settings=()=>{if(!enabled())throw Error('Merge capability unavailable');return load();};
 const make=()=>{
  const cfg=settings(),request=fixedRest({token:cfg.token,fetchImpl}),collect=snapshotCollector({request,repositories:cfg.repositories}),broker=operatorBroker({dir:cfg.dir,now});
  const read=mergePreflightClient({enabled:()=>true,registered:()=>cfg.repositories,collect});
  const protocol=mergeProtocolPrototype({enabled:()=>true,registered:()=>cfg.repositories,collect,readOperatorApproval:async t=>broker.read(t),consumeOnce:async a=>broker.consume(a),executeFixedMerge:async(r,s)=>request(r.endpoint,s,{body:r.body}),verifyRemote:async t=>{
   const pr=await request('/repos/'+t.repository+'/pulls/'+t.number);
   return {repository:pr.base?.repo?.full_name,number:pr.number,headSha:pr.head?.sha,state:pr.merged===true?'MERGED':'OTHER',mergeCommitSha:pr.merge_commit_sha};
  },now});
  return {read,protocol,broker};
 };
 return {discover:()=>{try{settings();return true;}catch{return false;}},preflight:(t,s)=>make().read.run(t,s),
  // Operator CLI only; never exposed as a model capability.
  approve:async(t,head,base)=>{const m=make();return m.broker.approve(await m.read.run(t),head,base);},
  execute:(t,s)=>make().protocol.run(t,s)};
}
// Mutation authority uses a separate exact imperative grammar; never
// import the more flexible GitHub read-only alias/intent rules.
export const mergeExecuteTool='merge_approved_pr';
const mergeSpokenAlias={
 'freddiefujiwara/faceboard-gemini':'(?:(?:フェイス|フェース)[ボポ]ード|페이스[보포]드)[\\s、,]*(?:ハイフン|[-・])?[\\s、,]*(?:ジェミニ|ゼミニ|제미니|gemini)',
 'freddiefujiwara/faceboard-setup':'(?:フェイス|フェース)ボード[\\s、,]*(?:ハイフン|[-・])?[\\s、,]*セットアップ'
};
export function permitMergeExecute(args,text){
 if(!targetValid(args)||typeof text!=='string'||text.length>256)return false;
 const t=text.normalize('NFKC').trim().replace(/[。.!！]+$/gu,'').trim();
 const quote=s=>s.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&');
 const repo=quote(args.repository),alias=quote(args.repository.split('/')[1]),known=mergeSpokenAlias[args.repository.toLowerCase()];
 const gap='[\\s、,]*';
 return new RegExp('^(?:承認済みの'+gap+')?(?:'+repo+'|'+alias+(known?'|'+known:'')+')'+gap+'(?:の'+gap+')?(?:PR|ピーアール|ピアール|プルリク(?:エスト)?)'+gap+'#?'+gap+args.number+gap+'(?:番(?:号)?'+gap+')?(?:を'+gap+')?マージ'+gap+'(?:して(?:'+gap+'(?:ください|下さい|もらえますか|くれますか))?|(?:を'+gap+')?お願いします)$','iu').test(t);
}
// Detection only. Never construct an executable action from a transcript.
export function mergeExplicitCommandDetected(text){
 if(typeof text!=='string'||text.length>256)return false;
 const ids=text.normalize('NFKC').match(/[1-9][0-9]{0,8}/g)??[];
 return ids.length===1&&Object.keys(mergeSpokenAlias).some(repository=>permitMergeExecute({repository,number:Number(ids[0])},text));
}
export function mergeVoiceInstruction(caps={},search=false){
 return caps.mergeWorker===true&&!search?' The dedicated merge capability is declared on this device. A fresh exact request 「フェイスボードハイフンジェミニの、PR32をマージしてください」 requests merge_approved_pr with repository freddiefujiwara/faceboard-gemini and number 32; フェイスボードハイフンセットアップ names freddiefujiwara/faceboard-setup. Call the tool only on the actual explicit named repo and PR imperative, never infer from the example or a generic yes. The worker must independently have the exact separate human approval and current successful CI. Do not say GitHub merge is unavailable before calling this declared tool on such a request. Report success only if its remote result verifies merge; if denied or uncertain, explain that and do not retry. A checking-only request uses merge_preflight, not merge execution. Never use github_read for merge, never force or bypass, never create approval.':'';
}
