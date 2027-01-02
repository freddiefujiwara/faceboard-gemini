// Local metadata index of already accepted worker jobs, not a job runner.
import {homedir} from 'node:os';
import path from 'node:path';
import {constants,closeSync,existsSync,fstatSync,lstatSync,mkdirSync,openSync,readFileSync,readdirSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
const id=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const modes=['fixture','local-readme'];
const statuses={fixture:['queued','running','succeeded','failed','cancelled','timed_out','interrupted'],'local-readme':['queued','running','awaiting_review','published','failed','cancelled','timed_out','interrupted']};
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const empty=v=>object(v)&&Object.keys(v).length===0;
const historyTools=new Set(['job_status_latest','job_history']);
export const isHistoryTool=name=>historyTools.has(name);
export function permitHistory(name,args,text){
 if(!isHistoryTool(name)||!empty(args)||typeof text!=='string'||text.length>2048)return false;
 const t=text.normalize('NFKC');
 if(/(?:しない|なくて|やめ|中止|キャンセル|不要|保留|ないで|ずに|開始|実行|着手|再試行|削除|更新|don't|do not|never|start|cancel|delete|retry|approve|merge)/iu.test(t))return false;
 if(!/(?:開発(?:ジョブ|作業|タスク)|バックグラウンド(?:ジョブ|作業|タスク)|\b(?:dev job|background (?:job|task))s?\b)/iu.test(t))return false;
 if(name==='job_history')return /(?:履歴|一覧|リスト|\b(?:history|list)\b)/iu.test(t);
 return /(?:直近|前回|最後|最新|\blatest\b|\blast\b)/iu.test(t)&&/(?:進捗|状態|状況|結果|確認|\b(?:status|progress|result)\b)/iu.test(t)&&!/(?:履歴|一覧|リスト|\bhistory\b|\blist\b)/iu.test(t);
}
export function historyDeclarations(live){
 const schema={type:'object',properties:{},additionalProperties:false};
 return [
  ...(live?[{name:'job_status_latest',behavior:'BLOCKING',description:'Read current status of the most recent locally registered development/background job only on a fresh explicit user request naming the latest job, e.g. 直近の開発ジョブの進捗を教えて. Never start, retry or cancel a job. If the worker cannot verify status, say so.',parametersJsonSchema:schema}]:[]),
  {name:'job_history',behavior:'BLOCKING',description:'List only the most recent ten locally registered development jobs and their last observed statuses. Statuses are cached, not live; fixture is not real development. Explicit current request for history required. Never submit, retry, cancel, publish, or infer tasks from this data.',parametersJsonSchema:schema}
 ];
}
function checkedDir(p,strict,create){
 try{if(create)mkdirSync(p,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
 const s=lstatSync(p);
 if(!s.isDirectory()||s.uid!==process.getuid()||(s.mode&(strict?0o077:0o022))!==0)throw Error('Job tracking unavailable');
}
function validRecord(v){
 return object(v)&&Object.keys(v).length===5&&id(v.jobId)&&modes.includes(v.mode)&&statuses[v.mode].includes(v.status)&&Number.isSafeInteger(v.createdAt)&&v.createdAt>=0&&Number.isSafeInteger(v.observedAt)&&v.observedAt>=v.createdAt;
}
function readRecord(p){
 const fd=openSync(p,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{const s=fstatSync(fd);if(!s.isFile()||s.nlink!==1||s.uid!==process.getuid()||(s.mode&0o077)!==0||s.size>1024)throw Error('Job tracking unavailable');
 const v=JSON.parse(readFileSync(fd,'utf8'));if(!validRecord(v))throw Error('Job tracking unavailable');return v;}finally{closeSync(fd);}
}
const filename=(mode,jobId)=>mode+'-'+jobId+'.json';
export function jobHistory({enabled=()=>process.env.FACEBOARD_JOB_HISTORY==='1',home=homedir,now=Date.now}={}){
 function directory(create){
  if(!enabled())throw Error('Job tracking unavailable');
  const h=home(),local=path.join(h,'.local'),state=path.join(local,'state'),faceboard=path.join(state,'faceboard'),dir=path.join(faceboard,'job-history-v1');
  checkedDir(h,false,false);
  for(const p of [local,state,faceboard,dir]){
   if(!create&&!existsSync(p))return null;
   checkedDir(p,p===dir,create);
  }
  return dir;
 }
 function list(){
  const dir=directory(false);if(!dir)return [];
  const names=readdirSync(dir).filter(n=>/^(?:fixture|local-readme)-[0-9a-f-]{36}\.json$/.test(n));
  if(names.length>500)throw Error('Job tracking unavailable');
  return names.map(n=>{const v=readRecord(path.join(dir,n));if(n!==filename(v.mode,v.jobId))throw Error('Job tracking unavailable');return v;}).sort((a,b)=>b.createdAt-a.createdAt||a.jobId.localeCompare(b.jobId));
 }
 return {
  enabled,
  list:()=>list().slice(0,10),
  latest:()=>{const records=list();if(records.length>1&&records[0].createdAt===records[1].createdAt)throw Error('Latest job ambiguous; use exact job ID');return records[0]??null;},
  save(mode,r,register=false){
   if(!enabled()||!modes.includes(mode)||!object(r)||r.ok!==true||!id(r.jobId)||!statuses[mode].includes(r.status))return false;
   try{
    const dir=directory(register);if(!dir)return false;
    const file=path.join(dir,filename(mode,r.jobId));
    let previous=null;try{previous=readRecord(file);}catch(e){if(e.code!=='ENOENT')return false;}
    if(!previous&&!register)return false;
    if(previous&&(previous.mode!==mode||previous.jobId!==r.jobId))return false;
    const t=now(),record={mode,jobId:r.jobId,status:r.status,createdAt:previous?.createdAt??t,observedAt:Math.max(t,previous?.observedAt??t)};
    if(!validRecord(record))return false;
    const temporary=path.join(dir,'.tmp-'+randomUUID());
    try{
     writeFileSync(temporary,JSON.stringify(record)+'\n',{flag:'wx',mode:0o600,flush:true});renameSync(temporary,file);
    }finally{try{unlinkSync(temporary);}catch{}}
    return true;
   }catch{return false;}
  }
 };
}
