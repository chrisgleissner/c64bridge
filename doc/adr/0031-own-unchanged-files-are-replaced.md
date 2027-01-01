# 0031. A converter replaces the files that it wrote itself

Date: 2027-01-01

Topic: Safety

Status: Accepted

## Context

[0012](0012-host-files.md) replaces an existing file only with `overwrite: true`. A drawing is often corrected after its first preview. The second call was then refused because of the files of the first one, and the refusal cost the whole drawing again. In six trials with GPT-6 Luna, five of eight refused calls had this cause. The question was whether the server may replace, without `overwrite`, a file that it created itself in the same session and that nobody changed since.

Such a file holds nothing that is lost: the client has its source, and the next call computes the corrected version. A file that somebody else wrote or changed can hold work that cannot be computed again.

## Decision

- An operation that computes files from a drawing, picture or asset file replaces an existing file without `overwrite` when the running server process wrote it and its content is still the same. The server compares the SHA-256 of the content.
- Every other existing file is refused as before. This holds for a file that somebody changed, a link, and a file of another process or an earlier one.
- Captured frames, recordings and converted samples are kept as before, because a later call cannot make a capture again.
- This corrects one point of 0012 and of [0024](0024-arguments-for-pictures-and-recordings.md) for these operations. The rest of both records stays. A file that the call reads is never replaced by it.

## Consequences

- A corrected drawing needs one call instead of two.
- The result of an earlier call with the same name is lost. A client that wants to keep several versions gives each its own name.
- The server remembers path and hash in memory only. After a restart every existing file counts as the file of somebody else.

## How it is checked

`test/ownOutputFiles.test.mjs` on the branch `feat/graphics`.

## Links

- [0012](0012-host-files.md)
- [0024](0024-arguments-for-pictures-and-recordings.md)
