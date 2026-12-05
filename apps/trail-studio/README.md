# Trail Studio

A small web app for the depth-driven chromatic motion-trail effect: drop in a photo and its depth map, pick a palette, render, compare before and after, and download the PNG. A sample cat is one click away.

## How it works

The app runs the original Python pipeline (`public/pipeline/trail.py`, copied unmodified from the palette experiments) in the browser. It uses [Pyodide](https://pyodide.org), a WebAssembly build of Python with NumPy, OpenCV and Pillow. Rendering happens in a Web Worker. Photos never leave the device, and the app is a plain static site.

- `src/engine/bridge.py` decodes inputs the same way `render.py` does (PIL; photo as RGB, depth as L, 16-bit depth kept at full precision) and calls `trail.run(image, depth, {"palette": name})`. Photos larger than 4096 px on the long side are Lanczos-downscaled first.
- The palette list comes from `trail.PALETTES` at startup, and the default from `trail.DEFAULTS["palette"]` (`waves-cream`). Updating the pipeline only requires replacing `public/pipeline/trail.py`.
- The first visit downloads the Pyodide runtime and packages from the jsDelivr CDN (about 30 MB, then cached by the browser).

Fidelity: for the sample cat, the browser output matches the native Python reference renders (`media/palette/<preset>/cat.png`) to within 1/255 per channel. Mean difference is about 0.0001.

## Development

```bash
npm install
npm run dev       # http://localhost:5173
npm run build     # static output in dist/
```
