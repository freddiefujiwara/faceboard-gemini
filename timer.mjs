// Device-local one-shot timer. No network, model clock, shell, or persistent
// credentials. The same timer instance survives individual Live calls.
import {spawn} from 'node:child_process';

export const timerDeclaration={name:'cooking_timer',behavior:'BLOCKING',
 description:'タイマー操作。明示された時間でタイマーを開始・確認・停止します。 For example, 10秒タイマーをお願いします -> start, seconds:10. Only when the current user explicitly asks for a timer, use start with the requested exact seconds, status for remaining time, or cancel. A successful result is authoritative. Never claim the timer is running or elapsed without checking this tool. There is one timer at a time; let it finish or cancel before starting another.',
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
export function timerIntent(value){
 if(typeof value!=='string')return null;
 const text=value.normalize('NFKC').replace(/[\s、。！？!?]/gu,'');
 if(!text||/(?:しない|できません|できない|できなかった|ほしくない|欲しくない|止めない|キャンセルしない|なくて|いらない|不要|なし|ではなく|じゃなく|できるの|どうやって|例えば|という例|と言って|と言われ|って言った|don't|do not)/iu.test(text))return null;
 const named=/(?:タイマー?|timer)/iu.test(text);
 if(named&&/(?:止めて|止める|停止|取消|取り消|キャンセル|解除|リセット)/u.test(text))return {action:'cancel'};
 if(named&&/(?:残り|あと何|何分経|何秒経|動いて|動いてる|鳴った|状態|確認)/u.test(text))return {action:'status'};
 if(!named&&!/(?:計って|測って|はかって|経ったら教えて|たったら教えて|後に教えて|後で教えて|したら教えて)/u.test(text))return null;
 const tokens=[...text.matchAll(/([0-9]{1,4}|[〇一二三四五六七八九十]{1,3})(分|秒)/gu)];
 if(!tokens.length||tokens.length>2||new Set(tokens.map(t=>t[2])).size!==tokens.length)return null;
 if(!/(?:設定|開始|セット|かけて|掛けて|お願い|計って|測って|はかって|経ったら教えて|たったら教えて|後に教えて|後で教えて|したら教えて|スタート|タイマー?(?:を)?(?:[0-9〇一二三四五六七八九十]|$)|(?:分|秒)(?:の)?タイマー?)/u.test(text))return null;
 if(/(?:半|何分|何秒|何時|必要|どれくらい|どのくらい|(?:良い|いい|何時)ですか|でしょうか)/u.test(text))return null;
 const seconds=tokens.reduce((sum,t)=>sum+quantity(t[1])*(t[2]==='分'?60:1),0);
 return Number.isInteger(seconds)&&seconds>=1&&seconds<=3600?{action:'start',seconds}:null;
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
