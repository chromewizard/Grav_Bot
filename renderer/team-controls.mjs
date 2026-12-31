// Everything here is local. Providers are enumerated by the main process.
const byId = id => document.getElementById(id);
const effortLabel = id => ({ default: 'Default', xhigh: 'Extra high' })[id] || id[0].toUpperCase() + id.slice(1);
const dollars = n => Number.isFinite(n) ? '$' + n.toFixed(6).replace(/(\.\d{4})0{1,2}$/, '$1') : '—';

export function routeLabel(catalog, route) {
  const platform = catalog.find(p => p.id === (route.platform || 'agy'));
  const model = platform?.models.find(m => m.id === route.model);
  const provider = platform?.label || route.platform || 'Antigravity';
  const label = [model?.label || route.model, route.effort && effortLabel(route.effort)].filter(Boolean).join(' · ');
  return { provider, label, full: [provider, label].filter(Boolean).join(' · ') };
}

function options(select, rows, preferred, empty) {
  select.replaceChildren(...rows.map(({ id, label }) => new Option(label, id)));
  if (!rows.length) select.add(new Option(empty, ''));
  if (rows.some(row => row.id === preferred)) select.value = preferred;
  select.disabled = !rows.length;
}

// The selector only stores the provider/model ID and effort, never API secrets.
export function createRoutePicker(prefix, state, saveButton) {
  const platform = byId(prefix + 'Platform');
  const model = byId(prefix + 'Model');
  const effort = byId(prefix + 'Effort');
  const note = byId(prefix + 'Note');
  const status = byId(prefix + 'Status');
  const selectedPlatform = () => state.catalog.find(p => p.id === platform.value);
  const selectedModel = () => selectedPlatform()?.models.find(m => m.id === model.value);

  function updateStatus() {
    const p = selectedPlatform();
    const supported = selectedModel()?.efforts.includes(effort.value);
    const ready = p?.available && supported;
    status.classList.toggle('available', Boolean(ready));
    status.textContent = p?.models?.[0]?.localOnly && supported ? 'Local only' : !p?.available ? 'Setup needed' : supported ? 'Available' : 'Unavailable';
    note.textContent = [
      !supported && model.value ? 'The saved selection is unavailable. Choose a supported model and effort.' : '',
      p?.note || (!p ? 'This platform is unavailable. Check your installation and restart Grav Bot.' : ''),
    ].filter(Boolean).join(' ');
    saveButton.disabled = !supported;
  }

  function setEfforts(preferred, preserve = false) {
    const values = selectedModel()?.efforts || [];
    const rows = values.map(id => ({ id, label: effortLabel(id) }));
    if (preserve && preferred && !values.includes(preferred)) rows.unshift({ id: preferred, label: preferred + ' (unavailable)' });
    options(effort, rows, values.includes(preferred) || preserve ? preferred : state.settings.effort, '—');
    effort.disabled = rows.length < 2;
    updateStatus();
  }

  function setModels(id, level, preserve = false) {
    const rows = [...(selectedPlatform()?.models || [])];
    if (preserve && id && !rows.some(m => m.id === id)) rows.unshift({ id, label: id + ' (unavailable)' });
    const defaultModel = rows.find(m => platform.value === 'agy' && m.id === 'gemini-4-hydrogen') || rows.find(m => m.tier === 1);
    options(model, rows, id || defaultModel?.id, 'Configure models first');
    setEfforts(level, preserve);
  }

  platform.addEventListener('change', () => setModels(null, state.settings.effort));
  model.addEventListener('change', () => setEfforts(effort.value));
  effort.addEventListener('change', updateStatus);

  return {
    load(seat) {
      const rows = state.catalog.map(p => ({
        id: p.id, label: p.available ? p.label : p.label + ' · Setup needed'
      }));
      const id = seat.platform || 'agy';
      if (seat.platform && !rows.some(p => p.id === id)) rows.unshift({ id, label: id + ' (unavailable)' });
      options(platform, rows, id, 'No platforms found');
      byId(prefix + 'GroupNote').hidden = !seat.isGroup;
      setModels(seat.model, seat.effort || state.settings.effort, Boolean(seat.model));
    },
    value() {
      return { platform: platform.value, model: model.value, effort: effort.value };
    }
  };
}

export function setupPlanner(state, reloadRoster, toast) {
  const dialog = byId('planDialog');
  const composer = byId('composerInput');
  const content = byId('planContent');
  const budget = byId('planBudget');
  const total = byId('planTotal');
  const summary = byId('planSummary');
  const reason = byId('planReason');
  const list = byId('planAssignments');
  const apply = byId('btnApplyPlan');
  const close = byId('btnClosePlan');
  let task = null;
  let timer;
  let revision = 0;
  let saving = false;

  function rowFor(assignment) {
    const row = document.createElement('li');
    const title = document.createElement('strong');
    const price = document.createElement('span');
    const model = document.createElement('p');
    const why = document.createElement('p');
    title.textContent = [assignment.name, assignment.role].filter(Boolean).join(' · ');
    price.textContent = dollars(assignment.estimatedCost);
    model.textContent = routeLabel(state.catalog, assignment).full;
    why.textContent = assignment.reason || '';
    row.append(title, price, model, why);
    return row;
  }

  function preview() {
    clearTimeout(timer);
    const current = ++revision;
    task = null;
    apply.disabled = true;
    total.textContent = '—';
    reason.textContent = '';
    summary.textContent = '';
    list.replaceChildren();
    const draft = { agentId: state.activeSeatId, content: content.value.trim(), budget: budget.value.trim() };
    if (!draft.content) return;
    if (draft.budget && !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(draft.budget)) {
      reason.textContent = 'Enter a positive amount or zero, or leave the budget blank.';
      return;
    }
    summary.textContent = 'Estimating…';
    timer = setTimeout(async () => {
      try {
        const plan = await window.gravbot.planTask(draft);
        if (current !== revision) return;
        summary.textContent = plan.summary || '';
        reason.textContent = plan.reason || (plan.withinBudget === false ? 'This estimate exceeds your target.' : '');
        total.textContent = dollars(plan.estimatedCost);
        const assignments = plan.assignments || [];
        list.replaceChildren(...assignments.map(rowFor));
        if (plan.ok && plan.withinBudget !== false && assignments.length) {
          task = draft;
          apply.disabled = false;
        }
      } catch {
        if (current !== revision) return;
        summary.textContent = '';
        reason.textContent = 'Could not estimate this task. Check your platform settings.';
      }
    }, 150);
  }

  byId('btnPlanTask').addEventListener('click', () => {
    content.value = composer.value;
    budget.value = '';
    dialog.showModal();
    dialog.querySelector('.modal-body').scrollTop = 0;
    content.focus();
    preview();
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', e => { if (saving) e.preventDefault(); });
  dialog.addEventListener('close', () => { ++revision; clearTimeout(timer); });
  content.addEventListener('input', preview);
  budget.addEventListener('input', preview);

  apply.addEventListener('click', async () => {
    if (!task || task.agentId !== state.activeSeatId || saving) return;
    const approved = task;
    saving = apply.disabled = close.disabled = content.disabled = budget.disabled = true;
    try {
      const result = await window.gravbot.applyPlan(approved);
      if (!result.ok) {
        reason.textContent = result.reason || 'Could not apply the plan. Review your settings.';
        return;
      }
      dialog.close();
      composer.value = approved.content;
      composer.dispatchEvent(new Event('input'));
      composer.focus();
      toast('Team settings saved', 'Your task is still a draft.');
      try { await reloadRoster(); } catch { toast('Reopen the studio to refresh the team.'); }
    } catch {
      reason.textContent = 'Could not confirm the changes. Check the team settings before sending.';
    } finally {
      saving = close.disabled = content.disabled = budget.disabled = false;
    }
  });
}
