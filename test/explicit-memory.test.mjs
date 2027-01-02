import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createRecentCallMemory,explicitRememberNote} from '../live.mjs';
import {createCallMemoryStore} from '../call-memory-store.mjs';
test('explicit note parser admits a concrete user fact and excludes incidental requests and secrets',()=>{
 for(const [input,expected] of [
 ['のし鶏を作ったことを覚えてください。','のし鶏を作った'],
 ['覚えてください：弱火7分','弱火7分'],
 ['料理は和食が好きだということを覚えてね','料理は和食が好きだ'],
 ['覚えて',''],['前の会話を覚えてください',''],['覚えてくださいという例',''],['のし鶏を覚えないで',''],
 ['住所は川口ですと覚えてください',''],['パスワードを覚えてください',''],['foo@example.comを覚えて',''],
 ['https://example.com/privateを覚えて',''],['電話番号090-1234-5678を覚えて',''],['これを覚えて？','']
 ])assert.equal(explicitRememberNote(input),expected||null,input);
});
test('separate notes survive process restart and recent expiry, with file permissions, and clear removes both',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'explicit-memory-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const program=`import {createRecentCallMemory} from './live.mjs';import {createCallMemoryStore} from './call-memory-store.mjs';
 const dir=process.argv[1],op=process.argv[2],now=Number(process.argv[3]);
 const memory=createRecentCallMemory({store:createCallMemoryStore(dir),explicitStore:createCallMemoryStore(dir,{kind:'facts'}),now:()=>now});
 if(op==='write'){memory.add({user:'料理',assistant:'レシピ'});memory.saveExplicit('のし鶏を作った');memory.saveExplicit('パスワード123');}
 if(op==='clear')memory.clear();
 console.log(JSON.stringify({recent:memory.snapshot(),notes:memory.explicitSnapshot()}));memory.dispose();`;
 const run=(op,now)=>{const r=spawnSync(process.execPath,['--input-type=module','-e',program,dir,op,String(now)],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);};
 assert.deepEqual(run('write',100),{recent:[{user:'料理',assistant:'レシピ'}],notes:['のし鶏を作った']});
 assert.equal(fs.statSync(path.join(dir,'facts.json')).mode&0o777,0o600);
 assert.deepEqual(run('read',8*24*60*60*1000),{recent:[],notes:['のし鶏を作った']});
 assert.ok(!fs.existsSync(path.join(dir,'recent.json')));
 assert.deepEqual(run('clear',8*24*60*60*1000),{recent:[],notes:[]});
 assert.ok(!fs.existsSync(path.join(dir,'facts.json')));
});
test('facts opt-in lazy loading and bounded deduplicated store do not disturb recent data',()=>{
 let loads=0,clears=0,records=[];
 const explicitStore={load(){loads++;return records;},save(x){records=x.map(e=>({...e,turn:{...e.turn}}));},clear(){clears++;records=[];}};
 const memory=createRecentCallMemory({explicitStore});
 assert.equal(loads,0);memory.add({user:'recent',assistant:'text'});assert.equal(loads,0);
 for(let i=0;i<25;i++)memory.saveExplicit('料理'+i);
 memory.saveExplicit('料理24');assert.equal(loads,1);assert.equal(memory.explicitSnapshot().length,20);
 assert.equal(memory.explicitSnapshot().at(-1),'料理24');assert.equal(memory.snapshot()[0].user,'recent');
 memory.clear();assert.equal(clears,1);assert.deepEqual(memory.explicitSnapshot(),[]);
 assert.equal(createRecentCallMemory().saveExplicit('記憶'),false);
});
