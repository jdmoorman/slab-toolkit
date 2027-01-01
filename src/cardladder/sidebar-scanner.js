/**
 * Card Ladder Sidebar "Scan Slabs" navigation entry & in-page Workspace host controller.
 *
 * Injects a native-styled `<button class="nav-item">` into `#app > nav` (working on both
 * desktop sidebar and mobile slide-in drawer), renders the centered Shadow DOM scanner
 * workspace inside `<section id="content">` while keeping `<nav>` and `<header>` live,
 * and preserves scanned items across route switches and reloads.
 */
import { el } from '../ui/dom.js';
import { createScannerWorkspace, loadCachedScannerItems, makeScanBarcodeIcon } from '../scanner/overlay.js';
import {
  automateCardLadderCertCsvUpload,
  findCollectionAddButton,
  isCollectionPath,
  waitForElement,
} from './collection-scanner.js';

export const SIDEBAR_SCAN_BTN_ID = 'psa-cf-cl-nav-scan-btn';
export const SIDEBAR_SCAN_STYLE_ID = 'psa-cf-cl-nav-scan-style';

const SIDEBAR_NAV_CSS = `
#${SIDEBAR_SCAN_BTN_ID}{width:100%;display:flex;align-items:center;justify-content:space-between;
  padding:10px;color:var(--theme-color,inherit);text-decoration:none!important;border-radius:7px;
  margin-bottom:5px;background-color:transparent;border:none;text-align:left;cursor:pointer;
  line-height:24px;font-family:inherit;font-size:16px;box-sizing:border-box}
#${SIDEBAR_SCAN_BTN_ID}:hover{background-color:var(--theme-highlight,rgba(128,128,128,.08))}
#${SIDEBAR_SCAN_BTN_ID}.psa-cf-cl-nav-active{background-color:var(--theme-active,rgba(52,190,139,.14))}
#${SIDEBAR_SCAN_BTN_ID} .psa-cf-cl-nav-icon{width:24px;height:24px;margin-right:15px;color:#34be8b;flex-shrink:0;display:block}
#${SIDEBAR_SCAN_BTN_ID} .text-wrapper{flex:1;min-width:0}
#${SIDEBAR_SCAN_BTN_ID} .text{font-weight:700;font-size:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#${SIDEBAR_SCAN_BTN_ID} .psa-cf-cl-nav-count{font-size:11px;font-weight:700;padding:1px 6px;border-radius:999px;
  background:rgba(52,190,139,.18);color:#34be8b;line-height:1.4}
#${SIDEBAR_SCAN_BTN_ID} .psa-cf-cl-nav-count[hidden]{display:none}
@media (min-width:900px){
  #${SIDEBAR_SCAN_BTN_ID}.collapsed{justify-content:center}
  #${SIDEBAR_SCAN_BTN_ID}.collapsed .psa-cf-cl-nav-icon{margin-right:0}
  #${SIDEBAR_SCAN_BTN_ID}.collapsed .text-wrapper,
  #${SIDEBAR_SCAN_BTN_ID}.collapsed .slot-wrapper{display:none}
}
`;

export function injectSidebarScanCss(doc = document) {
  if (!doc || doc.getElementById(SIDEBAR_SCAN_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = SIDEBAR_SCAN_STYLE_ID;
  style.textContent = SIDEBAR_NAV_CSS;
  (doc.head || doc.documentElement).appendChild(style);
}

export function findSidebarNav(doc = document) {
  if (!doc || typeof doc.querySelector !== 'function') return null;
  return doc.querySelector('#app > nav, nav');
}

export function findCollectionNavLink(doc = document) {
  if (!doc || typeof doc.querySelector !== 'function') return null;
  return doc.querySelector('#app > nav a.nav-item[href*="/collection"], nav a.nav-item[href*="/collection"]');
}

export function findContentContainer(doc = document) {
  if (!doc || typeof doc.getElementById !== 'function') return null;
  return doc.getElementById('content') || (typeof doc.querySelector === 'function' ? doc.querySelector('main section#content, section#content') : null);
}

/** Read Card Ladder's live light/dark theme tokens from `document.body`. */
export function readCardLadderTheme(doc = document) {
  const body = doc && doc.body;
  const isDark = Boolean(body && body.classList && body.classList.contains('dark'));
  const theme = { mode: isDark ? 'dark' : 'light' };
  if (body && typeof getComputedStyle === 'function') {
    try {
      const cs = getComputedStyle(body);
      if (cs && typeof cs.getPropertyValue === 'function') {
        const readVar = (name) => (cs.getPropertyValue(name) || '').trim();
        const bg = readVar('--theme-background');
        const fg = readVar('--theme-color');
        const card = readVar('--theme-card');
        const border = readVar('--theme-border');
        const highlight = readVar('--theme-highlight');
        const active = readVar('--theme-active');
        const inputBg = readVar('--theme-input');
        const inputBorder = readVar('--theme-input-border');
        if (bg) theme.bg = bg;
        if (fg) theme.fg = fg;
        if (card) theme.card = card;
        if (border) theme.border = border;
        if (highlight) theme.highlight = highlight;
        if (active) theme.active = active;
        if (inputBg) theme.inputBg = inputBg;
        if (inputBorder) theme.inputBorder = inputBorder;
      }
    } catch { /* ignore */ }
  }
  return theme;
}

function isSidebarCollapsed(doc, nav) {
  const app = doc && typeof doc.getElementById === 'function' ? doc.getElementById('app') : null;
  if (app && app.classList && app.classList.contains('nav-collapsed')) return true;
  if (nav && typeof nav.querySelector === 'function') {
    const collapsedSibling = nav.querySelector('a.nav-item.collapsed');
    if (collapsedSibling) return true;
  }
  return false;
}

function dismissMobileDrawer(doc, nav) {
  if (!nav || !nav.classList || !nav.classList.contains('open')) return;
  const mask = doc.querySelector('#content > .mask, .mask');
  if (mask && typeof mask.click === 'function') {
    mask.click();
    return;
  }
  const menuBtn = doc.querySelector('header button.menu, header .menu');
  if (menuBtn && typeof menuBtn.click === 'function') {
    menuBtn.click();
  }
}

/**
 * Mount the persistent "Scan Slabs" sidebar entry on `app.cardladder.com`.
 */
export function mountSidebarScanner(opts = {}) {
  const createWorkspace = opts.createWorkspace || createScannerWorkspace;
  const automate = opts.automateUpload || automateCardLadderCertCsvUpload;
  const timeoutMs = opts.timeoutMs || 5000;
  const pollMs = opts.pollMs || 50;

  let navBtn = null;
  let navCountBadge = null;
  let boundNav = null;
  let workspace = null;
  let hiddenPanelView = null;
  let prevPanelDisplay = '';
  let preservedItems = [];
  try {
    if (opts.workspaceOptions && Array.isArray(opts.workspaceOptions.initialItems) && opts.workspaceOptions.initialItems.length > 0) {
      preservedItems = [...opts.workspaceOptions.initialItems];
    } else if (opts.workspaceOptions && typeof opts.workspaceOptions.loadCachedItems === 'function') {
      const loaded = opts.workspaceOptions.loadCachedItems();
      if (Array.isArray(loaded)) preservedItems = loaded;
    } else {
      preservedItems = loadCachedScannerItems();
    }
  } catch {
    preservedItems = [];
  }
  let preservedInvestment = '';
  let preservedNotes = '';
  let tornDown = false;
  let mo = null;

  function updateNavCount() {
    if (!navCountBadge) return;
    const count = workspace ? workspace.getState().items.length : preservedItems.length;
    if (count > 0) {
      navCountBadge.textContent = String(count);
      navCountBadge.hidden = false;
    } else {
      navCountBadge.textContent = '';
      navCountBadge.hidden = true;
    }
  }

  function restorePanelView() {
    if (hiddenPanelView) {
      hiddenPanelView.style.display = prevPanelDisplay;
      hiddenPanelView = null;
      prevPanelDisplay = '';
    }
  }

  function closeWorkspace() {
    if (!workspace) return;
    const cur = workspace;
    workspace = null;
    const snap = cur.getState();
    preservedItems = snap.items;
    preservedInvestment = snap.investment;
    preservedNotes = snap.notes;
    cur.close();
    restorePanelView();
    if (navBtn) navBtn.classList.remove('psa-cf-cl-nav-active');
    updateNavCount();
  }

  async function handleSaveToCollection(payload) {
    const csv = payload && payload.csv;
    if (!csv) return { ok: false, error: 'No Cert CSV data to save.' };

    // Always keep scanned items cached until the user explicitly presses Clear
    const backupItems = workspace ? workspace.getState().items : [...preservedItems];
    const backupInv = payload.investment || '';
    const backupNotes = payload.notes || '';

    closeWorkspace();

    if (!isCollectionPath(location.pathname)) {
      const colLink = findCollectionNavLink(document);
      if (colLink && typeof colLink.click === 'function') {
        colLink.click();
      } else {
        location.assign('/collection');
      }
      const addBtn = await waitForElement(() => findCollectionAddButton(document), timeoutMs, pollMs);
      if (!addBtn) {
        preservedItems = backupItems;
        preservedInvestment = backupInv;
        preservedNotes = backupNotes;
        openWorkspace({ autoStartCamera: false });
        if (workspace) {
          workspace.showNotice('Could not reach Card Ladder Collection page — your scanned list is still safe here.', 'error');
        }
        return { ok: false, error: 'Could not find visible Card Ladder Add Card button on /collection.' };
      }
    }

    try {
      const res = await automate(csv, opts);
      if (res && res.ok === false) {
        preservedItems = backupItems;
        preservedInvestment = backupInv;
        preservedNotes = backupNotes;
        openWorkspace({ autoStartCamera: false });
        if (workspace) {
          workspace.showNotice(res.error || 'Failed to stage Cert CSV in Card Ladder Collection.', 'error');
        }
        return res;
      }
      updateNavCount();
      return res || { ok: true };
    } catch (err) {
      preservedItems = backupItems;
      preservedInvestment = backupInv;
      preservedNotes = backupNotes;
      openWorkspace({ autoStartCamera: false });
      if (workspace) {
        workspace.showNotice((err && err.message) || 'Failed to stage Cert CSV in Card Ladder Collection.', 'error');
      }
      throw err;
    }
  }

  function openWorkspace(extraOpts = {}) {
    if (tornDown) return null;
    const nav = findSidebarNav(document);
    dismissMobileDrawer(document, nav);

    if (workspace) {
      if (extraOpts.autoStartCamera !== false && !workspace.getState().cameraActive) {
        workspace.resumeScanning();
      }
      return workspace;
    }

    const content = findContentContainer(document);
    if (!content) return null;

    const panelView = content.querySelector('.panel-view');
    if (panelView) {
      hiddenPanelView = panelView;
      prevPanelDisplay = panelView.style.display || '';
      panelView.style.display = 'none';
    }

    workspace = createWorkspace({
      ...opts.workspaceOptions,
      mountContainer: content,
      theme: readCardLadderTheme(document),
      initialItems: preservedItems,
      initialInvestment: preservedInvestment,
      initialNotes: preservedNotes,
      autoStartCamera: extraOpts.autoStartCamera !== undefined ? extraOpts.autoStartCamera : true,
      onItemsChange: (items) => {
        preservedItems = items;
        updateNavCount();
      },
      onSaveToCollection: handleSaveToCollection,
      onClose: (snap) => {
        if (snap) {
          preservedItems = snap.items || preservedItems;
          preservedInvestment = snap.investment ?? preservedInvestment;
          preservedNotes = snap.notes ?? preservedNotes;
        }
        workspace = null;
        restorePanelView();
        if (navBtn) navBtn.classList.remove('psa-cf-cl-nav-active');
        updateNavCount();
      },
    });

    if (navBtn) navBtn.classList.add('psa-cf-cl-nav-active');
    updateNavCount();
    return workspace;
  }

  function onNavCaptureClick(ev) {
    if (!workspace || !ev || !ev.target) return;
    const target = ev.target;
    const clickedNavItem = typeof target.closest === 'function' ? target.closest('a.nav-item') : null;
    if (clickedNavItem && clickedNavItem.id !== SIDEBAR_SCAN_BTN_ID) {
      closeWorkspace();
    }
  }

  function syncNavBinding(nav) {
    if (boundNav === nav) return;
    if (boundNav) {
      boundNav.removeEventListener('click', onNavCaptureClick, true);
      boundNav = null;
    }
    if (nav) {
      nav.addEventListener('click', onNavCaptureClick, true);
      boundNav = nav;
    }
  }

  function sync() {
    if (tornDown) return;
    const nav = findSidebarNav(document);
    syncNavBinding(nav);

    if (workspace) {
      workspace.setTheme(readCardLadderTheme(document));
    }

    if (!nav) {
      if (navBtn && !navBtn.isConnected) {
        navBtn = null;
        navCountBadge = null;
      }
      return;
    }

    const collapsed = isSidebarCollapsed(document, nav);
    if (navBtn && navBtn.isConnected && navBtn.parentNode === nav) {
      navBtn.classList.toggle('collapsed', collapsed);
      navBtn.title = collapsed ? 'Scan Slabs' : '';
      return;
    }

    const existing = document.getElementById(SIDEBAR_SCAN_BTN_ID);
    if (existing && existing !== navBtn) existing.remove();

    injectSidebarScanCss(document);
    const icon = makeScanBarcodeIcon(22);
    icon.setAttribute('class', 'icon psa-cf-cl-nav-icon');
    navCountBadge = el('span', { className: 'psa-cf-cl-nav-count', hidden: true });
    navBtn = el(
      'button',
      {
        id: SIDEBAR_SCAN_BTN_ID,
        type: 'button',
        className: `nav-item psa-cf-cl-nav-item${collapsed ? ' collapsed' : ''}${workspace ? ' psa-cf-cl-nav-active' : ''}`,
        title: collapsed ? 'Scan Slabs' : '',
        'aria-label': 'Scan Slabs',
      },
      icon,
      el('div', { className: 'text-wrapper' }, el('div', { className: 'text secondary-font' }, 'Scan Slabs')),
      el('span', { className: 'slot-wrapper' }, navCountBadge),
    );
    navBtn.addEventListener('click', () => openWorkspace());

    const colLink = findCollectionNavLink(document);
    if (colLink && colLink.parentNode === nav) {
      if (colLink.nextSibling) nav.insertBefore(navBtn, colLink.nextSibling);
      else nav.appendChild(navBtn);
    } else {
      const collapseBtn = nav.querySelector('button.collapse-toggle');
      if (collapseBtn && collapseBtn.parentNode === nav) {
        nav.insertBefore(navBtn, collapseBtn);
      } else {
        nav.appendChild(navBtn);
      }
    }
    updateNavCount();
  }

  const onPopState = () => {
    if (workspace) closeWorkspace();
    sync();
  };
  const onPageShow = () => sync();
  const onPageHide = (ev) => {
    if (!ev || !ev.persisted) teardown();
  };

  function teardown() {
    if (tornDown) return;
    tornDown = true;
    closeWorkspace();
    syncNavBinding(null);
    if (navBtn && navBtn.parentNode) navBtn.remove();
    navBtn = null;
    navCountBadge = null;
    if (mo) { mo.disconnect(); mo = null; }
    window.removeEventListener('popstate', onPopState);
    window.removeEventListener('pageshow', onPageShow);
    window.removeEventListener('pagehide', onPageHide);
  }

  const observeRoot = document.body || document.documentElement;
  if (typeof MutationObserver === 'function' && observeRoot) {
    mo = new MutationObserver(() => sync());
    mo.observe(observeRoot, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
    });
  }
  window.addEventListener('popstate', onPopState);
  window.addEventListener('pageshow', onPageShow);
  window.addEventListener('pagehide', onPageHide);
  sync();

  return {
    sync,
    openWorkspace,
    closeWorkspace,
    teardown,
    getWorkspace: () => workspace,
    getPreservedItems: () => [...preservedItems],
  };
}
