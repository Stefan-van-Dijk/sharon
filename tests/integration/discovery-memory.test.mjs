import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {appHarness,until} from '../helpers/app-harness.mjs';
const version=JSON.parse(readFileSync('package.json')).version;
const spec=path=>'./src/'+path+'?v='+version;
function fakeMap(){
 let center={lat:48.857,lng:2.35},styleLoaded=true;const sources=new Map(),layers=new Map(),handlers=new Map();
 return {sources,move(point){center=point;for(const fn of handlers.get('moveend')||[])fn();},
  emit(name,event){for(const fn of handlers.get(name)||[])fn(event);},setStyleLoaded(value){styleLoaded=value;},
  getCenter:()=>({...center}),getZoom:()=>8,isStyleLoaded:()=>styleLoaded,
  getBounds:()=>({getWest:()=>center.lng-.005,getEast:()=>center.lng+.005,getSouth:()=>center.lat-.005,getNorth:()=>center.lat+.005}),
  addSource(id,options){sources.set(id,{data:options.data,setData(data){this.data=data;}});},getSource:id=>sources.get(id),
  addLayer(layer){layers.set(layer.id,layer);},getLayer:id=>layers.get(id),setFilter(){},setPaintProperty(){},getCanvas:()=>({style:{}}),
  on(name,...args){if(typeof args.at(-1)!=='function')return;if(!handlers.has(name))handlers.set(name,new Set());handlers.get(name).add(args.at(-1));},
  off(name,...args){handlers.get(name)?.delete(args.at(-1));},easeTo(){},queryRenderedFeatures:()=>[]};
}
const turn=()=>new Promise(resolve=>setTimeout(resolve,40));
test('Wikipedia retries the latest location when map style loading finishes',async()=>{
 const app=await appHarness();let layer;
 try{
  const map=fakeMap(),calls=[];
  app.window.fetch=async url=>{const coord=new URL(url).searchParams.get('ggscoord');calls.push(coord);return {ok:true,json:async()=>({query:{pages:{1:{pageid:1,title:'Nieuwe plek',pageprops:{wikibase_item:'Q1987'},coordinates:[{lat:52.5,lon:13.4}]}}}})};};
  const {mountWikipediaLayer}=await app.load(spec('ui/WikipediaLayer.js'));
  layer=mountWikipediaLayer(map,{});layer.setEnabled(true);await until(()=>calls.length===1);
  map.setStyleLoaded(false);map.move({lat:52.5,lng:13.4});await turn();
  assert.equal(calls.length,1,'no request starts while style is still loading');
  map.setStyleLoaded(true);map.emit('idle');
  await until(()=>calls.length===2,'the latest location must load after the style becomes ready');
  assert.equal(calls[1],'52.5|13.4');
  map.setStyleLoaded(false);map.move({lat:53,lng:14});await turn();
  layer.setEnabled(false);map.setStyleLoaded(true);map.emit('idle');await turn();
  assert.equal(calls.length,2,'turning Wikipedia off cancels the deferred search');
 }finally{layer?.destroy();app.close();}
});
test('shop points survive panning and remounting; source toggles preserve session discoveries and explicit reset clears them',async()=>{
 const app=await appHarness();let layer;
 try{
  const map=fakeMap(),calls=[];const v='v1-'+'a'.repeat(24);
  app.window.fetch=async(_,options)=>{const q=JSON.parse(options.body);calls.push(q);if(q.action==='map')await new Promise(resolve=>setTimeout(resolve,8));return {ok:true,json:async()=>q.action==='catalog'?{schema:1,version:v,chains:[]}:{schema:1,version:v,coverage:'WORLD',points:[q.bounds[0]<3?['paris0000001','',2350000,48857000,'Paris shop','node/1']:['berlin000001','',13400000,52500000,'Berlin shop','node/2']],truncated:false}};};
  const {mountChainLayer}=await app.load(spec('ui/ChainLayer.js'));
  const root=app.document.createElement('div');root.innerHTML='<button data-chain-toggle></button><select data-chain-filter></select><small data-chain-status></small>';app.document.body.append(root);
  const open=()=>{const l=mountChainLayer(map,{}, {root,store:app.store});root.querySelector('[data-chain-toggle]').click();return l;};
  layer=open();await until(()=>layer.getBoards().length===1);
  const settled=()=>until(()=>!/(aanvullen|ophalen)/.test(root.querySelector('[data-chain-status]').textContent));
  await settled();
  map.move({lat:52.5,lng:13.4});await until(()=>layer.getBoards().some(p=>p.name==='Berlin shop'));await settled();
  assert.equal(map.sources.get('sharon-chain-branches').data.features.length,2,'both cities remain in the render source');
  assert.equal(layer.getBoards().length,2,'board list includes discoveries from both visited areas');
  const assertNoRefetch=()=>{const boxes=calls.filter(q=>q.action==='map').map(q=>JSON.stringify(q.bounds));assert.equal(new Set(boxes).size,boxes.length,'visited cells are reused while unknown cells may continue loading');};
  // Wait for the scheduled load and its cache writes before interrupting the layer.
  // A request cancelled mid-flight is allowed to retry and is not cached coverage.
  map.move({lat:48.857,lng:2.35});assert.ok(layer.getBoards().some(p=>p.name==='Paris shop'));await turn();await settled();
  assertNoRefetch();
  layer.destroy();layer=open();await until(()=>layer.getBoards().length===2);await turn();await settled();assertNoRefetch();
  const savedBefore=JSON.stringify(await app.store.getAll('objects'));
  root.querySelector('[data-chain-toggle]').click();assert.equal(layer.getBoards().length,0);assert.equal(map.sources.get('sharon-chain-branches').data.features.length,0);
  root.querySelector('[data-chain-toggle]').click();await turn();await settled();assertNoRefetch();assert.equal(layer.getBoards().length,2);
  assert.equal(map.sources.get('sharon-chain-branches').data.features.length,2,'source toggle preserves Berlin in session');
   layer.resetSession();await until(()=>map.sources.get('sharon-chain-branches').data.features.length===1);
  assert.equal(JSON.stringify(await app.store.getAll('objects')),savedBefore,'saved locations are preserved');
 }finally{layer?.destroy();app.close();}
});
test('Wikipedia keeps session discoveries when toggled and resets only on explicit reset',async()=>{
 const app=await appHarness();let layer;
 try{
  const map=fakeMap();let calls=0;
  app.window.fetch=async url=>{calls++;const query=new URL(url).searchParams;const paris=Number(query.get('ggscoord').split('|')[1])<3;return {ok:true,json:async()=>({query:{pages:{1:{pageid:paris?1:2,title:paris?'Paris tower':'Berlin tower',pageprops:{wikibase_item:paris?'Q1':'Q2'},coordinates:[{lat:paris?48.857:52.5,lon:paris?2.35:13.4}]}}}})};};
  const {mountWikipediaLayer}=await app.load(spec('ui/WikipediaLayer.js'));
  layer=mountWikipediaLayer(map,{});layer.setEnabled(true);await until(()=>layer.getBoards().length===1);
  map.move({lat:52.5,lng:13.4});await until(()=>layer.getBoards().some(p=>p.properties.title==='Berlin tower'));
  assert.equal(map.sources.get('sharon-wikipedia').data.features.length,2);assert.equal(layer.getBoards().length,2);
  map.move({lat:48.857,lng:2.351});await turn();assert.equal(calls,2);assert.ok(layer.getBoards().some(p=>p.properties.title==='Paris tower'));
  layer.setEnabled(false);assert.equal(map.sources.get('sharon-wikipedia').data.features.length,0);
  layer.setEnabled(true);await turn();assert.equal(calls,2);assert.equal(layer.getBoards().length,2);assert.equal(map.sources.get('sharon-wikipedia').data.features.length,2);
   layer.resetSession();await until(()=>calls===3);await until(()=>layer.getBoards().length===1);
  layer.destroy();layer=mountWikipediaLayer(map,{});layer.setEnabled(true);await turn();assert.equal(calls,3);assert.equal(layer.getBoards()[0].properties.title,'Paris tower');
 }finally{layer?.destroy();app.close();}
});

test('Wikipedia refreshes a limited result set after a small map move and still pauses a fixed deck',async()=>{
 const app=await appHarness();let layer,unlock;
 try{
  const map=fakeMap();let calls=0;
  app.window.fetch=async()=>{calls++;return {ok:true,json:async()=>({query:{pages:Object.fromEntries(Array.from({length:40},(_,i)=>[i,{pageid:i+1,title:'Plek '+i,pageprops:{wikibase_item:'Q'+(i+1)},coordinates:[{lat:48.857,lon:2.35}]}]))}})};};
  const {mountWikipediaLayer}=await app.load(spec('ui/WikipediaLayer.js'));
  const {lockBoardViewport}=await app.load(spec('ui/BoardViewport.js'));
  layer=mountWikipediaLayer(map,{});layer.setEnabled(true);await until(()=>layer.getBoards().length===40);
  map.move({lat:48.858,lng:2.35});await until(()=>calls===2);
  unlock=lockBoardViewport(map);map.move({lat:52.5,lng:13.4});await turn();assert.equal(calls,2,'fixed deck pauses discovery');
  unlock();unlock=null;map.move({lat:52.5,lng:13.4});await until(()=>calls===3);
 }finally{unlock?.();layer?.destroy();app.close();}
});

test('Wikipedia reuses the map source on a covered pan and discards late results after returning', async t => {
  const app = await appHarness(), map = fakeMap(), requests = [], opened = [];
  let layer;
  t.after(() => { layer?.destroy(); app.close(); });
  const reply = pages => ({ok:true, json:async () => ({query:{pages}})});
  const page = (id,lat) => ({pageid:id,title:'Plek '+id,pageprops:{wikibase_item:'Q'+id},coordinates:[{lat,lon:2.35}]});
  app.window.fetch = (_, {signal}) => new Promise(resolve => requests.push({signal, resolve}));
  const {mountWikipediaLayer} = await app.load(spec('ui/WikipediaLayer.js'));
  layer = mountWikipediaLayer(map, {}, {onOpen:(_, boards) => opened.push(...boards)});
  layer.setEnabled(true);
  await until(() => requests.length === 1);
  requests[0].resolve(reply([page(1,48.856), page(2,48.86), page(3,48.8521)]));
  const source = map.getSource('sharon-wikipedia');
  await until(() => source.data.features.length === 3);
  const writes = t.mock.method(source,'setData');
  const storage = t.mock.method(app.window.Storage.prototype,'getItem');
  map.move({lat:48.859,lng:2.35});
  await turn();
  assert.equal(requests.length, 1);
  assert.equal(writes.mock.callCount(), 0, 'panning should not rebuild unchanged GeoJSON');
  assert.equal(storage.mock.calls.filter(call => call.arguments[0].startsWith('sharon.wiki.feedback.')).length, 0);
  map.queryRenderedFeatures = () => [source.data.features[1]];
  map.emit('click', {point:{x:1,y:1}});
  assert.deepEqual(opened.map(item => item.id), ['Q2','Q1'], 'sort the visible items using the new centre');
  layer.setActive(null);
  map.move({lat:52.5,lng:13.4});
  await until(() => requests.length === 2);
  map.move({lat:52.5,lng:13.4});
  await turn();
  assert.equal(requests.length, 2, 'same centre shares the in-flight request');
  map.move({lat:48.857,lng:2.35});
  assert.equal(requests[1].signal.aborted, true);
  requests[1].resolve(reply([page(4,52.5)]));
  await turn();
  assert.equal(layer.getBoards().length, 3, 'late results cannot change session discoveries');
  assert.equal(writes.mock.callCount(), 0);
});
