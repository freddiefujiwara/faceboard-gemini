import test from 'node:test';
import assert from 'node:assert/strict';
import {CALL_MEMORY_TTL_MS,createRecentCallMemory,isForgetConversationRequest,runCall} from '../live.mjs';

test('opt-in memory bounds completed text, prunes individual entries, skips credentials, and never refreshes age on read',()=>{
 let now=1000;
 const memory=createRecentCallMemory({now:()=>now,retentionMs:100});
 memory.add({user:'のし鶏',assistant:'弱火で7分'});
 memory.add({user:'パスワードは内緒',assistant:'了解'});
 memory.add({user:'fake '+('AIza'+'x'.repeat(36)),assistant:'了解'});
 assert.deepEqual(memory.snapshot(),[{user:'のし鶏',assistant:'弱火で7分'}]);
 const copy=memory.snapshot();copy[0].user='changed';assert.equal(memory.snapshot()[0].user,'のし鶏');
 now=1090;memory.snapshot();memory.add({user:'新しい料理',assistant:'弱火'});
 now=1100;assert.deepEqual(memory.snapshot(),[{user:'新しい料理',assistant:'弱火'}]);
 now=1190;assert.deepEqual(memory.snapshot(),[]);
 for(let i=0;i<10;i++)memory.add({user:'u'+i,assistant:'a'.repeat(1500)});
 assert.ok(memory.snapshot().length<=20);assert.ok(JSON.stringify(memory.snapshot()).length<=16000);
 assert.equal(memory.snapshot().at(-1).user,'u9');
 memory.clear();assert.deepEqual(memory.snapshot(),[]);assert.equal(CALL_MEMORY_TTL_MS,7200000);
 assert.deepEqual(createRecentCallMemory().snapshot(),[],'new provider process has no remembered text');
});
test('voice forgetting is a strict explicit request, not a question, denial, quote or incidental phrase',()=>{
 for(const value of ['前の会話を忘れてください。','会話の記憶を消してください','新しい会話を始めてもらえますか？','記憶を消去して'])assert.equal(isForgetConversationRequest(value),true,value);
 for(const value of ['前の会話を忘れないで','新しい会話を始めてという例','記憶を消すとは何ですか','新しい会話を始める方法は？','会話を忘れてほしくない','記憶を消してからタイマーを開始','のし鶏'])assert.equal(isForgetConversationRequest(value),false,value);
});
test('an unrelated runCall without explicit memory has no remembered context',async()=>{
 const memory=createRecentCallMemory();memory.add({user:'のし鶏',assistant:'弱火で7分'});
 const controller=new AbortController();controller.abort();
 const fake={readyState:0,addEventListener(){},removeEventListener(){},close(){this.readyState=3;}};
 await runCall({key:'fixture',client:{patch:async()=>{},status:async()=>{}},audio:{close(){}},signal:controller.signal,connect:()=>fake});
 assert.deepEqual(memory.snapshot(),[{user:'のし鶏',assistant:'弱火で7分'}]);
});

