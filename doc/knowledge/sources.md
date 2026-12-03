# Source register

Codes used in evidence (`src:<code>:...`, `rom:<code>:...`, `ref:<code>:...`).
A pinned revision or hash identifies exactly what was read. When a newer
revision is read, add a new code rather than changing an existing one, so old
evidence stays reproducible.

## Source code

| Code | Source | Revision |
|---|---|---|
| `1541U` | GideonZ/1541ultimate (firmware and gateware of U2 family, U64 family, C64U) | `8094c1661e492b82603607576c771bbf354ca039` (2026-12-03) |
| `1541U-700C` | same repository, revision cited by documents written before 2026-12-03 | `700c7f2fab0b7d52da418d21f0c2e65e99725805` (2026-11-13) |
| `1541U-3.15a` | same repository, tag `v3.15a` (firmware 3.15a, 2026-09-12); read only to state what released firmware does or lacks | `dddd29b25d64c79d3a8cab95d8b86e1f8cafb816` |
| `VICE` | VICE 3.10 release source, `vice-3.10.tar.gz` | SHA-256 `8e5bac18cbcb9f192380ad3ef881f8790f5b75c41d7b3da65d831985d864d6d1` |
| `SIDWAVE` | sidwave npm package (source of `data/sound/sidwave.md`) | 0.10.0 |
| `CC65` | cc65/cc65 | `cc3c40c54e51b2d9a22b63c85c418a2b11763377` (2026-05-19) |
| `BRIDGE` | this repository; cite only for C64 Bridge behaviour (`design`) | the commit that changes the registry row |

The top-level FPGA design of the U64 family and the C64U firmware are not
public. Facts that depend on them are measured (`physical`), never cited.

## ROM images

| Code | Image | SHA-256 |
|---|---|---|
| `BASIC` | BASIC V2 901226-01 | `89878cea0a268734696de11c4bae593eaaa506465d2029d619c0e0cbccdfa62d` |
| `KERNAL-03` | KERNAL 901227-03 (C64 and C64C from 1983) | `83c60d47047d7beab8e5b7bf6f67f80daa088b7a6a27de0d7e016f6484042721` |
| `KERNAL-02` | KERNAL 901227-02 | `675cf19a3e04bf68e41cc7a9010b353e51845ed9069db65496c52b79f1e1385f` |
| `CHARGEN` | character generator 901225-01 | `fd0d53b8480e86163ac98998976c72cc58d5dd8eb824ed7b829774e74213b420` |

The images ship with VICE. They are not committed; tests use facts extracted
from them into `test/fixtures/knowledge/rom-facts.json`, which records these
hashes, and `npm run knowledge:fixtures` regenerates and compares the extract
where the images are installed.

## Publications

| Code | Publication | Identification |
|---|---|---|
| `MAP64` | Sheldon Leemon, *Mapping the Commodore 64*, COMPUTE! Books, 1984 | PDF SHA-256 `879aa5ea7a3629f53b2184f902bd0d9c98e009566556934c1ba98f2b89d3b92f` |
| `PRG` | *Commodore 64 Programmer's Reference Guide*, Commodore, 1982 | page numbers of the first edition |
| `U-DOCS` | GideonZ/1541u-documentation (official Ultimate documentation) | `2da134b31b548c56647ebcccf7ef9100cd155ee1` |
| `VIC-AUG` | Christian Bauer, *The MOS 6567/6569 video controller (VIC-II) and its application in the Commodore 64*, 1996 | text revision of 1996-08-28 |
| `6581-DS` | MOS 6581 SID data sheet, 1982 | |
| `6526-DS` | MOS 6526 CIA data sheet, 1982 | |
| `6510-DS` | MOS 6510 data sheet, 1982 | |
| `UCI-SDK` | barryw/ultimate-uci-sdk, third-party SDK for UCI; cited only for its licence | GitHub API `license.spdx_id` = MIT, read 2026-12-03 (pushed 2026-10-25) |
