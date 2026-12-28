/* Animated architecture diagram. Self-contained: this file, architecture.css and one
   element with id="architecture". The element's initial content is the fallback without
   JavaScript, so the diagram can be replaced by swapping these three things.

   Facts shown here: the agent reaches C64 Bridge over MCP on stdio; C64 Bridge reaches
   VICE through the Binary Monitor (TCP, src/vice/viceClient.ts) and Ultimate devices
   through their REST API (HTTP, src/device.ts); the C64U/U64 can also send video and
   audio streams back over UDP; U2-family cartridges support a subset of operations. */
(function () {
  "use strict";
  var host = document.getElementById("architecture");
  if (!host) { return; }
  var NS = "http://www.w3.org/2000/svg";
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var STEP_MS = 3200, TRAVEL_MS = 1500;

  var TARGETS = {
    vice: { name: "VICE", full: "the VICE emulator", via: "tv" },
    c64u: { name: "C64 Ultimate", full: "the C64 Ultimate", via: "tr" },
    u64: { name: "Ultimate 64", full: "the Ultimate 64", via: "tr" },
    u2: { name: "C64 + II+/II+L", full: "the C64 with its Ultimate cartridge", via: "tr" }
  };
  var ORDER = ["vice", "c64u", "u64", "u2"];

  /* node id: [title lines], [detail lines] */
  var NODES = {
    you: [["You"], ["plain words"]],
    agent: [["AI agent"], ["LLM + MCP client", "Claude Code, Codex,", "Copilot, Cursor …"]],
    bridge: [["C64 Bridge"], ["MCP server on", "your computer", "17 tools", "manuals and skills"]],
    tv: [["Binary", "Monitor"], ["VICE, TCP"]],
    tr: [["Ultimate", "REST API"], ["HTTP"]],
    vice: [["VICE"], ["C64 emulator"]],
    c64u: [["C64 Ultimate"], ["REST; streams back"]],
    u64: [["Ultimate 64"], ["REST; streams back"]],
    u2: [["Real C64"], ["+ Ultimate II+ / II+L", "subset of operations"]]
  };

  var LAYOUTS = {
    wide: {
      view: [1120, 500],
      boxes: {
        you: [2, 190, 128, 120], agent: [186, 160, 196, 180], bridge: [462, 120, 200, 260],
        tv: [718, 30, 130, 110], tr: [718, 248, 130, 110],
        vice: [900, 40, 218, 90], c64u: [900, 160, 218, 90], u64: [900, 270, 218, 90], u2: [900, 380, 218, 112]
      },
      edges: {
        "you-agent": "M130 250H186",
        "agent-bridge": "M382 250H462",
        "bridge-tv": "M662 190C692 190 690 85 718 85",
        "bridge-tr": "M662 303H718",
        "tv-vice": "M848 85H900",
        "tr-c64u": "M848 303C876 303 872 205 900 205",
        "tr-u64": "M848 303C872 303 876 315 900 315",
        "tr-u2": "M848 303C878 303 872 436 900 436"
      },
      labels: [["MCP", 422, 238], ["stdio", 422, 272]]
    },
    tall: {
      view: [380, 612],
      boxes: {
        you: [100, 0, 180, 56], agent: [40, 80, 300, 80], bridge: [40, 190, 300, 96],
        tv: [4, 316, 160, 70], tr: [200, 316, 176, 70],
        vice: [4, 420, 160, 58], c64u: [206, 420, 170, 58], u64: [206, 486, 170, 58], u2: [206, 552, 170, 58]
      },
      edges: {
        "you-agent": "M190 56V80",
        "agent-bridge": "M190 160V190",
        "bridge-tv": "M110 286C110 302 84 300 84 316",
        "bridge-tr": "M270 286C270 302 288 300 288 316",
        "tv-vice": "M84 386V420",
        "tr-c64u": "M288 386V420",
        "tr-u64": "M200 366C188 366 188 374 188 386V503C188 511 194 515 206 515",
        "tr-u2": "M200 366C188 366 188 374 188 386V569C188 577 194 581 206 581"
      },
      labels: [["MCP over stdio", 252, 179]]
    }
  };
  /* Narrow boxes in the tall layout need shorter text. */
  var TALL_TEXT = {
    tv: [["Binary Monitor"], ["VICE, TCP"]],
    tr: [["REST API"], ["Ultimate, HTTP"]],
    u2: [["C64 + II+/II+L"], ["subset of operations"]]
  };

  function steps(target) {
    var t = TARGETS[target], v = t.via, vice = target === "vice";
    var toBridge = ["agent-bridge"], toWire = ["bridge-" + v], toTarget = [v + "-" + target];
    return [
      { title: "You ask", text: "You describe the goal and how to tell that it worked.",
        msg: "“Print HELLO on the C64 and check the screen.”", path: ["you-agent"], on: ["you", "agent"] },
      { title: "The agent writes code and calls a tool", text: "The language model writes the program. The agent sends an MCP tool call to C64 Bridge.",
        msg: "c64_program { op: \"upload_run_basic\", program: …, verify: true }", path: toBridge, on: ["agent", "bridge"] },
      { title: "C64 Bridge picks the transport", text: vice ? "For VICE it speaks the Binary Monitor protocol over TCP." : "For Ultimate devices it sends HTTP requests to the REST API.",
        msg: vice ? "Binary Monitor commands" : "HTTP requests under /v1", path: toWire, on: ["bridge", v] },
      { title: "The program runs", text: "The program is loaded into " + t.full + " and started." + (target === "u2" ? " This cartridge family supports a subset of the operations." : ""),
        msg: "RUN", path: toTarget, on: [v, target] },
      { title: "The screen is read back", text: "C64 Bridge reads the C64 screen through the same connection.",
        msg: "screen memory → text", path: toTarget.concat(toWire).reverse(), on: [target, v, "bridge"], back: true },
      { title: "The agent gets the result", text: "The tool result carries what happened, including BASIC errors, so the agent can fix the code and try again.",
        msg: "result: screen text or error", path: toBridge, on: ["bridge", "agent"], back: true },
      { title: "You get the answer", text: "The agent reports what it saw. Ask for a change and the loop starts again.",
        msg: "“HELLO is on the screen.”", path: ["you-agent"], on: ["agent", "you"], back: true }
    ];
  }

  function el(name, attrs, parent) {
    var node = document.createElementNS(NS, name);
    Object.keys(attrs || {}).forEach(function (k) { node.setAttribute(k, attrs[k]); });
    if (parent) { parent.appendChild(node); }
    return node;
  }
  function html(name, cls, parent, text) {
    var node = document.createElement(name);
    if (cls) { node.className = cls; }
    if (text) { node.textContent = text; }
    if (parent) { parent.appendChild(node); }
    return node;
  }

  /* ---------- fixed markup ---------- */
  host.textContent = "";
  host.classList.add("arch-live");
  var bar = html("div", "arch-bar", host);
  var picks = html("div", "arch-targets", bar);
  picks.setAttribute("role", "group");
  picks.setAttribute("aria-label", "C64 shown in the diagram");
  var stage = html("div", "arch-stage", host);
  var panel = html("div", "arch-panel", host);
  var info = html("div", "arch-info", panel);
  var count = html("p", "arch-count", info);
  var title = html("p", "arch-title", info);
  var text = html("p", "arch-text", info);
  var msg = html("p", "arch-msg", info);
  var controls = html("div", "arch-controls", panel);
  function button(label, aria, parent, cls) {
    var b = html("button", cls, parent, label);
    b.type = "button";
    if (aria) { b.setAttribute("aria-label", aria); }
    return b;
  }
  var prev = button("←", "Previous step", controls);
  var playBtn = button("Pause", "", controls, "arch-play");
  var next = button("→", "Next step", controls);
  var dotsBox = html("div", "arch-dots", panel);

  var target = "vice", index = 0, rotate = true;
  var playing = !reduce, visible = false, timer = 0, frame = 0;
  var svg, nodeEls = {}, edgeEls = {}, packet, layoutName = "";

  var targetBtns = ORDER.map(function (key) {
    var b = button(TARGETS[key].name, "", picks);
    b.addEventListener("click", function () { rotate = false; target = key; index = 0; show(true); schedule(); });
    return b;
  });
  var dots = steps(target).map(function (s, i) {
    var b = button(String(i + 1), "Step " + (i + 1) + ": " + s.title, dotsBox);
    b.addEventListener("click", function () { setPlaying(false); index = i; show(true); });
    return b;
  });

  /* ---------- drawing ---------- */
  function draw(name) {
    layoutName = name;
    var layout = LAYOUTS[name];
    stage.textContent = "";
    svg = el("svg", { viewBox: "-2 -4 " + (layout.view[0] + 4) + " " + (layout.view[1] + 8), role: "img", "class": "arch-svg arch-" + name }, stage);
    el("title", {}, svg).textContent = "Architecture: you talk to an AI agent, which calls the C64 Bridge MCP server. C64 Bridge reaches VICE through its Binary Monitor, and the C64 Ultimate, the Ultimate 64 and a real C64 with an Ultimate II+ or II+L cartridge through the Ultimate REST API. Results travel back the same way.";
    var wires = el("g", {}, svg);
    edgeEls = {};
    Object.keys(layout.edges).forEach(function (id) {
      el("path", { d: layout.edges[id], "class": "arch-wire" }, wires);
      edgeEls[id] = el("path", { d: layout.edges[id], "class": "arch-flow" }, wires);
    });
    layout.labels.forEach(function (l) {
      el("text", { x: l[1], y: l[2], "class": "arch-label", "text-anchor": "middle" }, svg).textContent = l[0];
    });
    nodeEls = {};
    Object.keys(layout.boxes).forEach(function (id) {
      var b = layout.boxes[id], content = (name === "tall" && TALL_TEXT[id]) || NODES[id];
      var g = el("g", { "class": "arch-node arch-" + id }, svg);
      el("rect", { x: b[0], y: b[1], width: b[2], height: b[3], rx: 14, "class": "arch-box" }, g);
      var heads = content[0], lines = content[1];
      /* In the tall layout the wide boxes join their detail lines. */
      if (name === "tall" && (id === "agent")) { lines = ["LLM + MCP client", "Claude Code, Codex, Copilot, Cursor …"]; }
      if (name === "tall" && id === "bridge") { lines = ["MCP server on your computer", "17 tools, manuals and skills"]; }
      var big = id === "bridge";
      var hh = big ? 34 : (b[3] < 80 ? 20 : 23), lh = b[3] < 80 ? 17 : 20;
      var y = b[1] + (b[3] - heads.length * hh - lines.length * lh - 4) / 2;
      heads.forEach(function (line) {
        y += hh;
        el("text", { x: b[0] + b[2] / 2, y: y - 5, "class": "arch-head" + (big ? " big" : ""), "text-anchor": "middle" }, g).textContent = line;
      });
      y += 4;
      lines.forEach(function (line) {
        y += lh;
        el("text", { x: b[0] + b[2] / 2, y: y - 4, "class": "arch-sub", "text-anchor": "middle" }, g).textContent = line;
      });
      if (TARGETS[id]) {
        g.addEventListener("click", function () { rotate = false; target = id; index = 0; show(true); schedule(); });
        g.classList.add("arch-pickable");
      }
      nodeEls[id] = g;
    });
    packet = el("g", { "class": "arch-packet" }, svg);
    el("circle", { r: 13, "class": "halo" }, packet);
    el("circle", { r: 6, "class": "core" }, packet);
  }

  /* Move the packet along the step's edges. A returning step runs each edge backwards. */
  function travel(step) {
    window.cancelAnimationFrame(frame);
    var parts = step.path.map(function (id) { var p = edgeEls[id]; return { p: p, len: p.getTotalLength() }; });
    var total = parts.reduce(function (n, x) { return n + x.len; }, 0);
    function place(share) {
      var d = share * total;
      for (var i = 0; i < parts.length; i++) {
        var x = parts[i];
        if (d <= x.len || i === parts.length - 1) {
          var at = x.p.getPointAtLength(step.back ? Math.max(0, x.len - d) : Math.min(x.len, d));
          packet.setAttribute("transform", "translate(" + at.x + " " + at.y + ")");
          return;
        }
        d -= x.len;
      }
    }
    if (reduce) { place(0.5); return; }
    var start = null;
    function tick(now) {
      if (start === null) { start = now; }
      var s = Math.min(1, (now - start) / TRAVEL_MS);
      place(s < .5 ? 2 * s * s : 1 - Math.pow(-2 * s + 2, 2) / 2);
      if (s < 1) { frame = window.requestAnimationFrame(tick); }
    }
    place(0);
    frame = window.requestAnimationFrame(tick);
  }

  function show(announce) {
    var list = steps(target), s = list[index];
    info.setAttribute("aria-live", announce ? "polite" : "off");
    count.textContent = "Step " + (index + 1) + " of " + list.length + (s.back ? " · result" : " · request");
    title.textContent = s.title;
    text.textContent = s.text;
    msg.textContent = s.msg;
    host.classList.toggle("is-back", !!s.back);
    Object.keys(nodeEls).forEach(function (id) {
      nodeEls[id].classList.toggle("on", s.on.indexOf(id) >= 0);
      nodeEls[id].classList.toggle("chosen", id === target);
    });
    var route = ["you-agent", "agent-bridge", "bridge-" + TARGETS[target].via, TARGETS[target].via + "-" + target];
    Object.keys(edgeEls).forEach(function (id) {
      edgeEls[id].classList.toggle("on", s.path.indexOf(id) >= 0);
      edgeEls[id].classList.toggle("route", route.indexOf(id) >= 0);
    });
    targetBtns.forEach(function (b, i) { b.setAttribute("aria-pressed", ORDER[i] === target ? "true" : "false"); });
    dots.forEach(function (b, i) { if (i === index) { b.setAttribute("aria-current", "step"); } else { b.removeAttribute("aria-current"); } });
    travel(s);
  }

  function advance(delta) {
    var n = steps(target).length;
    index += delta;
    if (index >= n) {
      index = 0;
      if (rotate && delta > 0 && playing) { target = ORDER[(ORDER.indexOf(target) + 1) % ORDER.length]; }
    }
    if (index < 0) { index = n - 1; }
  }
  function schedule() {
    window.clearTimeout(timer);
    if (playing && visible) { timer = window.setTimeout(function () { advance(1); show(false); schedule(); }, STEP_MS); }
  }
  function setPlaying(on) {
    playing = on;
    playBtn.textContent = on ? "Pause" : "Play";
    playBtn.setAttribute("aria-label", (on ? "Pause" : "Play") + " the diagram animation");
    schedule();
  }
  playBtn.addEventListener("click", function () { setPlaying(!playing); });
  prev.addEventListener("click", function () { setPlaying(false); advance(-1); show(true); });
  next.addEventListener("click", function () { setPlaying(false); advance(1); show(true); });

  function fit() {
    var name = host.clientWidth < 860 ? "tall" : "wide";
    if (name !== layoutName) { draw(name); show(false); }
  }
  fit();
  setPlaying(playing);
  window.addEventListener("resize", fit);
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (entries) {
      var now = entries[entries.length - 1].isIntersecting;
      if (now && !visible) { visible = true; show(false); schedule(); } else if (!now) { visible = false; schedule(); }
    }, { threshold: 0.2 }).observe(stage);
  } else {
    visible = true;
    schedule();
  }
})();
