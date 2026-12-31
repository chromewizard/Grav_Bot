'use strict';
const fs=require('node:fs'), path=require('node:path'), os=require('node:os'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{setTimeout:delay}=require('node:timers/promises');
const app=require('electron');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'grav-teams-concurrent-'));
fs.writeFileSync(path.join(root,'.test-only'),'');
const children=[];
function run(team,key,reopen=false) {
  const child=spawn(app,[path.join(__dirname,'test-instance.cjs'),'--team='+team],{stdio:'inherit',env:{
    ...process.env,GRAV_BOT_SMOKE_TEST:'1',GRAV_BOT_TEAMS_DIR:root,GRAV_TEST_ID:key,
    GRAV_TEST_REOPEN:reopen?'1':'',GRAV_BOT_DATA_DIR:'/dev/null',GRAV_BOT_WORKSPACE:'/dev/null'
  }});
  const done=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
  const out={child,done,key};
  children.push(out);return out;
}
async function ready(item) {
  const signal=path.join(root,item.key+'.json');
  for(let i=0;i<160;i++){
    if(fs.existsSync(signal))return JSON.parse(fs.readFileSync(signal));
    if(item.child.exitCode!=null||item.child.signalCode)throw Error(item.key+' exited early '+JSON.stringify(await item.done));
    await delay(120);
  }
  throw Error('Not ready '+item.key);
}
async function stop(item) {
  fs.writeFileSync(path.join(root,item.key+'.stop'),'');
  assert.equal((await item.done).code,0);
}
(async()=>{
 try {
   const both=[run('editorial','first'),run('engineering','second'),run('desktop','third'),run('local-lab','fourth')];
   const reports=await Promise.all(both.map(ready));
   console.log(reports);
   assert.equal(new Set(reports.map(r=>r.previewBase)).size,4);
   const duplicate=run('Editorial','duplicate');
   for(let i=0;i<70 && duplicate.child.exitCode===null;i++) await delay(100);
   assert.equal(duplicate.child.exitCode,0);
   assert.ok(!fs.existsSync(path.join(root,'duplicate.json')));
   assert.ok(both.every(i=>i.child.exitCode===null));
   await stop(both[0]);
   const back=run('editorial','back',true);
   const restored=await ready(back);assert.equal(restored.id,'editorial');
   await stop(both[3]);
   const localAgain=run('Local Lab','local-again',true);
   assert.equal((await ready(localAgain)).id,'local-lab');
   await Promise.all([back,both[1],both[2],localAgain].map(stop));
   console.log('PASS · Four simultaneous teams, distinct session roots & ports, duplicate lock, team settings, file previews and reopen. Zero model calls.');
 } finally {
   for(const {child} of children)if(child.exitCode===null&&!child.signalCode)child.kill();
   await Promise.all(children.map(c=>c.done));
   fs.rmSync(root,{recursive:true,force:true});
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
