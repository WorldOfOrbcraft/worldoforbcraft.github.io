# Sun and Moon lighting

`assets/lighting/earth.bin` (830,472 bytes, SHA-256
`d094a9cc824ceef36780278d3296afc4e2609cb07700e46dd0e8a8cb3f832b26`) is the Orbcraft Earth lighting pack. Read it with
`createEarthLighting` from Orbcraft `src/geodesy/earthLighting.ts`. For a UTC instant from 2000-01-01T01:00Z to
2050-12-31T23:00Z, the reader gives:

- the apparent geocentric directions of the Sun and the Moon in the Earth's body-fixed axes, east longitude and north
  latitude in degrees;
- the Moon's illuminated fraction;
- both distances.

Outside that range the reader throws `RangeError`.

Measured against CSPICE + ERFA truth at 20,000 instants, the maximum errors are 0.000003° for the Sun and 0.000004°
for the Moon. These figures include the effect of IERS observed and predicted UT1 up to 2027-12-17.

The positions are apparent places with light time and annual aberration. They are geocentric: they do not include
refraction, parallax or diurnal aberration. A day/night boundary drawn from them is the geometric terminator.

- **After 2027-12-17**, the true UT1 − UTC is unknown. The reader holds it at −0.2993 s, and each second of error
  moves longitudes by 0.0042°.
- **After 2027-06-30**, future leap seconds are unknown.

The details, the sources (JPL DE440s, IERS finals2000A retrieved 2026-12-17, ERFA 2.0.1.5, CSPICE N0067) and the
rebuild commands are in Orbcraft `docs/earth-lighting.md` and `tools/solar/lighting/README.md`. The pack is derived
from public JPL and IERS data. Cite JPL DE440 and the IERS when you publish results made with it.

To refresh the pack (after a new leap second, or to extend UT1), rebuild it with Orbcraft
`tools/solar/lighting/build.py` and a newer finals2000A, then replace this file and update the hash above.
