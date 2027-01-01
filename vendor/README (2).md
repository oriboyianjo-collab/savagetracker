# Bundled libraries (export PDF)

| file | what | version | license | size |
| --- | --- | --- | --- | --- |
| `jspdf.umd.min.js` | jsPDF, PDF generation in the browser | 2.5.2 | MIT (see the header in the file) | 357 KB |
| `Heebo.ttf` | Heebo, Hebrew + Latin text face | Google Fonts, variable weight build | SIL Open Font License 1.1 (`OFL-Heebo.txt`) | 119 KB |

Both are served from this repository. Nothing is loaded from a CDN or any external service.
`export-pdf.js` loads jsPDF on the first export, and the font only when the document contains Hebrew.
