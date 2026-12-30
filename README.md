# MassSplat

From site visit to concept image, fast. MassSplat loads a Gaussian splat of a real site, lets you clean it up, and lets you sketch building masses inside it, SketchUp style. It then exports a matched view pair and a written prompt for an image model (Nano Banana, ChatGPT images and similar) to turn into a photoreal concept.

It is a plain web page: one HTML file, one stylesheet and one script. There is no install and no build step: open it in a browser and drop a splat on it.

Built by Jake White Architecture.

---

## What it does

**Bring in the site**
- Opens `.ply`, `.spz`, `.splat` and `.ksplat` Gaussian splats (for example, a phone capture from Niantic Scaniverse, Polycam or Luma).
- An import wizard walks you through five steps: open the capture, check it is the right way up, level it from three ground points, set the ground (level 0), and set the scale from something of known length (a door, a wall, a gate).
- **Which way is up.** Splat files do not agree on this: some are y-down, some y-up, some z-up, and many sit at whatever angle the capture gave them. On opening, MassSplat looks for the ground in the scan itself and stands the scan on it, using the walls as plumb lines so a sloping lawn does not tip the building. If it picks wrong, the wizard has **Flip it**, **Tip 90°** and **Roll 90°**, and a link to go back to the file type's usual way up.
- **Level of detail:** the scan is drawn through Spark's level of detail (a thinned-out copy of the scan). Splats too small to see from where the camera is are merged, and the scan is held to a million splats on screen. The limit is "Most splats on screen" in Settings.
  - If the view is still slow to draw, it gets lighter again while it is moving (fewer pixels and fewer splats) and comes back when it stops. On a very heavy scan, anything you do with the mouse or keys counts as moving.
  - Saved pictures always show the whole scan. So does the view just after an edit to the scan, until the thinned copy has caught up.
  - Settings has a tick-box to turn all of this off. Scans under 200,000 splats are always drawn whole.
- **If it is slow:** the foot of Settings shows what the drawing is doing: frames a second still and moving, splats on screen, picture size and the graphics card in use. A red note in the top bar means the browser is not using the graphics card at all.
- Pick any surface in the scan (S). MassSplat fits a plane to it and reports whether it is level, upright or sloping. If it is close to level or upright, it asks whether to build square to the world or follow the slope.

**Splat palette (editing the scan)**
- **Remove (R):** box out anything in the way (a sculpture, a car, a shed), in as many boxes as it takes, then remove it in one go.
  - Draw a box. A **Remove** panel appears top right and the splats inside the box go faint, so you can see what will be taken. Nothing is removed yet.
  - **Add another box** (or R again) for the next one. Drag a box's faces to adjust it. Keep going until the whole thing is covered: the boxes are treated as one shape.
  - **Process** removes everything inside the boxes and heals the hole once, as a single shape. The boxes disappear. A note on screen shows it working.
  - **Undo** brings the boxes and the scan back. Apart from that it is final: there is nothing left to move or edit afterwards.
  - **Heal surfaces:** fills the hole with the surrounding ground. It copies the dominant texture as fine dots, follows the real ground height and fades out beyond the edge of the shape.
  - **Remove its shadow:** looks for the zone where the removed object's shadow fell and lightens it.
- **Original view:** once anything has been removed, the **Original** button in the top bar switches between the scan as it stands and as it was before the removals and healing, and holding **O** peeks at the original while the key is held. Nothing is re-processed or re-healed, so the switch back and forth is instant. Only the Remove boxes take part: erase, bulge, flatten and the clone brush stay as they are. Saved pictures, saved splats and the elevations always show the scan as it stands.
- **Erase (X):** delete single Gaussians by hand - the strays that no box or rule catches.
  - The Gaussian under the pointer is ringed in red. Click and it is gone; drag and they are rubbed out one after
    another. Right-drag and the wheel still turn and zoom the view, so you can get close.
  - What is "under the pointer" is worked out from the scan's own numbers: the nearest Gaussian the pointer's line
    of sight passes through that is plainly visible there. Faint haze in front of something solid is passed over;
    against empty sky it is picked.
  - Ctrl+Z (or the Undo button) puts back the last click or drag, as often as you like.
  - It also works in the **Elevations** (the **Erase** button there), which is often the easier place: no
    perspective, and each view only reaches from its cut to Depth shown.
  - Deleted Gaussians cast no shadow and are left out of **Save splat**. Which ones are deleted is kept in the
    project file, and applied again when the project and the same scan file are opened. It works on the scan
    itself, not on healed patches or clone-brush strokes.
- **Bulge (B):** push the scan's surface out in a circle, or Shift+click to dent it in.
  - Set the radius and height in mm. The Edge slider runs from sharp (a flat-topped step) to bell (a smooth bell curve).
  - Moved splats are turned and stretched to follow the new surface. On steep or tall bulges, extra splats are added up the sides so no holes open.
- **Flatten (F):** level everything inside the circle to the ground around it, with strength and edge controls.
- **Clone brush (C):** Photoshop-style. Alt+click a source, then paint over blemishes.
- **Sun:** set the sun's bearing and elevation and the shadow strength. "Scan casts shadows" is an option, off by default.
- Bulge, dent and flatten each undo exactly with Ctrl+Z.

**Model palette (SketchUp-style massing)**
- **Rectangle (D):** click a corner, then type `6000,4500` and Enter for length and width, then a height and Enter. You can click instead of typing at any step.
- **Line (L):**
  - Click on the ground to draw a footprint of any shape. Each edge snaps to the red or green axis, or square to the last edge, when it is within 5° of one; otherwise the angle is free.
  - Hold Shift to lock the direction. Type a length (mm) and Enter at any point, or click. Close by clicking the first corner or pressing Enter, then type or drag the height.
  - Click a face of an existing mass instead, and the line splits the mass there, so you can push or pull either part.
- **Draw on ground (G),** and drawing on walls or on the faces of other masses.
- **Push / pull (V):** drag any face.
  - **Several faces at once:** Ctrl+click a set of faces, then drag one of them. All of them move out together, each along its own direction, and the corners stay closed (mitred). This is how to do a wrap-round canopy.
  - Shift+drag moves a mass (pieces split from one mass move together). Q and E turn it.
- **Roofs:** flat, gable, hip or mono-pitch, with pitch and ridge direction.
- **Materials:** scale-true PBR textures from ambientCG: Corten steel, mirror-polished steel, brushed stainless, zinc, powder-coated metal (any RAL colour), glass, timber cladding, slate, plain clay tiles and limestone.
  - **Capture site reflections** gives mirror and glass finishes a reflection of the real site.
- **Shadows:** masses cast shadows onto the real scan (spark-shadow) and onto each other.
- All sizes are in millimetres. Duplicate, delete, undo, see-through mode, measure (M) and hide all (H) are on the palettes too.

**Output**
- **Render prompt:** writes a prompt describing the masses, materials and setting.
- **View pair:** saves two matching images from the current camera, the clean scan and the scan with massing, ready to give an image model.
- **Image:** saves the current view full screen.
- Saved pictures always show the whole scan at full size, with the edges of the massing smoothed.
- **Save / Open:** keeps the project as a `.json` file (masses, what has been removed or erased, settings). The healing is worked out again when the project is opened, from the view it opens in.
- **Model** (top bar): imports an **OBJ** or **FBX** model, for example a proposal drawn in CAD. Pick the model
  together with everything it points to in one go - the `.obj` with its `.mtl` and texture pictures, or the `.fbx`
  with its pictures (or drop them all on the window) - and it comes in with its colours, textures and
  transparency, lit and shadowed like the massing. In the Model panel: set the file's units and whether Z is up,
  turn it, lift it, and **Place by clicking** a spot in the scan. **Hide parts** lets you click individual meshes
  to switch them off; hidden ones are listed by name (click a name to bring it back) and **Show all meshes**
  brings back the lot. The project file remembers where each model stood and what was hidden, and puts it back
  when you import that file again.
- **Elevations** (top bar): splits the screen into four parallel views of the same spot, one from each side -
  **elev1, elev2, elev3 and elev4** - to crop and export to scale. Each has its own colour.
  - **Where they start.** The first time, MassSplat looks for the buildings in the scan (walls show up as flat
    splats standing upright, packed thick at wall height, where trees and hedges do not) and stands each elevation
    two metres in front of them, looking in: the building is drawn sharp, with the trees behind it as a backdrop
    rather than in the way. The crop runs from just under the ground to a metre and a half clear of the highest roof or chimney, and **Depth shown** is left
    empty, so everything behind the cut is drawn, however far back. If the 3D view was
    zoomed in on one part of the scan, it is that part they stand round. It is a best guess - a hedge or a garden
    wall can be taken for a building - and everything it sets can be changed, most easily in the plan.
  - **In a street** (or a lane or yard, scanned by walking through it) they start down the middle of it instead.
    MassSplat knows a street by two lines of wall facing each other with paving between them and nothing scanned
    behind. The views are turned so the street runs across the plan; elev1 and elev3 stand on its centre line and
    look at a frontage each, for its whole length. elev2 and elev4 are sections across the street, a quarter of the way
    in from each end. **Floaters** starts on "hide more", since a street scan is full of haze. Standing outside such a scan would only show the backs of buildings nobody captured.
  - **The plan** is a small box floating over the four views, showing the scan from above with each elevation's
    cut line in its colour, numbered, with an arrow for the way it looks. elev1 always looks from the top of the
    plan, elev2 from the right, elev3 from the bottom and elev4 from the left: the plan turns with the views, so
    once they are squared up to a building or a street, it lies square in the plan too. In the plan you can drag a
    line to move that elevation forwards, backwards or sideways, drag the dot at either end to set the left or
    right edge of its crop, and drag the cross to move the spot all four look at. The wheel zooms the plan,
    dragging empty space slides it, and a double-click fits everything again. Drag the box by its title; the
    buttons in the title make it large or fold it away. **Cut** in the title cuts the plan at head height, as a
    floor plan is, instead of looking down from above the roofs: it is switched on for you in a street, where
    the roofs were never scanned and the view from above is only haze. The box beside it sets how high the
    cut is, in metres above the bottom of the crop.
  - **Turn left / Turn right** (or the arrow keys) twist all four together, by the step you choose. **Align to a
    wall…** opens the plan large: click two points along a wall and the views turn the least they need to face it
    square on.
  - **Move centre**: while on, dragging in any view moves the spot all four look at. The wheel zooms all four.
  - **Erase**: while on, a click in any view deletes the Gaussian under the pointer (ringed in red first) and a
    drag rubs out one after another - for the last few strays that **Floaters** leaves. Only what that view shows
    can be picked: behind its cut and within Depth shown. The deleted ones are marked red at once and the views
    redraw without them. **Undo** (or Ctrl+Z) puts back the last click or drag; Esc switches Erase off.
  - Each view has its own cut: **Forward** steps it into the scene, past whatever stands in front, **Back** steps
    it out again (or type the distance). **Depth shown** is empty to start with: everything beyond the
    cut is drawn, however far. A number limits how far beyond the cut is drawn, which drops the distant
    background - but every gap between nearer things then shows white instead of what stands behind it.
  - View-dependent colour (the way a splat's colour changes with the angle it is seen from) is worked out as seen
    straight on, the way an elevation shows it. A 3D view works it out from the camera's position; in an elevation
    that would colour a tree off to one side, or foliage high above the camera, as if seen steeply from the side or
    from below - angles the capture rarely saw, where the colour is guesswork and often far too pale.
  - **Floaters** hides the scan's haze while the elevations are open: the big soft splats that stand in for sky
    and blur, and strays hanging in mid-air, which smear across rooflines and upper windows when seen square on.
    The brick, slate and glazing bars of a building are made of small splats packed close together, so they stay.
    Three strengths; nothing is removed from the scan, and it all comes back when you leave Elevations.
  - The dashed frame is the crop. Its top and bottom are shared, so all four come out the same height; left and
    right are set per view.
  - **Split X / Split Y** (top right of each view) cut that elevation's crop into equal pieces, side by side
    and/or one above another; the number beside each button is how many (2 to 60). Each piece is saved as its own
    picture, so a long street can be exported as, say, ten large pictures instead of one that is too big to draw.
    The pieces are all exactly the same size and join edge to edge with nothing lost or repeated: set side by side
    they are the same picture as the unsplit one.
  - **Export…** asks for a drawing scale and a resolution (or a height in pixels, which sets the resolution), shows
    the pixel size of each picture or piece, and saves the PNGs (or one ZIP of them) at full detail, on white,
    see-through, or the 3D view's background. The resolution is written into the files, so they place at true
    scale. Files are named like `scan-elev1-1to100.png`, and pieces `scan-elev3-x03of10-1to100.png` (counted from
    the left, and `y1` is the top row).
  - **Save splat…** (in the Elevations bar) saves the scan itself, as the elevations show it, to one `.spz` or
    `.ply` file.
    Floaters that are hidden are left out. Choose **Only what the elevations show** to keep just the splats inside
    any of the four crops - in front of that view's cut, no deeper than Depth shown, within its dashed frame - which
    takes one building or one street out of a larger scan as a clean splat of its own; or **The whole scan**. The
    box says how many splats each would hold. The file is level and to scale, in the same place as the original, and
    the scan you have open is not changed.
- **Plan** (top bar): splits the screen into two parallel views side by side - a **plan**, looking straight down,
  and a **ceiling**, looking straight up - to crop and export to scale. Both keep one orientation (the scan's -z at
  the top, +x to the right); the ceiling's picture is mirrored to match, as a reflected ceiling plan is.
  - **Lift and Drop** (at the foot of each view, or type a height) move that view's camera up and down, in steps of
    0.25 m (Shift: 1 m). The plan shows everything below its camera, so dropping it slices the scan lower, the way a
    floor plan is cut at head height; the ceiling shows everything above its camera. Each view cuts at its own
    height, so the plan can be cut at 1.2 m while the ceiling looks up from 2.7 m.
  - The first time, the views fit the scan: the plan's camera starts just above its highest splats, so everything
    shows, and the ceiling's halfway up. **Floaters** starts on "hide more", since haze smears over everything seen
    from above or below.
  - Wheel zooms both views together, dragging moves the centre they share, and the dashed frame is each view's crop.
    **Export…** asks for a drawing scale and a resolution, shows the pixel size of each picture, and saves the PNGs
    at full detail on white, with the resolution written into the files so they place at true scale. Files are named
    like `scan-plan-1to100.png` and `scan-ceiling-1to100.png`.
- **Perspective / Parallel** (top bar, or `P`): switches between an ordinary perspective view and a parallel one
  (no perspective - things do not get smaller with distance), from the same viewpoint, and back again.
- **Export .glb:** exports the massing for use in other 3D software.
- **Save splat:** writes the scan as you have edited it to one file - removed parts left out, healed
  patches, bulges, flattening and clone-brush strokes included. It is saved level, to scale and with the ground at
  zero, so it opens the same way in other splat viewers. **Save as** chooses the format:
  - `.spz` is compact, and most viewers read it.
  - `.ply` is the plain, uncompressed format Gaussian-splat programs were first written round, and nearly all of
    them read it (SuperSplat, Blender add-ons, Unreal and Unity plug-ins, training tools). Nothing is rounded off,
    so it is several times the size: about 100 bytes a splat, or 250 with the fullest view-dependent colour - a
    5-million-splat scan is over a gigabyte. The box says how big the file will be. It is written the usual way
    up for a `.ply` (y pointing down), with the view-dependent colour turned to match; opened again here it goes
    back exactly where it was.

---

## Running it

1. Open `index.html` in a current desktop browser (Chrome, Edge or Firefox). Keep the `css` and `js` folders next to it. A graphics card helps but is not essential.
2. It loads three.js, Spark and spark-shadow from the jsDelivr CDN, and the textures from GitHub, so it needs an internet connection.
3. Drop a splat on the page, or use **Choose file…** in the wizard.

To serve it locally instead of opening the file directly (some browsers restrict local files):

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000 in the browser.

It can also be hosted on GitHub Pages as it is: turn on Pages for the `main` branch (Settings, Pages) and open the address GitHub gives you.

---

## Keyboard

| Key | Tool | Key | Tool |
|---|---|---|---|
| Tab | Switch Splat / Model palette | V | Select, push / pull |
| S | Pick surface | D | Rectangle |
| R | Remove box | G | Draw on ground |
| B | Bulge (Shift+click to dent) | L | Line: footprint or split |
| F | Flatten | M | Measure |
| C | Clone brush | H | Hide all massing |
| X | Erase single Gaussians | | |
| [ ] | Brush radius | Q / E | Turn a mass |
| Ctrl+Z | Undo | Del | Delete |
| Shift (drawing) | Lock direction | Enter (drawing) | Apply typed size / close |
| Esc | Cancel | Double-click | Orbit round that point |
| P | Perspective / parallel view | | |

---

## Limits

- Footprints drawn with the line tool have flat roofs only.
- The line tool splits rectangular masses only, along a line parallel to an edge.
- Upright splits need a flat-roofed mass. Tilted masses cannot be split yet.
- Finding the ground on opening is a best guess. It can stand a scan on a wall when the scan is mostly one elevation with little ground and no sky or distant background in it, and a bare room can come in upside down. The buttons in the wizard put that right.
- Healing takes its colours from what is on screen when you press Process, so process from a view that shows the ground or wall round the thing you are removing.
- Tolerances for "upright" surfaces default to 2°. Real walls in scans are often rougher, so 10° may suit better (Settings).
- Bulge and flatten scan every splat on each click: about 0.3 s on a 0.8 million splat scan, slower on much bigger ones.
- The lighter drawing for big scans speeds up orbiting, panning, zooming and dragging. It does not speed up opening a scan or the tools above. The thinned-out copy is built in the background (a few seconds per million splats) when a scan is opened, and again after each edit to the scan. Until it is ready the whole scan is drawn.
- On screen, the edges of the massing are not smoothed (anti-aliased), because that slows the scan down a good deal. Settings has "Smooth edges on screen (slower)" to turn it on; it takes effect the next time the page is opened. Saved pictures are smoothed either way.
- The four elevations, their small plan, and the plan and ceiling views are still pictures, redrawn one after another whenever something changes, and
  always from the whole scan rather than the lighter copy, so that what you crop is what will be exported: a big
  scan takes a moment to catch up (and a good while without a graphics card). One exported picture can be at most 8,192 pixels a side (less on some graphics
  cards); a longer elevation has to be split into pieces. Pieces are drawn one at a time, so a large export takes
  a while, and a very large one is best saved as separate PNG files rather than one ZIP (the ZIP is put together
  in memory).
- An exported elevation can only be as sharp as the scan. Blown up beyond what the scan holds - a scan made from a
  drone, exported at 1:50 and 300 dpi, say - the individual splats start to show as fine bristles.
- A saved `.spz` stores view-dependent colour coarsely, so shading can differ very slightly from the original. A
  saved `.ply` keeps everything as it is, at several times the size.
- Imported models: `.obj` and `.fbx` only. A browser can only read the files you hand it, so textures have to be
  picked together with the model; `.tif` and `.psd` textures are not read. FBX files do not say which way is up
  reliably: tick "Z is up in the file" if a model comes in on its side. The model files are not stored in the
  project, only where they stood.
- Path-traced still renders and splat-matched lighting are not built yet.

---

## Working on it

**Files**

| File | What it holds |
|---|---|
| `index.html` | The page: toolbars, palettes, wizard, and the import map that pins the libraries |
| `css/masssplat.css` | All the styling |
| `js/masssplat.js` | All the behaviour, in sections marked `// ---------- Name ----------`. Loaded as an ordinary script (not `type="module"`) so the page still works when opened straight from disk |
| `CREDITS.md` | Third-party credits and licences |
| `LICENSE` | MIT |

Scans (`*.spz`, `*.ply`, `*.splat`, `*.ksplat`) are ignored by git, since they are large and may be client material. So are test frames, videos and images saved from the app.

**Dependencies**
- Library versions are pinned in the import map at the top of `index.html`: three 0.180.0, @sparkjsdev/spark 2.4.0, spark-shadow 0.1.1.
- Keep them pinned and update deliberately, since Spark's packed-splat format is written to directly by the bulge, flatten and remove tools.

**Scripting handle**

`window.MassSplat` is exposed for scripted testing (camera, controls, scene, masses, addMass, setMat and so on; `speed` and `lod` show what the lighter drawing is doing). Playwright scripts drive it for screenshots and videos.

**Ideas for what next**
- Polyline split
- Pitched roofs on drawn footprints
- Spatial index for faster sculpting
- A path-traced "Render still" button (three-gpu-pathtracer)
- Archicad IFC import for placing an existing proposal

---

## Credits and licences

| Part | By | Licence |
|---|---|---|
| [Spark](https://github.com/sparkjsdev/spark) splat renderer | World Labs Technologies | MIT |
| [three.js](https://github.com/mrdoob/three.js) | three.js authors | MIT |
| [spark-shadow](https://github.com/hh-hang/spark-shadow) | hh-hang | MIT |
| OBJ, MTL, FBX and TGA loaders, and [fflate](https://github.com/101arrowz/fflate) (reads FBX, writes the ZIP), all shipped with three.js | three.js authors; Arjun Barrett (fflate) | MIT |
| PBR textures: Rust008, Metal009, Metal032, WoodSiding007, RoofingTiles012A, RoofingTiles013A, Rock004 | [ambientCG](https://ambientcg.com) (served from a GitHub mirror) | CC0 |
| Test scan: `hornedlizard.spz` (used for testing, not kept in this repo) | [Niantic Labs, spz repo](https://github.com/nianticlabs/spz) | MIT |

Credits are also shown in the app (Credits, top bar). MassSplat itself is released under the MIT licence: see `LICENSE`.
