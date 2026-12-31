'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const teams=require('../teams');
const seed=require('../seed/grav_bot_characters.json');
function profiles(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'grav-teams-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const app={setPath(){}, setName(){}};
  return {root, get:(id,template)=>teams.currentTeam(app,['--team='+id],{GRAV_BOT_TEAMS_DIR:root, GRAV_BOT_TEAM_TEMPLATE:template})};
}
test('profile names form a single canonical safe slug',()=>{
  assert.equal(teams.slug('A  Few   Words-123'),'a-few-words-123');
  for(const n of ['../escape','/root','-bad','CON:','', 'b/b','a\\b','a\n','...','a'.repeat(33),'$(x)',null]) assert.throws(()=>teams.slug(n));
});
test('first template persists and an alias never creates a second profile',t=>{
  const {get}=profiles(t);
  const a=get('Client  One','engineering');
  assert.equal(a.prepare(),'engineering');
  const b=get('client-one','editorial');
  assert.equal(b.prepare(),'engineering');
  assert.equal(a.dir,b.dir);
  assert.deepEqual(a.list().map(r=>r.id),['studio','editorial','engineering','desktop','local-lab','client-one']);
});
test('reject linked profiles and settings paths',t=>{
  const {get,root}=profiles(t);
  const a=get('editorial');
  a.prepare();
  const linkType=process.platform==='win32'?'junction':undefined;
  fs.symlinkSync(a.dir,path.join(root,'other'),linkType);
  assert.throws(()=>get('other'));
  const b=get('desktop');
  fs.symlinkSync(path.join(a.dir,'workspace'),path.join(b.dir,'workspace'),linkType);
  assert.throws(()=>b.prepare());
});
test('teams have the right roles, groups and blank transcripts',()=>{
  for (const [template,count] of Object.entries({studio:21,desktop:5,editorial:7,engineering:7,blank:1})) {
    const state=teams.seedTeam(structuredClone(seed),template);
    assert.equal(state.roster.length,count);
    assert.equal(state.roster.filter(r=>r.isPrimary).length,1);
    assert.equal(state.roster.filter(r=>r.name==='Recursive Learning Audit Bot').length, ['blank','studio'].includes(template)?0:1);
    for(const r of state.roster){
      assert.deepEqual(state.transcripts[r.id],[]);
      if(r.isGroup) assert.ok(r.memberIds.every(id=>state.roster.some(b=>!b.isGroup && b.id===id)));
    }
  }
});

test('PM assigns the dedicated maker and checker for each kind of team',()=>{
  const {planTask}=require('../planner');
  const catalog=[{id:'agy',available:true,models:[{id:'test',tier:1,efforts:['low','medium','high']}]}];
  for (const [template,content,expected] of [
    ['desktop','Organize files on my desktop and check the plan.', ['Grav Bot','Hot Librarian','Checker']],
    ['editorial','Write a LinkedIn article and fact check it.', ['Grav Bot','Author','Verifier']],
    ['engineering','Implement code and test it.', ['Grav Bot','Builder','QA Lightning Mode']],
    ['desktop','Use Recursive Learning Audit Bot to audit the desktop plan.', ['Grav Bot','Hot Librarian','Recursive Learning Audit Bot']]
  ]) {
    const state=teams.seedTeam(structuredClone(seed),template);
    const result=planTask({agentId:state.primaryBotId,content,bots:state.roster,catalog});
    assert.deepEqual(result.assignments.map(a=>a.name),expected);
  }
});

test('the first-run Local Lab example assigns the auditor and directs room requests to it', () => {
  const { planTask, selectResponder } = require('../planner');
  const { getCatalog, LOCAL_MODEL } = require('../providers');
  const state = teams.seedTeam(structuredClone(seed), 'desktop');
  for (const seat of state.roster) {
    Object.assign(seat, {platform:'compatible', model:LOCAL_MODEL, effort:'default'});
  }
  const content = 'Use Recursive Learning Audit Bot to audit the desktop plan.';
  const proposal = planTask({
    agentId: state.primaryBotId, content, bots: state.roster,
    catalog: getCatalog({localLab:true})
  });
  assert.equal(proposal.ok, true);
  assert.equal(proposal.estimatedCost, 0);
  assert.deepEqual(proposal.assignments.map(a => a.name),
    ['Grav Bot', 'Hot Librarian', 'Recursive Learning Audit Bot']);
  const room = state.roster.find(s => s.name === 'Desktop Room');
  const members = room.memberIds.map(id => state.roster.find(s => s.id === id));
  assert.equal(selectResponder(members, content).name, 'Recursive Learning Audit Bot');
});
