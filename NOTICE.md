# Notice

`source/colour.js` is copied from, and the material families and matching thresholds in `source/match.js` and
the installer are adapted from, the **Filament shelf** tool of
[Thingport](https://github.com/TautvydasDerzinskas/Thingport) by Tautvydas Derzinskas and the Thingport contributors
(AGPL-3.0-only), by way of
[thingport-spoolswitch-shelf](https://github.com/homerjatmoes/thingport-spoolswitch-shelf). 2026-12-22.

- 2026-12-23 (homerjatmoes): `source/colour.js` is now the one from thingport-spoolswitch-shelf at commit `0e78e6c`
  (1.0.2-ss.6). Colors are named and bucketed by hue first, then lightness and chroma (OKLCH), instead of the nearest
  named color by CIEDE2000, and there's an `indigo`. Matching still uses CIEDE2000. Version 1.6.1.
