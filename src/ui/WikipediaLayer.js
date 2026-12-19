import { registerMapCategoryIcons } from '../core/chains/ChainCategories.js?v=0.5.45';
import { inBoardViewport, boardViewportLocked, onBoardViewportLock } from './BoardViewport.js?v=0.5.45';
import { createViewportSearch } from './ViewportSearch.js?v=0.5.45';
import { analysisRange, inAnalysisRange, analysisFetchRadius, ANALYSIS_RANGE_EVENT } from './AnalysisRange.js?v=0.5.45';
import { sortBoards, boardOrderMode } from './BoardOrder.js?v=0.5.45';
import { informationFeedback } from '../core/information/InformationFeedbackService.js?v=0.5.45';
import { wikipediaReference, informationRank, distanceMeters } from '../core/information/InformationItem.js?v=0.5.45';
import { environmentIdForPoint } from '../core/location/EnvironmentIdentifier.js?v=0.5.45';
const EMPTY = { type: 'FeatureCollection', features: [] };
const discoveryMemory=new Map();
export function wikiFeatures(pages = []) {
  const seen = new Set();
  return { type: 'FeatureCollection', features: pages.flatMap(page => {
    const id = page?.pageprops?.wikibase_item, point = page?.coordinates?.[0];
    if (!/^Q[1-9][0-9]*$/.test(id || '') || !Number.isFinite(point?.lat) || !Number.isFinite(point?.lon) || seen.has(id)) return [];
    seen.add(id);
    return [{ type: 'Feature', id, geometry: { type: 'Point', coordinates: [point.lon, point.lat] }, properties: {
      source:'wikipedia', uri:'https://www.wikidata.org/entity/' + id, pageid:Number(page.pageid), language:page.language,
      wikidata: id, area: environmentIdForPoint({ lat: point.lat, lng: point.lon }, 6),
      title: String(page.title || ''), image: /^https:\/\//.test(page.thumbnail?.source || '') ? page.thumbnail.source : '', description: String(page.extract || '').slice(0, 350), categories: (page.categories || []).map(c => String(c.title || '').replace(/^Category:|^Categorie:/i,'')).slice(0,40),
      url: 'https://' + page.language + '.wikipedia.org/?curid=' + Number(page.pageid)
    }}];
  }) };
}
export async function fetchWikipediaPlaces(center, { language = 'nl', signal, fetcher = fetch } = {}) {
  if (!Number.isFinite(center?.lat) || !Number.isFinite(center?.lng)) return EMPTY;
  const lang = /^[a-z]{2,3}$/.test(language) ? language : 'nl';
  const params = new URLSearchParams({ action: 'query', format: 'json', origin: '*', generator: 'geosearch',
    ggscoord: center.lat + '|' + center.lng, ggsradius: String(analysisFetchRadius()), ggslimit: '40',
    prop: 'coordinates|pageprops|extracts|pageimages|categories', cllimit: 'max', pithumbsize: '480', exintro: '1', explaintext: '1', exsentences: '2', colimit: 'max' });
  const response = await fetcher('https://' + lang + '.wikipedia.org/w/api.php?' + params, { signal });
  if (!response.ok) throw new Error('Wikipedia is tijdelijk niet bereikbaar');
  const data = await response.json();
  if(data?.error||!data?.query)throw new Error('Wikipedia gaf geen geldig zoekresultaat');
  const pages=Object.values(data.query.pages || {});
  return {...wikiFeatures(pages.map(page => ({ ...page, language: lang }))),truncated:pages.length>=40||Boolean(data.continue)};
}
export function mountWikipediaLayer(map, library, { language = 'nl', mapDisplay = {}, onOpen = null, onLoadState = null } = {}) {
  const sourceId = 'sharon-wikipedia', layerId = 'sharon-wikipedia-points';
  let enabled = false, disposed = false, popup = null;
  let currentFeatures = [];
  if(!discoveryMemory.has(language))discoveryMemory.set(language,{features:new Map(),areas:[]});
  const {features:knownFeatures,areas:discoveredAreas}=discoveryMemory.get(language);
  let activeId = null;
  let pulseFrame = null;
  const activeLayer = 'sharon-wikipedia-active-pulse';
  let sortMode = boardOrderMode();
  let filters = [];
  let categoryFilters = [];
  const categoriesFor = feature => {
    const text = (feature.properties?.categories || []).join(' ').toLowerCase();
    const groups = [];
    if (/monument|histor|erfgoed|kasteel|kerk|archeolog|oorlog|geschiedenis/.test(text)) groups.push('erfgoed');
    if (/gebouw|architect|brug|toren|bouwwerk|constructie/.test(text)) groups.push('bouw');
    if (/natuur|bos|park|rivier|meer|landschap|flora|fauna/.test(text)) groups.push('natuur');
    if (/kunst|museum|cultuur|theater|beeld|muziek/.test(text)) groups.push('cultuur');
    if (/spoor|station|weg|vervoer|haven|infrastructuur|kanaal/.test(text)) groups.push('vervoer');
    return groups.length ? groups : ['overig'];
  };
  const feedback = id => {
    try { const current=informationFeedback()?.summary({source:'wikipedia',id})?.own||{};return {...current,...JSON.parse(localStorage.getItem('sharon.wiki.feedback.v1:' + id) || '{}')}; }
    catch { return {}; }
  };
  const reportCounts = () => {
    const features = enabled ? [...knownFeatures.values()] : [];
    const groups = Object.fromEntries(['erfgoed','bouw','natuur','cultuur','vervoer','overig'].map(key => [key,{total:0,read:0,liked:0,disliked:0,hidden:0}]));
    for (const feature of features) {
      const state = feedback(String(feature.properties?.wikidata || feature.id));
      for (const key of categoriesFor(feature)) {
        const item = groups[key]; if (!item) continue;
        item.total++; if (state.read) item.read++; if (state.liked) item.liked++;
        if (state.disliked) item.disliked++; if (state.hidden) item.hidden++;
      }
    }
    window.dispatchEvent(new CustomEvent('sharon-wiki-counts-changed',{detail:{groups,total:features.length}}));
  };
  const acceptsBoard = feature => matches(feature, feedback(String(feature.properties?.wikidata || feature.id)));
  const matches = (feature, state) => {
    if (!enabled) return false;
    if (!filters.length && !categoryFilters.length) return !state.hidden;
    const statusMatch = filters.some(filter => filter === 'hidden' ? !!state.hidden : filter === 'unread' ? !state.read && !state.hidden : filter === 'read' ? !!state.read && !state.hidden : filter === 'liked' ? !!state.liked && !state.hidden : filter === 'disliked' ? !!state.disliked && !state.hidden : false);
    const categoryMatch = !state.hidden && categoryFilters.some(group => categoriesFor(feature).includes(group));
    return statusMatch || categoryMatch;
  };
  let lastData='';
  const redraw = () => {
    if (!enabled) return;
    const center = map.getCenter();
    let features = [];
    for (const feature of knownFeatures.values()) {
      const [lng, lat] = feature.geometry.coordinates;
      if (!inAnalysisRange({lng,lat}, center)) continue;
      const state = feedback(String(feature.properties?.wikidata || feature.id));
      if (!matches(feature, state)) continue;
      features.push({...feature, properties:{...feature.properties, category:categoriesFor(feature)[0], read:state.read ? 1 : 0, liked:state.liked ? 1 : 0}});
    }
    const information = informationFeedback();
    const score = feature => {
      const [lng,lat] = feature.geometry.coordinates;
      return informationRank(information?.summary(wikipediaReference(feature)), distanceMeters(center,{lat,lng}),sortMode);
    };
    if (sortMode === 'relevant' || sortMode === 'popular') features = features.filter(feature => score(feature) !== -Infinity);
    // A map pan changes board order, not the contents of the GeoJSON source.
    // Sort only the visible boards on selection.
    currentFeatures = features;
    const data={type:'FeatureCollection',features},serialized=JSON.stringify(data);
    if(serialized!==lastData){lastData=serialized;map.getSource(sourceId)?.setData(data);}
    reportCounts();
  };
  const pulse = () => {
    if (disposed || !enabled || !activeId) return;
    const t = (performance.now() % 2200) / 2200;
    if (map.getLayer(activeLayer)) {
      map.setPaintProperty(activeLayer, 'circle-radius', 9 + t * 13);
      map.setPaintProperty(activeLayer, 'circle-opacity', .22 * (1-t));
    }
    pulseFrame = requestAnimationFrame(pulse);
  };
  const setActive = feature => {
    const id = feature ? String(feature.properties?.wikidata || feature.id || '') : null;
    if (activeId === id) return;
    activeId = id;
    if (map.getLayer(activeLayer)) map.setFilter(activeLayer, ['==', ['get','wikidata'], activeId || '__none__']);
    if (pulseFrame !== null) cancelAnimationFrame(pulseFrame);
    const animate = enabled && activeId && !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    pulseFrame = animate ? requestAnimationFrame(pulse) : null;
  };
  const ensure = () => {
    if (!map.getSource(sourceId)) map.addSource(sourceId, { type: 'geojson', data: EMPTY, cluster:Boolean(mapDisplay.clusterPoints), clusterRadius:38, clusterMaxZoom:15 });
    if (!map.getLayer(activeLayer)) map.addLayer({ id:activeLayer, type:'circle', source:sourceId,
      filter:['==',['get','wikidata'],'__none__'],
      paint:{'circle-radius':9,'circle-color':'#547da0','circle-opacity':0.18,'circle-stroke-width':0} });
    if (!map.getLayer(layerId)) map.addLayer({ id: layerId, type: 'circle', source: sourceId, filter:['!', ['has','point_count']],
      paint: { 'circle-radius': Math.max(2,Math.min(12,Number(mapDisplay.pointSize)||5)), 'circle-color':'#ffffff', 'circle-opacity':mapDisplay.showPoints===false?0:['case',['==',['get','read'],1],0.3,1], 'circle-stroke-color':['case',['==',['get','liked'],1],'#d43e54','#547da0'], 'circle-stroke-opacity':mapDisplay.showPoints===false?0:['case',['==',['get','liked'],1],1,['==',['get','read'],1],0.3,1], 'circle-stroke-width':2.5 } });
    {
      registerMapCategoryIcons(map);
      if(!map.getLayer(sourceId+'-icons'))map.addLayer({id:sourceId+'-icons',type:'symbol',source:sourceId,minzoom:15,filter:['!', ['has','point_count']],layout:{visibility:mapDisplay.showIcons?'visible':'none','icon-image':['concat','sharon-category-',['get','category']],'icon-size':Math.max(14,Math.min(32,Number(mapDisplay.iconSize)||20))/24},paint:{'icon-opacity':['case',['==',['get','read'],1],0.3,1]}});
    }
    if(!map.getLayer(sourceId+'-clusters')){
      map.addLayer({id:sourceId+'-clusters',type:'circle',source:sourceId,filter:['has','point_count'],layout:{visibility:mapDisplay.clusterPoints?'visible':'none'},paint:{'circle-radius':18,'circle-color':'#344d6b'}});
      map.addLayer({id:sourceId+'-cluster-count',type:'symbol',source:sourceId,filter:['has','point_count'],layout:{visibility:mapDisplay.clusterPoints?'visible':'none','text-field':['get','point_count_abbreviated'],'text-size':12},paint:{'text-color':'#fff'}});
    }
    if(!map.getLayer(sourceId+'-names'))map.addLayer({id:sourceId+'-names',type:'symbol',source:sourceId,filter:['!', ['has','point_count']],minzoom:16,layout:{visibility:mapDisplay.showNames?'visible':'none','text-field':['get','title'],'text-size':Math.max(10,Math.min(20,Number(mapDisplay.nameSize)||12)),'text-offset':[0,1.2],'text-optional':true},paint:{'text-color':'#263c56','text-halo-color':'#fff','text-halo-width':1}});
  };
  const clear = () => { currentFeatures = []; lastData=''; setActive(null); map.getSource(sourceId)?.setData(EMPTY); };
  let lastState;
  const reportLoad = state => {
    if (lastState === state) return;
    lastState = state;
    onLoadState?.(state);
  };
  const search = createViewportSearch(map, 120, async (center, signal) => {
    const radius = analysisFetchRadius();
    reportLoad('loading');
    try {
      const data = await fetchWikipediaPlaces(center, { language, signal });
      if (signal.aborted) return;
      ensure();
      data.features.forEach(f => knownFeatures.set(String(f.id), f));
      discoveredAreas.push({center, radius, truncated: data.truncated === true});
      if (data.features.length) {
        redraw();
        informationFeedback()?.load(data.features.map(wikipediaReference)).catch(() => {});
      }
    } catch (error) {
      if (!signal.aborted) { console.warn('Wikipedia-laag:', error.message); reportLoad('error'); }
    } finally {
      if (!signal.aborted) reportLoad('idle');
    }
  });
  const schedule = () => {
    if (!enabled || disposed || boardViewportLocked(map)) return;
    const center = map.getCenter(), radius = analysisFetchRadius(), bounds = map.getBounds?.();
    const corners = bounds && [
      {lng:bounds.getWest(), lat:bounds.getSouth()}, {lng:bounds.getEast(), lat:bounds.getSouth()},
      {lng:bounds.getWest(), lat:bounds.getNorth()}, {lng:bounds.getEast(), lat:bounds.getNorth()}
    ];
    // Small pans usually stay inside the most recently discovered area.
    for (let i = discoveredAreas.length - 1; i >= 0; i--) {
      const area = discoveredAreas[i];
      if (area.radius < radius) continue;
      const sameCenter = Math.abs(center.lat-area.center.lat)<0.000001 && Math.abs(center.lng-area.center.lng)<0.000001;
      if (sameCenter || (!area.truncated && corners?.every(point => distanceMeters(area.center,point) <= area.radius))) {
        search.cancel();
        reportLoad('idle');
        return;
      }
    }
    search.schedule(center, {radius});
  };
  const onMove = () => {
    if (!enabled || boardViewportLocked(map)) return;
    if (!analysisRange().unlimited || sortMode === 'relevant' || sortMode === 'popular') redraw();
    schedule();
  };
  const click = event => {
    if (!enabled || !map.getLayer(layerId)) return;
    const point = event.point;
    const feature = map.queryRenderedFeatures([[point.x - 14, point.y - 14], [point.x + 14, point.y + 14]], { layers: [layerId] })[0];
    if (!feature) return;
    if (typeof onOpen === 'function') {
      const visible = currentFeatures.filter(item => {
        const [lng, lat] = item.geometry.coordinates;
        return inBoardViewport(map, {lng, lat});
      });
      const chosen = visible.find(item => item.id === feature.id) || feature;
      setActive(chosen);
      onOpen(chosen, sortBoards(visible, map.getCenter(), sortMode));
      return;
    }
    popup?.remove(); const node = document.createElement('article');
    node.style.cssText = 'width:min(76vw,310px);max-height:55vh;overflow:auto;font:inherit;line-height:1.45';
    if (feature.properties.image) {
      const photo = document.createElement('img');
      photo.src = feature.properties.image;
      photo.alt = '';
      photo.loading = 'lazy';
      photo.referrerPolicy = 'no-referrer';
      photo.style.cssText = 'display:block;width:100%;max-height:190px;object-fit:cover;border-radius:8px;margin-bottom:10px';
      node.append(photo);
    }
    const heading = document.createElement('strong'); heading.textContent = feature.properties.title; heading.style.cssText = 'display:block;font-size:17px;margin-bottom:6px'; node.append(heading);
    if (feature.properties.description) { const p = document.createElement('p'); p.textContent = feature.properties.description; p.style.cssText = 'margin:6px 0 12px'; node.append(p); }
    const link = document.createElement('a'); link.href = feature.properties.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = 'Lees meer op Wikipedia ↗'; link.style.cssText = 'display:inline-block;padding:8px 0;font-weight:600'; node.append(link);
    popup = new library.Popup({ maxWidth: '340px', closeButton: true, closeOnClick: true, offset: 14 }).setLngLat(feature.geometry.coordinates).setDOMContent(node).addTo(map);
  };
  const onFeedbackChanged = () => {
    redraw();
    // Updating GeoJSON is asynchronous in MapLibre; refresh the paint expression
    // as well so the visible marker changes immediately on supported devices.
    if (map.getLayer(layerId)) map.triggerRepaint();
  };
  window.addEventListener('sharon-wiki-feedback-changed',onFeedbackChanged);
  window.addEventListener('sharon-information-changed',onFeedbackChanged);
  const stopAreaLock=onBoardViewportLock(map,()=>{if(!boardViewportLocked(map)){onMove();return;}search.cancel();reportLoad('idle');});
  const rangeChanged=()=>{redraw();schedule();};
  window.addEventListener(ANALYSIS_RANGE_EVENT,rangeChanged);
  map.on('moveend', onMove); map.on('click', click);
  const enter = () => { map.getCanvas().style.cursor = 'pointer'; };
  const leave = () => { map.getCanvas().style.cursor = ''; };
  map.on('mouseenter', layerId, enter); map.on('mouseleave', layerId, leave);
  return {
    resetSession() {
      search.cancel();
      reportLoad('idle');
      knownFeatures.clear();
      discoveredAreas.length = 0;
      clear();
      reportCounts();
      if (enabled) schedule();
    },
    acceptsBoard, setActive,
    getBoards() { return enabled ? [...knownFeatures.values()].filter(acceptsBoard) : []; },
    handles(event) {
      if (!enabled || !map.getLayer(layerId)) return false;
      const {x,y} = event.point;
      return map.queryRenderedFeatures([[x-14,y-14],[x+14,y+14]],{layers:[layerId]}).length > 0;
    },
    setSort(value) {
      sortMode = ['discover','nearby','relevant','popular'].includes(value) ? value : 'discover';
      if (enabled) redraw();
    },
    setFilters(values, categories = []) {
      filters = values || [];
      categoryFilters = categories;
      redraw();
    },
    setEnabled(value) {
      enabled = Boolean(value);
      search.cancel();
      reportLoad('idle');
      if (enabled) { ensure(); redraw(); schedule(); }
      else { clear(); reportCounts(); popup?.remove(); }
    },
    destroy() {
      stopAreaLock();
      window.removeEventListener(ANALYSIS_RANGE_EVENT,rangeChanged);
      window.removeEventListener('sharon-information-changed',onFeedbackChanged);
      window.removeEventListener('sharon-wiki-feedback-changed',onFeedbackChanged);
      if (pulseFrame !== null) cancelAnimationFrame(pulseFrame);
      disposed = true;
      enabled = false;
      search.destroy();
      reportLoad('idle');
      popup?.remove();
      map.off('moveend', onMove);
      map.off('click', click);
      map.off('mouseenter', layerId, enter);
      map.off('mouseleave', layerId, leave);
    }
  };
}
