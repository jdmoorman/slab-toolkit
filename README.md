# Slab Case Scanner

Mobile-first standalone webpage for scanning graded trading card slabs (**PSA**, **CGC**, **TAG**, **ACE**) directly from a phone camera, photo, or panning showcase video—and stitching videos into a single combined image with every scanned slab highlighted.

## Features

- **Single Photo, Recorded Video, Upload, or 4K Live Viewfinder:** Native mobile camera capture (`Take Photo` / `Record Video`), file upload / drag-and-drop, or an in-page **Live Viewfinder** requesting 4K (`3840×2160`) with continuous autofocus, graceful 1080p fallback, real-time incremental stitching, and simultaneous barcode scanning.
- **Zero-Drop WebCodecs Video Decoding & Fast Panorama Stitching:** Pure-JS ISO-BMFF (MP4 / QuickTime MOV) demuxer + `VideoDecoder` streams 100% of frames at hardware speed with `tkhd` rotation handling (falling back to `requestVideoFrameCallback` / seek where unavailable), paired with lucky-frame sharpness selection, a ~3 ms/frame 256-bit Color-BRIEF tracker, RGB-NCC verification, pose-graph loop-closure relaxation, and Voronoi seam blending.
- **Multi-Grader Barcode Decoding:** Powered by `zxing-wasm` (SHA-256 verified and cached in IndexedDB) with PSA red-channel quiet-zone recovery, per-label local sharpness gating, 3× Lanczos-3 upscaling, 1D unsharp + vertical row-averaging + midtone gamma recovery, CGC label detection, and TAG frosted-QR inverted gamma passes.
- **Interactive Highlights & Range Filtering:** Color-codes scanned slabs right on the photo or stitched image (green = PSA cert in range, blue = no range set, dimmed gray = out of range) with pan/zoom, instant range/grader re-filtering, cropped label thumbnails, direct grader cert links, copy-all, and annotated image save/share.
- **Neural Multi-Frame Consensus Printed-Cert OCR:** Captures up to 3 sharpest native-resolution crops per unread slab during video scanning and lazy-loads **PP-OCRv4** (`en_PP-OCRv4_rec_infer.onnx`, 7.6 MB via `onnxruntime-web`, cached in IndexedDB, with Tesseract.js fallback) using multi-slice single-line isolation and probability-weighted multi-frame consensus voting to read printed cert numbers when distant 1080p barcodes fall below optical resolution or are blocked by glare.

## Run Locally

Serve the repository root with any static HTTP server:

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080/`. For live camera viewfinder access (`getUserMedia`) on iPhone/Android, serve over HTTPS (e.g. GitHub Pages).
