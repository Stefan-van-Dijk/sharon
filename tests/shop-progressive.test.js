import test from 'node:test';
import assert from 'node:assert/strict';
import {ChainBrowse,shopAreaPlan} from '../src/core/chains/ChainBrowse.js';
const bounds=[4.401,51.221,4.403,51.223];
test('small boxes cover the viewport exactly and wide views stay explicitly incomplete',()=>{
 const plan=shopAreaPlan(bounds);assert.equal(plan.incomplete,false);
 const area=plan.boxes.reduce((sum,b)=>sum+(b[2]-b[0])*(b[3]-b[1]),0);
 assert.ok(Math.abs(area-(bounds[2]-bounds[0])*(bounds[3]-bounds[1]))<1e-10);
 for(const b of plan.boxes){assert.ok(b[2]-b[0]<=0.002000001);assert.ok(b[3]-b[1]<=0.002000001);assert.ok(b[0]>=bounds[0]&&b[2]<=bounds[2]&&b[1]>=bounds[1]&&b[3]<=bounds[3]);}
 const wide=shopAreaPlan([4.3,51.1,4.5,51.3]);assert.equal(wide.boxes.length,4);assert.equal(wide.incomplete,true);
});
test('progress arrives before completion, requests are sequential, covering cells are reused',async()=>{
 let requests=0,active=0;const progress=[];
 const browse=new ChainBrowse({requestIntervalMs:0,fetcher:async(_url,options)=>{
  assert.equal(active++,0);requests++;await Promise.resolve();active--;
  const {bounds:b}=JSON.parse(options.body);
  return {ok:true,json:async()=>({schema:1,version:'v1-'+'a'.repeat(24),coverage:'WORLD',truncated:false,points:[['point0000001','',Math.round(b[0]*1e6),Math.round(b[1]*1e6),'Bakker','node/1']]})};
 }});
 const result=await browse.progressiveArea(bounds,'',undefined,p=>progress.push(p));
 assert.ok(progress.length>1);assert.equal(progress[0].loading,true);assert.equal(progress.at(-1).loading,false);assert.equal(result.points.length,1);
 const count=requests;await browse.progressiveArea(bounds);assert.equal(requests,count);
});
test('cancellation stops remaining cells and failed cells are not recorded as complete',async()=>{
 const controller=new AbortController();let calls=0;
 const browse=new ChainBrowse({requestIntervalMs:0});
 browse.area=async()=>{calls++;return {points:[],truncated:false};};
 await assert.rejects(browse.progressiveArea(bounds,'',controller.signal,()=>controller.abort()),{name:'AbortError'});assert.equal(calls,1);
 const failing=new ChainBrowse({requestIntervalMs:0,fetcher:async()=>{throw Error('Offline');}});
 await assert.rejects(failing.progressiveArea(bounds));assert.equal(failing.areas.length,0);
});
test('dense areas stop at 2000 unique points and never claim complete viewport coverage',async()=>{
 let calls=0;const browse=new ChainBrowse({requestIntervalMs:0});
 browse.area=async()=>{calls++;return {truncated:false,points:Array.from({length:2000},(_,i)=>({sourceRef:'node/'+i}))};};
 const result=await browse.progressiveArea(bounds);
 assert.equal(calls,1);assert.equal(result.points.length,2000);assert.equal(result.incomplete,true);
});

const snapshot={schema:1,storage:'environment-shops-v1',coverage:'WORLD',version:'v1-'+'a'.repeat(24),points:[],truncated:false};
const response=data=>({ok:true,json:async()=>data});
const turn=()=>new Promise(resolve=>setImmediate(resolve));

test('two Sharon tile reads can overlap and a slow centre cannot block a ready neighbour',async()=>{
 let release,calls=0,active=0,peak=0;
 const browse=new ChainBrowse({useAreaStorage:true,fetcher:async(url,options)=>{
  assert.ok(url.includes('tiles.php'));assert.equal(JSON.parse(options.body).action,'shops-read');
  peak=Math.max(peak,++active);
  const number=++calls;
  if(number===1)await new Promise(r=>release=r);
  active--;
  return response({...snapshot,points:[['point000000'+number,'',4402000,51222000,'Winkel','node/'+number]]});
 }});
 const progress=[];
 const work=browse.progressiveArea(bounds,'',undefined,area=>progress.push(area));
 await turn();
 try{
  assert.equal(peak,2);assert.equal(calls,4);
  assert.equal(progress[0].points[0].sourceRef,'node/2');
 }finally{release();}
 const area=await work;
 assert.equal(area.points.length,4);assert.equal(area.incomplete,false);
 await browse.progressiveArea(bounds);assert.equal(calls,4);
});

test('memory precedes disk, and the directional rim reads local snapshots only',async()=>{
 const browse=new ChainBrowse({useAreaStorage:true,fetcher:()=>{throw Error('Network forbidden');}});
 const east=shopAreaPlan(bounds,4,[1,0]).boxes;
 assert.ok(east[0][0]>shopAreaPlan(bounds,4,[-1,0]).boxes[0][0]);
 browse.setViewport([4.391,51.221,4.393,51.223]);
 const key=b=>'map:'+JSON.stringify([b,'']);
 browse.cache.set(key(east[0]),{at:Date.now(),data:snapshot});
 const reads=[];
 browse.diskCache={get:async k=>{reads.push(k);return {at:Date.now(),data:snapshot};}};
 let first;
 await browse.progressiveArea(bounds,'',undefined,()=>{first??=reads.length;},10000);
 assert.equal(first,0);assert.equal(reads.length,7);
 const rim=reads.slice(-4).map(k=>JSON.parse(k.slice(4))[0]);
 assert.equal(rim.filter(b=>b[0]>=bounds[2]).length,3);
 assert.ok(rim.every(b=>browse.cache.has(key(b))));
});

for(const mode of ['regional','legacy'])test('parallel misses stay paced across viewport changes via '+mode,async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout']});
 const calls=[];
 const browse=new ChainBrowse({useAreaStorage:true,fetcher:async(url,options)=>{
  if(url.includes('tiles.php'))return {ok:false,status:404,json:async()=>({error:mode==='regional'?'shop_area_unavailable':'not_installed'})};
  calls.push({url,at:Date.now()});
  return response(mode==='regional'?{elements:[]}:snapshot);
 }});
 const controller=new AbortController();
 const first=browse.progressiveArea(bounds,'',controller.signal);
 await turn();
 assert.equal(calls.length,1);assert.ok(calls[0].url.includes(mode==='regional'?'dresel':'chains.php'));
 controller.abort();
 await assert.rejects(first,{name:'AbortError'});
 const next=browse.progressiveArea([5.0001,52.0001,5.0019,52.0019]);
 await turn();t.mock.timers.tick(1099);await turn();
 assert.equal(calls.length,1);
 t.mock.timers.tick(1);await next;
 assert.equal(calls.length,2);assert.equal(calls[1].at-calls[0].at,1100);
});

test('a viewport cancellation aborts both in-flight storage reads without starting discovery',async()=>{
 const controller=new AbortController(),signals=[];
 const browse=new ChainBrowse({useAreaStorage:true,fetcher:async(url,{signal})=>{
  assert.ok(url.includes('tiles.php'));signals.push(signal);
  return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)));
 }});
 const work=browse.progressiveArea(bounds,'',controller.signal);
 await turn();controller.abort();
 await assert.rejects(work,{name:'AbortError'});
 assert.equal(signals.length,2);assert.ok(signals.every(s=>s.aborted));
 assert.equal(browse.areas.length,0);
});
