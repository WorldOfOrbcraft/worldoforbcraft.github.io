Fine shoreline tiles of this site (assets/coasts)

Data: GSHHG - Global Self-consistent, Hierarchical, High-resolution Geography Database, version 2.3.7 (2017-06-15),
by Paul Wessel (University of Hawaii) and Walter H. F. Smith (NOAA). https://www.soest.hawaii.edu/pwessel/gshhg/
Reference: Wessel, P., and W. H. F. Smith (1996), J. Geophys. Res., 101(B4), 8741-8743, doi:10.1029/96JB00104.
Ocean shorelines derive from WVS (World Vector Shoreline), lakes from CIA World Data Bank II, the Antarctic ice front
from Bohlander and Scambos (2007), as the GSHHG README describes.

License: GSHHG is distributed under the GNU Lesser General Public License, version 3 or later. These tiles are a
modified version of it and are distributed under the same license: see LICENSE.TXT (the GSHHG permission notice),
COPYING.LESSERv3 (LGPL-3.0) and COPYINGv3 (GPL-3.0, which the LGPL builds on). Provided "as is", without warranty.

Modifications (2026-12-17): the gshhs_h.b and gshhs_f.b polygons were cut into per-tile polylines (8 degree tiles for
high, 2 degree tiles for full resolution); each segment is kept in every tile its longitude/latitude box touches;
longitudes were normalised to [-180, 180]; GSHHG level 6 (Antarctic grounding line) was left out. Vertices are the
unchanged integer micro-degrees of the source. Format and per-file SHA-256 values: manifest.json and {h,f}/index.json.

Corresponding source: the unmodified archive https://www.soest.hawaii.edu/pwessel/gshhg/gshhg-bin-2.3.7.zip
(SHA-256 28600e8f7a08645aab43079326df6504212ec5ccb2b4bcf3b5f4f12ed60e82bc) and the build tool in tools/coasts of this
site's source repository; docs/fine-coasts.md gives the exact steps.
