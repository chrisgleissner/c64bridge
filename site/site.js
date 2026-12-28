/* Theme toggle, install tabs and target choice, copy buttons, video player and clips.
   Everything degrades to a working static page when this file does not run. */
(function () {
  "use strict";
  var root = document.documentElement;
  var each = function (sel, fn) { Array.prototype.forEach.call(document.querySelectorAll(sel), fn); };
  var byId = function (id) { return document.getElementById(id); };
  function store(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* storage unavailable */ } }
  function load(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }

  /* ---------- theme ---------- */
  var toggle = byId("theme-toggle");
  function labelToggle() {
    var next = root.getAttribute("data-theme") === "light" ? "dark" : "light";
    toggle.setAttribute("aria-label", "Switch to " + next + " theme");
    toggle.setAttribute("title", "Switch to " + next + " theme");
  }
  labelToggle();
  toggle.addEventListener("click", function () {
    var next = root.getAttribute("data-theme") === "light" ? "dark" : "light";
    root.setAttribute("data-theme", next);
    store("c64bridge-theme", next);
    labelToggle();
  });

  /* ---------- header border and current section ---------- */
  var header = document.querySelector(".site-header");
  function onScroll() { header.classList.toggle("scrolled", window.scrollY > 8); }
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  if ("IntersectionObserver" in window) {
    var links = {};
    each(".site-nav .links a", function (a) { links[a.getAttribute("href").slice(1)] = a; });
    var nav = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        var a = links[en.target.id];
        if (en.isIntersecting) { a.setAttribute("aria-current", "true"); } else { a.removeAttribute("aria-current"); }
      });
    }, { rootMargin: "-40% 0px -59% 0px" });
    Object.keys(links).forEach(function (id) { nav.observe(byId(id)); });
  }

  /* ---------- showcase video: the YouTube player is created only on request ---------- */
  var videoId = String(window.C64BRIDGE_YOUTUBE_VIDEO_ID || "").trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    var play = byId("play");
    byId("soon").hidden = true;
    play.hidden = false;
    byId("player-note").hidden = false;
    byId("yt-link").href = "https://www.youtube.com/watch?v=" + videoId;
    play.addEventListener("click", function () {
      var frame = document.createElement("iframe");
      frame.src = "https://www.youtube-nocookie.com/embed/" + videoId + "?autoplay=1&rel=0";
      frame.title = "C64 Bridge showcase video";
      frame.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
      frame.allowFullscreen = true;
      frame.referrerPolicy = "strict-origin-when-cross-origin";
      var player = byId("player");
      player.textContent = "";
      player.appendChild(frame);
      frame.focus();
    });
  }

  /* ---------- gameplay clip: loads and plays only when visible; reduced motion keeps it paused ---------- */
  var clip = byId("loopvid");
  var clipBtn = byId("vid-toggle");
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var userPaused = !!reduce;
  function labelClip() {
    var on = !clip.paused;
    clipBtn.textContent = on ? "Pause" : "Play";
    clipBtn.setAttribute("aria-label", (on ? "Pause" : "Play") + " the gameplay clip");
  }
  function startClip() { var p = clip.play(); if (p && p.catch) { p.catch(labelClip); } }
  clip.addEventListener("play", labelClip);
  clip.addEventListener("pause", labelClip);
  clipBtn.addEventListener("click", function () {
    userPaused = !clip.paused;
    if (userPaused) { clip.pause(); } else { startClip(); }
  });
  labelClip();
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (entries) {
      var visible = entries[entries.length - 1].isIntersecting;
      if (!visible) { clip.pause(); } else if (!userPaused) { startClip(); }
    }, { threshold: 0.35 }).observe(clip);
  }

  /* ---------- audio progress on the waveform ---------- */
  var audio = byId("sid-audio");
  var wave = byId("wave-fg");
  function paint() { wave.style.clipPath = "inset(0 " + (100 - 100 * (audio.currentTime / (audio.duration || 24))) + "% 0 0)"; }
  audio.addEventListener("timeupdate", paint);
  audio.addEventListener("seeked", paint);

  /* ---------- client tabs ---------- */
  each("[data-tabs]", function (box) {
    var tabs = Array.prototype.slice.call(box.querySelectorAll('[role="tab"]'));
    function select(tab, focus) {
      tabs.forEach(function (t) {
        var on = t === tab;
        t.setAttribute("aria-selected", on ? "true" : "false");
        t.tabIndex = on ? 0 : -1;
        byId(t.getAttribute("aria-controls")).hidden = !on;
      });
      if (focus) { tab.focus(); }
    }
    tabs.forEach(function (tab, i) {
      tab.addEventListener("click", function () { select(tab); store("c64bridge-client", tab.id); });
      tab.addEventListener("keydown", function (e) {
        var j = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
        if (j === undefined) { return; }
        e.preventDefault();
        select(tabs[(j + tabs.length) % tabs.length], true);
      });
    });
    var saved = byId(load("c64bridge-client") || "");
    select(tabs.indexOf(saved) >= 0 ? saved : tabs[0]);
  });

  /* ---------- target choice ---------- */
  var names = { vice: "VICE", c64u: "the c64u backend", u2: "the u2 backend" };
  function setTarget(value) {
    document.body.setAttribute("data-target", value);
    each(".tname", function (el) { el.textContent = names[value]; });
    var prompt = byId("ask-first");
    prompt.innerHTML = prompt.innerHTML.replace(/HELLO (VICE|C64)/, value === "vice" ? "HELLO VICE" : "HELLO C64");
  }
  each('input[name="target"]', function (radio) {
    radio.addEventListener("change", function () { setTarget(radio.value); });
    if (radio.checked) { setTarget(radio.value); }
  });

  /* ---------- copy buttons ---------- */
  function fallbackCopy(text) {
    var area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    var ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    document.body.removeChild(area);
    return ok;
  }
  each(".copy", function (btn) {
    var label = btn.querySelector(".copy-label");
    var timer;
    btn.addEventListener("click", function () {
      var text = byId(btn.getAttribute("data-copy")).textContent.trim();
      function done(ok) {
        btn.setAttribute("data-state", ok ? "copied" : "failed");
        label.textContent = ok ? "Copied" : "Select";
        byId("announce").textContent = ok ? "Copied to clipboard" : "Copy failed; select the text and copy it manually";
        window.clearTimeout(timer);
        timer = window.setTimeout(function () { btn.removeAttribute("data-state"); label.textContent = "Copy"; }, 2000);
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(fallbackCopy(text)); });
      } else {
        done(fallbackCopy(text));
      }
    });
  });
})();
