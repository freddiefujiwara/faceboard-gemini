import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRecentCallMemory,compactUserExcerpt,isCompactConversationRequest,RAW_MEMORY_TURNS,RAW_MEMORY_CHARS,ARCHIVE_MEMORY_TTL_MS} from '../live.mjs';
import {createCallMemoryStore} from '../call-memory-store.mjs';
const fact=i=>({user:'のし鶏のレシピ'+i+'を作りました',assistant:'調理の説明です'});
const mock=()=>{
 let rows=[],writes=0,loads=0,fail=false;
 return {load(){loads++;return structuredClone(rows);},save(v){writes++;if(fail)throw Error('disk');rows=structuredClone(v);},clear(){rows=[];},get rows(){return rows;},get writes(){return writes;},get loads(){return loads;},set fail(v){fail=v;}};
};
test('automatic compact keeps raw recent window and older factual user excerpts, deduplicated and not model guesses',()=>{
 let now=1000;const store=mock(),archiveStore=mock(),logs=[];
 const memory=createRecentCallMemory({store,archiveStore,now:()=>now,report:x=>logs.push(x)});
 for(let i=0;i<25;i++){memory.add(fact(i));now++;}
 assert.equal(memory.snapshot().length,RAW_MEMORY_TURNS);
 assert.equal(memory.archiveSnapshot().length,5);
 assert.ok(memory.archiveSnapshot().includes(fact(0).user));
 assert.ok(!memory.archiveSnapshot().some(x=>x.includes('調理の説明')));
 assert.ok(logs.every(x=>/^call-memory-compact-removed-\d+-archived-\d+$/.test(x)));
 assert.equal(store.rows.length,20);assert.ok(JSON.stringify(memory.snapshot()).length<=RAW_MEMORY_CHARS);
 now+=3*60*60*1000;assert.deepEqual(memory.snapshot(),[]);assert.equal(memory.archiveSnapshot().length,25);
 now+=ARCHIVE_MEMORY_TTL_MS;assert.deepEqual(memory.archiveSnapshot(),[]);assert.deepEqual(archiveStore.rows,[]);
 memory.dispose();
});
test('archive write failure retains raw sources durably, refuses at fixed cap, and retries safely',()=>{
 let now=1000;const store=mock(),archiveStore=mock(),logs=[];archiveStore.fail=true;
 const memory=createRecentCallMemory({store,archiveStore,now:()=>now,report:x=>logs.push(x)});
 for(let i=0;i<50;i++){memory.add(fact(i));now++;}
 assert.equal(store.rows.length,40);assert.equal(store.rows[0].turn.user,fact(0).user);
 assert.ok(logs.includes('call-memory-compact-failed'));assert.ok(logs.includes('call-memory-compact-full'));
 now+=3*60*60*1000;
 assert.deepEqual(memory.snapshot(),[]);assert.equal(store.rows.length,40,'expired material not seeded, retained for retry');
 archiveStore.fail=false;assert.deepEqual(memory.snapshot(),[]);assert.equal(store.rows.length,0);assert.equal(memory.archiveSnapshot().length,40);
 memory.dispose();
});
test('carryover OFF makes no store loads or writes, explicit clear erases all stores; manual compact keeps four latest',()=>{
 let now=1000;const store=mock(),archiveStore=mock(),explicitStore=mock();
 let memory=createRecentCallMemory({store,archiveStore,explicitStore,now:()=>now});
 memory.setCarryover(false);memory.add(fact(0));assert.deepEqual(memory.snapshot(),[]);assert.deepEqual(memory.archiveSnapshot(),[]);assert.deepEqual(memory.explicitSnapshot(),[]);assert.equal(memory.saveExplicit('のし鶏'),false);
 assert.equal(store.loads+store.writes+archiveStore.loads+archiveStore.writes+explicitStore.loads+explicitStore.writes,0);
 memory.setCarryover(true);for(let i=0;i<10;i++){memory.add(fact(i));now++;}
 memory.saveExplicit('のし鶏が好き');const result=memory.compactNow();
 assert.deepEqual(result,{changed:true,removed:6,archived:6});assert.equal(memory.snapshot().length,4);assert.equal(memory.archiveSnapshot().length,6);
 memory.setCarryover(false);const before=store.writes+archiveStore.writes;assert.equal(memory.compactNow(),null);memory.add(fact(20));assert.equal(store.writes+archiveStore.writes,before);
 memory.clear();assert.deepEqual(store.rows,[]);assert.deepEqual(archiveStore.rows,[]);assert.deepEqual(explicitStore.rows,[]);memory.dispose();
});
test('compact commands and archive privacy require specific safe evidence',()=>{
 for(const x of ['/compact','コンパクトして','会話を圧縮してください','記憶をコンパクトして'])assert.ok(isCompactConversationRequest(x),x);
 for(const x of ['コンパクトの意味は','コンパクトしないで','コンパクトしてという例','圧縮してくださいか','料理をコンパクトに説明して'])assert.equal(isCompactConversationRequest(x),false,x);
 for(const x of ['料理のためパスワードを保存しました','住所の料理が好き','のし鶏のレシピを教えてください','GitHubで料理をマージしました','料理アカウントにログインしました','料理中の電話090-1234-5678でした','映画を観ました？'])assert.equal(compactUserExcerpt({user:x,assistant:''}),null,x);
 assert.equal(compactUserExcerpt({user:'のし鶏を作りました',assistant:'秘密はabc'}),null);
 assert.equal(compactUserExcerpt(fact(0)),fact(0).user);
});
test('real files survive separate memory instances and expiry, mode0600, independent explicit facts',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'compact-memory-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let time=1000;
 const make=()=>createRecentCallMemory({store:createCallMemoryStore(dir),explicitStore:createCallMemoryStore(dir,{kind:'facts'}),archiveStore:createCallMemoryStore(dir,{kind:'archive'}),now:()=>time});
 let memory=make();for(let i=0;i<25;i++)memory.add(fact(i));memory.saveExplicit('手作り料理が好き');memory.dispose();
 time+=3*24*60*60*1000;memory=make();assert.deepEqual(memory.snapshot(),[]);assert.equal(memory.archiveSnapshot().length,25);assert.deepEqual(memory.explicitSnapshot(),['手作り料理が好き']);
 assert.equal(fs.statSync(path.join(dir,'archive.json')).mode&0o777,0o600);
 memory.clear();assert.ok(!fs.existsSync(path.join(dir,'archive.json')));memory.dispose();
});
