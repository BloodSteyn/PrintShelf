# Printshelf

A local-first library for downloaded 3D-printing models, with an MCP server so
agents can help catalogue and import. Everything stays on this computer; source
folders are indexed in place and a scan never renames, moves or uploads a file.

![Library grid with the detail panel open](docs/screenshots/library.png)

| 3D viewer | Duplicate finder |
| --- | --- |
| ![3D viewer showing a multi-part 3MF project](docs/screenshots/viewer.png) | ![Duplicate finder listing exact copies and identical geometry](docs/screenshots/duplicates.png) |

### Wind tunnel

Put any model in a wind tunnel, right in the 3D viewer. The air is simulated
live on your graphics card, around the model's real shape. It is a toy, not
engineering data.

![Wind tunnel, Laser style: green smoke lines flowing over a model](docs/screenshots/wind-tunnel-laser.png)

| Smoke | CFD |
| --- | --- |
| ![Smoke style: white smoke streams breaking up behind the model](docs/screenshots/wind-tunnel-smoke.png) | ![CFD style: lines coloured by speed, model coloured by pressure](docs/screenshots/wind-tunnel-cfd.png) |
| **Neon** | **Ink** |
| ![Neon style: glowing blue lines that turn orange in swirling air](docs/screenshots/wind-tunnel-neon.png) | ![Ink style: rainbow dye mixing behind the model](docs/screenshots/wind-tunnel-ink.png) |

Turn the flow on its side with **Flat**, and it spreads out around the model
like a wake on water:

![Neon style laid flat: glowing lines sweep around a jet ski and swirl behind it](docs/screenshots/wind-tunnel-neon-flat.png)

| Laser, flat | Smoke, flat |
| --- | --- |
| ![Laser style laid flat: green lines part around a jet ski, with a bright stripe along its hull](docs/screenshots/wind-tunnel-laser-flat.png) | ![Smoke style laid flat: white smoke streams around a jet ski and curls up behind it](docs/screenshots/wind-tunnel-smoke-flat.png) |

## Run

    npm install
    npm start          (or double-click Printshelf.cmd)

Add the folders that hold your models with **Sources → +**, or drop a folder on
the window. `npm run samples` writes a small test library to `./samples`.

## What it does

- **Library**: thumbnails for STL, 3MF, OBJ, PLY, GLB/GLTF and FBX; slicer
  previews from 3MF, G-code and binary G-code; SVG, DXF, LightBurn and xTool
  previews; photos, PDFs and readmes kept next to their model.
- **Archives as folders**: ZIP and TAR natively, 7z and RAR through 7-Zip.
  Every model inside gets a thumbnail; opening one extracts only that entry.
- **Viewer**: orbit, pan, zoom, preset views, wireframe, and a neutral gray mode
  for models with very dark colours. Multi-part Bambu/Orca 3MF projects load
  with every part in place and per-part filament colours.
- **Wind tunnel**: five styles (Laser, Smoke, CFD, Neon, Ink), all drawn from the
  same simulated air. See [Using the wind tunnel](#using-the-wind-tunnel).
- **Assembled view**: switch a Bambu/Orca 3MF between **Plate** and
  **Assembled** (the assembly layout saved in the file). For loose STL, OBJ or
  PLY parts, select them, or open their folder, and choose **View together**:
  parts exported from one assembled model line up by themselves. **Parts**
  shows or hides each one. Printshelf uses saved positions and never guesses
  how parts fit; it says so when they don't look assembled (an estimate).
- **Organise**: search, tags (with one-click clearing of the tag filter),
  collections, favourites, creator / licence / source URL, notes, printed
  status, print queue. The details panel can stay open while you browse.
- **Duplicates**: same bytes → same mesh in another format → moved, rotated,
  rescaled or re-meshed → archives already unpacked → duplicate folders.
  Certain matches clean in bulk (to the Recycle Bin, one copy always stays);
  likely ones wait for you (C = same, N = different).
- **Slicer hand-off**: installed slicers are detected; drag cards into any app.
- **Local AI** (Settings → Local AI): Ollama or any OpenAI-compatible endpoint.
  A vision model describes and tags from thumbnails; an embedding model
  (e.g. `ollama pull nomic-embed-text`) enables search by meaning.

## Using the wind tunnel

Open a model and click **Wind tunnel**. The wind blows from left to right.

- **Wind**, **Swirl** and **Lines** change the air speed on screen, how lively
  the air is, and how many lines or smoke streams there are. **Slice** moves
  them across the model (Laser, Smoke and Neon).
- **Rotate** turns the lines, smoke or laser sheet around the wind while the
  model stays put. **Upright** runs the sheet along the middle of the model;
  **Flat** lays it across the width, which looks best from above (**Top**).
  **Slice** then moves a flat sheet up and down.
- **Height** and **Width** stretch the flow (Smoke and Neon): 0 is normal and
  100 fills the tunnel. Height runs along the sheet and Width makes it thicker,
  so both turn with Rotate. Width adds more streams.
- **Turn**, **Roll** and **Tilt** position the model while the air reacts. The
  **90°** buttons stand up models that were laid down for printing. If a model
  faces backwards, click the 90° **Turn** button twice.
- **Part** picks one item from a 3MF plate that holds several.
- **Floor** stands the model on the ground; switch it off to let it fly.
- **Pause** freezes the air, but you can still move the camera.
- **Default** resets Wind, Swirl, Lines, Slice, Rotate, Height and Width. The
  model stays as you turned it, and the style, Part, Floor and Detail are kept.
- **Detail** sets how fine the simulation is. Start on Low with a less powerful
  graphics card. The tunnel needs one that supports floating-point textures
  (WebGL2), and has only been tested on an RTX 3080 Ti.

The km/h figure only sets how fast the air moves on screen. Very thin parts are
thickened slightly and hidden hollows count as solid, so do not use it to
compare real designs.

## Agents (MCP)

The app serves a loopback-only API (random port + token in `api.json` in its
data folder). `mcp/server.js` is a stdio MCP server that bridges to it and
starts the app if it is not open.

    claude mcp add printshelf -- node "<this folder>/mcp/server.js"

Claude Desktop / other clients:

    "printshelf": { "command": "node", "args": ["<this folder>/mcp/server.js"] }

Tools: library_stats, search_models, get_model, get_thumbnail, list_tags,
list_collections, list_folders, add_tags, remove_tags, set_details,
add_to_collection, remove_from_collection, print_queue_list / add / update,
import_from_url, import_file, list_pending_imports, rescan_library,
find_duplicates, ai_status, ai_tag. Agents cannot delete or move existing files.

### Importing from a URL

- A direct file link is downloaded into the import folder
  (`<import folder>/<site>/<model>/`) with its source URL recorded.
- A model page or a site that needs sign-in (MakerWorld, Printables, Patreon)
  returns `waiting_for_download`: the page title and creator are saved, and the
  next model or archive that lands in the inbox folder (your Downloads folder by
  default) within 15 minutes is moved into the library with those details. The
  agent can click Download in your signed-in browser, or call `import_file`.

## Layout

    src/main      Electron main process: database, scanner, archives, duplicates,
                  importer, AI, slicers, local API
    src/renderer  UI, 3D viewer, hidden thumbnail worker, mesh loaders;
                  flow.js (air-flow solver) and windtunnel.js (styles, controls)
    mcp/server.js MCP bridge (stdio)

Data (database, thumbnails) lives in `%APPDATA%/Printshelf`. Set
`PRINTSHELF_DATA` to use another folder.

## Licence

MIT. See [LICENSE](LICENSE).
