/*
 * DOM -> Webflow clipboard (@webflow/XscpData) converter.
 * Exposes window.__WFC__ = { convert(el, opts) -> Promise<result> }.
 *
 * Strategy:
 *  1. Walk the picked element, map every HTML element to a Webflow element type.
 *  2. Read computed styles. Layout props (width, margins, padding, grid templates...)
 *     are read while the element is momentarily display:none so the browser returns
 *     the *authored* value ("50%", "auto", "1fr 1fr") instead of resolved pixels.
 *  3. Diff against browser defaults (+ force props Webflow's own base CSS would override).
 *  4. Optionally load the same page in hidden iframes at 991 / 767 / 478px to capture
 *     tablet / mobile-landscape / mobile variants.
 *  5. Dedupe identical style sets into classes and emit the clipboard JSON.
 */
(() => {
  if (window.__WFC__) return;

  const BREAKPOINTS = [
    // Webflow ranges: medium 768–991, small 480–767, tiny ≤479. Capture widths sit safely
    // inside each range (exact edges break under fractional zoom / DPR).
    { key: 'medium', width: 980, label: 'Tablet' },
    { key: 'small', width: 760, label: 'Mobile landscape' },
    { key: 'tiny', width: 390, label: 'Mobile' },
  ];
  const ROOT_FORCED = ['color', 'font-family', 'font-size', 'line-height'];
  const SIDES = ['top', 'right', 'bottom', 'left'];
  const CORNERS = ['top-left', 'top-right', 'bottom-right', 'bottom-left'];

  const NORMAL_PROPS = [
    'display', 'position', 'z-index', 'float', 'clear', 'box-sizing',
    'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'align-content', 'align-self',
    'flex-grow', 'flex-shrink', 'order', 'row-gap', 'column-gap',
    'grid-auto-flow', 'grid-auto-columns', 'grid-auto-rows', 'grid-column-start', 'grid-column-end',
    'grid-row-start', 'grid-row-end', 'justify-items', 'justify-self',
    ...SIDES.flatMap((s) => [`border-${s}-width`, `border-${s}-style`, `border-${s}-color`]),
    ...CORNERS.map((c) => `border-${c}-radius`),
    'background-color', 'background-image', 'background-size', 'background-position',
    'background-repeat', 'background-attachment', 'background-clip',
    'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing',
    'text-align', 'text-transform', 'text-decoration-line', 'text-indent', 'white-space', 'word-break',
    'list-style-type', 'opacity', 'overflow-x', 'overflow-y', 'box-shadow', 'text-shadow', 'transform',
    'object-fit', 'object-position', 'aspect-ratio', 'cursor', 'vertical-align', 'filter', 'mix-blend-mode',
  ];
  // Read while display:none -> authored values (%, auto, fr) instead of used px.
  const HIDDEN_PROPS = [
    'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height',
    ...SIDES.map((s) => `margin-${s}`), ...SIDES.map((s) => `padding-${s}`),
    'top', 'right', 'bottom', 'left', 'flex-basis', 'grid-template-columns', 'grid-template-rows',
  ];
  const ALL_PROPS = [...NORMAL_PROPS, ...HIDDEN_PROPS];
  const INHERITED = new Set([
    'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing',
    'text-align', 'text-transform', 'text-indent', 'white-space', 'word-break', 'list-style-type', 'cursor',
  ]);

  const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'link', 'meta', 'head', 'title', 'base']);
  const EMBED_TAGS = new Set(['svg', 'iframe', 'video', 'audio', 'canvas', 'form', 'input', 'select', 'textarea',
    'object', 'embed', 'table', 'math', 'dialog']);
  const BLOCK_TAGS = new Set(['div', 'section', 'header', 'footer', 'nav', 'main', 'article', 'aside', 'address', 'figure']);
  const INLINE_TAGS = new Set(['strong', 'b', 'em', 'i', 'span', 'small', 'mark', 'sup', 'sub', 'u', 'code',
    'abbr', 'time', 'cite', 'br', 'a', 'label', 's', 'del', 'ins', 'q']);
  const TEXT_PARENTS = new Set(['Heading', 'Paragraph', 'Block', 'ListItem', 'Link', 'Span', 'Strong', 'Emphasis', 'Blockquote']);
  const INLINE_TYPES = new Set(['Strong', 'Emphasis', 'Span', 'LineBreak']);
  const ANIMATED_SEL = '.elementor-invisible,[data-aos],.wow,.animate__animated,.animated,[data-animation],[data-sal]';

  const margins = SIDES.map((s) => `margin-${s}`);
  const paddings = SIDES.map((s) => `padding-${s}`);
  const headingForced = ['font-size', 'line-height', 'font-weight', 'margin-top', 'margin-bottom'];
  // Props Webflow's base stylesheet sets differently from browser defaults -> always emit them.
  const FORCED = {
    h1: headingForced, h2: headingForced, h3: headingForced, h4: headingForced, h5: headingForced, h6: headingForced,
    p: ['margin-top', 'margin-bottom'],
    ul: ['margin-top', 'margin-bottom', 'padding-left'],
    ol: ['margin-top', 'margin-bottom', 'padding-left'],
    blockquote: [...margins, ...paddings, 'border-left-style', 'border-left-width', 'border-left-color', 'font-size', 'line-height'],
    figure: margins,
    img: ['display', 'max-width', 'vertical-align'],
    a: ['color', 'text-decoration-line'],
  };
  const BUTTON_FORCED = ['display', 'background-color', 'color', ...paddings, ...CORNERS.map((c) => `border-${c}-radius`),
    'line-height', 'text-decoration-line', ...SIDES.map((s) => `border-${s}-style`)];

  const uid = () => (crypto.randomUUID ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    }));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const tagOf = (el) => el.tagName.toLowerCase();

  /* ---------------- baseline (browser default) styles ---------------- */
  let baseFrame = null;
  const baseCache = new Map();
  function defaultsFor(outTag) {
    if (baseCache.has(outTag)) return baseCache.get(outTag);
    if (!baseFrame) {
      baseFrame = document.createElement('iframe');
      baseFrame.setAttribute('aria-hidden', 'true');
      baseFrame.style.cssText = 'position:fixed;left:-30000px;top:0;width:1200px;height:600px;border:0;visibility:hidden;pointer-events:none';
      document.documentElement.appendChild(baseFrame);
      const d = baseFrame.contentDocument;
      d.open(); d.write('<!doctype html><html><head></head><body></body></html>'); d.close();
    }
    const doc = baseFrame.contentDocument;
    const el = doc.createElement(outTag);
    if (outTag === 'a') el.setAttribute('href', '#');
    doc.body.appendChild(el);
    const win = baseFrame.contentWindow;
    const out = { ...readNormal(win.getComputedStyle(el)), ...readHidden(el, win) };
    el.remove();
    baseCache.set(outTag, out);
    return out;
  }
  function disposeBase() {
    if (baseFrame) baseFrame.remove();
    baseFrame = null;
    baseCache.clear();
  }

  function readNormal(cs) {
    const o = {};
    for (const p of NORMAL_PROPS) o[p] = cs.getPropertyValue(p);
    // Resets like Tailwind's preflight set `border-style: solid; border-width: 0` on everything.
    // A zero-width side is no border; otherwise Webflow pastes "solid" with its default 3px width.
    for (const s of SIDES) {
      if (parseFloat(o[`border-${s}-width`]) === 0) {
        o[`border-${s}-style`] = 'none';
        o[`border-${s}-width`] = '0px';
      }
    }
    return o;
  }
  // Many themes paint button/card backgrounds on an absolutely positioned ::before/::after
  // that covers the element. Pull that background onto the element itself.
  const TRANSPARENT = /^(transparent|rgba\(0, 0, 0, 0\))$/;
  function mergePseudoBg(el, win, raw) {
    if (!TRANSPARENT.test(raw['background-color']) || raw['background-image'] !== 'none') return;
    const elW = parseFloat(raw.__w);
    for (const pseudo of ['::after', '::before']) {
      const pc = win.getComputedStyle(el, pseudo);
      if (!pc.content || pc.content === 'none' || pc.content === 'normal') continue;
      if (pc.position !== 'absolute' && pc.position !== 'fixed') continue;
      const hasBg = !TRANSPARENT.test(pc.backgroundColor) || pc.backgroundImage !== 'none';
      if (!hasBg || pc.opacity === '0' || pc.visibility === 'hidden') continue;
      const near0 = (v) => Math.abs(parseFloat(v) || 0) < 2;
      const covers = (near0(pc.left) && near0(pc.right)) || (near0(pc.left) && Math.abs(parseFloat(pc.width) - elW) < 2);
      if (!covers) continue; // e.g. a hover-slide layer parked off to the side
      raw['background-color'] = pc.backgroundColor;
      raw['background-image'] = pc.backgroundImage;
      raw['background-size'] = pc.backgroundSize;
      raw['background-position'] = pc.backgroundPosition;
      raw['background-repeat'] = pc.backgroundRepeat;
      for (const c of CORNERS) {
        const k = `border-${c}-radius`;
        if (parseFloat(raw[k]) === 0) raw[k] = pc.getPropertyValue(k);
      }
      return;
    }
  }
  function readNormalFull(el, win) {
    const cs = win.getComputedStyle(el);
    const o = readNormal(cs);
    o.__w = cs.width;
    mergePseudoBg(el, win, o);
    delete o.__w;
    return o;
  }
  function readHidden(el, win) {
    const had = el.hasAttribute('style');
    const prev = el.getAttribute('style');
    el.style.setProperty('display', 'none', 'important');
    const cs = win.getComputedStyle(el);
    const o = {};
    for (const p of HIDDEN_PROPS) o[p] = cs.getPropertyValue(p);
    if (had) el.setAttribute('style', prev); else el.removeAttribute('style');
    return o;
  }

  /* ---------------- helpers ---------------- */
  function absUrl(u) {
    if (!u) return u;
    try { return new URL(u, location.href).href; } catch { return u; }
  }
  function linkUrl(a, opts) {
    const raw = a.getAttribute('href');
    if (!raw) return '#';
    if (/^(mailto:|tel:|#|javascript:)/i.test(raw)) return raw.startsWith('javascript:') ? '#' : raw;
    const abs = absUrl(raw);
    if (opts.relativeLinks) {
      try {
        const u = new URL(abs);
        if (u.origin === location.origin) return (u.pathname + u.search + u.hash) || '/';
      } catch { /* ignore */ }
    }
    return abs;
  }
  function imgSrc(img) {
    const lazy = img.getAttribute('data-src') || img.getAttribute('data-lazy-src') || img.getAttribute('data-original');
    const cur = img.currentSrc || img.getAttribute('src') || '';
    if (lazy && (!cur || cur.startsWith('data:'))) return absUrl(lazy);
    return absUrl(cur);
  }
  function absolutizeTree(root) {
    const all = [root, ...root.querySelectorAll('*')];
    for (const n of all) {
      for (const attr of ['src', 'href', 'poster', 'action', 'data-src']) {
        const v = n.getAttribute && n.getAttribute(attr);
        if (v && !/^(#|data:|mailto:|tel:|javascript:)/i.test(v)) n.setAttribute(attr, absUrl(v));
      }
      const ss = n.getAttribute && n.getAttribute('srcset');
      if (ss) {
        n.setAttribute('srcset', ss.split(',').map((part) => {
          const [u, ...rest] = part.trim().split(/\s+/);
          return [absUrl(u), ...rest].join(' ');
        }).join(', '));
      }
    }
  }
  function embedHtml(el) {
    const clone = el.cloneNode(true);
    absolutizeTree(clone);
    if (tagOf(el) === 'svg') {
      const r = el.getBoundingClientRect();
      if (!clone.getAttribute('width') && r.width) clone.setAttribute('width', Math.round(r.width));
      if (!clone.getAttribute('height') && r.height) clone.setAttribute('height', Math.round(r.height));
    }
    clone.querySelectorAll && clone.querySelectorAll('script').forEach((s) => s.remove());
    // The site's CSS doesn't come along, so make media fit the embed box.
    const t = tagOf(el);
    if (t === 'video' || t === 'canvas') clone.setAttribute('style', `${clone.getAttribute('style') || ''};display:block;width:100%;height:auto;max-width:100%`);
    if (t === 'iframe') clone.setAttribute('style', `${clone.getAttribute('style') || ''};display:block;max-width:100%`);
    if (t === 'video') { // Webflow re-renders embeds; keep it playing like the original
      clone.setAttribute('muted', ''); clone.setAttribute('playsinline', '');
      if (el.autoplay) clone.setAttribute('autoplay', '');
      if (el.loop) clone.setAttribute('loop', '');
    }
    return clone.outerHTML;
  }
  function pathOf(el) {
    const path = [];
    let n = el;
    while (n && n !== document.documentElement) {
      const p = n.parentElement;
      if (!p) break;
      path.unshift(Array.prototype.indexOf.call(p.children, n));
      n = p;
    }
    return path;
  }
  function resolvePath(doc, path) {
    let n = doc.documentElement;
    for (const i of path) {
      n = n && n.children[i];
      if (!n) return null;
    }
    return n;
  }
  function slug(s) {
    return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'el';
  }

  /* ---------------- classification ---------------- */
  function onlyInlineChildren(el) {
    return [...el.children].every((c) => INLINE_TAGS.has(tagOf(c)) && getComputedStyle(c).display.startsWith('inline'));
  }
  function classify(el, parentType) {
    const tag = tagOf(el);
    if (SKIP_TAGS.has(tag)) return null;
    if (el.namespaceURI === 'http://www.w3.org/2000/svg') return tag === 'svg' ? { type: 'HtmlEmbed', outTag: 'div' } : null;
    if (EMBED_TAGS.has(tag)) return { type: 'HtmlEmbed', outTag: 'div' };
    if (/^h[1-6]$/.test(tag)) return { type: 'Heading', outTag: tag };
    const inlineOr = (type, outTag) => {
      const d = getComputedStyle(el).display;
      if (TEXT_PARENTS.has(parentType) && d.startsWith('inline') && onlyInlineChildren(el)) return { type, outTag };
      return { type: 'Block', outTag: 'div' };
    };
    switch (tag) {
      case 'p': return { type: 'Paragraph', outTag: 'p' };
      case 'a': return { type: 'Link', outTag: 'a' };
      case 'button': return { type: 'Link', outTag: 'a', button: true };
      case 'img': return { type: 'Image', outTag: 'img' };
      case 'picture': return { type: 'Image', outTag: 'img', picture: true };
      case 'ul': case 'ol': return { type: 'List', outTag: tag };
      case 'li': return parentType === 'List' ? { type: 'ListItem', outTag: 'li' } : { type: 'Block', outTag: 'div' };
      case 'blockquote': return { type: 'Blockquote', outTag: 'blockquote' };
      case 'br': return TEXT_PARENTS.has(parentType) ? { type: 'LineBreak', outTag: 'br' } : null;
      case 'hr': return { type: 'Block', outTag: 'div' };
      case 'strong': case 'b': return inlineOr('Strong', 'strong');
      case 'em': case 'i':
        if (!el.textContent.trim() && !el.children.length) return { type: 'HtmlEmbed', outTag: 'div', icon: true };
        return inlineOr('Emphasis', 'em');
      case 'span': case 'small': case 'mark': case 'sup': case 'sub': case 'label': case 'u': case 'code':
      case 'abbr': case 'time': case 'cite': case 's': case 'del': case 'ins': case 'q':
        return inlineOr('Span', 'span');
      default:
        return { type: 'Block', outTag: BLOCK_TAGS.has(tag) ? tag : 'div' };
    }
  }

  /* ---------------- tree collection ---------------- */
  function collect(el, parentRec, ctx) {
    if (ctx.ignore && ctx.ignore(el)) return null;
    const cls = classify(el, parentRec && parentRec.type);
    if (!cls) return null;
    let target = el;
    if (cls.picture) {
      target = el.querySelector('img');
      if (!target) return null;
    }
    const cs = getComputedStyle(target);
    if (cs.display === 'none') return null;

    const rec = {
      ...cls, el: target, parent: parentRec, isRoot: !parentRec, items: [],
      display: cs.display, raw: {}, animated: !!target.closest(ANIMATED_SEL),
    };
    ctx.recs.push(rec);

    if (rec.type === 'HtmlEmbed') { rec.html = embedHtml(target); ctx.embeds++; return rec; }
    if (rec.type === 'Image') { ctx.images++; return rec; }
    if (rec.type === 'LineBreak') return rec;
    if (rec.type === 'Link') {
      const hasBlockKids = [...el.children].some((c) => !INLINE_TAGS.has(tagOf(c)) || !getComputedStyle(c).display.startsWith('inline'));
      if (rec.button && hasBlockKids) rec.button = false;
      rec.block = !rec.button && hasBlockKids;
    }

    const ws = cs.whiteSpace;
    const pre = /^pre/.test(ws) || ws === 'break-spaces';
    for (const n of el.childNodes) {
      if (n.nodeType === 3) {
        let t = n.nodeValue;
        if (!pre) t = t.replace(/[ \t\n\r\f]+/g, ' ');
        if (t) rec.items.push({ text: t });
      } else if (n.nodeType === 1) {
        const c = collect(n, rec, ctx);
        if (c) rec.items.push(c);
      }
    }
    tidyText(rec, pre);
    return rec;
  }

  function isInlineItem(i) {
    if (i.text !== undefined) return true;
    return INLINE_TYPES.has(i.type) || (i.type === 'Link' && !i.block && i.display.startsWith('inline'));
  }
  function tidyText(rec, pre) {
    if (rec.type === 'List') { rec.items = rec.items.filter((i) => i.text === undefined); return; }
    const hasBlock = rec.items.some((i) => !isInlineItem(i));
    if (hasBlock) rec.items = rec.items.filter((i) => i.text === undefined || i.text.trim());
    if (!pre) {
      const first = rec.items[0];
      const last = rec.items[rec.items.length - 1];
      if (first && first.text !== undefined) first.text = first.text.replace(/^ +/, '');
      if (last && last.text !== undefined) last.text = last.text.replace(/ +$/, '');
      // whitespace adjacent to block children is not rendered
      rec.items.forEach((it, idx) => {
        if (it.text === undefined) return;
        const prev = rec.items[idx - 1];
        const next = rec.items[idx + 1];
        if (prev && (!isInlineItem(prev) || prev.type === 'LineBreak')) it.text = it.text.replace(/^ +/, '');
        if (next && !isInlineItem(next)) it.text = it.text.replace(/ +$/, '');
      });
    }
    rec.items = rec.items.filter((i) => i.text === undefined || i.text.length);
  }

  /* ---------------- style capture ---------------- */
  function captureMain(recs) {
    // Phase 1: everything that needs layout, in one pass.
    for (const r of recs) r.raw.main = readNormalFull(r.el, window);
    // Phase 2: authored layout values (style recalc only, no layout).
    for (const r of recs) Object.assign(r.raw.main, readHidden(r.el, window));
  }

  async function captureBreakpoint(bp, recs) {
    const f = document.createElement('iframe');
    f.setAttribute('aria-hidden', 'true');
    // sandbox without allow-top-navigation: blocks frame-busting scripts.
    f.setAttribute('sandbox', 'allow-same-origin allow-scripts');
    f.style.cssText = `position:fixed;left:-30000px;top:0;width:${bp.width}px;height:1000px;border:0;pointer-events:none;opacity:0`;
    f.src = location.href;
    document.documentElement.appendChild(f);
    try {
      await new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('timed out')), 25000);
        f.addEventListener('load', () => { clearTimeout(t); res(); }, { once: true });
      });
      await sleep(1200);
      const doc = f.contentDocument;
      const win = f.contentWindow;
      if (!doc || !win) throw new Error('page refused to load in a frame');
      let matched = 0;
      const pairs = [];
      for (const r of recs) {
        const n = resolvePath(doc, r.path);
        if (n && n.tagName === r.el.tagName) { pairs.push([r, n]); matched++; } else r.raw[bp.key] = null;
      }
      for (const [r, n] of pairs) r.raw[bp.key] = readNormalFull(n, win);
      for (const [r, n] of pairs) Object.assign(r.raw[bp.key], readHidden(n, win));
      return matched;
    } finally {
      f.remove();
    }
  }

  function forcedFor(rec) {
    const s = new Set(rec.button ? BUTTON_FORCED : (FORCED[rec.outTag] || []));
    if (rec.isRoot) ROOT_FORCED.forEach((p) => s.add(p));
    return s;
  }
  // "repeat(3, minmax(0px, 1fr))" -> "1fr 1fr 1fr" (Webflow's grid editor wants explicit tracks).
  function expandGrid(v) {
    let out = v.replace(/minmax\(\s*0(px)?\s*,\s*([^()]+?)\s*\)/g, '$2');
    out = out.replace(/repeat\(\s*(\d+)\s*,\s*([^()]+(?:\([^()]*\)[^()]*)*)\)/g,
      (m, n, track) => Array(Math.min(+n, 24)).fill(track.trim()).join(' '));
    return out;
  }
  const num = (v) => parseFloat(v);
  const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

  // Returns emitted value or null (skip).
  function norm(p, v, raw, rec) {
    if (v == null || v === '') return null;
    const bm = p.match(/^border-(top|right|bottom|left)-(width|color)$/);
    if (bm && raw[`border-${bm[1]}-style`] === 'none') return null;
    // Sub-pixel borders come from zoom/DPR (1px renders as 0.8px at 125%).
    if (bm && bm[2] === 'width' && /px$/.test(v) && num(v) > 0) return Math.max(1, Math.round(num(v))) + 'px';
    if (rec.animated && (p === 'opacity' || p === 'transform')) return null;
    if (p === 'cursor' && rec.type === 'Link') return null;
    // Unitless line-height survives font-size changes across breakpoints.
    if (p === 'line-height' && /px$/.test(v) && /px$/.test(raw['font-size'])) return String(round(num(v) / num(raw['font-size'])));
    if (p === 'opacity' && v === '0') return null;
    if (p === 'box-sizing' && v === 'border-box') return null; // Webflow's base CSS already does this
    if ((p === 'overflow-x' || p === 'overflow-y') && v === 'clip') return 'hidden';
    if (p === 'display' && v === 'flow-root') return 'block';
    if (p === 'display' && v === 'list-item') return 'block';
    if (p === 'background-image' && /url\(["']?data:/.test(v) && v.length > 4000) return null;
    if (p === 'grid-template-columns' || p === 'grid-template-rows') return expandGrid(v);
    return v;
  }

  function emitMain(rec) {
    const raw = rec.raw.main;
    const def = defaultsFor(rec.outTag);
    const forced = forcedFor(rec);
    const plain = defaultsFor('div');
    const parentRaw = rec.parent && rec.parent.raw.main;
    const out = {};
    for (const p of ALL_PROPS) {
      const v = raw[p];
      let emit;
      if (forced.has(p)) emit = true;
      else if (INHERITED.has(p)) {
        if (!parentRaw) emit = v !== def[p]; // root: only what differs from defaults
        else if (v === def[p] && def[p] !== plain[p]) emit = false; // tag's own default (em italic, strong bold)
        else emit = v !== parentRaw[p];
      } else emit = v !== def[p];
      if (!emit) continue;
      const nv = norm(p, v, raw, rec);
      if (nv != null) out[p] = nv;
    }
    // A text link inside running text inherits color from the paragraph; keep it explicit anyway.
    return out;
  }

  function emitVariant(rec, bpKey, chain, mainOut) {
    const raw = rec.raw[bpKey];
    if (!raw) return {};
    let prev = rec.raw.main;
    for (const k of chain) {
      if (k === bpKey) break;
      if (rec.raw[k]) prev = rec.raw[k];
    }
    const parentRaw = rec.parent && rec.parent.raw[bpKey];
    const forced = forcedFor(rec);
    const out = {};
    for (const p of ALL_PROPS) {
      const v = raw[p];
      if (v === prev[p]) continue;
      if (INHERITED.has(p) && !rec.isRoot && !forced.has(p) && !(p in mainOut) && parentRaw && v === parentRaw[p]) continue;
      const nv = norm(p, v, raw, rec);
      if (nv != null && nv !== norm(p, prev[p], prev, rec)) out[p] = nv;
    }
    return out;
  }

  const toLess = (o) => Object.entries(o)
    .map(([k, v]) => `${k === 'text-decoration-line' ? 'text-decoration' : k}: ${v};`).join(' ');

  const BAD_CLASS = /^(elementor-element|elementor-widget|elementor-column|elementor-col-|elementor-top-|elementor-inner|e-con|e-flex|e-parent|e-child|e-grid|elementor-repeater|wp-image|attachment|size-|post-|page-id|menu-item|has-|is-layout|is-style|wp-container|wp-elements|et_pb_module|swiper-slide-|aligncenter|alignleft|alignright|alignwide|alignfull|elementor-invisible|animated|wow|lazy|loaded)/;
  const TYPE_NAMES = {
    Heading: 'heading', Paragraph: 'paragraph', Link: 'link', Image: 'image', List: 'list', ListItem: 'list-item',
    Blockquote: 'quote', Strong: 'bold', Emphasis: 'italic', Span: 'text-span', HtmlEmbed: 'embed',
  };
  // Tailwind / utility-first tokens say nothing about what the element is.
  const UTILITY = /[:[\]/!.]|^-?(flex|grid|block|inline|hidden|contents|relative|absolute|fixed|sticky|static|container|isolate|group|peer|prose|sr-only|not-sr-only|uppercase|lowercase|capitalize|italic|underline|truncate|antialiased|visible|invisible|grow|shrink|transition|transform|filter|outline|ring|btn--|w|h|size|p[trblxyse]?|m[trblxyse]?|gap|space|text|bg|from|via|to|font|leading|tracking|items|justify|content|self|place|rounded|shadow|border|divide|overflow|min|max|z|order|col|row|inset|top|left|right|bottom|object|opacity|duration|ease|delay|translate|scale|rotate|skew|cursor|pointer|select|whitespace|break|aspect|basis|fill|stroke|decoration|list|align|float|clear|columns|auto|line-clamp|drop|blur|backdrop)(-|$)/;
  // Short stable hash so identical styles always get the same class name and different
  // styles never collide with classes from an earlier paste.
  function hash(str) {
    let h = 5381;
    for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
    return h.toString(36).slice(-4);
  }
  function baseName(rec) {
    const toks = [...rec.el.classList].filter((c) => c.length <= 40 && !BAD_CLASS.test(c) && !UTILITY.test(c)
      && !/\d{3,}/.test(c) && !/^[a-f0-9]{6,}$/i.test(c));
    let n = toks[0];
    if (n) n = n.replace(/^(elementor-|wp-block-|et_pb_|et-|fl-|vc_|uk-|kb-|uagb-|gb-)/, '');
    if (!n) n = rec.button ? 'button' : (rec.type === 'Block' ? rec.outTag === 'div' ? 'div' : rec.outTag : TYPE_NAMES[rec.type] || rec.outTag);
    return slug(n);
  }

  function buildStyles(recs, activeBps, opts) {
    const chain = activeBps.map((b) => b.key);
    const byKey = new Map();
    const usedNames = new Map();
    const styles = [];
    for (const rec of recs) {
      if (rec.type === 'LineBreak') continue;
      const mainOut = emitMain(rec);
      const variants = {};
      const varCss = {};
      for (const k of chain) {
        const v = emitVariant(rec, k, chain, mainOut);
        if (Object.keys(v).length) { variants[k] = { styleLess: toLess(v) }; varCss[k] = v; }
      }
      const less = toLess(mainOut);
      if (!less && !Object.keys(variants).length) continue;
      const key = less + '|' + JSON.stringify(variants);
      let st = byKey.get(key);
      if (!st) {
        let name = `${opts.prefix || ''}${baseName(rec)}-${hash(key)}`;
        const count = usedNames.get(name) || 0;
        usedNames.set(name, count + 1);
        if (count) name = `${name}-${count + 1}`;
        st = {
          _id: uid(), fake: false, type: 'class', name, namespace: '', comb: '',
          styleLess: less, variants, children: [], selector: null,
          _css: { main: mainOut, ...varCss },
        };
        byKey.set(key, st);
        styles.push(st);
      }
      rec.style = st;
    }
    return styles;
  }

  /* ---------------- Webflow node generation ---------------- */
  function baseData(tag, extra) {
    return Object.assign({
      tag, text: false, xattr: [], attr: { id: '' }, search: { exclude: false },
      visibility: { conditions: [] }, displayName: '', devlink: { runtimeProps: {}, slot: '' },
    }, extra || {});
  }

  function genNode(rec, nodes, opts) {
    const node = { _id: uid(), type: rec.type, tag: rec.outTag, classes: rec.style ? [rec.style._id] : [], children: [], data: null };
    nodes.push(node);
    switch (rec.type) {
      case 'Link': {
        const isA = tagOf(rec.el) === 'a';
        const link = { mode: 'external', url: isA ? linkUrl(rec.el, opts) : '#' };
        if (isA && rec.el.target === '_blank') link.target = '_blank';
        node.data = baseData('a', { button: !!rec.button, block: rec.block ? 'block' : '', link });
        break;
      }
      case 'Image': {
        const img = rec.el;
        node.data = baseData('img', {
          attr: { src: imgSrc(img), alt: img.getAttribute('alt') || '', loading: 'lazy', width: 'auto', height: 'auto' },
          srcsetDisabled: false, sizes: [],
        });
        break;
      }
      case 'HtmlEmbed':
        node.v = rec.html;
        node.data = {
          search: { exclude: true }, insideRTE: false,
          embed: { type: 'html', meta: { html: rec.html, div: false, iframe: /<iframe/i.test(rec.html), script: false, compilable: false } },
        };
        break;
      default:
        node.data = baseData(rec.outTag);
    }
    for (const it of rec.items) {
      if (it.text !== undefined) {
        const t = { _id: uid(), text: true, v: it.text };
        nodes.push(t);
        node.children.push(t._id);
        if (node.data) node.data.text = true;
      } else {
        node.children.push(genNode(it, nodes, opts));
      }
    }
    return node._id;
  }

  /* ---------------- HTML-embed fallback (one Embed with <style>) ---------------- */
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const escAttr = (s) => esc(s).replace(/"/g, '&quot;');
  const cssBlock = (o) => Object.entries(o).map(([k, v]) => `${k === 'text-decoration-line' ? 'text-decoration' : k}:${v}`).join(';');
  function genHtml(rec, opts) {
    if (rec.type === 'HtmlEmbed') return rec.html;
    if (rec.type === 'LineBreak') return '<br>';
    const cls = rec.style ? ` class="${escAttr(rec.style.name)}"` : '';
    if (rec.type === 'Image') {
      return `<img${cls} src="${escAttr(imgSrc(rec.el))}" alt="${escAttr(rec.el.getAttribute('alt') || '')}" loading="lazy">`;
    }
    let attrs = cls;
    if (rec.type === 'Link') {
      attrs += ` href="${escAttr(tagOf(rec.el) === 'a' ? linkUrl(rec.el, opts) : '#')}"`;
      if (rec.el.target === '_blank') attrs += ' target="_blank" rel="noopener"';
    }
    const inner = rec.items.map((it) => (it.text !== undefined ? esc(it.text) : genHtml(it, opts))).join('');
    return `<${rec.outTag}${attrs}>${inner}</${rec.outTag}>`;
  }
  function genEmbedCss(styles) {
    const sel = (s) => '.' + CSS.escape(s.name);
    let css = styles.map((s) => `${sel(s)}{${cssBlock(s._css.main)}}`).join('\n');
    for (const bp of BREAKPOINTS) {
      const rules = styles.filter((s) => s._css[bp.key]).map((s) => `${sel(s)}{${cssBlock(s._css[bp.key])}}`);
      if (rules.length) css += `\n@media (max-width:${bp.width}px){\n${rules.join('\n')}\n}`;
    }
    return css;
  }

  /* ---------------- public API ---------------- */
  async function convert(root, opts = {}) {
    opts = { prefix: '', responsive: true, relativeLinks: true, ...opts };
    const progress = opts.onProgress || (() => {});
    const warnings = [];
    const ctx = { recs: [], images: 0, embeds: 0, ignore: opts.ignore };

    progress('Reading elements…');
    const tree = collect(root, null, ctx);
    if (!tree) throw new Error('Nothing copyable in that element (hidden or unsupported).');
    const recs = ctx.recs;
    recs.forEach((r) => { r.path = pathOf(r.el); });

    progress('Reading desktop styles…');
    captureMain(recs);
    if (window.innerWidth < 992) warnings.push(`Your window is ${window.innerWidth}px wide, so "desktop" styles were captured at that width. Widen the window to ≥ 992px for accurate desktop styles.`);

    const activeBps = [];
    if (opts.responsive) {
      for (const bp of BREAKPOINTS) {
        if (bp.width >= window.innerWidth) continue;
        progress(`Loading page at ${bp.width}px (${bp.label})…`);
        try {
          const matched = await captureBreakpoint(bp, recs);
          if (matched) activeBps.push(bp);
          if (matched < recs.length) warnings.push(`${bp.label}: ${recs.length - matched} element(s) couldn't be matched (DOM differs at this width).`);
        } catch (e) {
          warnings.push(`${bp.label} styles skipped: ${e.message}`);
        }
      }
    }

    progress('Building classes…');
    let styles;
    try {
      styles = buildStyles(recs, activeBps, opts);
    } finally {
      disposeBase();
    }

    const nodes = [];
    genNode(tree, nodes, opts);

    const xscp = {
      type: '@webflow/XscpData',
      payload: {
        nodes,
        styles: styles.map(({ _css, ...s }) => s),
        assets: [],
        ix1: [],
        ix2: { interactions: [], events: [], actionLists: [] },
      },
      meta: { unlinkedSymbolCount: 0, droppedLinks: 0, dynBindRemovedCount: 0, dynListBindRemovedCount: 0, paginationRemovedCount: 0 },
    };

    const embedHtmlStr = `<style>\n${genEmbedCss(styles)}\n</style>\n${genHtml(tree, opts)}`;
    if (embedHtmlStr.length > 50000) warnings.push(`HTML-embed version is ${Math.round(embedHtmlStr.length / 1000)}k chars; Webflow embeds are capped at 50k.`);
    const GENERIC = /^(serif|sans-serif|monospace|cursive|system-ui|ui-[a-z-]+|arial|helvetica|georgia|times new roman|courier new|verdana|tahoma|-apple-system|blinkmacsystemfont|segoe ui|roboto)$/i;
    const fonts = new Set(recs.map((r) => (r.raw.main['font-family'] || '').split(',')[0].trim().replace(/^["']|["']$/g, '')).filter((f) => f && !GENERIC.test(f)));
    if (fonts.size) warnings.push(`Add these fonts in Webflow (Site settings → Fonts): ${[...fonts].join(', ')}.`);
    if (ctx.embeds) warnings.push(`${ctx.embeds} element(s) (SVG/iframe/video/form/table/icon) were pasted as HTML Embeds.`);

    return {
      json: JSON.stringify(xscp),
      xscp,
      embedHtml: embedHtmlStr,
      stats: {
        elements: recs.length,
        classes: styles.length,
        images: ctx.images,
        embeds: ctx.embeds,
        breakpoints: ['Desktop', ...activeBps.map((b) => b.label)],
      },
      warnings,
    };
  }

  // Writes to the clipboard the same way Webflow itself does (application/json).
  function copyToClipboard(json, plain) {
    let ok = false;
    const handler = (e) => {
      e.clipboardData.setData('application/json', json);
      e.clipboardData.setData('text/plain', plain != null ? plain : json);
      e.preventDefault();
      e.stopImmediatePropagation();
      ok = true;
    };
    window.addEventListener('copy', handler, true);
    try { document.execCommand('copy'); } finally { window.removeEventListener('copy', handler, true); }
    return ok;
  }

  // Wraps raw HTML in a single Webflow "Embed" element.
  function embedXscp(html) {
    const id = uid();
    return JSON.stringify({
      type: '@webflow/XscpData',
      payload: {
        nodes: [{
          _id: id, type: 'HtmlEmbed', tag: 'div', classes: [], children: [], v: html,
          data: { search: { exclude: true }, insideRTE: false, embed: { type: 'html', meta: { html, div: false, iframe: /<iframe/i.test(html), script: false, compilable: false } } },
        }],
        styles: [], assets: [], ix1: [], ix2: { interactions: [], events: [], actionLists: [] },
      },
      meta: { unlinkedSymbolCount: 0, droppedLinks: 0, dynBindRemovedCount: 0, dynListBindRemovedCount: 0, paginationRemovedCount: 0 },
    });
  }

  window.__WFC__ = { convert, copyToClipboard, embedXscp, version: '0.1.0' };
})();
