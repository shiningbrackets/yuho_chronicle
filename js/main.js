(function () {
  "use strict";

  var root = document.documentElement;

  /* ---------- Theme ---------- */

  var themeToggle = document.querySelector("[data-theme-toggle]");
  var storedTheme = null;

  try {
    storedTheme = localStorage.getItem("theme");
  } catch (error) {
    storedTheme = null;
  }

  if (storedTheme === "dark" || storedTheme === "light") {
    root.setAttribute("data-theme", storedTheme);
  }

  function effectiveTheme() {
    if (root.getAttribute("data-theme")) {
      return root.getAttribute("data-theme");
    }
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function applyThemeIcon() {
    if (themeToggle) {
      themeToggle.classList.toggle("is-dark", effectiveTheme() === "dark");
    }
  }

  applyThemeIcon();

  if (themeToggle) {
    themeToggle.addEventListener("click", function () {
      var next = effectiveTheme() === "dark" ? "light" : "dark";
      root.setAttribute("data-theme", next);
      applyThemeIcon();
      try {
        localStorage.setItem("theme", next);
      } catch (error) {}
    });
  }

  var systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
  if (systemTheme.addEventListener) {
    systemTheme.addEventListener("change", applyThemeIcon);
  } else if (systemTheme.addListener) {
    systemTheme.addListener(applyThemeIcon);
  }

  /* ---------- Editorial typography (token splitter) ---------
     Splits [data-char-reveal], [data-word-reveal], [data-line-reveal]
     into spans so CSS can stagger-reveal them. Leaves a hidden copy
     for screen readers so the text remains one continuous string. */

  function srWrap(text) {
    var sr = document.createElement("span");
    sr.className = "sr-only";
    sr.style.position = "absolute";
    sr.style.width = "1px";
    sr.style.height = "1px";
    sr.style.padding = "0";
    sr.style.margin = "-1px";
    sr.style.overflow = "hidden";
    sr.style.clip = "rect(0,0,0,0)";
    sr.style.whiteSpace = "nowrap";
    sr.style.border = "0";
    sr.textContent = text;
    return sr;
  }

  function makeToken(text) {
    var span = document.createElement("span");
    span.setAttribute("data-token", "");
    var inner = document.createElement("span");
    inner.textContent = text;
    span.appendChild(inner);
    return span;
  }

  /* For line reveal we don't rely on hard <br>; we measure line
     boxes after layout, then group words per rendered line.
     This reflows when fonts load, so we re-split once more when
     fonts are ready. */

  function splitLines(node) {
    var text = node.textContent.replace(/\s+/g, " ").trim();
    var words = text.split(" ");

    if (!words.length || (words.length === 1 && !words[0])) {
      return [];
    }

    node.textContent = "";
    node.appendChild(srWrap(text));

    // Temporarily append calibrated measure node to detect line boxes.
    var cs = getComputedStyle(node);
    var measure = document.createElement("span");
    measure.style.position = "absolute";
    measure.style.visibility = "hidden";
    measure.style.top = "0";
    measure.style.left = "-9999px";
    measure.style.width = cs.width;
    measure.style.fontSize = cs.fontSize;
    measure.style.fontFamily = cs.fontFamily;
    measure.style.fontWeight = cs.fontWeight;
    measure.style.fontStyle = cs.fontStyle;
    measure.style.letterSpacing = cs.letterSpacing;
    measure.style.lineHeight = cs.lineHeight;
    measure.style.wordBreak = cs.wordBreak;
    measure.style.whiteSpace =
      cs.whiteSpace === "nowrap" ? "nowrap" : "normal";
    measure.style.padding = "0";
    measure.style.margin = "0";

    words.forEach(function (w, i) {
      if (i > 0) measure.appendChild(document.createTextNode(" "));
      var wx = document.createElement("span");
      wx.textContent = w;
      wx.style.display = "inline-block";
      wx.setAttribute("data-mi", String(i));
      measure.appendChild(wx);
    });

    node.appendChild(measure);
    var groups = {};
    var measureNodes = measure.querySelectorAll("[data-mi]");
    var prevTop = null;
    var lineIdx = -1;
    Array.prototype.forEach.call(measureNodes, function (mx) {
      var top = mx.offsetTop;
      if (prevTop === null || Math.abs(top - prevTop) > 2) {
        lineIdx++;
        prevTop = top;
      }
      if (!groups[lineIdx]) groups[lineIdx] = [];
      groups[lineIdx].push(parseInt(mx.getAttribute("data-mi"), 10));
    });
    node.removeChild(measure);

    if (lineIdx === -1) return [];

    var sorted = Object.keys(groups)
      .sort(function (a, b) { return parseInt(a, 10) - parseInt(b, 10); })
      .map(function (k) { return groups[k]; });

    var frag = document.createDocumentFragment();
    sorted.forEach(function (idxs, lineI) {
      var lineBox = document.createElement("span");
      lineBox.setAttribute("data-tline", "");
      lineBox.style.display = "block";
      lineBox.style.overflow = "hidden";
      idxs.forEach(function (wi, i) {
        if (i > 0) lineBox.appendChild(document.createTextNode(" "));
        var tok = makeToken(words[wi]);
        tok.style.setProperty("--ti", String(lineI * 3 + i));
        lineBox.appendChild(tok);
      });
      frag.appendChild(lineBox);
      if (lineI < sorted.length - 1) {
        frag.appendChild(document.createTextNode(" "));
      }
    });
    node.appendChild(frag);
    return Array.prototype.slice.call(node.querySelectorAll("[data-token]"));
  }

  var splitTasks = [];

  document.querySelectorAll("[data-char-reveal]").forEach(function (el) {
    var inner = el.cloneNode(true);
    el.textContent = "";
    el.appendChild(srWrap(inner.textContent));
    var chars = inner.textContent;
    var frag = document.createDocumentFragment();
    for (var i = 0; i < chars.length; i++) {
      var ch = chars[i];
      if (ch === " ") {
        frag.appendChild(document.createTextNode(" "));
        continue;
      }
      var tok = document.createElement("span");
      tok.setAttribute("data-token", "");
      tok.style.setProperty("--ti", i);
      tok.style.display = "inline-block";
      var inw = document.createElement("span");
      inw.textContent = ch;
      tok.appendChild(inw);
      frag.appendChild(tok);
    }
    var wrapper = document.createElement("span");
    wrapper.style.display = "inline";
    wrapper.appendChild(frag);
    el.appendChild(wrapper);
  });

  document.querySelectorAll("[data-word-reveal]").forEach(function (el) {
    var text = el.textContent.trim();
    var words = text.split(/\s+/);
    el.textContent = "";
    el.appendChild(srWrap(text));
    var w = document.createElement("span");
    w.style.display = "inline";
    words.forEach(function (word, i) {
      if (i > 0) w.appendChild(document.createTextNode(" "));
      var tok = document.createElement("span");
      tok.setAttribute("data-token", "");
      tok.style.setProperty("--ti", i);
      tok.style.display = "inline-block";
      var inw = document.createElement("span");
      inw.textContent = word;
      tok.appendChild(inw);
      w.appendChild(tok);
    });
    el.appendChild(w);
  });

  document.querySelectorAll("[data-line-reveal]").forEach(function (el) {
    splitTasks.push(el);
  });

  function runLineSplit() {
    splitTasks.forEach(function (el) {
      // reset if already split
      el.querySelectorAll("[data-token], [data-tline], .sr-only").forEach(function (n) {
        n.parentNode && n.parentNode.removeChild(n);
      });
      if (el.getAttribute("data-original-text")) {
        el.textContent = el.getAttribute("data-original-text");
      } else {
        el.setAttribute("data-original-text", el.textContent);
      }
      splitLines(el);
    });
  }

  // Run line split once after fonts are ready (so line boxes are correct).
  if (splitTasks.length) {
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(runLineSplit, runLineSplit);
    } else {
      runLineSplit();
    }
    setTimeout(runLineSplit, 600);
    var resizeRan = false;
    var resizeTm = null;
    window.addEventListener("resize", function () {
      if (resizeTm) clearTimeout(resizeTm);
      resizeTm = setTimeout(function () {
        if (!resizeRan || splitTasks.length) runLineSplit();
      }, 250);
    });
  }

  /* Reveal tokens when their host element becomes visible,
     or when the host is in the hero (revealed on load). */
  function activateTokens(host) {
    if (!host) return;
    var tokens = host.querySelectorAll("[data-token]");
    tokens.forEach(function (t, i) {
      t.classList.add("is-in");
    });
  }



  var revealTargets = document.querySelectorAll(".reveal");

  if ("IntersectionObserver" in window) {
    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            activateTokens(entry.target);
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.04, rootMargin: "0px 0px 0px 0px" }
    );

    // Clip-path reveal targets hide their own pixels, which can make
    // intersectionRatio read as 0 on Chromium. Watch them with a
    // dedicated, eagerly-firing observer so they still reveal.
    var clipObserver = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            activateTokens(entry.target);
            clipObserver.unobserve(entry.target);
          }
        });
      },
      { threshold: 0, rootMargin: "0px 0px -8% 0px" }
    );

    revealTargets.forEach(function (target) {
      if (target.getAttribute("data-reveal") === "clip" || target.getAttribute("data-reveal") === "clip-l") {
        clipObserver.observe(target);
      } else {
        observer.observe(target);
      }
    });
  } else {
    revealTargets.forEach(function (target) {
      target.classList.add("is-visible");
      activateTokens(target);
    });
  }

  /* ---------- Hero glyph reveal ---------- */

  var heroName = document.querySelector('.hero__name[data-char-reveal]');
  var heroWord = document.querySelector('.hero [data-word-reveal]');

  function activateHeroGlyphs() {
    if (heroName) {
      var tokens = heroName.querySelectorAll("[data-token]");
      tokens.forEach(function (t, i) {
        setTimeout(function () { t.classList.add("is-in"); }, 700 + i * 90);
      });
    }
    if (heroWord) {
      var ws = heroWord.querySelectorAll("[data-token]");
      ws.forEach(function (t, i) {
        setTimeout(function () { t.classList.add("is-in"); }, 560 + i * 60);
      });
    }
  }

  requestAnimationFrame(activateHeroGlyphs);
  setTimeout(activateHeroGlyphs, 200);

  /* ---------- Hero cinematic scroll ---------- */

  var reducedMotion =
    window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  var hero = document.querySelector("[data-hero]");
  var heroMedia = document.querySelector("[data-hero-media]");
  var heroVideo = heroMedia ? heroMedia.querySelector(".hero__video[data-hero-video]") : null;
  var heroFallback = heroMedia ? heroMedia.querySelector(".hero__fallback") : null;
  var heroImg = heroFallback ? heroFallback.querySelector("img") : null;
  var heroLoader = heroMedia ? heroMedia.querySelector(".hero__loader") : null;
  var soundBtn = document.querySelector("[data-sound-toggle]");
  var soundEnabled = false;

  /* Hero loader: hide when video can play */
  if (heroLoader && heroVideo) {
    function onVideoReady() {
      heroVideo.classList.add("is-loaded");
      heroFallback.classList.add("is-hidden");
      heroLoader.classList.add("is-hidden");
      heroVideo.removeEventListener("canplay", onVideoReady);
      heroVideo.removeEventListener("error", onVideoError);
    }
    function onVideoError() {
      heroFallback.classList.remove("is-hidden");
      heroLoader.classList.add("is-hidden");
      heroVideo.style.display = "none";
      heroVideo.removeEventListener("canplay", onVideoReady);
      heroVideo.removeEventListener("error", onVideoError);
    }
    heroVideo.addEventListener("canplay", onVideoReady);
    heroVideo.addEventListener("error", onVideoError);
    if (heroVideo.readyState >= 3) {
      onVideoReady();
    }
  }

  /* Sound toggle: mute/unmute the SAME video */
  if (soundBtn && heroVideo) {
    soundBtn.addEventListener("click", function () {
      soundEnabled = !soundEnabled;
      heroVideo.muted = !soundEnabled;
      soundBtn.classList.toggle("is-on", soundEnabled);
      soundBtn.setAttribute("aria-pressed", soundEnabled);
      soundBtn.setAttribute("aria-label", soundEnabled ? "소리 끄기" : "소리 켜기");
    });

    // Pause when page hidden
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) {
        heroVideo.pause();
      } else {
        heroVideo.play().catch(function () { /* ignore */ });
      }
    });
  }

  if (hero && (heroVideo || heroImg) && !reducedMotion) {
    var raf = null;
    function updateHero() {
      raf = null;
      var rect = hero.getBoundingClientRect();
      var h = hero.offsetHeight || window.innerHeight;
      var p = Math.min(Math.max(-rect.top / h, 0), 1);
      var scale = 1 + p * 0.06;
      var y = -p * 24;
      var blur = p * 4;
      var bright = 1 - p * 0.18;
      // Target the currently visible video
      var target = null;
      if (soundEnabled && heroVideoSound && heroVideoSound.classList.contains("is-playing")) {
        target = heroVideoSound;
      } else if (heroVideo && heroVideo.classList.contains("is-loaded")) {
        target = heroVideo;
      } else {
        target = heroImg;
      }
      if (target) {
        target.style.transform =
          "translate3d(0," + y.toFixed(2) + "px,0) scale(" + scale.toFixed(4) + ")";
        target.style.filter = "blur(" + blur + "px) brightness(" + bright.toFixed(3) + ")";
      }
      var copy = hero.querySelector(".hero__copy");
      if (copy) {
        copy.style.opacity = Math.max(1 - p * 1.4, 0).toString();
        copy.style.transform = "translateY(" + (p * -28).toFixed(1) + "px)";
      }
      var scrollInd = hero.querySelector(".hero__scroll");
      if (scrollInd) {
        scrollInd.style.opacity = Math.max(1 - p * 2.2, 0).toString();
      }
    }

    function scheduleUpdate() {
      if (raf) return;
      raf = requestAnimationFrame(updateHero);
    }

    window.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("resize", scheduleUpdate, { passive: true });
    updateHero();
  }

  /* ---------- Parallax on photo frames ---------- */

  var parallaxNodes = Array.prototype.slice.call(document.querySelectorAll("[data-parallax]"));
  var parallaxImgs = [];

  if (parallaxNodes.length && !reducedMotion) {
    parallaxNodes.forEach(function (frame) {
      var img = frame.querySelector("img");
      if (img) {
        parallaxImgs.push({ frame: frame, img: img, speed: parseFloat(frame.getAttribute("data-parallax")) || 0.08 });
      }
    });
  }

  if (parallaxImgs.length) {
    var pRaf = null;
    function updateParallax() {
      pRaf = null;
      var vh = window.innerHeight || document.documentElement.clientHeight;
      parallaxImgs.forEach(function (item) {
        var rect = item.frame.getBoundingClientRect();
        if (rect.bottom < -40 || rect.top > vh + 40) return;
        // how far through the viewport the frame is centered: -1..1
        var center = rect.top + rect.height / 2;
        var t = (center - vh / 2) / (vh / 2 + rect.height / 2);
        var py = (-t * item.speed * 100).toFixed(2);
        item.img.style.setProperty("--py", py + "%");
      });
    }
    function scheduleParallax() {
      if (pRaf) return;
      pRaf = requestAnimationFrame(updateParallax);
    }
    window.addEventListener("scroll", scheduleParallax, { passive: true });
    window.addEventListener("resize", scheduleParallax, { passive: true });
    updateParallax();
  }

  /* ---------- Masonry individual tile reveal ---------- */

  var masonryTiles = Array.prototype.slice.call(document.querySelectorAll(".masonry .masonry__item"));
  if (masonryTiles.length && "IntersectionObserver" in window) {
    var masonryObserver = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            masonryObserver.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.08, rootMargin: "0px 0px -4% 0px" }
    );
    masonryTiles.forEach(function (tile, i) {
      var dir = tile.getAttribute("data-reveal") || "up";
      var rx = 0, ry = 30;
      if (dir === "left") { rx = 44; ry = 18; }
      else if (dir === "right") { rx = -44; ry = 18; }
      else if (dir === "down") { ry = -36; }
      else if (dir === "zoom") { tile.style.setProperty("--ps", "1.06"); ry = 0; }
      tile.style.setProperty("--rx", rx + "px");
      tile.style.setProperty("--ry", ry + "px");
      tile.style.setProperty("--gi", i % 6);
      masonryObserver.observe(tile);
    });
  } else if (masonryTiles.length) {
    masonryTiles.forEach(function (tile) { tile.classList.add("is-visible"); });
  }


  /* ---------- Gallery shuffle (randomize order on load) ---------- */
  (function () {
    var masonry = document.querySelector(".masonry");
    if (!masonry) return;
    var items = Array.prototype.slice.call(masonry.querySelectorAll(".masonry__item"));
    if (items.length < 2) return;

    // Fisher-Yates shuffle
    for (var i = items.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var temp = items[i];
      items[i] = items[j];
      items[j] = temp;
    }

    // Re-append in shuffled order and update indices
    items.forEach(function (item, idx) {
      item.setAttribute("data-gallery-index", String(idx));
      masonry.appendChild(item);
    });

    // Re-fetch galleryItems for lightbox to use the new order (masonry + chrono)
    galleryItems = Array.prototype.slice.call(document.querySelectorAll(".masonry__item, .chrono__gallery .chrono__photo"));
  })();

  var galleryItems = Array.prototype.slice.call(document.querySelectorAll(".masonry__item, .chrono__gallery .chrono__photo"));
  var lightbox = document.querySelector("[data-lightbox]");
  var lightboxImage = lightbox && lightbox.querySelector("[data-lightbox-image]");
  var lightboxImg = lightbox && lightbox.querySelector("[data-lightbox-img]");
  var lightboxCaption = lightbox && lightbox.querySelector("[data-lightbox-caption]");
  var lightboxCounter = lightbox && lightbox.querySelector("[data-lightbox-counter]");
  var lightboxDialog = lightbox && lightbox.querySelector(".lightbox__dialog");
  var lightboxVideo = lightbox && lightbox.querySelector("[data-lightbox-video]");
  var activePicture = lightboxImg ? lightboxImg.closest("picture") : null;
  var currentIndex = 0;
  var lastFocused = null;

  // Lightbox slide: rigid two-layer translate, keep in sync with css/style.css (0.35s).
  var LIGHTBOX_SLIDE_MS = 350;
  var LIGHTBOX_SLIDE_GAP = 28;
  var lightboxBusy = false;
  var lightboxSeq = 0;
  var lightboxPreloaded = {};
  var reduceMotionQuery = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;

  function getGalleryEntry(index) {
    var count = galleryItems.length;
    if (!count) {
      return null;
    }
    var normalized = ((index % count) + count) % count;
    var item = galleryItems[normalized];
    if (!item) {
      return null;
    }
    var thumb = item.querySelector("img");
    return {
      index: normalized,
      type: item.getAttribute("data-type") || "image",
      src: item.getAttribute("data-src") || (thumb ? thumb.getAttribute("src") : ""),
      webp: item.getAttribute("data-webp") || "",
      poster: item.getAttribute("data-poster") || "",
      alt: (thumb && thumb.getAttribute("alt")) || "",
      caption: item.getAttribute("data-caption") || ""
    };
  }

  function refreshLightboxMeta(entry) {
    if (lightboxCaption) {
      lightboxCaption.textContent = entry.caption;
    }
    if (lightboxCounter) {
      lightboxCounter.textContent =
        String(entry.index + 1).padStart(2, "0") +
        " / " +
        String(galleryItems.length).padStart(2, "0");
    }
  }

  function fillLightboxPicture(picture, entry) {
    if (!picture || !entry) {
      return;
    }
    var source = picture.querySelector("source");
    var img = picture.querySelector("img");
    if (source) {
      if (entry.webp) {
        source.srcset = entry.webp;
      } else {
        source.removeAttribute("srcset");
      }
    }
    if (img) {
      img.src = entry.src;
      img.alt = entry.alt;
    }
  }

  function preloadLightboxIndex(index) {
    var entry = getGalleryEntry(index);
    if (!entry || entry.type === "video") {
      return;
    }
    var url = entry.webp || entry.src;
    if (!url || lightboxPreloaded[url]) {
      return;
    }
    var img = new Image();
    img.decoding = "async";
    img.src = url;
    lightboxPreloaded[url] = img;
  }

  function preloadLightboxNeighbors() {
    if (galleryItems.length < 2) {
      return;
    }
    preloadLightboxIndex(currentIndex + 1);
    preloadLightboxIndex(currentIndex - 1);
  }

  function whenPictureReady(picture, callback) {
    var img = picture ? picture.querySelector("img") : null;
    var called = false;
    function done() {
      if (called) {
        return;
      }
      called = true;
      callback();
    }
    if (!img) {
      done();
      return;
    }
    function afterDecode() {
      if (img.decode) {
        img.decode().then(done, done);
      } else {
        done();
      }
    }
    if (img.complete && img.naturalWidth > 0) {
      afterDecode();
      return;
    }
    img.addEventListener("load", afterDecode, { once: true });
    img.addEventListener("error", done, { once: true });
  }

  function createSlideLayer(entry) {
    var layer = document.createElement("div");
    layer.className = "lightbox__layer";
    layer.setAttribute("aria-hidden", "true");
    var picture = activePicture.cloneNode(true);
    picture.removeAttribute("style");
    fillLightboxPicture(picture, entry);
    layer.appendChild(picture);
    lightboxImage.appendChild(layer);
    return { layer: layer, picture: picture };
  }

  function removeSlideLayer(layer) {
    if (layer && layer.parentNode) {
      layer.parentNode.removeChild(layer);
    }
  }

  function cancelLightboxTransitions() {
    lightboxSeq += 1;
    lightboxBusy = false;
    if (lightboxImage) {
      lightboxImage.classList.remove("is-dragging", "is-sliding");
      var layers = lightboxImage.querySelectorAll(".lightbox__layer");
      for (var i = 0; i < layers.length; i++) {
        removeSlideLayer(layers[i]);
      }
    }
    if (activePicture) {
      activePicture.style.transition = "none";
      activePicture.style.transform = "";
      void activePicture.offsetWidth;
      activePicture.style.transition = "";
    }
  }

  function finishLightboxSlide(entry, layer) {
    if (activePicture) {
      activePicture.style.transition = "none";
      activePicture.style.transform = "";
      fillLightboxPicture(activePicture, entry);
      void activePicture.offsetWidth;
      activePicture.style.transition = "";
    }
    removeSlideLayer(layer);
    if (lightboxImage) {
      lightboxImage.classList.remove("is-sliding");
    }
    lightboxBusy = false;
    preloadLightboxNeighbors();
  }

  function runLightboxSlide(seq, entry, direction, layerInfo, dist) {
    if (seq !== lightboxSeq) {
      removeSlideLayer(layerInfo.layer);
      return;
    }
    var incoming = layerInfo.picture;
    var sign = direction === "next" ? -1 : 1;

    currentIndex = entry.index;
    refreshLightboxMeta(entry);
    lightboxImage.classList.add("is-sliding");
    activePicture.style.transform = "translateX(" + (sign * dist) + "px)";
    incoming.style.transform = "translateX(0px)";

    var finished = false;
    function complete() {
      if (finished) {
        return;
      }
      finished = true;
      if (seq !== lightboxSeq) {
        return;
      }
      finishLightboxSlide(entry, layerInfo.layer);
    }
    incoming.addEventListener("transitionend", function (event) {
      if (event.target === incoming && event.propertyName === "transform") {
        complete();
      }
    });
    window.setTimeout(complete, LIGHTBOX_SLIDE_MS + 90);
  }

  function pauseLightboxVideo() {
    if (!lightboxVideo) {
      return;
    }
    lightboxVideo.pause();
    lightboxVideo.removeAttribute("src");
    lightboxVideo.hidden = true;
  }

  function showLightboxEntry(entry) {
    if (!entry) {
      return;
    }
    var isVideo = entry.type === "video";
    if (lightboxVideo) {
      if (isVideo) {
        activePicture.hidden = true;
        lightboxVideo.hidden = false;
        lightboxVideo.poster = entry.poster || "";
        if (lightboxVideo.getAttribute("src") !== entry.src) {
          lightboxVideo.src = entry.src;
        }
        var playPromise = lightboxVideo.play();
        if (playPromise && playPromise.catch) {
          playPromise.catch(function () {});
        }
      } else {
        pauseLightboxVideo();
        activePicture.hidden = false;
        fillLightboxPicture(activePicture, entry);
      }
    } else {
      fillLightboxPicture(activePicture, entry);
    }
    refreshLightboxMeta(entry);
  }

  function navigateLightbox(step) {
    if (!lightbox || !activePicture || galleryItems.length < 2 || lightboxBusy) {
      return;
    }
    var direction = step > 0 ? "next" : "prev";
    var entry = getGalleryEntry(currentIndex + step);
    var currentEntry = getGalleryEntry(currentIndex);
    if (!entry) {
      return;
    }
    var involvesVideo = entry.type === "video" || (currentEntry && currentEntry.type === "video");
    if (involvesVideo || (reduceMotionQuery && reduceMotionQuery.matches)) {
      currentIndex = entry.index;
      showLightboxEntry(entry);
      preloadLightboxNeighbors();
      return;
    }

    lightboxBusy = true;
    var seq = ++lightboxSeq;
    var layerInfo = createSlideLayer(entry);
    whenPictureReady(layerInfo.picture, function () {
      window.requestAnimationFrame(function () {
        if (seq !== lightboxSeq) {
          return;
        }
        var dist = (activePicture.offsetWidth + layerInfo.picture.offsetWidth) / 2 + LIGHTBOX_SLIDE_GAP;
        var sign = direction === "next" ? -1 : 1;
        layerInfo.picture.style.transition = "none";
        layerInfo.picture.style.transform = "translateX(" + (-sign * dist) + "px)";
        layerInfo.layer.classList.add("is-visible");
        void lightboxImage.offsetWidth;
        layerInfo.picture.style.transition = "";
        runLightboxSlide(seq, entry, direction, layerInfo, dist);
      });
    });
  }

  function showLightboxImage(index) {
    var entry = getGalleryEntry(index);
    if (!entry || !activePicture) {
      return;
    }
    cancelLightboxTransitions();
    currentIndex = entry.index;
    showLightboxEntry(entry);
  }

  function openLightbox(index) {
    if (!lightbox || galleryItems.length === 0) {
      return;
    }
    lastFocused = document.activeElement;
    showLightboxImage(index);
    lightbox.hidden = false;
    document.body.style.overflow = "hidden";
    lightboxDialog.focus();
    document.addEventListener("keydown", onLightboxKeydown);
    preloadLightboxNeighbors();
  }

  function closeLightbox() {
    if (!lightbox) {
      return;
    }
    cancelLightboxTransitions();
    pauseLightboxVideo();
    if (activePicture) {
      activePicture.hidden = false;
    }
    lightbox.hidden = true;
    document.body.style.overflow = "";
    document.removeEventListener("keydown", onLightboxKeydown);
    if (lastFocused && typeof lastFocused.focus === "function") {
      lastFocused.focus();
    }
  }

  function onLightboxKeydown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeLightbox();
    } else if (event.key === "ArrowRight" && document.activeElement !== lightboxVideo) {
      event.preventDefault();
      navigateLightbox(1);
    } else if (event.key === "ArrowLeft" && document.activeElement !== lightboxVideo) {
      event.preventDefault();
      navigateLightbox(-1);
    } else if (event.key === "Tab") {
      trapFocus(event);
    }
  }

  function trapFocus(event) {
    if (!lightbox) {
      return;
    }
    var focusables = lightbox.querySelectorAll('button:not([hidden]), [href], [tabindex]:not([tabindex="-1"])');
    if (focusables.length === 0) {
      return;
    }
    var first = focusables[0];
    var last = focusables[focusables.length - 1];

    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function bindLightboxSwipe() {
    if (!lightboxImage || !activePicture) {
      return;
    }

    var DRAG_SLOP = 7;
    var startX = null;
    var startY = null;
    var axis = null;
    var drag = null;

    function cleanupDrag(info) {
      if (info) {
        removeSlideLayer(info.layer);
      }
    }

    function applyDrag(info) {
      var offset = info.direction === "next" ? info.dist : -info.dist;
      activePicture.style.transform = "translateX(" + info.dx + "px)";
      info.picture.style.transform = "translateX(" + (info.dx + offset) + "px)";
    }

    function trackDrag(dx) {
      if (lightboxBusy || galleryItems.length < 2) {
        return;
      }
      var direction = dx < 0 ? "next" : "prev";
      if (drag && drag.direction !== direction) {
        cleanupDrag(drag);
        drag = null;
      }
      if (!drag) {
        var entry = getGalleryEntry(currentIndex + (direction === "next" ? 1 : -1));
        if (!entry) {
          return;
        }
        var layerInfo = createSlideLayer(entry);
        var info = {
          direction: direction,
          entry: entry,
          layer: layerInfo.layer,
          picture: layerInfo.picture,
          dist: null,
          dx: dx
        };
        drag = info;
        lightboxImage.classList.add("is-dragging");
        whenPictureReady(info.picture, function () {
          if (drag !== info) {
            return;
          }
          info.dist = (activePicture.offsetWidth + info.picture.offsetWidth) / 2 + LIGHTBOX_SLIDE_GAP;
          applyDrag(info);
          info.layer.classList.add("is-visible");
        });
      }
      drag.dx = dx;
      if (drag.dist !== null) {
        applyDrag(drag);
      }
    }

    function endDrag() {
      if (startX === null) {
        return;
      }
      startX = null;
      startY = null;
      axis = null;
      var info = drag;
      drag = null;
      lightboxImage.classList.remove("is-dragging");

      if (!info) {
        return;
      }
      if (info.dist === null) {
        cleanupDrag(info);
        activePicture.style.transform = "";
        return;
      }

      var threshold = Math.max(56, Math.min(110, info.dist * 0.2));
      var commit =
        (info.direction === "next" && info.dx <= -threshold) ||
        (info.direction === "prev" && info.dx >= threshold);

      if (commit) {
        lightboxBusy = true;
        var seq = ++lightboxSeq;
        runLightboxSlide(seq, info.entry, info.direction, info, info.dist);
        return;
      }

      activePicture.style.transform = "";
      info.picture.style.transform =
        "translateX(" + (info.direction === "next" ? info.dist : -info.dist) + "px)";
      var layer = info.layer;
      var picture = info.picture;
      var cleaned = false;
      function cleanup() {
        if (cleaned) {
          return;
        }
        cleaned = true;
        removeSlideLayer(layer);
      }
      picture.addEventListener("transitionend", function (event) {
        if (event.target === picture && event.propertyName === "transform") {
          cleanup();
        }
      });
      window.setTimeout(cleanup, LIGHTBOX_SLIDE_MS + 90);
    }

    lightboxImage.addEventListener("pointerdown", function (event) {
      if (lightboxVideo && !lightboxVideo.hidden) {
        return;
      }
      if (lightboxBusy || galleryItems.length < 2) {
        return;
      }
      if (event.pointerType === "mouse" && event.button !== 0) {
        return;
      }
      startX = event.clientX;
      startY = event.clientY;
      axis = null;
      drag = null;
    });

    lightboxImage.addEventListener("pointermove", function (event) {
      if (startX === null) {
        return;
      }
      var dx = event.clientX - startX;
      var dy = event.clientY - startY;
      if (axis === null) {
        if (Math.abs(dx) < DRAG_SLOP && Math.abs(dy) < DRAG_SLOP) {
          return;
        }
        axis = Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
      }
      if (axis !== "x") {
        return;
      }
      trackDrag(dx);
    });

    lightboxImage.addEventListener("pointerup", endDrag);
    lightboxImage.addEventListener("pointercancel", endDrag);
    lightboxImage.addEventListener("pointerleave", function () {
      if (startX !== null) {
        endDrag();
      }
    });
  }

  galleryItems.forEach(function (item, index) {
    item.addEventListener("click", function (event) {
      if (event) {
        // chrono gallery are <a> — prevent navigation, use lightbox
        if (item.tagName === "A") {
          event.preventDefault();
        }
      }
      openLightbox(index);
    });
  });

  if (lightbox) {
    lightbox.querySelectorAll("[data-lightbox-close]").forEach(function (el) {
      el.addEventListener("click", closeLightbox);
    });

    var prevButton = lightbox.querySelector("[data-lightbox-prev]");
    var nextButton = lightbox.querySelector("[data-lightbox-next]");

    if (prevButton) {
      prevButton.addEventListener("click", function () {
        navigateLightbox(-1);
      });
    }
    if (nextButton) {
      nextButton.addEventListener("click", function () {
        navigateLightbox(1);
      });
    }

    bindLightboxSwipe();
  }

  /* ---------- Chrono sort (oldest/newest, remembered per device) ---------- */

  var chronoSortButton = document.querySelector("[data-chrono-sort]");
  var chronoList = document.querySelector(".chrono__list");

  if (chronoSortButton && chronoList) {
    var chronoSortLabel = chronoSortButton.querySelector("[data-chrono-sort-label]");
    var chronoEntries = Array.prototype.filter.call(chronoList.children, function (child) {
      return child.tagName === "LI";
    });
    var chronoDescending = false;

    try {
      chronoDescending = localStorage.getItem("chrono-sort") === "desc";
    } catch (error) {}

    function applyChronoSort(descending, persist) {
      chronoDescending = descending;
      if (descending) {
        chronoEntries
          .slice()
          .reverse()
          .forEach(function (entry) {
            chronoList.appendChild(entry);
          });
      } else {
        chronoEntries.forEach(function (entry) {
          chronoList.appendChild(entry);
        });
      }
      chronoSortButton.setAttribute("aria-pressed", descending ? "true" : "false");
      if (chronoSortLabel) {
        chronoSortLabel.textContent = descending ? "최신 → 과거" : "과거 → 최신";
      }
      if (persist) {
        try {
          localStorage.setItem("chrono-sort", descending ? "desc" : "asc");
        } catch (error) {}
      }
    }

    applyChronoSort(chronoDescending, false);

    chronoSortButton.addEventListener("click", function () {
      applyChronoSort(!chronoDescending, true);
    });
  }

  /* ---------- Calendar ---------- */

  var calendarButton = document.querySelector("[data-calendar]");

  if (calendarButton) {
    calendarButton.addEventListener("click", function () {
      var ics = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Invitation//Yuho First Birthday//KO",
        "BEGIN:VEVENT",
        "UID:yuho-first-birthday-20260817",
        "DTSTAMP:20260101T000000Z",
        "DTSTART;TZID=Asia/Seoul:20260817T113000",
        "DTEND;TZID=Asia/Seoul:20260817T133000",
        "SUMMARY:유호의 첫돌",
        "LOCATION:더우미제 스튜디오, 경기도 용인시 기흥구 사은로 175",
        "DESCRIPTION:2026년 8월 17일 월요일 오전 11시 30분부터 오후 1시 30분까지",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n");

      var blob = new Blob(["\ufeff" + ics], { type: "text/calendar;charset=utf-8" });
      var url = URL.createObjectURL(blob);
      var link = document.createElement("a");
      link.href = url;
      link.download = "yuho-first-birthday-2026-08-17.ics";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(function () {
        URL.revokeObjectURL(url);
      }, 1000);
    });
  }

  /* ---------- Kakao Map ---------- */

  var mapContainer = document.querySelector("[data-map]");
  var KAKAO_JS_KEY = mapContainer ? mapContainer.getAttribute("data-kakao-key") || "" : "";
  var KAKAO_SDK_URL =
    "https://dapi.kakao.com/v2/maps/sdk.js?appkey=" + encodeURIComponent(KAKAO_JS_KEY) + "&autoload=false";
  var kakaoMapStarted = false;

  function initKakaoMap() {
    if (!mapContainer || !window.kakao || !window.kakao.maps) {
      return;
    }

    var lat = parseFloat(mapContainer.getAttribute("data-map-lat")) || 37.2559;
    var lng = parseFloat(mapContainer.getAttribute("data-map-lng")) || 127.1247;
    var fallback = mapContainer.querySelector(".map__fallback");
    var tilesLoaded = false;

    var options = {
      center: new window.kakao.maps.LatLng(lat, lng),
      level: 4,
    };

    var map = new window.kakao.maps.Map(mapContainer, options);

    var markerImage = new window.kakao.maps.MarkerImage(
      "./assets/map-marker.svg",
      new window.kakao.maps.Size(40, 40),
      { offset: new window.kakao.maps.Point(20, 38) }
    );

    var marker = new window.kakao.maps.Marker({
      position: new window.kakao.maps.LatLng(lat, lng),
      image: markerImage,
      map: map,
    });

    window.kakao.maps.event.addListener(map, "tileloaded", function () {
      if (!tilesLoaded) {
        tilesLoaded = true;
        if (fallback) {
          fallback.hidden = true;
        }
      }
    });

    setTimeout(function () {
      if (!tilesLoaded && fallback) {
        fallback.hidden = false;
      }
    }, 8000);
  }

  function startKakaoMap() {
    if (kakaoMapStarted || !mapContainer || !KAKAO_JS_KEY) {
      return;
    }
    kakaoMapStarted = true;

    var script = document.createElement("script");
    script.src = KAKAO_SDK_URL;
    script.async = true;
    script.onload = function () {
      if (window.kakao && window.kakao.maps && window.kakao.maps.load) {
        window.kakao.maps.load(initKakaoMap);
      }
    };
    script.onerror = function () {};
    document.head.appendChild(script);
  }

  if (mapContainer && KAKAO_JS_KEY) {
    if ("IntersectionObserver" in window) {
      var mapObserver = new IntersectionObserver(
        function (entries) {
          entries.forEach(function (entry) {
            if (entry.isIntersecting) {
              startKakaoMap();
              mapObserver.disconnect();
            }
          });
        },
        { rootMargin: "200px 0px" }
      );
      mapObserver.observe(mapContainer);
    } else {
      startKakaoMap();
    }
  }
})();
