import test from 'node:test';
import assert from 'node:assert/strict';
import {createPublicGrounding,parseGroundedResult,groundedSearchQuery} from '../public-grounding.mjs';
const fixture=()=>({status:'completed',steps:[
 {type:'google_search_call',arguments:{queries:['fixture topic']}},
 {type:'google_search_result',result:[{search_suggestions:'<div><a href="https://www.google.com/search?q=fixture">Search</a></div>'}]},
 {type:'model_output',content:[{type:'text',text:'Public fixture answer',annotations:[{type:'url_citation',url:'https://example.org/article',start_index:0,end_index:20}]}]}
]});
test('one stateless isolated request only, verified widget and citations, no secret leakage to tool result',async()=>{
 const calls=[],shown=[];
 const lookup=createPublicGrounding({key:'FIXTURE_KEY',fetchImpl:async(url,options)=>{calls.push([url,options]);return new Response(JSON.stringify(fixture()),{status:200});},display:{show:async(...args)=>shown.push(args)}});
 assert.equal(groundedSearchQuery('京都の観光を検索して結果を教えて'),'京都の観光');
 for(const speech of ['川口の天気を検索して結果を教えてください。','川口の天気、調べてください','ちょっと川口の天気を教えて','川口の天気 ググって','川口の天気について調べて'])assert.equal(groundedSearchQuery(speech),'川口の天気',speech);
 for(const speech of ['私の住所を調べて','さっきの内容を検索して','トークンをググって','川口の天気を調べないで','ニュースを検索してから送って'])assert.equal(groundedSearchQuery(speech),null,speech);
 assert.equal(groundedSearchQuery('ブラウザでWikipediaを開いて'),null);
 assert.equal(groundedSearchQuery('パスワードを検索して'),null);
 assert.deepEqual(await lookup('京都の観光'),{ok:true,grounded:true,text:'Public fixture answer',sources:['example.org']});
 assert.equal(calls.length,1);const [url,o]=calls[0];assert.equal(url,'https://generativelanguage.googleapis.com/v1beta/interactions');assert.equal(o.redirect,'error');assert.equal(o.headers['x-goog-api-key'],'FIXTURE_KEY');
 assert.deepEqual(JSON.parse(o.body),{model:'gemini-3.8-flash',input:'京都の観光',tools:[{type:'google_search'}],store:false});
 assert.match(shown[0][0],/https:\/\/example.org\/article/);
 assert.doesNotMatch(JSON.stringify(shown),/FIXTURE_KEY/);
 await assert.rejects(lookup('私の住所'));assert.equal(calls.length,1);
});
test('no ungrounded, missing citations, unsafe widget, API failure or unbounded body masquerades as current answer',async()=>{
 for(const alter of [v=>v.steps.shift(),v=>v.steps[1].result[0].search_suggestions='<script>secret</script>',v=>v.steps[2].content[0].annotations=[],v=>v.status='failed',v=>v.steps[2].content[0].annotations[0].url='http://127.0.0.1/private']){
  const bad=fixture();alter(bad);assert.throws(()=>parseGroundedResult(bad));
 }
 for(const response of [new Response('SECRET',{status:429}),new Response('x'.repeat(600000),{status:200})]){
  const lookup=createPublicGrounding({key:'FIXTURE_KEY',fetchImpl:async()=>response,display:{show:()=>assert.fail('No display')}});
  await assert.rejects(lookup('ニュース'),/^Error: Public grounding unavailable$/);
 }
});
