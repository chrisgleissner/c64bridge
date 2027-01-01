# Source register

Codes used in evidence (`src:<code>:...`, `rom:<code>:...`, `ref:<code>:...`).
A pinned revision or hash identifies exactly what was read. When a newer
revision is read, add a new code rather than changing an existing one, so old
evidence stays reproducible.

## Source code

| Code | Source | Revision |
|---|---|---|
| `1541U` | GideonZ/1541ultimate (firmware of the U2 and U64 families, the public base of the C64U firmware; FPGA sources except the U64-family top level) | `8094c1661e492b82603607576c771bbf354ca039` (2026-12-03) |
| `1541U-700C` | same repository, revision cited by documents written before 2026-12-03 | `700c7f2fab0b7d52da418d21f0c2e65e99725805` (2026-11-13) |
| `1541U-3.15a` | same repository, tag `v3.15a` (firmware 3.15a, 2026-09-12); read only to state what released firmware does or lacks | `dddd29b25d64c79d3a8cab95d8b86e1f8cafb816` |
| `1541U-ea0ec543` | same repository, the master merge of pull request 1041 (2026-11-09); the build that the bench Ultimate 64 Elite ran for the physical runs of 2026-12-03 (section "Firmware builds") | `ea0ec5432cf8f097561a3134c03c03903bbf4426` |
| `1541U-125B` | same repository, the master merge of pull request 1016 (2026-12-04), read for `OPEN_UDP_LOCAL` and the READ_SOCKET code after it | `125b90bdc051c6bc43073eb40affdef809e69308` |
| `1541U-1223` | same repository, head of pull request 1223 (branch `feature/wifi-stream`, open), read for the Wi-Fi streams, the stream list and the screenshot call | `4c498fcc47073411ef5806fc24cd039baca4bac0` (2026-12-25) |
| `1541U-3.11` | same repository, tag `v3.11`; read only for the READ_SOCKET receive timeout of older firmware (lwIP 1.4.1 in `software/lwip-1.4.1`) | `f283e1ec2c18b4d684f9d595767f089b8fa26f37` |
| `1541U-3.12` | same repository, tag `v3.12`; as above | `2a97c79e91258826e1b85cb3ec57ffa7ffba3284` |
| `1541U-3.12a` | same repository, tag `v3.12a`; as above | `c8bf2f826fb47c6d7caec4395e1218855dea6b58` |
| `LWIP-FBD` | GideonZ/lwip, the `software/lwip` submodule of tag `v3.12` | `fbd597e4500bbd51c8872f1ab11e50dba075f291` |
| `VICE` | VICE 3.11 release source, `vice-3.11.tar.gz` | SHA-256 `e1a01e74b277e651b18a15a51d9a9c635bc976ce76ce678ca0009a1739250c96` |
| `SIDSOURCE` | sidsource npm package (source of `data/sound/sidsource.md`); paths and lines are those of the package files (`node_modules/sidsource/...`), not of the generated copy in this repository, which adds the C64 Bridge addendum | 0.19.0 |
| `LSPF` | libsidplayfp 3.3.0 (the engine of libsidplayfp-wasm 1.3.0, with libresidfp 1.3.1); PSID loader `src/sidtune/PSID.cpp`, `src/psiddrv.cpp` | `3531a6847dc75eb7c1dd2df7e5c80afa2cb37331` |
| `CC65` | cc65/cc65 | `cc3c40c54e51b2d9a22b63c85c418a2b11763377` (2026-05-19) |
| `ACME` | meonwax/acme, GitHub mirror of the ACME cross-assembler (release 0.96 series; `src/symbol.c`, `src/acme.c`, `docs/QuickRef.txt`); the maintained upstream is on SourceForge | `99fae48b1fc44a3fc25b84d51857d36c1d6967e1` (2019-02-19) |
| `OSCAR64` | drmortalwombat/oscar64 (local clone) | `f38a1f20acd0280ed65588cad5d71fcca52fa38d` (2026-09-06) |
| `64TASS` | 64tass 1.60.3243 source release, `64tass-1.60.3243-src.zip` (SourceForge tass64; the Dockerfile pins this file) | SHA-256 `9d83be3d23a2c55e085b7c7a7856c2f96080447ea120a6a8c21a217ed76427f0` |
| `SD2IEC` | sd2iec (Commodore IEC device firmware), cited only for its parsing of DOS commands | `98e9b61bdd0230b89935d3cad074cacca1a15f24` (2025-12-11) |
| `BRIDGE` | this repository; cite only for C64 Bridge behaviour (`design`) | the commit that changes the registry row |

The top-level FPGA design of the U64 family and the C64U firmware are not
public. Facts that depend on them are measured (`physical`), never cited.

## Firmware builds

The version string in `/v1/info` (`firmware_version`) does not identify a
build: a development build keeps the version of the last release. Physical
evidence therefore names the build by the commit the device reports in
`git_commit_hash`. The HIL runner records that field in every ledger row.

| Label | Device | Meaning |
|---|---|---|
| `c64u@1.2.1` | C64 Ultimate | firmware 1.2.1 as published by Commodore (https://downloads.commodore.net/firmware/c64u_v1.2.1.zip, SHA-256 `032930b7113976f1072bb76c997eaa2046db1e0ba00688b5c31e6031a98c5ff5`), `git_commit_hash` `31687dbd`, core 1.50, FPGA 126; the C64U firmware source is not public |
| `c64u@3811a3e2` | C64 Ultimate | a build that reports firmware 1.2.1 but is not the published release (`git_commit_hash` `3811a3e2`); the bench C64U ran it from 2026-12-03 to 2026-12-05 |
| `u64@7dfaa155` | Ultimate 64 Elite (MK1) at the bench | a 1541ultimate master build loaded into the RAM of the bench U64 (not the flashed firmware); `/v1/info` reported `firmware_version` 3.15a, `git_commit_hash` `7dfaa155a`, core 1.50 and FPGA 126 while it ran. The loaded build is volatile: a power cycle returns the flashed firmware. |
| `u64@efaa8c75` | Ultimate 64 Elite (MK1) at the bench | 1541ultimate master `efaa8c757` (merge of pull request 1190, 2026-12-10; contains pull request 1191 and `19d521876`), built from a detached worktree and loaded into the RAM of the bench U64 over JTAG (`nios2-download`, application only; nothing written to flash); `/v1/info` reported `git_commit_hash` `efaa8c757` and core 1.50 while it ran. The ELF of `ea0ec5432` was loaded again afterwards and the configuration snapshot was unchanged. The loaded builds are volatile: a power cycle returns the flashed firmware. |
| `u64@ea0ec543` | Ultimate 64 Elite (MK1) at the bench | reports `firmware_version` 3.15a, but `git_commit_hash` is `ea0ec5432`, source code `1541U-ea0ec543`. That commit is 1541ultimate master of 2026-11-09: it contains tag `v3.15a` and is contained in `1541U` (`8094c1661`). It has master-only behaviour that 3.15a lacks, for example the stream `palette` parameter and HTTP handles freed at a C64 reset. Core 1.50, FPGA 126. |
| `u64@ae97834cc` | Ultimate 64 Elite (MK1) at the bench | reports `firmware_version` 3.15a, but `git_commit_hash` `ae97834cc` is a local test merge of 1541ultimate master `125b90bdc` (2026-12-04) with PR #1161 (UCI filename fix). It is on no branch and cannot be fetched from GitHub; the printer, IEC and turbo code it runs is the code of master `125b90bdc`. Core 1.50, FPGA 126. Used for the 2026-12-04 SuperCPU detection, turbo clock and printer runs. |
| `u2@bc1e47f8` | Ultimate II+L at the bench, in the C64 Ultimate's cartridge port | reports `firmware_version` 3.15a, `git_commit_hash` `bc1e47f85`: a 1541ultimate test build of 2026-11-28 that contains tag `v3.15a` and is not on master; FPGA 126. |
| `u64@3.15a-reported` | Ultimate 64 Elite at the bench | a measurement made before 2026-12-03 on a device that reported 3.15a; the build commit was not recorded. The bench device has run development builds, so the measurement is not necessarily of the 3.15a release. Such rows keep `legacy:` evidence. |
| `u64@3.15a` | any Ultimate 64 | the 3.15a release as built from tag `v3.15a` (`1541U-3.15a`); used for facts read in that source, not for measurements of the bench device |
| `u64e2@3.15a` | any Ultimate 64 Elite II | the 3.15a release, read in tag `v3.15a` (`1541U-3.15a`); not measured |
| `u2@3.15a` | any U2, U2+ or U2+L | the 3.15a release, read in tag `v3.15a` (`1541U-3.15a`); not measured |
| `u64@master` | any Ultimate 64 | public 1541ultimate master after 3.15a, read in source `1541U`; no release contains it yet |
| `u64@3.15` | Ultimate 64 Elite | firmware 3.15 as named in a maintainer report; no build, data or device of ours is recorded |
| `c64u@1.1.0` | C64 Ultimate | firmware 1.1.0 of a reporter's device (issue 239); build commit not recorded |
| `vice@3.10.0.0` | VICE x64sc on the bench host | VICE 3.10 as reported by the binary monitor (`Version` 3.10.0.0), the release of the `VICE` source; run on Linux under Xvfb; the server launcher adds `-sounddev dummy`, the command-line cases use their own sound arguments. The binary is `/usr/local/bin/x64sc`, SHA-256 `e486db09073c91b92fce4afe665798dba0ad68e7740432e28f6c7e1f9747450d`. The CPU-history build check uses a second x64sc built from the same release tarball with `--disable-cpuhistory`; its SHA-256 is in the ledger row |
| `vice@3.11.0.0` | VICE x64sc built from the `VICE` release in a container | VICE 3.11 as reported by the binary monitor (`Version` 3.11.0.0); built with `--enable-gtk3ui --disable-arch --without-pulse --without-alsa --without-oss --without-residfp` and run on Ubuntu 24.04 under Xvfb; the server launcher adds `-sounddev dummy`, the command-line cases use their own sound arguments. The binary is `/usr/local/bin/x64sc`, SHA-256 `ba79de6d2550dc3b24e2c4345dc08a99cca01062fbcb4bea21ee19b238c54ced`. VICE 3.11 configured with `--disable-cpuhistory` does not compile, so MON-141 rests on the source |

The build identity of the 45 ledger rows of 2026-12-03 written before the
runner recorded `git_commit_hash` (U64 `ea0ec5432`, C64U `3811a3e2`, not the published 1.2.1 build) was added
to those rows after the run, from `/v1/info` of the same devices read during
the same session; each such row says so in `git_commit_hash_source`. The
`/v1/info` output itself was not kept in this repository. Later rows record
the field at run time.

`knowledge:check` requires every label in `targets` and in `checked` to be in
this table.

A physical registry row writes the label in `targets` and in `checked`, for
example `2026-12-03 u64 ea0ec543/1.50`. A label that is a commit is compared
with the device's `git_commit_hash` by `knowledge:status --device`.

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

Provenance for CI: `scripts/fetch-vice-roms.mjs` downloads the five images from
`https://raw.githubusercontent.com/VICE-Team/svn-mirror/90b1524c3bed7ac7775e6a604d2da7533248228a/vice/data/<C64|DRIVES>/<file>`
(GitHub mirror of the VICE svn repository, pinned commit
`90b1524c3bed7ac7775e6a604d2da7533248228a`) and installs an image only when its
SHA-256 equals the hash in this table. The Debian and Ubuntu `vice` packages
ship no ROM images.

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
| `GH-TOOLS` | GitHub REST API, the Bitbucket API for magli143/exomizer, and the README/LICENSE files of the repositories listed in `data/gamedev/tools.md` | read 2026-12-12 |
| `1541U-ISSUES` | GitHub issues of GideonZ/1541ultimate (title, state, body), cited only for what an issue reports or requests, not for firmware behaviour | `<issue number>`, read 2026-12-04 |
| `CSDB` | CSDb release pages `https://csdb.dk/release/?id=<n>` (page title: name, author, year), for the surveyed Ultimate releases | read 2026-12-03 |
| `CODETAPPER` | codetapper.com "Diary of a game": transcriptions of developer diaries printed in Zzap!64 and Commodore Format (Andrew Braybrook: "Birth of a Paradroid", "Mental Procreation" (Morpheus); John and Steve Rowlands: "Let's Make a Monster" (Mayhem in Monsterland), "Creature Feature" (Creatures)), cited for game techniques in `data/gamedev/genres*.md` | `https://codetapper.com/c64/diary-of-a-game/<game>/<page>`, read 2026-12-04 |
| `ELMER` | Peter Broadribb, Boulder Dash analysis pages on elmerproductions.com (`insideBoulderdash.html`, `rawCaveData.html`) | `https://elmerproductions.com/sp/peterb/<page>`, read 2026-12-04 |
| `CADAVER` | Lasse Öörni (Cadaver), articles on his games (`scroll.html`, `mw4trick.html`, `tilemap.html`) and his games page (`games.html`, release dates) | `https://cadaver.github.io/rants/<page>`; `games.html` at `https://cadaver.github.io/games.html`, read 2026-12-04 |
| `GH-GAMES` | READMEs, documents and build files of game and engine repositories on GitHub, cited for what the authors (or, where the row says so, third-party reconstructions) state about a game's technique | `https://github.com/<owner>/<repo>` and the named file at the default branch, read 2026-12-04 |
| `C64WIKI` | C64-Wiki game and hardware pages (a community wiki; cited only for game descriptions) | `https://www.c64-wiki.com/wiki/<page>`, read 2026-12-04 |
| `BBCELITE` | Mark Moxon, *Elite on the 6502*, deep dives on the Commodore 64 version | `https://elite.bbcelite.com/deep_dives/<page>.html`, read 2026-12-04 |
| `CB64` | Codebase64 wiki pages (`codebase64.org` now redirects to an unrelated domain; only `codebase64.net` is cited) | `https://codebase64.net/doku.php?id=<page>`, read 2026-12-04 |
| `ITCHIO` | developer pages and devlogs on itch.io (Wolf64 tech breakdown by Kweepa, GoatBeat, Jam It, For Speed We Need 3, Kong-Fu Masters) | `https://<developer>.itch.io/<game>/devlog/<id>/<slug>`, `https://itch.io/blog/<id>/<slug>` or `https://<developer>.itch.io/<game>` (the locator is the URL without `https://` for developer pages and devlogs), read 2026-12-04 |
| `DEV-SITES` | developers' and porters' own web pages: Linus Akesson (Hardsync), The 8-Bit Guy (Planet X2), MagerValp (Ultima IV Remastered), Patai Gergely (Stunt Car Racer Plus/4 port) | `https://linusakesson.net/games/hardsync/`, `https://www.the8bitguy.com/?p=1494`, `https://magervalp.github.io/2015/03/30/u4-remastered.html`, `https://cobbpg.github.io/articles/stunt-car-racer-plus4-port.html`, read 2026-12-04 |
| `PRESS` | magazine and press articles: Zzap!64 #7 (November 1985) racing feature as retyped on gb64.com; Indie Retro News interview with Sarah Jane Avory (2018-06) | `https://gb64.com/oldsite/gameofweek/7/throwingacurve/gotw_pitstop2.htm`, `https://www.indieretronews.com/2018/06/briley-witch-chronicles-inside-story.html`, read 2026-12-04 |
| `PROTOVISION` | Protovision game pages (publisher), cited only for the publisher's feature list | `https://www.protovision.games/games/<page>.php`, read 2026-12-04 |
| `ICOMP-WIKI` | Individual Computers wiki, page "4 Player Adapter" (programming of the Protovision / Classical Games user-port adapter) | `https://wiki.icomp.de/wiki/4_Player_Adapter`, read 2026-12-04 |
