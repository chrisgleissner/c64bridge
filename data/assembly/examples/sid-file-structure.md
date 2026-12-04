# SID File Structure Reference (for RAG)

See `data/sound/sid-file-structure.md` for the complete explanation of PSID/RSID headers, fields, and playback behavior. This stub ensures the RAG index includes this topic and can surface it when generating or playing songs. <!-- A:MEM-117 -->

- Magic: `PSID` or `RSID` <!-- A:FMT-010 -->
- Key fields: version, dataOffset, loadAddress, initAddress, playAddress, songs, startSong, speed <!-- A:FMT-011 A:FMT-012 A:FMT-013 A:FMT-014 A:FMT-015 A:FMT-016 A:FMT-017 A:FMT-018 -->
- v2–v4 extras: flags (PAL/NTSC, 6581/8580), startPage/pageLength, second/third SID base <!-- A:FMT-040 A:FMT-041 A:FMT-043 A:FMT-044 -->
- Song length lookup: HVSC `Songlengths.md5` by MD5 of full file <!-- A:FMT-091 -->
