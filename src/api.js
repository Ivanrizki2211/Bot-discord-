const BASE = 'https://ditopup.com/api/v1';

class ApiError extends Error {
  constructor(message, status = 0, code = 'network') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request(method, path, { body, query, raw, timeout = 60000 } = {}) {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(query || {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  }
  let res, json;
  try {
    res = await fetch(url, {
      method,
      headers: { 'X-API-Key': process.env.DITOPUP_API_KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout),
    });
    json = await res.json();
  } catch (e) {
    throw new ApiError('Koneksi ke DITOPUP gagal', res?.status || 0);
  }
  if (!res.ok || json.success === false) {
    const err = new ApiError(json.error?.message || `HTTP ${res.status}`, res.status, json.error?.code || 'error');
    err.data = json.data;
    throw err;
  }
  return raw ? json : json.data ?? json;
}

const get = (path, query) => request('GET', path, { query });
const post = (path, body, opts) => request('POST', path, { body, ...opts });

// Cache sederhana. /products dibatasi 20 panggilan per menit.
const cache = new Map();
async function cached(key, ttl, load) {
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = load().catch((e) => { cache.delete(key); throw e; });
  cache.set(key, { value, until: Date.now() + ttl });
  return value;
}

const loadProducts = async () => {
  const all = [];
  for (let page = 1; page <= 15; page++) {
    const res = await request('GET', '/products', { query: { page, per_page: 500 }, raw: true });
    all.push(...res.data);
    if (res.data.length < 500) break;
  }
  return all;
};
const products = () => cached('products', 5 * 60000, loadProducts);
// Ambil data baru tanpa mengosongkan cache lama selama proses
async function refreshProducts() {
  const all = await loadProducts();
  cache.set('products', { value: Promise.resolve(all), until: Date.now() + 5 * 60000 });
  return all;
}

// Selalu ambil harga terbaru saat konfirmasi order
const product = async (code) => (await get('/products', { code })).find((p) => p.code === code);

module.exports = { ApiError, request, get, post, cached, products, product, refreshProducts };
