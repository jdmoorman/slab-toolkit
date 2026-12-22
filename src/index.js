import { warn } from './config.js';
import { ITEM_RE } from './ebay/dom.js';
import { runItemPage } from './ebay/item-page.js';
import { runSearchOrWatchlistPage } from './ebay/scanner.js';
import { runPsaCertPage } from './psa/cert-page.js';
import { runCardLadderPage } from './cardladder/page.js';

async function main() {
  if (/^app\.cardladder\.com$/i.test(location.hostname)) {
    runCardLadderPage();
    return;
  }
  if (/(?:^|\.)psacard\.com$/i.test(location.hostname)) {
    await runPsaCertPage();
    return;
  }
  if (/^\/itm\//.test(location.pathname)) {
    const m = location.pathname.match(ITEM_RE);
    await runItemPage(m ? m[1] : null);
    return;
  }
  await runSearchOrWatchlistPage();
}

main().catch((e) => warn('failed to start', e));
