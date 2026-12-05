// Vlastný ffmpeg worker – všetko beží lokálne v zariadení.
let ff = null;
const base = new URL('./', self.location.href).href;

async function load(mod) {
  if (ff) return;
  const coreURL = base + 'ffmpeg-core.js';
  const wasmURL = base + 'ffmpeg-core.wasm';
  const create = (await import(coreURL)).default;
  const opts = {
    mainScriptUrlOrBlob: coreURL + '#' + btoa(JSON.stringify({ wasmURL, workerURL: '' })),
  };
  if (!mod) {
    // konvertor je rozdelený na časti (limit hostingu 25 MB na súbor)
    const parts = await Promise.all(['core-1.wasm', 'core-2.wasm'].map((n) => fetch(base + n).then((r) => { if (!r.ok) throw new Error('chýba ' + n); return r.arrayBuffer(); })));
    mod = await WebAssembly.compile(await new Blob(parts).arrayBuffer());
  }
  opts.instantiateWasm = (imports, done) => {
    WebAssembly.instantiate(mod, imports).then((inst) => done(inst, mod));
    return {};
  };
  ff = await create(opts);
  ff.setLogger((d) => self.postMessage({ t: 'log', msg: d.message }));
  ff.setProgress(() => {});
}

self.onmessage = async (e) => {
  const { id, cmd, a } = e.data;
  try {
    let r = null;
    if (cmd === 'load') { await load(a && a.mod); r = true; }
    else if (cmd === 'mount') {
      try { ff.FS.mkdir('/in'); } catch {}
      try { ff.FS.unmount('/in'); } catch {}
      try {
        ff.FS.mount(ff.FS.filesystems.WORKERFS, { files: [a.file] }, '/in');
        r = '/in/' + a.file.name;
      } catch (err) {
        const buf = new Uint8Array(await a.file.arrayBuffer());
        ff.FS.writeFile('/src_' + a.name, buf);
        r = '/src_' + a.name;
      }
    }
    else if (cmd === 'exec') {
      ff.setTimeout(-1);
      ff.exec(...a.args);
      r = ff.ret; ff.reset();
    }
    else if (cmd === 'read') {
      const d = ff.FS.readFile(a.path);
      try { ff.FS.unlink(a.path); } catch {}
      self.postMessage({ id, ok: true, r: d }, [d.buffer]);
      return;
    }
    else if (cmd === 'rm') { try { ff.FS.unlink(a.path); } catch {} r = true; }
    else if (cmd === 'size') {
      try { r = ff.FS.stat(a.path).size; } catch { r = 0; }
    }
    self.postMessage({ id, ok: true, r });
  } catch (err) {
    self.postMessage({ id, ok: false, err: String(err && err.message || err) });
  }
};
