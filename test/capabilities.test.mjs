import test from 'node:test';
import assert from 'node:assert/strict';
import {capabilityClient,alias,permitLocalRequest,declarationsFor} from '../capabilities.mjs';
import {setupMessage,toolResponse} from '../live.mjs';
const caps={readPublic:true,openRegistered:true,readDrive:true};
test('only supported tools, never Drive in a search-enabled session',()=>{
  assert.equal(declarationsFor({}).length,0);
  assert.deepEqual(declarationsFor(caps).map(d=>d.name),['read_public_page','open_registered_tool','read_drive_file']);
  assert.deepEqual(declarationsFor(caps,true).map(d=>d.name),['read_public_page','open_registered_tool']);
  assert.ok(setupMessage({search:true,capabilities:caps}).setup.tools.at(-1).functionDeclarations.every(d=>d.name!=='read_drive_file'));
});
test('explicit current user intent and exact local names, no guessed URLs',()=>{
  assert.equal(permitLocalRequest('read_public_page',{},'今の公開ページの内容を読んでください'),true);
  for(const text of ['天気はどうですか','ページを読まないで','ログイン済みのページを読んで'])assert.equal(permitLocalRequest('read_public_page',{},text),false);
  assert.equal(permitLocalRequest('read_public_page',{url:'https://example.invalid'},'ページを読んで'),false);
  assert.equal(permitLocalRequest('open_registered_tool',{name:'Calendar'},'Calendarにログインしてください'),true);
  assert.equal(permitLocalRequest('open_registered_tool',{name:'食事'},'食事を開いてください'),true);
  assert.equal(permitLocalRequest('open_registered_tool',{name:'Food&Video'},'Food&Videoを開いて'),true);
  for(const text of ['Calendar2を開いて','Calendarを開かないで','Otherを開いて','Calendar'])assert.equal(permitLocalRequest('open_registered_tool',{name:'Calendar'},text),false);
  assert.equal(permitLocalRequest('read_drive_file',{name:'Report'},'Google DriveのReportを読んで'),true);
  assert.equal(permitLocalRequest('read_drive_file',{name:'Report'},'Reportを読んで'),false);
  assert.equal(permitLocalRequest('read_drive_file',{name:'Report'},'Drive Reportを送らないで'),false);
  assert.equal(permitLocalRequest('unknown',{name:'Report'},'Reportを読んで'),false);
  for(const value of [null,'','../tool','https://example.invalid','a\n',' a','x'.repeat(49)])assert.throws(()=>alias(value));
});
test('helper receives only fixed argv and name; no secret, private fields, or errors projected',async()=>{
  const calls=[];
  const client=capabilityClient({available:()=>true,execImpl:async(file,args,options)=>{
    calls.push({file,args,options});
    const value=args[0]==='discover'?{ok:true,...caps,secret:'FIXTURE'}:args[0]==='open-registered'?{ok:true,opened:true}:{ok:true,text:'fixture content'};
    return {stdout:JSON.stringify(value)};
  }});
  assert.deepEqual(await client.discover(),caps);
  assert.deepEqual(await client.run('open_registered_tool',{name:'Calendar'},caps),{ok:true,opened:true});
  assert.deepEqual(await client.run('read_public_page',{},caps),{ok:true,text:'fixture content'});
  assert.deepEqual(await client.run('read_drive_file',{name:'Report'},caps),{ok:true,text:'fixture content'});
  assert.deepEqual(calls.map(x=>x.args),[['discover'],['open-registered','Calendar'],['read-public'],['read-drive','Report']]);
  assert.ok(calls.every(x=>x.file.endsWith('/.local/bin/faceboard-capability')&&x.options.timeout===20000&&!('shell' in x.options)));
  await assert.rejects(client.run('read_drive_file',{name:'Report'},caps,{search:true}),/unavailable/);
  await assert.rejects(client.run('open_registered_tool',{name:'Calendar',url:'https://example.invalid'},caps),/Invalid/);
  await assert.rejects(client.run('read_public_page',{name:'Report'},caps),/Invalid/);
  await assert.rejects(client.run('unknown',{},caps),/unavailable/);
  const missing=capabilityClient({available:()=>false});assert.deepEqual(await missing.discover(),{readPublic:false,openRegistered:false,readDrive:false});
  const fail=capabilityClient({available:()=>true,execImpl:async()=>{throw Error('SECRET');}});
  assert.deepEqual(await fail.discover(),{readPublic:false,openRegistered:false,readDrive:false});
  await assert.rejects(fail.run('read_public_page',{},caps),/Local capability failed/);
  const malformed=capabilityClient({available:()=>true,execImpl:async()=>({stdout:'{"ok":true,"opened":true,"url":"SECRET"}'})});
  await assert.rejects(malformed.run('open_registered_tool',{name:'Calendar'},caps),/failed/);
  await assert.rejects(malformed.run('read_public_page',{},caps),/Invalid text/);
});
test('tool-response boundary rejects undeclared or unapproved request',async()=>{
  const calls=[];
  const local={run:async(...args)=>{calls.push(args);return {ok:true,opened:true};}};
  const run=(name,args,options={})=>toolResponse([{id:'test',name,args}],async()=>{throw Error('unexpected display');},{capabilities:caps,local,...options});
  const denied=await run('open_registered_tool',{name:'Calendar'});
  assert.ok(denied.toolResponse.functionResponses[0].response.error);
  assert.equal(calls.length,0);
  const accepted=await run('open_registered_tool',{name:'Calendar'},{permitLocal:()=>true});
  assert.deepEqual(accepted.toolResponse.functionResponses[0].response.result,{ok:true,opened:true});
  const drive=await run('read_drive_file',{name:'Report'},{search:true,permitLocal:()=>true});
  assert.ok(drive.toolResponse.functionResponses[0].response.error);
  assert.equal(calls.length,1);
});
test('actual fixed helper process only receives the registered name',async()=>{
  const {mkdtemp, mkdir, writeFile, chmod, rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const path=(await import('node:path')).default;
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const home=await mkdtemp(path.join(tmpdir(),'faceboard-capability-'));
  try{
    const bin=path.join(home,'.local','bin');
    await mkdir(bin,{recursive:true});
    const file=path.join(bin,'faceboard-capability');
    await writeFile(file,'#!/bin/sh\n[ "$1" = open-registered ] && [ "$#" = 2 ] && [ "$2" = "Food&Video" ] || exit 1\nprintf \'{"ok":true,"opened":true}\\n\'\n');
    await chmod(file,0o755);
    const code=`import {capabilityClient} from ${JSON.stringify(new URL('../capabilities.mjs',import.meta.url).href)};const c=capabilityClient();console.log(JSON.stringify(await c.run('open_registered_tool',{name:'Food&Video'},{openRegistered:true})));`;
    const {stdout}=await promisify(execFile)(process.execPath,['--input-type=module','-e',code],{env:{...process.env,HOME:home},timeout:5000});
    assert.deepEqual(JSON.parse(stdout),{ok:true,opened:true});
  }finally{await rm(home,{force:true,recursive:true});}
});
