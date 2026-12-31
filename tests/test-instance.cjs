// Entry point used by the offline concurrency test only.
const {app,ipcMain}=require('electron');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const root=process.env.GRAV_BOT_TEAMS_DIR;
assert.ok(root&&fs.existsSync(path.join(root,'.test-only')));
app.disableHardwareAcceleration();
const handlers=new Map(), orig=ipcMain.handle.bind(ipcMain);
ipcMain.handle=(name,fn)=>{handlers.set(name,fn);orig(name,fn)};
const timer=setTimeout(()=>app.exit(5),40000);
const signal=path.join(root,process.env.GRAV_TEST_ID);
app.on('web-contents-created',(_,wc)=>{
  wc.once('did-finish-load',async()=>{
    try {
      const call=(name,data)=>handlers.get('gb:'+name)(null,data);
      const {team,appState,previewBase,workspaceDir}=await call('get-initial-state');
      const here=path.join(root,team.id);
      assert.equal(app.getPath('userData'),path.join(here,'electron'));
      assert.equal(app.getPath('sessionData'),app.getPath('userData'));
      assert.equal(workspaceDir,path.join(here,'workspace'));
      fs.writeFileSync(path.join(workspaceDir,'same#name.txt'),team.id);
      const item=await call('read-workspace-file','same#name.txt');
      const answer=await fetch(item.url);
      assert.equal(await answer.text(),team.id);
      assert.equal(item.url,previewBase+'same%23name.txt');
      assert.equal((await fetch(previewBase+'../health')).status,200);
      const existing=await call('get-initial-state');
      const marker=existing.appState.roster.find(b=>b.name.startsWith('Marker '));
      if (process.env.GRAV_TEST_REOPEN) {
        assert.equal(marker.name,'Marker '+team.id);
        assert.equal(existing.appSettings.uiState.profile,team.id);
      } else {
        assert.ok(!marker);
        const change=await call('create-bot',{name:'Marker '+team.id});
        assert.ok(change.ok);
        await call('update-settings',{uiState:{profile:team.id}});
      }
      if(team.id === 'local-lab') {
        assert.ok(appState.roster.every(b=>b.model==='llama3.1:8b-instruct-q4_K_M'&&b.platform==='compatible'));
        assert.deepEqual((await call('get-provider-catalog')).map(o=>o.id),['compatible']);
      }
      let title;
      for(let i=0;i<35;i++){
        title=wc.getTitle();
        if(title==='Grav Bot · '+team.name)break;
        await delay(80);
      }
      assert.equal(title,'Grav Bot · '+team.name);
      assert.ok(Object.values(appState.transcripts).every(rows=>rows.length===0));
      fs.writeFileSync(signal+'.json',JSON.stringify({id:team.id,title,previewBase,seats:appState.roster.length}));
      while (!fs.existsSync(signal+'.stop')) await delay(125);
      clearTimeout(timer);app.exit(0);
    } catch(e){ console.error(e);app.exit(1); }
  });
});
require('../main.js');
