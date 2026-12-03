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
| `LSPF` | libsidplayfp 3.1.1 (the engine of libsidplayfp-wasm 1.1.1); PSID loader `src/sidtune/PSID.cpp`, `src/psiddrv.cpp` | `732fa8ec8131fc75aafc2eaea583ddcdeea2a3cc` |
| `CC65` | cc65/cc65 | `cc3c40c54e51b2d9a22b63c85c418a2b11763377` (2026-05-19) |
| `ACME` | meonwax/acme, GitHub mirror of the ACME cross-assembler (release 0.96 series; `src/symbol.c`, `src/acme.c`, `docs/QuickRef.txt`); the maintained upstream is on SourceForge | `99fae48b1fc44a3fc25b84d51857d36c1d6967e1` (2019-02-19) |
| `OSCAR64` | drmortalwombat/oscar64 (local clone) | `f38a1f20acd0280ed65588cad5d71fcca52fa38d` (2026-09-06) |
| `SD2IEC` | sd2iec (Commodore IEC device firmware), cited only for its parsing of DOS commands | `98e9b61bdd0230b89935d3cad074cacca1a15f24` (2025-12-11) |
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
| `DOS1541` | 1541 DOS 2.6 ROM, VICE `DRIVES/dos1541-325302-01+901229-05.bin` (16 KB, mapped at $C000) | `d1d45afb46fd4e2b48d93ca367b889d75654a3b7acf73044e51f6d880c09369e` |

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
| `VIC-AUG` | Christian Bauer, *The MOS 6567/6569 video controller (VIC-II) and its application in the Commodore 64*, 1996 | text revision of 1996-08-28; `vic-ii.txt` from zimmers.net, SHA-256 `073fc5cd3572878edb9c7756809f7159d548fa76f9c27d054a58c9623af566e3` |
| `6581-DS` | MOS 6581 SID data sheet, 1982 | |
| `6526-DS` | MOS 6526 CIA data sheet, 1982 | |
| `6510-DS` | MOS 6510 data sheet, 1982 | |
| `HVSC-SID` | *SID file format description* (`C64Music/DOCUMENTS/SID_file_format.txt`), High Voltage SID Collection | file SHA-256 `b89a78d3c1d90d0b8c6b4cfd2001be026ad6c2c31b73cdbab857c627a60779f0`; describes PSID/RSID versions 1 to 4 |
| `HVSC-SL` | *Songlength database* description (`C64Music/DOCUMENTS/Songlengths.faq`), High Voltage SID Collection | file SHA-256 `a320c82db14efc54e9a3f24dbf67229c2063d5ede2fed2183fb27e8ec48c0755` |
| `UCI-SDK` | barryw/ultimate-uci-sdk, third-party SDK for UCI; cited only for its licence | GitHub API `license.spdx_id` = MIT, read 2026-12-03 (pushed 2026-10-25) |
| `VIC-AUG-2024` | Christian Bauer, *The MOS 6567/6569 video controller (VIC-II) and its application in the Commodore 64*, same article as `VIC-AUG`, later text revision (section numbers as in `VIC-AUG`) | text revision of 2024-09-29; file SHA-256 `ed558b2480638b153d0ead4726b8b675e4a0b945f2ab4d37c17a3d892cf00828` |
| `KICKASS` | Mads Nielsen, *Kick Assembler Reference Manual* (`https://theweb.dk/KickAssembler/KickAssembler.pdf`; the manual does not state the assembler version it covers, 5.x) | file SHA-256 `c3077b29e3db16694c173ed4bfa4c9001a200d160d11e3fc9b717c6796c66c2b`, fetched 2026-12-03 |
| `EXO` | Exomizer 2.0 manual `exo20info.txt` and `exodecrs/exodecrunch.s`, read from the unofficial GitHub mirror thesodadev/exomizer (the same mirror has `exo31info.txt`, release notes for 3.1 only) | mirror commit `d748ae4c4248b8c5a055394f5d1af1742c874ab0` |
| `CC1541` | cc1541 README (D64/D71/D81 image tool, MIT licence), read from the GitHub mirror TrantorHF/cc1541 (the author's repository is on Bitbucket) | GitHub API `license.spdx_id` = MIT and README read 2026-12-03 |
| `GH-REPOS` | GitHub REST API `repos/<owner>/<repo>` (`license.spdx_id`, existence) and the repositories' LICENSE/README files, for the licences and URLs in `data/gamedev/references.md` | read 2026-12-03 |
| `CSDB` | CSDb release pages `https://csdb.dk/release/?id=<n>` (page title: name, author, year), for the surveyed Ultimate releases | read 2026-12-03 |
