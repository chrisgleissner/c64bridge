# Served REST API snapshots

Fetched with `GET /openapi.yaml` on 2026-12-05. The committed file is the unmodified response from C64 Ultimate firmware 1.2.1. Ultimate 64 Elite build ea0ec5432 served the same 59 operations; its `PUT /v1/streams/{stream}:start` also accepts the `palette` query parameter, its response list also includes HTTP 400 for that operation (the C64U served list omits it), and some descriptions differ. The U64 snapshot is not duplicated here.
