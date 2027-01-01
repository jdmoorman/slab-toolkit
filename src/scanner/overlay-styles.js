/**
 * Isolated Shadow DOM stylesheet for the Card Ladder in-page Sidebar Scanner Workspace.
 * Adapts cleanly to Card Ladder's live light/dark theme via `--ws-*` CSS custom properties.
 */
export const SCANNER_WORKSPACE_CSS = `
:host {
  all: initial;
  display: block;
  width: 100%;
  min-width: 0;
  flex: 1 0 100%;
  box-sizing: border-box;
  font-family: Lato, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
  color: var(--ws-fg, #ffffff);
  background: var(--ws-bg, #09090b);
  -webkit-font-smoothing: antialiased;
  --ws-bg: #09090b;
  --ws-fg: #ffffff;
  --ws-muted: #9e9ea5;
  --ws-card: #1c1c20;
  --ws-surface: rgba(255, 255, 255, 0.04);
  --ws-surface-hover: rgba(54, 54, 64, 0.7);
  --ws-highlight: rgba(54, 54, 64, 0.4);
  --ws-border: rgba(54, 54, 64, 0.45);
  --ws-active: rgba(54, 54, 64, 0.6);
  --ws-input-bg: #09090b;
  --ws-input-border: #363640;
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
  --ws-highlight: rgba(9, 9, 11, 0.05);
  --ws-border: #e7e7ea;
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
  min-width: 0;
  max-width: 1080px;
  margin: 0 auto;
  padding: 28px 24px 48px;
  display: flex;
  flex-direction: column;
  gap: 18px;
  color: var(--ws-fg);
  box-sizing: border-box;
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
  min-width: 0;
  max-width: 760px;
  margin: 0 auto;
  background: #07090e;
  border: 1px solid var(--ws-border);
  border-radius: 14px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  align-items: center;
  flex-shrink: 0;
  box-sizing: border-box;
}
.ws-scanner-card[hidden] {
  display: none;
}
.ws-stage {
  position: relative;
  width: 100%;
  min-width: 0;
  max-width: 520px;
  flex-shrink: 0;
  aspect-ratio: var(--ws-aspect, 4 / 3);
  min-height: 200px;
  background: #07090e;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  touch-action: pan-y;
}
.ws-stage[data-orientation="portrait"] {
  max-width: 420px;
}
.ws-stage[data-fallback="1"] {
  max-width: 100%;
}
.ws-video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
  z-index: 0;
}
.ws-video[hidden] {
  display: none;
}
.ws-stage::after {
  content: '';
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 3;
  border-radius: inherit;
  box-shadow: inset 0 0 0 3px #2ecc71, inset 0 0 28px rgba(46, 204, 113, 0.38);
  opacity: 0;
  transition: opacity 450ms ease-out;
}
.ws-stage.ws-hit::after,
.ws-stage[data-hit="1"]::after {
  opacity: 1;
  transition: opacity 100ms ease-out;
}
.ws-reticle-layer {
  position: absolute;
  inset: 0;
  z-index: 1;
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
  transition: border-color 450ms ease-out, box-shadow 450ms ease-out;
}
.ws-stage.ws-hit .ws-reticle-box,
.ws-stage[data-hit="1"] .ws-reticle-box,
.ws-reticle-box[data-hit="1"] {
  border-color: #2ecc71;
  box-shadow: 0 0 0 9999px rgba(5, 7, 10, 0.32), inset 0 0 0 2px rgba(46, 204, 113, 0.45), 0 0 18px rgba(46, 204, 113, 0.45);
  transition: border-color 100ms ease-out, box-shadow 100ms ease-out;
}
.ws-reticle-corner {
  position: absolute;
  width: 18px;
  height: 18px;
  border-color: rgba(255, 255, 255, 0.9);
  border-style: solid;
  border-width: 0;
  transition: border-color 450ms ease-out;
}
.ws-stage.ws-hit .ws-reticle-corner,
.ws-stage[data-hit="1"] .ws-reticle-corner,
.ws-reticle-box[data-hit="1"] .ws-reticle-corner {
  border-color: #2ecc71;
  transition: border-color 100ms ease-out;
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
  z-index: 2;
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
.ws-zoom-pill {
  position: absolute;
  right: 12px;
  bottom: 12px;
  z-index: 4;
  padding: 5px 11px;
  border-radius: 999px;
  background: rgba(11, 14, 20, 0.82);
  border: 1px solid rgba(255, 255, 255, 0.22);
  color: #f0f6fc;
  font: 700 12px/1.2 inherit;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.01em;
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease, transform 0.12s ease;
}
.ws-zoom-pill:hover {
  background: rgba(20, 25, 34, 0.92);
  border-color: rgba(255, 255, 255, 0.38);
}
.ws-zoom-pill[data-pinching="1"] {
  border-color: var(--ws-accent);
  color: var(--ws-accent);
  transform: scale(1.06);
}
.ws-fallback {
  position: relative;
  z-index: 1;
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
.ws-btn-clear {
  background: #dc2626;
  border-color: #ef4444;
  color: #ffffff;
  font-weight: 700;
}
.ws-btn-clear:hover:not(:disabled),
.ws-btn-clear:active:not(:disabled) {
  background: #b91c1c;
  border-color: #dc2626;
}
.ws-btn-torch[data-active="1"] {
  background: rgba(245, 158, 11, 0.18);
  border-color: rgba(245, 158, 11, 0.55);
  color: var(--ws-warn-fg);
}
.ws-btn-torch[data-active="1"]:hover:not(:disabled) {
  background: rgba(245, 158, 11, 0.28);
}
.ws-btn-settings {
  padding: 8px 10px;
}
.ws-btn-settings[data-active="true"] {
  background: var(--ws-active);
  border-color: var(--ws-accent);
  color: var(--ws-accent);
}
.ws-settings-panel {
  background: var(--ws-card);
  border: 1px solid var(--ws-border);
  border-radius: 12px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ws-settings-panel[hidden] {
  display: none;
}
.ws-settings-title {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ws-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.ws-settings-grades {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.ws-settings-grade-btn {
  --grade-color: var(--ws-fg);
  appearance: none;
  min-width: 34px;
  padding: 5px 9px;
  border-radius: 7px;
  border: 1px solid var(--ws-input-border);
  background: var(--ws-surface);
  color: var(--ws-muted);
  font: 700 12.5px/1.2 inherit;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
}
.ws-settings-grade-btn[data-grade-tier="10"] { --grade-color: #9B59B6; }
.ws-settings-grade-btn[data-grade-tier="9"] { --grade-color: #3398DB; }
.ws-settings-grade-btn[data-grade-tier="8"] { --grade-color: #33D5DB; }
.ws-settings-grade-btn[data-grade-tier="7"] { --grade-color: #34BE8B; }
.ws-settings-grade-btn[data-grade-tier="6"] { --grade-color: #6CCB73; }
.ws-settings-grade-btn[data-grade-tier="5"] { --grade-color: #89BE34; }
.ws-settings-grade-btn[data-grade-tier="4"] { --grade-color: #E8BB24; }
.ws-settings-grade-btn[data-grade-tier="3"] { --grade-color: #FF9957; }
.ws-settings-grade-btn[data-grade-tier="2"] { --grade-color: #EB4A4A; }
.ws-settings-grade-btn[data-grade-tier="1"] { --grade-color: #B24F4F; }
.ws-settings-grade-btn[data-active="true"] {
  border-color: var(--grade-color);
  background: var(--ws-active);
  color: var(--grade-color);
}
.ws-settings-grade-btn:hover {
  border-color: var(--grade-color);
  color: var(--ws-fg);
}
.ws-settings-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 8px;
  border-top: 1px solid var(--ws-border);
}
.ws-settings-row-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.ws-settings-row-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--ws-fg);
}
.ws-settings-row-hint {
  font-size: 11.5px;
  color: var(--ws-muted);
}
.ws-settings-switch {
  appearance: none;
  position: relative;
  flex-shrink: 0;
  width: 40px;
  height: 22px;
  padding: 0;
  border-radius: 999px;
  border: 1px solid var(--ws-input-border);
  background: var(--ws-surface);
  cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease;
}
.ws-settings-switch::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--ws-muted);
  transition: transform 0.16s ease, background 0.16s ease;
}
.ws-settings-switch[data-active="true"] {
  background: var(--ws-accent);
  border-color: var(--ws-accent);
}
.ws-settings-switch[data-active="true"]::after {
  transform: translateX(18px);
  background: #ffffff;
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
  flex-wrap: nowrap;
  max-width: 100%;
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
  border-top: 1px solid var(--ws-border);
  border-bottom: 1px solid var(--ws-border);
}
.ws-list:has(.ws-empty) {
  border-top: 0;
  border-bottom: 0;
}
.ws-empty {
  padding: 36px 20px;
  border-radius: 12px;
  border: 1px dashed var(--ws-border);
  text-align: center;
  color: var(--ws-muted);
  font-size: 13.5px;
  line-height: 1.5;
}
.ws-row {
  background: transparent;
  transition: background-color 0.12s ease;
}
.ws-row + .ws-row {
  border-top: 1px solid var(--ws-border);
}
.ws-row[data-unsupported="true"] {
  border-left: 3px solid var(--ws-warn-fg);
}
.ws-row-head {
  width: 100%;
  display: grid;
  grid-template-columns: minmax(0, 3.6fr) minmax(0, 3.1fr) auto;
  align-items: center;
  gap: 20px;
  padding: 18px 20px;
  color: var(--ws-fg);
  cursor: pointer;
  text-align: left;
  transition: background-color 0.12s ease;
}
.ws-row-head:hover {
  background-color: var(--ws-highlight);
}
.ws-row[data-expanded="true"] .ws-row-head {
  background-color: var(--ws-active);
}
.ws-row-content {
  --ws-img-w: 58px;
  display: grid;
  grid-template-columns: var(--ws-img-w) minmax(0, 1fr);
  align-items: center;
  gap: 18px;
  min-width: 0;
}
.ws-thumb-wrap {
  width: var(--ws-img-w);
  flex-shrink: 0;
}
.ws-thumb-btn {
  display: block;
  width: 100%;
  padding: 0;
  margin: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  border-radius: 5px;
  transition: transform 0.12s ease, box-shadow 0.12s ease;
}
.ws-thumb-btn:hover,
.ws-thumb-btn:focus-visible {
  transform: scale(1.03);
  box-shadow: 0 0 0 2px var(--ws-accent);
  outline: none;
}
.ws-thumb-frame {
  position: relative;
  width: 100%;
  padding-bottom: 170%;
  overflow: hidden;
  border-radius: 4px;
}
.ws-thumb {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.ws-thumb-ph {
  position: absolute;
  inset: 0;
  border-radius: 4px;
  background: var(--ws-surface);
  border: 1px solid var(--ws-border);
  color: var(--ws-muted);
  display: flex;
  align-items: center;
  justify-content: center;
}
.ws-thumb-ph svg {
  width: 20px;
  height: 20px;
}
.ws-row-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.ws-card-set {
  font-size: 13.5px;
  font-weight: 400;
  color: var(--ws-muted);
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ws-row-title {
  font-size: 19px;
  font-weight: 700;
  color: var(--ws-fg);
  line-height: 1.25;
  margin-bottom: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ws-row-title[data-loading="true"] {
  font-size: 15px;
  color: var(--ws-muted);
  font-weight: 600;
}
.ws-row-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12.5px;
  color: var(--ws-muted);
}
.ws-grade-pill, .ws-grade-chip {
  --grade-color: var(--ws-fg);
}
.ws-grade-pill[data-grade-tier="10"], .ws-grade-chip[data-grade-tier="10"] { --grade-color: #9B59B6; }
.ws-grade-pill[data-grade-tier="9"], .ws-grade-chip[data-grade-tier="9"] { --grade-color: #3398DB; }
.ws-grade-pill[data-grade-tier="8"], .ws-grade-chip[data-grade-tier="8"] { --grade-color: #33D5DB; }
.ws-grade-pill[data-grade-tier="7"], .ws-grade-chip[data-grade-tier="7"] { --grade-color: #34BE8B; }
.ws-grade-pill[data-grade-tier="6"], .ws-grade-chip[data-grade-tier="6"] { --grade-color: #6CCB73; }
.ws-grade-pill[data-grade-tier="5"], .ws-grade-chip[data-grade-tier="5"] { --grade-color: #89BE34; }
.ws-grade-pill[data-grade-tier="4"], .ws-grade-chip[data-grade-tier="4"] { --grade-color: #E8BB24; }
.ws-grade-pill[data-grade-tier="3"], .ws-grade-chip[data-grade-tier="3"] { --grade-color: #FF9957; }
.ws-grade-pill[data-grade-tier="2"], .ws-grade-chip[data-grade-tier="2"] { --grade-color: #EB4A4A; }
.ws-grade-pill[data-grade-tier="1"], .ws-grade-chip[data-grade-tier="1"] { --grade-color: #B24F4F; }
.ws-grade-pill {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: 7px;
  border: 1px solid var(--grade-color);
  background-color: transparent;
  color: var(--grade-color);
  font-size: 13px;
  font-weight: 700;
  line-height: 1.35;
  white-space: nowrap;
}
.ws-grade-pill[data-grade-tier="other"] {
  border-color: var(--ws-input-border);
  color: var(--ws-fg);
}
.ws-cert {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  color: var(--ws-muted);
}
.ws-tag-note {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--ws-warn-fg);
}
.ws-centering-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid var(--ws-border);
  background: var(--ws-surface);
  color: var(--ws-fg);
  font: 700 12px/1.3 inherit;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
  transition: filter 0.12s ease, border-color 0.12s ease;
}
.ws-centering-pill:hover {
  filter: brightness(1.06);
}
.ws-centering-pill[data-grade-cls="is-g10"] {
  background: rgba(52, 190, 139, 0.16);
  border-color: rgba(52, 190, 139, 0.55);
  color: #34be8b;
}
.ws-centering-pill[data-grade-cls="is-g9"] {
  background: rgba(51, 152, 219, 0.16);
  border-color: rgba(51, 152, 219, 0.55);
  color: #58a6ff;
}
.ws-centering-pill[data-grade-cls="is-g8"] {
  background: rgba(232, 187, 36, 0.16);
  border-color: rgba(232, 187, 36, 0.55);
  color: #e8bb24;
}
.ws-centering-pill[data-grade-cls="is-g7"] {
  background: rgba(255, 153, 87, 0.16);
  border-color: rgba(255, 153, 87, 0.55);
  color: #ff9957;
}
.ws-centering-pill[data-grade-cls="is-poor"] {
  background: rgba(235, 74, 74, 0.16);
  border-color: rgba(235, 74, 74, 0.55);
  color: #f87171;
}
:host([data-theme="light"]) .ws-centering-pill[data-grade-cls="is-g10"] {
  background: #dafbe1;
  border-color: #4ac26b;
  color: #116329;
}
:host([data-theme="light"]) .ws-centering-pill[data-grade-cls="is-g9"] {
  background: #ddf4ff;
  border-color: #54aeff;
  color: #0550ae;
}
:host([data-theme="light"]) .ws-centering-pill[data-grade-cls="is-g8"] {
  background: #fff8c5;
  border-color: #d4a72c;
  color: #7d4e00;
}
:host([data-theme="light"]) .ws-centering-pill[data-grade-cls="is-g7"] {
  background: #fff1e5;
  border-color: #fb8f44;
  color: #953800;
}
:host([data-theme="light"]) .ws-centering-pill[data-grade-cls="is-poor"] {
  background: #ffebe9;
  border-color: #ff8182;
  color: #a40e26;
}
.ws-centering-pill.is-pending,
.ws-centering-pill.is-retry {
  font-weight: 600;
  color: var(--ws-muted);
}
.ws-chips-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  margin-top: 4px;
}
.ws-cl-label {
  font-size: 13px;
  font-weight: 700;
  color: var(--ws-muted);
  white-space: nowrap;
}
.ws-grade-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 7px;
  background: var(--ws-surface);
  border: 1px solid var(--ws-border);
  color: var(--ws-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ws-chip-grade {
  font-size: 13px;
  font-weight: 700;
  color: var(--ws-muted);
}
.ws-chip-price {
  font-family: Poppins, Lato, -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif;
  font-size: 15px;
  font-weight: 700;
  line-height: 1.2;
  color: var(--ws-fg);
}
.ws-grade-chip[data-active="true"] {
  border-color: var(--grade-color);
  background: var(--ws-active);
}
.ws-grade-chip[data-active="true"] .ws-chip-grade,
.ws-grade-chip[data-active="true"] .ws-chip-price {
  color: var(--grade-color);
}
.ws-chip-price[data-empty="true"] {
  color: var(--ws-muted);
  font-weight: 600;
}
.ws-fields {
  overflow: hidden;
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr) minmax(0, 0.7fr);
  align-items: center;
  gap: 18px;
  text-align: right;
  min-width: 0;
}
.ws-stat-item {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  display: inline-flex;
  flex-direction: column;
  align-items: flex-end;
  max-width: 100%;
  min-width: 0;
}
.ws-stat-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ws-muted);
  line-height: 1.25;
  margin-bottom: 2px;
  white-space: nowrap;
}
.ws-stat-value {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  max-width: 100%;
}
.ws-stat-num {
  font-family: Poppins, Lato, -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif;
  font-size: 18px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--ws-fg);
}
.ws-stat-num[data-empty="true"] {
  color: var(--ws-muted);
  font-weight: 600;
}
.ws-row-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.ws-icon-link, .ws-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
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
  width: 24px;
  height: 24px;
  color: var(--ws-muted);
  transition: transform 0.15s ease;
}
.ws-row[data-expanded="true"] .ws-chevron {
  transform: rotate(180deg);
}
.ws-row-body {
  border-top: 1px solid var(--ws-border);
  padding: 14px 20px 18px;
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
  font-size: 12.5px;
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
  font-size: 12.5px;
}
.ws-text-link {
  color: var(--ws-accent);
  text-decoration: none;
  font-weight: 700;
}
.ws-text-link:hover {
  text-decoration: underline;
}
@media (max-width: 960px) {
  .ws-row-head {
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 14px 12px;
    padding: 16px;
  }
  .ws-row-content {
    --ws-img-w: 54px;
    gap: 14px;
  }
  .ws-row-actions {
    align-self: start;
  }
  .ws-fields {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    gap: 24px;
    padding-left: calc(54px + 14px);
    text-align: left;
  }
  .ws-fields .ws-stat-item {
    align-items: flex-start;
  }
  .ws-fields .ws-stat-value {
    justify-content: flex-start;
  }
  .ws-fields .ws-stat-item:last-child {
    margin-left: auto;
    align-items: flex-end;
    text-align: right;
  }
  .ws-fields .ws-stat-item:last-child .ws-stat-value {
    justify-content: flex-end;
  }
}
@media (max-width: 599px) {
  .ws-root {
    padding: 16px 12px 36px;
    gap: 14px;
  }
  .ws-title {
    font-size: 20px;
  }
  .ws-summary-card {
    padding: 12px;
  }
  .ws-action-row {
    gap: 6px;
  }
  .ws-action-row .ws-btn {
    padding: 7px 9px;
    gap: 4px;
    font-size: 12px;
    white-space: nowrap;
    flex: 0 1 auto;
    min-width: 0;
  }
  .ws-action-row .ws-btn svg {
    width: 14px;
    height: 14px;
  }
  .ws-defaults {
    grid-template-columns: 1fr;
  }
  .ws-row-head {
    padding: 14px 10px;
    gap: 12px 8px;
  }
  .ws-card-set {
    font-size: 12.5px;
  }
  .ws-row-title {
    font-size: 16px;
    white-space: normal;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
  }
  .ws-grade-pill {
    font-size: 12px;
    padding: 2px 8px;
  }
  .ws-chip-price {
    font-size: 14.5px;
  }
  .ws-fields {
    padding-left: 0;
    gap: 14px;
  }
  .ws-stat-num {
    font-size: 17px;
  }
  .ws-row-body {
    padding: 12px 10px 14px;
  }
}
@media (max-width: 399px) {
  .ws-action-row .ws-btn {
    padding: 7px 7px;
    font-size: 11.5px;
  }
}
`;
