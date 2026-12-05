// Konvertor – mini cloud na dočasné súbory (Cloudflare Worker + R2).
// Konverzia súborov stále prebieha v telefóne; sem idú len súbory, ktoré chceš preniesť napr. do počítača.
// Nahrávať a mazať môže len ten, kto pozná UPLOAD_KEY (tajomstvo vo Worker nastaveniach).

const enc = new TextEncoder();
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const err = (m, s = 400) => json({ error: m }, s);
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const rid = (n) => { const a = 'abcdefghijkmnpqrstuvwxyz23456789'; const r = crypto.getRandomValues(new Uint8Array(n)); return [...r].map((x) => a[x % a.length]).join(''); };
const META = (id) => `b/${id}/_meta.json`;

async function pwHash(pw, salt) {
  const k = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: 5000 }, k, 256));
}
async function dlToken(env, id, meta) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(id + ':' + (meta.pw || '') + ':' + envKey(env)))).slice(0, 32); }
function eqStr(a, b) { if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
// kľúč môže obsahovať aj diakritiku (posiela sa zakódovaný) a medzery okolo sa ignorujú
const envKey = (env) => String(env.UPLOAD_KEY || '').trim();
const reqKey = (req) => { const h = req.headers.get('x-key') || ''; try { return decodeURIComponent(h).trim(); } catch { return h.trim(); } };
const isOwner = (req, env) => !!envKey(env) && eqStr(reqKey(req), envKey(env));

async function getMeta(env, id) {
  if (!/^[a-z0-9]{6,20}$/.test(id)) return null;
  const o = await env.CLOUD.get(META(id)); if (!o) return null;
  const m = await o.json();
  if (m.expires && Date.now() > m.expires) { await delBox(env, id); return null; }
  return m;
}
const putMeta = (env, id, m) => env.CLOUD.put(META(id), JSON.stringify(m), { httpMetadata: { contentType: 'application/json' } });
async function delBox(env, id) {
  let cur;
  do { const l = await env.CLOUD.list({ prefix: `b/${id}/`, cursor: cur }); if (l.objects.length) await env.CLOUD.delete(l.objects.map((o) => o.key)); cur = l.truncated ? l.cursor : null; } while (cur);
}
async function canRead(req, env, id, m, url) {
  if (isOwner(req, env)) return true;
  if (!m.pw) return true;
  const t = url.searchParams.get('t') || req.headers.get('x-token') || '';
  if (t && eqStr(t, await dlToken(env, id, m))) return true;
  const p = req.headers.get('x-pass');
  return !!p && eqStr(await pwHash(p, m.salt), m.pw);
}
const pub = (id, m) => ({ id, name: m.name, created: m.created, expires: m.expires, once: m.once, hasPw: !!m.pw, files: m.files.map((f, i) => ({ i, name: f.name, size: f.size, type: f.type })) });

// ---------- Knižnica 3D: trvalá zbierka modelov (lib/<id>/meta.json, model.<ext>, thumb.jpg) ----------
const LMETA = (id) => `lib/${id}/meta.json`;
async function lib(req, env, url, seg) {
  const m0 = req.method, id = seg[2] || '';
  if (!id) {
    if (!isOwner(req, env)) return err('Nesprávny kľúč', 401);
    if (m0 === 'GET') {
      const out = []; let cur;
      do {
        const l = await env.CLOUD.list({ prefix: 'lib/', delimiter: '/', cursor: cur });
        for (const pre of l.delimitedPrefixes) { const o = await env.CLOUD.get(LMETA(pre.split('/')[1])); if (o) out.push(await o.json()); }
        cur = l.truncated ? l.cursor : null;
      } while (cur);
      out.sort((a, b) => b.created - a.created);
      return json({ items: out });
    }
    if (m0 === 'POST') {
      const b = await req.json(); const nid = rid(10);
      const ext = String(b.ext || 'glb').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6) || 'glb';
      const meta = { id: nid, name: String(b.name || 'Model').slice(0, 80), ext, size: 0, tris: +b.tris || 0, dims: Array.isArray(b.dims) ? b.dims.slice(0, 3).map(Number) : [], created: Date.now(), thumb: false };
      await env.CLOUD.put(LMETA(nid), JSON.stringify(meta));
      return json(meta);
    }
    return err('Neznáma požiadavka', 404);
  }
  if (!/^[a-z0-9]{6,20}$/.test(id)) return err('Zlý odkaz', 404);
  const mo = await env.CLOUD.get(LMETA(id)); if (!mo) return err('Model sa nenašiel', 404);
  const meta = await mo.json();
  const part = seg[3] || '';
  if (m0 === 'GET' && !part) return json(meta);
  if (m0 === 'GET' && (part === 'file' || part === 'thumb')) {
    const o = await env.CLOUD.get(part === 'file' ? `lib/${id}/model.${meta.ext}` : `lib/${id}/thumb.jpg`);
    if (!o) return err('Súbor chýba', 404);
    const h = new Headers({ 'content-type': part === 'thumb' ? 'image/jpeg' : ({ glb: 'model/gltf-binary', stl: 'model/stl', obj: 'text/plain' }[meta.ext] || 'application/octet-stream'), 'content-length': String(o.size), 'cache-control': 'public, max-age=3600' });
    if (part === 'file' && url.searchParams.get('dl')) h.set('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(meta.name.replace(/[\\/]/g, '_') + '.' + meta.ext)}`);
    return new Response(o.body, { headers: h });
  }
  if (!isOwner(req, env)) return err('Nesprávny kľúč', 401);
  if (m0 === 'PUT' && (part === 'file' || part === 'thumb')) {
    const key = part === 'file' ? `lib/${id}/model.${meta.ext}` : `lib/${id}/thumb.jpg`;
    const o = await env.CLOUD.put(key, req.body, { httpMetadata: { contentType: part === 'thumb' ? 'image/jpeg' : 'application/octet-stream' } });
    if (part === 'file') meta.size = o.size; else meta.thumb = true;
    await env.CLOUD.put(LMETA(id), JSON.stringify(meta));
    return json(meta);
  }
  if (m0 === 'PATCH') { const b = await req.json(); if (b.name) meta.name = String(b.name).slice(0, 80); await env.CLOUD.put(LMETA(id), JSON.stringify(meta)); return json(meta); }
  if (m0 === 'DELETE') { const l = await env.CLOUD.list({ prefix: `lib/${id}/` }); if (l.objects.length) await env.CLOUD.delete(l.objects.map((o) => o.key)); return json({ ok: true }); }
  return err('Neznáma požiadavka', 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url); const p = url.pathname;
    if (p.startsWith('/m/')) {
      // verejná stránka s 3D náhľadom modelu z knižnice (kto má odkaz)
      return env.ASSETS.fetch(new Request(new URL('/model', url), { headers: req.headers }));
    }
    if (p.startsWith('/s/')) {
      // stránka na stiahnutie balíka (otvoríš ju napr. v počítači)
      return env.ASSETS.fetch(new Request(new URL('/share', url), { headers: req.headers }));
    }
    if (!p.startsWith('/api/')) return env.ASSETS.fetch(req);
    if (!env.CLOUD) return err('Úložisko nie je pripojené', 500);
    const seg = p.split('/').filter(Boolean); // api, ...
    const m0 = req.method;
    try {
      if (seg[1] === 'ping') return json({ ok: true, keySet: !!envKey(env), owner: isOwner(req, env), sent: !!reqKey(req) });
      if (seg[1] === 'list' && m0 === 'GET') {
        if (!isOwner(req, env)) return err('Nesprávny kľúč', 401);
        const out = []; let cur;
        do {
          const l = await env.CLOUD.list({ prefix: 'b/', delimiter: '/', cursor: cur });
          for (const pre of l.delimitedPrefixes) { const id = pre.split('/')[1]; const m = await getMeta(env, id); if (m) out.push({ ...pub(id, m), total: m.files.reduce((a, f) => a + f.size, 0) }); }
          cur = l.truncated ? l.cursor : null;
        } while (cur);
        out.sort((a, b) => b.created - a.created);
        return json({ boxes: out });
      }
      if (seg[1] === 'lib') return await lib(req, env, url, seg);
      if (seg[1] !== 'box') return err('Neznáma adresa', 404);
      if (seg.length === 2 && m0 === 'POST') {
        if (!envKey(env)) return err('Na Workeri chýba tajomstvo UPLOAD_KEY', 403);
        if (!isOwner(req, env)) return err('Nesprávny kľúč', 401);
        const b = await req.json();
        const id = rid(10); const salt = rid(16);
        const exp = Math.max(0, Math.min(+b.expires || 0, 365 * 86400));
        const m = { name: String(b.name || '').slice(0, 80), created: Date.now(), expires: exp ? Date.now() + exp * 1000 : 0, once: !!b.once, salt, pw: b.password ? await pwHash(String(b.password), salt) : '', files: [], dl: [] };
        await putMeta(env, id, m);
        return json({ id });
      }
      const id = seg[2]; const m = await getMeta(env, id);
      if (!m) return err('Balík neexistuje alebo už vypršal', 404);
      // --- vlastník: nahrávanie po častiach (aj veľké videá) a mazanie ---
      if (seg[3] === 'up') {
        if (!isOwner(req, env)) return err('Nesprávny kľúč', 401);
        if (seg.length === 4 && m0 === 'POST') {
          const name = (url.searchParams.get('name') || 'subor').replace(/[\/\\\u0000-\u001f]/g, '_').slice(0, 180);
          const key = `b/${id}/${m.files.length}-${rid(4)}`;
          const mp = await env.CLOUD.createMultipartUpload(key, { httpMetadata: { contentType: url.searchParams.get('type') || 'application/octet-stream' } });
          return json({ key, uploadId: mp.uploadId, name });
        }
        const key = url.searchParams.get('key') || '';
        if (!key.startsWith(`b/${id}/`)) return err('Zlý kľúč súboru');
        const mp = env.CLOUD.resumeMultipartUpload(key, seg[4]);
        if (seg.length === 6 && m0 === 'PUT') { const part = await mp.uploadPart(+seg[5], req.body); return json({ partNumber: part.partNumber, etag: part.etag }); }
        if (seg[5] === 'done' && m0 === 'POST') {
          const b = await req.json(); await mp.complete(b.parts);
          const h = await env.CLOUD.head(key);
          m.files.push({ key, name: String(b.name).slice(0, 180), size: h ? h.size : +b.size || 0, type: String(b.type || '') });
          await putMeta(env, id, m); return json({ ok: true, files: m.files.length });
        }
        if (seg[5] === 'abort' && m0 === 'POST') { await mp.abort(); return json({ ok: true }); }
      }
      if (seg.length === 3 && m0 === 'DELETE') { if (!isOwner(req, env)) return err('Nesprávny kľúč', 401); await delBox(env, id); return json({ ok: true }); }
      // --- čítanie (stiahnutie) ---
      if (seg.length === 3 && m0 === 'GET') {
        if (!(await canRead(req, env, id, m, url))) return json({ needPass: true, name: m.name }, 401);
        return json({ ...pub(id, m), token: await dlToken(env, id, m) });
      }
      if (seg[3] === 'f' && m0 === 'GET') {
        if (!(await canRead(req, env, id, m, url))) return err('Treba heslo', 401);
        const i = +seg[4]; const f = m.files[i]; if (!f) return err('Súbor neexistuje', 404);
        const o = await env.CLOUD.get(f.key); if (!o) return err('Súbor chýba', 404);
        let delAfter = false;
        if (m.once && !isOwner(req, env)) {
          if (!m.dl.includes(i)) m.dl.push(i);
          if (m.dl.length >= m.files.length) delAfter = true; else await putMeta(env, id, m);
        }
        const h = new Headers({ 'content-type': f.type || 'application/octet-stream', 'content-length': String(o.size), 'cache-control': 'no-store',
          'content-disposition': `${url.searchParams.get('inline') ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}` });
        if (delAfter) {
          // jednorazový balík: po stiahnutí posledného súboru sa zmaže
          const body = o.body.pipeThrough(new TransformStream({ flush: async () => { await delBox(env, id); } }));
          return new Response(body, { headers: h });
        }
        return new Response(o.body, { headers: h });
      }
      return err('Neznáma požiadavka', 404);
    } catch (e) { return err('Chyba servera: ' + (e && e.message || e), 500); }
  },
  // raz denne zmaže balíky, ktorým vypršala platnosť
  async scheduled(ev, env) {
    let cur;
    do {
      const l = await env.CLOUD.list({ prefix: 'b/', delimiter: '/', cursor: cur });
      for (const pre of l.delimitedPrefixes) await getMeta(env, pre.split('/')[1]);
      cur = l.truncated ? l.cursor : null;
    } while (cur);
  },
};
