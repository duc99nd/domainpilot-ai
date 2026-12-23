# Third-party notices

DomainPilot AI is MIT-licensed. It depends on open-source packages under their own licenses; nothing is vendored into this repository.

## npm dependencies (production, all workspaces)

Generated with `pnpm -r licenses list --prod` on 2026-12-23:

| License                   | Packages |
| ------------------------- | -------- |
| MIT                       | 277      |
| Apache-2.0                | 32       |
| ISC                       | 18       |
| BSD-3-Clause              | 16       |
| LGPL-3.0-or-later         | 1        |
| PSF-2.0                   | 1        |
| CC-BY-4.0                 | 1        |
| BSD-2-Clause              | 1        |
| (AFL-2.1 OR BSD-3-Clause) | 1        |
| 0BSD                      | 1        |
| (MIT OR CC0-1.0)          | 1        |

Licenses that differ from the permissive majority:

- @img/sharp-libvips-darwin-x64 (LGPL-3.0-or-later)
- caniuse-lite (CC-BY-4.0)
- argparse (PSF-2.0)

Development tools, among them `js-tiktoken` (MIT) for the token tests, are not part of this list.

`@img/sharp-libvips-*` is an optional native image library pulled in by Next.js; it is dynamically linked and distributed by its authors, not by this repository.

## Models and data

- **Embedding model (optional, downloaded at runtime):** `Xenova/multilingual-e5-small`, an ONNX conversion of `intfloat/multilingual-e5-small` (MIT). Only used when you run `pnpm ai:ingest --embeddings local`; it is cached under `.cache/` and not committed.
- **Database image:** `pgvector/pgvector:pg17` — PostgreSQL (PostgreSQL License) with the pgvector extension (PostgreSQL License).
- **Clinic, provider and knowledge-base content:** written for this project; entirely fictional. Phone numbers follow the made-up pattern `024-0000-xxxx`, and addresses are invented. The products and store policies are fictional as well.
