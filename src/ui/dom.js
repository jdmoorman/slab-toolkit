// ---------------------------------------------------------------------------
// Tiny DOM builder (avoids innerHTML for safety and Trusted Types compatibility)
// ---------------------------------------------------------------------------
export function el(tag, props, ...children) {
  const node = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null) continue;
      if (k === 'className') node.className = v;
      else if (k === 'dataset') Object.assign(node.dataset, v);
      else if (k in node && k !== 'list' && k !== 'type') node[k] = v;
      else node.setAttribute(k, String(v));
    }
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  return node;
}

export function svgEl(tag, attrs, ...children) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  }
  for (const c of children) if (c) node.append(c);
  return node;
}

export function makeDollarIcon() {
  return svgEl(
    'svg',
    { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.4', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
    svgEl('path', { d: 'M12 2v20' }),
    svgEl('path', { d: 'M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6' }),
  );
}

export function makeLadderIcon() {
  return svgEl(
    'svg',
    { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
    svgEl('path', { d: 'M7 3v18' }),
    svgEl('path', { d: 'M17 3v18' }),
    svgEl('path', { d: 'M7 7h10' }),
    svgEl('path', { d: 'M7 12h10' }),
    svgEl('path', { d: 'M7 17h10' }),
  );
}

export function makeExternalLinkIcon() {
  return svgEl(
    'svg',
    { class: 'psa-cf-ext-icon', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
    svgEl('path', { d: 'M15 3h6v6' }),
    svgEl('path', { d: 'M10 14 21 3' }),
    svgEl('path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' }),
  );
}

export const CSS = `
.psa-cf-badge{display:block!important;position:absolute!important;top:6px!important;left:6px!important;right:auto!important;bottom:auto!important;
  width:auto!important;height:auto!important;z-index:10;max-width:calc(100% - 12px);box-sizing:border-box;
  font:600 calc(12px * var(--psa-cf-scale, 1.5))/1.25 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;
  padding:calc(4px * var(--psa-cf-scale, 1.5)) calc(7px * var(--psa-cf-scale, 1.5));border-radius:calc(6px * var(--psa-cf-scale, 1.5));
  color:#fff;background:rgba(0,0,0,.55);box-shadow:0 1px 3px rgba(0,0,0,.3);pointer-events:auto;cursor:default;
  white-space:normal;word-break:break-word;letter-spacing:.1px}
.psa-cf-badge[hidden]{display:none!important}
.psa-cf-badge a{color:inherit;text-decoration:underline;text-underline-offset:2px}
.psa-cf-badge a .psa-cf-ext-icon{display:inline-block;width:.82em;height:.82em;vertical-align:-.1em;margin-left:.22em;opacity:.9}
.psa-cf-mkt-btn,.psa-cf-badge a.psa-cf-cl-btn,a.psa-cf-cl-btn{display:inline-flex;align-items:center;justify-content:center;vertical-align:middle;margin-left:5px;padding:0;box-sizing:border-box;
  width:1.35em;height:1.35em;border-radius:999px;border:1px solid rgba(255,255,255,.45);background:rgba(255,255,255,.16);
  color:inherit;text-decoration:none;cursor:pointer;line-height:1;flex-shrink:0;transition:background .12s ease,border-color .12s ease}
.psa-cf-mkt-btn:hover,.psa-cf-mkt-btn[aria-expanded="true"],.psa-cf-badge a.psa-cf-cl-btn:hover,a.psa-cf-cl-btn:hover{background:rgba(255,255,255,.32);border-color:rgba(255,255,255,.85)}
.psa-cf-mkt-btn svg{width:.85em;height:.85em;display:block}
.psa-cf-psa-svg{position:absolute;left:0;top:0;pointer-events:none;touch-action:none;user-select:none;-webkit-user-select:none;z-index:5;overflow:visible}
.psa-cf-psa-svg .psa-cf-ctr-line-grp{pointer-events:all;touch-action:none}
.psa-cf-psa-svg .psa-cf-ctr-hit,.psa-cf-psa-svg .psa-cf-ctr-vis,.psa-cf-psa-svg .psa-cf-ctr-handle{pointer-events:all}
.psa-cf-psa-svg .psa-cf-ctr-line-grp.is-lr{cursor:ew-resize}
.psa-cf-psa-svg .psa-cf-ctr-line-grp.is-tb{cursor:ns-resize}
.psa-cf-psa-svg.psa-cf-hover-lr .psa-cf-ctr-line-grp{cursor:ew-resize}
.psa-cf-psa-svg.psa-cf-hover-tb .psa-cf-ctr-line-grp{cursor:ns-resize}
.psa-cf-psa-svg .psa-cf-ctr-handle{opacity:.9;transition:r .1s ease,opacity .1s ease}
.psa-cf-psa-svg .psa-cf-ctr-line-grp.is-hovered .psa-cf-ctr-vis,.psa-cf-psa-svg .psa-cf-ctr-line-grp.is-dragging .psa-cf-ctr-vis{stroke-width:9}
.psa-cf-psa-svg .psa-cf-ctr-line-grp.is-hovered .psa-cf-ctr-handle,.psa-cf-psa-svg .psa-cf-ctr-line-grp.is-dragging .psa-cf-ctr-handle{opacity:1;r:19}
#psa-cf-psa-bar{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;width:100%;margin:12px 0 18px;box-sizing:border-box;
  font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:#1f2328}
.psa-cf-psa-card{background:#fff;border:1px solid #d0d7de;border-radius:10px;padding:10px 12px;box-shadow:0 1px 3px rgba(0,0,0,.06);
  display:flex;flex-direction:column;gap:6px;box-sizing:border-box}
.psa-cf-psa-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.psa-cf-psa-side{font-size:13px;font-weight:700;color:#1f2328}
.psa-cf-psa-grade{font-size:11.5px;font-weight:700;padding:2px 8px;border-radius:999px;border:1px solid #d8dee4;background:#f6f8fa;color:#1f2328}
.psa-cf-psa-grade.is-g10{background:#dafbe1;border-color:#4ac26b;color:#116329}
.psa-cf-psa-grade.is-g9{background:#ddf4ff;border-color:#54aeff;color:#0550ae}
.psa-cf-psa-grade.is-g8{background:#fff8c5;border-color:#d4a72c;color:#7d4e00}
.psa-cf-psa-grade.is-g7{background:#fff1e5;border-color:#fb8f44;color:#953800}
.psa-cf-psa-grade.is-poor{background:#ffebe9;border-color:#ff8182;color:#a40e26}
.psa-cf-psa-metrics{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:13px;font-weight:600;
  font-variant-numeric:tabular-nums;color:#24292f}
.psa-cf-psa-metric{white-space:nowrap}
.psa-cf-psa-note{font-size:11.5px;color:#9a6700;background:#fff8c5;border:1px solid #eed278;border-radius:6px;padding:3px 7px}
.psa-cf-psa-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:2px}
.psa-cf-psa-btn{display:inline-flex;align-items:center;gap:4px;font-size:12px;font-weight:600;padding:4px 9px;border-radius:6px;
  border:1px solid #d0d7de;background:#f6f8fa;color:#1f2328;cursor:pointer;line-height:1.25}
.psa-cf-psa-btn:hover:not(:disabled){background:#eaeef2}
.psa-cf-psa-btn:disabled{opacity:.45;cursor:default}
.psa-cf-psa-btn svg{width:13px;height:13px;flex-shrink:0}
.psa-cf-psa-status{font-size:12.5px;color:#59636e;padding:6px 2px}
.psa-cf-lb-svg{position:fixed;pointer-events:none;touch-action:none;user-select:none;-webkit-user-select:none;z-index:2147483645;overflow:visible}
.psa-cf-lb-svg .psa-cf-ctr-line-grp{pointer-events:all;touch-action:none}
.psa-cf-lb-svg .psa-cf-ctr-hit,.psa-cf-lb-svg .psa-cf-ctr-vis,.psa-cf-lb-svg .psa-cf-ctr-handle{pointer-events:all}
.psa-cf-lb-svg .psa-cf-ctr-line-grp.is-lr{cursor:ew-resize}
.psa-cf-lb-svg .psa-cf-ctr-line-grp.is-tb{cursor:ns-resize}
.psa-cf-lb-svg.psa-cf-hover-lr .psa-cf-ctr-line-grp{cursor:ew-resize}
.psa-cf-lb-svg.psa-cf-hover-tb .psa-cf-ctr-line-grp{cursor:ns-resize}
.psa-cf-lb-svg .psa-cf-ctr-handle{opacity:.9;transition:r .1s ease,opacity .1s ease}
.psa-cf-lb-svg .psa-cf-ctr-line-grp.is-hovered .psa-cf-ctr-vis,.psa-cf-lb-svg .psa-cf-ctr-line-grp.is-dragging .psa-cf-ctr-vis{stroke-width:6}
.psa-cf-lb-svg .psa-cf-ctr-line-grp.is-hovered .psa-cf-ctr-handle,.psa-cf-lb-svg .psa-cf-ctr-line-grp.is-dragging .psa-cf-ctr-handle{opacity:1;r:14}
#psa-cf-lb-hud{position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:2147483646;
  display:flex;align-items:center;justify-content:center;gap:10px;flex-wrap:wrap;max-width:calc(100vw - 24px);box-sizing:border-box;
  background:rgba(15,18,22,.92);color:#f0f6fc;border:1px solid rgba(255,255,255,.18);border-radius:10px;padding:8px 12px;
  box-shadow:0 8px 28px rgba(0,0,0,.45);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);
  font:13px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;pointer-events:auto}
#psa-cf-lb-hud .psa-cf-lb-side{font-weight:700;color:#fff;white-space:nowrap}
#psa-cf-lb-hud .psa-cf-lb-metric{font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap;color:#e6edf3}
#psa-cf-lb-hud .psa-cf-lb-sub{font-size:11.5px;color:#9da7b3;margin-left:4px;font-weight:500}
#psa-cf-lb-hud .psa-cf-lb-actions{display:flex;align-items:center;gap:6px}
#psa-cf-lb-hud .psa-cf-lb-btn{font-size:12px;font-weight:600;padding:4px 9px;border-radius:6px;
  border:1px solid rgba(255,255,255,.24);background:rgba(255,255,255,.1);color:#f0f6fc;cursor:pointer;line-height:1.2}
#psa-cf-lb-hud .psa-cf-lb-btn:hover:not(:disabled){background:rgba(255,255,255,.2)}
#psa-cf-lb-hud .psa-cf-lb-btn:disabled{opacity:.4;cursor:default}
#psa-cf-loupe{position:fixed;width:168px;height:168px;box-sizing:border-box;border-radius:12px;overflow:hidden;pointer-events:none!important;z-index:2147483647;
  background:#141619;border:2px solid rgba(255,255,255,.92);box-shadow:0 0 0 1px rgba(0,0,0,.65),0 10px 28px rgba(0,0,0,.48)}
#psa-cf-loupe *{pointer-events:none!important}
.psa-cf-lb-active div[style*="background-image"][style*="cloudfront.net/cert/"]{display:none!important}
#psa-cf-loupe[hidden]{display:none}
#psa-cf-loupe .psa-cf-loupe-svg{display:block;width:100%;height:100%}
#psa-cf-loupe .psa-cf-loupe-badge{position:absolute;left:50%;bottom:5px;transform:translateX(-50%);white-space:nowrap;
  padding:2px 6px;border-radius:999px;background:rgba(15,18,22,.86);color:#fff;border:1px solid rgba(255,255,255,.2);
  font:700 11px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;font-variant-numeric:tabular-nums}
#psa-cf-cl-lb{position:fixed;inset:0;z-index:2147483644;display:flex;flex-direction:column;background:rgba(9,12,16,.92);
  backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);color:#f0f6fc;
  font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;box-sizing:border-box}
#psa-cf-cl-lb[hidden]{display:none!important}
#psa-cf-cl-lb .psa-cf-cl-lb-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 16px;
  background:rgba(15,18,22,.9);border-bottom:1px solid rgba(255,255,255,.14);flex:0 0 auto;z-index:2}
#psa-cf-cl-lb .psa-cf-cl-lb-title-wrap{min-width:0;display:flex;flex-direction:column;gap:2px}
#psa-cf-cl-lb .psa-cf-cl-lb-title{font-size:14.5px;font-weight:700;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#psa-cf-cl-lb .psa-cf-cl-lb-sub{font-size:12px;color:#9da7b3;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
#psa-cf-cl-lb .psa-cf-cl-lb-tabs{display:inline-flex;align-items:center;gap:4px;padding:3px;border-radius:9px;
  background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.14);flex-shrink:0}
#psa-cf-cl-lb .psa-cf-cl-lb-tab{border:0;background:transparent;color:#c9d1d9;font:600 12.5px/1.2 inherit;
  padding:5px 12px;border-radius:6px;cursor:pointer;transition:background .12s ease,color .12s ease}
#psa-cf-cl-lb .psa-cf-cl-lb-tab[aria-selected="true"]{background:#34be8b;color:#081611;font-weight:700}
#psa-cf-cl-lb .psa-cf-cl-lb-tab:hover:not([aria-selected="true"]){background:rgba(255,255,255,.1);color:#fff}
#psa-cf-cl-lb .psa-cf-cl-lb-close{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:8px;
  border:1px solid rgba(255,255,255,.2);background:rgba(255,255,255,.08);color:#f0f6fc;font-size:18px;line-height:1;cursor:pointer;flex-shrink:0}
#psa-cf-cl-lb .psa-cf-cl-lb-close:hover{background:rgba(255,255,255,.18)}
#psa-cf-cl-lb .psa-cf-cl-lb-stage{position:relative;flex:1 1 0;min-height:0;display:flex;align-items:center;justify-content:center;
  padding:14px 16px;box-sizing:border-box;overflow:hidden;touch-action:none;user-select:none;-webkit-user-select:none}
#psa-cf-cl-lb .psa-cf-cl-lb-media{position:relative;display:inline-block;line-height:0;max-width:100%;max-height:100%;
  transform-origin:center center;will-change:transform;touch-action:none}
#psa-cf-cl-lb .psa-cf-cl-lb-media[hidden]{display:none!important}
#psa-cf-cl-lb .psa-cf-cl-lb-media[data-zoomed="1"]{cursor:grab}
#psa-cf-cl-lb .psa-cf-cl-lb-media[data-panning="1"]{cursor:grabbing}
#psa-cf-cl-lb .psa-cf-cl-lb-img{max-width:100%;max-height:100%;width:auto;height:auto;object-fit:contain;display:block;
  user-select:none;-webkit-user-select:none;border-radius:6px;box-shadow:0 12px 40px rgba(0,0,0,.55)}
#psa-cf-cl-lb .psa-cf-cl-lb-media[data-fitted="1"] > .psa-cf-cl-lb-img{width:100%;height:100%;max-width:none;max-height:none;object-fit:fill}
#psa-cf-cl-lb .psa-cf-cl-lb-img[hidden]{display:none!important}
#psa-cf-cl-lb .psa-cf-cl-lb-media > .psa-cf-cl-lb-svg{position:absolute;inset:0;left:0;top:0;width:100%;height:100%;z-index:2}
#psa-cf-cl-lb .psa-cf-cl-lb-zoom-btn{font-size:12px;font-weight:700;font-variant-numeric:tabular-nums;padding:4px 9px;border-radius:999px;
  border:1px solid rgba(52,190,139,.55);background:rgba(52,190,139,.18);color:#6ee7b7;cursor:pointer;line-height:1.2}
#psa-cf-cl-lb .psa-cf-cl-lb-zoom-btn:hover{background:rgba(52,190,139,.28)}
#psa-cf-cl-lb .psa-cf-cl-lb-zoom-btn[hidden]{display:none!important}
#psa-cf-cl-lb .psa-cf-cl-lb-status{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);padding:10px 16px;
  border-radius:10px;background:rgba(15,18,22,.88);border:1px solid rgba(255,255,255,.16);color:#e6edf3;
  font-size:13.5px;font-weight:600;text-align:center;max-width:calc(100% - 32px)}
#psa-cf-cl-lb .psa-cf-cl-lb-status[hidden]{display:none!important}
#psa-cf-cl-lb .psa-cf-cl-lb-note{font-size:11.5px;color:#fcd34d;font-weight:600;white-space:nowrap}
#psa-cf-cl-lb .psa-cf-lb-hud{position:static;left:auto;bottom:auto;transform:none;z-index:2;
  flex:0 0 auto;align-self:center;width:fit-content;max-width:calc(100% - 24px);
  margin:0 12px calc(12px + env(safe-area-inset-bottom, 0px))}
#psa-cf-cl-lb .psa-cf-lb-hud[hidden],#psa-cf-cl-lb .psa-cf-lb-hud [hidden]{display:none!important}
@media (max-width: 640px){
  #psa-cf-cl-lb .psa-cf-cl-lb-head{padding:8px 10px;gap:8px;flex-wrap:wrap}
  #psa-cf-cl-lb .psa-cf-cl-lb-stage{padding:10px 8px}
  #psa-cf-cl-lb .psa-cf-lb-hud{max-width:calc(100% - 16px);margin:0 8px calc(8px + env(safe-area-inset-bottom, 0px));padding:7px 10px;gap:8px}
}
#psa-cf-mkt-pop{position:fixed;z-index:2147483647;width:min(368px,calc(100vw - 24px));max-height:min(80vh,540px);overflow-y:auto;box-sizing:border-box;
  background:#fff;color:#1f2328;border-radius:12px;border:1px solid #d0d7de;box-shadow:0 10px 30px rgba(0,0,0,.28);padding:12px 14px;
  font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif}
#psa-cf-mkt-pop[hidden]{display:none}
#psa-cf-mkt-pop .psa-cf-mkt-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-bottom:8px}
#psa-cf-mkt-pop .psa-cf-mkt-title{font-size:13.5px;font-weight:700;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
#psa-cf-mkt-pop .psa-cf-mkt-close{border:0;background:transparent;color:#59636e;font-size:18px;line-height:1;padding:0 2px;cursor:pointer;flex-shrink:0}
#psa-cf-mkt-pop .psa-cf-mkt-close:hover{color:#1f2328}
#psa-cf-mkt-pop .psa-cf-mkt-meta{display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:11.5px;color:#59636e;margin-bottom:9px}
#psa-cf-mkt-pop .psa-cf-mkt-chip{background:#eef2f6;color:#1f2328;font-weight:600;padding:2px 7px;border-radius:999px}
#psa-cf-mkt-pop .psa-cf-mkt-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin-bottom:9px}
#psa-cf-mkt-pop .psa-cf-mkt-cell{display:flex;flex-direction:column;align-items:center;justify-content:flex-start;width:100%;box-sizing:border-box;
  font:inherit;color:inherit;background:#f6f8fa;border:1px solid #d8dee4;border-radius:8px;padding:6px 5px;text-align:center;
  transition:background .12s ease,border-color .12s ease}
#psa-cf-mkt-pop button.psa-cf-mkt-cell{cursor:pointer}
#psa-cf-mkt-pop button.psa-cf-mkt-cell:hover{background:#eef6ff;border-color:#54aeff}
#psa-cf-mkt-pop .psa-cf-mkt-cell.is-selected{background:#eef6ff;border-color:#0969da;box-shadow:inset 0 0 0 1px #0969da}
#psa-cf-mkt-pop .psa-cf-mkt-grade{font-size:11px;font-weight:700;color:#59636e;margin-bottom:2px}
#psa-cf-mkt-pop .psa-cf-mkt-cell.is-selected .psa-cf-mkt-grade{color:#0969da}
#psa-cf-mkt-pop .psa-cf-mkt-val{font-size:14px;font-weight:700;color:#1f2328;line-height:1.2}
#psa-cf-mkt-pop .psa-cf-mkt-sub{display:flex;flex-direction:column;gap:1px;font-size:10.5px;color:#59636e;margin-top:3px;line-height:1.3}
#psa-cf-mkt-pop .psa-cf-mkt-sub-line{white-space:nowrap;min-height:1.3em}
#psa-cf-mkt-pop .psa-cf-mkt-others{display:flex;flex-wrap:wrap;gap:5px;margin-bottom:9px}
#psa-cf-mkt-pop .psa-cf-mkt-other{font-size:11px;background:#f6f8fa;border:1px solid #d8dee4;border-radius:6px;padding:2px 6px;color:#1f2328}
#psa-cf-mkt-pop .psa-cf-mkt-other.is-current{background:#eef6ff;border-color:#0969da;font-weight:600}
#psa-cf-mkt-pop .psa-cf-mkt-sec{font-size:11px;font-weight:700;color:#59636e;text-transform:uppercase;letter-spacing:.3px;margin:6px 0 4px}
#psa-cf-mkt-pop .psa-cf-mkt-comps{display:flex;flex-direction:column;gap:4px;margin-bottom:9px}
#psa-cf-mkt-pop .psa-cf-mkt-comp{font-size:12px;padding:4px 0;border-bottom:1px solid #eef1f4}
#psa-cf-mkt-pop .psa-cf-mkt-comp:last-child{border-bottom:0}
#psa-cf-mkt-pop .psa-cf-mkt-comp-row{display:flex;justify-content:space-between;align-items:baseline;gap:8px}
#psa-cf-mkt-pop .psa-cf-mkt-comp-btn{border:0;background:transparent;padding:1px 4px;margin:-1px -4px;border-radius:4px;color:#0969da;font:600 12px/1.3 inherit;cursor:pointer;white-space:nowrap}
#psa-cf-mkt-pop .psa-cf-mkt-comp-btn:hover,#psa-cf-mkt-pop .psa-cf-mkt-comp-btn[aria-expanded="true"]{background:#eef6ff;text-decoration:underline}
#psa-cf-mkt-pop .psa-cf-mkt-comp-meta{color:#59636e;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#psa-cf-mkt-pop .psa-cf-sale-drawer{margin-top:6px;padding:8px;background:#f6f8fa;border:1px solid #d8dee4;border-radius:8px}
#psa-cf-mkt-pop .psa-cf-sale-hero{display:flex;gap:9px;align-items:flex-start}
#psa-cf-mkt-pop .psa-cf-sale-img{width:72px;height:96px;object-fit:contain;background:#fff;border:1px solid #d8dee4;border-radius:6px;flex-shrink:0}
#psa-cf-mkt-pop .psa-cf-sale-title{font-size:12px;font-weight:700;line-height:1.3;margin-bottom:3px;word-break:break-word;color:#1f2328}
#psa-cf-mkt-pop .psa-cf-sale-price{font-size:13.5px;font-weight:700;color:#1f2328;margin-top:3px}
#psa-cf-mkt-pop .psa-cf-sale-sub{font-size:11px;color:#59636e;margin-top:2px}
#psa-cf-mkt-pop .psa-cf-sale-actions{margin-top:6px;display:flex;gap:6px;flex-wrap:wrap}
#psa-cf-mkt-pop .psa-cf-mkt-msg{font-size:12.5px;color:#59636e;padding:6px 0 8px}
#psa-cf-mkt-pop .psa-cf-mkt-foot{display:flex;gap:6px;flex-wrap:wrap;padding-top:8px;border-top:1px solid #eef1f4}
#psa-cf-mkt-pop .psa-cf-mkt-link{display:inline-flex;align-items:center;gap:4px;font-size:12px;font-weight:600;padding:5px 9px;border-radius:6px;
  border:1px solid #d0d7de;background:#f6f8fa;color:#1f2328;text-decoration:none;cursor:pointer}
#psa-cf-mkt-pop .psa-cf-mkt-link:hover{background:#eaeef2}
#psa-cf-mkt-pop .psa-cf-mkt-link .psa-cf-ext-icon{width:1em;height:1em;flex-shrink:0;opacity:.8}
.psa-cf-badge.psa-cf-match{background:#1a7f37}
.psa-cf-badge.psa-cf-nomatch{background:rgba(90,90,90,.7)}
.psa-cf-badge.psa-cf-norange{background:#0969da}
.psa-cf-badge.psa-cf-none{background:rgba(90,90,90,.7)}
.psa-cf-badge.psa-cf-error{background:#9a6700}
.psa-cf-badge.psa-cf-tap{cursor:pointer}
@media (pointer: coarse), (max-width: 768px){
  .psa-cf-badge{position:static!important;top:auto!important;left:auto!important;margin:6px 0 0!important;max-width:100%!important;width:fit-content!important;z-index:auto}
  .psa-cf-badge.psa-cf-item-below{margin:6px 12px 10px!important}
  .m-item-3-col__column--image:has(> .psa-cf-badge),.m-item-3-col__column--imageResize:has(> .psa-cf-badge){height:auto!important}
}
.psa-cf-card-match{outline:var(--psa-cf-border, 0px) solid #1a7f37!important;outline-offset:calc(-1 * var(--psa-cf-border, 0px));border-radius:10px}
.psa-cf-card-nomatch{opacity:.28;filter:grayscale(65%);transition:opacity .15s ease,filter .15s ease}
@media (hover: hover) and (pointer: fine){.psa-cf-card-nomatch:hover{opacity:.75;filter:grayscale(15%)}}
.psa-cf-card-nomatch.psa-cf-reveal{opacity:.75;filter:grayscale(15%)}
.psa-cf-card-norange{outline:var(--psa-cf-border, 0px) solid #0969da!important;outline-offset:calc(-1 * var(--psa-cf-border, 0px));border-radius:10px}
#psa-cf-fab{position:fixed;right:12px;bottom:calc(12px + env(safe-area-inset-bottom, 0px));z-index:2147483646;border:0;border-radius:20px;padding:9px 14px;
  font:700 14px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:#fff;background:#1f2328;
  box-shadow:0 2px 8px rgba(0,0,0,.35);cursor:pointer}
#psa-cf-panel{position:fixed;right:12px;bottom:calc(58px + env(safe-area-inset-bottom, 0px));z-index:2147483647;width:min(340px,calc(100vw - 24px));box-sizing:border-box;
  background:#fff;color:#1f2328;border-radius:12px;box-shadow:0 6px 24px rgba(0,0,0,.3);padding:14px 16px;
  font:14px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif}
#psa-cf-panel[hidden]{display:none}
#psa-cf-panel h2{font-size:16px;margin:0 0 10px}
#psa-cf-panel label{display:block;margin:8px 0 2px;font-weight:600}
#psa-cf-panel .psa-cf-row{display:flex;gap:8px}
#psa-cf-panel .psa-cf-row[hidden]{display:none}
#psa-cf-panel .psa-cf-row > div{flex:1}
#psa-cf-panel input[type=text]{width:100%;box-sizing:border-box;font-size:16px;padding:6px 8px;border:1px solid #d0d7de;border-radius:6px}
#psa-cf-panel input[type=range]{width:100%;margin:4px 0 0;cursor:pointer}
#psa-cf-panel .psa-cf-scale-head{display:flex;justify-content:space-between;align-items:baseline}
#psa-cf-panel .psa-cf-scale-val{font-size:13px;color:#59636e;font-weight:400}
#psa-cf-panel .psa-cf-check{display:flex;gap:8px;align-items:center;font-weight:600;margin-top:10px;cursor:pointer}
#psa-cf-panel .psa-cf-pills{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0 4px}
#psa-cf-panel .psa-cf-pill{font-size:13px;font-weight:600;padding:5px 12px;border-radius:999px;border:1px solid #d0d7de;background:#f6f8fa;color:#59636e;cursor:pointer}
#psa-cf-panel .psa-cf-pill[aria-pressed="true"]{background:#1f2328;color:#fff;border-color:#1f2328}
#psa-cf-panel .psa-cf-warn{color:#9a6700;font-size:12px;margin-top:4px}
#psa-cf-panel .psa-cf-notice{margin-top:8px;font-size:13px;color:#9a6700}
#psa-cf-panel .psa-cf-buttons{display:flex;gap:8px;margin-top:12px}
#psa-cf-panel button{font-size:14px;padding:6px 10px;border-radius:6px;border:1px solid #d0d7de;background:#f6f8fa;cursor:pointer}
`;

export function injectCss() {
  if (document.getElementById('psa-cf-style')) return;
  const style = document.createElement('style');
  style.id = 'psa-cf-style';
  style.textContent = CSS;
  (document.head || document.documentElement).appendChild(style);
}
