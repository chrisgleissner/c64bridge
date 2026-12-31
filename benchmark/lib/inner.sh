#!/bin/bash
# First process of a run inside the sandbox: API forwarder (or stub), display for the direct arm, then the CLI.
if [ -n "$BENCH_STUB" ]; then
  /usr/bin/python3 /opt/bench/stubapi.py 8099 /stub /stub/script.json &
  export ANTHROPIC_BASE_URL=http://127.0.0.1:8099 ANTHROPIC_API_KEY=stub
else
  socat TCP-LISTEN:3128,bind=127.0.0.1,fork,reuseaddr UNIX-CONNECT:/run/api.sock &
  export HTTPS_PROXY=http://127.0.0.1:3128 NO_PROXY=127.0.0.1,localhost
fi
if [ -n "$BENCH_DEVICE" ]; then
  socat TCP-LISTEN:8064,bind=127.0.0.1,fork,reuseaddr UNIX-CONNECT:/run/device.sock &
  unset BENCH_DEVICE
fi
if [ -n "$BENCH_XVFB" ]; then
  Xvfb :99 -screen 0 1024x768x24 -nolisten tcp >/dev/null 2>&1 &
  export DISPLAY=:99
fi
unset BENCH_STUB BENCH_XVFB
sleep 1
exec "${BENCH_CLI:-/opt/claude/claude}" "$@" < /opt/bench/prompt.txt
