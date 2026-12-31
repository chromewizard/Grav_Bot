'use strict';

// Scenario rates in USD per million input/output tokens. These reference points
// are deliberately independent of provider price lists and subscription terms.
const RATES = { 1: [0.30, 1.50], 2: [1.25, 5], 3: [5, 20] };
const EFFORT = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

function estimateCost({ platform, model, effort, inputTokens, outputTokens, catalog = [] }) {
  const entry = catalog.find(p => p.id === platform)?.models.find(m => m.id === model);
  if (entry?.localOnly) return 0;
  // Keep legacy turns legible when their model has left the catalog.
  const [input, output] = RATES[entry?.tier] || RATES[EFFORT.indexOf(effort) > 2 ? 2 : 1];
  const count = n => Number.isFinite(n) && n > 0 ? Math.ceil(n) : 0;
  return Math.ceil(count(inputTokens) * input + count(outputTokens) * output) / 1e6;
}

const pmSkill = `Before assigning work, name the deliverable, constraints, acceptance test and stop condition.
Use the selected platforms and give each specialist a distinct job. For a routine edit, do it once.
Reserve deeper reasoning for dependencies, ambiguity or costly failures. Check model and tool support
before promising an artifact. Respect a supplied team plan. Keep estimates separate from actual billing.
If the estimate exceeds the user's limit or required capabilities are missing, stop and explain.
For a release or sensitive change require an independent check of the specific risk and human sign-off.
Only pass an approved result to Relay. Never claim a handoff ran without evidence. Avoid repeat reviews,
automatic escalation and unapproved extra work. Report what passed, what failed and what remains.`;

// Prefer the deliverable over the topic ("write an article about API design").
// Risk and review are separate decisions.
const WRITING = /\b(writer|editor|copywriter|documentation|author)\b/i;
const LANES = [
  [/\b(article|blog|readme|newsletter|linkedin|rewrite|copywriting)\b/i, WRITING, 'writing'],
  [/\b(desktop|file inventory|sort files|organize files|filing plan|numbered aliases)\b/i, /\b(file organizer|librarian)\b/i, 'filing plan'],
  [/\b(ux|ui|onboarding|wireframes?|layout|landing page|screens?)\b/i, /\b(ux|ui|product design|wireframes?)\b/i, 'interface design'],
  [/\b(code|bug|api|migrat\w*|database|deploy\w*|architecture|auth|authenticat\w*|authori[sz]\w*|refactor|backend|implementation)\b/i, /\b(engineer|developer|architect|programmer|coder)\b/i, 'engineering'],
  [/\b(logo|poster|images?|artwork|illustrat\w*|landscape|animation|motion|graphic|design)\b/i, /\b(artist|graphic|illustrator|artwork|designer)\b/i, 'visual design'],
  [/\b(research|analy[sz]\w*|competitor\w*|market|pricing|data|benchmarks?)\b/i, /\b(analyst|research\w*|r&d|scientist)\b/i, 'research'],
  [/\b(post|copy|document\w*|caption)\b/i, WRITING, 'writing'],
  [/\b(build|tests?)\b/i, /\b(engineer|developer|architect|programmer|coder)\b/i, 'engineering']
];
const RISK = /\b(production|release|deploy\w*|launch|publish\w*|migrat\w*|delet\w*|trash\w*|eras(?:e|ing)\w*|overwrit\w*|overwrote|sensitive|security|auth|authenticat\w*|authori[sz]\w*|password\w*|privacy|personal data|payments?|billing|legal|medical|financial|compliance)\b/i;
const COMPLEX = /\b(architect\w*|multi[- ]?step|integrat\w*|end[- ]to[- ]end|complex|refactor\w*|in[- ]depth|audit|root cause|trade[- ]?offs?)\b/i;
const REVIEW = /\b(review\w*|qa|test\w*|verify|check|second opinion|validate|audit)\b/i;
const REVIEWERS = /\b(qa|quality assurance|reviewer|tester|auditor|compliance|approver|verifier|fact[- ]?checker)\b/i;
const RELAY = /\b(relay|hand[- ]?off)\b/i;

function chooseModel(provider, bot, level, economy) {
  // Prefer an exact effort, then the closest higher one. Stay with the
  // user's model on equal cost, including the default-effort API case.
  const target = level + 1; // 1 maps to low, 2 to medium and 3 to high
  const options = provider.models.flatMap(model => model.efforts.map(effort => {
    const delta = effort === 'default' ? 0 : EFFORT.indexOf(effort) - target;
    const shortfall = economy ? 0 : Math.max(0, level - model.tier);
    const rank = Math.abs(delta) * 20 + (delta < 0 ? 10 : 0) + shortfall * 4 + model.tier;
    return { model: model.id, effort, rank, preferred: model.id === bot.model };
  }));
  return options.sort((a, b) => a.rank - b.rank || Number(b.preferred) - Number(a.preferred))[0];
}

// Chat and preview must agree about which member speaks for a room.
function selectResponder(team, brief) {
  const members = team.filter(Boolean);
  const text = String(brief || '').toLowerCase().replace(/\s+/g, ' ');
  const names = members.map(bot => ({
    bot, name: String(bot.name || '').trim().toLowerCase().replace(/\s+/g, ' ')
  })).filter(row => row.name);
  const contains = name => {
    const literal = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^\\p{L}\\p{N}_])${literal}(?![\\p{L}\\p{N}_])`, 'u').test(text);
  };
  const exact = names.filter(row => contains(row.name)).sort((a, b) => b.name.length - a.name.length)[0];
  if (exact) return exact.bot;
  const first = names.map(row => row.name.split(' ')[0]);
  const unique = first.findIndex(word => first.indexOf(word) === first.lastIndexOf(word) && contains(word));
  return unique >= 0 ? names[unique].bot : members[0];
}

function planTask({ agentId, content, budget = '', bots = [], catalog = [] }) {
  const reject = reason => ({ ok: false, withinBudget: false, reason, summary: '',
    estimatedCost: 0, assignments: [] });
  const brief = typeof content === 'string' ? content.trim() : '';
  if (!brief) return reject('Describe a task before planning.');
  const amount = String(budget ?? '').trim();
  if (amount && (!/^(?:\d+\.?\d{0,6}|\.\d{1,6})$/.test(amount) || !Number.isSafeInteger(Math.round(Number(amount) * 1e6)))) {
    return reject('Enter a nonnegative USD amount with up to six decimal places or leave it blank.');
  }
  const selected = bots.find(b => b.id === agentId);
  if (!selected) return reject('Select a bot or room first.');
  const team = selected.isGroup
    ? (selected.memberIds || []).map(id => bots.find(b => id === b.id && !b.isGroup)).filter(Boolean)
    : bots.filter(b => !b.isGroup);
  const lead = selected.isGroup ? selectResponder(team, brief) : selected;
  if (!lead) return reject('Add a bot to this room before planning.');

  const providerFor = b => catalog.find(p => p.id === (b.platform || 'agy') && p.available &&
    p.models.some(m => m.efforts.length));
  if (!providerFor(lead)) return reject(`Set up ${lead.name}’s platform or select an available one.`);
  const seats = [];
  const pick = (pattern, bonus, exclude, titleOnly = false) => {
    const scores = team.filter(b => !seats.some(s => s.bot.id === b.id) && providerFor(b)).map(bot => {
      const title = [bot.title, bot.role, bot.name].join(' ');
      const profile = [title, bot.description, bot.skills].join(' ');
      const score = exclude?.test(title) ? 0 : pattern.test(title) ? 4 : !titleOnly && pattern.test(profile) ? 1 : 0;
      return { bot, score: score && bonus?.test(title) ? score + 2 : score };
    });
    return scores.filter(s => s.score).sort((a, b) => b.score - a.score)[0]?.bot;
  };
  const risky = RISK.test(brief);
  const deep = risky || COMPLEX.test(brief) || brief.length > 1800;
  const review = REVIEW.test(brief);
  const lane = LANES.find(([pattern]) => pattern.test(brief));
  const level = deep ? 3 : review || brief.length > 360 || lane?.[2] === 'engineering' ? 2 : 1;
  const manager = lead.isPrimary || /\b(pm|project manager|primary bot)\b/i.test(lead.title || lead.name);
  seats.push({ bot: lead, role: manager ? 'PM' : 'Lead', level, reason: 'Complete the brief and check the result.' });
  if (manager && lane) {
    const maker = pick(lane[1], /\b(artist|engineer|writer|developer)\b/i, REVIEWERS);
    if (maker) {
      seats[0].reason = 'Define acceptance criteria and request approval from the owner.';
      seats[0].level = deep ? 2 : 1;
      seats.push({ bot: maker, role: 'Specialist', level, reason: `Own the ${lane[2]} deliverable.` });
    }
  }
  if (deep || review) {
    const visual = lane?.[2].includes('design');
    const domain = /recursive learning audit/i.test(brief) ? /recursive learning audit/i :
      lane?.[2] === 'filing plan' ? /file reviewer/i : visual ? /visual.*qa|design.*qa|qa.*design/i :
      /legal|compliance|medical|financial/i.test(brief) || ['research', 'writing'].includes(lane?.[2])
        ? /compliance|editor|fact[- ]?checker/i : /functional|security/i;
    const checker = pick(REVIEWERS, domain, null, true);
    if (!checker && (risky || review)) return reject('This task needs an independent reviewer. Configure a separate QA or review seat first.');
    if (checker) seats.push({ bot: checker, role: 'QA', level: risky ? 3 : 2,
      reason: risky ? 'Check release risks independently and require human sign-off.' : 'Test the acceptance criteria once.' });
  }
  if (RELAY.test(brief)) {
    const relay = pick(RELAY, null, null, true);
    if (relay) seats.push({ bot: relay, role: 'Relay', level: 1, reason: 'Pass on only the approved result.' });
  }

  const priceSeats = economy => seats.map(({ bot, role, level, reason }) => {
    const provider = providerFor(bot);
    const { model, effort } = chooseModel(provider, bot, level, economy);
    const inputTokens = 1000 + Math.ceil((brief.length * 2 + (bot.systemPrompt || bot.description || '').length) / 4);
    const outputTokens = [0, 400, 1000, 2000][level];
    const platform = provider.id;
    const estimatedCost = estimateCost({ platform, model, effort, inputTokens, outputTokens, catalog });
    return { agentId: bot.id, name: bot.name, role, platform, model, effort, estimatedCost, reason };
  });
  const total = rows => rows.reduce((sum, a) => sum + Math.round(a.estimatedCost * 1e6), 0);
  const limit = amount ? Math.round(Number(amount) * 1e6) : Infinity;
  let assignments = priceSeats(false);
  let adjustment = '';
  if (!deep && total(assignments) > limit) {
    const alternative = priceSeats(true);
    if (total(alternative) < total(assignments)) {
      assignments = alternative;
      adjustment = ' Lower-cost tier selected to reduce spend.';
    }
  }
  const micros = total(assignments);
  const withinBudget = micros <= limit;
  const priority = risky ? 'High risk. Human sign-off required.' : deep ? 'Complex task.' : level === 2 ? 'Focused work.' : 'Routine task.';
  return {
    ok: withinBudget, withinBudget, assignments, estimatedCost: micros / 1e6,
    reason: withinBudget ? '' : 'The estimate exceeds your limit. Reduce scope or revise the limit before applying.',
    summary: `${priority}${adjustment} One turn per seat at illustrative rates. Actual charges may vary. No billing cap.`
  };
}

module.exports = { planTask, estimateCost, pmSkill, selectResponder };
