import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createCallMemoryStore} from '../call-memory-store.mjs';
import {createRecentCallMemory} from '../live.mjs';
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'memory-store-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 return {root,dir:path.join(root,'memory'),file:path.join(root,'memory','recent.json')};
}
test('persist only opted-in bounded safe text across actual Node process restart, with original timestamp',t=>{
 const {dir,file}=fixture(t);
 const program=`import {createCallMemoryStore} from './call-memory-store.mjs';import {createRecentCallMemory} from './live.mjs';
 const memory=createRecentCallMemory({store:createCallMemoryStore(process.argv[1]),now:()=>Number(process.argv[2])});
 if(process.argv[3]==='write'){memory.add({user:'のし鶏',assistant:'弱火7分'});memory.add({user:'password '+('x'.repeat(2000)),assistant:'no'});memory.add({user:'AIza'+('x'.repeat(36)),assistant:'no'});}
 console.log(JSON.stringify(memory.snapshot()));memory.dispose();`;
 const run=(time,op)=>{const r=spawnSync(process.execPath,['--input-type=module','-e',program,dir,String(time),op],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);};
 const want=[{user:'のし鶏',assistant:'弱火7分'}];
 assert.deepEqual(run(10000,'write'),want);
 assert.equal(fs.statSync(dir).mode&0o777,0o700);assert.equal(fs.statSync(file).mode&0o777,0o600);
 assert.deepEqual(run(11000,'read'),want);
 assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).entries[0].at,10000);
 assert.deepEqual(run(7210000,'read'),[]);assert.ok(!fs.existsSync(file));
});
test('clear and discarded assistant update durable context; expired entries remove file',async t=>{
 const {dir,file}=fixture(t);
 const memory=createRecentCallMemory({store:createCallMemoryStore(dir),retentionMs:70});
 const e=memory.add({user:'料理',assistant:'まだ聞いていない'});
 memory.discardAssistant(e);
 assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')).entries[0].turn,{user:'料理',assistant:''});
 memory.clear();assert.ok(!fs.existsSync(file));memory.add({user:'新しい料理',assistant:'準備'});
 await new Promise(r=>setTimeout(r,100));assert.ok(!fs.existsSync(file));memory.dispose();
});
test('corrupt, oversized and non-owner-only files are never loaded; symlinks are never followed',t=>{
 const {root,dir,file}=fixture(t),target=path.join(root,'target');
 let store=createCallMemoryStore(dir);
 for(const content of ['{bad',JSON.stringify({version:1,entries:[{at:'bad',turn:{user:'x',assistant:'y'}}]}),'x'.repeat(200001)]){
  fs.writeFileSync(file,content,{mode:0o600});assert.deepEqual(store.load(),[]);assert.ok(!fs.existsSync(file));
 }
 fs.writeFileSync(target,'do not read or change',{mode:0o600});
 fs.symlinkSync(target,file);assert.throws(()=>store.load());assert.throws(()=>store.clear());assert.throws(()=>store.save([{at:1,turn:{user:'x',assistant:'y'}}]));assert.equal(fs.readFileSync(target,'utf8'),'do not read or change');
 fs.unlinkSync(file);fs.writeFileSync(file,'unsafe',{mode:0o644});assert.throws(()=>store.load());fs.unlinkSync(file);
 const linked=path.join(root,'linked');fs.symlinkSync(dir,linked);assert.throws(()=>createCallMemoryStore(linked));
 fs.chmodSync(dir,0o755);assert.throws(()=>createCallMemoryStore(dir));
});
test('crash leftovers are removed, and malformed credential entries cannot enter context',t=>{
 const {dir,file}=fixture(t);createCallMemoryStore(dir);
 const orphan=path.join(dir,'.recent-'+'a'.repeat(24));fs.writeFileSync(orphan,'stale',{mode:0o600});
 fs.writeFileSync(file,JSON.stringify({version:1,entries:[{at:1000,turn:{user:'password abc',assistant:'unsafe'}}]}),{mode:0o600});
 const memory=createRecentCallMemory({store:createCallMemoryStore(dir),now:()=>1000});
 assert.deepEqual(memory.snapshot(),[]);assert.ok(!fs.existsSync(orphan));assert.ok(!fs.existsSync(file));memory.dispose();
});
