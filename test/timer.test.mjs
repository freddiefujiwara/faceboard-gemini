import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {timerIntent,timerMatches,timerClarificationRequested,timerConfirmationIntent,mergeTimerTranscript,createDeviceTimer,alarmPCM,playTimerAlarm} from '../timer.mjs';
test('Japanese explicit timer requests, exact durations, status and cancel',()=>{
 for(const [text,seconds] of [['5分タイマーをお願いします',300],['タイマーを５分設定してください',300],['十秒タイマー開始',10],['三分二十秒タイマーにして',200],['タイマー1分30秒',90],['30秒計ってください',30],['タイマー60分',3600],['タイマー5分に設定できますか',300],['10秒経ったら教えて',10],['タイマ10秒',10]]){
   assert.deepEqual(timerIntent(text),{action:'start',seconds},text);
 }
 assert.deepEqual(timerIntent('タイマーの残りは何分？'),{action:'status'});
 assert.deepEqual(timerIntent('タイマーをキャンセルしてください'),{action:'cancel'});
 for(const text of ['弱火で5分焼くんですか','タイマー5分は必要ですか','タイマーは設定しないで','タイマー5分半','5分タイマーではなく3分','タイマー0秒','タイマー61分','タイマー5分10分','タイマーを止めないで','タイマー5分と30秒と10秒','明日料理します','音声を聞いてください','タイマー5分という例','タイマーを設定できますか','10秒タイマー設定できません',null])assert.equal(timerIntent(text),null,text);
 assert.ok(timerMatches({action:'start',seconds:300},{action:'start',seconds:300}));
 assert.equal(timerMatches({action:'start',seconds:500},{action:'start',seconds:300}),false);
 assert.equal(timerMatches({action:'cancel',seconds:0},{action:'cancel'}),false);
 assert.equal(timerMatches(null,{action:'status'}),false);
});
test('timer uses monotonic time, runs past calls, cannot overwrite, notifies once, can cancel',async()=>{
 let now=0,scheduled,cleared=0;const output=[],reports=[];
 const timer=createDeviceTimer({now:()=>now,schedule:(fn,ms)=>{scheduled={fn,ms};return 1;},unschedule:()=>cleared++,notify:x=>output.push(x),report:code=>reports.push(code)});
 assert.deepEqual(timer.call({action:'status'}),{ok:true,state:'idle',remainingSeconds:0});
 assert.deepEqual(timer.call({action:'start',seconds:10}),{ok:true,state:'running',remainingSeconds:10});assert.equal(scheduled.ms,10000);
 now=2500;assert.equal(timer.call({action:'status'}).remainingSeconds,8);
 assert.equal(timer.call({action:'start',seconds:100}).ok,false);
 // Timer event delivered prematurely: reschedule without announcing.
 scheduled.fn();assert.equal(scheduled.ms,7500);
 now=10000;scheduled.fn();await Promise.resolve();assert.deepEqual(output,['elapsed']);
 scheduled.fn();await Promise.resolve();assert.equal(output.length,1);
 assert.equal(timer.call({action:'status'}).state,'elapsed');
 timer.call({action:'start',seconds:2});timer.call({action:'cancel'});now=14000;scheduled.fn();await Promise.resolve();assert.equal(output.length,1);
 assert.deepEqual(reports,['started','elapsed','started','cancelled']);assert.ok(cleared>=2);
 assert.throws(()=>timer.call({action:'start',seconds:NaN}),/Invalid/);
 timer.close();assert.throws(()=>timer.call({action:'status'}),/unavailable/);
});
test('timer real timeout notifies without voice call and alarm uses fixed nonmusic PCM',async()=>{
 let resolve;
 const completed=new Promise(r=>resolve=r);
 const timer=createDeviceTimer({notify:resolve});
 timer.call({action:'start',seconds:1});
 assert.equal(await completed,'elapsed');assert.equal(timer.call({action:'status'}).state,'elapsed');timer.close();
 const pcm=alarmPCM();assert.equal(pcm.length,96000);assert.ok(pcm.some(n=>n!==0));assert.equal(pcm.readInt16LE(0),0);
 const controller=new AbortController();
 function fakeSpawn(command,args,options){
   assert.equal(command,'pacat');assert.deepEqual(args,['--playback','--raw','--format=s16le','--channels=1','--rate=24000','--latency-msec=80']);
   assert.equal(options.signal,controller.signal);const child=new EventEmitter();child.stdin=new EventEmitter();
   child.stdin.end=data=>{assert.deepEqual(data,pcm);queueMicrotask(()=>child.emit('exit',0));};child.kill=()=>{};return child;
 }
 await playTimerAlarm({spawnImpl:fakeSpawn,signal:controller.signal});
 controller.abort();await assert.rejects(playTimerAlarm({spawnImpl:fakeSpawn,signal:controller.signal}),/cancelled/);
});

test('natural spoken Japanese timer commands keep an exact duration and reject ambiguous speech',()=>{
 const accepted=[["はい、じゃあ、3分間のタイマーをセットしてもらっていいですか？",180],["5分でタイマーお願い",300],["タイマーを３分間でお願いします",180],["タイマーを5分で",300],["5分後に知らせてください",300],["一分と三十秒後に教えてもらえますか",90],["10秒間測ってください",10],["タイマーかけてください、5分です",300],["タイマー、5分お願いしていいですか",300],["5分タイマーをかけてくれますか",300],["3分間計っていただけますか",180],["５分後に声をかけて",300],["3分タイマーをセットしていただいてもよろしいですか",180],["タイマー5分お願いしますね",300],["タイマーを5分かけてほしい",300]];
 for(const [spoken,seconds] of accepted)assert.deepEqual(timerIntent(spoken),{action:'start',seconds},spoken);
 const refused=["1.5分タイマーお願いします","1、5分タイマーをお願いします","1 5分タイマーをお願いします","1時間30分タイマーをお願いします","タイマーを5分か10分でお願いします","タイマーを約5分セットして","タイマーをあと何分かければいいですか","タイマーを5分セットする方法は","「5分タイマーをお願いします」と言った","5分後に肉を返してください","3分後に焼くから教えて","レシピの5分というところは焼く時間です","タイマーを5分設定して後でキャンセル","タイマー 5分にするといいですか","タイマーを5分セットしないでください","5分と10秒のあと30秒","タイマーで5分焼けばいいですか","タイマーを5分使うかもしれません","タイマーを5分セットしないでください","タイマーを止める方法を教えてください","タイマーの残り時間が知りたくないです"];
 for(const spoken of refused)assert.equal(timerIntent(spoken),null,spoken);
 assert.deepEqual(timerIntent('タイマーの残り時間を教えてください'),{action:'status'});
 assert.deepEqual(timerIntent('タイマーをキャンセルしてもらえますか'),{action:'cancel'});
 assert.equal(timerMatches({action:'start',seconds:5},timerIntent('タイマー5分お願いしますね')),false);
});

test('timer follow-up requires an actual explicit start request and exact re-stated duration',()=>{
 for(const spoken of ['タイマーをセットしてください','タイマーお願いします','タイマーを約5分でお願いします','5分ぐらいのタイマーをお願いします'])assert.equal(timerClarificationRequested(spoken),true,spoken);
 for(const spoken of ['タイマーは必要ですか','タイマーをセットしないで','弱火で7分','レシピにタイマーを設定と書いてある','タイマーを5分設定して'])assert.equal(timerClarificationRequested(spoken),false,spoken);
 for(const [spoken,seconds] of [['10秒でお願いします',10],['はい、三分でお願いします',180],['一分30秒お願いします',90]])assert.deepEqual(timerConfirmationIntent(spoken),{action:'start',seconds},spoken);
 for(const spoken of ['はい','7分','約5分でお願いします','10秒でお願いします、では弱火で7分','タイマーを設定しないで','1.5分でお願いします'])assert.equal(timerConfirmationIntent(spoken),null,spoken);
});
test('timer transcription tolerates cumulative whitespace revisions but never joins ambiguous digits',()=>{
 assert.equal(mergeTimerTranscript('10秒','10 秒タイマーをセットしてください',true),'10 秒タイマーをセットしてください');
 assert.equal(mergeTimerTranscript('10秒','タイマーをセットしてください',true),'10秒 タイマーをセットしてください');
 assert.equal(mergeTimerTranscript('10秒タイマー','10秒',true),null);
 assert.equal(mergeTimerTranscript('1 5分','15分タイマー',true),null);
 assert.equal(timerIntent(mergeTimerTranscript('1','5分タイマーをお願いします',true)),null);
 assert.deepEqual(timerIntent(mergeTimerTranscript('三分','タイマーを入れて',true)),{action:'start',seconds:180});
});
