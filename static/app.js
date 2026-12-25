const $ = (s, root = document) => root.querySelector(s);
const languageKey = 'agent-studio.language';
const language = localStorage.getItem(languageKey) === 'fr' ? 'fr' : 'en';
const ui = (english, french) => language === 'fr' ? french : english;
document.documentElement.lang = language;
$('#language').value = language;
$('#language').addEventListener('change', event => {
  localStorage.setItem(languageKey, event.target.value);
  location.reload();
});
if (language === 'fr') {
  document.title = 'Agent Studio · Espace de travail';
  $('meta[name=description]').content = 'Configurez vos agents Hermes et orchestrez le travail sur vos projets.';
  $('.skip').textContent = 'Aller au contenu';
  $('.workspace-label').textContent = 'ESPACE DE TRAVAIL';
  $('#nav').setAttribute('aria-label', 'Navigation principale');
  $('.sidebar-bottom span:last-child').firstChild.nodeValue = 'Orchestration persistante';
  $('.sidebar-bottom small').textContent = 'Vos projets, votre infrastructure';
  $('#language').setAttribute('aria-label', 'Langue');
  $('[data-action=refresh]').setAttribute('aria-label', 'Actualiser');
  $('[data-action=logout]').title = 'Se déconnecter';
  $('[data-action=close-modal]').setAttribute('aria-label', 'Fermer');
  $('#content .loading').textContent = 'Chargement de votre espace…';
  $('footer span').textContent = 'Infrastructure privée · Données persistées localement';
}
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const parse = value => { try { return JSON.parse(value || '{}'); } catch { return {}; } };
const date = value => value ? new Intl.DateTimeFormat(ui("en-US", "fr-FR"), {dateStyle:'short',timeStyle:'short',timeZone:'Europe/Paris'}).format(new Date(value)) : '—';
const labels = {draft:ui("Draft", "Brouillon"),queued:ui("Queued", "En attente"),approved:ui("Approved", "Validée"),queued_remote:ui("Starting", "Démarrage"),running:ui("Running", "En cours"),completed:ui("Completed", "Terminée"),failed:ui("Failed", "Échec"),cancelled:ui("Canceled", "Annulée"),interrupted:ui("Interrupted", "Interrompue"),waiting_human:ui("Human review", "Validation humaine"),waiting_for_approval:ui("Approval required", "Approbation requise"),stopping:ui("Stopping", "Arrêt en cours"),disconnected:ui("Connection lost", "Connexion perdue"),unknown:ui("Unknown outcome", "Issue inconnue"),submitting:ui("Submitting", "Soumission"),waiting_answer:ui("Pending question", "Question en attente"),answered:ui("Question answered", "Question répondue"),question:ui("Question asked", "Question posée"),pending_human:ui("Awaiting reply", "Réponse attendue"),routing:ui("Routed to an agent", "Transmise à un agent"),blocked:ui("Blocked", "Bloquée")};
const badge = status => `<span class="badge ${escape(status)}">${escape(labels[status] || status)}</span>`;
const button = (text, action, id = '', primary = false) => `<button class="btn${primary ? ' primary' : ''}" data-action="${action}" data-id="${escape(id)}">${text}</button>`;
const icons = {projects:'<path d="M3 6h6l2 2h10v12H3z"/><path d="M3 10h18"/>',agents:'<rect x="4" y="7" width="16" height="13" rx="3"/><path d="M12 3v4M8 12h1m6 0h1m-8 4h8"/>',skills:'<path d="m12 3 8 5v9l-8 5-8-5V8zM4 8l8 5 8-5m-8 5v9"/>',workflows:'<rect x="3" y="3" width="6" height="5" rx="1"/><rect x="15" y="15" width="6" height="5" rx="1"/><path d="M6 8v9h9M15 5h6m-3-3v6"/>',executions:'<circle cx="12" cy="12" r="9"/><path d="m10 8 6 4-6 4z"/>',settings:'<path d="m9 3 6 0 1 4 4 2v6l-4 2-1 4H9l-1-4-4-2V9l4-2z"/><circle cx="12" cy="12" r="3"/>'};
icons.models='<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M9 9h6v6H9zM9 1v3m6-3v3M9 20v3m6-3v3M1 9h3m-3 6h3m16-6h3m-3 6h3"/>';
const navigation = {projects:ui("Projects", "Projets"),agents:'Agents',skills:'Skills',models:ui("AI models", "Modèles IA"),workflows:'Workflows',executions:ui("Runs", "Exécutions"),settings:ui("Settings", "Paramètres")};
let state = null, currentDetail = null, refreshing = false, eventSource = null, toastTimer;
let selectedSkillAgent = '';
let customSkillNotice = null;
const main = $('#content');
const route = () => location.hash.slice(1).split('/').filter(Boolean);
const active = items => items.filter(item => !item.archived_at);
const options = (items, selected = '', value = 'id', label = 'name') => items.map(item => `<option value="${escape(item[value])}" ${item[value] === selected ? 'selected' : ''}>${escape(item[label])}</option>`).join('');
const empty = (title, text, action = '', label = '') => `<div class="empty"><div class="empty-symbol">◇</div><h3>${title}</h3><p>${text}</p>${action ? button(label, action, '', true) : ''}</div>`;
const head = (title, description, action = '', label = '') => `<div class="page-head"><div><div class="eyebrow">${ui("YOUR WORKSPACE", "VOTRE ESPACE DE TRAVAIL")}</div><h1>${title}</h1><p class="subtitle">${description}</p></div>${action ? button((action==='model-refresh' ? '↻ ' : '＋ ')+label, action, '', true) : ''}</div>`;
const field = (name, title, value = '', type = 'text', hint = '', required = true) => `<label>${title}<input name="${name}" type="${type}" value="${escape(value)}" ${required ? 'required' : ''}>${hint ? `<span class="hint">${hint}</span>` : ''}</label>`;
const area = (name, title, value = '', required = false) => `<label class="full">${title}<textarea name="${name}" ${required ? 'required' : ''}>${escape(value)}</textarea></label>`;
const select = (name, title, content) => `<label>${title}<select name="${name}" aria-label="${escape(title)}" required>${content}</select></label>`;
const form = (id, body, submit = ui("Save", "Enregistrer"), data = '') => `<form id="${id}" ${data}><div class="form-grid">${body}</div><div class="error form-error" hidden></div><div class="form-actions">${button(ui("Cancel", "Annuler"),'close-modal')}<button class="btn primary" type="submit">${submit}</button></div></form>`;
function toast(message) { $('#toast').textContent = message; $('#toast').style.display='block'; clearTimeout(toastTimer); toastTimer=setTimeout(() => $('#toast').style.display='none',5000); }
async function api(path, method='GET', body, key) {
  const headers = {'X-Studio-Request':'1'};
  if (body !== undefined) headers['Content-Type']='application/json';
  if (key) headers['Idempotency-Key']=key;
  const response = await fetch('/api'+path,{method,headers,body:body === undefined ? undefined : JSON.stringify(body)});
  const result = await response.json();
  if (response.status===401 && path!='/login') { renderLogin(); throw new Error(ui("Authentication required.", "Authentification requise.")); }
  if (!response.ok) throw new Error((typeof result.detail === 'string' ? result.detail : JSON.stringify(result.detail))+(result.uncertain ? ` ${ui("Remote outcome unknown. Refresh the catalog before retrying.", "Résultat distant incertain : actualisez le catalogue avant de réessayer.")}` : ''));
  return result;
}
function modal(title, body) { $('#modal-title').textContent=title; $('#modal-body').innerHTML=body; $('#modal').showModal(); }
function closeModal() { $('#modal').close(); }
function renderLogin() {
  state=null;
  main.innerHTML=`<section class="panel login"><div class="eyebrow">${ui("PRIVATE INFRASTRUCTURE", "INFRASTRUCTURE PRIVÉE")}</div><h1>${ui("Welcome to", "Bienvenue dans")}<br>Agent Studio.</h1><p>${ui("A workspace for your agents, projects and the work they do together.", "Un espace pour vos agents, vos projets et le travail qu’ils accomplissent ensemble.")}</p><form id="login-form">${field('username',ui("Username", "Identifiant"),'admin')}${field('password',ui("Application password", "Mot de passe de l’application"),'','password')}<div class="error form-error" hidden></div><div class="form-actions"><button class="btn primary" type="submit">${ui("Open workspace →", "Ouvrir mon espace →")}</button></div></form><p class="hint">${ui("Administrator access only.", "Accès réservé à l’administrateur.")}</p><a id="google-auth" class="btn" hidden href="/api/auth/google">${ui("Continue with Google", "Continuer avec Google")}</a></section>`;
  api('/auth/options').then(({mode})=>{
    if (!$('#login-form')) return;
    $('#login-form').hidden=mode==='google';
    $('#google-auth').hidden=mode==='local';
  }).catch(error=>toast(error.message));
}
function renderNav() {
  const [page='projects'] = route();
  $('#nav').innerHTML=Object.entries(navigation).map(([id,name]) => `<a href="#${id}" class="${id===page ? 'active' : ''}" ${id===page ? 'aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true">${icons[id]}</svg>${name}${id==='executions' && state ? `<span class="nav-count">${state.executions.filter(e => !['completed','cancelled','failed','interrupted'].includes(e.status)).length}</span>` : ''}</a>`).join('');
  crumb();
  $('.version').textContent=state?.limits.test_double ? ui("TEST · Hermes test double", "TEST · Double Hermes explicite") : 'Hermes 0.21.5';
  $('.version').classList.toggle('test-mode',Boolean(state?.limits.test_double));
}
function crumb(detail='') {
  const [page='projects']=route(), section=escape(navigation[page] || ui("Projects", "Projets"));
  $('#breadcrumb').innerHTML=`${ui("Workspace /", "Espace de travail /")} `+(detail ? `<a href="#${page}">${section}</a> / <strong>${escape(detail)}</strong>` : `<strong>${section}</strong>`);
}
async function refresh(render=true) { if (refreshing) return; refreshing=true; try { state=await api('/state'); document.documentElement.style.setProperty('--preview-lines',Number(state.limits.preview_lines)||3); renderNav(); if(render) await renderPage(); } finally { refreshing=false; } }
async function renderPage() {
  if (!state) return;
  const [page='projects', id] = route();
  main.classList.toggle('models-page',page==='models');
  if(eventSource) { eventSource.close(); eventSource=null; }
  if(page==='projects' && id) return projectDetail(id);
  if(page==='executions' && id) return executionDetail(id);
  if(page==='projects') {
    renderProjects();
    if(!state.connections.length) main.insertAdjacentHTML('afterbegin',`<div class="banner"><span>ⓘ</span><div><strong>${ui("No Hermes instance configured.", "Aucune instance Hermes configurée.")}</strong> ${ui("You can create projects and drafts. To start a run,", "Créez vos projets et brouillons. Pour les exécutions,")} <a href="#settings">${ui("connect Hermes", "configurez Hermes")}</a>.</div></div>`);
  }
  else if(page==='agents' || page==='skills') {
    main.innerHTML=`<p class="loading">${ui("Loading existing Hermes profiles…", "Lecture des profils Hermes existants…")}</p>`;
    let errors=[];
    try {
      const inventory=await api('/inventory/sync','POST');
      if(route()[0]!==page) return;
      state=await api('/state');
      errors=inventory.errors;
      renderNav();
    } catch(error) {
      if(!state) return;
      errors=[{error:error.message}];
    }
    if(route()[0]!==page || !state) return;
    if(page==='agents') renderAgents(errors);
    else { renderSkills(errors); await loadSkills(); }
  }
  else if(page==='workflows') renderWorkflows();
  else if(page==='executions') renderExecutions();
  else if(page==='models') await renderModelsPage();
  else if(page==='settings') renderSettings();
  else { location.hash='projects'; }
}
function renderProjects() {
  const projects=active(state.projects), tasks=state.tasks;
  const pending=state.executions.filter(e => ['waiting_for_approval','waiting_answer'].includes(e.status)).length;
  main.innerHTML=head(ui("Your projects", "Les projets prennent vie."),ui("Build, update and track your projects here.", "Un lieu pour construire, faire évoluer et suivre vos projets."),'new-project',ui("New project", "Nouveau projet"))+
    `<div class="stats">${[[ui("Active projects", "Projets actifs"),projects.length,ui("Products and directories", "Produits et répertoires"),'▣'],[ui("Linked agents", "Agents associés"),active(state.agents).length,ui("Linked Hermes profiles", "Profils Hermes associés"),'♧'],[ui("Active runs", "Exécutions en cours"),state.executions.filter(e => ['running','queued','waiting_for_approval','waiting_answer'].includes(e.status)).length,ui("Work in progress", "Travail orchestré"),'▷'],[ui("Needs review", "À valider"),pending,ui("Waiting for your input", "Votre intervention attendue"),'✓']].map(([label,value,note,icon]) => `<div class="stat"><span class="stat-icon">${icon}</span><div class="stat-label">${label}</div><strong>${value}</strong><small>${note}</small></div>`).join('')}</div>`+
    (!state.connections.length ? `<div class="banner"><span>↗</span><div><strong>${ui("Connect your workspace", "Votre studio est prêt à être connecté.")}</strong>${ui("Add your Hermes instance to import a profile and start your first task.", "Ajoutez votre instance Hermes pour importer un profil et lancer votre première tâche.")} <a href="#settings">${ui("Set up connection →", "Configurer la connexion →")}</a></div></div>` : '')+
    `<div class="toolbar"><div class="tabs"><button class="tab active" data-action="project-filter" data-id="active">${ui("Active projects", "Projets actifs")} <span class="pill">${projects.length}</span></button><button class="tab" data-action="project-filter" data-id="archived">${ui("Archive", "Archives")}</button></div><input class="search" type="search" id="project-search" placeholder="${ui("Search projects…", "Rechercher un projet…")}" aria-label="${ui("Search projects", "Rechercher un projet")}"></div><div id="project-list">${projectCards(projects,tasks)}</div><p class="status-line">${ui("Projects are independent of workflows. Each run keeps its version and history.", "Les projets restent indépendants des workflows. Chaque lancement conserve sa version et son historique.")}</p>`;
}
function projectCards(projects,tasks=state.tasks) {
  if(!projects.length) return empty(ui("Start your first project", "Votre prochain projet commence ici."),ui("Link a working directory to a product, then assign a task to your agents.", "Associez un répertoire de travail à un produit, puis confiez une première tâche à vos agents."),'new-project',ui("Create project", "Créer un projet"));
  return `<div class="grid">${projects.map(p => { const pt=tasks.filter(t => t.project_id===p.id), last=pt[0]; return `<article class="card" data-search="${escape(p.name.toLowerCase())}"><div class="card-top"><div class="project-icon">▧</div>${badge(p.archived_at ? ui("Archived", "Archivé") : last?.status || 'draft')}</div><h3><a href="#projects/${p.id}">${escape(p.name)}</a></h3><p class="card-desc">${escape(p.description || ui("No project description.", "Aucune description pour ce projet."))}</p><div class="path">${escape(p.path)}</div><div class="card-meta"><span>${pt.length} ${ui("task", "tâche")}${pt.length!==1?'s':''}</span><a href="#projects/${p.id}">${ui("Open project ↗", "Ouvrir le projet ↗")}</a></div></article>`; }).join('')}</div>`;
}
async function projectDetail(id) {
  const p=state.projects.find(p => p.id===id); if(!p) throw new Error(ui("Project not found.", "Projet introuvable."));
  const tasks=await api('/projects/'+id+'/tasks');
  if(route()[0]!=='projects' || route()[1]!==id) return;
  crumb(p.name);
  main.innerHTML=`<div class="subnav"><a href="#projects">${ui("← All projects", "← Tous les projets")}</a></div>`+head(escape(p.name),escape(p.description || ui("One project can contain multiple tasks.", "Un produit durable, plusieurs missions.")))+
    `<div class="actions">${p.archived_at ? badge(ui("Archived", "Archivé")) : button(ui("＋ New task", "＋ Nouvelle tâche"),'new-task',id,true)}${button(ui("Archive locally", "Archiver localement"),'archive-project',id)}</div><div class="path">${escape(p.path)}</div><div class="detail-grid"><section class="panel"><div class="panel-title"><h2>${ui("Project tasks", "Tâches du projet")}</h2><span class="tag">${tasks.length} objectifs</span></div>${tasks.length ? tasks.map(t => `<div class="row"><div><span class="row-title">${escape(t.name)}</span><small>${escape(state.agents.find(a=>a.id===t.agent_id)?.name || 'Agent')} · ${date(t.created_at)}</small></div><div class="actions">${badge(t.status)}${button(ui("Run", "Lancer"),'launch-task',t.id)}${button(ui("History", "Historique"),'task-history',t.id)}</div></div>`).join('') : `<p class="muted">${ui("Create a task such as “Update the menu” and run it without recreating the project.", "Créez une tâche, par exemple « Modifier le menu », puis lancez-la sans recréer le projet.")}</p>`}</section><section class="panel"><h2>${ui("Project instructions", "Instructions du projet")}</h2><p class="subtitle">${escape(p.instructions || ui("Existing AGENTS.md instructions still apply.", "Les instructions AGENTS.md existantes restent applicables."))}</p><div class="section-label">${ui("REPOSITORY", "DÉPÔT")}</div><p class="subtitle">${escape(p.git_url || ui("No linked repository", "Aucun dépôt référencé"))}</p><div class="section-label">${ui("LINKS", "LIENS")}</div><p class="subtitle">${ui("Open a task’s history to see conversations and deliverables.", "Les conversations et livrables sont accessibles dans l’historique de chaque tâche.")}</p></section></div>`;
}
function inventoryWarnings(errors) {
  return errors.length ? `<div class="banner warning"><div><strong>${ui("Some Hermes inventory data is unavailable", "Inventaire Hermes partiellement indisponible")}</strong>${errors.map(e=>`${escape(e.connection_name || '')} ${escape(e.error)}`).join('<br>')}<br>${ui("Your local links are preserved.", "Les associations locales sont conservées.")} ${button(ui("Retry", "Réessayer"),'refresh')}</div></div>` : '';
}
function archivedList(kind,items) {
  const archived=items.filter(item=>item.archived_at);
  if (!archived.length) return '';
  return `<details class="panel"><summary>${ui("Archive (", "Archives (")}${archived.length})</summary>${archived.map(item=>
    `<div class="row"><div><strong>${escape(item.name)}</strong><p>${escape(item.description)}</p></div><div class="actions">
    ${button(ui("Restore", "Restaurer"),'restore-item',kind+'/'+item.id)}
    ${button(ui("Delete", "Supprimer"),kind==='agents'?'delete-agent':'delete-workflow',item.id)}</div></div>`).join('')}</details>`;
}
function renderAgents(errors=[]) {
  const agents=active(state.agents);
  main.innerHTML=head(ui("Your team", "Une équipe, plusieurs talents."),ui("Studio automatically discovers and links existing Hermes profiles.", "Vos profils Hermes existants sont découverts et associés automatiquement."),'new-agent',ui("Link agent", "Associer un agent"))+inventoryWarnings(errors)+archivedList("agents",state.agents)+
    (agents.length ? `<div class="grid">${agents.map(a => `<article class="card"><div class="card-top"><div class="project-icon">${escape(a.name.slice(0,2).toUpperCase())}</div>${badge(parse(a.hermes_metadata_json).runtime_available===false ? ui("Profile unavailable", "Profil non servi") : state.executions.some(e => e.status==='running' && state.tasks.some(t => t.agent_id===a.id && t.execution_id===e.id)) ? 'running' : ui("Linked", "Associé"))}</div><h3>${escape(a.name)}</h3><p class="card-desc">${escape(a.description || parse(a.hermes_metadata_json).description || `${ui("Hermes profile", "Profil Hermes")} `+a.profile)}</p><dl class="agent-facts"><dt>Instance</dt><dd>${escape(state.connections.find(c=>c.id===a.connection_id)?.name || 'Hermes')}</dd><dt>${ui("Profile", "Profil")}</dt><dd>${escape(a.profile)}</dd><dt>${ui("Provider", "Fournisseur")}</dt><dd>${escape(parse(a.hermes_metadata_json).provider || ui("Not reported by Hermes", "Non déclaré par Hermes"))}</dd><dt>${ui("Model", "Modèle")}</dt><dd class="model">${escape(a.model || parse(a.hermes_metadata_json).model || ui("Hermes profile model", "Modèle du profil Hermes"))}</dd></dl><div class="card-meta"><span>${escape(a.profile)} · ${escape(state.connections.find(c=>c.id===a.connection_id)?.name || 'Hermes')}</span><div class="actions">${button(ui("Test", "Tester"),'agent-test',a.id)}<button class="text-link" data-action="agent-detail" data-id="${a.id}">${ui("Configure →", "Configurer →")}</button><button class="text-link" data-action="archive-agent" data-id="${a.id}">${ui("Archive", "Archiver")}</button>${button(ui("Delete", "Supprimer"),'delete-agent',a.id)}</div></div></article>`).join('')}</div>` : empty(ui("Build your team", "Composez votre équipe."),ui("Import an existing profile or create a specialist when the Hermes dashboard is available.", "Importez un profil existant ou créez un spécialiste lorsque le dashboard Hermes est disponible."),'new-agent',ui("Link agent", "Associer un agent")))+
    `<div class="banner"><span>◈</span><div><strong>${ui("A profile can work on multiple projects.", "Un profil peut intervenir sur plusieurs projets.")}</strong>${ui("Studio runs one step at a time per profile. Archiving preserves history and keeps the remote profile.", "Agent Studio limite la concurrence à une étape par profil. L’archivage conserve les historiques et ne supprime pas le profil distant.")}</div></div>`;
}
function renderSkills(errors=[]) {
  const agents=active(state.agents);
  if(!agents.some(a=>a.id===selectedSkillAgent)) selectedSkillAgent=agents[0]?.id || '';
  main.innerHTML=head(ui("Shared skills", "Des compétences à partager."),ui("Studio automatically loads installed skills from Hermes.", "Les compétences installées sont chargées automatiquement depuis Hermes."))+inventoryWarnings(errors)+
    (customSkillNotice ? `<div class="banner ${customSkillNotice.warning ? 'warning' : ''}" role="status"><div><strong>${escape(customSkillNotice.message)}</strong>${escape(customSkillNotice.warning || ui("The skill is in the catalog and its SKILL.md has been verified.", "La compétence est présente dans le catalogue et son SKILL.md a été relu."))}</div></div>` : '')+
    (agents.length ? `<section class="panel"><div class="form-grid">${select('skill-agent',ui("Target profile", "Profil concerné"),options(agents,selectedSkillAgent))}</div><div class="actions status-line">${button(ui("Create skill", "Créer une compétence"),'new-custom-skill','',true)}${button(ui("Install from GitHub", "Installer depuis GitHub"),'new-skill')}${button(ui("Install GitHub repository", "Installer un dépôt GitHub"),'new-repository-skills')}${button(ui("Refresh catalog", "Actualiser le catalogue"),'load-skills')}</div></section><div id="repository-batches"></div><div id="skill-catalog"><p class="loading">${ui("Loading installed skills…", "Chargement des compétences existantes…")}</p></div>` : empty(ui("No active profiles available.", "Aucun profil actif disponible."),ui("Check the Hermes connection to discover profiles and skills. Locally archived profiles stay archived.", "Vérifiez la connexion Hermes pour découvrir les profils existants et leurs compétences. Les profils archivés localement restent archivés.")));
}
const stepKinds={trigger:ui("Trigger", "Déclencheur"),condition:'Condition',approval:ui("Human review", "Validation humaine"),aggregate:ui("Aggregation", "Agrégation"),output:ui("Output", "Sortie")};
function workflowGraph(steps) {
  const nodes=new Map(steps.map(s=>[s.id,s])), levels=new Map(), positions=new Map(), counts=new Map();
  const level=id=>{if(levels.has(id)) return levels.get(id); const s=nodes.get(id), n=s?.dependencies.length ? 1+Math.max(...s.dependencies.map(level)) : 0; levels.set(id,n); return n;};
  for(const s of steps) {const column=level(s.id),row=counts.get(column)||0;counts.set(column,row+1);positions.set(s.id,{x:column*215+15,y:row*95+15});}
  const width=(Math.max(0,...levels.values())+1)*215, height=Math.max(1,...counts.values())*95+10;
  const marker='arrow-'+crypto.randomUUID();
  return `<div class="graph"><svg class="workflow-map" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${ui("Dependency graph", "Graphe des dépendances")}"><defs><marker id="${marker}" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0L6 3L0 6"/></marker></defs>${steps.flatMap(s=>s.dependencies.map(dep=>{const from=positions.get(dep),to=positions.get(s.id);return `<path class="workflow-edge" d="M${from.x+175} ${from.y+33} C${from.x+195} ${from.y+33},${to.x-20} ${to.y+33},${to.x} ${to.y+33}" marker-end="url(#${marker})"/>`;})).join('')}${steps.map(s=>{const p=positions.get(s.id);return `<g transform="translate(${p.x},${p.y})"><rect width="175" height="66" rx="8"/><text x="13" y="25">${escape(s.name.slice(0,24))}</text><text class="workflow-agent" x="13" y="45">${escape((state.agents.find(a=>a.id===s.agent_id)?.name || s.agent_id || stepKinds[s.kind] || '').slice(0,25))}</text></g>`;}).join('')}</svg></div><details class="graph-text"><summary>${ui("View steps and dependencies", "Lire les étapes et dépendances")}</summary>${steps.map(s=>`<p>${escape(s.name)} (${escape(s.id)}${ui(") · After:", ") · Après :")} ${escape(s.dependencies.join(', ') || ui("no dependencies", "aucune dépendance"))}</p>`).join('')}</details>`;
}
function renderWorkflows() {
  const workflows=active(state.workflows);
  main.innerHTML=head(ui("Coordinate your work", "Organisez le travail ensemble."),ui("Create reusable steps, dependencies and versions.", "Des étapes, des dépendances et des versions stables à réutiliser."),'new-workflow',ui("New workflow", "Nouveau workflow"))+
    archivedList('workflows',state.workflows)+
    (workflows.length ? workflows.map(w => { const definition=parse(w.draft_json), versions=state.versions.filter(v=>v.workflow_id===w.id); return `<article class="panel"><div class="panel-title"><div><h2>${escape(w.name)}</h2><p class="subtitle workflow-preview">${escape(w.description)}</p>${w.description ? button(ui("Show more", "Voir plus"),'see-description',w.id) : ''}</div><span class="tag">${versions.length} version${versions.length>1?'s':''}</span></div>${workflowGraph(definition.steps)}<div class="actions">${`<a class="btn" href="/editor#/workflows/${escape(w.id)}">${ui("Open in editor", "Ouvrir dans l’éditeur")}</a>`}${button(ui("Publish version", "Publier une version"),'publish-workflow',w.id)}${button(ui("Duplicate", "Dupliquer"),'duplicate-workflow',w.id)}${button(ui("Archive", "Archiver"),'archive-workflow',w.id)}${button(ui("Delete", "Supprimer"),'delete-workflow',w.id)}${versions.length ? button(ui("Run version →", "Lancer une version →"),'launch-workflow',w.id,true) : ''}</div></article>`; }).join('') : empty(ui("Create your first workflow", "Du premier brief au livrable."),ui("Define roles and dependencies. Publish a version and run it on one or more projects.", "Définissez les rôles et les dépendances. Publiez une version, puis lancez-la sur un ou plusieurs projets."),'new-workflow',ui("Create workflow", "Créer un workflow")));
}
async function deleteHistory(ids){
  if (!ids.length) return toast(ui("No runs selected.", "Aucune exécution sélectionnée."));
  if (!confirm(`${ui("Permanently delete", "Supprimer définitivement")} `+ids.length+` ${ui("run(s)?", "exécution(s) ?")}`)) return;
  const files=confirm(ui("Also delete local files? Cancel to keep them.", "Supprimer aussi les fichiers locaux ? Annuler conserve les fichiers."));
  await api('/executions/bulk-delete','POST',{ids,files});await refresh();
}
function renderExecutions() {
  main.innerHTML=head(ui("Run activity", "Le travail, en mouvement."),ui("Each run records progress, conversations and decisions.", "Progression, conversations et décisions : chaque lancement garde son historique."))+
    `<div class="actions">${button(ui("All results", "Tous les résultats"),'results')}${button(ui("Delete selected", "Supprimer la sélection"),'delete-selection')}${button(ui("Filter and delete", "Filtrer et supprimer"),'delete-filter')}</div>`+
    (state.executions.length ? `<section class="panel scroll-table"><table><thead><tr><th>${ui("RUN", "EXÉCUTION")}</th><th>${ui("STATUS", "ÉTAT")}</th><th>${ui("CREATED", "CRÉÉE LE")}</th><th></th></tr></thead><tbody>${state.executions.map(e => `<tr><td><input type="checkbox" class="execution-choice" aria-label="${ui("Select", "Sélectionner")}" value="${e.id}"> <a href="#executions/${e.id}">${escape(e.name)}</a><small class="hint">${e.version_id ? `${ui("Fixed version ·", "Version immuable ·")} `+e.version_id.slice(0,8) : ui("Standalone task", "Tâche indépendante")}</small></td><td>${badge(e.status)}</td><td>${date(e.created_at)}</td><td><a href="#executions/${e.id}">${ui("Track →", "Suivre →")}</a>${button(ui("Results", "Résultats"),'results',e.id)}${button(ui("Delete", "Supprimer"),'delete-selection',e.id)}</td></tr>`).join('')}</tbody></table></section>` : empty(ui("Ready for your first run", "Prêt pour la première mission."),ui("Start a project task or run a published workflow version.", "Lancez une tâche depuis un projet, ou une version publiée depuis vos workflows.")));
}
async function executionDetail(id, subscribe = true) {
  const detail=await api('/executions/'+id);
  if(route()[0]!=='executions' || route()[1]!==id) return;
  currentDetail=detail;
  const {execution:e,attempts,runs,sessions,approvals,deliverables,events,projects}=detail;
  const questions=detail.questions || [], live=new Set(detail.live_attempts || []);
  const openQuestions=questions.filter(q=>['pending_human','routing'].includes(q.status));
  const attemptName=id=>{const a=attempts.find(x=>x.id===id);return a ? a.name+` ${ui("· attempt", "· tentative")} `+a.number : '';};
  const done=attempts.filter(a=>a.status==='completed').length;
  const snapshots=runs.map(r=>parse(r.snapshot_json));
  const usages=snapshots.map(s=>s.usage).filter(u=>u && Object.keys(u).length);
  const tokenValues=usages.map(u=>u.total_tokens).filter(v=>typeof v==='number');
  const costValues=usages.map(u=>u.cost).filter(v=>typeof v==='number');
  crumb(e.name);
  keepQuestionFocus(()=>{ main.innerHTML=`<div class="subnav"><a href="#executions">${ui("← All runs", "← Toutes les exécutions")}</a></div>`+head(escape(e.name),ui("Only events reported by Hermes and Agent Studio are shown.", "Les événements visibles sont ceux exposés par Hermes et Agent Studio."))+
    `<div class="toolbar"><div class="actions">${badge(e.status)}<span class="tag">${done} / ${attempts.length} ${ui("completed attempts", "tentatives terminées")}</span></div>${button(ui("Results", "Résultats"),'results',id)}${button(ui("Stop run", "Interrompre l’exécution"),'stop-execution',id)}</div><div class="actions">${projects.map(p=>`<a class="tag" href="#projects/${p.id}">${escape(p.name)} ↗</a>`).join('')}</div><div class="usage"><div>${ui("Reported tokens", "Tokens fournis")}<strong>${tokenValues.length ? tokenValues.reduce((a,b)=>a+b,0).toLocaleString(ui("en-US", "fr-FR"))+(tokenValues.length<runs.length?' (partiel)':'') : ui("Not reported", "Non fournis")}</strong></div><div>${ui("Reported cost (type unspecified)", "Coût déclaré (nature non précisée)")}<strong>${costValues.length ? costValues.reduce((a,b)=>a+b,0).toFixed(4)+` ${ui("$ (may be partial)", "$ (partiel possible)")}` : ui("Not reported", "Non fourni")}</strong></div></div>`+
    (openQuestions.length ? `<div class="banner warning question-banner"><div><strong>${openQuestions.length>1 ? openQuestions.length+` ${ui("questions need", "questions attendent")}` : ui("One question needs", "Une question attend")} ${ui("an answer", "une réponse")}</strong>${ui("The affected steps are paused until you reply.", "Les étapes concernées restent en pause jusqu’à la réponse.")}</div></div>` : '')+
    `<div class="detail-grid"><section>${questions.length ? `<div class="panel"><h2>${ui("Agent questions", "Questions des agents")}</h2>${questions.slice().reverse().map(q=>`<div class="question-step"><small>${escape(attemptName(q.attempt_id))}${q.route==='agent' ? ` ${ui("· Assigned to:", "· Répondant prévu :")} `+escape(q.responder_name || 'agent') : ` ${ui("· Assigned to a person", "· Répondant prévu : une personne")}`}</small>${questionCard(q,'execution')}</div>`).join('')}<p class="hint question-mode">${escape(QUESTION_MODE)}</p></div>` : ''}<div class="panel"><h2>${ui("Steps and attempts", "Étapes et tentatives")}</h2>${attempts.map(a=>{ const run=runs.find(r=>r.attempt_id===a.id), pending=approvals.filter(p=>p.attempt_id===a.id && p.status==='pending'); return `<div class="row"><div><span class="row-title">${escape(a.name)}</span><small>${escape(a.agent_name)} ${ui("· Attempt", "· Tentative")} ${a.number}${a.question_id ? ` ${ui("· resumed after reply (same Hermes session)", "· reprise après réponse (même session Hermes)")}` : ''}${live.has(a.id) ? ` · <span class="live-tag">${ui("Live", "En direct")}</span>` : ''}</small><dl class="attempt-models"><dt>${ui("Requested model", "Modèle demandé")}</dt><dd>${escape([a.requested_provider,a.requested_model].filter(Boolean).join(' / ') || ui("Not recorded (legacy run)", "Non enregistré (historique)"))}</dd><dt>${ui("Reported by Hermes", "Déclaré par Hermes")}</dt><dd${a.actual_model ? '' : ' class="undeclared"'}>${escape(a.actual_model ? (a.actual_provider || ui("Provider not reported", "Fournisseur non déclaré"))+' / '+a.actual_model : ui("Hermes did not report the model used", "Modèle utilisé non déclaré par Hermes"))}</dd></dl><small>${escape(projects.find(p=>p.id===a.project_id)?.name || '')}${run ? ' · '+escape(run.remote_id) : ''}</small>${a.error ? `<div class="error">${escape(a.error)}</div>` : ''}</div><div class="actions">${badge(a.status)}${run && !['completed','failed','cancelled','interrupted'].includes(a.status) ? button('Instruction','steer',a.id)+button(ui("Stop", "Arrêter"),'stop-attempt',a.id) : ''}${['failed','interrupted','cancelled'].includes(a.status) ? button(ui("Retry", "Nouvelle tentative"),'retry',a.id) : ''}</div></div>${pending.map(p=>`<div class="banner warning"><div><strong>${ui("Your decision is required", "Votre décision est attendue")}</strong><pre class="trace">${escape(JSON.stringify(parse(p.payload_json),null,2))}</pre><div class="actions">${button(ui("Allow once", "Autoriser une fois"),'approve',p.id,true)}${button(ui("Deny", "Refuser"),'deny',p.id)}</div></div></div>`).join('')}`; }).join('')}</div><div class="panel"><h2>${ui("Deliverables and results", "Livrables et résultats")}</h2>${e.status==='completed' ? `<p class="notice">${deliverables.length ? ui("Completed means all Hermes attempts have ended. Check the deliverables below.", "Terminé signifie que les tentatives Hermes sont finies. Vérifiez le contenu des livrables ci-dessous.") : ui("Run finished without a reported deliverable. Check the attempt outputs and the project directory for files.", "Exécution terminée sans livrable déclaré. Le statut « terminé » ne confirme pas qu’un livrable a été produit : vérifiez les sorties des tentatives et le répertoire du projet.")}</p>` : ''}${deliverables.length ? deliverables.map(d=>`<details><summary>${escape(state.tasks.find(t=>t.id===d.task_id)?.name || ui("Result", "Résultat"))} · ${escape(d.kind)}</summary><pre class="trace">${escape(d.reference)}</pre></details>`).join('') : `<p class="subtitle">${ui("No results yet.", "Aucun résultat fourni pour le moment.")}</p>`}</div><div class="panel"><h2>${ui("Hermes conversations", "Conversations Hermes")}</h2>${sessions.length ? sessions.map(s=>`<div class="row"><div class="row-title">${escape(s.profile)}<small>${escape(s.remote_id)}</small></div>${button(ui("Open conversation", "Ouvrir la conversation"),'session',s.id)}</div>`).join('') : `<p class="subtitle">${ui("Conversations will appear once Hermes provides their IDs.", "Les conversations apparaîtront lorsque Hermes fournira leurs identifiants.")}</p>`}</div></section><section class="panel"><div class="panel-title"><h2>${ui("Timeline", "Chronologie")}</h2><span class="tag">${live.size ? ui("Live feed", "Flux en direct") : ui("Tracked via API", "Suivi par l’API")}</span></div><p class="hint">${ui("Hermes shares progress messages, tools, approvals and questions. Model reasoning is hidden. Excerpts are redacted and truncated. Missed events cannot be replayed, but the API keeps tracking status.", "Activité publique de Hermes : messages de progression, outils, autorisations et questions. Le raisonnement du modèle n’est pas affiché ; les extraits sont expurgés et tronqués. Les événements manqués pendant une interruption ne sont pas rejouables ; l’état reste suivi par l’API.")}</p><ol class="timeline activity-list">${events.length ? events.slice(-150).reverse().map(event=>timelineItem(event,questions,attemptName)).join('') : `<li><strong>${ui("Waiting for the first event", "En attente du premier événement")}</strong></li>`}</ol></section></div>`; });
  if(subscribe && !eventSource) {
    eventSource=new EventSource('/api/executions/'+id+'/events?after='+(events.at(-1)?.seq || 0));
    eventSource.addEventListener('studio', () => { if(!$('#modal').open && route()[1]===id) executionDetail(id,false).catch(e=>toast(e.message)); });
  }
}
function timelineItem(event, questions, attemptName) {
  const payload=parse(event.payload_json);
  const step=event.attempt_id ? `<small class="activity-step">${escape(attemptName(event.attempt_id))}</small>` : '';
  if(event.kind==='activity') return activityItem(payload,step);
  if(event.kind==='events.gap') return activityItem({kind:'events.gap',at:event.created_at,message:payload.message},step);
  const at=`<time datetime="${escape(event.created_at)}">${activityTime.format(new Date(event.created_at))}</time>`;
  if(event.kind.startsWith('question.') || event.kind==='attempt.resumed') {
    const q=questions.find(x=>x.id===payload.question_id);
    let text=activityLabels.get(event.kind);
    if(event.kind==='question.asked' && q) text+=' : « '+q.question+' »';
    if(event.kind==='question.routed') text+=' · '+(payload.agent_name || q?.responder_name || 'agent');
    if(event.kind==='question.answered') text=(payload.by==='agent' ? `${ui("Reply from agent “", "Réponse de l’agent «")} `+(payload.agent_name || 'agent')+' »' : ui("Reply sent by a person", "Réponse envoyée par une personne"))+(q?.answer ? ' : « '+q.answer.slice(0,300)+(q.answer.length>300 ? ' …' : '')+' »' : '');
    if(event.kind==='question.responder_failed') text+=' ('+(payload.reason || '')+')';
    return `<li class="activity is-question">${at} · ${escape(text)}${step}</li>`;
  }
  return `<li><time>${date(event.created_at)}</time><strong>${escape(activityLabels.get(event.kind) || event.kind)}</strong>${step}<details><summary>${escape(event.origin)}</summary><pre class="trace">${escape(JSON.stringify(payload,null,2))}</pre></details></li>`;
}
function renderSettings() {
  main.innerHTML=head(ui("Connected infrastructure", "Votre infrastructure, connectée."),ui("Hermes keys stay on the server. No administration port is published.", "Les clés Hermes restent sur le serveur. Aucun port d’administration n’est publié."),'new-connection',ui("Hermes connection", "Connexion Hermes"))+
    (!state.connections.length ? `<p class="panel">${ui("No active Hermes connection. You can still prepare projects.", "Aucune connexion Hermes active. Vous pouvez continuer à préparer vos projets.")}</p>` : '')+
    (state.connections.length ? `<div class="section-label">${ui("HERMES CONNECTIONS", "CONNEXIONS HERMES")}</div>`+state.connections.map(c=>{ const h=parse(c.health_json); return `<section class="panel"><div class="panel-title"><h2>${escape(c.name)}</h2>${button(ui("Check services", "Vérifier les services"),'check-connection',c.id,true)}</div><div class="form-grid"><div class="endpoint"><span class="hint">${ui("AGENT API", "API AGENT")}</span><code>${escape(c.agent_url)}</code></div><div class="endpoint"><span class="hint">DASHBOARD</span><code>${escape(c.dashboard_url)}</code></div></div><div class="health-grid" role="list" aria-label="${ui("Last check", "Résultat de la dernière vérification")}">${['agent','dashboard','kanban'].map(name=>`<div role="listitem" class="health ${h[name]?.available ? 'ok' : h[name] ? 'bad' : ''}">${escape(name)} : ${h[name] ? h[name].available ? 'accessible' : escape(h[name].error) : ui("not checked", "non vérifié")}</div>`).join('')}</div><div class="actions status-line">${c.id==='configured' ? button(ui("Edit", "Modifier"),'new-connection') : button(ui("Delete", "Supprimer"),'delete-connection',c.id)}${button(ui("View profiles", "Voir les profils"),'list-profiles',c.id)}${button(ui("Model catalog", "Catalogue de modèles"),'list-models',c.id)}</div></section>`; }).join('') : empty(ui("Connect your Hermes instance", "Connectez votre instance Hermes."),ui("Enter the server address and API key.", "Ajoutez l’adresse du serveur et sa clé API."),'new-connection',ui("Add connection", "Ajouter une connexion")))+
    `<div class="section-label">${ui("ORCHESTRATION AND AUDIT", "ORCHESTRATION ET TRAÇABILITÉ")}</div><section class="panel"><h2>${ui("Storage and orchestration", "Stockage et orchestration")}</h2><div class="row"><span class="row-title">${ui("Engine", "Moteur")}</span><span class="subtitle">${escape(state.limits.orchestration)}</span></div><div class="row"><span class="row-title">${ui("Global concurrency", "Parallélisme global")}</span><span class="subtitle">${state.limits.parallelism} ${ui("· 1 per profile · sequential access per directory", "· 1 par profil · répertoires sérialisés")}</span></div><div class="row"><span class="row-title">${ui("Project root on Hermes", "Racine de projets sur Hermes")}</span><code>${escape(state.limits.project_root)}</code></div><p class="hint">${ui("Profiles share the file system. Use isolated workspaces for untrusted projects.", "Les profils ne constituent pas une isolation du système de fichiers. Pour des projets non fiables, prévoir des espaces de travail isolés.")}</p></section><section class="panel"><div class="panel-title"><h2>${ui("Audit log", "Journal d’audit")}</h2>${button(ui("View", "Consulter"),'audit')}</div><p class="subtitle">${ui("Studio logs local changes and requests for remote actions.", "Les modifications locales et intentions d’actions distantes sont journalisées.")}</p></section>`;
}
async function newConnection() {
  if (state.configured) {
    const h=await api('/settings/hermes');
    const secret=(name,label,has)=>`<label>${label}<input type="password" name="${name}" autocomplete="new-password" placeholder="${has?ui("Leave blank to keep the current secret", "Laisser vide pour conserver le secret"):ui("Enter secret", "Saisir le secret")}"></label>`;
    modal(ui("Hermes connection", "Connexion Hermes"),form('hermes-settings',
      `<p class="full hint">${ui("Enter addresses reachable from the Studio container. Use HTTPS for a remote server. Hermes must already be running.", "Indiquez les adresses accessibles depuis le conteneur Studio. Utilisez HTTPS pour un serveur distant. Hermes doit déjà être lancé.")}</p>`+
      field('name',ui("Name", "Nom"),h.name)+field('agent_url',ui("Agent API URL", "URL de l’API agent"),h.agent_url,'url',ui("Example: https://hermes.example.com without /v1", "Ex. https://hermes.example.com, sans /v1"))+
      secret('api_key',ui("API key", "Clé API"),h.has_key)+
      field('dashboard_url',ui("Dashboard URL (optional)", "URL du Dashboard (facultatif)"),h.dashboard_url,'url',ui("Used to discover Hermes profiles.", "Pour découvrir les profils Hermes."),false)+
      secret('dashboard_token',ui("Dashboard token", "Jeton du Dashboard"),h.has_token)+
      `<label><input type="checkbox" name="auto_sync" ${h.auto_sync?'checked':''}> ${ui("Automatically sync profiles", "Synchroniser automatiquement les profils")}</label>
      <div class="full actions">${button(ui("Test connection", "Tester la connexion"),'probe-hermes')}${h.enabled?button(ui("Disable", "Désactiver"),'disable-hermes'):''}</div>
      <div class="full hint" id="hermes-result" role="status"></div>`,h.enabled?ui("Save", "Enregistrer"):ui("Enable and save", "Activer et enregistrer")));
    return;
  }
  modal(ui("Connect Hermes", "Connecter Hermes"),form('connection-form',field('name',ui("Connection name", "Nom de la connexion"),ui("Local Hermes", "Hermes local"))+field('agent_url',ui("Agent API", "API agent"),'http://hermes:8642')+field('dashboard_url',ui("Optional dashboard", "Dashboard facultatif"),'http://hermes-dashboard:9120','url','',false)+field('agent_secret_env',ui("Agent secret variable", "Variable du secret agent"),'HERMES_API_KEY')+field('dashboard_secret_env',ui("Dashboard secret variable", "Variable du secret dashboard"),'HERMES_DASHBOARD_TOKEN')+`<p class="hint full">${ui("Enter server variable names only. STUDIO_ALLOWED_ORIGINS must allow the destinations.", "Saisissez les noms des variables serveur, jamais leurs valeurs. Les destinations doivent être autorisées par STUDIO_ALLOWED_ORIGINS.")}</p>`)); }
function newProject() { modal(ui("New project", "Nouveau projet"),form('project-form',field('name',ui("Name", "Nom"))+field('path',ui("Directory on Hermes", "Répertoire sur Hermes"),state.limits.project_root+'/site1')+field('description','Description','','text','',false)+field('git_url',ui("Repository URL (optional)", "URL du dépôt (facultatif)"),'','text','',false)+area('instructions',ui("Project instructions", "Instructions du projet")))); }
let newAgentContext=null;
async function newAgent() {
  if(!state.connections.length) {toast(ui("Add a Hermes connection first.", "Ajoutez d’abord une connexion Hermes."));location.hash='settings';return;}
  modal(ui("Link a Hermes profile", "Associer un profil Hermes"),form('agent-form',select('connection_id',ui("Connection", "Connexion"),options(state.connections))+field('profile',ui("Exact profile name", "Nom exact du profil"),'default')+`<p class="hint full">${ui("Hermes ID: up to 64 letters, digits, hyphens or underscores. Start with a letter or digit. Uppercase letters become lowercase.", "Identifiant Hermes : 64 caractères maximum, lettres, chiffres, tirets ou tirets bas ; commence par une lettre ou un chiffre. Les majuscules sont converties en minuscules.")}</p>`+field('name',ui("Name in Agent Studio", "Nom dans Agent Studio"))+field('description',ui("Specialty", "Spécialité"),'','text','',false)+`<label class="check full"><input name="create_remote" type="checkbox">${ui("Create remote profile via dashboard", "Créer le profil distant via le dashboard")}</label><p class="hint full" id="new-agent-source"></p><div class="full" id="new-agent-options" role="status"></div>`+area('instructions',ui("SOUL.md instructions (new profiles only)", "Instructions SOUL.md (création uniquement)"))+`<p class="hint full">${ui("Leave instructions blank to link an existing profile. Hermes will save the selected model and skills to this profile.", "Pour associer un profil existant, laissez les instructions vides. Le modèle et les compétences sélectionnés seront enregistrés dans ce profil Hermes.")}</p>`,ui("Link and configure", "Associer et configurer")));
  newAgentContext={form:$('#agent-form'),sequence:0,created:null,skills:null};
  await loadNewAgentOptions();
}
async function loadNewAgentOptions() {
  const ctx=newAgentContext, editor=ctx?.form;
  if(!editor?.isConnected || ctx.created) return;
  const seq=++ctx.sequence, connection=editor.elements.connection_id.value;
  const create=editor.elements.create_remote.checked, profile=create ? 'default' : editor.elements.profile.value.trim().toLowerCase();
  const target=$('#new-agent-options'), submit=$('[type="submit"]',editor);
  submit.disabled=true;ctx.skills=null;
  target.innerHTML=`<p class="loading">${ui("Loading Hermes models and skills…", "Chargement des modèles et compétences Hermes…")}</p>`;
  $('#new-agent-source').textContent=create ? ui("The new profile inherits settings and skills from default. History and messaging connections stay separate.", "Le nouveau profil reprend la configuration et les compétences de default, sans son historique ni ses connexions de messagerie.") : ui("This profile must already exist in Hermes. To create one, select “Create remote profile via dashboard”.", "Le profil doit déjà exister dans Hermes. Pour créer un nouveau profil, cochez « Créer le profil distant via le dashboard ».");
  try {
    const [catalog,skills]=await Promise.all([api('/connections/'+connection+'/model-catalog?profile='+encodeURIComponent(profile)),api('/connections/'+connection+'/profile-skills?profile='+encodeURIComponent(profile))]);
    if(seq!==ctx.sequence || !editor.isConnected) return;
    ctx.skills=skills;ctx.source={connection,profile,create,targetProfile:editor.elements.profile.value.trim()};
    const choices=`<option value="__keep__" data-keep="true">${ui("Keep profile model ·", "Conserver le modèle du profil ·")} ${escape(catalog.model || ui("not configured", "non configuré"))}</option>`+catalog.providers.filter(p=>p.authenticated).map(p=>`<optgroup label="${escape(p.name || p.slug)}">${(p.models || []).map(m=>`<option value="${escape(m)}" data-provider="${escape(p.slug)}">${escape(p.slug+' / '+m)}</option>`).join('')}</optgroup>`).join('');
    target.innerHTML=`<div class="agent-config-section"><h3>${ui("AI model", "Modèle IA")}</h3>${select('model_choice',ui("New agent model", "Modèle du nouvel agent"),choices)}<label class="check"><input type="checkbox" name="confirm_expensive_model">${ui("Ask for confirmation if Hermes flags an expensive model", "Confirmer si Hermes signale un modèle coûteux")}</label></div><div class="agent-config-section"><h3>${ui("Profile skills", "Compétences du profil")}</h3>${skillSelection(skills)}</div>`;
    updateAgentSkillCount();submit.disabled=false;
  } catch(error) {if(seq===ctx.sequence && editor.isConnected) target.innerHTML=`<div class="error">${escape(error.message)}</div>${button(ui("Reload lists", "Recharger les listes"),'new-agent-reload')}`;}
}
async function createConfiguredAgent(editor,data) {
  const ctx=newAgentContext;
  if(!ctx || ctx.form!==editor || !ctx.skills) throw new Error(ui("Reload models and skills before continuing.", "Rechargez les modèles et compétences avant de continuer."));
  if(!ctx.created && (ctx.source.connection!==data.connection_id || ctx.source.targetProfile!==data.profile.trim() || ctx.source.create!==(data.create_remote==='on'))) throw new Error(ui("The profile changed. Reload the lists before continuing.", "Le profil a changé. Rechargez les listes avant de continuer."));
  const selected=new Set(new FormData(editor).getAll('selected_skill').map(Number));
  const desired=new Set(ctx.skills.filter((s,index)=>(s.required || selected.has(index)) && typeof s.enabled==='boolean').map(s=>s.name));
  const option=editor.elements.model_choice.selectedOptions[0];
  try {
    if(!ctx.created) {
      ctx.desiredInstructions=data.create_remote==='on' ? data.instructions : '';
      ctx.created=await api('/agents','POST',{connection_id:data.connection_id,profile:data.profile.trim(),name:data.name,description:data.description,instructions:data.create_remote==='on' ? '' : data.instructions,create_remote:data.create_remote==='on',source_profile:data.create_remote==='on' ? 'default' : null});
      for(const name of ['connection_id','profile','name','description','instructions','create_remote']) editor.elements[name].disabled=true;
      $('[type="submit"]',editor).textContent=ui("Finish setup", "Terminer la configuration");
      await refresh(false);
    }
    const agent=ctx.created;
    if(ctx.desiredInstructions) await api('/agents/'+agent.id+'/instructions','PUT',{content:ctx.desiredInstructions});
    if(option.dataset.keep!=='true') {
      const result=await api('/connections/'+agent.connection_id+'/model','PUT',{profile:agent.profile,provider:option.dataset.provider,model:option.value,confirm_expensive_model:editor.elements.confirm_expensive_model.checked});
      if(!result.ok) throw new Error(result.message);
    }
    const current=await api('/agents/'+agent.id+'/skills');
    if([...desired].some(name=>!current.some(s=>s.name===name))) throw new Error(ui("A selected skill is missing from the new profile. Check the catalog before continuing.", "Une compétence sélectionnée est absente du nouveau profil. Vérifiez le catalogue avant de continuer."));
    const managed=new Set(ctx.skills.filter(s=>typeof s.enabled==='boolean').map(s=>s.name));
    for(const skill of current) {
      if(!managed.has(skill.name) || typeof skill.enabled!=='boolean' || skill.enabled===desired.has(skill.name)) continue;
      const result=await api('/skills/actions','POST',{agent_id:agent.id,action:'toggle',identifier:skill.name,enabled:desired.has(skill.name)});
      if(result.result?.ok!==true) throw new Error(ui("Hermes did not confirm a skill change.", "Hermes n’a pas confirmé une modification de compétence."));
    }
    const verified=await api('/agents/'+agent.id+'/skills');
    if([...managed].some(name=>{const s=verified.find(s=>s.name===name);return s ? s.enabled!==desired.has(name) : desired.has(name);})) throw new Error(ui("Hermes did not confirm all skills.", "Les compétences n’ont pas toutes été confirmées par Hermes."));
    closeModal();await refresh();toast(ui("Agent linked and settings verified in Hermes.", "Agent associé et configuration vérifiée dans Hermes."));
  } catch(error) {
    if(ctx.created) throw new Error(`${ui("Agent linked. Setup still required:", "L’agent est associé. Configuration à terminer :")} `+error.message+` ${ui("Update your selection and click “Finish setup”.", "Corrigez votre sélection puis cliquez sur « Terminer la configuration ».")}`);
    throw error;
  }
}
function newTask(id) { if(!active(state.agents).length) return toast(ui("Link a Hermes agent first.", "Associez d’abord un agent Hermes.")); modal(ui("New task", "Nouvelle tâche"),form('task-form',field('name',ui("Goal", "Objectif"),ui("Update the menu", "Modifier le menu"))+select('agent_id',ui("Assigned agent", "Agent responsable"),options(active(state.agents)))+area('instructions',ui("Task instructions", "Instructions de la tâche"),'',true),ui("Create task", "Créer la tâche"),`data-project="${id}"`)); }
function launchWorkflow(id) {
  const versions=state.versions.filter(v=>v.workflow_id===id);
  modal(ui("Run a published version", "Lancer une version publiée"),form('workflow-launch-form',select('version_id',ui("Fixed version", "Version immuable"),versions.map(v=>`<option value="${v.id}">Version ${v.number} · ${date(v.created_at)}</option>`).join(''))+`<div class="full"><label>${ui("Target projects", "Projets concernés")}</label><div class="checklist">${active(state.projects).map(p=>`<label><input type="checkbox" name="project_id" value="${p.id}">${escape(p.name)}</label>`).join('')}</div><p class="hint">${ui("Projects exist independently of runs. Create site1 and site2 in Projects first.", "Les projets existent indépendamment du lancement. Créez d’abord site1 et site2 dans Projets.")}</p></div>`+area('parameters',ui("JSON parameters", "Paramètres JSON"),'{}'),ui("Run workflow →", "Lancer le workflow →")));
}
async function loadSkills() {
  const selector=$('[name="skill-agent"]'), target=$('#skill-catalog');
  if(!selector || !target) return;
  const id=selector.value; selectedSkillAgent=id;loadRepositoryBatches(id).catch(e=>toast(e.message)); target.innerHTML=`<p class="loading">${ui("Loading Hermes catalog…", "Chargement du catalogue Hermes…")}</p>`;
  try { const skills=await api('/agents/'+id+'/skills'); if(selector!==$('[name="skill-agent"]') || selector.value!==id) return; target.innerHTML=skills.length ? `<div class="toolbar"><span class="subtitle">${skills.length} ${ui("skills reported by Hermes", "compétences exposées par Hermes")}</span><input id="skill-search" class="search" type="search" placeholder="${ui("Search skills…", "Rechercher une compétence…")}" aria-label="${ui("Search skills", "Rechercher une compétence")}"></div>`+ `<div class="grid">${skills.map(s=>`<article class="card" data-search="${escape((s.name+' '+(s.description || '')).toLowerCase())}"><div class="card-top"><div class="project-icon">◇</div>${badge(s.enabled ? ui("Enabled", "Activée") : ui("Disabled", "Désactivée"))}</div><h3>${escape(s.name)}</h3><p class="card-desc">${escape(s.description || '')}</p><p class="hint">${ui("Source:", "Source :")} ${escape(s.provenance || s.source || ui("Not provided", "Non fournie"))} ${ui("· Reference:", "· Référence :")} ${escape(s.version || ui("Not provided", "Non fournie"))}</p><div class="actions">${button('SKILL.md','skill-content',s.name)}${s.required ? `<span class="hint">${ui("Required by Hermes", "Obligatoire dans Hermes")}</span>` : button(s.enabled ? ui("Disable", "Désactiver") : ui("Enable", "Activer"),'skill-toggle',s.name)}${button(ui("Uninstall from profile", "Désinstaller du profil"),'skill-uninstall',s.name)}</div><input type="hidden" data-enabled="${escape(s.name)}" value="${s.enabled ? '1' : '0'}"></article>`).join('')}</div>` : empty(ui("No skills available.", "Aucune compétence exposée."),ui("This profile has an empty catalog. You can install skills from GitHub.", "Le catalogue de ce profil est vide. Vous pouvez préparer une installation depuis GitHub.")); }
  catch(error) { if(selector!==$('[name="skill-agent"]') || selector.value!==id) return; target.innerHTML=`<div class="error">${escape(error.message)}<p>${ui("Reload the catalog when the dashboard is available again.", "Le catalogue pourra être rechargé après rétablissement du dashboard.")}</p>${button(ui("Retry", "Réessayer"),'load-skills')}</div>`; }
}
async function skillAction(action, identifier, extra={}) { const agent_id=$('[name="skill-agent"]').value; return api('/skills/actions','POST',{agent_id,action,identifier,...extra}); }
function newSkill() {
  modal(ui("Install skill", "Installer une compétence"),form('skill-form',field('identifier',ui("GitHub source", "Source GitHub"),'','url',ui("https://github.com/owner/repo/tree/ref/path", "https://github.com/auteur/dépôt/tree/référence/chemin"))+`<p class="hint full">${ui("Enter the folder containing SKILL.md or a link to the file. For multi-skill repositories, choose a specific skill. Preview reads the source without running scripts.", "Indiquez le dossier contenant SKILL.md, ou le lien du fichier SKILL.md. Pour un dépôt regroupant plusieurs compétences, choisissez une compétence précise. L’aperçu lit les sources sans lancer leurs scripts.")}</p><div class="full">`+button(ui("Preview", "Lire l’aperçu"),'preview-skill')+`</div><pre id="skill-preview" class="trace full" hidden></pre><label class="check full"><input type="checkbox" name="reviewed" required disabled>${ui("I reviewed the source and preview.", "J’ai vérifié la source et l’aperçu.")}</label>`,ui("Request installation", "Demander l’installation")));
  invalidateSkillPreview($('#skill-form'));
}
function invalidateSkillPreview(editor) {
  editor.dataset.previewRequest=String(Number(editor.dataset.previewRequest || 0)+1);
  const preview=$('#skill-preview',editor);
  delete preview.dataset.source;delete preview.dataset.agentId;
  preview.hidden=true;preview.textContent='';
  editor.elements.reviewed.checked=false;editor.elements.reviewed.disabled=true;
  $('[type="submit"]',editor).disabled=true;
}
async function loadSkillPreview() {
  const editor=$('#skill-form');if(!editor) return;
  const source=editor.elements.identifier.value.trim(), agentId=$('[name="skill-agent"]').value;
  editor.elements.identifier.value=source;
  invalidateSkillPreview(editor);
  const request=editor.dataset.previewRequest, preview=$('#skill-preview',editor), error=$('.form-error',editor);
  error.hidden=true;preview.hidden=false;preview.textContent=ui("Loading preview…", "Chargement de l’aperçu…");
  const current=()=>editor.isConnected && editor.dataset.previewRequest===request && editor.elements.identifier.value.trim()===source && $('[name="skill-agent"]').value===agentId;
  try {
    const data=await skillAction('preview',source);
    if(!current()) return;
    if(typeof data.result?.skill_md!=='string' || !data.result.skill_md.trim()) throw new Error(ui("No readable SKILL.md in this preview. Choose a specific skill folder.", "Aucun SKILL.md lisible dans cet aperçu. Choisissez le dossier d’une compétence précise."));
    preview.textContent=JSON.stringify(data.result,null,2);
    preview.dataset.source=source;preview.dataset.agentId=agentId;
    editor.elements.reviewed.disabled=false;
  } catch(exc) {
    if(!current()) return;
    preview.hidden=true;preview.textContent='';
    error.textContent=`${ui("Preview unavailable:", "Aperçu non chargé :")} `+exc.message;error.hidden=false;
  }
}
async function installReviewedSkill(editor) {
  const preview=$('#skill-preview',editor), source=editor.elements.identifier.value.trim();
  if(preview.dataset.source!==source || preview.dataset.agentId!==$('[name="skill-agent"]').value) throw new Error(ui("Load a preview of this source before installing.", "Chargez l’aperçu de cette source avant de l’installer."));
  if(!editor.elements.reviewed.checked) throw new Error(ui("Review the source and preview, then check the confirmation box.", "Vérifiez la source et l’aperçu, puis cochez la confirmation."));
  const result=await skillAction('install',source);
  showData(ui("Installation requested · verify outcome", "Installation demandée · résultat à vérifier"),result);
}
let repositoryContext=null;
const repositoryLabels={discovered:ui("Confirmation needed", "À confirmer"),installing:ui("Installing", "Installation en cours"),completed:ui("Batch complete", "Lot terminé"),completed_with_errors:ui("Batch complete with items to review", "Lot terminé avec des éléments à vérifier"),available:ui("Available", "Disponible"),existing:ui("Already installed · kept", "Déjà présente — conservée"),duplicate:ui("Variant · main version selected", "Variante — version principale retenue"),conflict:ui("Duplicate name · main version missing", "Nom en double — version principale introuvable"),queued:ui("Queued", "En attente"),submitting:ui("Request in progress", "Demande en cours"),running:ui("Hermes installation", "Installation Hermes"),installed:ui("Installed and verified", "Installée et vérifiée"),failed:ui("Failed", "Échec"),unknown:ui("Unknown outcome", "Résultat incertain"),skipped:ui("Not selected", "Non sélectionnée")};
function newRepositorySkills() {
  const agentId=$('[name="skill-agent"]').value;
  const agent=state.agents.find(a=>a.id===agentId);
  modal(ui("Install skills from a repository", "Installer les compétences d’un dépôt"),form('repository-skill-form',field('repository_source',ui("GitHub repository root", "Racine du dépôt GitHub"),'','url',ui("https://github.com/owner/repo", "https://github.com/auteur/dépôt"))+`<p class="hint full">${ui("Target profile:", "Profil de destination :")} <strong>${escape(agent?.profile || '')}</strong>. ${ui("Preview SKILL.md files and choose skills to install. Existing skills are kept.", "Découvrez les SKILL.md du dépôt, consultez leurs aperçus et choisissez les compétences. Les compétences déjà présentes sont conservées.")}</p><div class="full">${button(ui("Discover skills", "Découvrir les compétences"),'repository-discover')}</div><div id="repository-items" class="full" role="status"></div><label class="check full"><input type="checkbox" name="repository_reviewed" disabled required>${ui("I reviewed the source and previews of the selected skills.", "J’ai vérifié la source et les aperçus des compétences sélectionnées.")}</label>`,ui("Install selected", "Installer la sélection")));
  repositoryContext={form:$('#repository-skill-form'),agentId,batch:null,sequence:0};
  $('[type="submit"]',repositoryContext.form).disabled=true;
}
function updateRepositorySelection() {
  const ctx=repositoryContext;if(!ctx?.form.isConnected) return;
  const count=$$('[name="repository_item"]:checked:enabled',ctx.form).length;
  const status=$('#repository-selection-count',ctx.form);if(status) {
    const items=ctx.batch?.items || [], available=items.filter(item=>item.status==='available').length;
    status.textContent=count+` ${ui("skills selected out of", "compétence(s) sélectionnée(s) sur")} `+available+' disponible(s)';
  }
  $('[type="submit"]',ctx.form).disabled=!(ctx.batch?.status==='discovered' && ctx.form.elements.repository_reviewed.checked && count>0);
}
function renderRepositoryBatch(ctx) {
  const batch=ctx.batch,editor=ctx.form,review=batch.status==='discovered';
  $('#repository-items',editor).innerHTML=`<p><strong>${escape(repositoryLabels[batch.status] || batch.status)}</strong> · ${batch.items.length} ${ui("SKILL.md files ·", "fichier(s) SKILL.md ·")} ${new Set(batch.items.map(item=>item.name)).size} ${ui("distinct skills · revision", "compétence(s) distincte(s) · révision")} <code>${escape(batch.revision.slice(0,12))}</code></p>${review ? `<p class="hint">${batch.items.filter(item=>item.status==='existing').length} ${ui("already installed ·", "déjà présente(s) ·")} ${batch.items.filter(item=>item.status==='duplicate').length} ${ui("variants skipped ·", "variante(s) écartée(s) ·")} ${batch.items.filter(item=>item.status==='conflict').length} ${ui("conflicts without a main version", "conflit(s) sans version principale")}</p><div class="actions">${button(ui("Select all", "Tout sélectionner"),'repository-select','1')}${button(ui("Clear selection", "Tout désélectionner"),'repository-select','0')}<span id="repository-selection-count"></span></div><p class="hint">${ui("Select all includes every available skill in the repository. For duplicate names, Studio uses the main version in skills/. It skips variants, installed skills and unresolved conflicts.", "Tout sélectionner inclut toutes les compétences disponibles du dépôt, sans limite de nombre. Pour les noms répétés, la version principale dans skills/ est retenue. Les variantes, les compétences déjà présentes et les conflits sans version principale sont exclus.")}</p>` : `<p class="hint">${ui("Installation continues after you close this window. Track progress on the Skills page.", "L’installation continue si vous fermez cette fenêtre. Retrouvez le suivi dans la page Skills.")}</p>`}${batch.items.map(item=>`<section class="repository-skill"><div class="row">${review ? `<label class="check"><input type="checkbox" name="repository_item" value="${escape(item.id)}" ${item.status==='available' ? 'checked' : 'disabled'}>${escape(item.name)}</label>` : `<strong>${escape(item.name)}</strong>`}<span class="tag">${escape(repositoryLabels[item.status] || item.status)}</span></div><small>${escape(item.path)}</small>${item.diagnostic ? `<p class="error">${escape(item.diagnostic)}</p>` : ''}<details><summary>${ui("Preview of", "Aperçu de")} ${escape(item.name)} · ${item.files.length} fichier(s)</summary><pre class="trace">${escape(item.content)}</pre><p class="hint">${escape(item.files.join(', '))}</p></details></section>`).join('')}`;
  editor.elements.repository_reviewed.disabled=!review;
  $('[type="submit"]',editor).hidden=!review;
  editor.elements.repository_source.disabled=!review;
  $('[data-action="repository-discover"]',editor).disabled=!review;
  updateRepositorySelection();
}
async function discoverRepositorySkills() {
  const ctx=repositoryContext;if(!ctx?.form.isConnected) return;
  const source=ctx.form.elements.repository_source.value.trim(),seq=++ctx.sequence;
  ctx.batch=null;ctx.form.elements.repository_reviewed.checked=false;ctx.form.elements.repository_reviewed.disabled=true;updateRepositorySelection();
  const error=$('.form-error',ctx.form);error.hidden=true;
  $('#repository-items',ctx.form).textContent=ui("Discovering repository skills…", "Découverte des compétences du dépôt…");
  try {
    const batch=await api('/skills/repository/preview','POST',{agent_id:ctx.agentId,source});
    if(!ctx.form.isConnected || seq!==ctx.sequence || ctx.form.elements.repository_source.value.trim()!==source) return;
    ctx.source=source;ctx.batch=batch;renderRepositoryBatch(ctx);
    await loadRepositoryBatches(ctx.agentId);
  } catch(exc) {
    if(seq!==ctx.sequence || !ctx.form.isConnected) return;
    $('#repository-items',ctx.form).textContent='';error.textContent=exc.message;error.hidden=false;
  }
}
async function startRepositorySkills(editor) {
  const ctx=repositoryContext;
  if(ctx?.form!==editor || !ctx.batch || ctx.source!==editor.elements.repository_source.value.trim()) throw new Error(ui("Run discovery again for this source.", "Relancez la découverte pour cette source."));
  if(!editor.elements.repository_reviewed.checked) throw new Error(ui("Confirm that you reviewed the selection.", "Confirmez la vérification de la sélection."));
  const item_ids=new FormData(editor).getAll('repository_item');
  ctx.batch=await api('/skills/repository/'+ctx.batch.id+'/install','POST',{item_ids,reviewed:true});
  renderRepositoryBatch(ctx);await loadRepositoryBatches(ctx.agentId);
  pollRepositoryBatch(ctx);
}
async function pollRepositoryBatch(ctx) {
  if(repositoryContext!==ctx || !ctx.form.isConnected || !$('#modal').open) return;
  try {
    const batch=await api('/skills/repository/'+ctx.batch.id);
    if(repositoryContext!==ctx || !ctx.form.isConnected) return;
    ctx.batch=batch;renderRepositoryBatch(ctx);await loadRepositoryBatches(ctx.agentId);
    if(batch.status!=='installing') {await loadSkills();return;}
  } catch(exc) {const error=$('.form-error',ctx.form);error.textContent=exc.message;error.hidden=false;}
  setTimeout(()=>pollRepositoryBatch(ctx),2000);
}
async function loadRepositoryBatches(agentId) {
  const target=$('#repository-batches');if(!target) return;
  const batches=await api('/agents/'+agentId+'/skill-batches');
  if(target!==$('#repository-batches') || $('[name="skill-agent"]')?.value!==agentId) return;
  target.innerHTML=batches.length ? `<section class="panel"><h2>${ui("GitHub repository installations", "Installations de dépôts GitHub")}</h2>${batches.map(b=>`<div class="row"><div><strong>${escape(b.source)}</strong><small>${escape(repositoryLabels[b.status] || b.status)} · ${date(b.created_at)}</small></div>${button(ui("View progress", "Ouvrir le suivi"),'repository-open',b.id)}</div>`).join('')}</section>` : '';
}
async function openRepositoryBatch(id) {
  const batch=await api('/skills/repository/'+id);
  newRepositorySkills();
  const ctx=repositoryContext;ctx.agentId=batch.agent_id;ctx.batch=batch;ctx.source=batch.source;
  ctx.form.elements.repository_source.value=batch.source;renderRepositoryBatch(ctx);
  if(batch.status==='installing') pollRepositoryBatch(ctx);
}
function newCustomSkill() {
  const agents=active(state.agents);
  if(!agents.length) return toast(ui("An active Hermes profile is required.", "Un profil Hermes actif est nécessaire."));
  modal(ui("Create custom skill", "Créer une compétence personnalisée"),form('custom-skill-form',
    select('agent_id',ui("Target profile", "Profil de destination"),options(agents,selectedSkillAgent))+
    field('name',ui("Technical name", "Nom technique"),'','text',ui("Up to 64 lowercase letters, digits, hyphens, periods or underscores.", "64 caractères maximum : minuscules, chiffres, tirets, points ou underscores."))+
    field('description',ui("Short description", "Description courte"),'','text',ui("Hermes allows up to 60 characters.", "60 caractères maximum, limite du catalogue Hermes."))+
    field('category',ui("Category (optional)", "Catégorie (facultative)"),'personnalisees','text',ui("One folder name without slashes.", "Un seul nom de dossier, sans barre oblique."),false)+
    area('instructions',ui("Markdown instructions (without YAML header)", "Instructions Markdown (sans en-tête YAML)"),'',true)+
    `<p class="hint full">${ui("Studio creates SKILL.md without running instructions or scripts. Choose a unique name.", "Studio génère le fichier SKILL.md. La création ne lance aucune instruction ni aucun script. Un nom existant est refusé.")}</p><div class="full">${button(ui("Preview SKILL.md", "Aperçu du SKILL.md"),'preview-custom-skill')}</div><pre id="custom-skill-preview" class="trace full" hidden></pre>`,
    ui("Create in Hermes", "Créer dans Hermes")));
  const editor=$('#custom-skill-form');
  for(const name of ['name','category']) {editor.elements[name].maxLength=64;editor.elements[name].pattern='[a-z0-9](?:[a-z0-9._]|-)*';}
  editor.elements.description.maxLength=60;
  editor.elements.instructions.maxLength=100000;
}
function previewCustomSkill() {
  const form=$('#custom-skill-form');
  if(!form.reportValidity()) return;
  const data=Object.fromEntries(new FormData(form)), target=$('#custom-skill-preview');
  target.textContent='---\nname: '+JSON.stringify(data.name.trim())+'\ndescription: '+JSON.stringify(data.description.trim())+'\n---\n\n'+data.instructions.trimEnd()+'\n';
  target.hidden=false;
}
function showData(title,value) { modal(title,`<pre class="trace">${escape(typeof value==='string' ? value : JSON.stringify(value,null,2))}</pre>`); }
let agentEditor=null, agentEditorSequence=0;
function skillSelection(skills) {
  return skills.length ? `<details class="agent-skill-picker"><summary>${ui("Choose skills", "Choisir les compétences")} <span id="agent-skill-count"></span></summary><div class="agent-skill-options"><input type="search" id="agent-skill-search" placeholder="${ui("Search skills…", "Rechercher une compétence…")}" aria-label="${ui("Filter profile skills", "Filtrer les compétences du profil")}"><div class="agent-skill-bulk"><button type="button" class="btn small" data-action="agent-skills-select-all" data-id="1">${ui("Select all", "Tout sélectionner")}</button><button type="button" class="btn small" data-action="agent-skills-select-all" data-id="0">${ui("Clear selection", "Tout désélectionner")}</button></div><p class="hint agent-skill-bulk-hint">${ui("These buttons affect all skills, including hidden search results. Save to apply changes.", "Ces boutons concernent toutes les compétences, même celles masquées par la recherche. Enregistrez pour appliquer.")}</p><p class="agent-skill-legend"><span class="saved">${ui("Loaded from Hermes", "État chargé depuis Hermes")}</span><span class="changed">${ui("Changed locally, unsaved", "Modifiée localement, non enregistrée")}</span><span class="locked">${ui("Required or read-only", "Obligatoire ou non modifiable")}</span></p><div class="agent-skill-list">${skills.map((s,index)=>`<label class="agent-skill-option${s.required || typeof s.enabled!=='boolean' ? ' is-required' : ''}" data-saved="${s.enabled===true ? '1' : '0'}" data-skill-search="${escape((s.name+' '+(s.description || '')).toLowerCase())}"><input type="checkbox" name="selected_skill" value="${index}" ${s.enabled===true ? 'checked' : ''} ${s.required || typeof s.enabled!=='boolean' ? 'disabled' : ''}><span><strong>${escape(s.name)}</strong><span class="skill-local">${s.enabled===true ? ui("Will be disabled", "Sera désactivée") : ui("Will be enabled", "Sera activée")}</span><small>${escape(s.description || '')}${s.required ? ` ${ui("· Required by Hermes", "· Obligatoire dans Hermes")}` : typeof s.enabled!=='boolean' ? ` ${ui("· Status unavailable from Hermes", "· État non fourni par Hermes")}` : ''}</small></span></label>`).join('')}</div></div></details>` : `<p class="hint">${ui("This profile has no skills. Add some on the Skills page.", "Aucune compétence disponible dans ce profil. Ajoutez-en depuis la page Skills.")}</p>`;
}
function selectAllAgentSkills(value,button) {
  const editor=button.closest('form');
  if(!editor || !['agent-form','agent-skills-form'].includes(editor.id)) return;
  $$('input[name="selected_skill"]:enabled',editor).forEach(input=>input.checked=value==='1');
  updateAgentSkillCount();
}
function updateAgentSkillCount() {
  const target=$('#agent-skill-count');
  const editor=$('#agent-skills-form') || $('#agent-form');
  const count=editor ? $$('[name="selected_skill"]:checked',editor).length : 0;
  let changes=0;
  if(editor) for(const input of $$('[name="selected_skill"]:enabled',editor)) {
    const option=input.closest('.agent-skill-option'), changed=input.checked!==(option?.dataset.saved==='1');
    option?.classList.toggle('is-changed',changed);changes+=changed;
  }
  if(target) {
    target.textContent=count+` ${ui("selected", "sélectionnée")}`+(language==='fr' && count!==1 ? 's' : '')+(changes ? ' · '+changes+' modification'+(changes>1 ? 's' : '')+` ${ui("to save", "à enregistrer")}` : ` ${ui("· no local changes", "· aucune modification locale")}`);
    target.classList.toggle('has-changes',changes>0);
  }
}
async function openAgentDetail(id) {
  const sequence=++agentEditorSequence, agent=state.agents.find(a=>a.id===id);
  const result=await Promise.allSettled([api('/agents/'+id+'/instructions'),api('/connections/'+agent.connection_id+'/model-catalog?profile='+encodeURIComponent(agent.profile)),api('/agents/'+id+'/skills')]);
  if(sequence!==agentEditorSequence || !state) return;
  const [soul,catalog,skills]=result;
  agentEditor={id,agent,skills:skills.status==='fulfilled' ? skills.value : null};
  let modelBody=`<div class="error">${escape(catalog.reason?.message)}</div>`;
  if(catalog.status==='fulfilled') {
    const data=catalog.value;
    const available=data.providers.filter(p=>p.authenticated);
    const current=available.some(p=>p.slug===data.provider && (p.models || []).includes(data.model));
    const choices=(!current ? `<option value="" disabled selected>${ui("Current model unavailable:", "Modèle actuel indisponible :")} ${escape(data.model || ui("not configured", "non configuré"))}</option>` : '')+available.map(p=>`<optgroup label="${escape(p.name || p.slug)}">${(p.models || []).map(m=>`<option value="${escape(m)}" data-provider="${escape(p.slug)}" ${p.slug===data.provider && m===data.model ? 'selected' : ''}>${escape(p.slug+' / '+m)}</option>`).join('')}</optgroup>`).join('');
    modelBody=`<p class="agent-saved-model">${ui("Saved in Hermes:", "Configuration enregistrée dans Hermes :")} <code>${escape([data.provider,data.model].filter(Boolean).join(' / ') || ui("no model configured", "aucun modèle configuré"))}</code></p>`+form('agent-model-form',`<div class="full">${select('selection',ui("Agent model", "Modèle de l’agent"),choices)}</div><label class="check full"><input type="checkbox" name="confirm_expensive_model">${ui("Ask for confirmation if Hermes flags an expensive model", "Confirmer si Hermes signale un modèle coûteux")}</label><p class="hint full">${ui("Applies to new attempts for this profile. Test your selection under AI models.", "Ce choix s’applique aux nouvelles tentatives du profil. Testez votre sélection depuis Modèles IA.")}</p>`,ui("Save model", "Enregistrer le modèle"));
  }
  modal(agent.name,`<div class="agent-profile-label">INSTANCE <span class="instance">${escape(state.connections.find(c=>c.id===agent.connection_id)?.name || 'Hermes')}</span> ${ui("HERMES PROFILE", "PROFIL HERMES")} <span>${escape(agent.profile)}</span></div><section class="agent-config-section"><h3>${ui("AI model", "Modèle IA")}</h3>${modelBody}</section><section class="agent-config-section"><h3>${ui("Agent skills", "Compétences de l’agent")}</h3>${skills.status==='fulfilled' ? form('agent-skills-form',`<div class="full">${skillSelection(skills.value)}</div><p class="hint full">${ui("Checked skills are enabled for this Hermes profile. Uncheck to disable.", "Les compétences cochées sont activées pour ce profil Hermes. Décochez pour les désactiver.")}</p>`,ui("Save skills", "Enregistrer les compétences")) : `<div class="error">${escape(skills.reason?.message)}</div>`}</section><section class="agent-config-section"><h3>Instructions</h3>${soul.status==='fulfilled' ? form('instructions-form',area('content',ui("Profile instructions · SOUL.md", "Instructions du profil · SOUL.md"),soul.value.content),ui("Save instructions", "Enregistrer les instructions"),`data-id="${id}"`) : `<div class="error">${escape(soul.reason?.message)}</div>`}</section><div class="actions status-line">${button(ui("Model and provider", "Modèle et fournisseur"),'agent-model',id)}${button(ui("View memory", "Consulter la mémoire"),'agent-memory',id)}</div>`);
  updateAgentSkillCount();
}
async function openAgentTest(id) {
  const agent = state.agents.find(item => item.id === id);
  if (!agent) return;
  modal('Tester · '+agent.name, form('agent-test-form',
    area('input',ui("Input", "Informations en entrée"),'',true)+
    `<p class="hint full">${ui("The Hermes profile uses its usual tools and skills for this request.", "Le profil Hermes exécute cette demande avec ses outils et compétences habituels.")}</p>`,
    ui("Run test", "Lancer le test"), `data-id="${escape(id)}"`)+
    `<section class="agent-config-section"><div class="panel-title"><h3>${ui("Test results", "Résultats des tests")}</h3>${button(ui("Refresh", "Actualiser"),'refresh-agent-tests',id)}</div><p id="agent-test-status" class="hint" role="status"></p><div id="agent-test-results"></div></section>`);
  $('#agent-test-form textarea').maxLength = 50000;
  await refreshAgentTests(id);
}

const activityLabels = new Map([
  ['run.completed',ui("Run completed", "Exécution terminée")],
  ['run.failed',ui("Run failed", "Échec de l’exécution")],
  ['run.cancelled',ui("Run canceled", "Exécution annulée")],
  ['run.interrupted',ui("Run interrupted", "Exécution interrompue")],
  ['tool.started',ui("Tool started", "Outil lancé")],
  ['tool.completed',ui("Tool finished", "Outil terminé")],
  ['approval.request',ui("Tool permission requested", "Autorisation d’outil demandée")],
  ['approval.responded',ui("Tool permission processed", "Autorisation d’outil traitée")],
  ['subagent.start',ui("Subagent started", "Sous-agent lancé")],
  ['subagent.complete',ui("Subagent finished", "Sous-agent terminé")],
  ['events.gap',ui("Live feed interrupted", "Flux en direct interrompu")],
  ['question.asked',ui("Agent question", "Question de l’agent")],
  ['question.routed',ui("Question routed to an agent", "Question transmise à un agent")],
  ['question.answered',ui("Reply sent", "Réponse envoyée")],
  ['question.responder_failed',ui("Responding agent failed. A person must reply.", "Échec de l’agent répondant : retour à une personne")],
  ['attempt.resumed',ui("Resumed in the same Hermes session", "Reprise dans la même session Hermes")],
  ['run.submitted',ui("Run submitted to Hermes", "Run soumis à Hermes")]
]);
const approvalChoices = {once:ui("allowed once", "autorisée une fois"),session:ui("allowed for this session", "autorisée pour la session"),always:ui("always allowed", "toujours autorisée"),deny:ui("denied", "refusée")};
const activityTime = new Intl.DateTimeFormat(ui("en-US", "fr-FR"),{hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'Europe/Paris'});
const activityDuration = new Intl.NumberFormat(ui("en-US", "fr-FR"),{maximumFractionDigits:1});
const questionDrafts = new Map();
const QUESTION_MODE = ui("Studio handles questions and resumes the same Hermes session. Hermes 0.21.5 does not expose clarify via /v1/runs.", "Questions : convention Studio et reprise dans la même session Hermes. Hermes 0.21.5 n’expose pas l’outil clarify via /v1/runs.");

// One public timeline entry: never raw Hermes payloads, only filtered excerpts.
function activityItem(entry, extra = '', showDetails = false) {
  const toolEvent = entry.kind === 'tool.started' || entry.kind === 'tool.completed';
  if (showDetails && toolEvent) {
    if (!entry.preview && !entry.failed) return '';
    const label = entry.kind === 'tool.started' ? 'Arguments' : entry.failed ? ui("Error", "Erreur") : ui("Result", "Résultat");
    const detail = entry.preview ? `<pre class="trace">${escape(entry.preview)}</pre>` : '';
    return `<li class="activity${entry.failed ? ' is-failed' : ''}"><code>${escape(entry.tool || 'outil')}</code> · ${label}${detail}</li>`;
  }
  const at = entry.at ? `<time datetime="${escape(entry.at)}">${activityTime.format(new Date(entry.at))}</time>` : '';
  if (entry.kind === 'message') return `<li class="activity is-message">${at} ${ui("· Hermes: “", "· Hermes : «")} ${escape(entry.text)} »${extra}</li>`;
  if (entry.kind === 'events.gap') return `<li class="activity is-gap" role="note">${at} · <strong>${escape(activityLabels.get('events.gap'))}</strong> ${escape(entry.message || ui("Missed events cannot be replayed. The Hermes API continues tracking status.", "Les événements manquants ne sont pas rejouables. L’état reste suivi par l’API Hermes."))}${extra}</li>`;
  const failed = entry.kind === 'tool.completed' && entry.failed;
  const label = failed ? ui("Tool failed", "Outil en échec") : activityLabels.get(entry.kind) || entry.kind;
  const duration = Number.isFinite(entry.duration) ? ' · '+activityDuration.format(entry.duration)+' s' : '';
  const choice = entry.kind === 'approval.responded' && entry.choice ? ' · '+escape(approvalChoices[entry.choice] || entry.choice) : '';
  const detail = entry.preview || entry.command || entry.description;
  const excerpt = detail ? `<details><summary>${entry.kind === 'tool.completed' ? ui("Result excerpt", "Extrait du résultat") : entry.kind === 'tool.started' ? ui("Argument excerpt", "Extrait des arguments") : ui("Details", "Détail")} ${ui("(redacted, truncated)", "(expurgé, tronqué)")}</summary><pre class="trace">${escape([entry.command, entry.description, entry.preview].filter(Boolean).join('\n'))}</pre></details>` : '';
  return `<li class="activity${failed ? ' is-failed' : ''}${entry.kind.startsWith('approval.') ? ' is-approval' : ''}">${at} · ${escape(label)}${entry.tool ? ' · <code>'+escape(entry.tool)+'</code>' : ''}${duration}${choice}${excerpt}${extra}</li>`;
}

function questionCard(q, scope) {
  const who = q.agent_name ? ` · ${escape(q.agent_name)}` : '';
  const context = q.context ? `<details class="question-context"><summary>${ui("Agent message before the question", "Message de l’agent avant sa question")}</summary><pre class="trace">${escape(q.context)}</pre></details>` : '';
  const head = `<div class="question-head"><strong id="question-${escape(q.id)}">${ui("Agent question", "Question de l’agent")}${who}</strong>${badge(q.status)}</div><p class="question-text">${escape(q.question)}</p>${context}`;
  if (q.status === 'answered') {
    const by = q.answered_by === 'agent' ? `${ui("Reply from agent “", "Réponse de l’agent «")} ${escape(q.answered_by_name || 'agent')} »` : ui("Reply sent", "Réponse envoyée");
    return `<section class="question-card is-answered" aria-labelledby="question-${escape(q.id)}">${head}<div class="question-answer"><span>${by} · ${date(q.answered_at)}</span><p>${escape(q.answer)}</p></div><p class="hint">${ui("Hermes received your reply in the same session. The agent is resuming work.", "La réponse a été transmise à Hermes dans la même session ; l’agent reprend son travail.")}</p></section>`;
  }
  if (q.status === 'cancelled') return `<section class="question-card is-closed" aria-labelledby="question-${escape(q.id)}">${head}<p class="hint">${ui("Question dismissed. No reply will be sent.", "Question abandonnée : aucune réponse ne sera envoyée.")}</p></section>`;
  const routing = q.status === 'routing';
  const failure = q.responder_error ? `<p class="question-failure" role="alert">${ui("Agent “", "L’agent «")} ${escape(q.responder_name || ui("responder", "répondant"))} ${ui("” could not reply:", "» n’a pas pu répondre :")} ${escape(q.responder_error)} ${ui("A person must answer this question.", "La question revient à une personne.")}</p>` : '';
  const route = routing ? `<p class="question-route" role="status">${ui("Sent to agent “", "Transmise à l’agent «")} ${escape(q.responder_name || ui("responder", "répondant"))} ${ui("”. Waiting for a reply. You can answer instead.", "». En attente de sa réponse. Vous pouvez répondre à sa place.")}</p>` : `<p class="question-wait" role="status">${ui("Waiting for your reply.", "En attente de votre réponse.")}</p>`;
  const draft = questionDrafts.get(q.id) ?? '';
  const choices = q.choices?.length ? `<div class="question-choices" role="group" aria-label="${ui("Suggested options", "Options proposées")}">${q.choices.map(c=>`<button type="button" class="btn" data-action="question-choice" data-id="${escape(q.id)}" data-choice="${escape(c)}">${escape(c)}</button>`).join('')}</div>` : '';
  return `<section class="question-card" aria-labelledby="question-${escape(q.id)}">${head}${failure}${route}${choices}
    <form class="question-form" data-question="${escape(q.id)}" data-scope="${escape(scope)}"><label class="full">${ui("Your answer", "Votre réponse")}<textarea name="answer" maxlength="20000" required>${escape(draft)}</textarea></label>
    <div class="error form-error" hidden></div><div class="form-actions">${scope === 'test' ? button(ui("Dismiss", "Abandonner"),'question-cancel',q.id) : ''}<button class="btn primary" type="submit">${ui("Send reply", "Envoyer la réponse")}</button></div></form></section>`;
}

const TEST_IDLE = ['completed','failed','cancelled','interrupted','question','answered'];

function agentTestStep(step, single) {
  const active = !TEST_IDLE.includes(step.status);
  let output = step.question ? null : step.output;
  if (output && /^[\s]*[\[{]/.test(output)) {
    try { output = JSON.stringify(JSON.parse(output), null, 2); } catch { /* Preserve plain text. */ }
  }
  const activity = (step.activity || [])
    .filter(entry => !['run.submitted', 'run.completed'].includes(entry.kind))
    .map(entry => activityItem(entry, '', true)).join('');
  const live = step.stream_active ? `<span class="live-tag">${ui("Live", "En direct")}</span>` : '';
  return `<div class="agent-test-step">
    ${step.input ? `<div class="test-input"><h4>${ui("Request", "Demande")}</h4><p>${escape(step.input)}</p></div>` : ''}
    ${!single && step.question_id ? `<h4 class="test-resume">${ui("Resumed after reply", "Reprise après la réponse")} ${badge(step.status)}</h4>` : ''}
    ${step.diagnostic ? `<p class="error">${escape(step.diagnostic)}</p>` : ''}
    ${activity || live ? `<h4>${ui("Messages and details", "Messages et détails")} ${live}</h4><ul class="timeline activity-list">${activity || `<li class="activity">${ui("Waiting for a message or details…", "En attente d’un message ou d’un détail…")}</li>`}</ul>` : ''}
    ${step.question ? questionCard(step.question,'test') : output ? `<pre>${escape(output)}</pre>` : `<p class="hint">${active ? ui("Waiting for output.", "Sortie en attente.") : step.status === 'answered' ? '' : ui("Hermes returned no output.", "Hermes n’a renvoyé aucune sortie.")}</p>`}
    ${active && step.remote_id && step.status !== 'stopping' ? '<div class="actions">'+button(ui("Stop test", "Arrêter le test"),'stop-agent-test',step.id)+'</div>' : ''}
  </div>`;
}

function agentTestRow(test, expanded) {
  const steps = test.steps || [test];
  const asked = steps.some(step => step.question);
  return `<details class="agent-test-result" data-test-id="${escape(test.id)}" ${expanded ? 'open' : ''}>
    <summary>${badge(test.status)} <time>${date(test.created_at)}</time></summary>
    ${steps.map(step => agentTestStep(step, steps.length === 1)).join('')}
    ${asked ? `<p class="hint question-mode">${escape(QUESTION_MODE)}</p>` : ''}
  </details>`;
}

const agentTestRefreshes = new WeakMap();

async function refreshAgentTests(id) {
  const target = $('#agent-test-results');
  if (!target || !$('#modal').open || $('#agent-test-form')?.dataset.id !== id) return;
  const refresh = agentTestRefreshes.get(target) || {};
  agentTestRefreshes.set(target,refresh);
  clearTimeout(refresh.timer);
  const sequence = refresh.sequence = (refresh.sequence || 0)+1;
  const isCurrent = () => target.isConnected && $('#modal').open && refresh.sequence === sequence;
  const status = $('#agent-test-status');
  let follow = false;
  try {
    const tests = await api('/agents/'+id+'/tests');
    if (!isCurrent()) return;
    follow = tests.some(test => (test.steps || [test]).some(step => step.stream_active ||
      (step.remote_id && !TEST_IDLE.includes(step.status))));
    if (!refresh.submitting) status.textContent = follow ? ui("Tracking test…", "Suivi du test en cours…") : '';
    const expanded = new Map($$('.agent-test-result',target).map(row => [row.dataset.testId,row.open]));
    const markup = tests.length ? tests.map((test,index) => agentTestRow(test,expanded.get(test.id) ?? index===0)).join('') :
      `<p class="hint">${ui("No tests for this agent.", "Aucun test pour cet agent.")}</p>`;
    const snapshot = JSON.stringify(tests.map(({updated_at, ...test}) => test));
    if (refresh.snapshot !== snapshot) {
      keepQuestionFocus(() => { target.innerHTML = markup; });
      refresh.snapshot = snapshot;
    }
  } catch {
    if (!isCurrent()) return;
    follow = true;
    if (!refresh.submitting) status.textContent = ui("Refresh failed. Retrying…", "Actualisation impossible. Nouvelle tentative en cours…");
  } finally {
    if (follow && isCurrent()) refresh.timer = setTimeout(() => refreshAgentTests(id),1500);
  }
}

async function submitAgentTest(target) {
  const id = target.dataset.id;
  const status = $('#agent-test-status');
  const refresh = agentTestRefreshes.get($('#agent-test-results'));
  refresh.submitting = true;
  status.textContent = ui("Sending request to Hermes…", "Envoi de la demande à Hermes…");
  try {
    await api('/agents/'+id+'/tests','POST',{input:target.elements.input.value});
  } finally {
    refresh.submitting = false;
    if (target.isConnected && $('#modal').open) await refreshAgentTests(id);
  }
}

async function stopAgentTest(id) {
  const agentId = $('#agent-test-form')?.dataset.id;
  await api('/model-tests/'+id+'/stop','POST');
  if (agentId) await refreshAgentTests(agentId);
}

// Re-rendering keeps a reply being typed: its draft, focus and caret survive.
function keepQuestionFocus(render) {
  const field = document.activeElement?.closest?.('.question-form') ? document.activeElement : null;
  const id = field?.closest('.question-form').dataset.question;
  const selection = field ? [field.selectionStart, field.selectionEnd] : null;
  render();
  if (!id) return;
  const again = $(`.question-form[data-question="${CSS.escape(id)}"] textarea`);
  if (again) { again.focus(); again.setSelectionRange(...selection); }
}

async function answerQuestion(target) {
  const id = target.dataset.question;
  const answer = target.elements.answer.value.trim();
  if (!answer) throw new Error(ui("Enter an answer.", "Saisissez une réponse."));
  $$('button',target).forEach(b => { b.disabled = true; });
  try {
    await api('/questions/'+id+'/answer','POST',{answer});
    questionDrafts.delete(id);
  } finally {
    $$('button',target).forEach(b => { b.disabled = false; });
  }
  await refreshQuestionView();
  toast(ui("Reply sent to Hermes.", "Réponse transmise à Hermes."));
}

async function refreshQuestionView() {
  const agentId = $('#agent-test-form')?.dataset.id;
  if (agentId && $('#modal').open) return refreshAgentTests(agentId);
  const [page,id] = route();
  if (page === 'executions' && id) return executionDetail(id,false);
}

async function saveAgentModel(target) {
  const option=target.elements.selection.selectedOptions[0];
  if(!option?.value) throw new Error(ui("Select an available model.", "Sélectionnez un modèle disponible."));
  const a=agentEditor.agent;
  const result=await api('/connections/'+a.connection_id+'/model','PUT',{profile:a.profile,model:option.value,provider:option.dataset.provider,confirm_expensive_model:target.elements.confirm_expensive_model.checked});
  if(!result.ok) throw new Error(result.message);
  await refresh(false);toast(result.message);
}
async function saveAgentSkills(target) {
  const editor=agentEditor, selected=new Set(new FormData(target).getAll('selected_skill').map(Number));
  const changes=editor.skills.map((skill,index)=>({skill,enabled:selected.has(index)})).filter(({skill,enabled})=>!skill.required && typeof skill.enabled==='boolean' && skill.enabled!==enabled);
  if(!changes.length) {toast(ui("No skill changes.", "Aucune modification des compétences."));return;}
  let applied=0;
  try {
    for(const {skill,enabled} of changes) {
      const result=await api('/skills/actions','POST',{agent_id:editor.id,action:'toggle',identifier:skill.name,enabled});
      if(result.result?.ok!==true) throw new Error(ui("Hermes did not confirm the skill change.", "Hermes n’a pas confirmé le changement de compétence."));
      skill.enabled=enabled;applied++;
    }
    const current=await api('/agents/'+editor.id+'/skills');
    if(changes.some(({skill,enabled})=>current.find(s=>s.name===skill.name)?.enabled!==enabled)) throw new Error(ui("Hermes did not confirm all changes. Reload the profile before retrying.", "La relecture Hermes ne confirme pas toutes les modifications. Rechargez la fiche avant de réessayer."));
    editor.skills=editor.skills.map(old=>current.find(s=>s.name===old.name) || old);toast(ui("Skills saved and verified in Hermes.", "Compétences enregistrées et vérifiées dans Hermes."));
  } catch(error) {
    throw new Error(error.message+' '+applied+` ${ui("changes confirmed. Reload the profile to check the current status.", "modification(s) confirmée(s). Rechargez la fiche pour vérifier l’état actuel.")}`);
  }
}
let modelContext=null, oauthContext=null;
let modelPageConnection='', modelPageProfile='default', modelPageLimit=24, modelPageRequest=0;
const modelSource=value=>({'built-in':ui("Built-in Hermes list", "Liste intégrée Hermes"),hermes:ui("Hermes catalog", "Catalogue Hermes"),cache:ui("Hermes cache", "Cache Hermes"),virtual:ui("Composite model", "Modèle composite")})[value] || value || ui("Unspecified source", "Source non précisée");
function modelProvidersSection(providers, activeProvider) {
  const connected=providers.filter(p=>p.authenticated);
  const disconnected=providers.filter(p=>!p.authenticated);
  const cards=items=>`<ul class="model-provider-list">${items.map(p=>`<li><strong>${escape(p.name || p.slug)}</strong><span>${p.slug===activeProvider ? `${ui("Profile provider ·", "Fournisseur du profil ·")} ` : ''}${p.authenticated ? ui("Connected", "Connecté") : ui("Not connected", "Non connecté")}</span></li>`).join('')}</ul>`;
  return `<section class="panel model-providers">
    <div class="panel-title"><h2>${ui("Hermes providers", "Fournisseurs Hermes")}</h2>${button(ui("Provider connections", "Connexions fournisseurs"),'provider-panel')}</div>
    ${connected.length ? cards(connected) : `<p class="subtitle">${ui("No connected providers for this profile.", "Aucun fournisseur connecté pour ce profil.")}</p>`}
    ${disconnected.length ? `<details><summary>${ui("Disconnected providers (", "Fournisseurs non connectés (")}${disconnected.length})</summary>${cards(disconnected)}</details>` : ''}
    <details class="model-provider-help">
      <summary>${ui("How do I add a provider?", "Comment ajouter un fournisseur ?")}</summary>
      <ol>
        <li>${ui("Select the Hermes instance and profile, then open", "Sélectionnez l’instance Hermes et le profil à configurer, puis ouvrez")} <strong>${ui("Provider connections", "Connexions fournisseurs")}</strong>.</li>
        <li><strong>${ui("API key", "Clé API")}</strong> ${ui("— Create a key with your provider. Click", "— Créez une clé chez le fournisseur. Cliquez sur")} <strong>${ui("Add API key", "Ajouter une clé API")}</strong>${ui(", choose the provider, paste the key and save it in Hermes. You can test it first if the provider supports it.", ", choisissez le fournisseur, collez la clé et enregistrez-la dans Hermes. Vous pouvez d’abord la tester si le fournisseur le permet.")}</li>
        <li><strong>OAuth</strong> ${ui("— Under", "— Dans")} <strong>${ui("OAuth connections", "Connexions OAuth")}</strong>${ui(", click", ", cliquez sur")} <strong>${ui("Sign in", "Se connecter")}</strong> ${ui("and follow the provider’s instructions. If Hermes displays a command, run it in the selected profile’s environment.", "et suivez les instructions du fournisseur. Si Hermes affiche une commande, exécutez-la dans l’environnement du profil sélectionné.")}</li>
        <li>${ui("Refresh the catalog. Choose a provider model, test it if needed and click", "Actualisez le catalogue. Choisissez un modèle du fournisseur, testez-le si nécessaire, puis cliquez sur")} <strong>${ui("Save in Hermes", "Enregistrer dans Hermes")}</strong> ${ui("to use it with this profile.", "pour l’utiliser avec ce profil.")}</li>
      </ol>
      <p class="hint">${ui("Available providers depend on your Hermes version.", "Les fournisseurs proposés dépendent de la version de Hermes installée.")}</p>
    </details>
  </section>`;
}
async function renderModelsPage(reload=false) {
  const request=++modelPageRequest;
  main.innerHTML=head(ui("AI models", "Modèles IA"),ui("Choose models for your team and manage providers.", "Choisissez les modèles de votre équipe et gérez leurs fournisseurs."))+`<p class="loading" role="status">${ui("Reading the Hermes catalog…", "Lecture du catalogue Hermes…")}</p>`;
  if(!state.connections.length) {
    main.innerHTML=head(ui("AI models", "Modèles IA"),ui("Team models", "Les modèles de votre équipe, au même endroit."))+empty(ui("Connect your Hermes instance", "Connectez votre instance Hermes."),ui("Add a connection to view models and configure agents.", "Ajoutez une connexion pour consulter les modèles et configurer vos agents."),'new-connection',ui("Connect Hermes", "Connecter Hermes"));return;
  }
  if(!state.connections.some(c=>c.id===modelPageConnection)) modelPageConnection=state.connections[0].id;
  const connection=modelPageConnection;
  try {
    const response=await api('/connections/'+connection+'/profiles');
    if(request!==modelPageRequest || route()[0]!=='models') return;
    const profiles=Array.isArray(response) ? response : response.profiles;
    if(!Array.isArray(profiles) || !profiles.length) throw new Error(ui("No Hermes profiles available.", "Aucun profil Hermes disponible."));
    if(!profiles.some(p=>p.name===modelPageProfile)) modelPageProfile=profiles.some(p=>p.name==='default') ? 'default' : profiles[0].name;
    const profile=modelPageProfile;
    const data=await api('/connections/'+connection+'/model-catalog?profile='+encodeURIComponent(profile)+'&refresh='+reload);
    if(request!==modelPageRequest || route()[0]!=='models') return;
    modelContext={connection,profile,data};modelPageLimit=24;
    const connected=data.providers.filter(p=>p.authenticated), count=connected.reduce((n,p)=>n+(p.models || []).length,0);
    const current=connected.some(p=>p.slug===data.provider && (p.models || []).includes(data.model));
    const modelOptions=connected.map(p=>`<optgroup label="${escape(p.name || p.slug)}">${(p.models || []).map(m=>`<option value="${escape(m)}" data-provider="${escape(p.slug)}" ${p.slug===data.provider && m===data.model ? 'selected' : ''}>${escape(p.slug+' / '+m)}</option>`).join('')}</optgroup>`).join('');
    main.innerHTML=head(ui("AI models", "Modèles IA"),ui("Choose a model for each agent. Hermes manages your connections.", "Le bon modèle pour chaque agent. Vos connexions restent gérées par Hermes."),'model-refresh',ui("Refresh catalog", "Actualiser le catalogue"))+
      `<div class="model-scope">${select('model-connection',ui("Hermes instance", "Instance Hermes"),options(state.connections,connection))}${select('model-profile',ui("Profile to configure", "Profil à configurer"),profiles.map(p=>`<option value="${escape(p.name)}" ${p.name===profile ? 'selected' : ''}>${escape(p.name==='default' ? ui("Default · default", "Par défaut · default") : p.display_name || p.name)}</option>`).join(''))}<span class="model-scope-note">${ui("Changes apply to new attempts for this profile.", "Les choix s’appliquent aux nouvelles tentatives de ce profil.")}</span></div>`+
      `<section class="model-hero"><div><span class="model-kicker">${ui("Model configured in Hermes ·", "Modèle configuré dans Hermes ·")} ${escape(profile)}</span><h2>${escape(data.model || ui("No model configured", "Aucun modèle configuré"))}</h2><p>${escape(data.providers.find(p=>p.slug===data.provider)?.name || data.provider || ui("Provider connection required", "Fournisseur à connecter"))}</p><span class="model-hero-status">${current ? ui("Listed in the connected provider catalog", "Référencé dans le catalogue des fournisseurs connectés") : data.model ? ui("Missing from the connected provider catalog", "Absent du catalogue des fournisseurs connectés") : ui("Select a model for this profile", "Sélectionnez un modèle pour ce profil")}</span></div><div class="model-hero-metrics"><div><strong>${count}</strong><span>${ui("listed models", "modèles référencés")}</span></div><div><strong>${connected.length}</strong><span>${ui("connected providers", "fournisseurs connectés")}</span></div></div></section>`+
      (data.auth_warnings || []).map(w=>`<div class="banner warning"><div><strong>${ui("Check connection", "Connexion à vérifier")}</strong>${escape(w)}</div></div>`).join('')+
      modelProvidersSection(data.providers,data.provider)+
      `<div class="model-workspace"><aside class="model-config"><section class="panel"><div class="panel-title"><h2>${ui("Profile settings", "Configuration du profil")}</h2><span class="tag">${escape(profile)}</span></div><p class="subtitle">${ui("Select a model, test it and save your choice.", "Sélectionnez un modèle, testez-le puis enregistrez votre choix.")}</p>${!current ? `<p class="error">${ui("The current configuration is missing from the connected provider catalog.", "La configuration actuelle n’est pas disponible dans le catalogue des fournisseurs connectés.")}</p>` : ''}<form id="model-form"><div class="model-form-fields">${select('selection',ui("Model and provider", "Modèle et fournisseur"),modelOptions)}<label class="check"><input type="checkbox" name="confirm_expensive_model">${ui("Ask for confirmation if Hermes flags an expensive model", "Confirmer si Hermes signale un modèle coûteux")}</label><div id="model-result" role="status"></div><div class="error form-error" hidden></div></div><div class="model-config-actions"><button type="submit" class="btn primary">${ui("Save in Hermes", "Enregistrer dans Hermes")}</button></div></form><div class="model-test-action">${button(ui("Test selected model", "Tester le modèle sélectionné"),'model-test')}<p class="hint">${ui("Sends a short message using the profile rules. The provider may charge for it.", "Envoie un court message avec les règles du profil. Le fournisseur peut le facturer.")}</p></div></section></aside><section class="panel model-catalog-panel"><div class="panel-title"><div><h2>${ui("Model catalog", "Catalogue des modèles")}</h2><p class="subtitle">${ui("Models reported by your Hermes instance.", "Les références exposées par votre instance Hermes.")}</p></div><span class="pill" id="model-catalog-count"></span></div><div class="model-catalog-filters"><input type="search" id="model-search" placeholder="${ui("Search models…", "Rechercher un modèle…")}" aria-label="${ui("Search models", "Rechercher un modèle")}">${select('model-provider',ui("Provider", "Fournisseur"),`<option value="connected">${ui("Connected providers", "Fournisseurs connectés")}</option><option value="all">${ui("All providers", "Tous les fournisseurs")}</option>`+data.providers.map(p=>`<option value="${escape(p.slug)}">${escape(p.name || p.slug)}</option>`).join(''))}</div><p class="hint">${ui("Built-in and cached lists do not guarantee access. Run a test to verify your choice.", "Une liste intégrée ou en cache ne garantit pas l’accès au modèle. Le test vérifie votre sélection.")}</p><div id="model-catalog-grid" class="model-catalog-grid"></div></section></div><section class="panel model-test-history"><div class="panel-title"><div><h2>${ui("Test history", "Historique des tests")}</h2><p class="subtitle">${ui("Requested model and actual model reported by Hermes.", "Modèle demandé et modèle effectivement déclaré par Hermes.")}</p></div><div class="actions"><span class="tag">${escape(profile)}</span>${button(ui("Clear completed tests", "Effacer les tests terminés"),'clear-model-tests')}</div></div><div id="model-tests">${data.tests.length ? data.tests.map(testRow).join('') : `<p class="model-no-tests">${ui("No tests for this profile. Choose a model to check the connection.", "Aucun test pour ce profil. Choisissez un modèle pour vérifier votre connexion.")}</p>`}</div></section>`;
    renderModelCatalog();
  } catch(error) {
    if(request!==modelPageRequest || route()[0]!=='models' || !state) return;
    main.innerHTML=head(ui("AI models", "Modèles IA"),ui("The Hermes catalog is temporarily unavailable.", "Le catalogue Hermes est momentanément indisponible."))+`<div class="error" role="alert">${escape(error.message)}</div><div class="actions">${button(ui("Retry", "Réessayer"),'refresh')}<a href="#settings" class="btn">${ui("Check connections", "Vérifier les connexions")}</a></div>`;
  }
}
function renderModelCatalog() {
  const target=$('#model-catalog-grid');if(!target || !modelContext) return;
  const query=$('#model-search').value.trim().toLowerCase(), provider=$('[name="model-provider"]').value;
  const rows=modelContext.data.providers.flatMap(p=>(p.models || []).map(model=>({provider:p,model})));
  for(const test of modelContext.data.tests) {
    if(test.status!=='failed' || rows.some(r=>r.model===test.requested_model && r.provider.slug===test.requested_provider)) continue;
    const provider=modelContext.data.providers.find(p=>p.slug===test.requested_provider) || {slug:test.requested_provider,name:test.requested_provider,authenticated:false};
    rows.push({provider,model:test.requested_model,unlisted:true});
  }
  const isConfigured=entry=>entry.provider.slug===modelContext.data.provider && entry.model===modelContext.data.model;
  rows.sort((a,b)=>Number(isConfigured(b))-Number(isConfigured(a)));
  modelContext.entries=rows;
  const filtered=rows.map((r,index)=>({...r,index})).filter(r=>(provider==='all' || provider==='connected' && r.provider.authenticated || provider===r.provider.slug) && (r.model+' '+r.provider.name+' '+r.provider.slug).toLowerCase().includes(query));
  $('#model-catalog-count').textContent=filtered.length+` ${ui("model", "modèle")}`+(filtered.length!==1 ? 's' : '');
  target.innerHTML=filtered.length ? filtered.slice(0,modelPageLimit).map(({provider:p,model,index,unlisted})=>{
    const current=p.slug===modelContext.data.provider && model===modelContext.data.model;
    const last=modelContext.data.tests.find(t=>t.requested_model===model && t.requested_provider===p.slug);
    const failed=last?.status==='failed';
    return `<article class="model-card ${current ? 'is-configured' : ''}"><div class="model-card-top"><span class="model-provider-icon">${escape((p.name || p.slug).slice(0,2).toUpperCase())}</span><span class="model-state ${failed ? 'rejected' : current ? 'configured' : p.authenticated ? '' : 'offline'}">${failed ? ui("Last test failed", "Échec au dernier test") : current ? ui("Configured", "Configuré") : p.authenticated ? ui("Access unverified", "Accès à tester") : ui("Not connected", "Non connecté")}</span></div><h3>${escape(model)}</h3><p>${escape(p.name || p.slug)}</p>${failed ? `<p class="model-card-warning">${escape(last.diagnostic)}</p>` : ''}<div class="model-card-footer"><span>${escape(unlisted ? ui("Historical · missing from current catalog", "Historique · absent du catalogue actuel") : modelSource(p.source))}</span>${unlisted ? `<span class="tag">${ui("Unavailable", "Indisponible")}</span>` : p.authenticated ? button(ui("Choose", "Choisir"),'choose-model',index) : button(ui("Connect", "Connecter"),'provider-panel')}</div></article>`;
  }).join('')+(filtered.length>modelPageLimit ? `<div class="model-load-more">${button(ui("Show more models", "Afficher plus de modèles"),'more-models')}</div>` : '') : `<p class="model-catalog-empty">${ui("No models match your search.", "Aucun modèle ne correspond à cette recherche.")}</p>`;
}
function chooseCatalogModel(index) {
  const entry=modelContext.entries[Number(index)], picker=$('#model-form [name="selection"]');
  const option=[...picker.options].find(o=>o.value===entry.model && o.dataset.provider===entry.provider.slug);
  if(!option) return;
  picker.selectedIndex=option.index;picker.focus({preventScroll:true});picker.scrollIntoView({behavior:'smooth',block:'center'});
  toast(ui("Model selected. Test it before saving if needed.", "Modèle sélectionné. Vous pouvez le tester avant de l’enregistrer."));
}
const modelPath=()=>'/connections/'+modelContext.connection;
const profileQuery=()=>'?profile='+encodeURIComponent(modelContext.profile);
function selectedModel() {
  const option=$('#model-form [name="selection"]')?.selectedOptions[0];
  if(!option || option.disabled) throw new Error(ui("Select a connected model from the Hermes catalog.", "Sélectionnez un modèle connecté dans le catalogue Hermes."));
  return {profile:modelContext.profile,provider:option.dataset.provider,model:option.value,
    confirm_expensive_model:$('#model-form [name="confirm_expensive_model"]').checked};
}
function openModelsPage(connection,profile='default') {
  modelPageConnection=connection;modelPageProfile=profile;closeModal();
  if(route()[0]==='models') return renderModelsPage();
  location.hash='models';
}
function testRow(t) {
  return `<article class="row"><div><strong>${escape(t.requested_provider+' / '+t.requested_model)}</strong><small>${escape(labels[t.status] || t.status)} · ${date(t.created_at)}</small><small>${ui("Used:", "Utilisé :")} ${escape(t.actual_model ? (t.actual_provider || '?')+' / '+t.actual_model : ui("Not reported by Hermes", "Non déclaré par Hermes"))}</small>${t.diagnostic ? `<p class="${t.status === 'completed' ? 'model-test-warning' : 'error'}">${t.status === 'completed' ? `<strong>${ui("Warning", "Avertissement")}</strong> ` : ''}${escape(t.diagnostic)}</p>` : ''}</div><div class="actions">${button(ui("Refresh test", "Actualiser le test"),'test-status',t.id)}${['running','started','queued','waiting_for_approval','disconnected','stopping'].includes(t.status) ? button(ui("Stop test", "Arrêter le test"),'stop-model-test',t.id) : ''}</div></article>`;
}
async function saveModel() {
  const result=await api(modelPath()+'/model','PUT',selectedModel());
  $('#model-result').textContent=result.message;
  if(result.ok) {await refresh(false);if(route()[0]==='models' && !$('#modal').open) await renderModelsPage();toast(result.message);}
}
async function startModelTest() {
  const t=await api(modelPath()+'/model-tests','POST',selectedModel());
  $('#model-tests .model-no-tests')?.remove();
  $('#model-tests').insertAdjacentHTML('afterbegin',testRow(t));
  toast(ui("Test submitted to Hermes. Refresh to see the result.", "Test soumis à Hermes. Actualisez son état pour consulter le résultat."));
}
async function pollModelTest(id) {
  const t=await api('/model-tests/'+id);
  const row=$('#model-tests [data-id="'+id+'"]')?.closest('article');
  if(row) row.outerHTML=testRow(t);
  if(modelContext) {modelContext.data.tests=[t,...modelContext.data.tests.filter(old=>old.id!==id)].sort((a,b)=>b.created_at.localeCompare(a.created_at));if($('#model-catalog-grid')) renderModelCatalog();}
}
async function clearModelTests() {
  if (!confirm(ui("Clear completed tests for this profile in Studio?", "Effacer les tests terminés de ce profil dans Studio ?"))) return;
  const {deleted}=await api(modelPath()+'/model-tests'+profileQuery(),'DELETE');
  if (route()[0]==='models') await renderModelsPage();
  toast(deleted ? ui("Completed test history cleared.", "Historique des tests terminés effacé.") : ui("No completed tests to clear.", "Aucun test terminé à effacer."));
}
async function stopModelTest(id) {await api('/model-tests/'+id+'/stop','POST');await pollModelTest(id);}
async function providerPanel() {
  const data=await api(modelPath()+'/providers'+profileQuery());
  const configured=modelContext.data.providers.map(p=>`<div class="row"><div><strong>${escape(p.name || p.slug)}</strong><small>${p.authenticated ? ui("Credentials present · access unverified", "Identifiants présents ; accès à tester") : ui("Not connected", "Non connecté")} · ${escape(p.source || '')}</small></div></div>`).join('');
  modal(`${ui("Providers ·", "Fournisseurs ·")} `+modelContext.profile,`<p class="hint">${ui("Hermes manages the keys. OAuth flows and commands depend on the installed version.", "Les clés restent gérées par Hermes. Les flux OAuth et commandes proviennent de sa version installée.")}</p><div class="actions">${button(ui("Add API key", "Ajouter une clé API"),'new-credential')}${button(ui("Back to models", "Revenir aux modèles"),'model-refresh')}</div><h3>${ui("Provider catalog", "Catalogue des fournisseurs")}</h3>${configured}<h3>${ui("OAuth connections", "Connexions OAuth")}</h3>`+
    data.oauth.map(p=>`<div class="row"><div><strong>${escape(p.name)}</strong><small>${p.expired ? ui("Authentication expired", "Authentification expirée")+(p.has_refresh_token ? ` ${ui("· Hermes can renew access. Test to verify.", "· renouvellement possible par Hermes, accès à tester")}` : ` ${ui("· sign in again", "· reconnexion nécessaire")}`) : p.logged_in ? ui("Connected · access unverified", "Connecté · accès à tester") : ui("Disconnected", "Déconnecté")}${p.status_error ? ` ${ui("· status unavailable", "· état indisponible")}` : ''}</small>${p.expires_at ? `<small>${ui("Expires:", "Expiration :")} ${escape(String(p.expires_at))}</small>` : ''}${p.flow==='external' ? `<p>${ui("Run this official command in the Hermes profile environment:", "Commande officielle à exécuter dans l’environnement du profil Hermes :")}</p><code>${escape(p.cli_command)}</code>` : ''}</div><div class="actions">${p.flow==='device_code' ? button(ui("Sign in", "Se connecter"),'oauth-start',p.id) : ''}${p.logged_in && p.disconnectable ? button(ui("Disconnect", "Déconnecter"),'oauth-disconnect',p.id) : ''}</div></div>`).join('')+
    `<h3>${ui("Keys managed by Hermes", "Clés gérées par Hermes")}</h3>${data.credentials.map(p=>p.entries.map(e=>`<div class="row"><div><strong>${escape(p.provider)} · ${escape(e.label)}</strong><small>${escape(e.last_status || ui("Untested", "Non testée"))}</small></div>${button(ui("Remove key", "Retirer cette clé"),'remove-credential',p.provider+':'+e.index)}</div>`).join('')).join('') || `<p>${ui("No keys in this profile’s pool.", "Aucune clé dans le pool du profil.")}</p>`}`);
}
function newCredential() {
  modal(`${ui("Provider connection ·", "Connexion fournisseur ·")} `+modelContext.profile,form('credential-form',select('provider',ui("Provider", "Fournisseur"),modelContext.data.providers.filter(p=>p.auth_type!=='virtual').map(p=>`<option value="${escape(p.slug)}">${escape(p.name || p.slug)}</option>`).join(''))+field('api_key',ui("API key", "Clé API"),'','password')+field('label',ui("Label", "Libellé"),'','text','',false)+`<div class="full">${button(ui("Test key before saving", "Tester la clé avant enregistrement"),'test-credential')}</div><div id="credential-result" class="full" role="status"></div><p class="hint full">${ui("Stores the key in the Hermes pool. Use the official sign-in flow for OAuth. Testing a key generates no reply and does not guarantee access to a specific model.", "Enregistrement dans le pool natif Hermes. Pour OAuth, utiliser la connexion officielle. Le test de clé ne génère pas de réponse et ne garantit pas l’accès à un modèle précis.")}</p>`,ui("Save key in Hermes", "Enregistrer la clé dans Hermes")));
}
async function credentialAction(action) {
  const el=$('#credential-form');if(!el.reportValidity()) return;
  const data=Object.fromEntries(new FormData(el));
  try {
    const result=await api(modelPath()+'/credentials/'+action,'POST',{...data,profile:modelContext.profile});
    if(action==='save') {el.reset();await providerPanel();toast(ui("Key saved in Hermes.", "Clé enregistrée dans Hermes."));}
    else $('#credential-result').textContent=result.message;
  } finally {if(action==='save') el.elements.api_key.value='';}
}
async function removeCredential(id) {
  const split=id.lastIndexOf(':'), provider=id.slice(0,split), index=id.slice(split+1);
  if(!confirm(ui("Remove this credential and its source from Hermes? This may disconnect the provider.", "Retirer cet identifiant et sa source dans Hermes ? Le fournisseur peut être déconnecté."))) return;
  await api(modelPath()+'/credentials/'+encodeURIComponent(provider)+'/'+index+profileQuery(),'DELETE');await providerPanel();
}
async function oauthDisconnect(provider) {
  if(!confirm(ui("Disconnect this provider in Hermes for this profile?", "Déconnecter ce fournisseur dans Hermes pour ce profil ?"))) return;
  await api(modelPath()+'/oauth/'+encodeURIComponent(provider)+profileQuery(),'DELETE');await providerPanel();
}
async function oauthStart(provider) {
  const data=await api(modelPath()+'/oauth/'+encodeURIComponent(provider)+'/start'+profileQuery(),'POST');
  oauthContext={provider,session:data.session_id};
  const url=data.verification_uri_complete || data.verification_uri || data.verification_url;
  const safeUrl=url && /^https:\/\//i.test(url) ? url : '';
  modal(ui("Official Hermes sign-in", "Connexion officielle Hermes"),`<p>${ui("Open the provider URL and enter the code if prompted.", "Ouvrez l’adresse du fournisseur et saisissez le code si demandé.")}</p>${safeUrl ? `<a href="${escape(safeUrl)}" target="_blank" rel="noopener noreferrer">${ui("Open provider sign-in ↗", "Ouvrir la connexion du fournisseur ↗")}</a>` : ''}<pre>${escape(data.user_code || '')}</pre><p id="oauth-status" role="status">${escape(data.status || ui("Waiting for sign-in", "En attente de connexion"))}</p><div class="actions">${button(ui("Check connection", "Vérifier la connexion"),'oauth-status')}${button(ui("Cancel sign-in", "Annuler la connexion"),'oauth-cancel')}</div>`);
}
async function oauthStatus() {
  const data=await api(modelPath()+'/oauth/'+encodeURIComponent(oauthContext.provider)+'/poll/'+encodeURIComponent(oauthContext.session)+profileQuery());
  $('#oauth-status').textContent=data.status;
}
async function oauthCancel() {
  await api(modelPath()+'/oauth-sessions/'+encodeURIComponent(oauthContext.session)+profileQuery(),'DELETE');oauthContext=null;await providerPanel();
}
const handlers = {
  'agent-skills-select-all':selectAllAgentSkills,
  'close-modal':closeModal,'refresh':()=>refresh(),'logout':async()=>{await api('/logout','POST'); if(eventSource) eventSource.close(); renderLogin();},
  'new-agent-reload':loadNewAgentOptions,
  'probe-hermes':async()=>{
    const form=$('#hermes-settings'), result=$('#hermes-result');
    if(!form.reportValidity()) return;
    result.textContent=ui("Checking…", "Vérification en cours…");
    try {
      await api('/settings/hermes/test','POST',{...Object.fromEntries(new FormData(form)),auto_sync:form.elements.auto_sync.checked});
      result.textContent=ui("Connection successful. Save to apply settings.", "Connexion réussie. Enregistrez pour appliquer les paramètres.");
    } catch(error) {result.textContent=error.message;}
  },
  'disable-hermes':async()=>{
    if(!confirm(ui("Disable Hermes? Credentials will be kept for reactivation.", "Désactiver Hermes ? Les identifiants seront conservés pour une réactivation."))) return;
    await api('/settings/hermes','DELETE');closeModal();await refresh();toast(ui("Hermes disabled.", "Hermes désactivé."));
  },
  'new-connection':newConnection,'new-project':newProject,'new-agent':newAgent,'new-task':newTask,
  'project-filter':(id,el)=>{ $$('.tab').forEach(e=>e.classList.toggle('active',e===el)); $('#project-list').innerHTML=projectCards(state.projects.filter(p=>id==='archived' ? p.archived_at : !p.archived_at)); },
  'see-description':id=>modal('Description',`<p class="full-description">${escape(state.workflows.find(w=>w.id===id).description)}</p>`),
  'restore-item':async id=>{await api('/'+id+'/restore','POST');await refresh();},
  'delete-connection':async id=>{if(confirm(ui("Delete this local connection?", "Supprimer cette connexion locale ?"))){await api('/connections/'+id,'DELETE');await refresh();}},
  'delete-agent':async id=>{
    if(!confirm(ui("Remove this agent from Studio and exclude it from sync? The Hermes profile will be kept.", "Retirer cet agent de Studio et l’exclure des synchronisations ? Le profil Hermes sera conservé."))) return;
    await api('/agents/'+id,'DELETE');await refresh();
  },
  'delete-workflow':id=>modal(ui("Permanently delete this workflow?", "Supprimer définitivement ce workflow ?"),`
    <p>${escape(state.workflows.find(w=>w.id===id).name)} ${ui("· Agents will be kept.", "· Les agents seront conservés.")}</p>
    <label><input id="remove-history" type="checkbox"> ${ui("Also delete its entire history", "Supprimer aussi tout son historique")}</label>
    <label><input id="remove-files" type="checkbox"> ${ui("Also delete results from this history", "Supprimer aussi les résultats de cet historique")}</label>
    ${button(ui("Confirm deletion", "Confirmer la suppression"),'confirm-workflow',id)}`),
  'confirm-workflow':async id=>{
    await api('/workflows/'+id+'?history='+$('#remove-history').checked+'&files='+$('#remove-files').checked,'DELETE');
    closeModal();await refresh();
  },
  'delete-filter':()=>modal(ui("Clean up history", "Nettoyage de l’historique"),`
    <label>${ui("Status", "État")}<select id="history-status"><option value="">${ui("All final states", "Tous les états terminés")}</option><option value="failed">${ui("Failures", "Échecs")}</option><option value="completed">${ui("Successful runs", "Réussites")}</option></select></label>
    <label>${ui("Before (optional)", "Avant le (facultatif)")}<input type="date" id="history-date"></label>
    ${button(ui("Review selection", "Vérifier la sélection"),'delete-matching')}`),
  'delete-matching':async()=>{
    const date=$('#history-date').value,status=$('#history-status').value;
    const rows=await api('/history/finished');
    const ids=rows.filter(e=>(!date || e.created_at<date) && (!status || status===e.status)).map(e=>e.id);
    closeModal();await deleteHistory(ids);
  },
  'delete-selection':id=>deleteHistory(id?[id]:Array.from(document.querySelectorAll('.execution-choice:checked'),el=>el.value)),
  'results':async id=>{
    const rows=await api(id?'/executions/'+id+'/artifacts':'/artifacts');
    const body=rows.map(f=>`<div class="row"><a href="/api/artifacts/${f.id}/download">${escape(f.name)}</a> · ${f.size} octets ${button(ui("Delete", "Supprimer"),'delete-file',f.id)}</div>`).join('');
    modal(ui("Results", "Résultats"), (body||`<p>${ui("No saved files.", "Aucun fichier enregistré.")}</p>`)+(id?`<div class="actions">${button(ui("Sync", "Synchroniser"),'sync-results',id)}${rows.length?`<a class="btn" href="/api/executions/${id}/download">${ui("Download all as ZIP", "Tout télécharger en ZIP")}</a>`:''}</div>`:''));
  },
  'sync-results':async id=>{await api('/executions/'+id+'/artifacts/sync','POST');closeModal();await handlers.results(id);},
  'delete-file':async id=>{if(confirm(ui("Delete this local file?", "Supprimer ce fichier local ?"))){await api('/artifacts/'+id,'DELETE');closeModal();await handlers.results('');}},
  'archive-project':async id=>{await api('/archive/projects/'+id,'POST'); await refresh();},
  'archive-agent':async id=>{await api('/archive/agents/'+id,'POST'); await refresh();},
  'archive-workflow':async id=>{await api('/archive/workflows/'+id,'POST'); await refresh();},
  'check-connection':async id=>{const result=await api('/connections/'+id+'/check','POST'); await refresh(); toast(result.agent.available ? ui("Agent API verified. Check dashboard status.", "API agent vérifiée. Consultez l’état du dashboard.") : result.agent.error);},
  'agent-model':id=>{const a=state.agents.find(a=>a.id===id);return openModelsPage(a.connection_id,a.profile);},
  'model-refresh':()=>{closeModal();return renderModelsPage(true);},
  'choose-model':chooseCatalogModel,'more-models':()=>{modelPageLimit+=24;renderModelCatalog();},
  'model-test':startModelTest,'clear-model-tests':clearModelTests,'test-status':pollModelTest,'stop-model-test':stopModelTest,
  'provider-panel':providerPanel,'new-credential':newCredential,'test-credential':()=>credentialAction('test'),
  'oauth-start':oauthStart,'oauth-status':oauthStatus,'oauth-cancel':oauthCancel,
  'remove-credential':removeCredential,'oauth-disconnect':oauthDisconnect,
  'list-profiles':async id=>showData(ui("Hermes profiles", "Profils Hermes"),await api('/connections/'+id+'/profiles')),
  'list-models':id=>openModelsPage(id,'default'),
  'agent-detail':openAgentDetail,'agent-test':openAgentTest,'refresh-agent-tests':refreshAgentTests,'stop-agent-test':stopAgentTest,
  'agent-memory':async id=>showData(ui("Memory reported by Hermes", "Mémoire exposée par Hermes"),await api('/agents/'+id+'/memory')),
  'launch-task':async id=>{const e=await api('/tasks/'+id+'/launch','POST',undefined,crypto.randomUUID()); await refresh(false); location.hash='executions/'+e.id;},
  'task-history':async id=>{const related=await api('/tasks/'+id+'/history');modal(ui("Task history", "Historique de la tâche"),related.length ? related.map(e=>`<div class="row"><a href="#executions/${e.id}" data-action="close-modal">${escape(e.name)} · ${date(e.created_at)} ↗</a>${badge(e.status)}</div>`).join('') : `<p class="subtitle">${ui("No attempts for this task.", "Aucune tentative pour cette tâche.")}</p>`);},
  'new-workflow':()=>{location.href='/editor#/nouveau';},'launch-workflow':launchWorkflow,
  'publish-workflow':async id=>{const version=await api('/workflows/'+id+'/publish','POST'); await refresh(); toast('Version '+version.number+` ${ui("published and locked.", "publiée et immuable.")}`);},
  'duplicate-workflow':async id=>{await api('/workflows/'+id+'/duplicate','POST'); await refresh();},
  'load-skills':loadSkills,
  'new-custom-skill':newCustomSkill,'preview-custom-skill':previewCustomSkill,
  'new-skill':newSkill,
  'new-repository-skills':newRepositorySkills,'repository-discover':discoverRepositorySkills,'repository-open':openRepositoryBatch,
  'repository-select':value=>{$$('[name="repository_item"]:enabled',repositoryContext.form).forEach(input=>input.checked=value==='1');repositoryContext.form.elements.repository_reviewed.checked=false;updateRepositorySelection();},
  'preview-skill':loadSkillPreview,
  'skill-content':async id=>showData('SKILL.md · '+id,(await skillAction('content',id)).result),
  'skill-toggle':async id=>{const hidden=$$('[data-enabled]').find(e=>e.dataset.enabled===id);await skillAction('toggle',id,{enabled:hidden.value!=='1'});await loadSkills();},
  'skill-uninstall':id=>modal(ui("Uninstall from profile", "Désinstaller du profil"),`<p>${ui("Remove", "Retirer")} <strong>${escape(id)}</strong> ${ui("from the selected profile? Agent Studio keeps shared files.", "du profil sélectionné ? Les fichiers partagés ne sont pas supprimés par Agent Studio.")}</p>${button(ui("Uninstall from profile", "Désinstaller du profil"),'confirm-uninstall',id)}`),
  'confirm-uninstall':async id=>{const result=await skillAction('uninstall',id);showData(ui("Uninstall requested · verify outcome", "Désinstallation demandée · résultat à vérifier"),result);},
  'stop-execution':async id=>{const result=await api('/executions/'+id+'/stop','POST');await executionDetail(id,false);toast(result.ok ? ui("Stop requested.", "Arrêt demandé.") : ui("Partially stopped. Some outcomes still need verification.", "Arrêt partiel : certaines issues restent à réconcilier."));},
  'stop-attempt':async id=>{await api('/attempts/'+id+'/control','POST',{action:'stop'});await executionDetail(route()[1],false);},
  'retry':async id=>{await api('/attempts/'+id+'/retry','POST');await executionDetail(route()[1],false);},
  'steer':id=>modal(ui("Send instruction", "Transmettre une instruction"),form('steer-form',area('input',ui("Additional instruction", "Instruction supplémentaire"),'',true),ui("Send", "Transmettre"),`data-id="${id}"`)),
  'approve':id=>approval(id,'once'),'deny':id=>approval(id,'deny'),
  'question-choice':async(id,element)=>{const field=$(`.question-form[data-question="${CSS.escape(id)}"] textarea`);if(!field) return;field.value=element.dataset.choice;questionDrafts.set(id,field.value);field.focus();},
  'question-cancel':async id=>{if(!confirm(ui("Dismiss this question? The agent will receive no reply.", "Abandonner cette question ? L’agent ne recevra pas de réponse."))) return;await api('/questions/'+id+'/cancel','POST');questionDrafts.delete(id);await refreshQuestionView();},
  'session':async id=>showData(ui("Hermes conversation", "Conversation Hermes"),await api('/sessions/'+id+'/messages')),
  'audit':async()=>showData(ui("Audit log", "Journal d’audit"),await api('/audit'))
};
async function approval(id,choice) { const p=currentDetail.approvals.find(p=>p.id===id); if(p.kind==='studio') await api('/approvals/'+id+'/'+choice,'POST'); else await api('/attempts/'+p.attempt_id+'/control','POST',{action:'approval',choice,request_id:p.remote_request_id}); await executionDetail(route()[1],false); }
document.addEventListener('click',async event=>{ const element=event.target.closest('[data-action]');if(!element) return; if(element.tagName==='BUTTON') event.preventDefault(); const action=handlers[element.dataset.action]; if(!action) return; element.disabled=true; try { await action(element.dataset.id,element); } catch(error) { toast(error.message); } finally { element.disabled=false; } });
document.addEventListener('input',event=>{if(event.target.name==='repository_source' && event.target.closest('#repository-skill-form')) {const ctx=repositoryContext;ctx.sequence++;ctx.batch=null;ctx.form.elements.repository_reviewed.checked=false;ctx.form.elements.repository_reviewed.disabled=true;$('#repository-items',ctx.form).textContent='';updateRepositorySelection();}if(event.target.name==='identifier' && event.target.closest('#skill-form')) {invalidateSkillPreview(event.target.form);const error=$('.form-error',event.target.form);error.hidden=true;}if(event.target.id==='agent-skill-search') {const query=event.target.value.toLowerCase();$$('[data-skill-search]').forEach(el=>el.hidden=!el.dataset.skillSearch.includes(query));}if(event.target.id==='model-search') {modelPageLimit=24;renderModelCatalog();} if(['project-search','skill-search'].includes(event.target.id)){const query=event.target.value.toLowerCase();$$('[data-search]').forEach(card=>card.hidden=!card.dataset.search.includes(query));}});
document.addEventListener('change',event=>{if(['repository_item','repository_reviewed'].includes(event.target.name)) {if(event.target.name==='repository_item') repositoryContext.form.elements.repository_reviewed.checked=false;updateRepositorySelection();}if(event.target.name==='reviewed' && event.target.closest('#skill-form')) {const editor=event.target.form;const preview=$('#skill-preview',editor);$('[type="submit"]',editor).disabled=!(event.target.checked && preview.dataset.source===editor.elements.identifier.value.trim() && preview.dataset.agentId===$('[name="skill-agent"]').value);}if(event.target.closest('#agent-form') && ['connection_id','profile','create_remote'].includes(event.target.name)) loadNewAgentOptions().catch(e=>toast(e.message));if(event.target.name==='selected_skill') updateAgentSkillCount();if(event.target.name==='model-connection') {modelPageConnection=event.target.value;modelPageProfile='default';renderModelsPage().catch(e=>toast(e.message));} if(event.target.name==='model-profile') {modelPageProfile=event.target.value;renderModelsPage().catch(e=>toast(e.message));} if(event.target.name==='model-provider') {modelPageLimit=24;renderModelCatalog();} if(event.target.name==='skill-agent') loadSkills().catch(e=>toast(e.message));});
document.addEventListener('submit',async event=>{
  event.preventDefault();const target=event.target, data=Object.fromEntries(new FormData(target)), error=$('.form-error',target), submit=$('[type="submit"]',target); if(error) error.hidden=true; submit.disabled=true;
  try {
    if(target.id==='agent-model-form') {await saveAgentModel(target);return;}
    if(target.id==='agent-skills-form') {await saveAgentSkills(target);return;}
    if(target.id==='agent-test-form') {await submitAgentTest(target);return;}
    if(target.classList.contains('question-form')) {await answerQuestion(target);return;}
    if(target.id==='model-form') { await saveModel(target); return; }
    if(target.id==='credential-form') { await credentialAction('save'); return; }
    if(target.id==='login-form') { await api('/login','POST',data); await refresh(); return; }
    if(target.id==='hermes-settings') {
      await api('/settings/hermes','PUT',{...data,auto_sync:target.elements.auto_sync.checked});
      closeModal();await refresh();toast(ui("Hermes connection saved.", "Connexion Hermes enregistrée."));return;
    }
    if(target.id==='connection-form') await api('/connections','POST',data);
    else if(target.id==='project-form') await api('/projects','POST',{...data,git_url:data.git_url || null});
    else if(target.id==='agent-form') {await createConfiguredAgent(target,data);return;}
    else if(target.id==='task-form') await api('/projects/'+target.dataset.project+'/tasks','POST',data);
    else if(target.id==='instructions-form') await api('/agents/'+target.dataset.id+'/instructions','PUT',data);
    else if(target.id==='workflow-launch-form') {
      const ids=new FormData(target).getAll('project_id'); if(!ids.length) throw new Error(ui("Select at least one project.", "Sélectionnez au moins un projet."));
      const execution=await api('/versions/'+data.version_id+'/launch','POST',{project_ids:ids,parameters:JSON.parse(data.parameters)},crypto.randomUUID()); closeModal(); await refresh(false); location.hash='executions/'+execution.id; return;
    } else if(target.id==='custom-skill-form') {
      const result=await api('/skills/custom','POST',{...data,category:data.category.trim() || null});
      selectedSkillAgent=data.agent_id;
      customSkillNotice={message:result.verified ? `${ui("Skill “", "Compétence «")} ${result.name} ${ui("” created and verified.", "» créée et vérifiée.")}` : `${ui("Hermes confirmed creation of “", "Création de «")} ${result.name} ${ui("”.", "» confirmée par Hermes.")}`,warning:result.warning};
      closeModal(); await refresh(); return;
    } else if(target.id==='repository-skill-form') {
      await startRepositorySkills(target);return;
    } else if(target.id==='skill-form') {
      await installReviewedSkill(target);return;
    } else if(target.id==='steer-form') await api('/attempts/'+target.dataset.id+'/control','POST',{action:'steer',input:data.input});
    closeModal(); await refresh(); toast(ui("Saved.", "Enregistré."));
  } catch(exc) { if(error) {error.textContent=exc.message;error.hidden=false;} else toast(exc.message); }
  finally { submit.disabled=false; }
});
document.addEventListener('input',event=>{const form=event.target.closest?.('.question-form');if(form && event.target.name==='answer') questionDrafts.set(form.dataset.question,event.target.value);});
window.addEventListener('hashchange',()=>{renderNav();renderPage().catch(e=>toast(e.message));});
setInterval(()=>{if(!state || $('#modal').open || refreshing) return;const [page,id]=route();if(page==='executions' && id) executionDetail(id,false).catch(()=>{});},5000);
renderNav();refresh().catch(error=>{if(!$('#login-form')) main.innerHTML=`<div class="error">${escape(error.message)}</div>${button(ui("Retry", "Réessayer"),'refresh')}`;});
