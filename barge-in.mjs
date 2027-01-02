// Conservative near-end speech gate using the existing physical microphone
// and the known outgoing PCM. This is not a full acoustic echo canceller;
// uncertain input stays half-duplex. Nothing leaves this in-memory detector
// until sustained, sufficiently independent speech passes all checks.
const RATE=16000, FRAME=320, BYTES=FRAME*2, CAPACITY=RATE*10;
const clamp=n=>Math.max(-32768,Math.min(32767,Math.round(n)));
const sample=(buffer,i)=>buffer.readInt16LE(i*2);
const frameRms=pcm=>{
 let sum=0,square=0,n=Math.floor(pcm.length/2);
 if(!n)return 0;
 for(let i=0;i<n;i++){const x=sample(pcm,i);sum+=x;square+=x*x;}
 return Math.sqrt(Math.max(0,square/n-(sum/n)**2));
};
export function playback16k(pcm){
 const n=Math.floor(pcm.length/2),out=new Int16Array(Math.floor(n*2/3));
 for(let i=0;i<out.length;i++){
  const at=i*1.5,lo=Math.floor(at),hi=Math.min(n-1,lo+1);
  out[i]=clamp(sample(pcm,lo)+(sample(pcm,hi)-sample(pcm,lo))*(at-lo));
 }
 return out;
}
function pitchOf(values){
 let zero=0;
 for(let i=1;i<values.length;i++)if((values[i]>=0)!==(values[i-1]>=0))zero++;
 if(zero/values.length<0.008||zero/values.length>0.28)return null;
 let best=0,lag=0;
 for(let d=40;d<=200;d+=4){
  let xy=0,xx=0,yy=0;
  for(let i=d;i<values.length;i+=2){const a=values[i],b=values[i-d];xy+=a*b;xx+=a*a;yy+=b*b;}
  const corr=xx&&yy?xy/Math.sqrt(xx*yy):0;
  if(corr>best){best=corr;lag=d;}
 }
 return best>=0.48?lag:null;
}
// One centrally defined conservative tuning profile. Longer dwell is deliberate:
// room echo is harder to distinguish than a short synthetic waveform.
export const BARGE_PROFILE=Object.freeze({dwellFrames:12,windowFrames:15,minVoiceFrames:9,minRms:2100,noiseRatio:7,echoRatio:2.5,maxCorrelation:0.62});
export function createPhysicalBargeDetector(profile=BARGE_PROFILE){
 const ref=new Int16Array(CAPACITY);
 let refStart=null,refEnd=null,carry=Buffer.alloc(0),candidate=[],preRoll=[],fired=false,noise=180,echoGain=0.55;
 const at=index=>refStart!==null&&index>=refStart&&index<refEnd?ref[((index%CAPACITY)+CAPACITY)%CAPACITY]:0;
 function appendPlayback(pcm,startMs){
  const data=playback16k(pcm),start=Math.round(startMs*16);
  if(!data.length)return;
  if(refStart===null||start>refEnd+CAPACITY||start<refStart-CAPACITY){refStart=start;refEnd=start;}
  if(start>refEnd){
   for(let i=Math.max(refEnd,start-CAPACITY);i<start;i++)ref[((i%CAPACITY)+CAPACITY)%CAPACITY]=0;
  }
  for(let i=Math.max(0,data.length-CAPACITY);i<data.length;i++)ref[(((start+i)%CAPACITY)+CAPACITY)%CAPACITY]=data[i];
  refEnd=Math.max(refEnd,start+data.length);refStart=Math.max(Math.min(refStart,start),refEnd-CAPACITY);
 }
 function analyze(pcm,startMs){
  const n=Math.floor(pcm.length/2),values=new Float64Array(n);
  if(n<160)return {energetic:false,echo:false,residual:Buffer.alloc(pcm.length)};
  let sum=0,energy=0;
  for(let i=0;i<n;i++)sum+=sample(pcm,i);
  const mean=sum/n;
  for(let i=0;i<n;i++){values[i]=sample(pcm,i)-mean;energy+=values[i]**2;}
  const rms=Math.sqrt(energy/n),start=Math.round(startMs*16);
  if(rms<Math.max(850,noise*4))return {energetic:false,echo:false,residual:Buffer.alloc(pcm.length)};
  let best={corr:0,index:start,rms:0,gain:0,mean:0},maxRef=0,known=false;
  // Playback scheduling and acoustic/capture delays may differ. Compare
  // overlapping waveform windows with 0.5ms coarse and sample-level refinement.
  const compare=index=>{
   if(refStart===null||index+n<=refStart||index>=refEnd)return;
   known=true;
   let sy=0,syy=0,sxy=0,sxx=0,count=0;
   for(let i=0;i<n;i+=4){const x=values[i],y=at(index+i);sy+=y;syy+=y*y;sxy+=x*y;sxx+=x*x;count++;}
   const ym=sy/count,yy=Math.max(0,syy-sy*ym),rr=Math.sqrt(yy/count);
   maxRef=Math.max(maxRef,rr);
   if(yy<1||sxx<1)return;
   const corr=sxy/Math.sqrt(sxx*yy);
   if(Math.abs(corr)>Math.abs(best.corr))best={corr,index,rms:rr,gain:sxy/yy,mean:ym};
  };
  for(let d=-1280;d<=9600;d+=8)compare(start-d);
  const center=best.index;
  for(let d=-15;d<=15;d++)compare(center+d);
  if(Math.abs(best.corr)>=0.72&&best.rms>=200){
   echoGain=Math.max(echoGain*0.995,Math.min(4,Math.abs(best.gain)));
  }
  const residual=new Int16Array(n);
  let residualSquare=0;
  const subtract=Math.abs(best.corr)>=0.35&&known;
  for(let i=0;i<n;i++){
   const y=subtract?best.gain*(at(best.index+i)-best.mean):0;
   residual[i]=clamp(values[i]-y);residualSquare+=residual[i]**2;
  }
  const rr=Math.sqrt(residualSquare/n),echo=Math.abs(best.corr)>=profile.maxCorrelation;
  const threshold=Math.max(profile.minRms,noise*profile.noiseRatio,maxRef*Math.max(profile.echoRatio,echoGain*1.7));
  const energetic=known&&!echo&&rr>=threshold&&rr>=rms*0.78;
  const voiceSafe=known&&!echo&&rr>=Math.max(850,noise*3,maxRef*Math.max(1.1,echoGain*1.15))&&rr>=rms*0.65;
  const result=Buffer.alloc(n*2);
  for(let i=0;i<n;i++)result.writeInt16LE(residual[i],i*2);
  return {energetic,voiceSafe,echo,residual:result,rms:rr,pitch:energetic?pitchOf(residual):null};
 }
 function pushMic(pcm,endMs){
  const data=Buffer.concat([carry,pcm]);carry=data.subarray(data.length-data.length%BYTES);
  const usable=data.length-carry.length;
  if(fired||!usable)return null;
  for(let off=0;off<usable;off+=BYTES){
   const start=endMs-data.length/32+off/32;
   const info=analyze(data.subarray(off,off+BYTES),start);
   // Buffer a modest pre-roll across short gaps; never include known echo.
   preRoll.push(info.voiceSafe?info.residual:Buffer.alloc(BYTES));if(preRoll.length>profile.windowFrames)preRoll.shift();
   candidate.push(info);if(candidate.length>profile.windowFrames)candidate.shift();
   const strong=candidate.filter(x=>x.energetic);
   const voiced=strong.filter(x=>x.pitch!==null);
   const rms=strong.map(x=>x.rms),pitch=voiced.map(x=>x.pitch);
   const moving=Math.max(...rms)>=Math.min(...rms)*1.13||(pitch.length&&Math.max(...pitch)-Math.min(...pitch)>=8);
   if(info.energetic&&strong.length>=profile.dwellFrames&&voiced.length>=profile.minVoiceFrames&&moving){
    fired=true;
    const prefix=Buffer.concat(preRoll);
    // Continue filtering any further frames in this callback, without
    // forwarding the same buffered prefix twice.
    const rest=Buffer.from(data.subarray(off+BYTES));
    candidate=[];preRoll=[];carry=Buffer.alloc(0);
    return rest.length?Buffer.concat([prefix,tailMic(rest,endMs)]):prefix;
   }
  }
  return null;
 }
 function tailMic(pcm,endMs){
  const out=Buffer.alloc(pcm.length);
  for(let off=0;off+BYTES<=pcm.length;off+=BYTES){
   const info=analyze(pcm.subarray(off,off+BYTES),endMs-pcm.length/32+off/32);
   if(info.voiceSafe)info.residual.copy(out,off);
  }
  return out;
 }
 return {
  appendPlayback,pushMic,tailMic,
  normalMic(pcm){const rms=frameRms(pcm);if(rms<800)noise=noise*0.98+rms*0.02;candidate=[];preRoll=[];carry=Buffer.alloc(0);fired=false;},
  stopPlayback(timeMs){if(refEnd!==null)refEnd=Math.min(refEnd,Math.round((timeMs+120)*16));},
  clear(){ref.fill(0);refStart=refEnd=null;carry=Buffer.alloc(0);candidate=[];preRoll=[];fired=false;echoGain=0.55;}
 };
}
