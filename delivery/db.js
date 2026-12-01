/* HIPCO Delivery — data layer.
   Same design as HIPCO Deals (../db.js) but on its own tables, so the delivery team never sees deals data:
   - live data: table public.dlv_kv (col, id, data jsonb), behind logins + row-level security (dlv_members)
   - photos (proof of delivery): private storage bucket "dlv-files", opened through short-lived signed links
   - reading a delivery-order photo: Edge Function "dlv-read" (only if it is set up)
   The screens use the same small API they used as a Claude page (window.claude.use("db"|"user"|...)),
   so the app code stays identical. Works offline: last data is kept on the phone, changes are queued. */
(function () {
  "use strict";
  const CFG = window.HIPCO_DLV || {};
  const T = "dlv_kv", MERGE = "dlv_merge", MEMBERS = "dlv_members", BUCKET = CFG.bucket || "dlv-files";
  const P = "dlv-";   // phone-storage prefix, separate from the deals app
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(P + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(P + k, JSON.stringify(v)); } catch (e) {} },
    del(k) { try { localStorage.removeItem(P + k); } catch (e) {} }
  };
  const timeout = (p, ms = 12000) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error("الاتصال بطيء. جرّب كمان مرة."), {code: "unavailable"})), ms))]);
  const isNetwork = e => !navigator.onLine || (e && (e.code === "unavailable" || /fetch|network|timeout|Load failed/i.test(e.message || "")));
  const mapErr = e => {
    if (!e) return e;
    if (e.code === "42501" || /row-level security|permission|not allowed/i.test(e.message || "")) return Object.assign(new Error("فيك تشوف بس، ما فيك تغيّر."), {code: "invalid_argument"});
    return e;
  };
  const LINK = (() => { try { const h = new URLSearchParams(location.hash.slice(1)); return {type: h.get("type") || "", error: h.get("error_description") || ""}; } catch (e) { return {type: "", error: ""}; } })();
  let sb = null, role = LS.get("role", null), me = LS.get("me", null);
  const client = () => sb || (sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {auth: {persistSession: true, autoRefreshToken: true, storageKey: "hipco-dlv-auth"}}));
  const newId = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, "") : String(Date.now()) + Math.random().toString(36).slice(2)).slice(0, 20);

  /* ---------------------------------------------------------------- live store with offline cache */
  function makeStore() {
    const s = client();
    const cache = {}, listeners = {}, docListeners = {}, subscribed = new Set();
    let outbox = LS.get("outbox", []), channel = null, flushing = false;
    const col = c => { if (!cache[c]) cache[c] = new Map(Object.entries(LS.get("cache-" + c, {}))); return cache[c]; };
    const persist = c => LS.set("cache-" + c, Object.fromEntries(col(c)));
    const snap = (id, data) => ({id, exists: data !== undefined, data: () => data});
    function emit(c) {
      const docs = [...col(c).entries()].map(([id, data]) => snap(id, data));
      (listeners[c] || new Set()).forEach(l => { try { l.cb({docs, size: docs.length, empty: !docs.length}); } catch (e) { console.error(e); } });
      Object.entries(docListeners).forEach(([key, set]) => { const [cc, id] = key.split("/"); if (cc === c) set.forEach(cb => { try { cb(snap(id, col(c).get(id))); } catch (e) { console.error(e); } }); });
    }
    async function refresh(c) {
      const {data, error} = await timeout(s.from(T).select("id,data").eq("col", c));
      if (error) throw mapErr(error);
      const m = new Map(data.map(r => [r.id, r.data]));
      outbox.filter(op => op.col === c).forEach(op => applyLocal(m, op));
      cache[c] = m; persist(c); emit(c);
    }
    function realtime() {
      if (channel) return;
      channel = s.channel("dlv-live").on("postgres_changes", {event: "*", schema: "public", table: T}, p => {
        const row = p.eventType === "DELETE" ? p.old : p.new; if (!row || !subscribed.has(row.col)) return;
        const m = col(row.col);
        if (p.eventType === "DELETE") m.delete(row.id); else m.set(row.id, row.data);
        persist(row.col); emit(row.col);
      }).subscribe();
    }
    function watch(c, onErr) {
      if (subscribed.has(c)) { emit(c); return; }
      subscribed.add(c); emit(c);
      refresh(c).catch(e => { console.warn("refresh", c, e); if (onErr && !col(c).size) onErr(e); });
      realtime();
    }
    function applyLocal(m, op) {
      if (op.t === "set") m.set(op.id, op.data);
      else if (op.t === "merge") { const cur = m.get(op.id); if (cur) m.set(op.id, {...cur, ...op.data}); }
      else if (op.t === "del") m.delete(op.id);
    }
    async function exec(op) {
      let r;
      if (op.t === "set") r = await timeout(s.from(T).upsert({col: op.col, id: op.id, data: op.data}));
      else if (op.t === "merge") {
        r = await timeout(s.rpc(MERGE, {p_col: op.col, p_id: op.id, p_patch: op.data}));
        if (!r.error && r.data === false) throw Object.assign(new Error("هالأوردر ما عاد موجود."), {code: "invalid_argument"});
      }
      else if (op.t === "del") r = await timeout(s.from(T).delete().eq("col", op.col).eq("id", op.id));
      if (r && r.error) throw mapErr(r.error);
    }
    async function flush() {
      if (flushing || !outbox.length) return; flushing = true;
      try {
        while (outbox.length) {
          try { await exec(outbox[0]); outbox.shift(); LS.set("outbox", outbox); }
          catch (e) { if (isNetwork(e)) break; console.warn("dropped change", outbox[0], e); outbox.shift(); LS.set("outbox", outbox); }
        }
      } finally { flushing = false; }
    }
    async function write(op) {
      const m = col(op.col);
      const before = m.has(op.id) ? m.get(op.id) : undefined;
      applyLocal(m, op); persist(op.col); emit(op.col);
      if (outbox.length) { outbox.push(op); LS.set("outbox", outbox); flush(); return; }
      try { await exec(op); }
      catch (e) {
        if (isNetwork(e)) { outbox.push(op); LS.set("outbox", outbox); return; }   // kept on the phone, sent later
        if (before === undefined) m.delete(op.id); else m.set(op.id, before);
        persist(op.col); emit(op.col); throw mapErr(e);
      }
    }
    const docRef = (c, id) => ({
      id, path: c + "/" + id,
      async get() { if (!subscribed.has(c)) await refresh(c).catch(() => {}); return snap(id, col(c).get(id)); },
      onSnapshot(cb) { const k = c + "/" + id; (docListeners[k] = docListeners[k] || new Set()).add(cb); watch(c); return () => docListeners[k].delete(cb); },
      set: data => write({t: "set", col: c, id, data: JSON.parse(JSON.stringify(data))}),
      update: data => write({t: "merge", col: c, id, data: JSON.parse(JSON.stringify(data))}),
      delete: () => write({t: "del", col: c, id})
    });
    const colRef = c => {
      const q = {
        path: c,
        orderBy() { return q; }, limit() { return q; }, where() { return q; },   // the app sorts on the phone
        onSnapshot(cb, err) { const l = {cb}; (listeners[c] = listeners[c] || new Set()).add(l); watch(c, err); return () => listeners[c].delete(l); },
        doc(id) { return docRef(c, id || newId()); },
        async get() { await refresh(c).catch(() => {}); const docs = [...col(c).entries()].map(([id, d]) => snap(id, d)); return {docs, size: docs.length, empty: !docs.length}; }
      };
      return q;
    };
    const db = {
      collection: colRef,
      doc(path) { const p = path.split("/"); if (p.length !== 2) throw new TypeError("collection/id"); return docRef(p[0], p[1]); }
    };
    window.addEventListener("online", () => { flush(); subscribed.forEach(c => refresh(c).catch(() => {})); });
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { flush(); subscribed.forEach(c => refresh(c).catch(() => {})); } });
    setInterval(() => { if (document.visibilityState === "visible") { flush(); subscribed.forEach(c => refresh(c).catch(() => {})); } }, 60000);
    flush();
    return db;
  }

  /* ---------------------------------------------------------------- photos: private bucket + signed links */
  const signed = new Map();
  const files = {
    url: id => { const u = signed.get(id); return u && u.exp > Date.now() ? u.url : ""; },
    async sign(ids) {
      const need = [...new Set(ids)].filter(id => id && !files.url(id)); if (!need.length) return;
      try {
        const {data, error} = await timeout(client().storage.from(BUCKET).createSignedUrls(need, 6 * 3600));
        if (error) throw error;
        (data || []).forEach(r => { if (r.signedUrl && r.path) signed.set(r.path, {url: r.signedUrl, exp: Date.now() + 5.5 * 3600 * 1000}); });
      } catch (e) { console.warn("sign", e); }
    }
  };
  const assets = {
    async upload(blob) {
      const id = newId() + newId();
      const {error} = await timeout(client().storage.from(BUCKET).upload(id, blob, {contentType: blob.type || "image/jpeg", upsert: false}), 120000);
      if (error) throw mapErr(error);
      return {id, url: "", sizeBytes: blob.size, contentType: blob.type};
    }
  };
  const downloads = {
    async save({filename, data}) {
      const blob = data instanceof Blob ? data : new Blob([data]);
      const url = URL.createObjectURL(blob), a = document.createElement("a");
      a.href = url; a.download = filename; a.rel = "noopener"; document.body.appendChild(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 8000);
      return {status: "saved"};
    }
  };

  /* ---------------------------------------------------------------- reading a delivery-order photo (Edge Function dlv-read) */
  const b64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1]); r.onerror = rej; r.readAsDataURL(blob); });
  let readOk = null;
  const sample = {
    async limits() {
      if (readOk === null) {
        try { const {data, error} = await timeout(client().functions.invoke(CFG.readFn || "dlv-read", {body: {ping: true}}), 8000); readOk = !error && data && data.ok === true; }
        catch (e) { readOk = false; }
      }
      return readOk ? {images: {maxCount: 4, mediaTypes: ["image/jpeg", "image/png", "image/webp", "image/gif"]}} : null;
    },
    async json(prompt, opts = {}) {
      const images = [];
      for (const im of opts.images || []) images.push({type: im.type || "image/jpeg", data: await b64(im)});
      const {data, error} = await timeout(client().functions.invoke(CFG.readFn || "dlv-read", {body: {prompt, images}}), 90000);
      if (error) throw Object.assign(new Error("read failed"), {code: /429/.test(String(error.message)) ? "rate_limited" : "read_failed"});
      if (!data || !data.ok) throw Object.assign(new Error((data && data.error) || "read failed"), {code: "read_failed"});
      return data.result;
    }
  };

  /* ---------------------------------------------------------------- who is signed in */
  async function loadRole(user) {
    try {
      const {data, error} = await timeout(client().from(MEMBERS).select("role,name").eq("user_id", user.id).maybeSingle(), 8000);
      if (error) throw error;
      role = data ? data.role : "none";
      me = {id: user.id, email: user.email, name: (data && data.name) || ""};
      LS.set("role", role); LS.set("me", me);
    } catch (e) { if (!role) throw e; }   // offline: keep the role saved on this phone
    return role;
  }
  const names = {};
  const user = {
    isOwner: async () => false,
    canEdit: async () => role === "editor",
    can: async n => n === "data.write" ? role === "editor" : null,
    id: async () => (me && me.id) || "",
    me: async () => ({id: (me && me.id) || "", name: (me && (me.name || me.email)) || ""}),
    async profiles(ids) {
      const need = ids.filter(id => !(id in names));
      if (need.length) {
        try { const {data} = await timeout(client().from(MEMBERS).select("user_id,name,email").in("user_id", need)); (data || []).forEach(r => { names[r.user_id] = r.name || r.email; }); } catch (e) {}
      }
      const out = {}; ids.forEach(id => { out[id] = {name: names[id] || ""}; }); return out;
    }
  };

  window.HIPCO_DLV_API = {
    configured: !!(CFG.supabaseUrl && CFG.supabaseKey && window.supabase),
    linkType: LINK.type, linkError: LINK.error,
    files,
    async session() { const {data} = await client().auth.getSession(); return data && data.session ? data.session.user : null; },
    async signIn(mail, password) {
      const {data, error} = await timeout(client().auth.signInWithPassword({email: mail.trim(), password}));
      if (error) throw new Error(/invalid/i.test(error.message) ? "الإيميل أو كلمة السر غلط." : error.message);
      return data.user;
    },
    async setPassword(password) { const {error} = await timeout(client().auth.updateUser({password})); if (error) throw new Error(/should be different/i.test(error.message) ? "اختار كلمة سر جديدة." : error.message); },
    async resetPassword(mail) { const {error} = await timeout(client().auth.resetPasswordForEmail(mail.trim(), {redirectTo: location.origin + location.pathname})); if (error) throw new Error(error.message); },
    async signOut() {
      try { await client().auth.signOut(); } catch (e) {}
      ["role", "me", "outbox"].forEach(LS.del);
      Object.keys(localStorage).filter(k => k.startsWith(P + "cache-")).forEach(k => localStorage.removeItem(k));
    },
    loadRole,
    role: () => role,
    me: () => me,
    /* make the app's capability calls work outside Claude */
    install() {
      const db = makeStore();
      window.claude = {
        use: async n => n === "db" ? db : n === "user" ? user : n === "downloads" ? downloads : n === "assets" ? (role === "editor" ? assets : null) : n === "sample" ? (role === "editor" ? sample : null) : null
      };
    }
  };
})();
