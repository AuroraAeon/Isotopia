# Isotopia Studio (`app/`)

WebGL 2 and CPU software Seifert surface topology studio built with React 19, TypeScript, Vite, Three.js, and Web Workers.

## Features

- **Braid & Surface Editor**: Artin letter (`AbAb`, `A^3`), twisted-band (`A3`), explicit strand (`3:AA`), and numeric generator parsing with live over/under braid diagrams, crossing flips, and inline accessible validation (`setCustomValidity` / `:user-invalid`).
- **Low-Genus Bandsearch**: Bounded BKL / flype bandsearch (`reduce.ts`) reducing non-minimal braid surfaces (e.g. `9_35` from 5 disks / 14 bands / genus 5 to 5 disks / 6 positive bands / genus 1), with cross-disk 3D band inspection and exportable `BandsearchRecord` JSON (`*-moves.json`).
- **Helicoidal-Saddle 3D Surface Engine**: Eight structural layouts (`Classic`, `Tapered`, `Domes`, `Circular braid`, `Fan`, `Petals`, `Ribbon`, `Drum`), tilted ports with unified $C^1$ seam evaluation, waisted saddle disks, damped fairing with bounded fixed-point revert cascade, Loop subdivision, periodic $C^2$ cubic B-spline boundary cords, WebGL 2 context-loss recovery, and CPU software fallback.
- **Harmonic Field & Satin-Metallic Shading**: Intrinsic boundary-distance harmonic field and smoothed curvature shading, dual-sided glazes (`Celadon`, `Terracotta`, `Ultramarine`, `Ochre`, `Porcelain`), anti-aliased harmonic Morse contours, horizontal/lattice contour modes, two-sided 3D surfel AO, and 3-zone analytic studio dome reflections on satin-metallic knot cords.
- **Exact Invariants & Literature**: Reduced Burau Alexander polynomials, Temperley–Lieb Jones polynomials, pairwise linking matrices, Baader–Jörg–Villar (`arXiv:2612.10656v1`) band crossing bounds, Cheng–Hedden (`arXiv:2504.13005v2`) / Cheng (`arXiv:2610.16539`) HFK bounds, and Feller–Lewark–Orbegozo Rodriguez (`arXiv:2408.15730`) homogeneous braid primeness.
- **Measured Telemetry & Exports**: Live per-stage CPU timings (`parse`, `reduce`, `build`, `smooth`, `refine`, `buffers`), invariant timing, frame/GPU render telemetry, PNG/JPEG/OBJ/Project JSON/Bandsearch JSON exports.

## Development & Verification

```powershell
pnpm install
pnpm dev          # local Vite dev server
pnpm run build    # tsc -b && vite build -> dist/
pnpm test         # node --test tests/*.test.mjs
pnpm run bench    # node tests/bench.mjs
pnpm run e2e      # node tests/browser.mjs (Playwright Chromium)
```

## License

`SEE LICENSE IN ../LICENSE` — MIT + NO CLAUDE License (MITNC-1.0, `LicenseRef-MITNC-1.0`).
