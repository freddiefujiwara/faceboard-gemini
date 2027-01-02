// A separate, stateless public lookup. Never receives Live history, raw tool
// output, account data or a model-selected query/endpoint/key.
import {publicSearchQuery,searchSuggestions} from './browser.mjs';
const endpoint='https://generativelanguage.googleapis.com/v1beta/interactions';
const model='gemini-3.8-flash';
function safeText(value,max){
 if(typeof value!=='string'||!value.trim()||value.length>max||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(value))throw Error('Invalid grounded response');
 return value;
}
export function groundedSearchQuery(text){
 if(typeof text!=='string'||/(?:開いて|開く)/u.test(text)||!/(?:検索|調べ|ググ|天気|気温|ニュース|交通情報)/iu.test(text))return null;
 return publicSearchQuery(text);
}
export function parseGroundedResult(value){
 if(value?.status!=='completed'||!Array.isArray(value.steps)||value.steps.length>64)throw Error('Grounding unavailable');
 const searchCall=value.steps.some(s=>s?.type==='google_search_call'&&Array.isArray(s.arguments?.queries)&&s.arguments.queries.some(q=>typeof q==='string'&&q.trim()));
 const searchResults=value.steps.filter(s=>s?.type==='google_search_result').flatMap(s=>Array.isArray(s.result)?s.result:[]);
 const suggestions=searchResults.map(r=>searchSuggestions({searchEntryPoint:{renderedContent:r?.search_suggestions}})).find(Boolean);
 const output=value.steps.filter(s=>s?.type==='model_output').at(-1);
 if(!searchCall||!suggestions||!output||!Array.isArray(output.content))throw Error('Grounding unavailable');
 const textParts=[],citations=[];
 for(const block of output.content){
  if(block?.type!=='text')continue;
  const t=safeText(block.text,4000);textParts.push(t);
  for(const c of Array.isArray(block.annotations)?block.annotations:[]){
   if(c?.type!=='url_citation'||typeof c.url!=='string'||c.url.length>2048||!Number.isSafeInteger(c.start_index)||!Number.isSafeInteger(c.end_index)||c.start_index<0||c.end_index<=c.start_index||c.end_index>t.length)continue;
   let u;try{u=new URL(c.url);}catch{continue;}
   if(u.protocol!=='https:'||u.username||u.password||u.port||!u.hostname.includes('.')||/(?:^|\.)(?:localhost|local|internal|test|invalid)$|^[0-9.]+$/u.test(u.hostname))continue;
   if(citations.length<8&&!citations.some(row=>row.url===u.href))citations.push({host:u.hostname,url:u.href});
  }
 }
 const text=safeText(textParts.join('\n'),5000);
 if(!citations.length)throw Error('Grounding unavailable');
 return {text,citations,suggestions};
}
async function boundedJSON(response,maxBytes=512*1024){
 if(!response.body||!response.ok)throw Error('Grounding unavailable');
 const reader=response.body.getReader(),chunks=[];let size=0;
 try{
  for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>maxBytes)throw Error('Grounding response too large');chunks.push(Buffer.from(value));}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export function createPublicGrounding({key,fetchImpl=fetch,display,timeoutMs=20000}){
 if(typeof key!=='string'||!key||key.length>256||!/^[A-Za-z0-9_-]+$/u.test(key)||!display?.show)throw Error('Grounding unavailable');
 return async function lookup(topic,{signal}={}){
  if(typeof topic!=='string'||publicSearchQuery(topic+'を検索して')!==topic)throw Error('Public search topic required');
  const timeout=AbortSignal.timeout(timeoutMs),requestSignal=signal?AbortSignal.any([signal,timeout]):timeout;
  try{
   const response=await fetchImpl(endpoint,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json','x-goog-api-key':key,'Api-Revision':'2026-05-20'},body:JSON.stringify({model,input:topic,tools:[{type:'google_search'}],store:false}),signal:requestSignal});
   const result=parseGroundedResult(await boundedJSON(response));
   if(requestSignal.aborted)throw Error('Grounding unavailable');
   // Preserve Google's validated search-suggestion widget for display and
   // show citation URLs as escaped text. Only bounded factual output and
   // source hostnames return to the voice model, not raw HTML or API data.
   await display.show(result.text+'\n\n出典:\n'+result.citations.map(c=>c.url).join('\n'),result.suggestions,requestSignal);
   return {ok:true,grounded:true,text:result.text,sources:[...new Set(result.citations.map(c=>c.host))]};
  }catch{throw Error('Public grounding unavailable');}
 };
}
