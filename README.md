<img src="assets/icon.svg" width="64" height="64" alt="">

# EPI readout explorer

An interactive training tool for the **Myths of basic EPI** series
([layerfmri.com/2025/09/19/epimyths](https://layerfmri.com/2025/09/19/epimyths/)).
It draws the EPI sequence and its readout gradients for any TE, matrix, FOV, bandwidth and gradient mode,
using the hardware limits of a 7T SIEMENS MAGNETOM Terra. The gradient system is selectable
(*Sequence* tab → *System*):

| System | Slew Fast | Slew Normal | Gmax (EPI) |
|---|---|---|---|
| Terra.X with W60 amplifiers | 250 T/m/s | 200 T/m/s | 42 mT/m |
| Terra with XR amplifiers (or Terra.X without W60) | 200 T/m/s | 160 T/m/s | 42 mT/m |
| Custom | any | any | any |

The ADC dwell-time grid (200 ns), gradient raster (10 µs) and acoustic resonances (1100/550/367 Hz) are
the same for every option.

What students can see for themselves:

1. **TE** – a longer TE does not change the readout; it only inserts a fill delay.
2. **Bandwidth ≠ 1/echo spacing** – 1/BW is the ADC duration; ES = T<sub>ADC</sub> + the ADC-off gap for the blip,
   shortened by ramp sampling.
3. **Maximum bandwidth** – at Gmax (42 mT/m) the readout samples less ramp, the echo spacing grows again, and
   BW<sub>max</sub> = γ̄·Gmax·Δx.
4. **Sparse bandwidths** – the pixel dwell time is an integer multiple of 200 ns, plus acoustic-resonance gaps
   (1100/550/367 Hz, f = 1/(2·ES)).
5. **Fast vs. Normal** – same Gmax, lower slew in Normal, so Normal needs a *higher* amplitude for the same BW.

The URL hash stores the protocol (e.g. `#te=25&n=128&fov=200&bw=1502&mode=FAST&r=3&sys=xr`; `sys` is `w60`, `xr` or `custom` with `sf`, `sn`, `gm`), so you can link to a
specific example.

## Android app

**Download:** [epi-readout-explorer.apk](https://github.com/layerfMRI/epi-readout-explorer/releases/latest/download/epi-readout-explorer.apk)
(all versions: [Releases](https://github.com/layerfMRI/epi-readout-explorer/releases)).

Open the file on the phone and allow installing apps from that source (browser or file manager). Android 8.0
or newer. The app bundles the same page, so it works offline and needs no permissions; the blog link opens in
the browser.

The APK is built by GitHub Actions (`.github/workflows/android-apk.yml`) from `android/`, a small WebView
wrapper that copies `index.html`, `css/`, `js/` and `assets/` into the APK. To publish a new version:

```bash
git tag v1.0.1 && git push origin v1.0.1    # builds, signs and attaches the APK to a release
```

Releases are signed with the key stored in the repository secrets (`ANDROID_KEYSTORE_B64`,
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`). Keep a backup of that keystore:
Android only installs an update over an existing app if it is signed with the same key.

## Files

- `index.html`, `css/style.css`, `js/app.js` – the page (no build step, no external libraries).
- `js/epi-model.js` – the physics model (also runs under Node).
- `tests/model.test.js` – sanity checks: `node tests/model.test.js`.
- `android/` – Android WebView wrapper; built in CI.

## Run locally

```bash
python3 -m http.server 8000   # then open http://localhost:8000
```

## Publish on GitHub Pages

Settings → Pages → *Deploy from a branch* → `main` / root. `.nojekyll` is included.

## Model

Hardware constants are at the top of `js/epi-model.js` (`SYSTEMS`). The readout design: shortest triangular
PE blip → the readout ramps through the blip and the rest of the ramp is sampled. The default (ep2d-like) logic
searches the 10 µs raster for the shortest echo spacing that keeps the moment 1/(γ̄Δx) under the ADC within
the slew rate and Gmax; at Gmax the flat top grows and less ramp is sampled. (The model also keeps a
closed-form SBBCleanEPI-style variant, `strategy: "ep3d"`, which rejects anything above Gmax; the page does
not expose it.) Echo spacings with f = 1/(2·ES) inside a resonance band are blocked. The excitation and prephasers are schematic. This is an educational approximation, not a scanner simulator.
