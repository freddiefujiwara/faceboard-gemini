// Opt-in Live Interactions transport. Existing Bidi transport is unchanged.
// https://aistudio.google.com/docs/live-api/live-interactions#wire-events
import WebSocket from 'ws';
import {model,setupMessage,toolResponse,media,audible,caption,validateAPIKey} from './live.mjs';
import {speakingAvatarBoard} from 'faceboard-ui';
import {openURL,isOpenRequest,focusBrowserTab,isFocusRequest} from './browser.mjs';
import {capabilityClient,permitLocalRequest,authorizedHostSelection} from './capabilities.mjs';
import {approvedDevIntent} from './dev-jobs.mjs';
import {createInteractionsGate} from './interactions-gate.mjs';

export const interactionsEndpoint='wss://generativelanguage.googleapis.com/v1beta/interactions/live';
export function interactionsSetup({capabilities={}}={}){
 const {setup}=setupMessage({capabilities,search:false});
 return {event_type:'interaction.create',model,store:false,
   system_instruction:setup.systemInstruction.parts[0].text,
   tools:setup.tools[0].functionDeclarations.map(({name,description,parametersJsonSchema})=>({type:'function',name,description,parameters:parametersJsonSchema})),
   generation_config:{thinking_level:'minimal',speech_config:[{voice:'Fola',language:'ja-JP'}],
     audio_config:{input_stream:'audio/pcm;rate=16000',vad_mode:'auto'}}};
}
export function selectTransport(value='bidi',search=true){
 if(value==='bidi')return {call:undefined,search};
 if(value==='interactions')return {call:runInteractionsCall,search:false};
 throw Error('Unknown Gemini transport');
}
const connectWS=(url,options)=>new WebSocket(url,options);
const safeID=x=>typeof x==='string'&&x.length>0&&x.length<=512;
const pcmData=x=>typeof x==='string'&&x.length>0&&x.length<=524288&&x.length%4===0&&/^[A-Za-z0-9+/]*={0,2}$/u.test(x)?Buffer.from(x,'base64'):null;
const usageKeys=new Set(['total_input_tokens','total_output_tokens','total_tokens','total_cached_tokens','total_thought_tokens','total_tool_use_tokens','initial_input_tokens']);
const terminal=new Set(['completed','failed','cancelled']);
export function interactionsUsage(event){
 // Official @google/genai 3.11 UsageUpdateEvent places counts directly
 // on the event, not inside a usage envelope. Only numeric counters leave it.
 if(!event||typeof event!=='object'||Array.isArray(event))return {};
 return Object.fromEntries(Object.entries(event).filter(([k,v])=>usageKeys.has(k)&&Number.isSafeInteger(v)&&v>=0));
}
export async function runInteractionsCall({key,client,audio=media(),connect=connectWS,signal,
 setupMs=15000,idleMs=45000,maxMs=10*60*1000,closeMs=1200,now=Date.now,reportUsage=()=>{},
 search=false,open=openURL,focus=focusBrowserTab,capabilities={},local=capabilityClient(),approvedWaitMs=3000,
 reportApprovedGate=()=>{},reportApprovedWire=()=>{}}){
 // Validate without printing the key; never put it in the Interactions URL.
 validateAPIKey(key);
 if(search)throw Error('Live Interactions preview requires search off');
 if(signal?.aborted)return;
 const socket=connect(interactionsEndpoint,{headers:{'x-goog-api-key':key},maxPayload:1024*1024,followRedirects:false,perMessageDeflate:false,handshakeTimeout:setupMs});
 const approvedEnabled=capabilities.devJobs===true&&capabilities.devMode==='local-readme'&&capabilities.submitApproved===true;
 const gate=createInteractionsGate({approvedDevIntent,waitMs:approvedWaitMs,
 reportGate:code=>{if(approvedEnabled)reportApprovedGate(code);},
 reportWire:code=>{if(approvedEnabled)reportApprovedWire(code);}});
 let ready=false,ending=false,closed=false,activity=now(),playingUntil=0,avatarTimer,endTimer;
 let lastAudioAt=null,pausedByPlayback=false,captionID=null,transcript='',modelFinal='',modelStopped=false,playGeneration=0;
 let stop,fail,queue=Promise.resolve();
 const done=new Promise((resolve,reject)=>{stop=resolve;fail=reject;});
 function send(message){
   if(socket.readyState!==1)throw Error('Gemini socket closed');
   socket.send(JSON.stringify(message));
 }
 function reject(){
   if(closed)return;
   ending=true;gate.close();
   fail(Object.assign(Error('Gemini voice session failed'),{setupFailed:!ready}));
 }
 function end(cancel=false){
   if(closed||ending)return;
   ending=true;gate.close();
   if(!ready||socket.readyState!==1){stop();return;}
   try{send({event_type:cancel?'interaction.cancel':'interaction.complete'});}
   catch{stop();return;}
   endTimer=setTimeout(stop,Math.max(0,Math.min(2000,closeMs)));
 }
 function onAbort(){end(true);}
 function onOpen(){try{if(!ending)send(interactionsSetup({capabilities}));}catch{reject();}}
 function onClose(){gate.close();if(ready||ending){ending=true;stop();}else reject();}
 function startMedia(){
   audio.start(pcm=>{
     if(closed||ending||signal?.aborted||socket.readyState!==1)return;
     const timestamp=now(),playing=timestamp<playingUntil;
     if(playing)pausedByPlayback=true;
     if(socket.bufferedAmount>256*1024){reject();return;}
     try{
       // Pause mic while the speaker is playing; no new change to AEC.
       if(pausedByPlayback&&lastAudioAt!==null&&timestamp-lastAudioAt>=1000){
         send({event_type:'input.audio.stop'});lastAudioAt=null;
       }
       if(playing)return;
       pausedByPlayback=false;
       if(audible(pcm))activity=timestamp;
       send({event_type:'input.audio.append',data:pcm.toString('base64')});lastAudioAt=timestamp;
     }catch{reject();}
   },reject);
 }
 function onMessage(message){
   // ws emits the whole raw message synchronously. Inspect boundaries before
   // any awaited display/tool operations, including cancellation while queued.
   const receivedAt=performance.now();
   let event;
   try{
     const raw=typeof message.data==='string'?message.data:Buffer.isBuffer(message.data)?message.data.toString('utf8'):null;
     if(raw===null||raw.length>1024*1024)throw Error();
     event=JSON.parse(raw);
     if(!event||typeof event!=='object'||Array.isArray(event)||typeof event.event_type!=='string')throw Error();
   }catch{reject();return;}
   const type=event.event_type;
   if(type==='error'){gate.observe(event);reject();return;}
   if(type==='interaction.completed'||type==='interaction.cancelled'||(type==='interaction.status_update'&&terminal.has(event.status))){
     gate.observe(event);gate.close();ending=true;
     if(!ready||event.status==='failed'){reject();return;}
     stop();return;
   }
   if(ending||closed)return;
   if(type==='interaction.requires_reconnection'){
     // A new user's action must start a new session. Never reattach a stale
     // authorization to a warm connection; complete the state if possible.
     gate.observe(event);end(true);return;
   }
   if(type==='interaction.created'&&(!safeID(event.interaction_id)||ready)){
     reject();return;
   }
   if(!ready&&type!=='interaction.created')return;
   gate.observe(event);
   const record=type==='function_call'?gate.record(event,receivedAt):null;
   if(type==='output.interrupted'){
     playGeneration++;
     try{audio.flush();}catch{reject();return;}
     playingUntil=0;clearTimeout(avatarTimer);
   }
   if(type==='interaction.created')ready=true;
   const eventGeneration=playGeneration;
   queue=queue.then(async()=>{
     if(closed||ending||signal?.aborted)return;
     if(type.startsWith('output.')&&type!=='output.interrupted'&&eventGeneration!==playGeneration)return;
     if(type==='interaction.created'){
       activity=now();await client.status('speaking','通話中');
       if(!closed&&!ending&&!signal?.aborted)startMedia();
     }else if(type==='usage_update'){
       const usage=interactionsUsage(event);if(Object.keys(usage).length)reportUsage(usage);
     }else if(type==='output.interrupted'){
       captionID=null;transcript='';modelFinal='';modelStopped=false;
       await client.patch({avatar:null,caption:null});
     }else if(type==='output.transcript.start'&&event.source==='model'&&safeID(event.transcript_id)){
       captionID=event.transcript_id;transcript='';modelFinal='';modelStopped=false;
     }else if(type==='output.transcript.delta'&&captionID!==null&&event.transcript_id===captionID&&!modelStopped&&
       (event.source===undefined||event.source==='model')&&typeof event.text==='string'&&
       ['interim','final'].includes(event.transcription_type)){
       activity=now();
       if(event.transcription_type==='final'){modelFinal=(modelFinal+event.text).slice(-2000);transcript=modelFinal;}
       else transcript=(modelFinal+event.text).slice(-2000);
       await client.patch({caption:caption(transcript)||null});
     }else if(type==='output.transcript.stop'&&event.transcript_id===captionID){
       modelStopped=true;
     }else if(type==='output.audio.append'){
       const pcm=pcmData(event.data);
       if(!pcm||!pcm.length||pcm.length%2||(event.mime_type!==undefined&&event.mime_type!=='audio/pcm;rate=24000'))return;
       activity=now();playingUntil=Math.max(now()+80,playingUntil)+pcm.length/48;
       audio.play(pcm,reject);
       if(audible(pcm)){
         await client.patch({avatar:speakingAvatarBoard});
         clearTimeout(avatarTimer);
         avatarTimer=setTimeout(()=>{if(!closed&&!ending)client.patch({avatar:null}).catch(()=>{});},Math.max(0,playingUntil-now()));
       }
     }else if(type==='interaction.status_update'&&event.status==='idle'){
       captionID=null;transcript='';modelFinal='';modelStopped=false;
     }else if(type==='function_call'&&record){
       activity=now();
       const recordSignal=gate.signal(record),requestSignal=signal?AbortSignal.any([recordSignal,signal]):recordSignal;
       const call={id:event.call_id,name:event.name,args:event.arguments};
       try{
         if(recordSignal.aborted)return;
         const response=await toolResponse([call],client.tool,{open,focus,signal:requestSignal,capabilities,search:false,local,reportApprovedGate,
           approvedSignal:()=>requestSignal,approvedCancelled:()=>recordSignal.aborted,
           permitLocal:async(name,args)=>{
             if(name==='submit_approved_dev_job')return approvedEnabled&&await gate.permit(record,args);
             const text=await gate.text(record);
             const permitted=text!==null&&!requestSignal.aborted&&permitLocalRequest(name,args,text)&&gate.claim(record);
             return permitted&&name==='select_browser_tab_by_host'?authorizedHostSelection(args,text):permitted;
           },permitFocus:async(target)=>{
             const text=await gate.text(record);
             return text!==null&&!requestSignal.aborted&&isFocusRequest(text,target)&&gate.claim(record);
           },permitOpen:async()=>{
             const text=await gate.text(record);
             return text!==null&&!requestSignal.aborted&&isOpenRequest(text)&&gate.claim(record);
           }});
         if(!closed&&!ending&&!requestSignal.aborted){
           for(const item of response.toolResponse.functionResponses){
             const is_error=Object.hasOwn(item.response,'error');
             send({event_type:'function_result',call_id:item.id,name:item.name,is_error,result:is_error?{error:item.response.error}:item.response.result});
           }
         }
       }finally{gate.finish(record);}
     }
   }).catch(reject);
 }
 socket.addEventListener('open',onOpen);
 socket.addEventListener('message',onMessage);
 socket.addEventListener('error',reject);
 socket.addEventListener('close',onClose);
 signal?.addEventListener('abort',onAbort,{once:true});
 if(signal?.aborted)onAbort();
 const setupTimer=setTimeout(()=>{if(!ready)reject();},setupMs);
 const maxTimer=setTimeout(()=>end(false),maxMs);
 const idleTimer=setInterval(()=>{if(ready&&!ending&&now()>Math.max(activity,playingUntil)+idleMs)end(false);},Math.min(1000,idleMs));
 try{await done;}
 finally{
   closed=true;ending=true;gate.close();
   clearTimeout(setupTimer);clearTimeout(maxTimer);clearTimeout(avatarTimer);clearTimeout(endTimer);clearInterval(idleTimer);
   signal?.removeEventListener('abort',onAbort);
   audio.close();
   if(socket.readyState<2)socket.close(1000,'Done');
   await queue.catch(()=>{});
   await client.patch({avatar:null,caption:null}).catch(()=>{});
 }
}
