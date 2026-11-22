<img src="assets/icon.svg" width="64" height="64" alt="">

# EPI readout explorer

An interactive training tool for the **Myths of basic EPI** series
([layerfmri.com/2025/09/19/epimyths](https://layerfmri.com/2025/09/19/epimyths/)).
It draws the EPI sequence and its readout gradients for any TE, matrix, FOV, bandwidth and gradient mode,
using the hardware limits of a 7T SIEMENS MAGNETOM Terra.X.

What students can see for themselves:

1. **TE** – a longer TE does not change the readout; it only inserts a fill delay.
2. **Bandwidth ≠ 1/echo spacing** – 1/BW is the ADC duration; ES = T<sub>ADC</sub> + the ADC-off gap for the blip,
   shortened by ramp sampling.
3. **Maximum bandwidth** – at Gmax = 42 mT/m the readout samples less ramp, the echo spacing grows again, and
   BW<sub>max</sub> = γ̄·Gmax·Δx.
4. **Sparse bandwidths** – the pixel dwell time is an integer multiple of 200 ns, plus acoustic-resonance gaps
   (1100/550/367 Hz, f = 1/(2·ES)).
5. **Fast vs. Normal** – same Gmax, 80 % slew in Normal, so Normal needs a *higher* amplitude for the same BW.

The URL hash stores the protocol (e.g. `#te=25&n=128&fov=200&bw=1502&mode=FAST&r=3`), so you can link to a
specific example.

## Files

- `index.html`, `css/style.css`, `js/app.js` – the page (no build step, no external libraries).
- `js/epi-model.js` – the physics model (also runs under Node).
- `tests/model.test.js` – sanity checks: `node tests/model.test.js`.

## Run locally

```bash
python3 -m http.server 8000   # then open http://localhost:8000
```

## Publish on GitHub Pages

Settings → Pages → *Deploy from a branch* → `main` / root. `.nojekyll` is included.

## Model

Hardware constants are at the top of `js/epi-model.js` (`TERRA_X`). The readout design: shortest triangular
PE blip → readout ramps through the blip, all remaining ramp is sampled → amplitude raised to keep the
moment 1/(γ̄Δx) under the ADC → at Gmax, ramp sampling is reduced (ep2d-like) or the protocol is rejected
(strict option) → echo spacings with f = 1/(2·ES) inside a resonance band are blocked. The excitation and
prephasers are schematic. This is an educational approximation, not a scanner simulator.
