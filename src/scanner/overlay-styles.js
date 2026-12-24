/**
 * Isolated Shadow DOM stylesheet for the Card Ladder in-page Sidebar Scanner Workspace.
 * Adapts cleanly to Card Ladder's live light/dark theme via `--ws-*` CSS custom properties.
 */
export const SCANNER_WORKSPACE_CSS = `
:host {
  all: initial;
  display: block;
  width: 100%;
  flex: 1 1 auto;
  font-family: Lato, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
  color: var(--ws-fg, #f0f6fc);
  background: var(--ws-bg, #13151b);
  -webkit-font-smoothing: antialiased;
  --ws-bg: #13151b;
  --ws-fg: #f0f6fc;
  --ws-muted: #9ca3af;
  --ws-card: #1b1f29;
  --ws-surface: rgba(255, 255, 255, 0.05);
  --ws-surface-hover: rgba(255, 255, 255, 0.09);
  --ws-border: rgba(255, 255, 255, 0.11);
  --ws-active: rgba(52, 190, 139, 0.14);
  --ws-input-bg: rgba(255, 255, 255, 0.06);
  --ws-input-border: rgba(255, 255, 255, 0.16);
  --ws-accent: #34be8b;
  --ws-accent-hover: #3fd09a;
  --ws-accent-fg: #062117;
  --ws-warn-bg: rgba(245, 158, 11, 0.15);
  --ws-warn-border: rgba(245, 158, 11, 0.4);
  --ws-warn-fg: #fbbf24;
  --ws-err-bg: rgba(239, 68, 68, 0.15);
  --ws-err-border: rgba(239, 68, 68, 0.42);
  --ws-err-fg: #f87171;
}
:host([data-theme="light"]) {
  --ws-bg: #ffffff;
  --ws-fg: #09090b;
  --ws-muted: #64748b;
  --ws-card: #ffffff;
  --ws-surface: #f4f5f7;
  --ws-surface-hover: #e7e7ea;
  --ws-border: #e2e4e9;
  --ws-active: #e5fdf4;
  --ws-input-bg: #ffffff;
  --ws-input-border: #c2c2c7;
  --ws-warn-bg: rgba(245, 158, 11, 0.12);
  --ws-warn-border: rgba(217, 119, 6, 0.35);
  --ws-warn-fg: #b45309;
  --ws-err-bg: rgba(239, 68, 68, 0.1);
  --ws-err-border: rgba(220, 38, 38, 0.35);
  --ws-err-fg: #b91c1c;
}
*, *::before, *::after {
  box-sizing: border-box;
}
[hidden] {
  display: none !important;
}
.ws-root {
  width: 100%;
  max-width: 820px;
  margin: 0 auto;
  padding: 28px 24px 48px;
  display: flex;
  flex-direction: column;
  gap: 18px;
  color: var(--ws-fg);
}
.ws-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.ws-title-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.ws-title-wrap svg {
  width: 22px;
  height: 22px;
  color: var(--ws-accent);
  flex-shrink: 0;
}
.ws-title {
  margin: 0;
  font-size: 24px;
  font-weight: 800;
  letter-spacing: -0.01em;
  line-height: 1.2;
}
.ws-status-pill {
  font-size: 11.5px;
  font-weight: 700;
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--ws-active);
  color: var(--ws-accent);
  border: 1px solid rgba(52, 190, 139, 0.35);
  white-space: nowrap;
}
.ws-status-pill[data-state="paused"] {
  background: var(--ws-surface);
  color: var(--ws-muted);
  border-color: var(--ws-border);
}
.ws-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ws-scanner-card {
  width: 100%;
  max-width: 760px;
  margin: 0 auto;
  background: var(--ws-card);
  border: 1px solid var(--ws-border);
  border-radius: 14px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.ws-scanner-card[hidden] {
  display: none;
}
.ws-stage {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 10;
  max-height: 360px;
  min-height: 200px;
  background: #07090e;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}
.ws-video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.ws-video[hidden] {
  display: none;
}
.ws-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.ws-box-hit {
  fill: rgba(46, 204, 113, 0.14);
  stroke: #2ecc71;
  stroke-width: 3;
}
.ws-box-unread {
  fill: rgba(245, 158, 11, 0.1);
  stroke: #f59e0b;
  stroke-width: 2.5;
  stroke-dasharray: 8 5;
}
.ws-box-tag {
  font-size: 13px;
  font-weight: 700;
  fill: #ffffff;
  paint-order: stroke;
  stroke: rgba(0, 0, 0, 0.85);
  stroke-width: 4px;
  stroke-linejoin: round;
}
.ws-reticle-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
}
.ws-reticle-layer[hidden] {
  display: none;
}
.ws-reticle-box {
  position: absolute;
  border: 1.5px solid rgba(255, 255, 255, 0.38);
  border-radius: 10px;
  box-shadow: 0 0 0 9999px rgba(5, 7, 10, 0.32);
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
}
.ws-reticle-box[data-pulse="hit"] {
  border-color: #2ecc71;
  box-shadow: 0 0 0 9999px rgba(5, 7, 10, 0.32), inset 0 0 0 2px rgba(46, 204, 113, 0.45), 0 0 18px rgba(46, 204, 113, 0.45);
}
.ws-reticle-corner {
  position: absolute;
  width: 18px;
  height: 18px;
  border-color: rgba(255, 255, 255, 0.9);
  border-style: solid;
  border-width: 0;
  transition: border-color 0.16s ease;
}
.ws-reticle-box[data-pulse="hit"] .ws-reticle-corner {
  border-color: #2ecc71;
}
.ws-reticle-corner[data-pos="tl"] { top: -2px; left: -2px; border-top-width: 3px; border-left-width: 3px; border-top-left-radius: 10px; }
.ws-reticle-corner[data-pos="tr"] { top: -2px; right: -2px; border-top-width: 3px; border-right-width: 3px; border-top-right-radius: 10px; }
.ws-reticle-corner[data-pos="bl"] { bottom: -2px; left: -2px; border-bottom-width: 3px; border-left-width: 3px; border-bottom-left-radius: 10px; }
.ws-reticle-corner[data-pos="br"] { bottom: -2px; right: -2px; border-bottom-width: 3px; border-right-width: 3px; border-bottom-right-radius: 10px; }
.ws-reticle-label {
  position: absolute;
  left: 50%;
  bottom: -24px;
  transform: translateX(-50%);
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(11, 14, 20, 0.72);
  color: rgba(240, 246, 252, 0.9);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  white-space: nowrap;
}
.ws-hint {
  position: absolute;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  max-width: calc(100% - 28px);
  padding: 5px 12px;
  border-radius: 999px;
  background: rgba(11, 14, 20, 0.82);
  border: 1px solid rgba(255, 255, 255, 0.18);
  color: #e6edf3;
  font-size: 12px;
  font-weight: 600;
  text-align: center;
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  pointer-events: none;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ws-hint[data-tone="warn"] {
  border-color: rgba(245, 158, 11, 0.6);
  color: #fcd34d;
}
.ws-hint[data-tone="ok"] {
  border-color: rgba(52, 190, 139, 0.65);
  color: #6ee7b7;
}
.ws-fallback {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 24px;
  text-align: center;
  color: #9da7b3;
  max-width: 360px;
}
.ws-fallback[hidden] {
  display: none;
}
.ws-fallback svg {
  width: 36px;
  height: 36px;
  color: #6e7681;
}
.ws-fallback-title {
  font-size: 14px;
  font-weight: 700;
  color: #e6edf3;
}
.ws-fallback-sub {
  font-size: 12.5px;
  line-height: 1.45;
}
.ws-progress {
  position: absolute;
  left: 14px;
  right: 14px;
  bottom: 12px;
  padding: 8px 10px;
  border-radius: 10px;
  background: rgba(11, 14, 20, 0.88);
  border: 1px solid rgba(255, 255, 255, 0.14);
}
.ws-progress[hidden] {
  display: none;
}
.ws-progress-label {
  font-size: 12px;
  font-weight: 600;
  color: #e6edf3;
  margin-bottom: 5px;
}
.ws-progress-track {
  height: 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  overflow: hidden;
}
.ws-progress-fill {
  height: 100%;
  width: 0%;
  border-radius: 999px;
  background: var(--ws-accent);
  transition: width 0.12s ease;
}
.ws-controls {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 11px 14px;
  border-top: 1px solid var(--ws-border);
  background: var(--ws-card);
  flex-wrap: wrap;
}
.ws-file-input {
  display: none;
}
.ws-notice {
  padding: 9px 14px;
  border-radius: 10px;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
  background: var(--ws-warn-bg);
  border: 1px solid var(--ws-warn-border);
  color: var(--ws-warn-fg);
}
.ws-notice[data-tone="error"] {
  background: var(--ws-err-bg);
  border-color: var(--ws-err-border);
  color: var(--ws-err-fg);
}
.ws-notice[data-tone="ok"] {
  background: var(--ws-active);
  border-color: rgba(52, 190, 139, 0.45);
  color: var(--ws-accent);
}
.ws-notice[hidden] {
  display: none;
}
.ws-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px 13px;
  border-radius: 9px;
  border: 1px solid var(--ws-border);
  background: var(--ws-surface);
  color: var(--ws-fg);
  font: 600 13px/1.2 inherit;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease;
  white-space: nowrap;
}
.ws-btn:hover:not(:disabled) {
  background: var(--ws-surface-hover);
}
.ws-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.ws-btn svg {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
}
.ws-btn-primary {
  background: var(--ws-accent);
  border-color: var(--ws-accent);
  color: var(--ws-accent-fg);
  font-weight: 700;
}
.ws-btn-primary:hover:not(:disabled) {
  background: var(--ws-accent-hover);
  border-color: var(--ws-accent-hover);
}
.ws-btn-stop {
  background: rgba(239, 68, 68, 0.14);
  border-color: rgba(239, 68, 68, 0.4);
  color: var(--ws-err-fg);
}
.ws-btn-stop:hover:not(:disabled) {
  background: rgba(239, 68, 68, 0.24);
}
.ws-btn-ghost {
  background: transparent;
  border-color: transparent;
  color: var(--ws-muted);
  padding: 8px 10px;
}
.ws-btn-ghost:hover:not(:disabled) {
  color: var(--ws-fg);
  background: var(--ws-surface);
}
.ws-summary-card {
  background: var(--ws-card);
  border: 1px solid var(--ws-border);
  border-radius: 14px;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.ws-summary-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.ws-metrics {
  display: flex;
  align-items: baseline;
  gap: 14px;
  flex-wrap: wrap;
}
.ws-count {
  font-size: 14px;
  font-weight: 700;
  color: var(--ws-fg);
}
.ws-total {
  font-size: 14px;
  font-weight: 700;
  color: var(--ws-accent);
  font-variant-numeric: tabular-nums;
}
.ws-skipped {
  font-size: 12px;
  font-weight: 600;
  color: var(--ws-warn-fg);
}
.ws-skipped[hidden] {
  display: none;
}
.ws-action-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ws-defaults {
  display: grid;
  grid-template-columns: minmax(110px, 150px) minmax(0, 1fr);
  gap: 8px;
  align-items: center;
}
.ws-input {
  width: 100%;
  min-width: 0;
  padding: 8px 11px;
  border-radius: 8px;
  border: 1px solid var(--ws-input-border);
  background: var(--ws-input-bg);
  color: var(--ws-fg);
  font: 500 13px/1.2 inherit;
}
.ws-input::placeholder {
  color: var(--ws-muted);
}
.ws-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ws-empty {
  padding: 36px 20px;
  border-radius: 14px;
  border: 1px dashed var(--ws-border);
  text-align: center;
  color: var(--ws-muted);
  font-size: 13.5px;
  line-height: 1.5;
}
.ws-row {
  background: var(--ws-card);
  border: 1px solid var(--ws-border);
  border-radius: 12px;
  overflow: hidden;
  transition: border-color 0.12s ease;
}
.ws-row[data-expanded="true"] {
  border-color: rgba(52, 190, 139, 0.5);
}
.ws-row[data-unsupported="true"] {
  border-color: var(--ws-warn-border);
}
.ws-row-head {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr) auto;
  gap: 12px;
  align-items: center;
  padding: 12px 14px;
  cursor: pointer;
}
.ws-row-head:hover {
  background: var(--ws-surface);
}
.ws-thumb-wrap {
  width: 44px;
  height: 60px;
  border-radius: 6px;
  overflow: hidden;
  background: var(--ws-surface);
  border: 1px solid var(--ws-border);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.ws-thumb {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.ws-thumb-ph {
  color: var(--ws-muted);
  display: flex;
  align-items: center;
  justify-content: center;
}
.ws-thumb-ph svg {
  width: 18px;
  height: 18px;
}
.ws-row-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.ws-row-title {
  font-size: 14px;
  font-weight: 700;
  color: var(--ws-fg);
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.ws-row-title[data-loading="true"] {
  color: var(--ws-muted);
  font-weight: 600;
}
.ws-row-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--ws-muted);
}
.ws-grader {
  font-size: 10.5px;
  font-weight: 800;
  padding: 2px 6px;
  border-radius: 4px;
  background: #1f6feb;
  color: #fff;
  letter-spacing: 0.02em;
}
.ws-grader[data-grader="PSA"] { background: #cf222e; }
.ws-grader[data-grader="CGC"] { background: #1f6feb; }
.ws-grader[data-grader="BGS"] { background: #9a6700; }
.ws-grader[data-grader="SGC"] { background: #24292f; border: 1px solid rgba(255,255,255,0.28); }
.ws-grader[data-grader="TAG"] { background: #6e7681; }
.ws-grader[data-grader="ACE"] { background: #6e7681; }
.ws-grade-pill {
  font-size: 11px;
  font-weight: 800;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--ws-active);
  color: var(--ws-accent);
  border: 1px solid rgba(52, 190, 139, 0.35);
}
.ws-cert {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  color: var(--ws-muted);
}
.ws-tag-note {
  font-size: 11px;
  font-weight: 600;
  color: var(--ws-warn-fg);
}
.ws-chips-row {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}
.ws-grade-chip {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--ws-surface);
  border: 1px solid var(--ws-border);
  color: var(--ws-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ws-grade-chip[data-active="true"] {
  background: var(--ws-active);
  border-color: rgba(52, 190, 139, 0.45);
  color: var(--ws-accent);
  font-weight: 700;
}
.ws-row-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.ws-val-col {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
  min-width: 72px;
}
.ws-val-main {
  font-size: 15px;
  font-weight: 800;
  color: var(--ws-accent);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ws-val-main[data-empty="true"] {
  color: var(--ws-muted);
  font-weight: 600;
}
.ws-val-sub {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--ws-muted);
  white-space: nowrap;
}
.ws-icon-link, .ws-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ws-muted);
  cursor: pointer;
  text-decoration: none;
  flex-shrink: 0;
}
.ws-icon-link:hover, .ws-icon-btn:hover {
  background: var(--ws-surface-hover);
  color: var(--ws-fg);
}
.ws-icon-link svg, .ws-icon-btn svg {
  width: 15px;
  height: 15px;
}
.ws-chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--ws-muted);
  transition: transform 0.15s ease;
}
.ws-row[data-expanded="true"] .ws-chevron {
  transform: rotate(180deg);
}
.ws-row-body {
  border-top: 1px solid var(--ws-border);
  padding: 12px 14px 14px;
  background: var(--ws-surface);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ws-row-body[hidden] {
  display: none;
}
.ws-pop-stats {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--ws-muted);
  font-variant-numeric: tabular-nums;
}
.ws-pop-stats strong {
  color: var(--ws-fg);
}
.ws-pop-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}
.ws-pop-table th {
  text-align: left;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--ws-muted);
  padding: 6px 8px;
  border-bottom: 1px solid var(--ws-border);
}
.ws-pop-table th:not(:first-child),
.ws-pop-table td:not(:first-child) {
  text-align: right;
}
.ws-pop-table td {
  padding: 6px 8px;
  border-bottom: 1px solid var(--ws-border);
  color: var(--ws-fg);
}
.ws-pop-table tr:last-child td {
  border-bottom: 0;
}
.ws-pop-table tr[data-scanned="true"] td {
  background: var(--ws-active);
  font-weight: 700;
  color: var(--ws-accent);
}
.ws-body-links {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 12px;
}
.ws-text-link {
  color: var(--ws-accent);
  text-decoration: none;
  font-weight: 700;
}
.ws-text-link:hover {
  text-decoration: underline;
}
@media (max-width: 640px) {
  .ws-root {
    padding: 16px 14px 36px;
    gap: 14px;
  }
  .ws-title {
    font-size: 20px;
  }
  .ws-stage {
    max-height: 270px;
  }
  .ws-defaults {
    grid-template-columns: 1fr;
  }
  .ws-row-head {
    grid-template-columns: 40px minmax(0, 1fr) auto;
    gap: 10px;
    padding: 10px 12px;
  }
  .ws-thumb-wrap {
    width: 40px;
    height: 54px;
  }
  .ws-val-col {
    min-width: 58px;
  }
  .ws-val-main {
    font-size: 14px;
  }
}
`;
