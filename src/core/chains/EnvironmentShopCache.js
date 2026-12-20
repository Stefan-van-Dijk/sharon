const ENDPOINT='https://sharon.life/environment/api/tiles.php';
const SHARED_MISS=Symbol('shared shop storage miss');
const UNSUPPORTED=Symbol('unsupported shop storage');
export class EnvironmentShopCache {
 // Only stored tile reads may overlap. Share the limit with stale background checks.
 reads = new Set();
 async read(bounds,options){
  while(this.reads.size>=2)await Promise.race(this.reads);
  if(options.signal?.aborted)throw new DOMException('Aborted','AbortError');
  const work=this.call('shops-read',bounds,options);
  const slot=work.catch(()=>{});
  this.reads.add(slot);
  try{return await work;}finally{this.reads.delete(slot);}
 }
 constructor(fetcher){this.fetcher=fetcher;this.refreshing=new Set();this.background=Promise.resolve();}
 async call(action,bounds,{signal,force=false,timeoutMs}={}){
  const controller=new AbortController(),abort=()=>controller.abort();
  if(signal?.aborted)abort();signal?.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(abort,timeoutMs??(action==='shops-read'?5000:15000));
  try{
   const response=await this.fetcher(ENDPOINT,{method:'POST',credentials:'omit',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,bounds,force}),signal:controller.signal,redirect:'error'});
   if(!response.ok){
    const error=await response.json?.().catch(()=>null);
    if(action==='shops-read'&&response.status===404&&error?.error==='shop_area_unavailable'&&error.sharedRefresh===true)return SHARED_MISS;
    if(response.status===503&&error?.error==='shop_area_unavailable')throw Object.assign(new Error('De winkelbron is bezet of tijdelijk niet beschikbaar.'),{shopSourceBusy:true});
    return action==='shops-read'&&error?.error!=='shop_area_unavailable'?UNSUPPORTED:null;
   }const data=await response.json();
   const valid=data.storage==='environment-shops-v1'&&data.schema===1&&Array.isArray(data.points);return valid?data:action==='shops-read'?UNSUPPORTED:null;
  }catch(error){if(signal?.aborted||error.shopSourceBusy)throw error;if(controller.signal.aborted&&action==='shops-refresh')throw Object.assign(new Error('De winkelbron reageert traag. Probeer het later opnieuw.'),{shopSourceBusy:true});return null;}
  finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
 }
 async area(bounds,{signal,force=false,onUpdate=()=>{},discover,refreshShared=work=>work()}={}){
  if(force&&!discover)return this.call('shops-refresh',bounds,{signal,force:true});
  let saved;
  try{saved=await this.read(bounds,{signal,timeoutMs:discover?1000:undefined});}
  catch(error){if(signal?.aborted||!discover)throw error;}
  if(saved===UNSUPPORTED){if(discover)return force?discover():null;saved=null;}
  // Use server-side discovery only when both installed PHP endpoints support
  // it. Never send local preview records to the shared area store.
  const shared=saved===SHARED_MISS||saved?.sharedRefresh===true;
  const refresh=()=>{
   if(!shared)return discover?discover():this.call('shops-refresh',bounds,{signal});
   return refreshShared(async()=>{
    const result=await this.call('shops-refresh',bounds,{signal,force,timeoutMs:28000});
    if(!result)throw Object.assign(Error('Winkelgegevens tijdelijk niet beschikbaar.'),{shopSourceBusy:true});
    return result;
   });
  };
  if(force||!saved||saved===SHARED_MISS)return refresh();
  // An existing four-character file may have no coverage or points in this cell.
  if(saved.stale&&saved.points.length===0&&discover)return refresh();
  if(saved.stale){
   const key=JSON.stringify(bounds);
   if(!this.refreshing.has(key)){
    this.refreshing.add(key);
    // Keep old points visible while the source is checked. A failed refresh
    // never replaces a snapshot or advances its successful check date.
    (this.background=this.background.catch(()=>{}).then(()=>signal?.aborted?null:refresh())).then(data=>{if(data&&!data.stale&&!signal?.aborted)onUpdate(data);}).catch(()=>{}).finally(()=>this.refreshing.delete(key));
   }
  }
  return saved;
 }
}
