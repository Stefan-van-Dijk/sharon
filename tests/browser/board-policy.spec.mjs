import {test,expect} from '@playwright/test';
import {createServer} from 'node:http';
import {readFileSync,existsSync} from 'node:fs';
import {resolve,sep} from 'node:path';
const version=JSON.parse(readFileSync('package.json')).version;
const appStyles=readFileSync('index.html','utf8').match(/<style>([\s\S]*?)<\/style>/)[1];
let server,base;
test.beforeAll(async()=>{
  const root=resolve('_site');
  server=createServer((req,res)=>{
    const path=new URL(req.url,'http://local').pathname;
    if(path==='/fixture.html'){res.setHeader('Content-Type','text/html');res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Board test</title>');return;}
    if(['/maplibre-test.mjs','/maplibre-test-worker.mjs','/maplibre-gl-shared.mjs'].includes(path)){
      const name=path.includes('shared')?'maplibre-gl-shared.mjs':path.includes('worker')?'maplibre-gl-worker.mjs':'maplibre-gl.mjs';
      const file=resolve('node_modules/maplibre-gl/dist',name);
      res.setHeader('Content-Type','text/javascript');res.end(readFileSync(file));return;
    }
    const file=resolve(root,'.'+path);
    if(!file.startsWith(root+sep)||!existsSync(file)){res.writeHead(404).end();return;}
    res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'application/octet-stream');
    res.end(readFileSync(file));
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));base=`http://127.0.0.1:${server.address().port}`;
});
test.afterAll(async()=>{if(server)await new Promise(r=>server.close(r));});

test('full environment rail exposes a physically tappable shop control while the map is starting',async({page})=>{
  await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
  await page.goto(base+'/fixture.html');
  await page.addStyleTag({content:appStyles});
  await page.evaluate(async version=>{
    document.body.innerHTML='<div class="app-stage is-environment" data-view="detail" style="--sharon-header-safe-top:47px"><div class="app-frame"><header class="app-header"><button class="persistent-brand-button">Sharon</button><div class="app-header-actions"></div></header><div class="app-view"><main id="host"></main></div></div></div>';
    const {openEnvironmentView}=await import('/src/ui/EnvironmentMapLibre.js?v='+version);
    const root=document.querySelector('#host');
    const headerActions=document.querySelector('.app-header-actions');
    window.stopEnvironment=openEnvironmentView(root,{headerActions,store:{get:async()=>null},events:{on:()=>()=>{}},location:{latest:null},loadRenderer:()=>new Promise(()=>{})});
    const position=root.querySelector('[data-readout-position]');
    for(const [type,x] of [['touchstart',240],['touchend',140]]){
      const event=new Event(type,{bubbles:true,cancelable:true});
      Object.defineProperties(event,{touches:{value:type==='touchstart'?[{clientX:x,clientY:100}]:[]},changedTouches:{value:[{clientX:x,clientY:100}]}});
      position.dispatchEvent(event);
    }
  },version);
  const topControls=page.locator('.app-header-actions button');
  await expect(topControls).toHaveCount(2);
  const geometry=await topControls.evaluateAll(controls=>{
    const view=document.querySelector('.app-view');
    const map=document.querySelector('.environment-view');
    return {
      sharedBackdropAbsent:getComputedStyle(view,'::after').content==='none',
      mapBackdropAbsent:getComputedStyle(map,'::after').content==='none',
      controlsOutsideMap:controls.every(control=>!map.contains(control)),
      controlsUnfiltered:controls.every(control=>getComputedStyle(control).filter==='none'),
      controlsReachable:controls.every(control=>{
        const box=control.getBoundingClientRect();
        return control.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
      })
    };
  });
  expect(geometry).toEqual({
    sharedBackdropAbsent:true,mapBackdropAbsent:true,
    controlsOutsideMap:true,controlsUnfiltered:true,controlsReachable:true
  });
  const button=page.locator('[data-chain-toggle]');
  await expect(button).toBeVisible();
  await expect.poll(()=>button.evaluate(el=>{const r=el.getBoundingClientRect();return document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===el;})).toBe(true);
  for(const pressed of ['true','false','true']){await button.tap();await expect(button).toHaveAttribute('aria-pressed',pressed);}
  await page.evaluate(()=>window.stopEnvironment());
});

test('full environment loads real map renderer and discovers shops after a mobile tap',async({page})=>{
  const versionId='v1-'+'a'.repeat(24);
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin===base)return route.continue();
    if(url.hostname==='tiles.openfreemap.org'&&url.pathname==='/planet')return route.fulfill({status:200,headers:{'access-control-allow-origin':'*'},json:{tilejson:'2.2.0',tiles:['https://tiles.openfreemap.org/{z}/{x}/{y}.pbf'],minzoom:0,maxzoom:14}});
    if(url.hostname==='tiles.openfreemap.org')return route.fulfill({status:204,headers:{'access-control-allow-origin':'*'}});
    if(url.hostname==='sharon.life'&&url.pathname.endsWith('/chains.php')){
      const input=JSON.parse(route.request().postData()||'{}');
      const data=input.action==='catalog'?{schema:1,version:versionId,chains:[]}:{schema:1,version:versionId,coverage:'WORLD',points:[['shoptest0001','',4892000,52373000,'Testwinkel','node/123']],truncated:false};
      return route.fulfill({status:200,headers:{'access-control-allow-origin':'*'},json:data});
    }
    return route.abort();
  });
  await page.goto(base+'/fixture.html');
  await page.addStyleTag({content:appStyles});
  await page.addStyleTag({path:resolve('node_modules/maplibre-gl/dist/maplibre-gl.css')});
  await page.evaluate(async version=>{
    document.body.innerHTML='<div class="app-stage is-environment" data-view="detail"><div class="app-frame"><div class="app-view"><main id="host"></main></div></div></div>';
    const [{openEnvironmentView},{ObjectStore},{InformationFeedbackService},{environmentIdForPoint},lib]=await Promise.all([
      import('/src/ui/EnvironmentMapLibre.js?v='+version),import('/src/core/storage/ObjectStore.js?v='+version),
      import('/src/core/information/InformationFeedbackService.js?v='+version),import('/src/core/location/EnvironmentIdentifier.js?v='+version),import('/maplibre-test.mjs')]);
    const store=await new ObjectStore().open();
    const point={lat:52.373,lng:4.892};
    const row=['branch000001','node/1',environmentIdForPoint(point,6),52373000,4892000,'Bestaande winkel','Voorbeeldstraat','active',1,'2026-11-05T00:00:00Z',''];
    await store.setMeta('chains.local.v1',{schema:1,chains:{Q1653985:{version:'v1-'+'a'.repeat(24),rows:[row],lastCheckedAt:Date.now(),coverage:'NL'}}});
    await store.put('objects',{id:'card00000001',type:'card',name:'Testpas',chainId:'Q1653985',cardKind:'loyalty'});
    const feedback=new InformationFeedbackService(store,{device:async()=>({personId:'person000001',registered:false}),request:async()=>{throw Error('Offline');}});
    window.stopFeedback=feedback.start(window);await feedback.ready;
    const renderer={...lib,Map:class extends lib.Map{constructor(options){super(options);window.testMap=this;}},setWorkerUrl:()=>lib.setWorkerUrl(location.origin+'/maplibre-test-worker.mjs')};
    const root=document.querySelector('#host');
    window.stopEnvironment=openEnvironmentView(root,{store,events:{on:()=>()=>{},emit(){}},location:{latest:{lat:52.373,lng:4.892}},loadRenderer:async()=>renderer});
    const position=root.querySelector('[data-readout-position]');
    for(const [type,x] of [['touchstart',240],['touchend',140]]){
      const event=new Event(type,{bubbles:true,cancelable:true});
      Object.defineProperties(event,{touches:{value:type==='touchstart'?[{clientX:x,clientY:100}]:[]},changedTouches:{value:[{clientX:x,clientY:100}]}});
      position.dispatchEvent(event);
    }
  },version);
  await expect.poll(()=>page.evaluate(()=>Boolean(window.testMap?.getSource('sharon-chain-branches'))),{timeout:20000}).toBe(true);
  await expect.poll(()=>page.locator('[data-chain-filter] option').count()).toBeGreaterThan(1);
  const button=page.locator('[data-chain-toggle]');
  for(const pressed of ['true','false','true']){await button.tap();await expect(button).toHaveAttribute('aria-pressed',pressed);}
  await expect(page.locator('[data-places-list]')).toContainText('Testwinkel',{timeout:15000});
  await page.evaluate(()=>{window.stopEnvironment();window.stopFeedback();});
});
async function open(page,owner=true){
  await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
  await page.goto(base+'/fixture.html');
  await page.evaluate(async({version,owner})=>{
    const {ObjectStore}=await import('/src/core/storage/ObjectStore.js?v='+version);
    const {InformationFeedbackService}=await import('/src/core/information/InformationFeedbackService.js?v='+version);
    const {openBoardViewer}=await import('/src/ui/BoardViewer.js?v='+version);
    const store=await new ObjectStore().open();
    new InformationFeedbackService(store,{device:async()=>({personId:'abcdefghijkl',self:{line:owner?0:1}}),request:async()=>{throw Error('Offline fixture');}}).start(window);
    window.nextCount=0;
    window.closeBoard=openBoardViewer({id:'Q42',geometry:{coordinates:[5,52]},properties:{wikidata:'Q42',title:'Testboard',url:'https://nl.wikipedia.org/?curid=42'}},{onNext:()=>window.nextCount++});
  },{version,owner});
  await expect(page.getByRole('button',{name:'Vind ik leuk',exact:true})).toBeEnabled();
  if(owner)await expect(page.locator('[data-policy-swipe]')).toHaveCount(1);
}
async function swipe(page,selector,dx=-130){
  await page.locator(selector).evaluate((target,dx)=>{
    for(const [type,x] of [['touchstart',220],['touchmove',220+dx],['touchend',220+dx]]){
      // WebKit exposes Touch but does not allow constructing it.
      const touch={identifier:1,target,clientX:x,clientY:300};
      const event=new Event(type,{bubbles:true,cancelable:true});
      Object.defineProperties(event,{touches:{value:type==='touchend'?[]:[touch]},changedTouches:{value:[touch]}});
      target.dispatchEvent(event);
    }
  },dx);
}
test('footer swipe stays on board; Escape dismisses editor only; close removes editor',async({page})=>{
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await open(page);
  await swipe(page,'.sh-board-footer');
  await expect(page.getByRole('dialog',{name:'Relevantie beheren',exact:true})).toBeVisible();
  await page.waitForTimeout(300); // Allow an erroneous deck navigation timer to fire.
  expect(await page.evaluate(()=>window.nextCount)).toBe(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('.sh-board-owner-policy-overlay')).toHaveCount(0);
  await expect(page.locator('.sh-board-overlay')).toHaveCount(1);
  await swipe(page,'.sh-board-footer');
  await page.evaluate(()=>window.closeBoard());
  await expect(page.locator('.sh-board-owner-policy-overlay')).toHaveCount(0);
  expect(errors).toEqual([]);
});
test('non-owner cannot open relevance management',async({page})=>{
  await open(page,false);await swipe(page,'.sh-board-footer');
  await expect(page.locator('.sh-board-owner-policy-overlay')).toHaveCount(0);
});

test('sharing opens QR automatically, reuses it and supports touch dragging and centered edge handles',async({page,browserName})=>{
  await open(page);
  const statusStyles=[...readFileSync('index.html','utf8').matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(match=>match[1]).join('\n');
  await page.addStyleTag({content:statusStyles});
  let remote=null,uploads=0;
  await page.route('https://sharon.life/log/api/connections.php',async route=>{
    const input=route.request().postDataJSON();
    if(input.action==='share-publish'){
      remote=input;uploads++;await route.fulfill({status:200,json:{ok:true}});
    }else if(input.action==='share-read'){
      await route.fulfill(remote?{status:200,json:{payload:remote.payload}}:{status:410,json:{error:'share_unavailable'}});
    }else if(input.action==='share-ack'){if(remote?.id===input.id)remote=null;await route.fulfill({status:200,json:{ok:true}});}else await route.abort();
  });
  await page.evaluate(async version=>{
    window.closeBoard();
    const {ObjectStore}=await import('/src/core/storage/ObjectStore.js?v='+version);
    const {openCardsView}=await import('/src/ui/CardsView.js?v='+version);
    const store=await new ObjectStore().open();
    await store.setMeta('connection.contacts.log-json.v1',[{personId:'AlphaUser001',chatId:'AlphaChat001',name:'Anna'},...Array.from({length:8},(_,i)=>({personId:'PersonTest0'+i,chatId:'ChatTest000'+i,name:'Persoon '+i}))]);
    await store.put('objects',{id:'PrivateHome1',type:'location',data:{title:'Winkel',coordinates:{lat:52,lng:5}}});
    await store.put('objects',{id:'PrivateCard1',type:'card',name:'Testpas met een langere titel',color:'#d12b54',locationId:'PrivateHome1',cardKind:'loyalty',codeFormat:'',codeValue:'',fields:[]});
    const root=document.createElement('main');const headerActions=document.createElement('div');document.body.append(headerActions,root);
    await openCardsView(root,{store,location:{latest:null},events:{on:()=>()=>{},emit(){}},setTitle(){},headerActions});
  },version);
  await page.evaluate(()=>{window.shareTearSeen=false;document.addEventListener('animationstart',e=>{if(e.animationName==='sh-share-ticket-tear')window.shareTearSeen=true;});});
  const moduleToolbar=await page.locator('main .sh-list-controls').evaluate(el=>{const box=el.getBoundingClientRect(),sort=el.querySelector('.sh-card-sort-icons').getBoundingClientRect();return {width:box.width,divider:sort.left-box.left,icon:getComputedStyle(el.querySelector('svg')).width,alphaHeight:el.querySelector('[data-list-sort="alpha"] span').getBoundingClientRect().height};});
  expect(Math.abs(moduleToolbar.divider-moduleToolbar.width/2)).toBeLessThan(1);expect(moduleToolbar.icon).toBe('17px');expect(moduleToolbar.alphaHeight).toBeLessThan(20);
  await page.locator('[data-swipe-share]').evaluate(button=>button.click());
  await expect(page.locator('[data-share-qr-code] svg')).toBeVisible();
  await expect(page.locator('[data-qr-status]')).toContainText('Deling 7 dagen geldig');
  await expect.poll(()=>page.locator('.sh-share-board-info').evaluate(el=>el.scrollTop)).toBeGreaterThan(40);
  await expect(page.locator('.sh-share-board-info')).toHaveCSS('border-top-style','none');
  expect(await page.evaluate(()=>window.shareTearSeen)).toBe(false);
  const toolbarGeometry=await page.locator('[data-share-toolbar] .sh-list-controls').evaluate(el=>{const box=el.getBoundingClientRect(),sort=el.querySelector('.sh-card-sort-icons').getBoundingClientRect(),alpha=el.querySelector('[data-list-sort="alpha"]'),glyph=el.querySelector('[data-list-sort="recent"] svg');return {divider:sort.left-box.left,width:box.width,alphaLines:alpha.querySelector('span').getBoundingClientRect().height,iconWidth:glyph.getBoundingClientRect().width};});
  expect(Math.abs(toolbarGeometry.divider-toolbarGeometry.width/2)).toBeLessThan(1);
  expect(toolbarGeometry.alphaLines).toBeLessThan(20);expect(toolbarGeometry.iconWidth).toBeLessThanOrEqual(18);
  await expect(page.locator('.sh-share-fixed')).toHaveCSS('margin-bottom','2px');
  expect(await page.locator('.sh-share-fixed').evaluate(el=>getComputedStyle(el).boxShadow)).not.toBe('none');

  await page.locator('.sh-share-board-info').evaluate(el=>el.scrollTop=0);

  await expect(page.locator('[data-share-person-panel]')).toBeVisible();
  await expect(page.locator('[data-share-person-toggle]')).toHaveCount(0);
  await expect(page.locator('[data-deck-grab] [data-deck-icon]')).toBeHidden();
  await expect(page.locator('[data-deck-grab] [data-deck-start]')).toBeHidden();
  await expect(page.locator('.sh-share-side-left')).toHaveCSS('writing-mode','vertical-rl');
  await expect(page.locator('[data-share-person-panel]')).toBeVisible();
  await expect(page.locator('[data-sharing-state="online"]')).toHaveCount(1);
  const dot=page.locator('.sh-sharing-dot');
  await expect(dot).toHaveText('');
  await expect(dot).toHaveCSS('width','9px');
  await expect(dot).toHaveCSS('height','9px');
  await expect(dot).toHaveCSS('background-color','rgb(73, 209, 125)');
  await expect(dot).toHaveCSS('left','10px');
  await expect(dot).toHaveCSS('top','10px');
  await page.keyboard.press('Escape');
  await page.locator('[data-swipe-share]').evaluate(button=>button.click());
  await expect(page.locator('[data-share-qr-code] svg')).toBeVisible();
  expect(uploads).toBe(1);
  await page.keyboard.press('Escape');
  remote=null;
  await page.locator('[data-swipe-share]').evaluate(button=>button.click());
  await expect(page.locator('[data-share-qr-code] svg')).toBeVisible();
  await expect(page.locator('[data-sharing-state="online"]')).toHaveCount(1);
  await expect(page.locator('[data-sharing-details]')).not.toContainText('opgehaald of verwijderd');
  expect(uploads).toBe(2);
  const centered=await page.locator('.sh-share-qr-panel').evaluate(panel=>{const code=panel.querySelector('[data-share-qr-code] svg').getBoundingClientRect(),box=panel.getBoundingClientRect();return Math.abs((code.left+code.right)/2-(box.left+box.right)/2);});
  expect(centered).toBeLessThan(1);
  await expect(page.locator('[data-share-title]')).toHaveText('Testpas met een langere titel');
  await expect(page.locator('.sh-share-side-right')).toHaveCSS('transform','matrix(-1, 0, 0, -1, 0, 0)');
  const locationToggle=page.getByRole('button',{name:'Locatie meesturen',exact:true});
  const clearOfButton=await page.locator('[data-qr-status]').evaluate(text=>{const button=document.querySelector('[data-share-location-toggle]');return text.getBoundingClientRect().bottom<=button.getBoundingClientRect().top;});
  expect(clearOfButton).toBe(true);
  await locationToggle.click();await expect(locationToggle).toHaveAttribute('aria-pressed','true');
  await expect.poll(()=>uploads).toBe(3);
  await expect(page.locator('[data-qr-status]')).toContainText('Scan in Sharon');
  await expect(page.locator('[data-sharing-details]')).not.toContainText('opgehaald of verwijderd');
  await expect(page.locator('[data-qr-status]')).not.toContainText('Locatie-icoon');
  const geometry=await page.locator('.sh-share-fixed').evaluate(media=>{
    const box=media.getBoundingClientRect(),title=media.querySelector('[data-share-title]');
    const handles=[...media.querySelectorAll('[data-deck-size]')].map(handle=>{
      const r=handle.getBoundingClientRect();return {center:(r.left+r.right)/2,edge:(r.top+r.bottom)/2,kind:handle.dataset.deckSize};
    });return {center:(box.left+box.right)/2,top:box.top,bottom:box.bottom,titleWidth:title.getBoundingClientRect().width,handles};
  });
  expect(geometry.titleWidth).toBeGreaterThan(30);
  await expect(page.locator('[data-share-item-icon] svg')).toHaveCount(1);
  await expect(page.locator('[data-share-item-icon]')).toHaveCSS('background-color','rgb(209, 43, 84)');
  await expect(page.locator('[data-share-item-icon]')).toHaveCSS('color','rgb(255, 255, 255)');
  expect(await page.locator('[data-share-item-icon]').evaluate(el=>getComputedStyle(el).transform)).not.toBe('none');
  const corner=await page.locator('.sh-share-fixed').evaluate(media=>{
    const icon=media.querySelector('[data-share-item-icon]').getBoundingClientRect(),title=media.querySelector('[data-share-title]').getBoundingClientRect(),box=media.getBoundingClientRect();
    return {clear:title.top>=icon.bottom,iconCenter:(icon.left+icon.right)/2-box.left,gap:parseFloat(getComputedStyle(media).marginBottom)};
  });
  expect(corner.clear).toBe(true);expect(corner.iconCenter).toBeLessThan(20);expect(corner.gap).toBe(2);
  const person=page.locator('[data-share-person="AlphaUser001"]');await expect(person).toBeVisible();
  await expect(person).toHaveCSS('border-top-width','0px');await expect(person).toHaveCSS('border-right-width','0px');
  const controls=await page.locator('.sh-share-fixed').evaluate(header=>{const pill=header.querySelector('[data-deck-grab]'),toggle=header.querySelector('[data-share-publication]'),pin=header.querySelector('[data-share-location-toggle]');return !pill.contains(toggle)&&!pill.contains(pin)&&Math.abs(toggle.getBoundingClientRect().left-pill.getBoundingClientRect().right-12)<1;});expect(controls).toBe(true);
  const rowHeight=(await person.boundingBox()).height;expect(rowHeight).toBeGreaterThanOrEqual(44);expect(rowHeight).toBeLessThanOrEqual(56);

  for(const handle of geometry.handles){expect(Math.abs(handle.center-geometry.center)).toBeLessThan(1);expect(Math.abs(handle.edge-(handle.kind==='board'?geometry.top:geometry.bottom))).toBeLessThan(1);}
  const grab=page.locator('[data-deck-grab]'),stack=page.locator('.sh-share-zone-stack');
  const grabBox=await grab.boundingBox(),x=grabBox.x+18,y=grabBox.y+grabBox.height/2;
  const beforePosition=await stack.boundingBox();
  let cdp;
  if(browserName==='chromium'){
    cdp=await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+35,y}]});
  }else{
    await grab.evaluate((button,{x,y})=>{button.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true,pointerId:99,pointerType:'touch',clientX:x,clientY:y}));window.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,cancelable:true,pointerId:99,pointerType:'touch',clientX:x+35,clientY:y}));},{x,y});
  }
  await expect(stack).toHaveClass(/is-card-deck-lifted/);
  await expect.poll(()=>page.locator('.sh-share-zone-stack .sh-board-deck-card-1').evaluate(card=>getComputedStyle(card).transform)).toBe('matrix(1, 0, 0, 1, -3, -3)');
  // Continuing the gathering swipe horizontally must not move the stack.
  if(cdp)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+70,y}]});
  else await page.evaluate(({x,y})=>window.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,cancelable:true,pointerId:99,pointerType:'touch',clientX:x+70,clientY:y})),{x,y});
  const gatheredPosition=await stack.boundingBox();
  expect(Math.abs(gatheredPosition.x-beforePosition.x)).toBeLessThan(1);
  expect(Math.abs(gatheredPosition.y-beforePosition.y)).toBeLessThan(1);
  const beforeY=await stack.evaluate(el=>parseFloat(el.style.getPropertyValue('--card-deck-y')));
  if(cdp){await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+100,y:y-35}]});await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await cdp.detach();}
  else await page.evaluate(({x,y})=>{for(const type of ['pointermove','pointerup'])window.dispatchEvent(new PointerEvent(type,{bubbles:true,cancelable:true,pointerId:99,pointerType:'touch',clientX:x+100,clientY:y-35}));},{x,y});
  await expect(stack).not.toHaveClass(/is-card-deck-lifted/);
  const afterPosition=await stack.boundingBox();
  expect(Math.abs(afterPosition.x-beforePosition.x)).toBeLessThan(1);
  expect(beforePosition.y-afterPosition.y).toBeGreaterThan(20);
  expect(await stack.evaluate(el=>parseFloat(el.style.getPropertyValue('--card-deck-y')))).toBeLessThan(beforeY-20);
  await expect(page.locator('.sh-share-board [data-list-sort="logical"]')).toHaveAttribute('aria-pressed','true');
  await page.waitForTimeout(450); // The release click must not change the sort.
  const pill=page.locator('[data-deck-grab]');await page.locator('.sh-share-board [data-list-sort="custom"]').click();await pill.click();
  const pillBox=await pill.boundingBox();await page.mouse.move(pillBox.x+pillBox.width-15,pillBox.y+pillBox.height/2);await page.mouse.down();await page.mouse.move(pillBox.x+15,pillBox.y+pillBox.height/2,{steps:8});await page.mouse.up();
  await expect(page.locator('[data-share-search-wrap]')).toBeVisible();
  await expect(page.locator('.sh-share-board [data-list-sort="custom"]')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('[data-share-close]')).toHaveCount(0);
  await expect(page.locator('.sh-share-board [data-deck-size]')).toHaveCount(2);
  const scroll=await page.locator('.sh-share-board-info').evaluate(element=>{
    const filler=document.createElement('div');filler.style.height='600px';element.append(filler);
    const header=element.closest('.sh-share-board').querySelector('.sh-share-fixed');
    const toolbar=element.querySelector('[data-share-toolbar]');const toolbarBefore=toolbar.getBoundingClientRect().top;
    const before=header.getBoundingClientRect().top;element.scrollTop=100;
    return {moved:header.getBoundingClientRect().top-before,toolbarMoved:toolbar.getBoundingClientRect().top-toolbarBefore,scrolled:element.scrollTop};
  });
  expect(scroll.scrolled).toBeGreaterThan(0);expect(scroll.moved).toBe(0);expect(scroll.toolbarMoved).toBeLessThan(-50);
  const publication=page.getByRole('switch',{name:'QR-deling online',exact:true});
  await expect(publication).toBeChecked();await expect(publication).toBeEnabled();await publication.uncheck();
  await expect(publication).not.toBeChecked();
  await expect(page.locator('[data-share-qr-code] svg')).toHaveCount(0);
  await expect(page.locator('[data-sharing-state]')).toHaveCount(0);
  expect(remote).toBeNull();
  await page.evaluate(async version=>{
    const {ObjectStore}=await import('/src/core/storage/ObjectStore.js?v='+version);
    const {mountSharingBadges}=await import('/src/ui/SharingStatus.js?v='+version);
    const store=await new ObjectStore().open();
    await store.put('objects',{id:'SharedMsg001',type:'chat-message',chatId:'AlphaChat001',sharedObjectId:'PrivateCard1',delivery:'sent',sharedConfirmedAt:Date.now()});
    await mountSharingBadges(document,store,{refresh:false});
  },version);
  await expect(page.locator('[data-sharing-state="shared"]')).toHaveCSS('background-color','rgb(141, 152, 166)');
  await publication.check();await expect(page.locator('[data-share-qr-code] svg')).toBeVisible();
  const header=await page.locator('.sh-share-side-left').boundingBox();
  await page.mouse.move(header.x+header.width/2,header.y+header.height/2);
  await page.mouse.down();await page.mouse.move(header.x+header.width/2,header.y+header.height/2+110,{steps:8});await page.mouse.up();
  await expect(page.locator('.sh-card-share-overlay')).toHaveCount(0);
});

test('card barcode stays clear of footer controls and empty code opens editing',async({page})=>{
  await open(page);
  await page.addStyleTag({content:[...readFileSync('index.html','utf8').matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m=>m[1]).join('\n')});
  await page.evaluate(async version=>{
    window.closeBoard();
    const {openCardBoard}=await import('/src/ui/CardBoard.js?v='+version);
    window.closeBoard=openCardBoard({id:'barcode',name:'Kruidvat',cardKind:'loyalty',codeFormat:'EAN13',codeValue:'8712345678906'});
  },version);
  const svg=page.locator('[data-code] svg');await expect(svg).toBeVisible();
  const bounds=await svg.boundingBox();const footer=await page.locator('[data-deck-grab]').boundingBox();
  expect(bounds.y+bounds.height).toBeLessThanOrEqual(footer.y);
  await expect(page.locator('[data-share-card]')).toHaveCount(0);
  await page.screenshot({path:'test-results/card-board-mobile.png'});
  await expect(page.locator('[data-card-title]')).toHaveText('Kruidvat');
  const title=await page.locator('[data-card-title]').boundingBox();expect(title.y+title.height).toBeLessThan(bounds.y);
  await expect(page.locator('[data-card-kind]')).toBeVisible();await expect(page.locator('[data-card-location-pin]')).toBeHidden();
  await page.evaluate(async version=>{
    window.closeBoard();const {openCardBoard}=await import('/src/ui/CardBoard.js?v='+version);
    window.closeBoard=openCardBoard({id:'qr',name:'Mijn uitgebreide QR-kaart met een lange naam die helemaal zichtbaar moet blijven',color:'#cc3300',cardKind:'membership',codeFormat:'QR_CODE',codeValue:'kaart-qr',locationId:'place'},{locations:[{id:'place',data:{title:'Winkel'}}]});
  },version);
  await expect(page.locator('[data-code] svg')).toBeVisible();
  const white=await page.locator('[data-code]>div').boundingBox(),qrTitle=await page.locator('[data-card-title]').boundingBox();
  expect(white.width).toBeGreaterThan(80);expect(white.height).toBeGreaterThan(80);
  expect(Math.abs(white.width-white.height)).toBeLessThan(1);expect(qrTitle.x+qrTitle.width).toBeLessThanOrEqual(white.x);
  await expect(page.locator('[data-card-title]')).toHaveCSS('white-space','normal');
  await expect(page.locator('[data-card-title]')).toHaveCSS('text-overflow','clip');
  expect(qrTitle.x).toBeGreaterThanOrEqual(0);
  const media=await page.locator('[data-card-media]').boundingBox();
  expect(Math.abs((white.x+white.width/2)-(media.x+media.width/2))).toBeLessThan(1);
  expect(Math.abs((white.y+white.height/2)-(media.y+media.height/2-20))).toBeLessThan(1);
  expect(white.y-media.y).toBeGreaterThanOrEqual(23);expect(media.y+media.height-white.y-white.height).toBeGreaterThanOrEqual(63);
  expect(qrTitle.y).toBeGreaterThanOrEqual(media.y);expect(qrTitle.y+qrTitle.height).toBeLessThanOrEqual(media.y+media.height);
  await expect(page.locator('[data-deck-size="board"]')).toHaveCSS('height','30px');
  await expect(page.locator('[data-deck-size="media"]')).toHaveCSS('bottom','-15px');

  await expect(page.locator('[data-code]>div')).toHaveCSS('background-color','rgb(255, 255, 255)');
  await expect(page.locator('[data-card-media]')).toHaveCSS('background-color','rgb(204, 51, 0)');
  await expect(page.locator('[data-card-location-pin]')).toBeVisible();

  await page.evaluate(async version=>{
    window.closeBoard();const {openCardBoard}=await import('/src/ui/CardBoard.js?v='+version);
    window.closeBoard=openCardBoard({id:'empty',name:'Lege kaart'},{onEdit:id=>{window.editedCard=id;}});
  },version);
  await expect(page.locator('[data-card-media]')).toHaveCSS('height','190px');
  await page.getByRole('button',{name:'Code toevoegen',exact:true}).click();
  expect(await page.evaluate(()=>window.editedCard)).toBe('empty');
  await expect(page.locator('.sh-card-board-overlay')).toHaveCount(0);
});

// Browser-engine comparison; standalone flag emulation is not a physical iOS install.
for(const standalone of [false,true])for(const stored of [false,true])test(`shop discovery and category gestures with standalone=${standalone}, stored=${stored}`,async({page})=>{
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(value=>Object.defineProperty(navigator,'standalone',{value,configurable:true}),standalone);
  const sourceCalls=[];
  // The optional area store is part of the request chain too. Every external
  // route in this fixture must be explicit, including unavailable responses.
  await page.route('https://sharon.life/environment/api/tiles.php',async route=>{
    const headers={'access-control-allow-origin':'*','access-control-allow-methods':'POST, OPTIONS','access-control-allow-headers':'Content-Type'};
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers});
    const input=route.request().postDataJSON();
    expect(['shops-read','shops-refresh']).toContain(input.action);
    if(!stored)return route.fulfill({status:404,headers,json:{error:'not_installed'}});
    await route.fulfill({headers,json:{schema:1,storage:'environment-shops-v1',version:'v1-'+'b'.repeat(24),coverage:'WORLD',stale:false,truncated:false,
      points:[['ShopTest0001','',5000000,52000000,'Testwinkel','node/1']],kinds:{ShopTest0001:'supermarket'}}});
  });
  await page.route('https://sharon.life/log/api/chains.php',async route=>{
    const {action}=route.request().postDataJSON();sourceCalls.push(action);
    await route.fulfill({headers:{'access-control-allow-origin':'*'},json:{schema:1,version:'v1-'+'a'.repeat(24),coverage:'WORLD',
      ...(action==='map'?{points:[['ShopTest0001','',5000000,52000000,'Testwinkel','node/1']],kinds:{ShopTest0001:'supermarket'}}:{chains:[]})}});
  });
  await page.goto(base+'/fixture.html');
  await page.evaluate(async version=>{
    const {mountChainLayer}=await import('/src/ui/ChainLayer.js?v='+version);
    const {ObjectStore}=await import('/src/core/storage/ObjectStore.js?v='+version);
    const store=await new ObjectStore().open();
    document.body.innerHTML='<button data-chain-toggle>Winkels</button><section data-places-sheet aria-hidden="true"><select data-chain-filter></select><small data-chain-status></small><div data-chain-categories></div><div data-chain-statuses></div><div data-places-list></div></section>';
    const sources=new Map();window.shopFeatures=()=>sources.get('sharon-chain-branches')?.data.features||[];
    const map={addImage(){},addSource(id,o){sources.set(id,{data:o.data,setData(data){this.data=data;}});},addLayer(){},getSource:id=>sources.get(id),on(){},off(){},getCenter:()=>({lng:5,lat:52}),getZoom:()=>16,getBounds:()=>({getWest:()=>4.99,getEast:()=>5.01,getSouth:()=>51.99,getNorth:()=>52.01})};
    window.shopLayer=mountChainLayer(map,{}, {store,root:document.body,events:{on:()=>()=>{}},location:{latest:{lat:52,lng:5}}});
  },version);
  await page.locator('[data-chain-toggle]').tap();
  await expect(page.locator('[data-chain-toggle]')).toHaveAttribute('aria-pressed','true');
  await expect.poll(()=>page.evaluate(()=>window.shopFeatures().length)).toBe(1);
  await page.locator('[data-chain-toggle]').tap();
  await expect.poll(()=>page.evaluate(()=>window.shopFeatures().length)).toBe(0);
  await page.locator('[data-chain-toggle]').tap();
  await expect.poll(()=>page.evaluate(()=>window.shopFeatures().length)).toBe(1);
  await page.locator('[data-chain-toggle]').evaluate(target=>{
    for(const [type,y] of [['touchstart',200],['touchend',130]]){
      const event=new Event(type,{bubbles:true,cancelable:true});const touch={clientX:20,clientY:y,target};
      Object.defineProperties(event,{touches:{value:type==='touchend'?[]:[touch]},changedTouches:{value:[touch]}});target.dispatchEvent(event);
    }
    target.click();
  });
  await expect(page.locator('[data-places-sheet]')).toHaveAttribute('aria-hidden','false');
  await expect(page.locator('[data-chain-toggle]')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('[data-places-list]')).toContainText('Testwinkel');
  expect(await page.locator('[data-chain-category]').count()).toBeGreaterThan(5);
  await page.evaluate(()=>window.shopLayer.destroy());
  if(stored)expect(sourceCalls.filter(action=>action==='map')).toEqual([]);
  else expect(sourceCalls.filter(action=>action==='map').length).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('Paris shop markers appear from regional discovery when Sharon storage is unavailable',async({page})=>{
 const errors=[];page.on('pageerror',e=>errors.push(e.message));let regional=0,legacy=0;
 const headers={'access-control-allow-origin':'*','access-control-allow-methods':'POST, OPTIONS','access-control-allow-headers':'Content-Type'};
 await page.route('https://sharon.life/environment/api/tiles.php',route=>route.fulfill({status:503,headers,json:{error:'shop_area_unavailable'}}));
 await page.route('https://sharon.life/log/api/chains.php',route=>{legacy++;return route.fulfill({headers,json:{schema:1,version:'v1-'+'a'.repeat(24),chains:[]}});});
 await page.route('https://ovp.dresel.systems/api/interpreter',route=>{regional++;return route.fulfill({headers,json:JSON.parse(readFileSync('tests/fixtures/paris-shops-osm.json','utf8'))});});
 await page.goto(base+'/fixture.html');
 await page.evaluate(async version=>{
  const {mountChainLayer}=await import('/src/ui/ChainLayer.js?v='+version);
  const {ObjectStore}=await import('/src/core/storage/ObjectStore.js?v='+version);const store=await new ObjectStore().open();
  document.body.innerHTML='<button data-chain-toggle>Winkels</button><select data-chain-filter></select><small data-chain-status></small><div data-places-list></div>';
  const sources=new Map();window.parisFeatures=()=>sources.get('sharon-chain-branches')?.data.features||[];
  const map={addImage(){},addSource(id,o){sources.set(id,{data:o.data,setData(data){this.data=data;}});},addLayer(){},getSource:id=>sources.get(id),on(){},off(){},getCenter:()=>({lng:2.351,lat:48.857}),getZoom:()=>17,getBounds:()=>({getWest:()=>2.35,getEast:()=>2.352,getSouth:()=>48.856,getNorth:()=>48.858})};
  window.parisLayer=mountChainLayer(map,{}, {store,root:document.body});
 },version);
 await page.locator('[data-chain-toggle]').tap();
 await expect.poll(()=>page.evaluate(()=>window.parisFeatures().length)).toBeGreaterThan(0);
 await expect(page.locator('[data-places-list]')).toContainText('Geox');
 expect(regional).toBeGreaterThan(0);expect(legacy).toBeLessThanOrEqual(1); // optional catalog only
 await page.evaluate(()=>window.parisLayer.destroy());expect(errors).toEqual([]);
});

for (const standalone of [false, true]) {
  test(`module header aligns to the safe area with standalone=${standalone}`, async ({page}) => {
    await page.addInitScript(value => {
      Object.defineProperty(navigator, 'standalone', {value, configurable:true});
    }, standalone);
    await page.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    await page.goto(base + '/fixture.html');
    await page.addStyleTag({content:appStyles});
    await page.evaluate(async version => {
      const {createApp} = await import('/src/app.js?v=' + version);
      const {createShell} = await import('/src/ui/Shell.js?v=' + version);
      document.body.innerHTML = '<div id="app"></div>';
      const app = await createApp();
      const root = document.querySelector('#app');
      createShell(root, app.services);
      root.querySelector('[data-app-stage]').style.setProperty('--sharon-header-safe-top', '47px');
    }, version);

    const header = page.locator('[data-app-header]');
    const headerHeight = 101;
    await page.locator('.module-list [data-module="environment"]').tap();
    await expect(header).toHaveCSS('height', `${headerHeight}px`);
    const map = page.locator('.environment-view');
    await expect.poll(() => map.evaluate(el => getComputedStyle(el, '::after').content)).toBe('none');
    expect((await map.boundingBox()).y).toBeCloseTo((await header.boundingBox()).y);
    const controls = header.locator('[data-header-actions] button');
    await expect(controls).toHaveCount(2);
    const controlsTop = (await controls.first().boundingBox()).y;
    expect(controlsTop).toBeGreaterThanOrEqual(52);
    expect(controlsTop).toBeLessThan(57);
    await header.locator('[data-brand-control]').tap();

    await page.locator('[data-home-manage]').tap();
    await expect(header).toHaveCSS('height', `${headerHeight}px`);
    const account = page.locator('.sh-account-hero');
    await expect(account).toBeVisible();
    expect((await account.boundingBox()).y).toBeGreaterThanOrEqual(headerHeight);
  });
}

test('Home offers bare board and management icons, configurable modules and the invitation threshold',async({page})=>{
 await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
 await page.goto(base+'/fixture.html');await page.addStyleTag({content:appStyles});
 await page.evaluate(async version=>{
  const {createApp}=await import('/src/app.js?v='+version);const {createShell}=await import('/src/ui/Shell.js?v='+version);
  document.body.innerHTML='<div id="app"></div>';const app=await createApp();window.homeServices=app.services;createShell(document.querySelector('#app'),app.services);
 },version);
 const manage=page.locator('[data-home-manage]'),boards=page.locator('[data-home-board-stack]');
 await expect(manage).toBeVisible();await expect(page.locator('.module-list [data-module]')).toHaveCount(2);await expect(page.locator('[data-home-invitation]')).toBeVisible();
 for(const control of [manage,boards]){expect(await control.evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)');expect(await control.evaluate(el=>getComputedStyle(el).borderTopWidth)).toBe('0px');const box=await control.boundingBox();expect(box.width).toBeGreaterThanOrEqual(44);}
 const a=await boards.boundingBox(),b=await manage.boundingBox();expect(b.x).toBeGreaterThanOrEqual(a.x+a.width);
 await manage.click();
 const header=page.locator('[data-app-header]'),ordering=header.getByRole('button',{name:'Onderdelen ordenen'});
 await expect(ordering).toBeVisible();
 await expect(page.getByRole('heading',{name:'Apps verbinden',exact:true})).toHaveCount(0);
 const headerBox=await header.boundingBox(),orderBox=await ordering.boundingBox();
 expect(orderBox.y+orderBox.height).toBeLessThanOrEqual(headerBox.y+headerBox.height);
 expect(orderBox.x+orderBox.width).toBeGreaterThan(headerBox.x+headerBox.width-40);
 const hero=await page.locator('.sh-account-hero').boundingBox();
 expect(hero.y).toBeGreaterThanOrEqual(headerBox.y+headerBox.height);
 await ordering.click();
 await expect(page.getByRole('heading',{name:'Ordening op Home',exact:true})).toHaveCount(0);
 await page.getByRole('switch',{name:'Kaarten',exact:true}).click();await expect(page.getByRole('switch',{name:'Kaarten',exact:true})).toHaveAttribute('aria-checked','true');
 await page.getByRole('switch',{name:'Notities & lijsten',exact:true}).click();await expect(page.getByRole('switch',{name:'Notities & lijsten',exact:true})).toHaveAttribute('aria-checked','true');
 await page.locator('[data-brand-control]').click();await expect(page.locator('.module-list [data-module]')).toHaveCount(4);await expect(page.locator('[data-home-invitation]')).toHaveCount(0);
 await manage.click();await page.getByRole('button',{name:'Onderdelen ordenen'}).click();for(const name of ['Omgeving','Locaties','Kaarten','Notities & lijsten']){await page.getByRole('switch',{name,exact:true}).click();await expect(page.getByRole('switch',{name,exact:true})).toHaveAttribute('aria-checked','false');}
 await page.locator('[data-brand-control]').click();await expect(page.locator('.module-list [data-module]')).toHaveCount(0);await page.locator('[data-home-invitation]').click();await expect(page.getByRole('button',{name:'Onderdelen ordenen'})).toBeVisible();
});

test('Omgeving keeps a working map on a short return and refreshes local places before remote tiles', async ({page}) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // Local renderer and a deliberately stalled basemap. No external traffic.
  let finishTiles;
  const tiles = new Promise(resolve => { finishTiles = resolve; });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/src/ui/SharonMapRuntime.js') {
      const runtime = readFileSync('_site/src/ui/SharonMapRuntime.js', 'utf8')
        .replace(/https:\/\/unpkg.com\/maplibre-gl@[^/]+\/dist\/maplibre-gl(-worker)?\.mjs/g, base + '/maplibre-test$1.mjs');
      return route.fulfill({ contentType:'text/javascript', body:runtime });
    }
    if (url.pathname === '/maplibre-test.mjs') {
      // Observe the real renderer without changing the app's public interface.
      return route.fulfill({contentType:'text/javascript', body:`
        export * from '/maplibre-actual.mjs';
        import {Map as Renderer} from '/maplibre-actual.mjs';
        export class Map extends Renderer {
          constructor(options) { super(options); window.testMap = this; }
        }`});
    }
    if (url.pathname === '/maplibre-actual.mjs') return route.fulfill({
      contentType:'text/javascript',path:resolve('node_modules/maplibre-gl/dist/maplibre-gl.mjs')
    });
    if (url.origin === base) return route.continue();
    if (url.pathname.endsWith('/maplibre-gl.css')) return route.fulfill({
      contentType:'text/css',path:resolve('node_modules/maplibre-gl/dist/maplibre-gl.css')
    });
    if (url.hostname === 'tiles.openfreemap.org') {
      const headers = {'access-control-allow-origin':'*'};
      if (url.pathname === '/planet') {
        await tiles;
        return route.fulfill({headers,json:{tilejson:'2.2.0',tiles:['https://tiles.openfreemap.org/{z}/{x}/{y}.pbf'],minzoom:0,maxzoom:14}});
      }
      return route.fulfill({status:204,headers});
    }
    return route.abort();
  });
  await page.goto(base + '/fixture.html');
  await page.addStyleTag({content:appStyles});
  await page.evaluate(async version => {
    const {createApp} = await import('/src/app.js?v=' + version);
    const {createShell} = await import('/src/ui/Shell.js?v=' + version);
    const {services} = await createApp();
    document.body.innerHTML = '<div id="app"></div>';
    window.store = services.store;
    await store.setMeta('environment-camera:v1', {lat:52.373,lng:4.892,zoom:14});
    window.place = {id:'TestPlace001',type:'location',data:{name:'Voor',coordinates:{lat:52.373,lng:4.892}}};
    await store.put('objects',place);
    createShell(document.querySelector('#app'), services);
  },version);
  const open = page.locator('.module-list [data-module="environment"]');
  const back = page.locator('[data-brand-control]');
  const names = () => page.evaluate(async () =>
    (await window.testMap?.getSource('sharon-objects')?.getData())?.features.map(f => f.properties.title));
  await open.tap();
  try {
    await expect.poll(names).toEqual(['Voor']);
  } finally { finishTiles(); }
  await expect.poll(() => page.evaluate(() => window.testMap.loaded())).toBe(true);
  await page.evaluate(() => {
    window.firstMap = window.testMap;
    firstMap.jumpTo({center:[4.893,52.374],zoom:15});
  });
  await back.tap();
  await expect(open).toBeVisible();
  await expect(page.locator('.environment-view')).toHaveCount(0);
  await expect(page.locator('[data-map-position]')).toHaveCount(0);
  await page.evaluate(async () => {
    place.data.name = 'Na';
    await store.put('objects',place);
  });
  await open.tap();
  await expect(page.locator('.environment-view canvas.maplibregl-canvas')).toBeVisible();
  await expect.poll(names).toEqual(['Na']);
  await expect.poll(() => page.evaluate(() => window.testMap
    .queryRenderedFeatures({layers:['sharon-points']}).some(f => f.properties.title === 'Na'))).toBe(true);
  expect(await page.evaluate(() => window.testMap === window.firstMap)).toBe(true);
  expect(await page.evaluate(() => window.testMap.getZoom())).toBeCloseTo(15);
  await expect(page.locator('[data-header-actions] button')).toHaveCount(2);
  await page.locator('[data-map-scale]').tap();
  await expect.poll(() => page.evaluate(() => window.testMap.getZoom())).not.toBeCloseTo(15);
  await back.tap();
  await expect(open).toBeVisible();
  await page.evaluate(() => {
    window.released = false;
    firstMap.on('remove', () => { window.released = true; });
    window.dispatchEvent(new Event('pagehide'));
  });
  await expect.poll(() => page.evaluate(() => window.released)).toBe(true);
  expect(errors).toEqual([]);
});

test('tile shops appear before storage responds and enrich without a duplicate during the fade', async ({page}) => {
  // Synthetic MVT, layer poi, z14/8414/5384. Two shops called Voorbeeldwinkel
  // (shop/shoes) six metres apart. The first feature is present twice.
  const tile = Buffer.from('GpABeAIKA3BvaSiAIBoEbmFtZRoFY2xhc3MaCHN1YmNsYXNzIhEKD1Zvb3JiZWVsZHdpbmtlbCIGCgRzaG9wIgcKBXNob2VzEhcI8+bY+QsSBgAAAQECAhgBIgUJ/ii0DBIXCPPm2PkLEgYAAAEBAgIYASIFCf4otAwSFwj95tj5CxIGAAABAQICGAEiBQmYKZoM', 'base64');
  const headers = {'access-control-allow-origin':'*','access-control-allow-methods':'POST, OPTIONS','access-control-allow-headers':'Content-Type'};
  let releaseTile,release;
  const pendingTile = new Promise(resolve => { releaseTile = resolve; });
  const delayed = new Promise(resolve => { release = resolve; });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === base) return route.continue();
    if (url.hostname === 'tiles.openfreemap.org') {
      if (url.pathname === '/planet') return route.fulfill({headers,json:{
        tilejson:'2.2.0',tiles:['https://tiles.openfreemap.org/{z}/{x}/{y}.pbf'],minzoom:0,maxzoom:14
      }});
      if (url.pathname === '/14/8414/5384.pbf') {
        await pendingTile;
        return route.fulfill({headers,contentType:'application/vnd.mapbox-vector-tile',body:tile});
      }
      return route.fulfill({status:204,headers});
    }
    if (url.hostname !== 'sharon.life') return route.abort();
    if (route.request().method() === 'OPTIONS') return route.fulfill({status:204,headers});
    if (url.pathname.endsWith('/chains.php')) return route.fulfill({headers,json:{schema:1,version:'v1-'+'a'.repeat(24),chains:[]}});
    if (!url.pathname.endsWith('/tiles.php')) return route.abort();
    const {action,bounds} = route.request().postDataJSON();
    expect(action).toBe('shops-read');
    await delayed;
    const [west,south,east,north] = bounds;
    const hit = west <= 4.892005 && 4.892005 <= east && south <= 52.373 && 52.373 <= north;
    return route.fulfill({headers,json:{
      schema:1,storage:'environment-shops-v1',version:'v1-'+'b'.repeat(24),coverage:'WORLD',stale:false,truncated:false,
      points:hit ? [['NewStore0001','',4892005,52373000,'Voorbeeldwinkel centrum','node/320800037']] : [],
      kinds:{NewStore0001:'shoes'}
    }});
  });
  await page.goto(base+'/fixture.html');
  await page.addStyleTag({path:resolve('node_modules/maplibre-gl/dist/maplibre-gl.css')});
  await page.evaluate(async version => {
    const [lib,{mountChainLayer},{ObjectStore},{environmentStyle}] = await Promise.all([
      import('/maplibre-test.mjs'),import('/src/ui/ChainLayer.js?v='+version),
      import('/src/core/storage/ObjectStore.js?v='+version),import('/src/ui/EnvironmentStyle.js?v='+version)
    ]);
    document.body.innerHTML = '<button data-chain-toggle>Winkels</button><main style="width:320px;height:340px"></main><select data-chain-filter></select><small data-chain-status></small><div data-places-list></div>';
    lib.setWorkerUrl(location.origin+'/maplibre-test-worker.mjs');
    const map = window.testMap = new lib.Map({container:document.querySelector('main'),style:environmentStyle,center:[4.892,52.373],zoom:17});
    await map.once('style.load');
    const store = await new ObjectStore().open();
    window.shopLayer = mountChainLayer(map,lib,{store,root:document.body});
    // Observe every source change, including the intermediate fade frames that
    // are too brief for Playwright's polling to reliably catch.
    const source = map.getSource('sharon-chain-branches'), write = source.setData.bind(source);
    window.shopWrites = [];
    source.setData = data => {
      window.shopWrites.push(data.features.map(f => ({marker:f.id,id:f.properties.id,ref:f.properties.sourceRef})));
      return write(data);
    };
  }, version);
  const toggle = page.locator('[data-chain-toggle]');
  const refs = ['node/320800037','node/320800038'];
  const rendered = () => page.evaluate(() => window.testMap.queryRenderedFeatures({layers:['sharon-chain-points','shop-preview-source']})
    .map(f => f.properties.title).sort());
  try {
    await toggle.tap();
    await expect(toggle).toHaveAttribute('aria-pressed','true');
    expect(await rendered()).toEqual([]);
    releaseTile();
    await expect.poll(rendered,{intervals:[25,50,100]}).toEqual(['Voorbeeldwinkel','Voorbeeldwinkel']);
    expect(await page.evaluate(() => window.testMap.querySourceFeatures('openmaptiles',{sourceLayer:'poi'}).map(f=>f.id).sort()))
      .toEqual([3208000371,3208000371,3208000381]);
  } finally { releaseTile(); release(); }
  await expect.poll(rendered).toEqual(['Voorbeeldwinkel','Voorbeeldwinkel centrum']);
  expect(await page.evaluate(() => window.shopLayer.getBoards().map(b => b.sourceRef).sort())).toEqual(refs);
  const frames = await page.evaluate(() => window.shopWrites.slice(window.shopWrites.findIndex(frame => frame.length > 0)));
  for (const frame of frames) expect(frame.map(f => f.ref).sort()).toEqual(refs);
  const matches = frames.map(frame => frame.find(f => f.ref === refs[0]));
  expect(matches[0].id).not.toBe('NewStore0001');
  expect(matches.at(-1).id).toBe('NewStore0001');
  expect(new Set(matches.map(f => f.marker)).size).toBe(1);
  await toggle.tap();
  await expect(toggle).toHaveAttribute('aria-pressed','false');
  await expect.poll(rendered).toEqual([]);
  expect(await page.evaluate(() => window.shopWrites.at(-1))).toEqual([]);
  await page.evaluate(() => { window.shopLayer.destroy(); window.testMap.remove(); });
  expect(errors).toEqual([]);
});
