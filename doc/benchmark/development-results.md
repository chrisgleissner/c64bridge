# Results of the development series

## Summary

These series compare a model with C64 Bridge and the same model without it. They were measured on 2026-12-31 and 2027-01-01, between version 1.11.0 and the next release, and show both gains and losses. <!-- A:TOOL-996f -->

- C64 Bridge was faster in 32 of the 35 series and had a lower token cost in 22. A series is one group of requests with one model; most have 4 or 8 pairs of runs. <!-- A:TOOL-996f -->
- **Songs** cost less in all series of Opus 5.6 and Haiku 5.5, and in six of seven series of GPT-6 Luna. In the last series the Claude models needed about a tenth of the time.
- **Sprites and tiles** cost Haiku 5.5 about 60% less in the last two series. Opus 5.6 paid 15% to 33% more in each series, although it was faster. GPT-6 Luna paid more in five of six series and 14% less in the last one.
- **Programming and debugging** cost Sonnet 5.6 20% to 42% less per task and was faster in each. GPT-6 Luna paid more in most of these tasks.

A cost ratio below 1 means that the work was cheaper with C64 Bridge. <!-- A:TOOL-996f -->

## Method

- Both sides have a shell, Python, VICE, 64tass and the same request. One side also has C64 Bridge. <!-- A:TOOL-996f -->
- Cost counts new input tokens once, tokens written to the cache of Claude 1.25 times, cached input 0.1 times and output 5 times, which is close to the usual ratio of prices. The ratio of a series is the sum of its costs with C64 Bridge divided by the sum without. <!-- A:TOOL-996f -->
- Times are averages. Other work ran on the computer at the same time, so they are rough.
- Songs and sprites have two runs for most requests. The checked tasks have one run for each side, and a hidden checker ran the delivered program in VICE. <!-- A:TOOL-996f -->
- A run that a usage limit ended is left out, together with its counterpart. <!-- A:TOOL-996f -->
- The series used successive development versions, with new requests in each song and graphics series. The causes of extra cost that one series showed were fixed before the next, so the later series describe the release better. The last changes, among them newly drawn background tiles, came after the last series and are not measured. All series ran with SIDSource 0.18.0; the release contains 0.19.0.
- The author of C64 Bridge wrote the requests and the checkers.

Every run is in [`development-runs.json`](development-runs.json).

## Songs

| Series | Model | Requests | Cost ratio | Dearer with C64 Bridge | Time with | Time without |
| --- | --- | --- | --- | --- | --- | --- |
| s1 | Haiku 5.5 | 4 | 0.28 | 0 | 63 s | 339 s |
| s1 | GPT-6 Luna | 4 | 0.88 | 2 | 71 s | 153 s |
| s2 | Opus 5.6 | 2 | 0.70 | 0 | 183 s | 513 s |
| s2 | Haiku 5.5 | 4 | 0.36 | 0 | 61 s | 292 s |
| s2 | GPT-6 Luna | 4 | 1.07 | 2 | 70 s | 150 s |
| s3 | GPT-6 Luna | 4 | 0.76 | 1 | 57 s | 129 s |
| s4 | Opus 5.6 | 4 | 0.34 | 0 | 83 s | 622 s |
| s4 | GPT-6 Luna | 4 | 0.83 | 1 | 76 s | 150 s |
| s5 | GPT-6 Luna | 4 | 0.50 | 0 | 45 s | 147 s |
| s6 | GPT-6 Luna | 4 | 0.67 | 1 | 61 s | 150 s |
| s7 | Opus 5.6 | 4 | 0.30 | 0 | 74 s | 764 s |
| s7 | Haiku 5.5 | 4 | 0.21 | 0 | 61 s | 554 s |
| s7 | GPT-6 Luna | 4 | 0.74 | 0 | 52 s | 117 s |

Two of the four songs that GPT-6 Luna made without C64 Bridge in series s7 do not play correctly: one is silent, and one holds a single note. The four with C64 Bridge play.

One listener compared pairs of songs by Opus 5.6 without knowing how they were made. In series s4 two songs with and two without C64 Bridge were preferred; in series s7, after a change of the music instructions, both preferred songs were made with it.

## Sprites and tiles

| Series | Model | Requests | Cost ratio | Dearer with C64 Bridge | Time with | Time without |
| --- | --- | --- | --- | --- | --- | --- |
| n1 | Haiku 5.5 | 8 | 0.61 | 2 | 63 s | 112 s |
| n1 | GPT-6 Luna | 8 | 1.54 | 8 | 102 s | 80 s |
| n2 | Haiku 5.5 | 8 | 0.77 | 3 | 98 s | 134 s |
| n2 | GPT-6 Luna | 8 | 2.03 | 7 | 107 s | 78 s |
| n3 | Opus 5.6 | 4 | 1.33 | 3 | 109 s | 118 s |
| n3 | Haiku 5.5 | 8 | 0.75 | 2 | 77 s | 127 s |
| n3 | GPT-6 Luna | 8 | 1.13 | 5 | 66 s | 105 s |
| n4 | Opus 5.6 | 8 | 1.20 | 7 | 114 s | 138 s |
| n4 | Haiku 5.5 | 8 | 0.38 | 0 | 50 s | 156 s |
| n4 | GPT-6 Luna | 8 | 1.43 | 8 | 83 s | 84 s |
| n5 | Opus 5.6 | 8 | 1.26 | 6 | 112 s | 124 s |
| n5 | Haiku 5.5 | 8 | 0.41 | 0 | 45 s | 137 s |
| n5 | GPT-6 Luna | 8 | 1.74 | 8 | 95 s | 83 s |
| n6 | Opus 5.6 | 8 | 1.15 | 6 | 97 s | 116 s |
| n6 | GPT-6 Luna | 8 | 0.86 | 3 | 47 s | 86 s |

Opus 5.6 often rejects the finished pictures of C64 Bridge and draws its own, so it pays for both. GPT-6 Luna saves when it names finished pictures, and pays more when it draws everything itself.

## Programming, debugging and device tasks

[The benchmark page](README.md#tasks) describes the tasks.

| Series | Model | Task | Cost ratio | Solved with | Solved without | Time with | Time without |
| --- | --- | --- | --- | --- | --- | --- | --- |
| base-1.11 | Sonnet 5.6 | greeting | 0.58 | yes | yes | 42 s | 253 s |
| base-1.11 | Sonnet 5.6 | trainer | 0.72 | yes | yes | 132 s | 1624 s |
| base-1.11 | Sonnet 5.6 | find-faults | 0.69 | yes | yes | 216 s | 716 s |
| base-1.11 | Sonnet 5.6 | speed-up | 0.72 | yes | yes | 280 s | 1554 s |
| base-1.11 | Sonnet 5.6 | raster | 0.80 | yes | no | 416 s | 658 s |
| base-1.11 | Haiku 5.5 | greeting | 0.22 | yes | yes | 27 s | 231 s |
| v2 | Opus 5.6 | picture | 1.85 | yes | yes | 2400 s | 2400 s |
| v2 | Opus 5.6 | song | 0.91 | yes | yes | 961 s | 961 s |
| v2 | Opus 5.6 | trainer | 0.70 | yes | yes | 140 s | 845 s |
| pilot10 | Opus 5.6 | song | 0.76 | yes | yes | 862 s | 1021 s |
| pilot10 | Opus 5.6 | picture | 0.70 | yes | yes | 1059 s | 1325 s |
| v2 | GPT-6 Luna | picture | 0.41 | yes | no | 62 s | 464 s |
| v2 | GPT-6 Luna | song | 0.30 | no | no | 263 s | 860 s |
| v2 | GPT-6 Luna | trainer | 1.05 | yes | yes | 294 s | 259 s |
| v2 | GPT-6 Luna | find-faults | 1.66 | yes | yes | 74 s | 66 s |
| v2 | GPT-6 Luna | speed-up | 1.89 | yes | yes | 346 s | 244 s |
| v2 | GPT-6 Luna | raster | 1.75 | no | no | 498 s | 385 s |
| v2 | GPT-6 Luna | hardware-config | 1.55 | yes | yes | 41 s | 45 s |
| v2 | GPT-6 Luna | disk-tool | 4.71 | no | no | 278 s | 153 s |
| v2 | GPT-6 Luna | greeting | 0.62 | yes | yes | 54 s | 140 s |
| pilot10 | GPT-6 Luna | hardware-config | 1.63 | yes | yes | 44 s | 56 s |
| pilot10 | GPT-6 Luna | find-faults | 0.93 | no | yes | 58 s | 74 s |
| pilot11 | GPT-6 Luna | hardware-config | 1.83 | yes | yes | 38 s | 38 s |
| pilot11 | GPT-6 Luna | find-faults | 1.17 | yes | yes | 137 s | 139 s |

Both picture runs of Opus 5.6 in series v2 ended at the time limit of 40 minutes. GPT-6 Luna sends the whole tool list with each request, so short tasks such as hardware-config do not repay it.
