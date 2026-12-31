/** Strict current-session voice gate for Live Interactions wire events.
 * There is no call→transcript ID on the wire; only the unambiguous user
 * transcript already started at receipt can be considered. Unknown/ambiguous
 * transcript sequences fail closed. No authorization is persisted or logged.
 */
const APPROVED='submit_approved_dev_job';
const transcriptTypes=new Set(['output.transcript.start','output.transcript.delta','output.transcript.stop']);
const terminalEvents=new Set(['interaction.completed','interaction.cancelled','interaction.requires_reconnection','interaction.failed','error','interaction.disconnect','interaction.cancel','interaction.complete']);
const terminalStatus=new Set(['completed','failed','cancelled']);
const cancelEvents=new Set(['function_call_cancel','function_call.cancelled','function_call.cancel','tool_call_cancellation']);
const idValid=v=>typeof v==='string'&&v.length>0&&v.length<=256&&!/[\x00-\x20\x7f]/u.test(v);
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const empty=v=>object(v)&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===0;
const MAX_IDS=512, MAX_TEXT=4096, MAX_DELTAS=256;

export function createInteractionsGate({approvedDevIntent,clock=()=>performance.now(),waitMs=3000,reportGate=()=>{},reportWire=()=>{}}={}){
 if(typeof approvedDevIntent!=='function'||typeof clock!=='function'||typeof reportGate!=='function'||typeof reportWire!=='function'||!Number.isFinite(waitMs)||waitMs<=0||waitMs>3000)throw Error('Invalid voice gate configuration');
 let closed=false, used=false, turn=null, ambiguous=false, seenUserInTurn=false, reportCount=0;
 const acknowledgements=new Set();
 const transcriptIds=new Set(), callIds=new Set(), streams=new Map(), active=new Map(), records=new WeakMap();
 const closedSignal=AbortSignal.abort();
 function report(fn,code){if(reportCount>=128)return;reportCount++;try{fn(code);}catch{}}
 const gate=code=>report(reportGate,code);
 const wire=code=>report(reportWire,code);
 function abort(r){
  if(r&&!r.controller.signal.aborted)r.controller.abort();
 }
 function invalidate(){
  for(const r of active.values())abort(r);
  if(turn){turn.invalid=true;turn.text='';}
  turn=null;
 }
 function reset(){
  invalidate();streams.clear();ambiguous=false;seenUserInTurn=false;
 }
 function close(){
  if(closed)return;closed=true;reset();
 }
 function poison(){
  invalidate();ambiguous=true;
 }
 function observe(event){
  if(closed)return;
  if(!object(event)){wire('invalid');poison();return;}
  const type=event.event_type;
  if(terminalEvents.has(type)||(type==='interaction.status_update'&&terminalStatus.has(event.status))){wire(type==='interaction.requires_reconnection'?'reconnect':'terminal');close();return;}
  if(type==='interaction.connected'||type==='interaction.created'){
   // Initial acknowledgement only; a second acknowledgement invalidates
   // old transcript/call authority, which must never cross reconnection.
   if(acknowledgements.has(type)||transcriptIds.size||callIds.size){wire('reconnect');close();return;}acknowledgements.add(type);return;
  }
  if(type==='output.interrupted'||cancelEvents.has(type)){wire('interrupted');poison();return;}
  if(type==='interaction.status_update'&&event.status==='idle'){wire('idle');reset();return;}
  if(!transcriptTypes.has(type))return;
  const id=event.transcript_id;
  if(!idValid(id)){wire('invalid');poison();return;}
  if(type==='output.transcript.start'){
   if(transcriptIds.has(id)||transcriptIds.size>=MAX_IDS||!['user','model'].includes(event.source)){wire('invalid');poison();return;}
   transcriptIds.add(id);
   if(event.source==='model'){streams.set(id,{source:'model'});return;}
   // A new user start invalidates prior calls immediately. Two overlapping
   // user streams cannot be assigned to a subsequent unlinked tool call.
   wire('user_start');
   const overlap=seenUserInTurn||[...streams.values()].some(s=>s.source==='user');
   invalidate();seenUserInTurn=true;
   if(overlap)ambiguous=true;
   const t={id,source:'user',text:'',final:false,stopped:false,invalid:ambiguous,deltas:0,approvedCalls:0,claimed:false,waiters:new Set()};
   streams.set(id,t);turn=t;return;
  }
  const s=streams.get(id);
  if(!s||(event.source!==undefined&&event.source!==s.source)){wire('invalid');poison();return;}
  if(type==='output.transcript.stop'){
   streams.delete(id);
   if(s.source==='model')return;
   if(s!==turn||s.stopped){wire('invalid');poison();return;}
   wire('user_stop');
   s.stopped=true;
   if(!s.final||!s.text.trim())s.invalid=true;
   for(const wake of [...s.waiters])wake();
   return;
  }
  if(s.source==='model')return;
  if(s!==turn||s.stopped||!['interim','final'].includes(event.transcription_type)||typeof event.text!=='string'||++s.deltas>MAX_DELTAS||Buffer.byteLength(event.text,'utf8')>MAX_TEXT){wire('invalid');poison();return;}
  if(event.transcription_type==='interim'){
   wire('user_interim');if(s.final){wire('invalid');poison();}return;
  }
  wire('user_final');s.final=true;
  if(Buffer.byteLength(s.text,'utf8')+Buffer.byteLength(event.text,'utf8')>MAX_TEXT){wire('invalid');poison();return;}
  s.text+=event.text;
 }
 function record(call,receivedAt=clock()){
  if(closed||!object(call)||call.event_type!=='function_call'||!idValid(call.call_id)||typeof call.name!=='string'||!call.name||!Number.isFinite(receivedAt)||receivedAt>clock()){gate('invalid_call');return null;}
  wire('call_received');
  if(callIds.has(call.call_id)){
   // A duplicate must not receive a fresh token or use earlier authority.
   gate('duplicate_call');poison();abort(active.get(call.call_id));return null;
  }
  if(callIds.size>=MAX_IDS){gate('invalid_call');close();return null;}
  callIds.add(call.call_id);
  const token=Object.freeze({});
  const r={id:call.call_id,name:call.name,empty:empty(call.arguments),deadline:receivedAt+waitMs,
   turn:turn&&!turn.invalid&&!ambiguous?turn:null,controller:new AbortController(),granted:false,timedOut:false,reason:null};
  records.set(token,r);active.set(r.id,r);
  if(r.name===APPROVED){
   if(used)r.reason='already_used';
   else if(r.turn&&++r.turn.approvedCalls>1){r.reason='ambiguous_transcript';poison();}
   else if(!r.empty)r.reason='invalid_arguments';
   else if(!r.turn)r.reason=ambiguous?'ambiguous_transcript':'missing_transcript';
   // A normal denial still allows a generic function_result error to be
   // sent. Only genuine lifecycle/ambiguity/cancellation aborts transport.

  }
  return token;
 }
 function valid(r){
  return !!r&&!closed&&!r.controller.signal.aborted&&!r.timedOut&&active.get(r.id)===r&&r.turn===turn&&!!turn&&!turn.invalid&&!ambiguous&&clock()<=r.deadline;
 }
 async function completeText(r){
  if(!valid(r))return null;
  if(!r.turn.stopped){
   await new Promise(resolve=>{
    const t=r.turn;
    let timer;
    const wake=()=>{
     clearTimeout(timer);t.waiters.delete(wake);
     r.controller.signal.removeEventListener('abort',wake);resolve();
    };
    timer=setTimeout(()=>{r.timedOut=true;wake();},Math.max(0,r.deadline-clock()));
    t.waiters.add(wake);r.controller.signal.addEventListener('abort',wake,{once:true});
    if(t.stopped||!valid(r))wake();
   });
  }
  return valid(r)&&r.turn.stopped&&r.turn.final&&r.turn.text.trim()?r.turn.text:null;
 }
 function denial(r){
  if(!r)return 'invalid_call';
  if(r.reason)return r.reason;
  if(r.timedOut||clock()>r.deadline)return 'timeout';
  if(closed||r.controller.signal.aborted)return ambiguous?'ambiguous_transcript':'cancelled';
  if(!r.turn)return 'missing_transcript';
  if(r.turn!==turn||r.turn.invalid||ambiguous)return 'ambiguous_transcript';
  return 'missing_transcript';
 }
 function claimInternal(r){
  if(!valid(r)||!r.turn.stopped||!r.turn.final||!r.turn.text.trim()){gate(denial(r));return false;}
  if(r.turn.claimed){gate('already_used');return false;}
  r.turn.claimed=true;return true;
 }
 function claim(token){
  const r=records.get(token);
  if(!r||r.name===APPROVED){gate('invalid_call');return false;}
  return claimInternal(r);
 }
 async function permit(token,args){
  const r=records.get(token);
  if(!r||r.name!==APPROVED){gate('invalid_call');return false;}
  if(!r.empty||!empty(args)){gate('invalid_arguments');return false;}
  if(used||r.granted){gate('already_used');return false;}
  const text=await completeText(r);
  if(text===null||!valid(r)){gate(denial(r));return false;}
  if(used||r.granted){gate('already_used');return false;}
  let decision='not_explicit';
  try{decision=approvedDevIntent(args,text);}catch{}
  if(decision!=='accepted'){gate(decision==='negative_intent'?'negative_intent':'not_explicit');return false;}
  if(!claimInternal(r))return false;
  used=true;r.granted=true;return true;
 }
 async function text(token){
  const r=records.get(token);
  return !r||r.name===APPROVED?null:completeText(r);
 }
 function signal(token){
  return records.get(token)?.controller.signal??closedSignal;
 }
 function finish(token){
  const r=records.get(token);
  if(!r)return;
  abort(r);active.delete(r.id);records.delete(token);
 }
 return {observe,record,permit,text,claim,signal,finish,close};
}
