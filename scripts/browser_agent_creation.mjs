import fs from 'node:fs';
import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const live=process.env.LIVE==='1', base=process.env.STUDIO_TEST_URL || (live ? 'http://127.0.0.1:3010' : 'http://127.0.0.1:3012');
const env=live ? Object.fromEntries(fs.readFileSync('.env','utf8').split('\n').filter(s=>s && !s.startsWith('#')).map(s=>{const i=s.indexOf('=');return [s.slice(0,i),s.slice(i+1)];})) : {};
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined,headless:true,args:['--no-sandbox']});
try {
  const page=await browser.newPage({viewport:{width:1440,height:1000}}), errors=[];
  let associations=0;
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.method()==='POST' && r.url()===base+'/api/agents') associations++;});
  await page.addInitScript(() => localStorage.setItem('agent-studio.language', 'fr'));
  await page.goto(base);
  await page.getByLabel('Mot de passe de l’application').fill(live ? env.STUDIO_PASSWORD : 'browser-test-password-12345');
  await page.getByRole('button',{name:'Ouvrir mon espace'}).click();
  await page.getByRole('heading',{name:'Les projets prennent vie.'}).waitFor();
  const state=await (await page.request.get(base+'/api/state')).json();
  if(!live && !state.connections.length) {
    assert.equal((await page.request.post(base+'/api/connections',{headers:{'X-Studio-Request':'1'},data:{name:'Create QA',agent_url:'http://hermes:8642',dashboard_url:'http://backend:9119'}})).status(),200);
    await page.reload();await page.getByRole('heading',{name:'Les projets prennent vie.'}).waitFor();
  }
  await page.getByRole('link',{name:'Agents',exact:true}).click();
  await page.getByRole('button',{name:'＋ Associer un agent',exact:true}).click();
  await page.getByLabel('Modèle du nouvel agent',{exact:true}).waitFor();
  await page.getByLabel('Créer le profil distant via le dashboard').check();
  const ready=page.getByRole('button',{name:'Associer et configurer',exact:true});
  await ready.waitFor();
  await page.getByLabel('Nom exact du profil',{exact:true}).fill('creation-ui-qa');
  await page.getByLabel('Nom dans Agent Studio',{exact:true}).fill('Agent création QA');
  await page.getByLabel('Nom dans Agent Studio',{exact:true}).blur();
  const picker=page.getByLabel('Modèle du nouvel agent',{exact:true});
  await picker.waitFor();
  assert.ok(await picker.locator('option').count()>1);
  assert.equal(await page.locator('#agent-form').evaluate(form=>form.checkValidity()),true);
  await page.locator('.agent-skill-picker summary').click();
  const checkbox=page.locator('#agent-form input[name="selected_skill"]:enabled').first();
  await checkbox.waitFor();
  const bulkInputs=page.locator('#agent-form input[name="selected_skill"]');
  const bulkOriginal=await bulkInputs.evaluateAll(inputs=>inputs.map(input=>input.checked));
  await page.getByRole('searchbox',{name:'Filtrer les compétences du profil',exact:true}).fill('masquer-toutes-les-competences-qa');
  await page.getByRole('button',{name:'Tout sélectionner',exact:true}).click();
  assert.equal(await page.locator('#agent-form input[name="selected_skill"]:enabled:not(:checked)').count(),0);
  await page.getByRole('button',{name:'Tout désélectionner',exact:true}).click();
  assert.equal(await page.locator('#agent-form input[name="selected_skill"]:enabled:checked').count(),0);
  await bulkInputs.evaluateAll((inputs,values)=>inputs.forEach((input,index)=>{input.checked=values[index];input.dispatchEvent(new Event('change',{bubbles:true}));}),bulkOriginal);
  await page.getByRole('searchbox',{name:'Filtrer les compétences du profil',exact:true}).fill('');
  if(!live) {
    await picker.selectOption('second-model');await checkbox.uncheck();
    let warned=false;
    await page.route('**/api/connections/*/model',async route=>{
      if(!warned && route.request().method()==='PUT') {warned=true;await route.fulfill({json:{ok:false,confirm_required:true,message:'Confirmez le modèle coûteux (double explicite).'}});}
      else await route.continue();
    });
    await ready.click();
    await page.locator('#agent-form .form-error').filter({hasText:'L’agent est associé.'}).waitFor();
    assert.equal(associations,1);
    await page.getByLabel('Confirmer si Hermes signale un modèle coûteux').check();
    await page.getByRole('button',{name:'Terminer la configuration',exact:true}).click();
    await page.getByRole('heading',{name:'Agent création QA',exact:true}).waitFor();
    assert.equal(associations,1);
    const card=page.locator('#content .card').filter({has:page.getByRole('heading',{name:'Agent création QA',exact:true})});
    await card.getByRole('button',{name:'Configurer →',exact:true}).click();
    assert.equal(await page.getByLabel('Modèle de l’agent',{exact:true}).inputValue(),'second-model');
    await page.locator('.agent-skill-picker summary').click();
    assert.equal(await page.locator('#agent-skills-form input[name="selected_skill"]').first().isChecked(),false);
  }
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  fs.mkdirSync('/tmp/agent-studio-qa',{recursive:true});
  await page.screenshot({path:'/tmp/agent-studio-qa/'+(live ? 'live-agent-creation' : 'agent-creation')+'.png'});
  assert.deepEqual(errors,[]);
  if(live) assert.equal(associations,0);
  console.log(live ? 'Live agent creation form passed: model and skill dropdowns, new-profile mode and mobile. No association or remote modification.' : 'Agent creation UI passed: model/skills selection, native profile creation, partial configuration recovery without duplicate association, persistent model/skills and mobile. Explicit double.');
} finally {await browser.close();}
