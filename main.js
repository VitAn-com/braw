/* ==========================================================================
   Brawlhalla Algerian — main.js (Full - Curved Palm Paths + Space Float)
   - الشخصية تشتغل مرة واحدة وتتوقف على آخر فريم (Canvas WebP)
   - كل أيقونة تطلع من النقطة الحمراء (راحة اليد) صغيرة جداً
   - تمشي على مسار منحني (Quadratic Bezier) لمكان ثابت من 3 أماكن حول كل يد
   - تطلع وحدة ورا الثانية ببطأ، تكبر شوي شوي، ثم تطوف بهدوء كالفضاء
   ========================================================================== */

(() => {
  'use strict';

  const CONFIG = {
    defaultLang: 'en',
    storageKey: 'bh_algerian_lang',

    firstIconDelayMs: 250,       // بداية أول أيقونة بعد فتح اليدين
    iconStaggerMs: 780,          // الفرق بين كل أيقونة والتي تليها (ببطأ وواضح)
    flightDurationMs: 1150,      // مدة الطيران من راحة اليد للمكان المحدد

    fallbackCharDurationMs: 1700,
    parallaxStrength: 12
  };

  const htmlEl = document.documentElement;
  const langToggleBtn = document.getElementById('langToggle');
  const langToggleLabel = document.getElementById('langToggleLabel');

  const characterStage = document.getElementById('characterStage');
  const wolfAnimationImg = document.getElementById('wolfAnimation');
  const socialIcons = Array.from(document.querySelectorAll('.social-icon'));
  const skipIntroBtn = document.getElementById('skipIntro');

  let currentLang = CONFIG.defaultLang;
  let sequenceToken = 0;
  let characterFinished = false;
  let fallbackTimer = null;

  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const isTouchDevice = window.matchMedia('(hover: none), (pointer: coarse)').matches;

  /* Canvas WebP player state */
  let canvasPlayer = null;
  let canvasEl = null;
  let ctx = null;
  let frameBitmaps = [];
  let bitmapsPromise = null;
  let bitmapsLoaded = false;
  let playTimer = null;
  let lastRenderedFrame = -1;

  /* Icon animation tracking */
  let iconTimeouts = [];
  let iconRafs = [];

  /* ========================================================================
     1) Language (EN LTR ↔ AR RTL)
     ======================================================================== */
  function getSavedLang() {
    try {
      const saved = localStorage.getItem(CONFIG.storageKey);
      return saved === 'ar' || saved === 'en' ? saved : CONFIG.defaultLang;
    } catch {
      return CONFIG.defaultLang;
    }
  }

  function saveLang(lang) {
    try {
      localStorage.setItem(CONFIG.storageKey, lang);
    } catch {}
  }

  function applyTranslations(lang) {
    document.querySelectorAll('[data-en][data-ar]').forEach((el) => {
      const value = lang === 'ar' ? el.dataset.ar : el.dataset.en;
      if (value !== undefined) el.textContent = value;
    });

    document.querySelectorAll('[data-en-aria][data-ar-aria]').forEach((el) => {
      el.setAttribute('aria-label', lang === 'ar' ? el.dataset.arAria : el.dataset.enAria);
    });

    const titleEl = document.getElementById('pageTitle');
    if (titleEl) {
      titleEl.textContent =
        lang === 'ar'
          ? titleEl.dataset.ar || titleEl.textContent
          : titleEl.dataset.en || titleEl.textContent;
    }
  }

  function updateLangButton(lang) {
    if (!langToggleBtn || !langToggleLabel) return;
    langToggleLabel.textContent = lang === 'ar' ? 'English' : 'العربية';
    langToggleBtn.setAttribute('aria-label', lang === 'ar' ? 'Switch to English' : 'التبديل إلى العربية');
    langToggleBtn.setAttribute('aria-pressed', String(lang === 'ar'));
  }

  function setLanguage(lang, { animate = true, persist = true } = {}) {
    currentLang = lang === 'ar' ? 'ar' : 'en';

    if (animate && !prefersReducedMotion) {
      htmlEl.classList.add('lang-switching');
      window.setTimeout(() => htmlEl.classList.remove('lang-switching'), 550);
    }

    htmlEl.setAttribute('lang', currentLang);
    htmlEl.setAttribute('dir', currentLang === 'ar' ? 'rtl' : 'ltr');

    applyTranslations(currentLang);
    updateLangButton(currentLang);

    if (persist) saveLang(currentLang);
  }

  function initLanguage() {
    const initialLang = getSavedLang();
    setLanguage(initialLang, { animate: false, persist: false });

    if (langToggleBtn) {
      langToggleBtn.addEventListener('click', () => {
        const nextLang = currentLang === 'ar' ? 'en' : 'ar';
        setLanguage(nextLang, { animate: true, persist: true });
        window.setTimeout(() => startFullSequence(), prefersReducedMotion ? 0 : 120);
      });
    }
  }

  /* ========================================================================
     2) WebP Canvas Player (plays once, freezes on last frame)
     ======================================================================== */
  function parseAnimatedWebP(buffer) {
    const view = new DataView(buffer);
    const bytes = new Uint8Array(buffer);
    const readFourCC = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
    const readUint24LE = (o) => bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16);

    if (readFourCC(0) !== 'RIFF' || readFourCC(8) !== 'WEBP') return null;

    let pos = 12;
    let canvasW = 0;
    let canvasH = 0;
    const frames = [];

    while (pos + 8 <= buffer.byteLength) {
      const fourcc = readFourCC(pos);
      const chunkSize = view.getUint32(pos + 4, true);
      const dataStart = pos + 8;
      const dataEnd = dataStart + chunkSize;

      if (fourcc === 'VP8X' && chunkSize >= 10) {
        canvasW = 1 + readUint24LE(dataStart + 4);
        canvasH = 1 + readUint24LE(dataStart + 7);
      } else if (fourcc === 'ANMF' && chunkSize >= 16) {
        const frameX = readUint24LE(dataStart) * 2;
        const frameY = readUint24LE(dataStart + 3) * 2;
        const frameW = 1 + readUint24LE(dataStart + 6);
        const frameH = 1 + readUint24LE(dataStart + 9);
        const duration = readUint24LE(dataStart + 12);
        const flags = bytes[dataStart + 15];
        const blend = (flags & 0x02) === 0;
        const dispose = (flags & 0x01) === 1;

        const subStart = dataStart + 16;
        const subEnd = Math.min(dataEnd, buffer.byteLength);
        let subPos = subStart;
        let hasAlpha = false;
        const subParts = [];

        while (subPos + 8 <= subEnd) {
          const subCC = readFourCC(subPos);
          const subSize = view.getUint32(subPos + 4, true);
          const partStart = subPos;
          const paddedSize = subSize + (subSize & 1);
          const partEnd = Math.min(subPos + 8 + paddedSize, subEnd);

          if (subCC === 'ALPH') hasAlpha = true;
          subParts.push(bytes.subarray(partStart, partEnd));
          subPos = partEnd;
        }

        let innerChunks;
        if (hasAlpha) {
          const vp8x = new Uint8Array(18);
          vp8x.set([0x56, 0x50, 0x38, 0x58], 0);
          vp8x.set([10, 0, 0, 0], 4);
          vp8x[8] = 0x10;
          const wM = frameW - 1;
          vp8x[12] = wM & 0xff;
          vp8x[13] = (wM >> 8) & 0xff;
          vp8x[14] = (wM >> 16) & 0xff;
          const hM = frameH - 1;
          vp8x[15] = hM & 0xff;
          vp8x[16] = (hM >> 8) & 0xff;
          vp8x[17] = (hM >> 16) & 0xff;
          innerChunks = [vp8x, ...subParts];
        } else {
          innerChunks = subParts;
        }

        const innerLength = innerChunks.reduce((s, p) => s + p.length, 0);
        const riffSize = 4 + innerLength;
        const frameBuf = new Uint8Array(8 + riffSize);
        const fv = new DataView(frameBuf.buffer);
        frameBuf.set([0x52, 0x49, 0x46, 0x46], 0);
        fv.setUint32(4, riffSize, true);
        frameBuf.set([0x57, 0x45, 0x42, 0x50], 8);

        let writePos = 12;
        for (const part of innerChunks) {
          frameBuf.set(part, writePos);
          writePos += part.length;
        }

        frames.push({
          blob: new Blob([frameBuf], { type: 'image/webp' }),
          x: frameX,
          y: frameY,
          width: frameW,
          height: frameH,
          duration: Math.max(duration, 30),
          blend,
          dispose
        });
      }

      pos = dataEnd + (chunkSize & 1);
    }

    if (!frames.length) return null;
    if (!canvasW) canvasW = frames[0].width;
    if (!canvasH) canvasH = frames[0].height;
    return { canvasW, canvasH, frames };
  }

  async function decodeFrameBlob(blob) {
    if (typeof createImageBitmap === 'function') {
      try {
        return await createImageBitmap(blob);
      } catch {}
    }
    return await new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = (err) => {
        URL.revokeObjectURL(url);
        reject(err);
      };
      img.src = url;
    });
  }

  async function preloadFrameBitmaps() {
    if (!canvasPlayer) return false;
    if (bitmapsLoaded) return true;
    if (!bitmapsPromise) {
      bitmapsPromise = Promise.all(canvasPlayer.frames.map((f) => decodeFrameBlob(f.blob)))
        .then((bitmaps) => {
          frameBitmaps = bitmaps;
          bitmapsLoaded = true;
          return true;
        })
        .catch((err) => {
          console.warn('WebP decode fallback:', err);
          bitmapsPromise = null;
          return false;
        });
    }
    return bitmapsPromise;
  }

  async function initCanvasPlayer() {
    if (!wolfAnimationImg || !characterStage) return;
    const src = wolfAnimationImg.getAttribute('src');
    if (!src) return;

    try {
      const response = await fetch(src);
      if (!response.ok) throw new Error('Fetch failed');
      const buffer = await response.arrayBuffer();
      const parsed = parseAnimatedWebP(buffer);
      if (!parsed || !parsed.frames.length) throw new Error('Not animated WebP');

      canvasPlayer = parsed;

      canvasEl = document.createElement('canvas');
      canvasEl.id = 'wolfCanvas';
      canvasEl.className = 'wolf-animation';
      canvasEl.width = parsed.canvasW;
      canvasEl.height = parsed.canvasH;
      canvasEl.setAttribute('aria-hidden', 'true');
      ctx = canvasEl.getContext('2d');

      wolfAnimationImg.style.display = 'none';
      wolfAnimationImg.parentNode.insertBefore(canvasEl, wolfAnimationImg.nextSibling);

      await preloadFrameBitmaps();
    } catch {
      canvasPlayer = null;
      canvasEl = null;
      ctx = null;
    }
  }

  function drawCanvasFrame(index) {
    if (!canvasPlayer || !ctx || !frameBitmaps[index]) return;
    const frame = canvasPlayer.frames[index];
    const prevFrame = lastRenderedFrame >= 0 ? canvasPlayer.frames[lastRenderedFrame] : null;

    if (prevFrame && prevFrame.dispose) {
      ctx.clearRect(prevFrame.x, prevFrame.y, prevFrame.width, prevFrame.height);
    }
    if (!frame.blend) {
      ctx.clearRect(frame.x, frame.y, frame.width, frame.height);
    }
    ctx.drawImage(frameBitmaps[index], frame.x, frame.y, frame.width, frame.height);
    lastRenderedFrame = index;
  }

  async function playCharacterOnce(token) {
    if (!canvasPlayer || !ctx) return false;
    if (!bitmapsLoaded) {
      const ok = await preloadFrameBitmaps();
      if (!ok) return false;
    }
    if (token !== sequenceToken) return true;

    if (playTimer) {
      window.clearTimeout(playTimer);
      playTimer = null;
    }

    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    lastRenderedFrame = -1;
    drawCanvasFrame(0);

    const totalFrames = canvasPlayer.frames.length;

    const step = (index) => {
      if (token !== sequenceToken) return;
      const delay = canvasPlayer.frames[index].duration;

      playTimer = window.setTimeout(() => {
        if (token !== sequenceToken) return;
        if (index + 1 < totalFrames) {
          drawCanvasFrame(index + 1);
          step(index + 1);
        } else {
          playTimer = null;
          onCharacterOpened(token);
        }
      }, delay);
    };

    step(0);
    return true;
  }

  function skipCharacterToLastFrame(token) {
    if (!canvasPlayer || !bitmapsLoaded || !ctx) return;
    if (playTimer) {
      window.clearTimeout(playTimer);
      playTimer = null;
    }
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    lastRenderedFrame = -1;
    drawCanvasFrame(canvasPlayer.frames.length - 1);
    onCharacterOpened(token);
  }

  /* ========================================================================
     3) Curved Icon Paths (من النقطة الحمراء على اليد لـ 3 أماكن ثابتة)
     ======================================================================== */

  /* إحداثيات كل أيقونة حول راحة اليد (لـ عرض مسرح 300px، وتُقاس تلقائياً) */
  const ICON_ROUTES = {
    /* اليد اليسرى في الصورة (.hand-right): Discord فوق يسار، TikTok وسط يسار، YouTube تحت يسار */
    'hand-right': [
      { dx: -62,  dy: -108, cx: -14, cy: -78, dur: 3.7, fd: 0.0 },
      { dx: -128, dy: -6,   cx: -68, cy: -14, dur: 4.1, fd: 0.4 },
      { dx: -74,  dy: 102,  cx: -36, cy: 68,  dur: 3.9, fd: 0.8 }
    ],
    /* اليد اليمنى في الصورة (.hand-left): X فوق يمين، Instagram وسط يمين، WhatsApp تحت يمين */
    'hand-left': [
      { dx: 62,  dy: -108, cx: 14, cy: -78, dur: 3.8, fd: 0.2 },
      { dx: 128, dy: -6,   cx: 68, cy: -14, dur: 4.2, fd: 0.6 },
      { dx: 74,  dy: 102,  cx: 36, cy: 68,  dur: 3.6, fd: 1.0 }
    ]
  };

  function clearIconAnimations() {
    iconTimeouts.forEach((id) => window.clearTimeout(id));
    iconTimeouts = [];

    iconRafs.forEach((id) => window.cancelAnimationFrame(id));
    iconRafs = [];
  }

  function resetIconsState() {
    clearIconAnimations();

    socialIcons.forEach((icon) => {
      icon.classList.remove('is-active', 'is-landed');
      icon.style.translate = '';
      icon.style.scale = '';
      icon.style.opacity = '';
      icon.style.setProperty('--tx', '0px');
      icon.style.setProperty('--ty', '0px');
    });
  }

  function setIconLandingVars(icon, route, stageScale) {
    const tx = route.dx * stageScale;
    const ty = route.dy * stageScale;
    icon.style.setProperty('--tx', `${tx.toFixed(1)}px`);
    icon.style.setProperty('--ty', `${ty.toFixed(1)}px`);
    icon.style.setProperty('--float-duration', `${route.dur}s`);
    icon.style.setProperty('--float-delay', `${route.fd}s`);
    return { tx, ty };
  }

  /* تحريك أيقونة واحدة على مسار منحني Quadratic Bezier */
  function flyIconFromPalm(icon, route, stageScale, token) {
    const tx = route.dx * stageScale;
    const ty = route.dy * stageScale;
    const cx = route.cx * stageScale;
    const cy = route.cy * stageScale;

    // إعداد متغيرات الطفو النهائية
    setIconLandingVars(icon, route, stageScale);

    const duration = CONFIG.flightDurationMs;
    const startTime = performance.now();

    // نبدأ من النقطة الحمراء صغيرة جداً وشفافة
    icon.classList.remove('is-landed');
    icon.style.opacity = '0';
    icon.style.translate = '0px 0px';
    icon.style.scale = '0.08';

    function frame(now) {
      if (token !== sequenceToken) return;

      const rawT = Math.min((now - startTime) / duration, 1);
      // تسارع انفلاتي من اليد ثم يهدأ عند الوصول للمكان
      const t = 1 - Math.pow(1 - rawT, 2.6);

      // Quadratic Bezier: P0=(0,0), P1=(cx,cy), P2=(tx,ty)
      const inv = 1 - t;
      const x = 2 * inv * t * cx + t * t * tx;
      const y = 2 * inv * t * cy + t * t * ty;

      // الحجم: يبدأ صغير جداً (0.08) ويكبر تدريجياً إلى 1
      const scale = 0.08 + 0.92 * Math.pow(t, 0.72);
      // الشفافية: يظهر بسرعة أول 30% ثم يثبت باهتاً حتى يصل
      const opacity = rawT < 0.28 ? (rawT / 0.28) * 0.62 : 0.62;

      icon.style.translate = `${x.toFixed(1)}px ${y.toFixed(1)}px`;
      icon.style.scale = scale.toFixed(3);
      icon.style.opacity = opacity.toFixed(3);

      if (rawT < 1) {
        const rafId = window.requestAnimationFrame(frame);
        iconRafs.push(rafId);
      } else {
        // وصلت للمكان المحدد: نسلّم التحكم لـ CSS لتبدأ حركة الطفو الفضائي
        icon.style.translate = '';
        icon.style.scale = '';
        icon.style.opacity = '';
        icon.classList.add('is-landed');
      }
    }

    const rafId = window.requestAnimationFrame(frame);
    iconRafs.push(rafId);
  }

  function triggerIconsEmergence() {
    if (!characterStage) return;

    const stageWidth = characterStage.clientWidth || 300;
    // معاير الحجم عشان يظبط على البيسي والجوال
    const stageScale = Math.min(1.05, Math.max(0.76, stageWidth / 300));

    const rightHandIcons = socialIcons.filter((el) => el.closest('.hand-right'));
    const leftHandIcons = socialIcons.filter((el) => el.closest('.hand-left'));

    const ordered = [
      ...rightHandIcons.map((el, i) => ({ el, side: 'hand-right', idx: i })),
      ...leftHandIcons.map((el, i) => ({ el, side: 'hand-left', idx: i }))
    ];

    // نوزع الإحداثيات الأولية (النقطة الحمراء) لكل أيقونة
    ordered.forEach(({ el, side, idx }) => {
      const route = ICON_ROUTES[side][idx % 3];
      setIconLandingVars(el, route, stageScale);

      const delay = CONFIG.firstIconDelayMs + ordered.findIndex((o) => o.el === el) * CONFIG.iconStaggerMs;
      const timeoutId = window.setTimeout(() => {
        flyIconFromPalm(el, route, stageScale, sequenceToken);
      }, delay);
      iconTimeouts.push(timeoutId);
    });

    if (skipIntroBtn) {
      skipIntroBtn.classList.add('is-hidden');
    }
  }

  function showAllIconsImmediately(token) {
    if (!characterStage) return;
    clearIconAnimations();

    const stageWidth = characterStage.clientWidth || 300;
    const stageScale = Math.min(1.05, Math.max(0.76, stageWidth / 300));

    socialIcons.forEach((icon) => {
      const side = icon.closest('.hand-left') ? 'hand-left' : 'hand-right';
      const siblings = socialIcons.filter((el) => el.closest(`.${side}`));
      const idx = siblings.indexOf(icon);
      const route = ICON_ROUTES[side][idx % 3];

      setIconLandingVars(icon, route, stageScale);
      icon.style.translate = '';
      icon.style.scale = '';
      icon.style.opacity = '';
      icon.classList.add('is-landed');
    });

    if (skipIntroBtn) skipIntroBtn.classList.add('is-hidden');
  }

  function onCharacterOpened(token) {
    if (token !== sequenceToken) return;
    if (characterFinished) return;
    characterFinished = true;
    triggerIconsEmergence();
  }

  function runFallbackImageSequence(token) {
    if (wolfAnimationImg) {
      const originalSrc =
        wolfAnimationImg.dataset.origSrc ||
        wolfAnimationImg.getAttribute('src').split('?')[0];
      wolfAnimationImg.dataset.origSrc = originalSrc;

      const staticStill = originalSrc.replace('wolf-hero.webp', 'wolf-still.png');
      const probe = new Image();
      probe.onload = () => {
        if (token === sequenceToken) wolfAnimationImg.src = staticStill;
      };
      probe.onerror = () => {
        wolfAnimationImg.src = `${originalSrc}?t=${Date.now()}`;
      };
      probe.src = staticStill;
    }

    fallbackTimer = window.setTimeout(() => {
      if (token !== sequenceToken) return;
      onCharacterOpened(token);
    }, CONFIG.fallbackCharDurationMs);
  }

  function startFullSequence() {
    sequenceToken += 1;
    const token = sequenceToken;
    characterFinished = false;

    if (playTimer) {
      window.clearTimeout(playTimer);
      playTimer = null;
    }
    if (fallbackTimer) {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }

    resetIconsState();

    if (skipIntroBtn) skipIntroBtn.classList.remove('is-hidden');

    if (prefersReducedMotion) {
      if (canvasPlayer && bitmapsLoaded) {
        skipCharacterToLastFrame(token);
      } else {
        onCharacterOpened(token);
      }
      return;
    }

    if (canvasPlayer) {
      playCharacterOnce(token).then((played) => {
        if (!played && token === sequenceToken) {
          runFallbackImageSequence(token);
        }
      });
      return;
    }

    runFallbackImageSequence(token);
  }

  function initSkipIntro() {
    if (!skipIntroBtn) return;

    skipIntroBtn.addEventListener('click', () => {
      if (characterFinished) return;

      sequenceToken += 1;
      const token = sequenceToken;

      if (playTimer) {
        window.clearTimeout(playTimer);
        playTimer = null;
      }
      if (fallbackTimer) {
        window.clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }

      if (canvasPlayer && bitmapsLoaded) {
        skipCharacterToLastFrame(token);
      } else {
        onCharacterOpened(token);
      }
    });
  }

  /* ========================================================================
     4) Social Interactions (Hover / Touch)
     ======================================================================== */
  function initSocialInteractions() {
    if (!socialIcons.length) return;
    const clearActiveIcons = (except = null) => {
      socialIcons.forEach((icon) => {
        if (icon !== except) icon.classList.remove('is-active');
      });
    };

    socialIcons.forEach((icon) => {
      icon.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse') return;
        clearActiveIcons(icon);
        icon.classList.add('is-active');
      });

      icon.addEventListener('click', () => {
        if (isTouchDevice) {
          clearActiveIcons(icon);
          icon.classList.add('is-active');
        }
      });

      icon.addEventListener('pointerup', (e) => {
        if (e.pointerType === 'mouse') return;
        window.setTimeout(() => icon.classList.remove('is-active'), 1400);
      });
    });

    document.addEventListener('pointerdown', (e) => {
      if (!e.target.closest('.social-icon')) clearActiveIcons();
    });
  }

  /* ========================================================================
     5) Subtle Parallax
     ======================================================================== */
  function initParallax() {
    if (prefersReducedMotion || isTouchDevice || !characterStage) return;

    let targetX = 0;
    let targetY = 0;
    let currentX = 0;
    let currentY = 0;
    let rafId = null;

    function update() {
      currentX += (targetX - currentX) * 0.08;
      currentY += (targetY - currentY) * 0.08;

      characterStage.style.setProperty('--px', `${currentX.toFixed(2)}px`);
      characterStage.style.setProperty('--py', `${currentY.toFixed(2)}px`);

      if (Math.abs(targetX - currentX) > 0.1 || Math.abs(targetY - currentY) > 0.1) {
        rafId = window.requestAnimationFrame(update);
      } else {
        rafId = null;
      }
    }

    window.addEventListener(
      'mousemove',
      (e) => {
        const nx = (e.clientX / window.innerWidth) * 2 - 1;
        const ny = (e.clientY / window.innerHeight) * 2 - 1;
        targetX = nx * CONFIG.parallaxStrength;
        targetY = ny * (CONFIG.parallaxStrength * 0.6);
        if (!rafId) rafId = window.requestAnimationFrame(update);
      },
      { passive: true }
    );

    document.addEventListener('mouseleave', () => {
      targetX = 0;
      targetY = 0;
      if (!rafId) rafId = window.requestAnimationFrame(update);
    });
  }

  /* ========================================================================
     Init
     ======================================================================== */
  async function init() {
    initLanguage();
    initSocialInteractions();
    initParallax();
    initSkipIntro();

    resetIconsState();
    await initCanvasPlayer();
    startFullSequence();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();