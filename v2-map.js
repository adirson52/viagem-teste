const TILE_SIZE = 256;
const MAX_LAT = 85.05112878;
const wrap = (value, size) => ((value % size) + size) % size;

export function project({ lat, lon }, zoom) {
  const world = TILE_SIZE * 2 ** zoom;
  const sin = Math.sin(Math.min(MAX_LAT, Math.max(-MAX_LAT, lat)) * Math.PI / 180);
  return { x: (lon + 180) / 360 * world, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * world };
}
export function unproject({ x, y }, zoom) {
  const world = TILE_SIZE * 2 ** zoom;
  return { lon: wrap(x / world * 360, 360) - 180, lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * y / world))) * 180 / Math.PI };
}
function nearX(x, reference, world) { return reference + wrap(x - reference + world / 2, world) - world / 2; }

export function fitView(points, width, height) {
  if (!points.length) return { center: { lat: 0, lon: 0 }, zoom: 2 };
  if (points.length === 1) return { center: { lat: points[0].lat, lon: points[0].lon }, zoom: 14 };
  let answer;
  for (let zoom = 18; zoom >= 1; zoom--) {
    const projected = points.map(point => project(point, zoom));
    const world = TILE_SIZE * 2 ** zoom;
    const xs = projected.map(point => nearX(point.x, projected[0].x, world));
    const ys = projected.map(point => point.y);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    answer = { center: unproject({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 }, zoom), zoom };
    if (maxX - minX < Math.max(32, width - 100) && maxY - minY < Math.max(32, height - 100)) break;
  }
  return answer;
}

export function visibleTiles(center, zoom, width, height) {
  const pixel = project(center, zoom);
  const left = pixel.x - width / 2, top = pixel.y - height / 2;
  const count = 2 ** zoom;
  const tiles = [];
  for (let y = Math.floor(top / TILE_SIZE); y <= Math.floor((top + height) / TILE_SIZE); y++) {
    if (y < 0 || y >= count) continue;
    for (let x = Math.floor(left / TILE_SIZE); x <= Math.floor((left + width) / TILE_SIZE); x++) {
      tiles.push({ x: wrap(x, count), y, zoom, left: x * TILE_SIZE - left, top: y * TILE_SIZE - top, key: `${zoom}/${x}/${y}` });
    }
  }
  return tiles;
}

export class LocationMap {
  constructor(container, { onStatus = () => {} } = {}) {
    this.container = container;
    this.onStatus = onStatus;
    this.tiles = new Map();
    this.points = [];
    this.center = { lat: 0, lon: 0 };
    this.zoom = 2;
    this.generation = 0;
    this.layer = document.createElement('div');
    this.layer.className = 'map-tiles';
    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.classList.add('map-route');
    this.svg.setAttribute('aria-hidden', 'true');
    container.prepend(this.layer, this.svg);
    this.observer = new ResizeObserver(() => { if (this.points.length) this.render(); });
    this.observer.observe(container);
    container.addEventListener('pointerdown', event => {
      if (!this.points.length || event.button !== 0 || event.target.closest('a,button')) return;
      this.drag = { x: event.clientX, y: event.clientY, origin: project(this.center, this.zoom) };
      container.setPointerCapture(event.pointerId);
    });
    container.addEventListener('pointermove', event => {
      if (!this.drag) return;
      this.center = unproject({ x: this.drag.origin.x - (event.clientX - this.drag.x), y: this.drag.origin.y - (event.clientY - this.drag.y) }, this.zoom);
      this.center.lat = Math.max(-MAX_LAT, Math.min(MAX_LAT, this.center.lat));
      this.scheduleRender();
    });
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) container.addEventListener(event, () => { this.drag = null; });
    container.addEventListener('keydown', event => {
      if (!this.points.length || event.target !== container) return;
      if (['+', '='].includes(event.key)) this.changeZoom(1);
      else if (event.key === '-') this.changeZoom(-1);
      else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
        const pixel = project(this.center, this.zoom);
        pixel.x += event.key === 'ArrowLeft' ? -80 : event.key === 'ArrowRight' ? 80 : 0;
        pixel.y += event.key === 'ArrowUp' ? -80 : event.key === 'ArrowDown' ? 80 : 0;
        this.center = unproject(pixel, this.zoom);
        this.render();
      } else return;
      event.preventDefault();
    });
  }
  scheduleRender() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => { this.frame = null; this.render(); });
  }
  setPoints(points, { fit = false } = {}) {
    const wasEmpty = !this.points.length;
    this.points = points;
    if (!points.length) { this.clear(); return; }
    if (fit || wasEmpty) this.fit();
    else this.render();
  }
  fit() {
    if (!this.points.length) return;
    const view = fitView(this.points, this.container.clientWidth, this.container.clientHeight);
    this.center = view.center;
    this.zoom = view.zoom;
    this.render();
  }
  focus(point) { this.center = { lat: point.lat, lon: point.lon }; this.zoom = 15; this.render(); }
  changeZoom(delta) { if (this.points.length) { this.zoom = Math.max(1, Math.min(19, this.zoom + delta)); this.render(); } }
  render() {
    if (!this.points.length || !this.container.clientWidth) return;
    const width = this.container.clientWidth, height = this.container.clientHeight;
    const generation = this.generation;
    const desired = visibleTiles(this.center, this.zoom, width, height);
    const keys = new Set(desired.map(tile => tile.key));
    for (const [key, image] of this.tiles) if (!keys.has(key)) { image.remove(); this.tiles.delete(key); }
    for (const tile of desired) {
      let image = this.tiles.get(tile.key);
      if (!image) {
        image = document.createElement('img');
        image.alt = '';
        image.draggable = false;
        image.width = TILE_SIZE;
        image.height = TILE_SIZE;
        image.referrerPolicy = 'strict-origin-when-cross-origin';
        image.dataset.state = 'loading';
        image.onload = () => { if (this.generation === generation) { image.dataset.state = 'loaded'; this.tileStatus(); } };
        image.onerror = () => { if (this.generation === generation) { image.dataset.state = 'error'; image.style.opacity = '0'; this.tileStatus(); } };
        // Only the visible viewport is requested. The browser honors normal HTTP tile caching.
        image.src = `https://tile.openstreetmap.org/${tile.zoom}/${tile.x}/${tile.y}.png`;
        this.layer.append(image);
        this.tiles.set(tile.key, image);
      }
      image.style.transform = `translate(${tile.left}px, ${tile.top}px)`;
    }
    clearTimeout(this.tileTimeout);
    this.tileTimeout = setTimeout(() => {
      if (generation === this.generation && [...this.tiles.values()].some(image => image.dataset.state === 'loading')) {
        this.onStatus('O mapa está demorando nesta rede. Os pontos e as coordenadas continuam disponíveis.');
      }
    }, 8000);
    this.svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    this.svg.replaceChildren();
    const center = project(this.center, this.zoom), world = TILE_SIZE * 2 ** this.zoom;
    const xy = this.points.map(point => { const p = project(point, this.zoom); return [nearX(p.x, center.x, world) - center.x + width / 2, p.y - center.y + height / 2]; });
    const line = document.createElementNS(this.svg.namespaceURI, 'polyline');
    line.setAttribute('points', xy.map(p => p.join(',')).join(' '));
    line.setAttribute('class', 'route-line');
    this.svg.append(line);
    for (const [index, point] of xy.entries()) {
      const circle = document.createElementNS(this.svg.namespaceURI, 'circle');
      circle.setAttribute('cx', point[0]); circle.setAttribute('cy', point[1]);
      circle.setAttribute('r', index === xy.length - 1 ? '8' : '3');
      circle.setAttribute('class', index === xy.length - 1 ? 'route-last' : 'route-dot');
      this.svg.append(circle);
    }
    this.tileStatus();
  }
  tileStatus() {
    if (!this.points.length) return;
    const states = [...this.tiles.values()].map(image => image.dataset.state);
    if (states.includes('error')) this.onStatus('Base do mapa indisponível nesta rede. Os pontos e as coordenadas continuam visíveis.');
    else if (states.length && states.every(state => state === 'loaded')) this.onStatus('');
  }
  clear() {
    this.generation++;
    clearTimeout(this.tileTimeout);
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.drag = null;
    this.points = [];
    this.center = { lat: 0, lon: 0 };
    this.zoom = 2;
    for (const image of this.tiles.values()) { image.onload = null; image.onerror = null; image.removeAttribute('src'); }
    this.tiles.clear();
    this.layer.replaceChildren();
    this.svg.replaceChildren();
    this.onStatus('');
  }
}
