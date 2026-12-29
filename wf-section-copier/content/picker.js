/*
 * On-page picker: hover to highlight, click to select, then copy for Webflow.
 * Re-injecting toggles it off.
 */
(() => {
  if (window.__WFC_PICKER__) { window.__WFC_PICKER__.toggle(); return; }

  const DEFAULTS = { prefix: 'wp-', responsive: true, relativeLinks: true };
  const store = {
    async get() {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
          const r = await chrome.storage.local.get('wfcSettings');
          return { ...DEFAULTS, ...(r.wfcSettings || {}) };
        }
        return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('wfcSettings') || '{}') };
      } catch { return { ...DEFAULTS }; }
    },
    async set(v) {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) await chrome.storage.local.set({ wfcSettings: v });
        else localStorage.setItem('wfcSettings', JSON.stringify(v));
      } catch { /* ignore */ }
    },
  };

  let active = false;
  let mode = 'pick'; // pick | busy | done
  let hovered = null;
  let selected = null;
  let result = null;
  let settings = { ...DEFAULTS };

  const host = document.createElement('wfc-picker-root');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `
  <style>
    :host{all:initial}
    *{box-sizing:border-box;font-family:Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
    .hl{position:fixed;pointer-events:none;border:2px solid #4353ff;background:rgba(67,83,255,.10);border-radius:2px;transition:all .06s ease-out;display:none}
    .hl.sel{border-color:#00c26e;background:rgba(0,194,110,.10)}
    .tag{position:absolute;left:-2px;top:-24px;background:#4353ff;color:#fff;font-size:11px;line-height:1;padding:5px 7px;border-radius:3px 3px 0 0;white-space:nowrap;max-width:420px;overflow:hidden;text-overflow:ellipsis}
    .hl.sel .tag{background:#00c26e}
    .hl.below .tag{top:auto;bottom:-24px;border-radius:0 0 3px 3px}
    .panel{position:fixed;right:16px;bottom:16px;width:320px;max-width:calc(100vw - 32px);background:#1e1e1e;color:#e8e8e8;border-radius:10px;box-shadow:0 12px 40px rgba(0,0,0,.35);pointer-events:auto;font-size:13px;line-height:1.45;overflow:hidden}
    .hd{display:flex;align-items:center;gap:8px;padding:10px 12px;background:#2b2b2b;border-bottom:1px solid #363636}
    .logo{width:18px;height:18px;border-radius:4px;background:#4353ff;color:#fff;font-weight:700;font-size:11px;display:grid;place-items:center}
    .hd b{flex:1;font-weight:600;font-size:13px}
    .x{background:none;border:0;color:#aaa;font-size:18px;cursor:pointer;line-height:1;padding:0 2px}
    .x:hover{color:#fff}
    .bd{padding:12px}
    .muted{color:#9a9a9a;font-size:12px}
    kbd{background:#333;border:1px solid #444;border-bottom-width:2px;border-radius:3px;padding:0 4px;font-size:11px;font-family:ui-monospace,monospace}
    .row{display:flex;gap:8px;margin-top:10px}
    button.b{flex:1;border:0;border-radius:6px;padding:9px 10px;font-size:13px;font-weight:600;cursor:pointer;background:#3a3a3a;color:#eee}
    button.b:hover{background:#454545}
    button.p{background:#4353ff;color:#fff}
    button.p:hover{background:#3341e0}
    .stats{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:4px 0 8px}
    .stat{background:#2a2a2a;border-radius:6px;padding:6px;text-align:center}
    .stat b{display:block;font-size:15px;color:#fff}
    .stat span{font-size:10px;color:#9a9a9a;text-transform:uppercase;letter-spacing:.04em}
    .warn{background:#3a2f12;color:#f2c94c;border-radius:6px;padding:6px 8px;font-size:11.5px;margin-top:6px}
    .ok{background:#0f3324;color:#5fe0a5;border-radius:6px;padding:8px;font-size:12.5px;margin-top:10px}
    .err{background:#3d1717;color:#ff8a8a;border-radius:6px;padding:8px;font-size:12.5px;margin-top:10px}
    details{margin-top:10px;border-top:1px solid #333;padding-top:8px}
    summary{cursor:pointer;color:#bbb;font-size:12px}
    label{display:flex;align-items:center;gap:8px;margin-top:8px;font-size:12px;color:#ccc}
    input[type=text]{flex:1;background:#2a2a2a;border:1px solid #444;color:#eee;border-radius:5px;padding:5px 7px;font-size:12px}
    .spin{display:inline-block;width:12px;height:12px;border:2px solid #555;border-top-color:#4353ff;border-radius:50%;animation:s .7s linear infinite;vertical-align:-2px;margin-right:6px}
    @keyframes s{to{transform:rotate(360deg)}}
  </style>
  <div class="hl"><div class="tag"></div></div>
  <div class="panel">
    <div class="hd"><div class="logo">W</div><b>WF Section Copier</b><button class="x" title="Close (Esc)">×</button></div>
    <div class="bd"></div>
  </div>`;

  const hl = root.querySelector('.hl');
  const hlTag = root.querySelector('.tag');
  const body = root.querySelector('.bd');
  root.querySelector('.x').addEventListener('click', () => deactivate());

  const isOurs = (n) => n === host || (n && host.contains(n));

  function describe(el) {
    const cls = [...el.classList].slice(0, 2).map((c) => '.' + c).join('');
    const r = el.getBoundingClientRect();
    return `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${cls}  ·  ${Math.round(r.width)}×${Math.round(r.height)}`;
  }
  function drawHL(el, isSel) {
    if (!el) { hl.style.display = 'none'; return; }
    const r = el.getBoundingClientRect();
    hl.style.display = 'block';
    hl.style.left = r.left + 'px';
    hl.style.top = r.top + 'px';
    hl.style.width = r.width + 'px';
    hl.style.height = r.height + 'px';
    hl.classList.toggle('sel', !!isSel);
    hl.classList.toggle('below', r.top < 26);
    hlTag.textContent = describe(el);
  }

  function renderPick() {
    body.innerHTML = `
      <div>Hover a section and <b>click</b> to select it.</div>
      <div class="muted" style="margin-top:6px"><kbd>↑</kbd> parent &nbsp; <kbd>↓</kbd> child &nbsp; <kbd>Enter</kbd> select &nbsp; <kbd>Esc</kbd> close</div>
      <details>
        <summary>Settings</summary>
        <label>Class prefix <input type="text" data-k="prefix" value=""></label>
        <label><input type="checkbox" data-k="responsive"> Capture tablet / mobile styles</label>
        <label><input type="checkbox" data-k="relativeLinks"> Make same-site links relative</label>
      </details>`;
    const prefix = body.querySelector('[data-k=prefix]');
    prefix.value = settings.prefix;
    prefix.addEventListener('input', () => { settings.prefix = prefix.value; store.set(settings); });
    for (const k of ['responsive', 'relativeLinks']) {
      const cb = body.querySelector(`[data-k=${k}]`);
      cb.checked = !!settings[k];
      cb.addEventListener('change', () => { settings[k] = cb.checked; store.set(settings); });
    }
  }
  function renderBusy(msg) {
    body.innerHTML = `<div><span class="spin"></span><span class="msg"></span></div>`;
    body.querySelector('.msg').textContent = msg;
  }
  function renderDone(note) {
    const s = result.stats;
    body.innerHTML = `
      <div class="stats">
        <div class="stat"><b>${s.elements}</b><span>Elements</span></div>
        <div class="stat"><b>${s.classes}</b><span>Classes</span></div>
        <div class="stat"><b>${s.images}</b><span>Images</span></div>
        <div class="stat"><b>${s.embeds}</b><span>Embeds</span></div>
      </div>
      <div class="muted">Breakpoints: ${s.breakpoints.join(', ')}</div>
      <div class="warns"></div>
      <div class="row"><button class="b p" data-a="copy">Copy for Webflow</button></div>
      <div class="row">
        <button class="b" data-a="embed" title="Paste as one Embed element with its own <style> (keeps everything, not editable as native elements)">Copy as Embed</button>
        <button class="b" data-a="again">Pick another</button>
      </div>
      <div class="note"></div>`;
    const w = body.querySelector('.warns');
    for (const t of result.warnings) {
      const d = document.createElement('div');
      d.className = 'warn';
      d.textContent = t;
      w.appendChild(d);
    }
    if (note) setNote(note.cls, note.text);
    body.querySelector('[data-a=copy]').addEventListener('click', () => {
      const ok = window.__WFC__.copyToClipboard(result.json);
      setNote(ok ? 'ok' : 'err', ok ? 'Copied! Open the Webflow Designer, select where it should go and press Ctrl/Cmd+V.' : 'Clipboard write was blocked by this page. Try again, or use “Copy as Embed”.');
    });
    body.querySelector('[data-a=embed]').addEventListener('click', () => {
      const ok = window.__WFC__.copyToClipboard(window.__WFC__.embedXscp(result.embedHtml), result.embedHtml);
      setNote(ok ? 'ok' : 'err', ok ? 'Copied as a single Embed element. Paste it in the Webflow Designer.' : 'Clipboard write was blocked by this page.');
    });
    body.querySelector('[data-a=again]').addEventListener('click', () => startPicking());
  }
  function setNote(cls, text) {
    const n = body.querySelector('.note');
    n.innerHTML = '';
    const d = document.createElement('div');
    d.className = cls;
    d.textContent = text;
    n.appendChild(d);
  }

  async function select(el) {
    selected = el;
    mode = 'busy';
    drawHL(el, true);
    renderBusy('Starting…');
    try {
      result = await window.__WFC__.convert(el, {
        ...settings,
        ignore: isOurs,
        onProgress: (m) => { if (mode === 'busy') renderBusy(m); },
      });
      mode = 'done';
      // Copy right away; button stays available if the page blocked it.
      const ok = window.__WFC__.copyToClipboard(result.json);
      renderDone(ok ? { cls: 'ok', text: 'Copied! Open the Webflow Designer, select where it should go and press Ctrl/Cmd+V.' } : null);
    } catch (e) {
      mode = 'done';
      result = null;
      body.innerHTML = '<div class="err"></div><div class="row"><button class="b" data-a="again">Pick another</button></div>';
      body.querySelector('.err').textContent = 'Failed: ' + (e && e.message ? e.message : e);
      body.querySelector('[data-a=again]').addEventListener('click', () => startPicking());
      console.error('[WF Section Copier]', e);
    }
    if (selected) drawHL(selected, true);
  }

  function startPicking() {
    mode = 'pick';
    selected = null;
    result = null;
    hovered = null;
    drawHL(null);
    renderPick();
  }

  /* -------- events -------- */
  function onMove(e) {
    if (mode !== 'pick') return;
    const t = e.composedPath ? e.composedPath()[0] : e.target;
    if (!(t instanceof Element) || isOurs(t)) return;
    if (t === document.documentElement || t === document.body) return;
    hovered = t;
    drawHL(hovered);
  }
  function swallow(e) {
    if (mode !== 'pick') return;
    if (isOurs(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  }
  function onClick(e) {
    if (isOurs(e.target)) return;
    if (mode !== 'pick') return;
    swallow(e);
    if (hovered) select(hovered);
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); deactivate(); return; }
    if (mode !== 'pick' || !hovered) return;
    if (e.composedPath && isOurs(e.composedPath()[0])) return;
    if (e.key === 'ArrowUp') {
      const p = hovered.parentElement;
      if (p && p !== document.body && p !== document.documentElement) hovered = p;
    } else if (e.key === 'ArrowDown') {
      const c = [...hovered.children].find((x) => x.getBoundingClientRect().width > 0);
      if (c) hovered = c;
    } else if (e.key === 'Enter') {
      select(hovered);
    } else return;
    e.preventDefault();
    e.stopPropagation();
    if (mode === 'pick') drawHL(hovered);
  }
  function onScroll() {
    if (mode === 'pick' && hovered) drawHL(hovered);
    else if (selected) drawHL(selected, true);
  }

  async function activate() {
    if (active) return;
    active = true;
    settings = await store.get();
    document.documentElement.appendChild(host);
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('click', onClick, true);
    window.addEventListener('mousedown', swallow, true);
    window.addEventListener('mouseup', swallow, true);
    window.addEventListener('pointerdown', swallow, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll, true);
    startPicking();
  }
  function deactivate() {
    if (!active) return;
    active = false;
    host.remove();
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('mousedown', swallow, true);
    window.removeEventListener('mouseup', swallow, true);
    window.removeEventListener('pointerdown', swallow, true);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', onScroll, true);
  }

  window.__WFC_PICKER__ = { toggle: () => (active ? deactivate() : activate()) };
  activate();
})();
