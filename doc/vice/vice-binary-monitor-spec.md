# VICE Binary Monitor Specification

The Binary Monitor reference is [`data/vice/vice-binary-monitor-spec.md`](../../data/vice/vice-binary-monitor-spec.md). It is the copy that C64 Bridge serves to agents as the resource `c64://vice/binary-monitor-spec`, and it is the only maintained description of the protocol in this repository.

This file used to hold a second description derived from VICE 3.9. It differed from the served one in several places (the payload of the JAM event, the C128 canvas selected by the display commands, whether autostart returns to the monitor, the reset types, the length rule of Memory Set, and what Resource Set accepts). Those points are now settled in the served reference against the VICE 3.10 source and experiments on `x64sc` 3.10.

The checks that keep the reference current are in `test/knowledge/viceMonitorProtocol.test.mjs` and `test/fixtures/knowledge/vice/monitor-binary-3.10.json`. The VICE manual lists third-party projects that use the Binary Monitor in its "Binary monitor" chapter.

[VICE support matrix](support-matrix.md) · [Binary Monitor compared with the Ultimate REST API](vice-bm-vs-c64u-rest.md)
