# Slab Case Scanner

Mobile-first standalone webpage for scanning graded trading card slabs (**PSA**, **CGC**, **TAG**, **ACE**) directly from a phone camera, photo, or panning showcase video—and stitching videos into a single combined image with every scanned slab highlighted.

## Features

- **Single Photo, Recorded Video, Upload, or Live Viewfinder:** Native mobile camera capture (`Take Photo` / `Record Video`), file upload / drag-and-drop, or an in-page **Live Viewfinder** with real-time incremental stitching and simultaneous barcode scanning.
- **Fast 2D Video Panorama Stitching:** Pure-JS real-time tracker (~3 ms/frame) using 256-bit Color-BRIEF binary descriptors with SWAR popcount Hamming matching, translation-prior RANSAC similarity fitting, RGB-NCC verification against periodic slab-grid false matches, pose-graph loop-closure relaxation, and Voronoi seam blending.
- **Multi-Grader Barcode Decoding:** Powered by `zxing-wasm` (SHA-256 verified and cached in IndexedDB) with PSA red-channel quiet-zone recovery, Lanczos-3 upscaling, 1D unsharp + midtone gamma recovery, CGC dark-frame label detection, and TAG frosted-QR inverted gamma passes.
- **Interactive Highlights & Range Filtering:** Color-codes scanned slabs right on the photo or stitched image (green = PSA cert in range, blue = no range set, dimmed gray = out of range) with pan/zoom, instant range/grader re-filtering, cropped label thumbnails, direct grader cert links, copy-all, and annotated image save/share.
- **Optional Printed-Cert OCR Fallback:** Lazy-loads Tesseract.js on demand to read printed cert numbers from unread label corners when distant 1080p barcodes fall below resolution.

## Run Locally

Serve the repository root with any static HTTP server:

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080/`. For live camera viewfinder access (`getUserMedia`) on iPhone/Android, serve over HTTPS (e.g. GitHub Pages).
