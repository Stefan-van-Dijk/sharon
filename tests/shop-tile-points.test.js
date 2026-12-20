import test from 'node:test';
import assert from 'node:assert/strict';
import { shopTilePoints } from '../src/core/chains/ShopTilePoints.js';
import pkg from '../package.json' with {type:'json'};
const {fetchShopSource} = await import('../src/core/chains/ShopSource.js?v=' + pkg.version);

function poi(id, group = 'shop', subclass = 'shoes', coordinates = [2.351, 48.857]) {
  return { id, properties: { class: group, subclass, name: 'Testwinkel' },
    geometry: { type: 'Point', coordinates } };
}
function view(features, west = 2.35, east = 2.352) {
  return {
    getZoom: () => 14,
    getBounds: () => ({ getWest: () => west, getEast: () => east,
      getSouth: () => 48.856, getNorth: () => 48.858 }),
    querySourceFeatures(source, options) {
      assert.equal(source, 'openmaptiles');
      assert.equal(options.sourceLayer, 'poi');
      return features;
    }
  };
}

test('overlapping tiles share a typed OSM identity with later discovery, even at a shifted centroid', async () => {
  const node = poi(3208000371);
  const same = poi(node.id, 'shop', 'shoes', [2.35101, 48.857]);
  const points = shopTilePoints(view([node, same, poi(3208000372), poi(3208000373)]));
  assert.deepEqual(points.map(p => p.sourceRef), ['node/320800037', 'way/320800037', 'relation/320800037']);
  assert.equal(new Set(points.map(p => p.id)).size, 3, 'neighbouring stores must not merge by name or position');
  assert.equal(points[0].preview, true);
  assert.equal(points[0].kind, 'shoes');
  assert.equal(shopTilePoints(view([same]))[0].id, points[0].id);
  const result = await fetchShopSource({action:'map',bounds:[2.35,48.856,2.352,48.858]}, {
    fetcher: async () => ({ok:true,json:async () => ({elements:[
      {type:'node',id:320800037,lat:48.85701,lon:2.351,tags:{shop:'shoes',name:'Testwinkel Parijs'}}
    ]})})
  });
  assert.equal(result.points[0][0], points[0].id);
  assert.equal(result.points[0][5], points[0].sourceRef);
});

test('previews require a named shopping POI, a valid point in view and a reliable id', () => {
  const unnamed = poi(31); unnamed.properties.name = '  ';
  const wrongGeometry = poi(32); wrongGeometry.geometry.type = 'LineString';
  const points = shopTilePoints(view([
    ...[null, undefined, -1, 0, 3, 10, 14, 11.5, '21', 1e17].map(id => poi(id)),
    unnamed, wrongGeometry, poi(41,'railway','subway'), poi(42,'car','taxi'),
    poi(51,'shop','vacant'), poi(52,'post','post_box'), poi(53,'library','library'),
    poi(61,'shop','gift',[2.353,48.857]), poi(62,'shop','gift',[2.351,48.859]),
    poi(63,'shop','gift',[2.351,NaN]), poi(71,'post','post_office'),
    poi(72,'grocery','supermarket'), poi(73,'beer','pub'), poi(81,'restaurant','restaurant')
  ]));
  assert.deepEqual(points.map(p => p.kind), ['post_office','supermarket','pub','restaurant']);
});

test('world copies and repeated edge points respect the visible bounds', () => {
  const features = [179.99,-179.99,0].map((lng, index) => poi(101+index,'shop','gift',[lng,48.857]));
  for (const [left, right] of [[179,-179],[179,181],[-181,-179]]) {
    assert.deepEqual(shopTilePoints(view(features,left,right)).map(p => p.coordinates.lng), [179.99,-179.99]);
  }
});

test('low zoom and unavailable map sources leave ordinary discovery in control', () => {
  let queries = 0;
  const map = {...view([]), querySourceFeatures() { queries++; throw Error('style loading'); }};
  assert.deepEqual(shopTilePoints({}), []);
  assert.deepEqual(shopTilePoints({...map,getZoom:()=>13}), []);
  assert.equal(queries,0);
  assert.deepEqual(shopTilePoints(map), []);
  assert.equal(queries,1);
});
