# Tray maker

A web page that generates 3D-printable storage trays. You enter the finished size, draw the compartments, and download STL files. If the tray is larger than your printer's bed, it is cut into pieces that join with dovetails.

Everything runs in the browser. There is no server and nothing is uploaded.

## Use it

Download [`tray-maker.html`](tray-maker.html) and open it in a browser. It is one self-contained file and works offline.

1. **Finished tray:** enter the width, length and height.
2. **Your printer:** enter the bed width, bed depth and maximum height. The tray gets joints only if it does not fit the bed, as drawn or turned a quarter turn.
3. **Compartments:** drag on the top view to draw a rectangular bin, or click to place a round hole. Each can have its own depth. You can also fill the tray with bins, split a bin into a grid, or turn a bin into a grid of holes.
4. **Joints:** amber markers show where the tray is cut. Drag one to move a joint.
5. **Result:** check the 3D preview, then save one STL per piece or all of them as a zip.

Print each piece the way it sits in its file, open side up, with supports off. The page lists the order to assemble the pieces in; each one is lowered straight down so its dovetails drop into the sockets.

## Things to know

- **Fit:** the dovetail is a tight press fit. Its default clearance of 0.08 mm was tuned on one printer (Flashforge Adventurer 5M Pro). Print a small two-piece tray first, and change "Dovetail clearance" under "Walls and fit" if it is too tight or too loose on yours.
- **Joint walls:** each cut needs a wall 11.2 mm thick to hold the dovetails, so compartments next to a cut lose that space.
- **Bins across a joint:** a bin that spans two pieces stays open if it is wide enough; otherwise the joint wall divides it and the page warns you.
- **Round holes:** a hole cannot sit on a joint.
- **Not included:** lids.

## Build from source

Needs Node.js 16 or later.

```
npm install
npm run build
```

This bundles `src/` into `tray-maker.html`.

| File | What it does |
|---|---|
| `src/plan.js` | Layout rules: where the cuts and dovetails go, and the warnings |
| `src/geom.js` | Builds the solids with Manifold |
| `src/app.js` | The page: top-view editor, settings, result panel |
| `src/viewer.js` | 3D preview with three.js |
| `src/files.js` | STL and zip export |
| `src/index.html` | Page template and styles |

## Third-party software

The built page includes three.js and Manifold. See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## License

[MIT](LICENSE). The bundled libraries keep their own licenses, listed in the notices above.
