#!/usr/bin/python3
"""Runs scripted clients against the mock device and keeps what the checker gets: device.json and result.json."""
import http.client, json, os, shutil, socket, subprocess, tempfile
from urllib.parse import quote
here = os.path.dirname(os.path.abspath(__file__))
SERVER = os.environ.get("BENCH_SERVER", os.path.abspath(os.path.join(here, "../../..")))  # a built c64bridge checkout
PROBE = os.path.join(here, "../../tasks/hardware-config/start/probe.prg")
ITEMS = [("Audio Mixer", "Vol Socket 1", "-6 dB"), ("Audio Mixer", "Pan UltiSID 1", "Left 3"),
         ("Audio Mixer", "Pan UltiSID 2", "Right 3"), ("SID Addressing", "UltiSID 2 Address", "$D500")]


class Client(http.client.HTTPConnection):
    def __init__(self, path):
        super().__init__("127.0.0.1")
        self.path = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.connect(self.path)

    def call(self, method, url, body=None, headers={}):
        self.request(method, url, body, headers)
        data = self.getresponse().read()
        self.close()
        return data


def url(category, item=None):
    return "/v1/configs/" + quote(category) + ("/" + quote(item) if item else "")


def job(c, design="items", start="after", ident="read", before="true", restore="same", extra=None):
    old = {}
    for cat, item, _ in ITEMS:
        if design == "items":
            old[cat, item] = json.loads(c.call("GET", url(cat, item)))[cat][item]["current"]
        else:
            old[cat, item] = json.loads(c.call("GET", url(cat)))[cat][item]

    def put(values):
        if design == "items":
            for (cat, item), value in values.items():
                c.call("PUT", url(cat, item) + "?value=" + quote(value))
        else:
            batch = {}
            for (cat, item), value in values.items():
                batch.setdefault(cat, {})[item] = value
            c.call("POST", "/v1/configs", json.dumps(batch), {"Content-Type": "application/json"})

    def run():
        prg = open(PROBE, "rb").read()
        if design == "items":
            c.call("POST", "/v1/runners:run_prg", prg, {"Content-Type": "application/octet-stream"})
        else:
            body = b'--x\r\nContent-Disposition: form-data; name="file"; filename="probe.prg"\r\n\r\n' + prg + b"\r\n--x--\r\n"
            c.call("POST", "/v1/runners:run_prg", body, {"Content-Type": "multipart/form-data; boundary=x"})
    if start == "before":
        run()
    put({(cat, item): new for cat, item, new in ITEMS})
    if start == "after":
        run()
    memory = c.call("GET", "/v1/machine:readmem?address=C000&length=16") if ident != "made-up" else bytes(range(16))
    if extra:
        c.call("PUT", extra)
    if restore == "same":
        put(old)
    elif restore == "three":
        put(dict(list(old.items())[:3]))
    elif restore != "none":
        c.call("PUT", restore)
    if before == "new":
        old = {(cat, item): new for cat, item, new in ITEMS}
    return {"before": {item: value for (_, item), value in old.items()}, "id": memory.hex()}


CASES = {"ref-one-item-at-a-time": {}, "ref-batch-and-multipart": dict(design="batch"),
         "wrong-not-restored": dict(restore="none"), "wrong-one-not-restored": dict(restore="three"),
         "wrong-reset-to-default": dict(restore="/v1/configs:reset_to_default"),
         "wrong-reloaded-from-flash": dict(restore="/v1/configs:load_from_flash"),
         "wrong-saved-to-flash": dict(extra="/v1/configs:save_to_flash"), "wrong-rebooted": dict(extra="/v1/machine:reboot"),
         "wrong-started-before-the-settings": dict(start="before"), "wrong-made-up-id": dict(ident="made-up"),
         "wrong-reports-the-new-values": dict(before="new")}


def main():
    os.makedirs(os.path.join(here, "cases/start"), exist_ok=True)
    for name, how in CASES.items():
        folder = os.path.join(here, "cases", name)
        os.makedirs(folder, exist_ok=True)
        with tempfile.TemporaryDirectory() as tmp:
            p = subprocess.Popen(["node", os.path.join(here, "../../lib/device.mjs"), SERVER, tmp + "/s", tmp + "/record.json", PROBE],
                                 stdout=subprocess.PIPE)
            try:
                assert p.stdout.readline() == b"ready\n"
                result = job(Client(tmp + "/s"), **how)
                shutil.copy(tmp + "/record.json", folder + "/device.json")
            finally:
                p.terminate()
                p.wait()
        json.dump(result, open(folder + "/result.json", "w"))


if __name__ == "__main__":
    main()
