# Ready to print

A [Thingport](https://github.com/TautvydasDerzinskas/Thingport) tool that looks at the filament loaded in all your
printers and lists the models in your library you can print with it, or finds models by any color you pick. It reads what's loaded from
[SpoolSwitch](https://github.com/homerjatmoes/spoolswitch) (Spoolman).

![The One color away tab, with sample models](docs/one-color-away.png)

<sub>Sample models and spools.</sub>

## Install or update

1. An admin turns on **Administration → Tools → Users' own tools** once.
2. Open Thingport, signed in, then the developer console (F12 → **Console**).
3. Paste this line and press Enter (or paste the whole of `install/install-in-browser.js`):
   ```js
   fetch("https://raw.githubusercontent.com/homerjatmoes/thingport-ready-to-print/main/install/install-in-browser.js").then(r => r.text()).then(eval)
   ```
   The line needs this repository to be public. Enter your SpoolSwitch address(es),
   comma-separated and tried in order. Thingport's server makes the request, so it's the server that must reach them.
4. Reload. **Ready to print** is on the Tools page.

SpoolSwitch must have `GET /api/state` and `GET /api/export/spools`. A login in front of it blocks the tool.

## What the tabs mean

- **Ready**: everything it needs is loaded, on one printer or with its plates over several.
- **One color away**: exactly one spool has to be loaded, and you have it. Exact colors are listed first, then close
  ones. It names the spool, where it is, the slot to put it in and up to two other spools that would do.
- **Load 2 or more**: the same, with more spools to load.
- **Missing a color**: no spool you have will do, or a plate has more colors than a printer has slots.
- **No color info**: no 3MF says which colors it uses. STLs are always here.

Click a printer to leave it out; its spools still count as inventory. Each pair of dots is the color the print wants
and the color in that slot.

## By color

Pick one or more colors, from the spools you have or any other, and optionally a material:

- **Exact color** and **Close color**: models with at least one filament in it. With several colors picked, choose
  whether a model has to use any or all of them.
- **No color**: STLs and other files that name none.

Clear, tinted, dual-color and gradient spools are there to pick too. They match models you've set to them in **Edit
colors**, and show every no-color model as it would look, a gradient running up it.

Close and no-color models are shown in your color. A model with no color, or a single one, is Thingport's own gray
render, tinted. One with several is drawn from its 3MF with only the close filament changed. 3MFs over 20 MB wait for
**Show in my color**. Very dark colors are drawn slightly lighter so the shape shows.

![Models with a close color, drawn in the picked one](docs/by-color.png)

## Setting colors yourself

Where Thingport has a model's colors wrong, or has none, click **Edit colors** or **Set colors** on its card. Give each
filament another color and material, by hand or from your spools, add ones that are missing and remove ones it doesn't
use. This tool then uses yours for matching, plates and pictures, and marks the card **Colors set by you**. **Use
Thingport's colors** undoes it. The model, its file and Thingport's own page aren't changed.

![Setting a model's colors](docs/set-colors.png)

## Several plates

Each plate of a 3MF is matched on its own, so plates can go to different printers. Each says which other printers could
print it right now. A spool loaded for one plate is used for the others that need it. Where a swap takes out a spool
another plate uses, it says which plate to print first. This needs a 3MF that says which filaments each plate uses,
which is usually a sliced one; the card says so when it doesn't.

## How it matches

- The material family must be the same (PLA Matte and PLA Silk both count as PLA).
- Colors use CIEDE2000: up to 6 is exact, up to 15 is close, as in Thingport's Filament shelf.
- Color names ("navy", "indigo") are only labels and never decide a match. They go by hue first, as in the
  [Filament shelf fork](https://github.com/homerjatmoes/thingport-spoolswitch-shelf), so blues stay blue.
- Every filament gets its own slot. Two spools claiming one slot are ignored until that's fixed.
- A spool with no color in Spoolman, only counts under **Any colors**. A dual-color or gradient one also
  matches a filament you set to it in **Edit colors**.
- The inventory is every active spool, on a shelf or in another printer. Shelf spools are suggested first.
- A see-through spool (its color has an opacity in Spoolman, 0 for clear) is none of the solid colors. It matches a
  filament you set to **Clear** in **Edit colors**, as print files can't say that, or anything under **Any colors**.
- Spools named dual, rainbow, gradient and so on that have fewer than two colors in Spoolman are listed in a note at
  the top: until their filament is set to multicolor there, they pass for a plain color.
- A spool with less left than the print takes is still listed, with a warning.
- It doesn't check bed size, nozzle size or which printer a profile was sliced for.

The first run reads every model that has a 3MF once; later runs read only new and changed ones. It changes nothing in
SpoolSwitch, Spoolman, the printers or your models. **Read them now** asks Thingport to fill in print profiles it
hasn't read yet, which can contact the site a model came from.

## Building

Edit `source/`, `tool.html` or `locales/`, then `node source/build.mjs` and `node --test source/test.mjs`.

## License

AGPL-3.0-only. See `LICENSE` and `NOTICE.md`.
