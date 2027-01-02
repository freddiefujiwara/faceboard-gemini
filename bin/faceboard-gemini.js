#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {runProvider,displayClient,createRecentCallMemory} from '../live.mjs';
import {createCallMemoryStore} from '../call-memory-store.mjs';
import {selectTransport} from '../interactions.mjs';
import {createDeviceTimer,playTimerAlarm} from '../timer.mjs';
import {browserAvailable,createSearchDisplay} from '../browser.mjs';
import {createPublicGrounding} from '../public-grounding.mjs';
import {createLocalRelay} from '../relay.mjs';

const controller=new AbortController();
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>controller.abort());
const root=process.env.XDG_CONFIG_HOME||path.join(os.homedir(),'.config');
const filename=path.join(root,'faceboard','gemini-key.json');
let searchDisplay,timer,relay;
try{
  const stat=fs.lstatSync(filename);
  if(!stat.isFile()||(stat.mode&0o077)!==0||stat.uid!==process.getuid())throw Error('Invalid key file');
  const {apiKey}=JSON.parse(fs.readFileSync(filename,'utf8'));
  // Search requires a local browser for the associated Google suggestions.
  // Setting the environment variable to 0 preserves voice-only mode.
  const {search,call}=selectTransport(process.env.FACEBOARD_GEMINI_TRANSPORT,browserAvailable()&&process.env.FACEBOARD_GEMINI_SEARCH!=='0');
  const grounded=!search&&!call&&browserAvailable()&&process.env.FACEBOARD_PUBLIC_GROUNDED_SEARCH==='1';
  if(search||grounded)searchDisplay=createSearchDisplay();
  const groundedLookup=grounded?createPublicGrounding({key:apiKey,display:searchDisplay}):undefined;
  // Local relay: faceboard dials http://127.0.0.1:8788 (override with
  // FACEBOARD_RELAY_PORT). The microphone is managed by this relay.
  // Provider-specific settings stay in this adapter: faceboard only
  // renders the declared schema. Secrets are stored here (mode 0600)
  // and never echoed back to faceboard.
  const settingsFile=path.join(root,'faceboard','gemini-settings.json');
  let providerSettings={};
  try{providerSettings=JSON.parse(fs.readFileSync(settingsFile,'utf8'));}catch{}
  // Migrate the legacy key file into relay settings once, so the
  // settings screen shows it as configured. An existing relay value
  // wins, reruns are harmless, and the value is never logged.
  if(!providerSettings.apiKey&&apiKey){
    providerSettings={...providerSettings,apiKey};
    try{
      fs.mkdirSync(path.dirname(settingsFile),{recursive:true,mode:0o700});
      fs.writeFileSync(settingsFile,JSON.stringify(providerSettings),{mode:0o600});
      fs.chmodSync(settingsFile,0o600);
      console.info('gemini-settings migrated');
    }catch{console.info('gemini-settings migration unavailable');}
  }
  const declareCapabilities=()=>({
    voice:true,captions:true,display:true,
    settings:{namespace:'gemini',fields:[
      {key:'apiKey',label:'APIキー',type:'secret',
        configured:!!providerSettings.apiKey},
      {key:'model',label:'モデル',type:'select',options:['gemini-live-1'],
        value:providerSettings.model??'gemini-live-1'},
      {key:'voiceName',label:'声',type:'text',value:providerSettings.voiceName??''},
      {key:'grounding',label:'インターネットで調べて答える',type:'toggle',
        note:'最新のニュースや天気など、調べながら答えます。',
        value:providerSettings.grounding!==false},
      // Gemini固有。保存先はfaceboard preferencesのまま（既定オン）で、
      // 表示値はfaceboard側が正に合わせ、保存もfaceboard側で受ける。
      {key:'conversationMemory',label:'前の会話を覚えている',type:'toggle',
        note:'次に話すときも、前の続きから話せます。オフにすると覚えません（以前の記憶は消えません）。',
        value:true},
    ]}});
  relay=createLocalRelay({port:Number(process.env.FACEBOARD_RELAY_PORT??8788),
    token:process.env.FACEBOARD_RELAY_TOKEN??'',
    capabilities:declareCapabilities(),
    onSettings:(namespace,values)=>{
      if(namespace!=='gemini')return;
      providerSettings={...providerSettings,...values};
      fs.mkdirSync(path.dirname(settingsFile),{recursive:true,mode:0o700});
      fs.writeFileSync(settingsFile,JSON.stringify(providerSettings),{mode:0o600});
      relay.setCapabilities(declareCapabilities());
      console.info('gemini-settings saved');
    }});
  await relay.listen().then(()=>console.info('gemini-relay listening'),
    ()=>console.info('gemini-relay unavailable'));
  const client=displayClient({relay});
  // The timer lives outside one voice session and never replaces the recipe board.
  if(!call)timer=createDeviceTimer({
    report:code=>console.info('gemini-timer '+code),
    notify:async()=>{
      if(controller.signal.aborted)return;
      await client.patch({caption:'タイマー終了'}).catch(()=>{});
      try{await playTimerAlarm({signal:controller.signal});console.info('gemini-timer alarm-ok');}
      catch{console.info('gemini-timer alarm-failed');}
    }
  });
  // Explicit test mode shortens only a connection, never the 60-minute call.
  // Do not use a value from the model or conversation.
  const reconnectTest=process.env.FACEBOARD_GEMINI_RECONNECT_TEST;
  if(reconnectTest!==undefined&&reconnectTest!=='30s')throw Error('Invalid Gemini reconnect test mode');
  if(reconnectTest&&call)throw Error('Reconnect test requires Bidi transport');
  if(reconnectTest)console.info('gemini-display session-test-30s');
  // Explicit opt-in: recent completed text defaults to process memory only.
  // No cross-call memory is available for the experimental Interactions API.
  const rememberSetting=process.env.FACEBOARD_GEMINI_REMEMBER_CALLS;
  if(rememberSetting!==undefined&&!['0','1'].includes(rememberSetting))throw Error('Invalid Gemini call memory setting');
  const rememberCalls=rememberSetting==='1'&&!call;
  if(rememberSetting==='1'&&call)console.info('gemini-display call-memory-unsupported-transport');
  const persistentSetting=process.env.FACEBOARD_GEMINI_PERSIST_MEMORY;
  if(persistentSetting!==undefined&&!['0','1'].includes(persistentSetting))throw Error('Invalid persistent call memory setting');
  let callMemory;
  if(persistentSetting==='1'&&rememberCalls){
    try{const folder=path.join(os.homedir(),'.faceboard-gemini-memory');callMemory=createRecentCallMemory({store:createCallMemoryStore(folder),explicitStore:createCallMemoryStore(folder,{kind:'facts'}),archiveStore:createCallMemoryStore(folder,{kind:'archive'}),report:code=>console.info('gemini-display '+code)});}
    catch{console.info('gemini-display call-memory-storage-unavailable');}
  }
  const bargeSetting=process.env.FACEBOARD_GEMINI_BARGE_IN;
  if(bargeSetting!==undefined&&!['0','1'].includes(bargeSetting))throw Error('Invalid Gemini barge-in setting');
  const bargeIn=bargeSetting==='1'&&!call;
  if(bargeSetting==='1'&&call)console.info('gemini-display barge-in-unsupported-transport');
  await runProvider({key:apiKey,client,timer,rememberCalls,callMemory,bargeIn,connectionMs:reconnectTest?30000:undefined,signal:controller.signal,call,search,searchDisplay,groundedLookup,reportDisplay:code=>console.info('gemini-display '+code),reportUsage:usage=>console.info('gemini-usage '+JSON.stringify(usage)),reportApprovedGate:code=>console.info('gemini-dev-gate '+code),reportApprovedWire:code=>console.info('gemini-dev-wire '+code)});
}catch{
  console.error('Faceboard Gemini needs a private API key file and a working local display.');
  process.exitCode=1;
}

timer?.close();
await relay?.close().catch(()=>{});
await searchDisplay?.close().catch(()=>{});
