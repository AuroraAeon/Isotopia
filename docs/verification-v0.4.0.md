# Isotopia v0.4.0 UI & Interactive Verification Checklist

This checklist provides reproducible, step-by-step verification for **Isotopia v0.4.0** across the native Windows WebView2 desktop shell (`Isotopia.exe`) and the Web preview (`pnpm run preview` / `pnpm run dev`).

---

## Prerequisites & Build

1. Build the frontend bundle:
   ```powershell
   Set-Location f:\knot\app
   pnpm run build
   ```
   Confirm `app/package.json` reports `"version": "0.4.0"` and `tsc -b && vite build` exits `0`.
2. Build / verify the Windows desktop shell (when verifying desktop features):
   ```powershell
   Set-Location f:\knot\desktop
   cargo test --no-fail-fast
   cargo build --release
   cargo run --features smoke
   ```
3. Start the Web preview for browser checks:
   ```powershell
   Set-Location f:\knot\app
   pnpm run preview
   ```

---

## R1. Desktop Splash Screen, Frameless Custom Title Bar & Focus Mode

### R1.1 Frameless Splash Screen & Smooth Reveal (`Isotopia.exe`)
1. Launch `f:\knot\desktop\target\release\Isotopia.exe`.
2. **Verify**:
   - A centered, frameless dark mineral splash window (`460×300` logical px) appears without a duplicate taskbar icon or white flash.
   - The splash card displays the trefoil logo, `Isotopia` wordmark, `v0.4.0` badge, live stage status label, and smooth progress bar advancing to `100%`.
   - Once the initial Seifert surface is built and drawn, the main frameless studio window reveals smoothly with focus, and the splash closes without flicker.

### R1.2 Custom Title Bar Drag, Double-Click Maximize & Windows Snap (`Isotopia.exe`)
1. Press and drag the empty center drag spacer (`[data-drag-region]`) in the Title Bar by more than `3px`.
   - **Verify**: The window moves smoothly with native Windows drag behavior.
2. Drag the Title Bar to the left, right, or top screen edge, then test `Win + Left`, `Win + Right`, `Win + Up`, `Win + Down`.
   - **Verify**: Native Windows Snap / Snap Assist previews and snaps the frameless window cleanly, respecting taskbar clearance.
3. Double-click the Title Bar drag spacer.
   - **Verify**: Window toggles between restored and maximized states; the Maximize/Restore caption icon updates accordingly.
4. Click interactive Title Bar controls (Sidebar toggle, `Undo`, `Redo`, Language, Help, Open, `Export`) and double-click `Undo`/`Redo`.
   - **Verify**: Interactive buttons never trigger window drag or accidental maximize.
5. Click the Windows caption controls (`Minimize`, `Maximize`/`Restore`, `Close`).
   - **Verify**:
     - `Minimize` minimizes the window to the taskbar.
     - `Maximize`/`Restore` toggles maximization and updates the glyph.
     - Hovering `Close` shows `#c42b1c` red highlight with white glyph; clicking exits cleanly.

### R1.3 Focus Mode (`Esc`) & Web Preview Compatibility
1. In **Desktop mode (`Isotopia.exe`)**, press `Esc` (or click `Hide controls` in `.view-modes`).
   - **Verify**: Left Knot Sidebar, right Inspector Panel, metrics footer, telemetry bar, caption, and bottom HUD hide, while `<TitleBar>` **remains visible** so drag, window controls, and `Esc` / `Show controls` remain accessible. Press `Esc` again to restore panels.
2. Open the **Web preview** (`http://127.0.0.1:4173/`) in a browser.
   - **Verify**:
     - Windows caption buttons (`Minimize`, `Maximize`, `Close`) are omitted.
     - Clicking `Help` (`?`) shows `Isotopia v0.4.0` in the modal footer.
     - Pressing `Esc` hides the header bar as well (`grid-template-rows: 1fr`), expanding the 3D canvas edge-to-edge; pressing `Esc` again restores everything.
     - At `1400×900` and `390×844` mobile, `document.documentElement.scrollWidth <= window.innerWidth + 1` (zero horizontal overflow).

---

## R2. Collapsible Knot Navigation Sidebar, Favorites/Groups & KnotInfo

### R2.1 Sidebar Collapse/Expand & Responsive Drawer
1. On desktop (`> 850px`, e.g., `1200×800` or `1400×900`), click the sidebar toggle button (`PanelLeftClose` / `PanelLeftOpen`) in the Title Bar.
   - **Verify**: Left sidebar smoothly collapses to `0px` and re-expands to `--sidebar-w` without clipping or horizontal overflow; `aria-expanded` updates.
2. Reload the page / restart `Isotopia.exe`.
   - **Verify**: Sidebar open/collapsed state persists via `localStorage` (`isotopia.sidebar.v1`).
3. Resize to mobile (`390×844`).
   - **Verify**: Sidebar starts closed so the 3D viewport is unobstructed. Clicking the sidebar toggle opens a left slide-over drawer with dimmed backdrop; clicking the backdrop, `X`, pressing `Esc`, or selecting a knot closes the drawer cleanly.

### R2.2 Multi-Faceted Filtering & Knot Selection
1. Type `"9_35"`, `"Trefoil"`, `"AAA"`, and `"4,6,2"` into the sidebar search box.
   - **Verify**: Matching entries filter immediately (`1/259` or exact subset) and `Table · 249` modal in the right inspector continues to open and select knots (e.g., `6_1`) independently.
2. Combine facet selectors (`Collection`, `Crossings`, `Genus`, `Topology`, `Braid`, `Strands`) — e.g., `Crossings = 0–2`, `Topology = Links`, `Braid = Positive`, `Strands = 3`.
   - **Verify**: Count badge updates accurately, `Reset (N)` restores all facets, and clicking any knot switches the 3D Seifert surface cleanly.

### R2.3 Persistent Favorites & Custom Groups
1. Click the star button (`Favorite`) on `3_1` (Trefoil) and `9_35`.
2. Open `Manage groups` (`FolderPlus`), create a group (e.g., `"Genus 1 Targets"`), assign `9_35` to the group, rename the group, and filter by `Favorites` and by the custom group.
3. Close and relaunch `Isotopia.exe` (or reload Web preview).
   - **Verify**: Starred favorites and custom groups + memberships persist across restarts (`isotopia.library.v1`).
4. Delete the test group and verify the collection filter cleanly falls back to `All entries`.

### R2.4 KnotInfo Sync, Cache, Offline Fallback & External Browser Launch
1. Select a prime knot (e.g., `3_1` or `6_1`) and `Unknot` (`0_1`).
   - **Verify**:
     - **Desktop (`Isotopia.exe`, online)**: `Sync KnotInfo` fetches live metadata via host WinHTTP (`Live` badge), populates invariants (`Crossings`, `3-Genus`, `Determinant`, `Signature`, `Unknotting`, `Bridge`, `Δ(t)`, `V(t)`), and caches it (`Cached` badge on re-select).
     - **Desktop (offline) or Web preview**: Falls back gracefully to local cache or the built-in 249-knot offline dataset (`Offline` badge) with zero console errors.
2. Select a non-prime link or pretzel (e.g., `Hopf ring` or `Borromean`).
   - **Verify**: Card displays `Local / Link entry`, shows locally computed strands/twists/components/genus, and disables `Sync KnotInfo` / `Open on KnotInfo`.
3. With `6_1` selected, click `Open on KnotInfo`.
   - **Verify**: Opens `https://knotinfo.org/results.php?searchmode=singleknot&submittype=singleknot&singleknot=6_1` in the system default browser (desktop) or a new tab with `noopener,noreferrer` (web).

---

## R3. Interactive 3D Orientation Gizmo

### R3.1 Visibility & Responsive Sizing
1. Verify at `1200×800` desktop with **both** the left Knot Sidebar and right Inspector Panel open.
   - **Verify**: The 3D Orientation Gizmo (`96×96`) remains clearly visible in the bottom-left of `.stage-bottom` with no overlap against layer pills or zoom controls.
2. Verify at `390×844` mobile.
   - **Verify**: The Gizmo scales to `68×68` and `.stage-bottom` lays out cleanly with zero overlap or page overflow.

### R3.2 Hover Feedback, Click Alignment & Reduced Motion
1. Hover over each axis node (`+X`, `-X`, `+Y`, `-Y`, `+Z`, `-Z`).
   - **Verify**: Hovered node highlights (`data-hovered-axis`), negative axes reveal their `-X/-Y/-Z` labels, and the compact axis hint pill appears above the gizmo.
2. Click `+X`, `-Y`, `+Z`, `-X`, `+Y`, `-Z` in turn (and test keyboard Tab + Enter on `.gizmo-axis` buttons).
   - **Verify**: Camera smoothly slerps to the chosen orthographic/perspective axis alignment, resets pan/zoom cleanly, stops any active Ride/auto-spin, and updates the gizmo orientation in sync.
3. Enable OS / browser `prefers-reduced-motion: reduce` and click another axis node.
   - **Verify**: Camera snaps immediately to the target axis without animated slerp.

### R3.3 Direct Gizmo Orbit Drag & Bidirectional Sync
1. Press and drag (`> 3px`) directly on the Orientation Gizmo canvas.
   - **Verify**: Cursor switches to `grabbing`, the 3D knot/Seifert surface rotates smoothly in real time, and the gizmo's projected axes rotate in exact lockstep.
2. Drag on the main 3D `.viewport` canvas (or enable auto-rotate).
   - **Verify**: The Orientation Gizmo axes stay continuously synchronized with the camera quaternion.
