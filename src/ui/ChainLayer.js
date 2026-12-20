import {createShopPointMotion,shopOpacity,shopRadius} from './ShopPointMotion.js?v=0.5.46';
import { informationFeedback } from '../core/information/InformationFeedbackService.js?v=0.5.46';
import { inBoardViewport, boardViewportLocked, onBoardViewportLock } from './BoardViewport.js?v=0.5.46';
import { mountSourceSheetHandle } from './SourceSheetHandle.js?v=0.5.46';
import { focusTextField } from './TextInputFocus.js?v=0.5.46';
import { inAnalysisRange, analysisFetchRadius, analysisRangeLabel, ANALYSIS_RANGE_EVENT } from './AnalysisRange.js?v=0.5.46';
import { SHOP_CATEGORIES, shopCategory, registerMapCategoryIcons } from '../core/chains/ChainCategories.js?v=0.5.46';
import { mountChainFilters } from './ChainFilters.js?v=0.5.46';
import { sortBoards, boardOrderMode, BOARD_ORDER_EVENT, loadBoardSummaries } from './BoardOrder.js?v=0.5.46';
import { closeBoardOrder } from './BoardOrderControls.js?v=0.5.46';
import { createBoardMapAlignment } from './BoardMapAlignment.js?v=0.5.46';
import { shopTilePoints } from '../core/chains/ShopTilePoints.js?v=0.5.46';
import { ChainBrowse, shopViewportBounds } from '../core/chains/ChainBrowse.js?v=0.5.46';
import { placeHidden, activePlace } from './PlaceFeedback.js?v=0.5.46';
import { OSM_MAP_CREDIT } from './EnvironmentAttribution.js?v=0.5.46';
import { openLocationDeck } from './LocationDeck.js?v=0.5.46';
import { openBoardViewer } from './BoardViewer.js?v=0.5.46';
import { localBranches, saveBranchLocation } from '../core/chains/ChainModel.js?v=0.5.46';
import { CHAIN_CATALOG } from '../core/chains/ChainCatalog.js?v=0.5.46';
import { distanceMeters } from '../core/location/GeographicBranchIndex.js?v=0.5.46';
let discoveryBrowse=new ChainBrowse({useAreaStorage:true});
const discoveredBranches=new Map();
let lastShopReset=0;
export function mountChainLayer(map,library,{store,readObjects=()=>store.getAll('objects'),events,location,root,mapDisplay={},initialChainId='',manageToggle=true,externalFilters=null,onFocus=()=>{},beforeOpen=()=>{},onOpen=null}={}){
  const toggle=root.querySelector('[data-chain-toggle]'),select=root.querySelector('[data-chain-filter]'),status=root.querySelector('[data-chain-status]');
  let enabled=Boolean(initialChainId),selected=initialChainId,branches=[],disposed=false,popup=null,revision=0,focusPending=Boolean(initialChainId),places=[],closeDeck=null;
  const sheet=root.querySelector('[data-places-sheet]'),list=root.querySelector('[data-places-list]'),search=root.querySelector('[data-places-search]');
  const listeners=[];
  let browse=discoveryBrowse;const canBrowse=typeof map.getBounds==='function'&&typeof map.getZoom==='function';
  let alignment=null;
  const inRange=branch=>{const center=map.getCenter?.()||location?.latest;return (!center||inAnalysisRange(branch.coordinates,center))&&inBoardViewport(map,branch.coordinates);};
  let catalog=CHAIN_CATALOG,previews=[],local=[],request=null,timer=null,queryRevision=0,boardRevision=0,loadMessage='';
  // The tile, device and shared register can use different ID12s for the
  // same OSM object. Keep one point and one animation throughout promotion.
  const markerIds=new Map();
  let linked=new Set(),tileFrame=null,tileTimer=null;
  const rebuildBranches=()=>{
    const merged=new Map(previews.map(item=>[item.sourceRef,item]));
    for(const item of local)merged.set(item.sourceRef,item);
    for(const [ref,item] of discoveredBranches){
      const previous=merged.get(ref);
      merged.set(ref,previous?{...item,kind:item.kind||previous.kind,chainId:item.chainId||previous.chainId}:item);
    }
    branches=[...merged.values()].filter(item=>!linked.has(item.sourceRef)&&!linked.has(item.id));
  };
  const queueTiles=()=>{
    if(tileFrame!==null||disposed||!enabled||selected||!map.querySourceFeatures||boardViewportLocked(map))return;
    tileFrame=requestAnimationFrame(()=>{
      tileFrame=null;
      if(disposed||!enabled||selected||boardViewportLocked(map)||map.isMoving?.())return;
      const next=shopTilePoints(map);
      if(next.length===previews.length&&next.every((item,i)=>{
        const old=previews[i];
        return item.sourceRef===old.sourceRef&&item.name===old.name&&item.kind===old.kind&&
          item.coordinates.lng===old.coordinates.lng&&item.coordinates.lat===old.coordinates.lat;
      }))return;
      previews=next;rebuildBranches();draw();
    });
  };
  const onTileData=event=>{
    if(event.sourceId==='openmaptiles'&&(event.sourceDataType==='content'||event.isSourceLoaded))queueTiles();
  };
  const candidates=()=>{
    // Boards and source statistics span all discoveries in this session, not just the viewport.
    const own=places.filter(item=>!selected||selected==='@local'||item.data?.chainId===selected);
    return [...own,...(selected==='@local'?[]:branches.filter(item=>!selected||item.chainId===selected))];
  };
  const filters=externalFilters||mountChainFilters(root,{getItems:candidates,getCatalog:()=>catalog,onChange:()=>{draw();window.dispatchEvent(new CustomEvent('sharon-chain-filters-changed'));}});
  const paintOptions=()=>{select.replaceChildren(new Option('Alle bekende locaties',''));select.append(new Option('Opgeslagen locaties','@local'));for(const chain of catalog)select.append(new Option(chain.name,chain.id));select.value=selected;};
  const loadArea=async(networkDelayMs)=>{

    if(disposed||boardViewportLocked(map)||!canBrowse||!enabled||selected==='@local')return;
    const viewport=map.getBounds(),visibleBounds=[viewport.getWest(),viewport.getSouth(),viewport.getEast(),viewport.getNorth()];
    const bounds=shopViewportBounds(map.getCenter?.()||location?.latest,visibleBounds,analysisFetchRadius());
    if(!bounds){queryRevision++;request?.abort();request=null;loadMessage='Winkelbereik is hier niet beschikbaar.';draw();return;}
    const sameView=request&&request.shopSelection===selected&&request.bounds.every((v,i)=>v===bounds[i]);
    if(sameView&&request.loading)return;
    const run=++queryRevision;
    if(!sameView){
      request?.abort();
      request=new AbortController();request.shopSelection=selected;request.bounds=bounds;
    }
    request.loading=true;const signal=request.signal;
    browse.catalog(signal).then(value=>{if(!disposed&&run===queryRevision){catalog=value;paintOptions();}}).catch(()=>{});
    loadMessage='Winkelvestigingen ophalen…';status.textContent=loadMessage;
    const applyArea=area=>{
      if(disposed||run!==queryRevision||signal.aborted)return;
      area.points.forEach(item=>discoveredBranches.set(item.sourceRef,item));
      rebuildBranches();loadBoardSummaries(area.points.filter(inRange));
      loadMessage=area.loading?'Winkels aanvullen… '+area.loaded+'/'+area.total+' gebieden':area.message||
        (area.truncated||area.incomplete?'Gebied gedeeltelijk doorzocht · zoom in voor meer winkels.':'');draw();
    };
    // Show the first cell immediately. Subsequent snapshots are cumulative,
    // so one update per frame is sufficient even with dozens of cache hits.
    let frame=null,latest=null;
    const flush=()=>{frame=null;if(latest)applyArea(latest);latest=null;};
    const progress=area=>{
      latest=area;
      if(area.loaded===1)flush();
      else if(frame===null)frame=requestAnimationFrame(flush);
    };
    try{await browse.progressiveArea(bounds,selected,signal,progress,networkDelayMs);}
    catch(error){
      if(disposed||run!==queryRevision||signal.aborted)return;
      if(latest)applyArea(latest);latest=null;
      loadMessage=error.message+' Lokale gegevens blijven beschikbaar.';draw();
    }finally{
      if(frame!==null)cancelAnimationFrame(frame);
      flush();
      if(run===queryRevision)request.loading=false;
    }
  };
  const storedUpdate=()=>{if(!disposed)schedule();};
  browse.onStoredUpdate=storedUpdate;
  const schedule=(afterMove=false)=>{
    clearTimeout(timer);clearTimeout(tileTimer);
    if(disposed||boardViewportLocked(map)||!enabled||!canBrowse)return;
    if(request&&request.shopSelection!==selected){queryRevision++;request.abort();request=null;loadMessage='';}
    if(selected==='@local')return;
    // On activation let IndexedDB and the first storage read start before a
    // dense tile triggers marker animation. Never wait for the remote reply.
    // Keep the existing debounce after a pan or zoom.
    const preview=!selected&&map.querySourceFeatures&&map.getZoom()>=14;
    timer=setTimeout(()=>loadArea(preview&&!afterMove?0:80),0);
    if(preview&&!afterMove)tileTimer=setTimeout(queueTiles,32);
    else queueTiles();
  };
  listeners.push(onBoardViewportLock(map,()=>{if(!boardViewportLocked(map)){schedule();return;}queryRevision++;request?.abort();request=null;clearTimeout(timer);}));
  const listen=(node,name,fn,options)=>{node?.addEventListener(name,fn,options);listeners.push(()=>node?.removeEventListener(name,fn,options));};
  const showSheet=value=>{
    sheet?.classList.toggle('is-open',value);sheet?.setAttribute('aria-hidden',String(!value));toggle.setAttribute('aria-expanded',String(value));
    if(value){closeBoardOrder(root);const wiki=root.querySelector('[data-source-sheet]');wiki?.classList.remove('is-open');wiki?.setAttribute('aria-hidden','true');root.querySelector('[data-wiki-settings]')?.setAttribute('aria-expanded','false');}
    toggle.setAttribute('aria-label',value?'Winkelmenu sluiten':'Winkelmenu met categorieën openen');
  };
  const ownTitle=item=>String(item.data?.title||item.data?.name||'Locatie');
  const ownAddress=item=>typeof item.data?.address==='string'?item.data.address:[item.data?.address?.street,item.data?.address?.houseNumber,item.data?.address?.city].filter(Boolean).join(' ');
  const openPlace=item=>{
    beforeOpen();popup?.remove();closeDeck?.();showSheet(false);
    if(onOpen){onOpen(item);return;}
    if(item.type==='location'){
      closeDeck=openLocationDeck({store,objects:places,selected:{properties:{id:item.id}},map,location,events,category:SHOP_CATEGORIES[shopCategory(item,catalog)],onLocation:place=>focus(place.data.coordinates)});
    }else showBranch(item);
  };
  const focus=point=>{if(point){onFocus();map.easeTo({center:[Number(point.lng),Number(point.lat)],zoom:map.getZoom?.()??15,duration:400});}};
  const showBranch=(branch,deck=null,navigation=null)=>{
    const deckCenter=deck?.center||map.getCenter?.()||location?.latest;
    alignment?.destroy();alignment=null;closeDeck?.();closeDeck=null;const ticket=++boardRevision;focus(branch.coordinates);activePlace(branch.coordinates);let replacing=false;
    const order=deck||{center:deckCenter,mode:null,items:branches.filter(item=>(!selected||item.chainId===selected)&&inRange(item)&&!placeHidden(item))};
    if(order.mode!==boardOrderMode()){order.items=sortBoards(order.items,order.center);order.mode=boardOrderMode();}
    const available=order.items;
    const moveBranch=step=>{
      if(order.mode!==boardOrderMode()){order.items=sortBoards(order.items,order.center);order.mode=boardOrderMode();}
      const index=order.items.findIndex(item=>item.id===branch.id);
      showBranch(order.items[(index+step+order.items.length)%order.items.length],order);
    };
    alignment=createBoardMapAlignment(map,[branch.coordinates.lng,branch.coordinates.lat]);
    const render=current=>{
      if(closeDeck){replacing=true;closeDeck();replacing=false;}
      closeDeck=openBoardViewer({geometry:{type:'Point',coordinates:[branch.coordinates.lng,branch.coordinates.lat]},properties:{title:branch.name}},{location,events,onLayout:alignment.onLayout,
        onClose:()=>{if(!replacing){boardRevision++;alignment?.destroy();activePlace();navigation?.onClose?.();}},localBoard:{feedbackId:branch.sourceRef,feedbackReference:{source:'openstreetmap',id:branch.sourceRef,uri:'https://www.openstreetmap.org/'+branch.sourceRef},title:branch.name,category:SHOP_CATEGORIES[shopCategory(current,catalog)],credit:'© OpenStreetMap',creditUrl:'https://www.openstreetmap.org/copyright',creditDescription:'© OpenStreetMap contributors · Open Database License (ODbL)',type:current.chainId?chainName(current.chainId):'Winkel',address:current.address||'',description:[current.openingHours,current.loading,current.status==='possibly-closed'?'Mogelijk gesloten':''].filter(Boolean).join(' · '),website:current.website||'https://www.openstreetmap.org/'+branch.sourceRef,
          save:async()=>{const complete=current.remote?await browse.detail(branch):current;const record=await saveBranchLocation(store,complete);events?.emit('location.created',{id:record.id});events?.emit('cards.context.check');}},
        onNext:navigation?navigation.onNext:available.length>1?()=>moveBranch(1):null,
        onPrevious:navigation?navigation.onPrevious:available.length>1?()=>moveBranch(-1):null});
    };
    render(branch.remote?{...branch,loading:'Vestigingsdetails ophalen…'}:branch);
    if(branch.remote)browse.detail(branch).then(full=>{if(!disposed&&ticket===boardRevision)render(full);}).catch(()=>{if(!disposed&&ticket===boardRevision)render({...branch,loading:'Details tijdelijk niet beschikbaar. Open de bron voor meer informatie.'});});
  };
  const chainName=id=>catalog.find(chain=>chain.id===id)?.name||'Winkel';
  const drawList=()=>{
    if(!list)return;
    const term=(search?.value||'').trim().toLocaleLowerCase('nl');
    let matches=candidates().filter(item=>filters.matches(item)).filter(item=>{const own=item.type==='location';return [own?ownTitle(item):item.name,own?ownAddress(item):item.address,own?'':chainName(item.chainId)].join(' ').toLocaleLowerCase('nl').includes(term);});
    const center=map.getCenter?.()||location?.latest;
    matches=sortBoards(matches,center);
    list.replaceChildren();
    for(const item of matches.slice(0,30)){
      const button=document.createElement('button');button.type='button';
      const title=document.createElement('strong'),detail=document.createElement('small');
      title.textContent=item.type==='location'?ownTitle(item):item.name;
      detail.textContent=item.type==='location'?ownAddress(item)||'Opgeslagen locatie':[chainName(item.chainId),item.address,item.status==='possibly-closed'?'Mogelijk gesloten':''].filter(Boolean).join(' · ');
      if(placeHidden(item))detail.textContent+=' · Verborgen op de kaart';
      button.append(title,detail);button.addEventListener('click',()=>openPlace(item));list.append(button);
    }
    if(!matches.length){const empty=document.createElement('p');empty.textContent=term?'Geen locaties gevonden.':'Nog geen locaties in deze selectie. Bewaar een locatie of koppel een keten aan een kaart.';list.append(empty);}
    if(matches.length>30){const more=document.createElement('small');more.textContent='30 van '+matches.length+' · zoek op naam of adres voor andere locaties.';list.append(more);}
  };
  // Board feedback is written to localStorage immediately; remote summaries may lag.
  const feedbackForBranch=branch=>{
    let remote={};
    try {
      const ref={source:'openstreetmap',id:branch.sourceRef,uri:'https://www.openstreetmap.org/'+branch.sourceRef};
      remote=informationFeedback()?.summary(ref)?.own||{};
    } catch {} // Invalid or unavailable feedback must not disable the source.
    try {return {...remote,...JSON.parse(localStorage.getItem('sharon.place.feedback.v1:'+branch.sourceRef)||'{}')};}
    catch {return remote;}
  };
  const source='sharon-chain-branches',points='sharon-chain-points',clusters='sharon-chain-clusters';
  registerMapCategoryIcons(map);
  map.addSource(source,{type:'geojson',data:{type:'FeatureCollection',features:[]},cluster:Boolean(mapDisplay.clusterPoints),clusterRadius:38,clusterMaxZoom:15,attribution:OSM_MAP_CREDIT});
  map.addLayer({id:points,type:'circle',source,filter:['!', ['has','point_count']],paint:{'circle-radius':shopRadius(Math.max(2,Math.min(12,Number(mapDisplay.pointSize)||5))),'circle-color':'#fff','circle-opacity':mapDisplay.showPoints===false?0:shopOpacity(['case',['==',['get','read'],1],0.3,1]),'circle-stroke-opacity':mapDisplay.showPoints===false?0:shopOpacity(['case',['==',['get','read'],1],0.3,1]),'circle-stroke-color':['case',['==',['get','liked'],1],'#d43e54',['==',['get','status'],'possibly-closed'],'#a2aaa8','#486c65'],'circle-stroke-width':2}});
  {
    map.addLayer({id:clusters,type:'circle',source,filter:['has','point_count'],layout:{visibility:mapDisplay.clusterPoints?'visible':'none'},paint:{'circle-radius':18,'circle-color':'#486c65','circle-opacity':0.8}});
    map.addLayer({id:clusters+'-count',type:'symbol',source,filter:['has','point_count'],layout:{visibility:mapDisplay.clusterPoints?'visible':'none','text-field':['get','point_count_abbreviated'],'text-size':12},paint:{'text-color':'#fff'}});
  }
  map.addLayer({id:points+'-names',type:'symbol',source,filter:['!', ['has','point_count']],minzoom:16,layout:{visibility:mapDisplay.showNames?'visible':'none','text-field':['get','title'],'text-size':Math.max(10,Math.min(20,Number(mapDisplay.nameSize)||12)),'text-offset':[0,1.2],'text-optional':true},paint:{'text-opacity':shopOpacity(1),'text-color':'#26392f','text-halo-color':'#fff','text-halo-width':1}});
  map.addLayer({id:points+'-icons',type:'symbol',source,filter:['!', ['has','point_count']],minzoom:15,layout:{visibility:mapDisplay.showIcons?'visible':'none','icon-image':['concat','sharon-category-',['get','category']],'icon-size':Math.max(14,Math.min(32,Number(mapDisplay.iconSize)||20))/24,'icon-allow-overlap':false,'icon-ignore-placement':false},paint:{'icon-opacity':shopOpacity(['case',['==',['get','read'],1],0.3,1])}});
  const motion=createShopPointMotion(map,source);
  let lastPoints='';
  const draw=()=>{
    const center=map.getCenter?.()||location?.latest;
    const visible=enabled?branches.filter(branch=>(!selected||branch.chainId===selected)&&inAnalysisRange(branch.coordinates,center)&&filters.matches(branch)):[];
    const data={type:'FeatureCollection',features:visible.filter(branch=>branch.coordinates).map(branch=>{
      const feedback=feedbackForBranch(branch);
      if(!markerIds.has(branch.sourceRef))markerIds.set(branch.sourceRef,branch.id);
      return {type:'Feature',id:markerIds.get(branch.sourceRef),
      geometry:{type:'Point',coordinates:[branch.coordinates.lng,branch.coordinates.lat]},properties:{id:branch.id,sourceRef:branch.sourceRef,chainId:branch.chainId,title:branch.name,status:branch.status,category:shopCategory(branch,catalog),read:feedback.read?1:0,liked:feedback.liked?1:0}};})};
    const serialized=JSON.stringify(data);if(serialized!==lastPoints){lastPoints=serialized;motion.update(data,linked);}
    toggle.setAttribute('aria-pressed',String(enabled));
    toggle.setAttribute('aria-expanded',String(sheet?.classList.contains('is-open')));
    const sourceButton=root.querySelector('[data-shop-source-toggle]');
    if(sourceButton){sourceButton.setAttribute('aria-pressed',String(enabled));sourceButton.textContent=enabled?'Winkels verbergen':'Winkels tonen';}
    select.hidden=Boolean(sheet)||!enabled;status.hidden=sheet?false:!enabled;
    status.textContent=loadMessage||places.length+' opgeslagen locaties · '+visible.filter(inRange).length+' vestigingen '+analysisRangeLabel()+''+(branches.length?'':'. Vestigingen worden beschikbaar na de eerste geslaagde import.');
    filters.update();drawList();
    const nearby=focusPending?branches.filter(branch=>(!selected||branch.chainId===selected)&&inRange(branch)&&filters.matches(branch)):[];
    if(focusPending&&nearby.length){
      const point=map.getCenter?.()||location?.latest;
      const nearest=point?[...nearby].sort((a,b)=>distanceMeters(point,a.coordinates)-distanceMeters(point,b.coordinates))[0]:nearby[0];
      focusPending=false;focus(nearest.coordinates);
    }
  };
  // Commit a linked place in both map sources together, even if a separate
  // card import is still running. No duplicate is left behind to fade out.
  const syncLocations=(objects,redraw=false)=>{
    places=objects.filter(item=>item.type==='location'&&!item.deletedAt&&!item.archivedAt&&Number.isFinite(item.data?.coordinates?.lat)&&Number.isFinite(item.data?.coordinates?.lng));
    const next=new Set(places.flatMap(item=>[item.data.sourceRef,item.data.branchId,item.data.canonicalBranchId]).filter(Boolean));
    if(next.size===linked.size&&[...next].every(key=>linked.has(key)))return;
    linked=next;lastPoints='';
    if(redraw){rebuildBranches();draw();}
  };
  const refresh=async()=>{
    const run=++revision;
    const [all,objects]=await Promise.all([localBranches(store),readObjects()]);
    if(disposed||run!==revision)return;
    const ids=new Set(objects.filter(item=>item.type==='card'&&!item.deletedAt&&!item.archivedAt&&item.status!=='archived').map(item=>item.chainId));
    local=all.filter(branch=>ids.has(branch.chainId)&&branch.coordinates);
    syncLocations(objects);
    rebuildBranches();
    loadBoardSummaries([...local.filter(inRange),...places]);
    paintOptions();draw();schedule();
  };
  // A tap toggles shop visibility; only an upward swipe opens categories.
  const toggleSource=()=>{
    closeBoardOrder(root);
    enabled=!enabled;
    popup?.remove();
    if(!enabled){
      queryRevision++;request?.abort();request=null;clearTimeout(timer);loadMessage='';
    }
    draw();
    window.dispatchEvent(new CustomEvent('sharon-chain-filters-changed'));
    schedule();
  };
  const openMenu=()=>{
    if(!enabled)enabled=true;
    draw();
    window.dispatchEvent(new CustomEvent('sharon-chain-filters-changed'));
    showSheet(true);
    schedule();
  };
  const onSelect=()=>{selected=select.value;popup?.remove();draw();window.dispatchEvent(new CustomEvent('sharon-chain-filters-changed'));schedule();};
  listen(select,'change',onSelect);
  if(manageToggle)listen(toggle,'click',toggleSource);
  listen(root.querySelector('[data-places-search-toggle]'),'click',()=>{
    const field=root.querySelector('[data-places-search-field]'),button=root.querySelector('[data-places-search-toggle]');
    if(!field)return;field.hidden=!field.hidden;button.setAttribute('aria-expanded',String(!field.hidden));
    if(!field.hidden)focusTextField(search);else{search.value='';drawList();}
  });
  listen(search,'input',drawList);listen(root.querySelector('[data-places-close]'),'click',()=>showSheet(false));
  // Preserve source controls when mounted outside the full environment view,
  // too. A completed upward swipe must not synthesize a source-toggle tap.
  let start=null,suppressClick=false;
  if(manageToggle){
  listen(toggle,'touchstart',event=>{const touch=event.touches?.[0];start=touch?{x:touch.clientX,y:touch.clientY}:null;suppressClick=false;},{passive:true});
  listen(toggle,'touchend',event=>{
    const touch=event.changedTouches?.[0];
    if(start&&touch&&start.y-touch.clientY>35&&Math.abs(touch.clientX-start.x)<start.y-touch.clientY){
      suppressClick=true;
      openMenu();
    }
    start=null;
  },{passive:true});
  listen(toggle,'touchcancel',()=>{start=null;suppressClick=false;},{passive:true});
  listen(toggle,'click',event=>{
    if(!suppressClick)return;
    suppressClick=false;event.stopImmediatePropagation();event.preventDefault();
  },true);
  listen(toggle,'keydown',event=>{
    if(event.key==='ArrowUp'){event.preventDefault();openMenu();}
  });
  }
  listeners.push(mountSourceSheetHandle(sheet,'[data-places-handle]',()=>showSheet(false)));
  const click=event=>{
    if(!enabled||disposed)return;
    const box=[[event.point.x-14,event.point.y-14],[event.point.x+14,event.point.y+14]];
    const feature=map.queryRenderedFeatures(box,{layers:[points]})[0];if(!feature)return;
    const branch=branches.find(item=>feature.properties.sourceRef?item.sourceRef===feature.properties.sourceRef:item.id===feature.properties.id);
    if(!branch)return;
    if(sheet||onOpen){openPlace(branch);return;}
    beforeOpen();focus(branch.coordinates);popup?.remove();const article=document.createElement('article');article.className='sh-chain-popup';
    const title=document.createElement('strong');title.textContent=branch.name;
    const address=document.createElement('p');address.textContent=branch.address;
    article.append(title,address);
    if(branch.status==='possibly-closed'){const note=document.createElement('small');note.textContent='Mogelijk gesloten: deze vestiging ontbreekt in de laatste bronselectie.';article.append(note);}
    if(branch.openingHours){const hours=document.createElement('p');hours.textContent=branch.openingHours;article.append(hours);}
    const save=document.createElement('button');save.type='button';save.textContent='Bewaar bij Locaties';
    const message=document.createElement('small');message.setAttribute('role','status');
    save.addEventListener('click',async()=>{
      save.disabled=true;
      try{const record=await saveBranchLocation(store,branch);message.textContent='Bewaard bij Locaties.';events?.emit('location.created',{id:record.id});events?.emit('cards.context.check');}
      catch{message.textContent='Bewaren is niet gelukt.';save.disabled=false;}
    });
    const link=document.createElement('a');link.href='https://www.openstreetmap.org/'+branch.sourceRef;link.target='_blank';link.rel='noopener noreferrer';link.textContent='OpenStreetMap ↗';
    article.append(save,message,link);
    popup=new library.Popup({maxWidth:'280px'}).setLngLat(feature.geometry.coordinates).setDOMContent(article).addTo(map);
  };
  map.on('click',click);
  const off=events?.on('chains.updated',()=>refresh().catch(()=>{}));
  const offCards=events?.on('cards.changed',()=>refresh().catch(()=>{}));
  const offPlaces=['location.created','location.updated','location.deleted'].map(name=>events?.on(name,()=>refresh().catch(()=>{})));
  // An inactive layer has no markers to reposition. When browsing, the
  // next area updates the source. Only an open list needs immediate reordering.
  const onMoveEnd = () => {
    if (boardViewportLocked(map)) return;
    if (focusPending || sheet?.classList.contains('is-open')) draw();
    schedule(true);
  };
  map.on('moveend',onMoveEnd);
  map.on('sourcedata',onTileData);
  listeners.push(()=>{map.off('sourcedata',onTileData);clearTimeout(tileTimer);if(tileFrame!==null)cancelAnimationFrame(tileFrame);});
  listen(window,BOARD_ORDER_EVENT,draw);
  listen(window,ANALYSIS_RANGE_EVENT,()=>{draw();schedule();window.dispatchEvent(new CustomEvent('sharon-chain-filters-changed'));});
  listen(window,'sharon-information-changed',draw);
  listen(window,'sharon-place-feedback-changed',event=>{draw();if(event.detail?.hidden)activePlace();});
  refresh().catch(()=>{status.hidden=false;status.textContent='Lokale winkelgegevens zijn niet beschikbaar.';});
  const getBoards=()=>enabled?candidates().filter(item=>filters.matches(item)):[];
  return {refresh,syncLocations:objects=>syncLocations(objects,true),openMenu,toggleSource,filterItems:candidates,filterCatalog:()=>catalog,refreshFilters(){draw();window.dispatchEvent(new CustomEvent('sharon-chain-filters-changed'));},resetSession(){queryRevision++;request?.abort();request=null;clearTimeout(timer);discoveredBranches.clear();previews=[];browse.onStoredUpdate=null;
    browse=discoveryBrowse=new ChainBrowse({useAreaStorage:true,forceRefresh:Date.now()-lastShopReset<5000,sourceLimit:browse.sourceLimit});
    lastShopReset=Date.now();browse.onStoredUpdate=storedUpdate;rebuildBranches();loadMessage='';draw();schedule();},getBoards,acceptsBoard(item){return enabled&&(!selected||selected==='@local'&&item.type==='location'||item.chainId===selected||item.data?.chainId===selected)&&filters.matches(item);},allowsLocation(item){return !placeHidden(item);},openBoard(item,navigation){
    if(item.type==='location'){
      closeDeck=openLocationDeck({store,objects:[item],selected:{properties:{id:item.id}},map,location,events,navigation,category:SHOP_CATEGORIES[shopCategory(item,catalog)],onLocation:place=>focus(place.data.coordinates)});
    }else showBranch(item,null,navigation);
  },closeBoard(){alignment?.destroy();boardRevision++;closeDeck?.();closeDeck=null;activePlace();},handles(event){return enabled&&!disposed&&map.queryRenderedFeatures([[event.point.x-14,event.point.y-14],[event.point.x+14,event.point.y+14]],{layers:[points]}).length>0;},destroy(){if(browse.onStoredUpdate===storedUpdate)browse.onStoredUpdate=null;motion.destroy();if(!externalFilters)filters.destroy();alignment?.destroy();disposed=true;revision++;queryRevision++;boardRevision++;request?.abort();clearTimeout(timer);popup?.remove();closeDeck?.();off?.();offCards?.();offPlaces.forEach(off=>off?.());listeners.forEach(off=>off());map.off('click',click);map.off('moveend',onMoveEnd);}};
}
