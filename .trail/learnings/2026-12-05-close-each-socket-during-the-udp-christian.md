---
title: Close each socket during the UDP port allocation probe
author: Christian
date: 2026-12-05
branch: kc/net-uci
id: l-6d9779ed
scope: repo
status: active
src: agent
touches:
  - scripts/hil/knowledge/cases/net-uci-sockets.mjs
---

## Decided
Open a UDP socket, send its numbered datagram, and close it before the next open; insert the TCP open between UDP opens. This still measures the allocation sequence while keeping the firmware's socket resources available.

## Tried and ruled out
Holding eight UDP sockets and one TCP socket open exhausted the available handles on the U64: only the first four UDP opens and the TCP open succeeded. Closing the sockets as they were used produced eight successive UDP source ports and a successful TCP open.

## Watch out
The resource limit observed in one run is not a portable fixed socket count. Confirm every UCI close status, and distinguish failed opens from lost datagrams.

In the code: scripts/hil/knowledge/cases/net-uci-sockets.mjs; the 2026-12-05 U64 ea0ec5432 run recorded the sequential allocation in evidence/ledger.jsonl.
