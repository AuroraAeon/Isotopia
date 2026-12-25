# Isotopia

Isotopia is an interactive 3D topology studio for braids, knots, links, and orientable Seifert surfaces. It combines an Artin/ribbon braid parser, a bounded BKL/flype low-genus bandsearch engine, exact dual-path Alexander and Jones polynomial invariants, and a real-time WebGL 2 / CPU software Seifert surface renderer for both the web (`app/`) and native Windows WebView2 (`desktop/`) targets.

## Highlights

- **Helicoidal-Saddle Seifert Surface & Implicit Elastica Fairing**: Regularized $C^2$ band frames and unified $C^\infty$ cylindrical disk-gap arcs eliminate swallowtail cusps and internal splice kinks; an exact $O(L)$ arc-length-invariant implicit 4th-order biharmonic elastica solver with curvature-radius CFL stability capping, fixed-weight Dirichlet interior relaxation, and conformal De Boor–Sabin cubic Hermite upsampling delivers smooth, zero-self-intersection knots and surfaces across all 249 catalog knots and 8 layouts.
- **Harmonic Topological Field & Studio Shading**: Computes a per-vertex harmonic distance-to-boundary and smoothed mean curvature field (`field`), pairing rim-to-basin glaze gradients, curvature sheen, and anti-aliased harmonic Morse isolines with satin-metallic/anodized boundary cords, fused 4-direction Bishop two-sided 3D surfel ambient occlusion, and 3-zone analytic studio reflections.
- **Particle Dot-Matrix Transitions**: Switching knots or editing/reducing braids dissolves the active Seifert surface and boundary cord into a volumetric particle dot-matrix field with divergence-free 3D curl swirl, depth-of-field bokeh, 5-level HDR tent bloom, dual Beer–Lambert (light) / additive glow (dark) compositing, interruptible mid-flight retargeting, customizable dissolve, flight, and solidify speed controls with live preview in the Display panel, `prefers-reduced-motion` support, and a deterministic CPU software fallback.
- **Exact Invariants & Low-Genus Bandsearch**: Dual-path reduced Burau Alexander polynomials, Temperley–Lieb Jones polynomials, pairwise linking matrices, projection crossing bounds (`arXiv:2612.10656v1`), HFK rank bounds (`arXiv:2504.13005v2`, `arXiv:2610.16539`), homogeneous braid primeness (`arXiv:2408.15730`), and bounded BKL/flype band reduction with exportable `BandsearchRecord` JSON (`*-moves.json`).
- **Robust Runtime**: Off-thread Web Worker construction, diffused-backtracking fairing with verified anti-flip/non-degeneracy guards, Loop subdivision, automatic CPU software fallback, live WebGL 2 context-loss recovery, and strict origin/CSP isolation in the Windows WebView2 shell (`Isotopia.exe`).

## Repository Layout

- `app/` — Vite + React 19 + TypeScript + Three.js WebGL 2 application, Web Worker geometry/invariant pipeline, 249-knot catalog (`app/src/catalog.json`), and Node/Playwright test & benchmark suites.
- `desktop/` — Rust WebView2 native Windows desktop shell embedding `app/dist/` as `Isotopia.exe` with strict origin/CSP policies and smoke verification.
- `docs/` — Mathematical references covering the 249-knot catalog (`docs/catalog.md`), BKL bandsearch (`docs/reduction.md`), and exact Alexander/Jones/HFK invariants (`docs/invariants.md`).

## Commands

```powershell
# Typecheck and build production web bundle
Set-Location app
pnpm install
pnpm run build

# Run unit, math, reduction, invariant, visual contract, and 3D embedding tests
pnpm test

# Run performance benchmarks and headless Playwright browser E2E checks
pnpm run bench
pnpm run e2e

# Desktop WebView2 tests, release build, and smoke probe (requires built app/dist)
Set-Location ..\desktop
cargo test --no-fail-fast
cargo build --release
cargo run --features smoke
```

## License

Isotopia is released under the **MIT + NO CLAUDE License (MITNC-1.0)** — `SPDX-License-Identifier: LicenseRef-MITNC-1.0`. See [LICENSE](LICENSE) and https://mitnc.online/mit-no-claude for details.
*(Note: MITNC-1.0 is a source-available license, not an OSI-approved Open Source license.)*
