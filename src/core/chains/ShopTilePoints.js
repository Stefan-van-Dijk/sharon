import { shopIdentity } from './ShopSource.js?v=0.5.46';

// OpenFreeMap's OpenMapTiles POIs also include transit, offices, schools, etc.
// Some groups mix shops with unrelated amenities (e.g. books and library).
const groups = new Map([
  ['shop', null], ['clothing_store', null], ['alcohol_shop', null],
  ['laundry', null], ['music', null],
  ['grocery', ['supermarket', 'deli', 'delicatessen', 'department_store', 'greengrocer']],
  ['car', ['car', 'car_repair', 'car_parts']], ['art_gallery', ['art']],
  ['library', ['books']], ['post', ['post_office']], ['beer', ['pub']],
  ['fuel', ['fuel', 'charging_station']], ['bar', ['bar']],
  ...['bakery', 'bicycle', 'butcher', 'hairdresser', 'ice_cream', 'restaurant',
    'cafe', 'fast_food', 'pub', 'pharmacy', 'charging_station', 'bank', 'post_office']
    .map(kind => [kind, [kind]])
]);
const query = { sourceLayer: 'poi', filter: ['all', ['has', 'name'], ['in', 'class', ...groups.keys()]] };

// Planetiler OsmElement.vectorTileFeatureId with OpenFreeMap's multiplier 10.
// Only the typed OSM reference can identify a point across tile buffers and
// later source results. A name or an approximate position cannot do that.
const types = [null, 'node', 'way', 'relation'];
function sourceReference(id) {
  if (!Number.isSafeInteger(id) || id < 11) return null;
  const type = types[id % 10];
  return type ? type + '/' + Math.floor(id / 10) : null;
}

export function shopTilePoints(map) {
  // At lower zoom levels the tile provider omits retail POIs. A missing
  // preview never indicates complete coverage of the area.
  if (!map?.querySourceFeatures || map.getZoom?.() < 14) return [];
  const bounds = map.getBounds?.();
  const west = bounds?.getWest?.(), east = bounds?.getEast?.();
  const south = bounds?.getSouth?.(), north = bounds?.getNorth?.();
  if (![west, east, south, north].every(Number.isFinite)) return [];
  const right = east < west ? east + 360 : east;
  let features;
  try {
    features = map.querySourceFeatures('openmaptiles', query);
  } catch {
    // Style/source replacement may race the preview. Normal discovery continues.
    return [];
  }
  const points = new Map();
  for (const feature of features || []) {
    const properties = feature?.properties;
    const group = properties?.class;
    if (!groups.has(group) || typeof properties.name !== 'string') continue;
    const name = properties.name.trim(), kind = properties.subclass || group;
    const allowed = groups.get(group);
    if (!name || typeof kind !== 'string' || ['vacant', 'no'].includes(kind) ||
        (allowed && !allowed.includes(kind))) continue;
    const sourceRef = sourceReference(feature.id);
    if (!sourceRef || points.has(sourceRef)) continue;
    const geometry = feature.geometry;
    if (geometry?.type !== 'Point' || !Array.isArray(geometry.coordinates)) continue;
    const [lng, lat] = geometry.coordinates;
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lng) > 180 ||
        Math.abs(lat) > 90 || lat < south || lat > north) continue;
    // The camera may display a world copy on either side of the antimeridian.
    if (lng + 360 * Math.ceil((west - lng) / 360) > right) continue;
    points.set(sourceRef, {
      id: shopIdentity(sourceRef, false), sourceRef, coordinates: {lng, lat}, name, kind,
      chainId: '', status: 'active', world: true, remote: true, preview: true
    });
    if (points.size === 2000) break;
  }
  return [...points.values()];
}
