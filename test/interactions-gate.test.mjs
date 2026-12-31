import test from 'node:test';
import assert from 'node:assert/strict';
import {createInteractionsGate} from '../interactions-gate.mjs';
import {approvedDevIntent} from '../dev-jobs.mjs';
const event=(type,fields={})=>({event_type:type,...fields});
const start=(id='u',source='user')=>event('output.transcript.start',{transcript_id:id,source});
const delta=(text,id='u',transcription_type='final')=>event('output.transcript.delta',{transcript_id:id,transcription_type,text});
const stop=(id='u')=>event('output.transcript.stop',{transcript_id:id});
const call=(id='c',args={},name='submit_approved_dev_job')=>event('function_call',{call_id:id,name,arguments:args});
const phrase='承認済みの開発を始めてください';
function gate(config={}){
 const reports=[],wire=[];
 const g=createInteractionsGate({approvedDevIntent,reportGate:x=>reports.push(x),reportWire:x=>wire.push(x),...config});
 return Object.assign(g,{reports,wire});
}
function user(g,text=phrase,id='u'){g.observe(start(id));g.observe(delta(text,id));g.observe(stop(id));}
test('call received after start, waits only for exact final stop, one shot per session',async()=>{
 const g=gate();g.observe(start());g.observe(delta('不要', 'u','interim'));
 const r=g.record(call());const p=g.permit(r,{});
 g.observe(delta('承認済みの'));g.observe(delta('開発を始めてください'));g.observe(stop());
 assert.equal(await p,true);assert.equal(g.signal(r).aborted,false);
 assert.equal(await g.permit(r,{}),false);
 g.finish(r);assert.equal(g.signal(r).aborted,true);
 g.observe(event('interaction.status_update',{status:'idle'}));user(g,phrase,'u2');
 const r2=g.record(call('c2'));assert.equal(await g.permit(r2,{}),false);assert.equal(g.signal(r2).aborted,false);
 assert.ok(g.reports.includes('already_used'));assert.ok(!g.reports.includes('accepted'));
});
test('already stopped current transcript and model stream do not supply authorization',async()=>{
 const g=gate();g.observe(start('m','model'));g.observe(delta(phrase,'m'));g.observe(stop('m'));
 const r=g.record(call());assert.equal(await g.permit(r,{}),false);
 g.finish(r);user(g);assert.equal(await g.permit(g.record(call('c2')),{}),true);
});
test('call before user start cannot be retroactively assigned; display record has no text',async()=>{
 const g=gate();const r=g.record(call());assert.equal(g.signal(r).aborted,false);assert.equal(await g.permit(r,{}),false);user(g);assert.equal(await g.permit(r,{}),false);
 assert.ok(g.reports.includes('missing_transcript'));
 const h=gate();const display=h.record(call('display',{},'show_board'));assert.ok(display);assert.equal(await h.text(display),null);
});
test('interim-only, interim after final, missing transcription_type and unknown stop denied',async()=>{
 const variants=[
  [delta(phrase,'u','interim'),stop()],
  [delta(phrase),delta('しないで','u','interim'),stop()],
  [event('output.transcript.delta',{transcript_id:'u',text:phrase}),stop()],
  [delta(phrase),stop('different'),stop()]
 ];
 for(const seq of variants){const g=gate();g.observe(start());const r=g.record(call());for(const e of seq)g.observe(e);assert.equal(await g.permit(r,{}),false);}
});
test('negation, conditional, quoted and question denied by actual existing intent function',async()=>{
 for(const text of ['承認済みの開発を始めないでください','開発開始？','「開発開始」','承認済みの開発を始めていいなら開始します']){
  const g=gate();user(g,text);assert.equal(await g.permit(g.record(call()),{}),false);
  assert.ok(g.reports.some(x=>['negative_intent','not_explicit'].includes(x)));
 }
});
test('malformed arguments, call ID, duplicate IDs and multiple approved calls fail closed',async()=>{
 for(const args of [null,[],{task:'x'},undefined]){
  const g=gate();user(g);const r=g.record({...call(),arguments:args});assert.equal(await g.permit(r,{}),false);
 }
 const g=gate();user(g);const r=g.record(call());assert.equal(g.record(call()),null);assert.equal(await g.permit(r,{}),false);
 const h=gate();h.observe(start());const a=h.record(call());const b=h.record(call('c2'));
 h.observe(delta(phrase));h.observe(stop());assert.equal(await h.permit(a,{}),false);assert.equal(await h.permit(b,{}),false);
 assert.equal(h.record(call('bad id')),null);
});
test('overlapping/next user start and repeated transcript ID invalidate pending',async()=>{
 for(const complete of [false,true]){
  const g=gate();g.observe(start());g.observe(delta(phrase));if(complete)g.observe(stop());
  const r=g.record(call());g.observe(start('u2'));g.observe(delta(phrase,'u2'));g.observe(stop('u2'));
  assert.equal(await g.permit(r,{}),false);assert.equal(g.signal(r).aborted,true);
  const later=g.record(call('after'));assert.equal(await g.permit(later,{}),false);
 }
 const g=gate();user(g);const r=g.record(call());g.observe(start());assert.equal(await g.permit(r,{}),false);
});
test('idle, cancellation, interruption, reconnection, terminal and close abort pending/inflight',async()=>{
 const events=[event('interaction.status_update',{status:'idle'}),event('function_call.cancelled'),event('output.interrupted'),event('interaction.requires_reconnection'),event('interaction.cancelled'),event('interaction.completed'),event('error'),event('interaction.status_update',{status:'failed'})];
 for(const e of events){
  const g=gate();g.observe(start());const r=g.record(call());const p=g.permit(r,{});g.observe(e);assert.equal(await p,false);assert.equal(g.signal(r).aborted,true);
  const h=gate();user(h);const k=h.record(call());assert.equal(await h.permit(k,{}),true);h.observe(e);assert.equal(h.signal(k).aborted,true);
 }
 const g=gate();user(g);const r=g.record(call());g.close();assert.equal(await g.permit(r,{}),false);assert.equal(g.record(call('new')),null);
});
test('deadline begins at wire receipt even if asynchronous handler delays, timeout aborts',async()=>{
 let n=5000;const g=gate({clock:()=>n});user(g);const r=g.record(call(),n);n+=3001;assert.equal(await g.permit(r,{}),false);assert.ok(g.reports.includes('timeout'));
 const h=gate({waitMs:10});h.observe(start());const k=h.record(call());assert.equal(await h.permit(k,{}),false);assert.equal(h.signal(k).aborted,false);
 h.observe(delta(phrase));h.observe(stop());assert.equal(await h.permit(k,{}),false);
});
test('nonapproved local action uses exact finalized text and one atomic claim per turn',async()=>{
 const g=gate();g.observe(start());const a=g.record(call('a',{},'open_url'));const b=g.record(call('b',{},'job_status'));const p=g.text(a);
 g.observe(delta('ユーザーの言葉'));g.observe(stop());assert.equal(await p,'ユーザーの言葉');assert.equal(await g.text(b),'ユーザーの言葉');
 assert.equal(g.claim(a),true);assert.equal(g.claim(b),false);assert.equal(g.claim(a),false);
 g.observe(event('interaction.status_update',{status:'idle'}));g.observe(start('next'));assert.equal(g.signal(a).aborted,true);assert.equal(g.signal(b).aborted,true);
 g.observe(delta(phrase,'next'));g.observe(stop('next'));const r=g.record(call('c'));assert.equal(await g.permit(r,{}),true);
});
test('fixed redacted report enums never raw transcript, tool args, call IDs',async()=>{
 const g=gate();user(g,'PRIVATE_SENTINEL');await g.permit(g.record(call('private-id')),{});assert.deepEqual(g.reports,['not_explicit']);assert.deepEqual(g.wire,['user_start','user_final','user_stop','call_received']);
 assert.doesNotMatch(JSON.stringify([g.wire,g.reports]),/PRIVATE_SENTINEL|private-id/);
});

test('diagnostic callbacks cap total 128, no data or unbounded event logging',()=>{const g=gate();for(let i=0;i<300;i++)g.observe(start('m'+i,'model'));for(let i=0;i<300;i++)g.record(call('x'+i));assert.equal(g.reports.length+g.wire.length,128);});
