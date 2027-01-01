// Browser capabilities use the reviewed Surface Setup URL opener and
// fixed tab focus helper. No shell command, file URL, credential, page extraction or
// arbitrary executable is supplied by Gemini.
import {accessSync,constants} from 'node:fs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {homedir} from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {randomUUID} from 'node:crypto';

const helper=()=>path.join(homedir(),'.local','bin','surface-web-open');
const execute=promisify(execFile);
export function browserAvailable(){
  try{accessSync(helper(),constants.X_OK);return true;}catch{return false;}
}
export function webURL(value){
  if(typeof value!=='string'||value.length>2048||!/^(?:http|https):\/\//i.test(value)||/[\s\x00-\x1f\x7f\\]/u.test(value))throw Error('Invalid web URL');
  const parsed=new URL(value);
  if(!['http:','https:'].includes(parsed.protocol)||!parsed.hostname||parsed.username||parsed.password)throw Error('Invalid web URL');
  return parsed.href;
}
export function isOpenRequest(text){
  if(typeof text!=='string'||!text)return false;
  // An input transcript is local session context, not search-result text.
  // Negative requests never authorize a navigation.
  if(/(?:開かないで|開かなくて|開いてほしくない|開いてはいけない|開くな|開く必要ない|開かず|表示しないで|アクセスしないで|アクセスしなくて|見せないで|(?:don't|do not|never)\s+(?:open|visit|show|navigate))/iu.test(text))return false;
  return /(?:開いて|開けて|開きたい|開きましょう|アクセスして|アクセスしたい|ブラウザで.{0,30}(?:見たい|見せて|見て|表示|開く)|(?:サイト|ページ|リンク|YouTube|ユーチューブ).{0,30}(?:見たい|見せて|表示して|立ち上げ)|\b(?:open|visit|navigate to|go to|show me the (?:page|website))\b)/iu.test(text);
}
export async function openURL(value,{execImpl=execute,signal}={}){
  const url=webURL(value);
  // An absolute, fixed executable and precisely one validated argument.
  // Do not echo stdout/stderr or URLs (which can contain private query data).
  try{await execImpl(helper(),[url],{timeout:60000,maxBuffer:65536,windowsHide:true,...(signal?{signal}:{})});}
  catch{throw Error('Browser could not confirm opening the page');}
  return {ok:true,opened:true};
}
// A tab switch is a reversible, device-local action. No arbitrary tab ID,
// address, command or user-supplied executable may reach the helper.
export function isFocusRequest(text,target){
  if(typeof text!=='string'||!text||!['home','external'].includes(target))return false;
  const value=text.normalize('NFKC').replace(/(?:face[\s・-]*board|フェ[イー]ス[\s・-]*ボー[ドト])/giu,'Faceboard').replace(/(?:Faceboard|検索結果(?:の)?(?:画面|タブ)?|ブラウザ(?:の)?(?:画面|タブ)?)から/giu,'');
  if(/(?:戻さない|戻らない|戻らなく|戻れない|戻れなく|切り替えない|切り替えなく|表示しない|見せない|移動しない|不要|(?:don't|do not|never)\s+(?:focus|switch|return|show))/iu.test(value))return false;
  const action=/(?:戻って|戻して|戻す|戻りたい|戻れますか|戻れませんか|戻りましょう|切り替えて|切り替えられますか|切り替えできますか|切り替える|切り替えたい|切替|見せて|表示して|前面|フォーカス|\b(?:focus|switch|return|show)\b)/iu;
  const home=/(?:Faceboard|フェイスボード|フェースボード|レシピ(?:の)?画面|元(?:の)?(?:画面|タブ)|最初の画面|ホーム(?:画面|タブ)|メイン画面)/iu;
  const external=/(?:検索(?:結果)?(?:の)?(?:画面|タブ|ページ)?|ブラウザ|外部(?:の)?(?:画面|タブ|ページ)|search|browser|external)/iu;
  if(!action.test(value))return false;
  // If a user names both destinations, use the clearly requested destination
  // only. For ambiguous requests let the user clarify instead of guessing.
  if(home.test(value)&&external.test(value))return false;
  return (target==='home'?home:external).test(value);
}
// Only the local home tab can use this low-risk recovery when Gemini has
// inferred a spoken intent but its separate transcript is missing or inaccurate.
export function blocksVoiceHomeFocus(text){
 if(typeof text!=='string')return false;
 const value=text.normalize('NFKC');
 return /(?:戻さない|戻らない|戻らなく|戻れない|戻れなく|切り替えない|切り替えなく|表示しない|見せない|移動しない|不要|やめて|キャンセル|(?:don't|do not|never)\s+(?:focus|switch|return|show))/iu.test(value)
  ||isFocusRequest(value,'external');
}
export async function focusBrowserTab(target,{execImpl=execute,signal}={}){
  if(!['home','external'].includes(target))throw Error('Invalid browser focus target');
  try{await execImpl(path.join(homedir(),'.local','bin','surface-web-focus'),[target],{timeout:5000,maxBuffer:65536,windowsHide:true,...(signal?{signal}:{})});}
  catch{throw Error('Browser could not confirm tab focus');}
  return {ok:true,focused:target};
}
const escape=text=>String(text).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function searchSuggestions(metadata){
  const html=metadata?.searchEntryPoint?.renderedContent;
  // Preserve the Google-provided widget exactly. Reject active document
  // features rather than changing its content. The local page also has a
  // restrictive CSP and script-free sandbox and is never persisted.
  if(typeof html!=='string'||!html||html.length>128*1024||
    /<\s*\/?\s*(?:script|iframe|frame|object|embed|form|meta|base|link|applet|video|audio)\b|\son[a-z]+\s*=|javascript\s*:|data\s*:\s*text\/html|@import/iu.test(html))return null;
  return html;
}
export function resultPage(transcript,suggestions){
  if(typeof transcript!=='string'||!transcript.trim()||transcript.length>16000||!searchSuggestions({searchEntryPoint:{renderedContent:suggestions}}))throw Error('Missing search results');
  return '<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Google 検索</title><style>body{font:18px system-ui,sans-serif;margin:2rem auto;padding:0 1rem;max-width:50rem;white-space:normal;color:#253b48;background:#fff} h1{font-size:1.25rem} p{white-space:pre-wrap;line-height:1.7}</style><h1>Google 検索</h1><p>'+escape(transcript)+'</p>'+suggestions+'</html>';
}
// A private, single-result, short-lived loopback page. Never store a result,
// search query or search entry point on disk or in logs. The next result
// replaces it; the page also expires after five minutes.
export function createSearchDisplay({open=openURL,ttlMs=300000}={}){
  let server,current,timer;
  async function start(){
    if(server)return;
    server=http.createServer((req,res)=>{
      const host='127.0.0.1:'+server.address().port;
      if(req.method!=='GET'||req.headers.host!==host||!current||req.url!==current.path){
        res.writeHead(404,{'Cache-Control':'no-store'});res.end('Not found');return;
      }
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
      res.end(current.html);
    });
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    server.unref();
  }
  return {
    async show(transcript,suggestions,signal){
      const html=resultPage(transcript,suggestions);
      await start();
      const route='/search/'+randomUUID();
      current={path:route,html};clearTimeout(timer);
      timer=setTimeout(()=>{current=undefined;},ttlMs);timer.unref();
      try{await open('http://127.0.0.1:'+server.address().port+route,{signal});}
      catch{current=undefined;throw Error('Search page could not be opened');}
    },
    async close(){clearTimeout(timer);current=undefined;if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));server=undefined;}}
  };
}
