# Slab Case Scanner

Mobile-first standalone webpage for scanning graded trading card slabs (**PSA**, **CGC**, **TAG**, **ACE**) directly from a phone camera, photo, or panning showcase video—highlighting every scanned slab on its sharpest captured frame.

## Features

- **Single Photo, Recorded Video, Upload, or 4K Live Viewfinder:** Native mobile camera capture (`Take Photo` / `Record Video`), file upload / drag-and-drop, or an in-page **Live Viewfinder** requesting 4K (`3840×2160`) with continuous autofocus, graceful 1080p fallback, off-thread Web Worker barcode scanning, real-time scanned/unread box overlays, and automatic debug video recording (`Save Video`).
- **Zero-Drop WebCodecs Video Decoding & Lucky-Frame Selection:** Pure-JS ISO-BMFF (MP4 / QuickTime MOV) demuxer + `VideoDecoder` streams 100% of frames at hardware speed with `tkhd` rotation handling (falling back to `requestVideoFrameCallback` / seek where unavailable), scoring every frame's horizontal sharpness and decoding only the sharpest lucky frames across the pan.
- **Multi-Grader Barcode Decoding:** Powered by `zxing-wasm` (SHA-256 verified and cached in IndexedDB) with PSA red-channel quiet-zone recovery, per-label local sharpness gating, 3× Lanczos-3 upscaling, 1D unsharp + vertical row-averaging + midtone gamma recovery, CGC label detection, and TAG frosted-QR inverted gamma passes.
- **Interactive Frame Viewer & Range Filtering:** Color-codes scanned slabs on each sharpest captured frame (green = PSA cert in range, blue = no range set, dimmed gray = out of range) with pan/zoom, a frame switcher (`‹ 1 / N ›`), click-a-card auto-jump to its sharpest frame, instant range/grader re-filtering, cropped label thumbnails, direct grader cert links, copy-all, and annotated frame save/share.
- **Neural Multi-Frame Consensus Printed-Cert OCR:** Captures native-resolution crops of unread slabs across sharp frames during video and live scans, then lazy-loads **PP-OCRv4** (`en_PP-OCRv4_rec_infer.onnx`, 7.6 MB via `onnxruntime-web`, cached in IndexedDB, with Tesseract.js fallback) using multi-slice single-line isolation and cross-frame consensus voting to read printed cert numbers when distant 1080p barcodes fall below optical resolution or are blocked by glare.

## Run Locally

Serve the repository root with any static HTTP server:

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080/`. For live camera viewfinder access (`getUserMedia`) on iPhone/Android, serve over HTTPS (e.g. GitHub Pages).
