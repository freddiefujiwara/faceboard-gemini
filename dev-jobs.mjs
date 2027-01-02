import {spawn} from 'node:child_process';
import {lstatSync,accessSync,constants} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';

const helper=selection=>path.join(homedir(),'.local','bin',selection==='local-readme-v2'?'faceboard-dev-local-job-v2':selection==='local-readme'?'faceboard-dev-local-job':'faceboard-dev-job');
const selectedMode=()=>{
 for(const selection of ['local-readme-v2','local-readme']){
  try{lstatSync(helper(selection));return selection;}catch(e){if(e.code!=='ENOENT')return selection;}
 }
 return 'fixture';
};
const idValid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const repositoryValid=v=>typeof v==='string'&&/^freddiefujiwara\/[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(v);
const prValid=(url,repo)=>repositoryValid(repo)&&typeof url==='string'&&url.startsWith('https://github.com/'+repo+'/pull/')&&/^[1-9][0-9]*$/.test(url.slice(('https://github.com/'+repo+'/pull/').length));
const repoValid=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,48}$/.test(v);
const taskValid=v=>typeof v==='string'&&v.length>=1&&v.length<=1000&&!/[\x00-\x1f\x7f]/u.test(v)&&v===v.trim();
const keys=(o,k)=>Object.keys(o).length===k.length&&k.every(x=>Object.hasOwn(o,x));
const operations=new Set(['submit_dev_job','submit_approved_dev_job','job_status','cancel_job']);
export const isDevJob=name=>operations.has(name);
// Parameterless opt-in only. The approved repository, base and task stay in
// the trusted local worker; only an exact spoken imperative can start it.
export function approvedDevIntent(args,text){
 if(typeof text!=='string'||text.length>1000||!args||typeof args!=='object'||Array.isArray(args)||!keys(args,[]))return 'not_explicit';
 const normalized=text.normalize('NFKC').replace(/\s+/gu,'');
 if(/(?:しない|しなく|やめ|止め|中止|キャンセル|不要|保留|まだ|待って|待ち|見送|取り消|取消|ないで|ずに|not|don't|never|hold|wait|cancel)/iu.test(normalized))return 'negative_intent';
 // Preserve question marks, quotation and conditional words: they are not
 // commands. Only transcription whitespace and terminal punctuation vary.
 const command=normalized.replace(/[、,]/gu,'').replace(/[。.!！]+$/gu,'');
 if(/^(?:開発開始|開発を開始)$/u.test(command))return 'accepted';
 return /^(?:承認済みの|承認した)(?:開発(?:ジョブ|作業)?|作業)を?(?:(?:始めて|開始して|実行して|着手して|進めて)(?:ください|下さい|お願いします)?|お願いします|開始お願いします|実行お願いします)$/u.test(command)?'accepted':'not_explicit';
}
export function permitDevJob(name,args,text){
 if(name==='submit_approved_dev_job')return approvedDevIntent(args,text)==='accepted';
 if(typeof text!=='string'||!text.trim()||/(?:しないで|不要|やめて|まだ|do not|don't|never)/iu.test(text))return false;
 if(name==='submit_dev_job')return keys(args,['repoAlias','task'])&&repoValid(args.repoAlias)&&taskValid(args.task)&&text.includes(args.repoAlias)&&text.includes(args.task)&&/(?:開発|修正|実装|作業|変更).{0,40}(?:開始|お願い|実行|して|進め)|\b(?:start|implement|fix|change)\b/iu.test(text);
 if(!keys(args,['jobId'])||!idValid(args.jobId)||!text.includes(args.jobId))return false;
 if(name==='job_status')return /(?:状況|進捗|状態|status|progress)/iu.test(text);
 return name==='cancel_job'&&/(?:中止|キャンセル|停止|cancel)/iu.test(text);
}
export function devDeclarations(mode='fixture',submitApproved=false){
 const local=mode==='local-readme';
 const approved=local&&submitApproved===true;
 const id={type:'object',properties:{jobId:{type:'string'}},required:['jobId'],additionalProperties:false};
 return [
  ...(approved?[{name:'submit_approved_dev_job',behavior:'BLOCKING',description:'Start the one locally approved development job only when the user explicitly says to start that approved job, for example 開発開始 or 承認済みの開発を始めてください. Takes no arguments. The local worker owns the approval; never invent or choose a repository or task. Do not call for partial, conditional, negated, quoted or repeated speech. Report the job status, not a completed PR.',parametersJsonSchema:{type:'object',properties:{},additionalProperties:false}}]:[{name:'submit_dev_job',behavior:'BLOCKING',description:local?'Submit the explicitly requested, registered README-only task. The task must be an exact substring of the current user transcript. No arbitrary shell or credentials. The worker verifies prior approval. A change awaiting review is not a published PR.':'Submit a single explicitly requested synthetic fixture task for a registered repository alias. The task must be an exact substring of the current user transcript. No shell command or credential. The local worker verifies prior approval. Return a job ID; do not claim completion.',parametersJsonSchema:{type:'object',properties:{repoAlias:{type:'string'},task:{type:'string'}},required:['repoAlias','task'],additionalProperties:false}}]),
  {name:'job_status',behavior:'BLOCKING',description:local?'Get status of the exact job ID explicitly spoken by the user. Awaiting review means a locally verified README change, not a real PR. Published means the operator separately approved and verified a PR; only then return its URL.':'Get status of the exact job ID explicitly spoken by the user. A completed fixture job does not mean a real PR exists.',parametersJsonSchema:id},
  {name:'cancel_job',behavior:'BLOCKING',description:'Cancel the exact job ID explicitly named by the user.',parametersJsonSchema:id}
 ];
}
function available(selection){
 try{
  const file=helper(selection),f=lstatSync(file);accessSync(file,constants.X_OK);
  if(!f.isFile()||f.uid!==process.getuid()||(f.mode&0o022)!==0)return false;
  if(selection==='local-readme-v2'){
   if(f.nlink!==1)return false;
   for(const dir of [path.dirname(file),path.join(homedir(),'.local'),homedir()]){
    const info=lstatSync(dir);if(!info.isDirectory()||info.uid!==process.getuid()||(info.mode&0o022)!==0)return false;
   }
  }
  return true;
 }catch{return false;}
}
function execute(request,signal,mode){
 return new Promise((resolve,reject)=>{
  const env=Object.fromEntries(['HOME','PATH','XDG_RUNTIME_DIR','XDG_CONFIG_HOME','SSH_AUTH_SOCK'].filter(k=>k!=='SSH_AUTH_SOCK'&&typeof process.env[k]==='string').map(k=>[k,process.env[k]]));
  const args=request.operation==='discover'?['discover']:request.operation==='submit_dev_job'?['submit']:request.operation==='submit_approved_dev_job'?['submit-approved']:[request.operation==='job_status'?'status':'cancel',request.jobId];
  const child=spawn(helper(mode),args,{env,stdio:['pipe','pipe','ignore'],signal});
  let output='',failure=false;const timer=setTimeout(()=>{failure=true;child.kill();},10000);
  child.stdout.on('data',d=>{output+=d;if(output.length>16384){failure=true;child.kill();}});
  child.stdin.on('error',()=>{failure=true;child.kill();});
  child.on('error',()=>{clearTimeout(timer);reject(Error('Development helper unavailable'));});
  child.on('close',code=>{clearTimeout(timer);if(failure||code!==0)return reject(Error('Development helper failed'));try{resolve(JSON.parse(output));}catch{reject(Error('Development helper failed'));}});
  child.stdin.end(request.operation==='submit_dev_job'?JSON.stringify({repoAlias:request.repoAlias,task:request.task,requestId:request.requestId})+'\n':undefined);
 });
}
export function devJobClient({run=execute,ready=available,select=selectedMode}={}){
 let mode='fixture',selection='fixture',approved=false;
 async function invoke(request,signal){if(!ready(selection))throw Error('Development helper unavailable');try{const r=await run({version:1,...request},signal,selection);if(!r||r.ok!==true)throw Error();return r;}catch{throw Error('Development helper failed');}}
 return {
  async discover(signal){approved=false;try{selection=select();if(!['fixture','local-readme','local-readme-v2'].includes(selection))return false;mode=selection==='local-readme-v2'?'local-readme':selection;const r=await invoke({operation:'discover'},signal);if(r.devJobs!==true||r.mode!==mode)return false;
   if(selection==='local-readme-v2'&&(!keys(r,Object.hasOwn(r,'submitApproved')?['ok','devJobs','mode','submitApproved']:['ok','devJobs','mode'])||
      (Object.hasOwn(r,'submitApproved')&&r.submitApproved!==true)))return false;
   approved=selection==='local-readme-v2'&&r.submitApproved===true;
   return true;}catch{return false;}},
  submitApproved:()=>approved,
  mode:()=>mode,
  async run(name,args,signal){
   let request={operation:name};
   if(name==='submit_approved_dev_job'){
    if(!approved||mode!=='local-readme'||!args||typeof args!=='object'||Array.isArray(args)||!keys(args,[]))throw Error('Invalid approved job');
   }else if(name==='submit_dev_job'){
    if(approved||!keys(args,['repoAlias','task'])||!repoValid(args.repoAlias)||!taskValid(args.task))throw Error('Invalid job');
    const hex=createHash('sha256').update(JSON.stringify([args.repoAlias,args.task])).digest('hex');
    request={...request,...args,requestId:hex.slice(0,8)+'-'+hex.slice(8,12)+'-4'+hex.slice(13,16)+'-8'+hex.slice(17,20)+'-'+hex.slice(20,32)};
   }else if(['job_status','cancel_job'].includes(name)&&keys(args,['jobId'])&&idValid(args.jobId))request={...request,...args};
   else throw Error('Invalid job');
   const r=await invoke(request,signal);
   const statuses=mode==='local-readme'?['queued','running','awaiting_review','published','failed','cancelled','timed_out','interrupted']:['queued','running','succeeded','failed','cancelled','timed_out','interrupted'];
   if(!idValid(r.jobId)||!statuses.includes(r.status)||(Object.hasOwn(request,'jobId')&&r.jobId!==request.jobId))throw Error('Invalid job response');
   // Only structured result. Never forward raw logs, command output or errors.
   const result={ok:true,jobId:r.jobId,status:r.status};
   result.summary=mode==='local-readme'?(r.status==='awaiting_review'?'README change verified; operator review required. No GitHub write.':r.status==='published'?'Operator-approved GitHub pull request verified; merge is separate.':'Local README job: '+r.status):r.status==='succeeded'?'Approved fixture work completed and verified; no GitHub request.':'Fixture job: '+r.status;
   if(r.status==='published'){
    if(mode!=='local-readme'||!prValid(r.prUrl,r.repository))throw Error('Invalid publication receipt');
    result.prUrl=r.prUrl;
   }else{
    if(r.prUrl!==null||Object.hasOwn(r,'repository'))throw Error('Unpublished job cannot report a PR');
    result.prUrl=null;
   }
   return result;
  }
 };
}
