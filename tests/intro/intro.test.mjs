import test from 'node:test';
import assert from 'node:assert/strict';
import {appHarness,until} from '../helpers/app-harness.mjs';

test('Lege installatie bereikt de echte kennismaking', async t => {
  const app = await appHarness({ firstRun: true }); t.after(() => app.close());
  const boot = app.boot();
  // Attach rejection handling immediately, then inspect the still-running onboarding.
  let bootError;
  boot.catch(error => { bootError = error; });
  const next = await until(() => app.document.querySelector('.story-continue'));
  next.click();
  await until(() => app.document.querySelector('[data-sharon-intro-form] input'));
  assert.deepEqual(app.errors, []);
  // Onboarding is deliberately left waiting for user input; no fictitious profile saved.
  const initial=(await app.store.get('settings', 'app')).value;
  assert.equal(initial.profile.name,'');
  assert.equal(initial.onboarding.storySeen,false);
  assert.deepEqual(Array.from(initial.home.modules),['environment','locations']);
  assert.equal(bootError, undefined);
});

test('Onboarding toont dezelfde lokale Sharon-ID en laat je zonder account doorgaan', async t => {
  const app = await appHarness({ firstRun: true }); t.after(() => app.close());
  app.boot().catch(() => {});
  (await until(() => app.document.querySelector('.story-continue'))).click();
  const input = await until(() => app.document.querySelector('[data-sharon-intro-form] input'));
  input.value = 'Testpersoon';
  input.form.dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true }));
  (await until(() => app.document.querySelector('[data-intro-identity]'))).click();
  const status = await until(() => {
    const node = app.document.querySelector('[data-intro-person-id]');
    return node?.textContent ? node : null;
  });
  const { ConnectionService } = await app.load('./src/core/connection/ConnectionService.js?v=0.5.12');
  const device = await new ConnectionService(app.store).device();
  assert.equal(status.textContent, device.personId);
  assert.match(device.personId, /^[A-Za-z0-9_-]{12}$/);
  assert.equal(device.registered, false);
  app.document.querySelector('[data-intro-local]').click();
  await until(async () => (await app.store.get('settings', 'app')).value.profile.name === 'Testpersoon');
  assert.equal((await new ConnectionService(app.store).device()).personId, device.personId);
  assert.deepEqual(app.errors, []);
});

test('Schone onboarding zet vanuit een back-up de bestaande serveridentiteit terug', async t => {
  const app = await appHarness({ firstRun: true }); t.after(() => app.close());
  const personId = 'MijnSharon12';
  const deviceToken = 'a'.repeat(43);
  const password = 'een lange, aparte wachtzin';
  const { encryptConnectionBackup } = await app.load('./src/core/connection/ConnectionBackup.js?v=0.5.14');
  const backup = await encryptConnectionBackup({personId, deviceToken}, password);
  app.window.fetch = async (_url, options) => {
    assert.equal(options.headers['X-Log-Access-Token'], deviceToken);
    assert.equal(JSON.parse(options.body).action, 'self');
    return {ok:true,json:async () => ({self:{personId, networkId:'ABCDEFGHIJKL', line:1}})};
  };
  app.boot().catch(() => {});
  (await until(() => app.document.querySelector('.story-continue'))).click();
  const input = await until(() => app.document.querySelector('[data-sharon-intro-form] input'));
  input.value = 'Testpersoon';
  input.form.dispatchEvent(new app.window.Event('submit', {bubbles:true, cancelable:true}));
  const form = await until(() => app.document.querySelector('[data-intro-backup]'));
  Object.defineProperty(form.elements.backup,'files',{value:[{size:backup.length,text:async()=>backup}]});
  form.elements.password.value = password;
  form.dispatchEvent(new app.window.Event('submit',{bubbles:true,cancelable:true}));
  await until(() => form.querySelector('[role="status"]').textContent.includes('teruggezet'));
  const { ConnectionService } = await app.load('./src/core/connection/ConnectionService.js?v=0.5.14');
  assert.equal((await new ConnectionService(app.store).device()).personId, personId);
  app.document.querySelector('[data-intro-local]').click();
  await until(async () => (await app.store.get('settings','app')).value.profile.name === 'Testpersoon');
  assert.deepEqual(app.errors, []);
});

test('Volledig herstel houdt lokale items en voorkeuren uit de back-up', async t => {
  const app = await appHarness({ firstRun: true }); t.after(() => app.close());
  const password = 'een lange, aparte wachtzin';
  const { encryptConnectionBackup } = await app.load('./src/core/connection/ConnectionBackup.js?v=0.5.15');
  const item = {id:'mijn-notitie',type:'note',name:'Mijn lokale notitie'};
  const prefs = {key:'app',value:{profile:{name:'Bewaarde naam'},onboarding:{storySeen:true},home:{modules:['notes']}}};
  const backup = await encryptConnectionBackup({personId:'MijnSharon12',deviceToken:'a'.repeat(43)}, password,
    {objects:[item],tracks:[],settings:[prefs],meta:[]});
  // The test harness normally seeds a sample place. Simulate an empty installation.
  for (const row of await app.store.getAll('objects')) await app.store.delete('objects',row.id);
  app.boot().catch(() => {});
  (await until(() => app.document.querySelector('.story-continue'))).click();
  const input = await until(() => app.document.querySelector('[data-sharon-intro-form] input'));
  input.value = 'Tijdelijke naam';
  input.form.dispatchEvent(new app.window.Event('submit', {bubbles:true,cancelable:true}));
  const form = await until(() => app.document.querySelector('[data-intro-backup]'));
  Object.defineProperty(form.elements.backup,'files',{value:[{size:backup.length,text:async()=>backup}]});
  form.elements.password.value = password;
  form.elements.scope.value = 'full';
  form.dispatchEvent(new app.window.Event('submit',{bubbles:true,cancelable:true}));
  await until(() => form.querySelector('[role="status"]').textContent.includes('lokale gegevens zijn teruggezet'));
  app.document.querySelector('[data-intro-local]').click();
  await until(() => app.document.querySelector('[data-home-manage]'));
  assert.deepEqual(await app.store.get('objects',item.id),item);
  assert.deepEqual(await app.store.get('settings','app'),prefs);
  assert(app.document.querySelector('[data-module="notes"]'));
  assert.deepEqual(app.errors,[]);
});

test('Terugkeer toont de begroeting en het logo samen binnen één seconde', async t => {
  const app = await appHarness();
  t.after(() => app.close());
  const {runReturningIntro} = await app.load('./src/ui/Boot.js');
  const {window, document} = app;
  const brand = document.querySelector('[data-brand-motion]');
  let wait = 0;
  window.setTimeout = (resolve, ms) => { wait += ms; queueMicrotask(resolve); };
  window.requestAnimationFrame = callback => callback();
  window.matchMedia = () => ({matches:false});
  await runReturningIntro(document, window.performance.now(), 'Stefan');
  assert.equal(document.querySelector('.sharon-welcome').textContent, 'Welkom Stefan');
  assert.ok(brand.classList.contains('is-final'));
  assert.ok(wait < 1000, 'geen opeenvolgende wachttijden voor logo en begroeting');

  wait = 0;
  brand.classList.remove('is-final');
  window.matchMedia = () => ({matches:true});
  await runReturningIntro(document, window.performance.now(), 'Stefan');
  assert.equal(wait, 0);
  assert.ok(brand.classList.contains('is-final'));
});
