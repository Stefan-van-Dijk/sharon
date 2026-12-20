import { inBoardViewport, boardViewportLocked, onBoardViewportLock } from './BoardViewport.js?v=0.5.46';
import { inAnalysisRange, ANALYSIS_RANGE_EVENT } from './AnalysisRange.js?v=0.5.46';
import { createViewportSearch } from './ViewportSearch.js?v=0.5.46';
import { sortBoards } from './BoardOrder.js?v=0.5.46';
import { fetchTiqetsPlaces } from './TiqetsSource.js?v=0.5.46';

const EMPTY = {type:'FeatureCollection',features:[]};
export function mountTiqetsLayer(map, {onOpen, onState = () => {}, fetchPlaces = fetchTiqetsPlaces} = {}) {
  const source = 'sharon-tiqets', layer = 'sharon-tiqets-points';
  const rangeEvents = globalThis.window;
  let enabled = false, disposed = false, features = [];
  const ensure = () => {
    if (!map.getSource(source)) map.addSource(source, {type:'geojson',data:EMPTY});
    if (!map.getLayer(layer)) map.addLayer({
      id:layer,type:'circle',source,
      paint:{'circle-radius':7,'circle-color':'#fff','circle-stroke-color':'#008b88','circle-stroke-width':2.5}
    });
  };
  const visible=()=>features.filter(feature=>{const [lng,lat]=feature.geometry.coordinates;return inAnalysisRange({lng,lat},map.getCenter())&&inBoardViewport(map,{lng,lat});});
  const rangeChanged=()=>{if(enabled)map.getSource(source)?.setData({type:'FeatureCollection',features:visible()});};
  rangeEvents?.addEventListener(ANALYSIS_RANGE_EVENT,rangeChanged);
  const clear = () => {
    if (!features.length) return;
    features = [];
    map.getSource(source)?.setData(EMPTY);
  };
  const search = createViewportSearch(map, 450, async (center, signal) => {
    onState('loading');
    try {
      const data = await fetchPlaces(center, {signal});
      if (signal.aborted) return;
      ensure();
      features = data.features;
      map.getSource(source).setData({type:'FeatureCollection',features:visible()});
      onState(features.length ? 'ready' : 'empty', features.length);
    } catch (error) {
      if (signal.aborted) return;
      clear(); onState(error.code === 503 ? 'unconfigured' : 'error');
    }
  });
  let resume = false;
  const schedule = (immediate = false) => {
    if (!enabled || disposed) return;
    if (boardViewportLocked(map)) { resume = true; return; }
    resume = false;
    // Offers are live. Never display an earlier offer in a new area.
    clear();
    if (map.getZoom() < 11) { search.cancel(); onState('zoom'); return; }
    search.schedule(map.getCenter(), {immediate});
  };
  const onMove = () => schedule();
  const click = event => {
    if (!enabled || disposed || !map.getLayer(layer)) return;
    const {x,y} = event.point;
    const hit = map.queryRenderedFeatures([[x-12,y-12],[x+12,y+12]],{layers:[layer]})[0];
    const chosen = hit && features.find(feature => String(feature.id) === String(hit.id));
    if (chosen) onOpen?.(chosen, sortBoards(features,map.getCenter()));
  };
  const stopAreaLock = onBoardViewportLock(map, () => {
    if (!enabled) return;
    if (!boardViewportLocked(map)) { if (resume) schedule(); return; }
    resume = resume || search.busy;
    search.cancel();
    onState(features.length ? 'ready' : 'idle', features.length);
  });
  map.on('moveend', onMove); map.on('click', click);
  return {
    acceptsBoard(board){return enabled&&features.some(item=>String(item.id)===String(board.id));},
    getBoards(){return enabled?visible():[];},
    handles(event){return enabled&&!disposed&&!!map.getLayer(layer)&&map.queryRenderedFeatures([[event.point.x-12,event.point.y-12],[event.point.x+12,event.point.y+12]],{layers:[layer]}).length>0;},
    setEnabled(value) {
      enabled = Boolean(value); search.cancel(); clear();
      if (enabled) { ensure(); schedule(true); } else onState('idle');
    },
    destroy() {
      rangeEvents?.removeEventListener(ANALYSIS_RANGE_EVENT,rangeChanged);
      stopAreaLock();disposed = true; enabled = false; search.destroy(); clear();
      map.off('moveend', onMove); map.off('click', click);
      if (map.getLayer(layer)) map.removeLayer(layer);
      if (map.getSource(source)) map.removeSource(source);
    }
  };
}
