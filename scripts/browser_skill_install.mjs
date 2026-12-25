// UI regression test: mocked skill previews, no skill installation.
import fs from 'node:fs';
import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const config=Object.fromEntries(fs.readFileSync('.env','utf8').split('\n').filter(s=>s && !s.startsWith('#')).map(s=>{const i=s.indexOf('=');return [s.slice(0,i),s.slice(i+1)];}));
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined,headless:true,args:['--no-sandbox']});
try {
  const page=await browser.newPage({baseURL:process.env.STUDIO_TEST_URL || 'http://127.0.0.1:3010'});
  // Test local edits before deployment as well as the deployed backend.
  await page.route('**/assets/app.js',r=>r.fulfill({contentType:'text/javascript',body:fs.readFileSync('static/app.js','utf8')}));
  let pending=null, installs=0;
  await page.route('**/api/skills/actions',async route=>{
    const body=route.request().postDataJSON();
    if(body.action!=='preview') {installs++;await route.abort();return;}
    if(body.identifier.endsWith('/slow')) {
      pending=route;return;
    }
    if(body.identifier.endsWith('/main')) {await route.fulfill({status:404,json:{detail:'Aucun SKILL.md à la racine de ce dépôt.'}});return;}
    if(body.identifier.endsWith('/empty')) {await route.fulfill({json:{result:{name:'empty'}}});return;}
    await route.fulfill({json:{result:{name:'better-interface',skill_md:'# Aperçu explicite de test',files:['SKILL.md']}}});
  });
  await page.addInitScript(() => localStorage.setItem('agent-studio.language', 'fr'));
  await page.goto('/');
  await page.getByLabel('Mot de passe de l’application').fill(config.STUDIO_PASSWORD);
  await page.getByRole('button',{name:'Ouvrir mon espace'}).click();
  await page.getByRole('heading',{name:'Les projets prennent vie.'}).waitFor();
  await page.getByRole('link',{name:'Skills',exact:true}).click();
  await page.getByRole('button',{name:'Installer depuis GitHub',exact:true}).click();
  const source=page.getByLabel('Source GitHub'), reviewed=page.getByRole('checkbox',{name:'J’ai vérifié la source et l’aperçu.'}), submit=page.getByRole('button',{name:'Demander l’installation'});
  assert.equal(await reviewed.isDisabled(),true);assert.equal(await submit.isDisabled(),true);
  await source.fill('https://github.com/jakubkrehel/skills/tree/main');
  await page.getByRole('button',{name:'Lire l’aperçu',exact:true}).click();
  await page.locator('#skill-form .form-error').filter({hasText:'Aperçu non chargé'}).waitFor();
  assert.equal(await reviewed.isDisabled(),true);assert.equal(await submit.isDisabled(),true);
  await source.fill('https://github.com/jakubkrehel/skills/blob/main/skills/better-interface/SKILL.md');
  await page.getByRole('button',{name:'Lire l’aperçu',exact:true}).click();
  await page.locator('#skill-preview').filter({hasText:'Aperçu explicite de test'}).waitFor();
  await reviewed.check();assert.equal(await submit.isEnabled(),true);
  await source.fill('https://github.com/example/skills/tree/main/slow');
  assert.equal(await submit.isDisabled(),true);assert.equal(await reviewed.isChecked(),false);
  await page.getByRole('button',{name:'Lire l’aperçu',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#skill-preview')?.textContent==='Chargement de l’aperçu…');
  await source.fill('https://github.com/example/skills/tree/main/empty');
  assert.ok(pending);await pending.fulfill({json:{result:{skill_md:'# Late stale preview'}}});
  await page.getByRole('button',{name:'Lire l’aperçu',exact:true}).click();
  await page.locator('#skill-form .form-error').filter({hasText:'Aucun SKILL.md lisible'}).waitFor();
  assert.equal(await reviewed.isDisabled(),true);assert.equal(await submit.isDisabled(),true);
  assert.equal(installs,0);
  console.log('Skill preview UI passed: inline errors, confirmation gating, source changes, stale response and missing SKILL.md. No installation.');
} finally {await browser.close();}
