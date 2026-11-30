# Fixtures

## Real SEC excerpts (frozen, original HTML markup of the relevant blocks)

Cut by `../make_fixtures.py` from the full files fetched with User-Agent "SavageTracker Savtra12@gmail.com" at 1 request/second.

| fixture | source | accession | source file sha256 |
|---|---|---|---|
| crwv_ex991.html | CoreWeave Q3 2026 8-K EX-99.1 | 0001769628-26-000461 | fae9713196471e031c8f1524858c2ba3eaa4fd8981a9a419e867a33dfb2e6b97 |
| crwv_10q.html | CoreWeave Q3 2026 10-Q, only the customer-contract paragraph (Meta, OpenAI) | 0001769628-26-000465 | 3137fc65091937104aa213a05a6461b9f258e8103927bb0ab5cc3aa33837fc46 |
| teva_ex991.html | Teva Q3 2026 8-K EX-99.1 | 0001171843-26-007054 | 06550a464b8588ff4070a67521a1f5122c5a9c3308d2ef3d1c43feebf85dcea2 |

The 2.4 MB 10-Q is not committed. Tests never contact the SEC.

## Synthetic

bank.html, retailer.html, saas.html, headline_only.html and layout_regions.html are synthetic one-paragraph texts written for the template and edge-case tests. They are not SEC text.
