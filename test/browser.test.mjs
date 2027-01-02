import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {homedir,tmpdir} from 'node:os';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {webURL,isOpenRequest,openURL,isFocusRequest,focusBrowserTab,searchSuggestions,resultPage,createSearchDisplay} from '../browser.mjs';
const widget='<style>.q{color:#111}</style><div class="q"><a href="https://www.google.com/search?q=weather">天気</a></div>';
test('fixed browser opener: one normalized URL, no shell or alternate scheme',async()=>{
  const inputs=[];
  const execImpl=async(...args)=>inputs.push(args);
  assert.equal(webURL('https://example.com'),'https://example.com/');
  assert.deepEqual(await openURL('http://127.0.0.1:2525/',{execImpl}),{ok:true,opened:true});
  assert.deepEqual(inputs[0][0],path.join(homedir(),'.local','bin','surface-web-open'));
  assert.deepEqual(inputs[0][1],['http://127.0.0.1:2525/']);
  assert.equal(inputs[0][2].shell,undefined);
  for(const value of [null,'','file:///etc/passwd','javascript:alert(1)','https://alice:secret@example.com','https://example.com\nother','https://example.com a','https://example.com\\evil','https://','http://example.com/'+ 'a'.repeat(2048)]){
    await assert.rejects(openURL(value,{execImpl}));}
  assert.equal(inputs.length,1);
  await assert.rejects(openURL('https://example.com',{execImpl:async()=>{throw Error('secret stdout');}}),/Browser could not confirm/);
});
test('the input voice transcript, not a search result, authorizes one navigation',()=>{
  for(const text of ['YouTubeを開いてください','ブラウザでニュースを見せて','Googleにアクセスして','open the page','visit example.com'])assert.ok(isOpenRequest(text),text);
  for(const text of [null,'今日の天気は','検索してください','YouTubeの話','開かないでください','ブラウザで開いてほしくない','do not open Google'])assert.equal(isOpenRequest(text),false,text);
});
test('Google suggestion markup remains intact; active features and invalid data are rejected',()=>{
  assert.equal(searchSuggestions({searchEntryPoint:{renderedContent:widget}}),widget);
  assert.equal(searchSuggestions(null),null);
  for(const html of ['','<script>evil()</script>','<img onerror = "x">','<base href="https://evil">','<meta http-equiv="refresh">','<a href="javascript:evil()">','<style>@import "https://evil"</style>'])assert.equal(searchSuggestions({searchEntryPoint:{renderedContent:html}}),null);
  const page=resultPage('答え <script> &',widget);
  assert.ok(page.includes(widget));assert.ok(page.includes('答え &lt;script&gt; &amp;'));
  assert.throws(()=>resultPage('',widget));assert.throws(()=>resultPage('answer','<script>x</script>'));
});
test('short-lived browser page uses an actual private loopback HTTP endpoint, no external requests',async t=>{
  // Keep real HTTP/expiry assertions without racing the overloaded CI runner.
  let url;const display=createSearchDisplay({open:async value=>{url=value;},ttlMs:3000});t.after(()=>display.close());
  await display.show('東京は晴れです。',widget);
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/search\/[a-f0-9-]+$/);
  const first=url,response=await fetch(first);
  assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
  assert.match(response.headers.get('content-security-policy'),/sandbox allow-popups/);
  assert.ok((await response.text()).includes(widget));
  assert.equal((await fetch(new URL('/search/wrong',first))).status,404);
  await display.show('二つ目',widget);
  assert.notEqual(url,first);assert.equal((await fetch(first)).status,404);
  assert.equal((await fetch(url)).status,200);
  await delay(3100);assert.equal((await fetch(url)).status,404);
});

test('actual execFile launches only the installed helper, without interpreting shell characters',async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'faceboard-gemini-open-'));
  const previous=process.env.HOME;process.env.HOME=home;
  t.after(async()=>{if(previous===undefined)delete process.env.HOME;else process.env.HOME=previous;await rm(home,{recursive:true,force:true});});
  const dir=path.join(home,'.local','bin');
  await mkdir(dir,{recursive:true});
  const helper=path.join(dir,'surface-web-open'),record=path.join(home,'argv.json');
  await writeFile(helper,'#!/usr/bin/env node\nimport fs from "node:fs";fs.writeFileSync('+JSON.stringify(record)+',JSON.stringify(process.argv.slice(2)));\n',{mode:0o700});
  const value='https://example.com/?a=one&b=two;echo%20NO';
  await openURL(value);
  assert.deepEqual(JSON.parse(await readFile(record,'utf8')),[value]);
  await assert.rejects(openURL('file:///etc/passwd'));
  assert.deepEqual(JSON.parse(await readFile(record,'utf8')),[value]);
});

test('browser focus uses only the reviewed helper and exact local target',async()=>{
  const seen=[];
  const execImpl=async(...args)=>seen.push(args);
  assert.deepEqual(await focusBrowserTab('home',{execImpl}),{ok:true,focused:'home'});
  assert.deepEqual(await focusBrowserTab('external',{execImpl}),{ok:true,focused:'external'});
  assert.deepEqual(seen.map(x=>x.slice(0,2)),[
    [path.join(homedir(),'.local','bin','surface-web-focus'),['home']],
    [path.join(homedir(),'.local','bin','surface-web-focus'),['external']]
  ]);
  for(const target of [null,'','home;whoami','https://example.com','HOME'])await assert.rejects(focusBrowserTab(target,{execImpl}),/Invalid browser focus target/);
  assert.equal(seen.length,2);
  await assert.rejects(focusBrowserTab('home',{execImpl:async()=>{throw Error('sensitive');}}),/Browser could not confirm tab focus/);
});
test('tab focus requires explicit destination and rejects negative or ambiguous speech',()=>{
  for(const text of ['Faceboardに戻ってください','フェイスボードを前面に','検索結果からFaceboardに戻って','元の画面に切り替えて','Face board に戻れますか','フェイス ボードに戻ってください','フェースボードに戻してください','元のタブに戻って','ホーム画面に戻りましょう']){
    assert.equal(isFocusRequest(text,'home'),true,text);
    assert.equal(isFocusRequest(text,'external'),false,text);
  }
  for(const text of ['検索結果のタブに戻して','Faceboardからブラウザの画面に切り替えて','ブラウザを前面にして']){
    assert.equal(isFocusRequest(text,'external'),true,text);
    assert.equal(isFocusRequest(text,'home'),false,text);
  }
  for(const text of [null,'','今日は？','Faceboardに戻さないで','ブラウザに切り替えないで','そのタブに戻って','Faceboardとブラウザの画面を見せて','検索結果を表示しないで','フェイス ボードに戻らないで','Faceboardに戻れない','Face boardと検索結果に切り替えて']){
    assert.equal(isFocusRequest(text,'home'),false,text);
    assert.equal(isFocusRequest(text,'external'),false,text);
  }
  assert.equal(isFocusRequest('Faceboardに戻って','unknown'),false);
});
test('actual execFile invokes the installed focus helper without a shell',async t=>{
 const home=await mkdtemp(path.join(tmpdir(),'faceboard-gemini-focus-'));
 const previous=process.env.HOME;process.env.HOME=home;
 t.after(async()=>{if(previous===undefined)delete process.env.HOME;else process.env.HOME=previous;await rm(home,{recursive:true,force:true});});
 const dir=path.join(home,'.local','bin');await mkdir(dir,{recursive:true});
 const helper=path.join(dir,'surface-web-focus'),record=path.join(home,'argv.json');
 await writeFile(helper,'#!/usr/bin/env node\nimport fs from "node:fs";fs.writeFileSync('+JSON.stringify(record)+',JSON.stringify(process.argv.slice(2)));\n',{mode:0o700});
 await focusBrowserTab('home');assert.deepEqual(JSON.parse(await readFile(record,'utf8')),['home']);
 await focusBrowserTab('external');assert.deepEqual(JSON.parse(await readFile(record,'utf8')),['external']);
});

test('fixed public search URL from exact public user command, never private data or model URL',async()=>{
 const {publicSearchQuery,publicSearchURL}=await import('../browser.mjs');
 for(const [speech,topic] of [['京都の観光を検索して','京都の観光'],['ブラウザでWikipediaを開いて','Wikipedia'],['ニュースをブラウザで開いてください','ニュース'],['Googleで気象情報を検索して','気象情報']]){
  assert.equal(publicSearchQuery(speech),topic);
  const u=new URL(publicSearchURL(topic));assert.equal(u.origin,'https://www.google.com');assert.equal(u.pathname,'/search');assert.deepEqual([...u.searchParams],[['q',topic]]);
 }
 for(const speech of ['検索して','私の住所を検索して','パスワードを検索して','secretを検索して','abc@example.orgを検索して','090-1111-2222を検索して','https://example.orgをブラウザで開いて','ブラウザでカレンダーを開いて','京都を検索しないで','例えばニュースを検索して','ブラウザでFaceboardを開いて','ニュースを検索してから送って'])assert.equal(publicSearchQuery(speech),null,speech);
});
