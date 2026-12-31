const colors = {'local-lab':'#90e7ce',studio:'#acb4ff', editorial:'#feb17c', engineering:'#76d6ff', desktop:'#80d8ac'};
const accent = id => colors[id] || '#cdacf7';

export function setupTeams(team) {
  const button = document.getElementById('teamPicker');
  if (team.id === 'local-lab') button.title = 'Ollama only · No cloud fallback. Open Teams';
  document.title = 'Grav Bot · ' + team.name;
  document.getElementById('teamMark').textContent = team.name[0];
  document.getElementById('teamLabel').textContent = team.name;
  document.documentElement.style.setProperty('--team', accent(team.id));

  if (team.id === 'local-lab') {
    const area = document.getElementById('settingAgyPath').closest('.insp-section');
    area.style.display = 'none';
    const note = document.createElement('p');
    note.className = 'insp-section';
    note.textContent = 'Local Lab · Ollama only. Text requests go directly to 127.0.0.1:11434. The model must already be installed. No tools or cloud fallback.';
    area.before(note);
  }
  const panel = document.createElement('dialog');
  panel.id='teamsDialog';
  panel.setAttribute('aria-labelledby','teamDialogTitle');
  panel.innerHTML = `
    <header><h2 id="teamDialogTitle">Open a team</h2><button id="closeTeams" aria-label="Close" type="button">×</button></header>
    <p>Teams have separate chats, settings and files. Provider accounts stay shared. Local Lab uses Ollama only.</p>
    <div id="savedTeams"></div>
    <form>
      <h3>New team</h3>
      <label>Name<input required id="teamName" maxlength="32" placeholder="Example — Research" autocomplete="off" spellcheck="false"></label>
      <label>Start with<select id="teamTemplate"></select></label>
      <p role="alert" id="teamError"></p>
      <footer><button type="button" id="teamBoard">Open team board ↗</button><button type="submit" id="createTeam">Create and open</button></footer>
    </form>`;
  document.body.append(panel);
  const query = sel=>panel.querySelector(sel);
  const error = query('#teamError'), name = query('#teamName'), template = query('#teamTemplate'), list=query('#savedTeams');
  for (const [id,title] of Object.entries(team.templates)) template.add(new Option(title,id));
  template.value = 'blank';
  async function start(request) {
    error.textContent='';
    try {
      const result = await window.gravbot.openTeam(request);
      if (!result.ok) throw Error(result.error);
      panel.close();
      name.value='';
    } catch(e) { error.textContent=e.message; }
  }
  button.addEventListener('click', async () => {
    list.replaceChildren();
    error.textContent='';
    panel.showModal();
    try {
      for (const item of await window.gravbot.listTeams()) {
        const row = document.createElement('button');
        row.type = 'button';
        row.style.setProperty('--badge', accent(item.id));
        row.disabled = item.id === team.id;
        const title = document.createElement('span'), state = document.createElement('small');
        title.textContent=item.name;
        state.textContent=row.disabled?'Current':'Open ↗';
        row.append(title,state);
        row.onclick=()=>start({name:item.id});
        list.append(row);
      }
    } catch(e) { error.textContent=e.message; }
  });
  query('#closeTeams').onclick = () => panel.close();
  query('#teamBoard').onclick = async () => {
    try { error.textContent = await window.gravbot.openBoard(); if (!error.textContent) panel.close(); }
    catch(e) { error.textContent=e.message; }
  };
  query('form').onsubmit = e => {
    e.preventDefault();
    if (!name.value.trim()) { error.textContent='Enter a name.'; return; }
    start({name:name.value.trim(),template:template.value});
  };
}
