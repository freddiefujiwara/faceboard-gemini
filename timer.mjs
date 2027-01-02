// Device-local one-shot timer. No network, model clock, shell, or persistent
// credentials. The same timer instance survives individual Live calls.
import {spawn} from 'node:child_process';

// Live transcriptions are independent of tool-call delivery. A non-blocking
// timer lets the service finish an utterance before sending one actual result.
// https://ai.google.dev/gemini-api/docs/live-tools#async-function-calling
export const timerDeclaration={name:'cooking_timer',behavior:'NON_BLOCKING',
 description:'タイマー操作。明示された時間でタイマーを開始・確認・停止します。 For example, 10秒タイマーをお願いします -> start, seconds:10. Only when the current user explicitly asks for a timer, use start with the requested exact seconds or cancel. Read-only status may be used whenever you need authoritative timer state. While a timer request is awaiting its result, do not say it succeeded or failed; wait for the single function response. Consult the actual timer status in the response before asserting any current state. A successful result is authoritative. Never claim the timer is running or elapsed without checking this tool. If the tool requests time confirmation, ask the user to state the exact duration in a fresh turn (e.g. 「10秒でお願いします」). Never suggest the actual duration or treat a bare yes or a recipe duration as confirmation. There is one timer at a time; let it finish or cancel before starting another.',
 parametersJsonSchema:{type:'object',properties:{action:{type:'string',enum:['start','status','cancel']},seconds:{type:'integer',minimum:1,maximum:3600}},required:['action'],additionalProperties:false}};

const digits='〇一二三四五六七八九';
function quantity(text){
 if(/^\d{1,4}$/u.test(text))return Number(text);
 if(text==='十')return 10;
 if(text.includes('十')){
   const [a,b,...rest]=text.split('十');
   if(rest.length||a.length>1||b.length>1)return NaN;
   const tens=a?digits.indexOf(a):1,ones=b?digits.indexOf(b):0;
   return tens>=1&&ones>=0?tens*10+ones:NaN;
 }
 return text.length===1?digits.indexOf(text):NaN;
}
// The transcript, not model-generated arguments, supplies the scope.
// Accept clear conversational requests, including polite speech and "分間".
// Do not use a substring match: an unrelated cooking duration, quoted example,
// correction, question about the recipe, or a model-only guess cannot start it.
const timerName='(?:キッチン)?(?:タイマー?|timer)';
const number='(?:[0-9]{1,4}|[〇一二三四五六七八九十]{1,3})';
const duration='(?:'+number+'分(?:間)?(?:と?'+number+'秒(?:間)?)?|'+number+'秒(?:間)?)';
const polite='(?:ください|下さい|くださいませんか|くれる|くれますか|くれませんか|ちょうだい|ほしい|欲しい|もらえる|もらえますか|もらえませんか|もらって(?:も)?(?:いい|よい|よろしい)(?:ですか)?|いただけますか|いただけませんか|いただいて(?:も)?(?:いい|よい|よろしい)ですか)?';
const please='お願い(?:します|できますか|して(?:も)?(?:いい|よい|よろしい)ですか|して'+polite+')?';
const command='(?:(?:設定|セット|開始|スタート)(?:して'+polite+'|できますか|を?'+please+')?|(?:かけて|掛けて|計って|測って|はかって|にして|始めて|入れて|動かして)'+polite+'|'+please+')';
const exact=pattern=>new RegExp('^(?:'+pattern+')(?:ね)?$','iu');
const startPatterns=[
 exact(timerName+'(?:を|は)?'+duration+'(?:(?:に|で|を)?'+command+'|で)?'),
 exact(duration+'(?:の|で)?'+timerName+'(?:を?'+command+')?'),
 exact(timerName+'(?:を|は)?'+command+duration+'(?:で|です|でお願い(?:します)?)?'),
 exact(duration+'(?:間|を)?(?:計って|測って|はかって)'+polite),
 exact(duration+'(?:経ったら|たったら|経過したら|過ぎたら|後(?:に|で)?|あと(?:に|で)?)(?:教えて|知らせて|声をかけて|声かけて|アラームを鳴らして)'+polite),
];
const cancelPattern=exact(timerName+'(?:を|は)?(?:(?:止めて|取り消して)'+polite+'|(?:停止|ストップ|取消|キャンセル|解除|リセット)(?:して'+polite+'|を?'+please+')?)');
const remaining='(?:残り(?:時間)?(?:は|を)?(?:あと)?|あと)';
const statusPattern=exact(timerName+'(?:の|は|が|を)?(?:'+remaining+'(?:何(?:分|秒)(?:ですか)?|教えて'+polite+'|確認(?:して'+polite+')?)?|何(?:分|秒)経(?:った|ちましたか)|動いて(?:いる|る|いますか)|鳴った(?:の|んですか)?|状態(?:を)?(?:教えて'+polite+'|確認(?:して'+polite+')?)?|確認(?:して'+polite+')?)');
// Compare cumulative transcription updates without changing the user-facing
// transcript or any other tool's authorization. Retain a boundary between
// separate chunks so fragmented digits cannot silently become a new duration.
const fragmentedNumber=/[0-9〇一二三四五六七八九十][\s、。,.]+[0-9〇一二三四五六七八九十]/u;
const normalizedSpeech=value=>value.normalize('NFKC').replace(/零/gu,'〇');
const comparableSpeech=value=>normalizedSpeech(value).replace(/[\s、。！？!?,]/gu,'');
export function mergeTimerTranscript(previous,next,final=false){
 if(typeof previous!=='string'||typeof next!=='string')return null;
 if(!previous)return next;
 if(!next)return previous;
 const old=comparableSpeech(previous),fresh=comparableSpeech(next);
 if(old===fresh)return previous;
 if(fresh.startsWith(old)){
   if(fragmentedNumber.test(normalizedSpeech(previous)))return null;
   return next;
 }
 // A shortened final update could retract an earlier duration or command.
 if(old.startsWith(fresh))return final?null:previous;
 return previous+' '+next;
}
function timerText(value){
 if(typeof value!=='string')return null;
 const normalized=normalizedSpeech(value);
 // Joining two number fragments (e.g. "1、5分") would silently change
 // the requested duration. Only remove separators after checking this.
 if(fragmentedNumber.test(normalized))return null;
 const text=normalized.replace(/[\s、。！？!?,]/gu,'').replace(/^(?:(?:それじゃあ|それじゃ|それでは|はい|ええ|うん|じゃあ|じゃ|では|えっと|えーと|あの|すみません|今から|それから|続いて|次に|まず))+/u,'');
 if(!text||/(?:しない|できません|できない|できなかった|ほしくない|欲しくない|止めない|キャンセルしない|なくて|いらない|不要|なし|ではなく|じゃなく|できるの|どうやって|例えば|という例|と言って|と言われ|って言った|もし|don't|do not)/iu.test(text))return null;
 return text;
}
function durationIntent(text){
 const tokens=[...text.matchAll(/([0-9]{1,4}|[〇一二三四五六七八九十]{1,3})(分|秒)/gu)];
 if(!tokens.length||tokens.length>2||new Set(tokens.map(t=>t[2])).size!==tokens.length)return null;
 const seconds=tokens.reduce((sum,t)=>sum+quantity(t[1])*(t[2]==='分'?60:1),0);
 return Number.isInteger(seconds)&&seconds>=1&&seconds<=3600?{action:'start',seconds}:null;
}
export function timerIntent(value){
 const text=timerText(value);
 if(!text)return null;
 if(cancelPattern.test(text))return {action:'cancel'};
 if(statusPattern.test(text))return {action:'status'};
 if(!startPatterns.some(pattern=>pattern.test(text)))return null;
 return durationIntent(text);
}
// Only an explicit named start command can request a follow-up. A bare
// cooking duration, model-generated seconds, a question, or negation cannot.
const vagueDuration='(?:(?:約|およそ)'+duration+'|'+duration+'(?:半|くらい|ぐらい|程度|ほど)|何(?:分|秒))';
const clarifyPatterns=[
 exact(timerName+'(?:を|は)?'+command),
 exact(timerName+'(?:を|は)?'+vagueDuration+'(?:に|で|を)?'+command),
 exact(vagueDuration+'(?:の|で)?'+timerName+'(?:を)?'+command),
];
export function timerClarificationRequested(value){
 const text=timerText(value);
 return !!text&&!timerIntent(value)&&clarifyPatterns.some(pattern=>pattern.test(text));
}
// This intentionally does not accept just "はい", a bare "7分", or a
// recipe answer. The caller must have issued an unexpired timer-specific
// confirmation prompt in the immediately preceding user turn.
const confirmPattern=exact(duration+'(?:で|を)?'+please);
export function timerConfirmationIntent(value){
 const text=timerText(value);
 return text&&confirmPattern.test(text)?durationIntent(text):null;
}
export function timerMatches(args,intent){
 if(!args||typeof args!=='object'||Array.isArray(args)||!intent||args.action!==intent.action)return false;
 return args.action==='start'?Object.keys(args).length===2&&args.seconds===intent.seconds:Object.keys(args).length===1;
}

export function createDeviceTimer({now=()=>performance.now(),schedule=setTimeout,unschedule=clearTimeout,notify=()=>{},report=()=>{}}={}){
 let state='idle',deadline=0,handle,closed=false;
 const emit=code=>{try{report(code);}catch{}};
 const status=()=>({ok:true,state,remainingSeconds:state==='running'?Math.max(0,Math.ceil((deadline-now())/1000)):0});
 function clear(){if(handle!==undefined)unschedule(handle);handle=undefined;}
 function finish(){
   if(closed||state!=='running')return;
   const left=deadline-now();
   if(left>0){handle=schedule(finish,Math.ceil(left));return;}
   clear();state='elapsed';emit('elapsed');
   Promise.resolve().then(()=>notify('elapsed')).catch(()=>emit('notify-failed'));
 }
 return {
   call(args){
     if(closed)throw Error('Timer unavailable');
     if(state==='running'&&now()>=deadline)finish();
     if(timerMatches(args,{action:'status'}))return status();
     if(timerMatches(args,{action:'cancel'})){
       clear();state='idle';emit('cancelled');return status();
     }
     if(!Number.isInteger(args?.seconds)||args.seconds<1||args.seconds>3600||!timerMatches(args,{action:'start',seconds:args.seconds}))throw Error('Invalid timer request');
     if(state==='running')return {...status(),ok:false,error:'A timer is already running; cancel it first'};
     deadline=now()+args.seconds*1000;state='running';handle=schedule(finish,args.seconds*1000);emit('started');return status();
   },
   close(){closed=true;clear();state='idle';}
 };
}

// Fixed non-musical alert, played on the same PulseAudio output as speech.
export function alarmPCM(){
 const rate=24000,samples=rate*2,pcm=Buffer.alloc(samples*2);
 for(let i=0;i<samples;i++){
   const t=i/rate,phase=t%0.5;
   if(phase>0.25)continue;
   const env=Math.min(1,phase*50,(0.25-phase)*50);
   pcm.writeInt16LE(Math.round(5000*env*Math.sin(2*Math.PI*880*t)),i*2);
 }
 return pcm;
}
export async function playTimerAlarm({spawnImpl=spawn,signal}={}){
 if(signal?.aborted)throw Error('Alarm cancelled');
 await new Promise((resolve,reject)=>{
   const child=spawnImpl('pacat',['--playback','--raw','--format=s16le','--channels=1','--rate=24000','--latency-msec=80'],{stdio:['pipe','ignore','ignore'],signal});
   const timeout=setTimeout(()=>{child.kill('SIGTERM');reject(Error('Alarm playback timeout'));},6000);
   const finish=(error)=>{clearTimeout(timeout);error?reject(Error('Alarm playback failed')):resolve();};
   child.once('error',()=>finish(true));child.once('exit',code=>finish(code!==0));child.stdin.once('error',()=>finish(true));
   child.stdin.end(alarmPCM());
 });
}
