// End-to-end read-only check against the deployed Studio and Hermes resolver.
import fs from 'node:fs';
import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const config=Object.fromEntries(fs.readFileSync('.env','utf8').split('\n').filter(s=>s && !s.startsWith('#')).map(s=>{const i=s.indexOf('=');return [s.slice(0,i),s.slice(i+1)];}));
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined,headless:true,args:['--no-sandbox']});
try {
  const page=await browser.newPage({baseURL:process.env.STUDIO_TEST_URL || 'http://127.0.0.1:3010'});
  let installs=0;
  await page.route('**/api/skills/actions',async route=>{
    if(route.request().postDataJSON().action!=='preview') {installs++;await route.abort();return;}
    await route.continue();
  });
  await page.addInitScript(() => localStorage.setItem('agent-studio.language', 'fr'));
  await page.goto('/');
  await page.getByLabel('Mot de passe de l’application').fill(config.STUDIO_PASSWORD);
  await page.getByRole('button',{name:'Ouvrir mon espace'}).click();
  await page.getByRole('heading',{name:'Les projets prennent vie.'}).waitFor();
  const state=await (await page.request.get('/api/state')).json();
  const agent=state.agents.find(a=>a.profile==='developpeur');assert.ok(agent);
  await page.getByRole('link',{name:'Skills',exact:true}).click();
  await page.getByLabel('Profil concerné').selectOption(agent.id);
  await page.getByRole('button',{name:'Installer depuis GitHub',exact:true}).click();
  await page.getByLabel('Source GitHub').fill('https://github.com/jakubkrehel/skills/blob/main/skills/better-interface/SKILL.md');
  const responsePromise=page.waitForResponse(r=>r.url().endsWith('/api/skills/actions') && r.request().method()==='POST',{timeout:60000});
  const start=Date.now();
  await page.getByRole('button',{name:'Lire l’aperçu',exact:true}).click();
  const response=await responsePromise;
  assert.equal(response.status(),200);
  const {result}=await response.json();
  assert.equal(result.name,'better-interface');
  assert.ok(result.skill_md.length>100);
  assert.ok(result.files.includes('review-format.md'));
  await page.locator('#skill-preview').filter({hasText:'review-format.md'}).waitFor();
  assert.equal(await page.getByRole('checkbox',{name:'J’ai vérifié la source et l’aperçu.'}).isChecked(),false);
  assert.equal(await page.getByRole('button',{name:'Demander l’installation'}).isDisabled(),true);
  assert.equal(installs,0);
  console.log(JSON.stringify({live_preview:'ok',name:result.name,source:result.source,files:result.files,seconds:(Date.now()-start)/1000,installations:installs}));
} finally {await browser.close();}
