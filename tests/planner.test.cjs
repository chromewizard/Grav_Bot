'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { planTask, estimateCost, pmSkill, selectResponder } = require('../planner');
const { primaryBotId, roster } = require('../seed/grav_bot_characters.json');

const catalog = ['agy', 'claude', 'codex'].map(id => ({
  id, available: true,
  models: [1, 2, 3].map(tier => ({ id: id + tier, tier, efforts: ['low', 'medium', 'high'] }))
}));
catalog.push({ id: 'compatible', available: true,
  models: ['local-first', 'local-other'].map(id => ({ id, tier: 2, efforts: ['default'] })) });
function plan(content, overrides = {}) {
  return planTask({ agentId: primaryBotId, bots: roster, content, catalog, ...overrides });
}

test('a small job uses a single economical seat without mutating settings', () => {
  const bots = structuredClone(roster);
  Object.assign(bots[0], { model: 'agy3', effort: 'high', platform: 'agy' });
  const before = structuredClone(bots);
  const result = plan('Fix a typo in this subject line.', { bots });
  assert.equal(result.ok, true);
  assert.equal(result.assignments.length, 1);
  assert.equal(result.assignments[0].model, 'agy1');
  assert.equal(result.assignments[0].effort, 'low');
  assert.deepEqual(before, bots);
  assert.match(result.summary, /illustrative/);
  assert.match(pmSkill, /human sign-off/);
});

test('PM selects the artist and visual QA, and budgets Relay separately on request', () => {
  const bots = structuredClone(roster);
  bots.find(b => b.name === 'Fleek').platform = 'claude';
  bots.find(b => b.name === 'QA Design Elegance').platform = 'codex';
  const brief = 'Design a landscape with a duck. Review it for cropping and hand off to Relay.';
  const { assignments, estimatedCost } = plan(brief, { bots });
  assert.deepEqual(assignments.map(a => a.role), ['PM', 'Specialist', 'QA', 'Relay']);
  assert.deepEqual(assignments.map(a => a.platform), ['agy', 'claude', 'codex', 'agy']);
  assert.equal(assignments[1].name, 'Fleek');
  assert.equal(assignments[2].name, 'QA Design Elegance');
  assert.equal(new Set(assignments.map(a => a.agentId)).size, 4);
  assert.equal(estimatedCost, Number(assignments.reduce((s, a) => s + a.estimatedCost, 0).toFixed(6)));
  assert.ok(assignments.every(a => catalog.find(p => p.id === a.platform).models
    .some(m => m.id === a.model && m.efforts.includes(a.effort))));
});

test('bounded noncritical work can fit a smaller budget without dropping QA', () => {
  const brief = 'Review this design for contrast.';
  const baseline = plan(brief);
  const revised = plan(brief, { budget: (baseline.estimatedCost - 0.000001).toFixed(6) });
  assert.equal(revised.ok, true);
  assert.ok(revised.estimatedCost < baseline.estimatedCost);
  assert.match(revised.summary, /Lower-cost/);
  assert.deepEqual(revised.assignments.map(a => a.role), baseline.assignments.map(a => a.role));
  const zero = plan(brief, { budget: '0' });
  assert.equal(zero.withinBudget, false);
  assert.equal(zero.ok, false);
  assert.equal(zero.estimatedCost, revised.estimatedCost);
});

test('release work retains independent high-effort QA even when over budget', () => {
  const brief = 'Deploy this authentication API to production.';
  const full = plan(brief);
  const limit = full.estimatedCost.toFixed(6);
  assert.equal(plan(brief, { budget: limit }).ok, true);
  const blocked = plan(brief, { budget: '.001' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.withinBudget, false);
  assert.deepEqual(blocked.assignments, full.assignments);
  assert.equal(full.assignments.at(-1).name, 'QA Lightning Mode');
  assert.equal(full.assignments.at(-1).effort, 'high');
  assert.match(full.summary, /human sign-off/i);
  const missing = plan(brief, { bots: [roster[0]] });
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /independent reviewer/);
});

test('room membership and the actual responder constrain suggestions', () => {
  const room = roster.find(b => b.name === 'Design Studio Room');
  const result = plan('Fleek, review the logo.', { agentId: room.id });
  assert.equal(result.ok, true);
  assert.equal(result.assignments[0].name, 'Fleek');
  assert.ok(result.assignments.every(a => room.memberIds.includes(a.agentId)));
});

test('QA names require a full match when their first word is shared', () => {
  const team = ['Lead', 'QA Lightning Mode', 'QA Design Elegance', 'UX Flex', 'QA Design', 'Dev (A+B)']
    .map((name, i) => ({ id: String(i), name }));
  const room = { id: 'room', isGroup: true, memberIds: team.map(bot => bot.id) };
  const brief = 'Ask @QA   design ELEGANCE about this draft.';
  assert.equal(selectResponder(team, brief), team[2]);
  assert.equal(plan(brief, { agentId: room.id, bots: [...team, room] }).assignments[0].agentId, team[2].id);
  assert.equal(selectResponder(team, 'QA, please help.'), team[0]);
  assert.equal(selectResponder(team, 'Flux has a problem.'), team[0]);
  assert.equal(selectResponder(team, 'UX, can you help?'), team[3]);
  assert.equal(selectResponder(team, 'Dev (A+B), please help.'), team[5]);
  assert.equal(selectResponder([], 'Anyone?'), undefined);
});

test('an article about engineering stays a writing task', () => {
  const result = plan('Author a LinkedIn article about designing an API.');
  assert.match(result.assignments[1].reason, /writing/);
  assert.doesNotMatch(result.summary, /High risk/);
});

test('the selected seat stays on its configured platform, including API default effort', () => {
  const bots = [{ id: 'a', name: 'Writer', model: 'local-other', platform: 'compatible' }];
  const a = plan('Polish a sentence', { bots, agentId: 'a' }).assignments[0];
  assert.equal(a.model, 'local-other');
  assert.equal(a.effort, 'default');
  const unavailable = plan('Polish a sentence', { bots, agentId: 'a', catalog: catalog.slice(0, 3) });
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.assignments.length, 0);
});

test('empty briefs, unknown seats and malformed budgets are rejected', () => {
  assert.equal(plan('  ').ok, false);
  assert.equal(plan('hello', { agentId: 'missing' }).ok, false);
  for (const budget of ['-0.1', 'NaN', '$4', '2e4', '0.0000001', 'Infinity', '1,23']) {
    assert.equal(plan('hello', { budget }).ok, false);
  }
});

test('illustrative rates use each turn’s model and handle historical entries', () => {
  const turn = { platform: 'agy', inputTokens: 1000, outputTokens: 400, catalog };
  assert.equal(estimateCost({ ...turn, model: 'agy1' }), 0.0009);
  assert.equal(estimateCost({ ...turn, model: 'agy3' }), 0.013);
  assert.equal(estimateCost({ ...turn, model: 'retired', effort: 'high' }), 0.00325);
  assert.equal(estimateCost({ ...turn, inputTokens: Infinity, outputTokens: -10 }), 0);
});
