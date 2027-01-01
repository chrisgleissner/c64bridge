"""Builds the bubblewrap command line in which a run or a checker lives.

New network, PID, IPC, UTS and user namespaces; an empty HOME; no /run, /var, /home of the host.
Only the named folders are visible.
"""
import os, shutil

HOST_HOME = os.path.expanduser("~")
VICE_SHARE = "/usr/local/share/vice"  # where the sandbox sees it
# Where the tools lie on this computer; BENCH_X64SC, BENCH_PETCAT, BENCH_C1541, BENCH_64TASS and BENCH_VICE_SHARE name other places.
C64_TOOLS = {name: os.environ.get("BENCH_" + name.upper(), path) for name, path in (
    ("x64sc", "/usr/local/bin/x64sc"), ("petcat", "/usr/local/bin/petcat"), ("c1541", "/usr/local/bin/c1541"),
    ("64tass", os.path.join(HOST_HOME, ".local/bin/64tass")))}
# C64 programs of the distribution below /usr/bin. They are hidden in both arms, so that the tool sets are the stated ones.
HIDDEN = ["64tass", "sidplay", "sidplayfp", "xa", "acme", "ca65", "cl65", "cc65", "ld65", "da65", "dasm", "exomizer"]
BASE_PATH = "/opt/node:/usr/bin:/bin"


def node_binary():
    return os.path.realpath(shutil.which("node"))


def base(etc_dir, hostname="bench"):
    """Arguments that every sandbox shares. etc_dir holds the generated passwd, group and hosts files."""
    a = ["bwrap", "--unshare-all", "--die-with-parent", "--new-session", "--hostname", hostname, "--clearenv",
         "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib",
         "--symlink", "usr/lib64", "/lib64", "--symlink", "usr/sbin", "/sbin",
         "--tmpfs", "/usr/local", "--ro-bind", os.environ.get("BENCH_VICE_SHARE", VICE_SHARE), VICE_SHARE,
         "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--tmpfs", "/home", "--dir", "/home/bench",
         "--dir", "/run", "--dir", "/tmp/.X11-unix"]
    for p in ("/etc/ld.so.cache", "/etc/ld.so.conf", "/etc/ld.so.conf.d", "/etc/ssl/certs", "/etc/fonts",
              "/etc/alternatives", "/etc/localtime"):
        if os.path.exists(p):
            a += ["--ro-bind", p, p]
    for name in ("passwd", "group", "hosts", "nsswitch.conf"):
        a += ["--ro-bind", os.path.join(etc_dir, name), "/etc/" + name]
    for name in HIDDEN:
        if os.path.exists("/usr/bin/" + name):
            a += ["--ro-bind", "/dev/null", "/usr/bin/" + name]
    # Without the graphics device the NVIDIA EGL library crashes Xvfb; Mesa's software renderer is used instead.
    vendor = "/usr/share/glvnd/egl_vendor.d"
    for f in os.listdir(vendor) if os.path.isdir(vendor) else []:
        if "nvidia" in f:
            a += ["--ro-bind", "/dev/null", os.path.join(vendor, f)]
    a += ["--ro-bind", node_binary(), "/opt/node/node",
          "--setenv", "HOME", "/home/bench", "--setenv", "USER", "bench", "--setenv", "LANG", "C.UTF-8",
          "--setenv", "TMPDIR", "/tmp", "--setenv", "TERM", "dumb", "--setenv", "SHELL", "/bin/bash"]
    return a


def write_etc(etc_dir):
    os.makedirs(etc_dir, exist_ok=True)
    uid, gid = os.getuid(), os.getgid()
    files = {
        "passwd": f"bench:x:{uid}:{gid}:bench:/home/bench:/bin/bash\n", "group": f"bench:x:{gid}:\n",
        "hosts": "127.0.0.1 localhost bench\n::1 localhost\n", "nsswitch.conf": "hosts: files\npasswd: files\ngroup: files\n",
    }
    for n, t in files.items():
        with open(os.path.join(etc_dir, n), "w") as f:
            f.write(t)
