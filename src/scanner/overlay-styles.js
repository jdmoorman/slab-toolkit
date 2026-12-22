/**
 * Isolated Shadow DOM stylesheet for the lean Card Ladder live slab scanner overlay.
 * Exported as a plain string constant so esbuild tree-shakes it completely in production builds.
 */
export const SCANNER_OVERLAY_CSS = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  display: block;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
  color: #f0f6fc;
  -webkit-font-smoothing: antialiased;
}
*, *::before, *::after {
  box-sizing: border-box;
}
.ov-root {
  position: fixed;
  inset: 0;
  display: flex;
  flex-direction: column;
  background: #0b0e14;
  color: #f0f6fc;
  height: 100dvh;
  max-height: 100vh;
  overflow: hidden;
}
.ov-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: calc(10px + env(safe-area-inset-top, 0px)) 14px 10px;
  background: rgba(15, 19, 27, 0.96);
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  flex-shrink: 0;
}
.ov-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.ov-title-wrap svg {
  width: 18px;
  height: 18px;
  color: #34be8b;
  flex-shrink: 0;
}
.ov-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.1px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ov-pill {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(52, 190, 139, 0.16);
  color: #56e3ad;
  border: 1px solid rgba(52, 190, 139, 0.35);
  white-space: nowrap;
}
.ov-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 9px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.06);
  color: #f0f6fc;
  cursor: pointer;
  flex-shrink: 0;
}
.ov-close:hover {
  background: rgba(255, 255, 255, 0.15);
}
.ov-close svg {
  width: 18px;
  height: 18px;
}
.ov-stage {
  position: relative;
  flex: 1 1 auto;
  min-height: 180px;
  background: #05070a;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}
.ov-video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.ov-video[hidden] {
  display: none;
}
.ov-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.ov-box-hit {
  fill: rgba(46, 204, 113, 0.14);
  stroke: #2ecc71;
  stroke-width: 3;
}
.ov-box-unread {
  fill: rgba(245, 158, 11, 0.1);
  stroke: #f59e0b;
  stroke-width: 2.5;
  stroke-dasharray: 8 5;
}
.ov-box-tag {
  font-size: 13px;
  font-weight: 700;
  fill: #ffffff;
  paint-order: stroke;
  stroke: rgba(0, 0, 0, 0.85);
  stroke-width: 4px;
  stroke-linejoin: round;
}
.ov-hint {
  position: absolute;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  max-width: calc(100% - 28px);
  padding: 5px 12px;
  border-radius: 999px;
  background: rgba(11, 14, 20, 0.78);
  border: 1px solid rgba(255, 255, 255, 0.16);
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
.ov-hint[data-tone="warn"] {
  border-color: rgba(245, 158, 11, 0.55);
  color: #fcd34d;
}
.ov-hint[data-tone="ok"] {
  border-color: rgba(52, 190, 139, 0.6);
  color: #6ee7b7;
}
.ov-fallback {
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
.ov-fallback[hidden] {
  display: none;
}
.ov-fallback svg {
  width: 36px;
  height: 36px;
  color: #6e7681;
}
.ov-fallback-title {
  font-size: 14px;
  font-weight: 700;
  color: #e6edf3;
}
.ov-fallback-sub {
  font-size: 12.5px;
  line-height: 1.45;
}
.ov-progress {
  position: absolute;
  left: 14px;
  right: 14px;
  bottom: 12px;
  padding: 8px 10px;
  border-radius: 10px;
  background: rgba(11, 14, 20, 0.88);
  border: 1px solid rgba(255, 255, 255, 0.14);
}
.ov-progress[hidden] {
  display: none;
}
.ov-progress-label {
  font-size: 12px;
  font-weight: 600;
  color: #e6edf3;
  margin-bottom: 5px;
}
.ov-progress-track {
  height: 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  overflow: hidden;
}
.ov-progress-fill {
  height: 100%;
  width: 0%;
  border-radius: 999px;
  background: #34be8b;
  transition: width 0.12s ease;
}
.ov-notice {
  padding: 7px 14px;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.35;
  background: rgba(245, 158, 11, 0.16);
  border-top: 1px solid rgba(245, 158, 11, 0.35);
  color: #fde68a;
  flex-shrink: 0;
}
.ov-notice[data-tone="error"] {
  background: rgba(239, 68, 68, 0.18);
  border-top-color: rgba(239, 68, 68, 0.45);
  color: #fecaca;
}
.ov-notice[hidden] {
  display: none;
}
.ov-controls {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 10px 14px;
  background: rgba(15, 19, 27, 0.96);
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  flex-shrink: 0;
  flex-wrap: wrap;
}
.ov-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px 13px;
  border-radius: 9px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.07);
  color: #f0f6fc;
  font: 600 13px/1.2 inherit;
  cursor: pointer;
}
.ov-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.14);
}
.ov-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.ov-btn svg {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
}
.ov-btn-primary {
  background: #34be8b;
  border-color: #34be8b;
  color: #062117;
  font-weight: 700;
}
.ov-btn-primary:hover:not(:disabled) {
  background: #3fd09a;
}
.ov-file-input {
  display: none;
}
.ov-tray {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 14px calc(12px + env(safe-area-inset-bottom, 0px));
  background: #10151f;
  border-top: 1px solid rgba(255, 255, 255, 0.1);
  flex-shrink: 0;
  max-height: 40dvh;
}
.ov-tray-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12.5px;
}
.ov-tray-summary {
  color: #c9d1d9;
  font-weight: 600;
}
.ov-tray-skipped {
  color: #fbbf24;
  font-weight: 600;
  margin-left: 6px;
}
.ov-tray-clear {
  border: 0;
  background: transparent;
  color: #8b949e;
  font: 600 12px/1.2 inherit;
  cursor: pointer;
  padding: 2px 4px;
}
.ov-tray-clear:hover {
  color: #f0f6fc;
}
.ov-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  overflow-y: auto;
  max-height: 92px;
  min-height: 28px;
  align-items: center;
}
.ov-empty {
  font-size: 12px;
  color: #8b949e;
}
.ov-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(255, 255, 255, 0.14);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.ov-chip[data-unsupported="true"] {
  opacity: 0.72;
  border-color: rgba(245, 158, 11, 0.45);
  background: rgba(245, 158, 11, 0.1);
}
.ov-grader {
  font-size: 10.5px;
  font-weight: 800;
  padding: 1px 5px;
  border-radius: 4px;
  background: #1f6feb;
  color: #fff;
}
.ov-grader[data-grader="PSA"] { background: #cf222e; }
.ov-grader[data-grader="CGC"] { background: #1f6feb; }
.ov-grader[data-grader="BGS"] { background: #9a6700; }
.ov-grader[data-grader="SGC"] { background: #24292f; border: 1px solid rgba(255,255,255,0.28); }
.ov-grader[data-grader="TAG"] { background: #6e7681; }
.ov-grader[data-grader="ACE"] { background: #6e7681; }
.ov-chip-rm {
  border: 0;
  background: transparent;
  color: #8b949e;
  cursor: pointer;
  padding: 0 2px;
  font-size: 14px;
  line-height: 1;
}
.ov-chip-rm:hover {
  color: #fff;
}
.ov-defaults {
  display: grid;
  grid-template-columns: minmax(90px, 120px) minmax(0, 1fr) auto;
  gap: 8px;
  align-items: center;
}
.ov-input {
  width: 100%;
  min-width: 0;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.06);
  color: #f0f6fc;
  font: 500 13px/1.2 inherit;
}
.ov-input::placeholder {
  color: #8b949e;
}
.ov-quick-foot {
  padding: 10px 14px calc(12px + env(safe-area-inset-bottom, 0px));
  background: #10151f;
  border-top: 1px solid rgba(255, 255, 255, 0.1);
  text-align: center;
  font-size: 12.5px;
  color: #9da7b3;
  flex-shrink: 0;
}
@media (max-width: 520px) {
  .ov-defaults {
    grid-template-columns: 1fr 1fr;
  }
  .ov-defaults .ov-btn-primary {
    grid-column: 1 / -1;
  }
}
`;
