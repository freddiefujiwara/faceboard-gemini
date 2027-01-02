#!/usr/bin/env node
// Human operator CLI. Never invoked by the voice capability.
import {mergeWorker} from '../merge-worker.mjs';
const [op,repository,n,head,base,...extra]=process.argv.slice(2);
const number=Number(n),w=mergeWorker();
try{
 if(extra.length||!n||String(number)!==n)throw Error();
 const target={repository,number};
 if(op==='preflight'&&head===undefined&&base===undefined)console.log(JSON.stringify(await w.preflight(target)));
 else if(op==='approve'&&head&&base)console.log(JSON.stringify(await w.approve(target,head,base)));
 else throw Error();
}catch{console.error('Operator merge request unavailable or failed; inspect current PR status.');process.exitCode=1;}
