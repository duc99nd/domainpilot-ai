# Third-party notices

CareGuide AI is MIT-licensed. It depends on open-source packages under their own licenses; nothing is vendored into this repository.

## npm dependencies (production, all workspaces)

Generated with `pnpm -r licenses list --prod` on 2026-12-22:

| License                   | Packages |
| ------------------------- | -------- |
| MIT                       | 349      |
| Apache-2.0                | 44       |
| ISC                       | 33       |
| BSD-3-Clause              | 18       |
| Unlicense                 | 2        |
| LGPL-3.0-or-later         | 1        |
| MIT and ISC               | 1        |
| PSF-2.0                   | 1        |
| CC-BY-4.0                 | 1        |
| BSD-2-Clause              | 1        |
| EPL-2.0                   | 1        |
| BlueOak-1.0.0             | 1        |
| (AFL-2.1 OR BSD-3-Clause) | 1        |
| 0BSD                      | 1        |
| (MIT OR CC0-1.0)          | 1        |

Licenses that differ from the permissive majority:

- @img/sharp-libvips-darwin-x64 (LGPL-3.0-or-later)
- elkjs (EPL-2.0)
- caniuse-lite (CC-BY-4.0)
- argparse (PSF-2.0)
- graceful-fs (BlueOak-1.0.0)

`@img/sharp-libvips-*` is an optional native image library pulled in by Next.js; it is dynamically linked and distributed by its authors, not by this repository.

## Models and data

- **Embedding model (optional, downloaded at runtime):** `Xenova/multilingual-e5-small`, an ONNX conversion of `intfloat/multilingual-e5-small` (MIT). Only used when you run `pnpm ai:ingest --embeddings local`; it is cached under `.cache/` and not committed.
- **Database image:** `pgvector/pgvector:pg17` — PostgreSQL (PostgreSQL License) with the pgvector extension (PostgreSQL License).
- **Clinic, provider and knowledge-base content:** written for this project; entirely fictional. Phone numbers use the reserved-looking pattern `024-0000-xxxx` and addresses are invented.
