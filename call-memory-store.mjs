// Optional owner-only recent text. No audio, credentials, tool records or logs.
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';

const privateDirectory=(directory)=>{
 const stat=fs.lstatSync(directory);
 if(!stat.isDirectory()||stat.uid!==process.getuid()||(stat.mode&0o777)!==0o700)throw Error('Unsafe memory directory');
};
const privateFile=stat=>stat.isFile()&&stat.uid===process.getuid()&&(stat.mode&0o777)===0o600&&stat.nlink===1;
export function createCallMemoryStore(directory,{kind='recent'}={}){
 if(!['recent','facts','archive'].includes(kind))throw Error('Invalid memory kind');
 const file=path.join(directory,kind+'.json'),limit=kind==='facts'?20:kind==='archive'?80:40;
 const MAX_BYTES=kind==='recent'?200000:kind==='archive'?75000:40000;
 const tempPrefix='.'+kind+'-';
 try{fs.mkdirSync(directory,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
 privateDirectory(directory);
 function existing(){
  privateDirectory(directory);
  try{
   const stat=fs.lstatSync(file);
   if(!privateFile(stat))throw Error('Unsafe memory file');
   return true;
  }catch(error){if(error.code==='ENOENT')return false;throw error;}
 }
 function syncDirectory(){
  const fd=fs.openSync(directory,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);
  try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 }
 function purgeTemps(){
  privateDirectory(directory);
  for(const name of fs.readdirSync(directory)){
   if(!name.startsWith(tempPrefix)||!(/^[a-f0-9]{24}$/.test(name.slice(tempPrefix.length))))continue;
   const orphan=path.join(directory,name);
   if(privateFile(fs.lstatSync(orphan)))fs.unlinkSync(orphan);
  }
 }
 // Single provider per device; discard remnants from interrupted atomic writes.
 purgeTemps();
 function clear(){if(existing())fs.unlinkSync(file);purgeTemps();syncDirectory();}
 function load(){
  if(!existing())return [];
  let fd;
  try{
   fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
   const stat=fs.fstatSync(fd);
   if(!privateFile(stat)||stat.size>MAX_BYTES)throw Error('Invalid memory file');
   const bytes=Buffer.alloc(MAX_BYTES+1),length=fs.readSync(fd,bytes,0,bytes.length,0);
   if(length>MAX_BYTES)throw Error('Invalid memory size');
   const value=JSON.parse(bytes.subarray(0,length).toString('utf8'));
   if(value?.version!==1||!Array.isArray(value.entries)||value.entries.length>limit||
      value.entries.some(e=>!Number.isSafeInteger(e?.at)||typeof e.turn?.user!=='string'||typeof e.turn?.assistant!=='string'))throw Error('Invalid memory data');
   return value.entries;
  }catch{clear();return [];}
  finally{if(fd!==undefined)fs.closeSync(fd);}
 }
 function save(entries){
  if(!entries.length){clear();return;}
  existing();
  const text=JSON.stringify({version:1,entries});
  if(Buffer.byteLength(text)>MAX_BYTES)throw Error('Oversized memory');
  const temp=path.join(directory,tempPrefix+randomBytes(12).toString('hex'));
  let fd;
  try{
   fd=fs.openSync(temp,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);
   fs.writeFileSync(fd,text,{encoding:'utf8'});fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
   existing();fs.renameSync(temp,file);
   syncDirectory();
  }finally{
   if(fd!==undefined)fs.closeSync(fd);
   try{fs.unlinkSync(temp);}catch(error){if(error.code!=='ENOENT')throw error;}
  }
 }
 return {load,save,clear};
}
