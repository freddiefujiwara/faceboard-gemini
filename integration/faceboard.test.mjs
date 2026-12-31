import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
const {createFaceboard}=await import(pathToFileURL(process.env.FACEBOARD_INTEGRATION_SOURCE).href);
import {displayClient,runCall,runProvider} from '../live.mjs';
const until=async fn=>{for(let i=0;i<150;i++){const result=await fn();if(result)return result;await delay(10);}throw Error('Timeout');};
class Peer extends EventTarget{
  readyState=0;bufferedAmount=0;sent=[];
  open(){this.readyState=1;this.dispatchEvent(new Event('open'));}
  message(data){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(data)}));}
  send(value){this.sent.push(JSON.parse(value));}
  close(){this.readyState=3;this.dispatchEvent(new Event('close'));}
}
test('actual Faceboard API: microphone -> Gemini protocol -> caption/Board JSON -> stop',async t=>{
  const app=createFaceboard();app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const client=displayClient({port:app.server.address().port}),base='http://127.0.0.1:'+app.server.address().port;
  const controller=new AbortController(),peer=new Peer();
  let connected=false,recording=false,played=false,finished=false;
  const p=runProvider({key:'fixture',client,signal:controller.signal,retryMs:10,call:opts=>runCall({...opts,connect:()=>{connected=true;setImmediate(()=>peer.open());return peer;},audio:{start(){recording=true;},play(){played=true;},flush(){},close(){finished=true;}}})});
  t.after(async()=>{controller.abort();await p;});
  const press=async overlay=>{
    const res=await fetch(base+'/overlay/press',{method:'POST',headers:{'X-Faceboard':'1','Content-Type':'application/json'},body:JSON.stringify({id:'microphone',revision:overlay.revision})});assert.equal(res.status,200);
  };
  const idle=await until(async()=>{const o=await client.overlay();return o.buttons.some(b=>b.icon==='microphone'&&b.enabled)&&o;});
  assert.equal(connected,false);await press(idle);
  await until(()=>peer.sent.length);
  assert.equal(peer.sent[0].setup.model,'models/gemini-live-1');assert.equal(recording,false);
  peer.message({setupComplete:{}});await until(()=>recording);
  peer.message({serverContent:{outputTranscription:{text:'テストの表示です。'},modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:'ABAAEA=='}}]}}});
  await until(async()=>(await client.overlay()).caption==='テストの表示です。');
  await until(()=>played);
  peer.message({toolCall:{functionCalls:[{id:'demo',name:'show_kpi',args:{title:'Test',primary:{label:'Now',value:10},secondary:[{label:'Next',value:20}]}}]}});
  await until(()=>peer.sent.some(m=>m.toolResponse));
  assert.ok(peer.sent.find(m=>m.toolResponse).toolResponse.functionResponses[0].response.result.ok);
  const snapshot=await (await fetch(base+'/state')).json();assert.equal(snapshot.screen.layout,'content');assert.ok(snapshot.screen.board);
  const calling=await until(async()=>{const o=await client.overlay();return o.buttons.some(b=>b.label==='×'&&b.enabled)&&o;});
  await press(calling);await until(()=>finished);assert.equal(peer.readyState,3);
  await until(async()=>(await client.overlay()).buttons.some(b=>b.icon==='microphone'&&b.enabled));
  controller.abort();await p;
});
