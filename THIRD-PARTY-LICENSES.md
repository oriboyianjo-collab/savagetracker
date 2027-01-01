# Third-party licenses

The PDF export in this app bundles three third-party assets. All of them are served from
this repository; nothing is loaded from a CDN or any external service.

## jsPDF 2.5.2

`jspdf.umd.min.js` — PDF generation in the browser.

- Upstream: https://github.com/parallax/jsPDF (npm package `jspdf`, version 2.5.2)
- License: MIT. The copyright notice is kept in the header of the bundled file.
- Copyright (c) 2010-2021 James Hall <james@parall.ax>, https://github.com/MrRio/jsPDF
- Copyright (c) 2015-2021 yWorks GmbH, http://www.yworks.com/

Permission is hereby granted, free of charge, to any person obtaining a copy of this
software and associated documentation files (the "Software"), to deal in the Software
without restriction, including without limitation the rights to use, copy, modify,
merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to the following
conditions:

The above copyright notice and this permission notice shall be included in all copies
or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR
THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Heebo

`Heebo.ttf` — Hebrew and Latin text face used when an exported document contains Hebrew.

- Upstream: Google Fonts, https://github.com/google/fonts/tree/main/ofl/heebo
- License: SIL Open Font License 1.1. The full license text is in `OFL-Heebo.txt`.
- Copyright 2014 The Heebo Project Authors (https://github.com/OdedEzer/heebo)

The font is redistributed under the OFL: it may be used, studied, modified and
redistributed freely, including bundled with this application, as long as it is not
sold on its own and any derivative keeps the same license.

## pdf.js 6.5.438 (Mozilla)

`pdf.mjs` and `pdf.worker.mjs` — rendering of an exported PDF inside the in-app viewer
(`pdf-view.html`). The app shell does not load them; the viewer page fetches them on demand.

- Upstream: https://github.com/mozilla/pdf.js, release `v6.5.438`, archive `pdfjs-6.5.438-legacy-dist.zip`
  (GitHub release). The GitHub release is the source of record: the npm package's `pdf.mjs` differs from
  it by one build UUID, so the vendored copies follow the release archive.
- Byte-identical to the release, no edits:
  - `pdf.mjs` — from `pdfjs-6.5.438-legacy-dist.zip` (GitHub release), `build/pdf.mjs`; sha256 `49f16195d418122d8f91a41da3361667fc7d34405d186860e1bb8af4683d6006`
  - `pdf.worker.mjs` — from `pdfjs-6.5.438-legacy-dist.zip` (GitHub release), `build/pdf.worker.mjs`; sha256 `8336aabf764cb08c818555a2fd2545e4fed10837146de927564875c93b3c4f83`
- License: Apache License 2.0. The full license text is in `pdfjs-LICENSE.txt`, copied
  unmodified from the release archive.
- Copyright 2012 Mozilla Foundation and contributors.
