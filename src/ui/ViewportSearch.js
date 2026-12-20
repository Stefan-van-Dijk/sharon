import { boardViewportLocked } from './BoardViewport.js?v=0.5.46';

// One live search per layer. Keep only the latest centre while the style is
// loading. Source-specific coverage, data retention and rate limits stay local.
export function createViewportSearch(map, delay, load) {
  let timer = null;
  let pending = null;
  let active = null;

  function cancel() {
    clearTimeout(timer);
    timer = null;
    pending = null;
    active?.controller.abort();
    active = null;
  }

  async function start() {
    timer = null;
    if (!pending || boardViewportLocked(map) || !map.isStyleLoaded()) return;
    const job = { ...pending, controller: new AbortController() };
    active = job;
    pending = null;
    try {
      await load(job.center, job.controller.signal);
    } finally {
      if (active === job) active = null;
    }
  }

  function schedule(center, { immediate = false, radius } = {}) {
    if (boardViewportLocked(map)) return;
    if (active && active.center.lat === center.lat && active.center.lng === center.lng &&
        active.radius === radius) return;
    cancel();
    pending = { center: { lat: center.lat, lng: center.lng }, radius };
    if (immediate) start();
    else timer = setTimeout(start, delay);
  }

  const onIdle = () => { if (pending && timer === null) start(); };
  map.on('idle', onIdle);
  return {
    schedule, cancel,
    get busy() { return Boolean(active || pending); },
    destroy() { cancel(); map.off('idle', onIdle); }
  };
}
