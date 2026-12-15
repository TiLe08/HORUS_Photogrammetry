// HTTP helpers and job polling for the local HORUS server.
export async function api(path, opts = {}) {
  const o = { method: opts.method || 'GET', headers: {} };
  if (opts.body !== undefined) {
    if (opts.body instanceof FormData) o.body = opts.body;
    else { o.body = JSON.stringify(opts.body); o.headers['Content-Type'] = 'application/json'; }
  }
  const r = await fetch(path, o);
  if (!r.ok) {
    let msg = r.statusText;
    try { const j = await r.json(); msg = j.detail || msg; } catch (e) { /* not json */ }
    const err = new Error(msg); err.status = r.status; throw err;
  }
  if (r.status === 204) return null;
  const ct = r.headers.get('content-type') || '';
  return ct.includes('json') ? r.json() : r;
}
export const get = (p) => api(p);
export const post = (p, body) => api(p, { method: 'POST', body: body ?? {} });
export const put = (p, body) => api(p, { method: 'PUT', body });
export const patch = (p, body) => api(p, { method: 'PATCH', body });
export const del = (p, body) => api(p, { method: 'DELETE', body });

const listeners = new Set();
export function onJob(fn) { listeners.add(fn); return () => listeners.delete(fn); }

// Poll a job until it finishes; onProgress receives the job dict. Resolves with the job result.
export function waitJob(job, onProgress) {
  return new Promise((resolve, reject) => {
    const tick = async () => {
      let j;
      try { j = await get('/api/jobs/' + job.id); } catch (e) { setTimeout(tick, 2000); return; }
      onProgress && onProgress(j);
      listeners.forEach(f => f(j));
      if (j.state === 'done') resolve(j.result);
      else if (j.state === 'error') { const e = new Error(j.error || 'error'); e.job = j; reject(e); }
      else if (j.state === 'cancelled') { const e = new Error('cancelled'); e.cancelled = true; reject(e); }
      else setTimeout(tick, j.kind === 'photogrammetry' ? 2000 : 600);
    };
    tick();
  });
}
