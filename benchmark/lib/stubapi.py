#!/usr/bin/python3
"""Stand-in for the Messages API, for tests of the harness that must not cost tokens.

usage: stubapi.py PORT OUTDIR SCRIPT.json
SCRIPT is a list of steps; each step is {"tool": name, "input": {...}} or {"text": "..."}. The last step repeats.
Every request body is written to OUTDIR/request-N.json, so a test can read exactly what the model would see.
"""
import http.server, json, sys, threading

port, out, script = int(sys.argv[1]), sys.argv[2], json.load(open(sys.argv[3]))
count, step, lock = 0, 0, threading.Lock()


class H(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def do_HEAD(self):
        self.send_response(200); self.send_header("Content-Length", "0"); self.end_headers()

    do_GET = do_HEAD

    def do_POST(self):
        global count, step
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        if "count_tokens" in self.path:
            return self.reply("application/json", b'{"input_tokens":1000}')
        if "/messages" not in self.path:
            return self.reply("application/json", b"{}")
        with lock:
            count += 1
            n = count
            main = bool(body.get("tools"))
            s = script[min(step, len(script) - 1)] if main else {"text": "ok"}
            step += main
        json.dump({"path": self.path, "body": body}, open(f"{out}/request-{n}.json", "w"), indent=1)
        if "tool" in s:
            block = {"type": "tool_use", "id": f"toolu_{n:024d}", "name": s["tool"], "input": {}}
            delta = {"type": "input_json_delta", "partial_json": json.dumps(s["input"])}
            stop = "tool_use"
        else:
            block, delta, stop = {"type": "text", "text": ""}, {"type": "text_delta", "text": s["text"]}, "end_turn"
        use = {"input_tokens": 10, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0, "output_tokens": 1}
        ev = [
            {"type": "message_start", "message": {"id": f"msg_{n:024d}", "type": "message", "role": "assistant",
             "model": body.get("model"), "content": [], "stop_reason": None, "stop_sequence": None, "usage": use}},
            {"type": "content_block_start", "index": 0, "content_block": block},
            {"type": "content_block_delta", "index": 0, "delta": delta},
            {"type": "content_block_stop", "index": 0},
            {"type": "message_delta", "delta": {"stop_reason": stop, "stop_sequence": None}, "usage": {"output_tokens": 5}},
            {"type": "message_stop"}]
        self.reply("text/event-stream", "".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in ev).encode())

    def reply(self, ctype, data):
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


http.server.ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
