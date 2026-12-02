(() => {
  'use strict';

  // ==============================
  // 抽獎設定（可直接調整動畫池、機率與限量）
  // ==============================
  const STORAGE_KEY = 'lottepage_claimed_counts';
  const RESET_TAP_COUNT = 5;       // 連點頂部「HAVE A MICE DAY」5 下開啟攤主重置
  const RESET_TAP_WINDOW_MS = 2500;

  // 動畫池（共 6 張 GIF；短循環動圖會播完整倍數約 2 秒，讓畫面節奏一致又好看）
  const GIF_POOL = [
    { src: 'diamon.gif', duration: 2400 }, // 24 幀 = 2.4 秒
    { src: 'img_1.gif',  duration: 2000 }, // 4 幀循環 (400ms × 5)
    { src: 'img_2.gif',  duration: 2000 }, // 4 幀循環 (400ms × 5)
    { src: 'img_3.gif',  duration: 2000 }, // 20 幀 = 2.0 秒
    { src: 'img_4.gif',  duration: 2080 }, // 4 幀循環 (260ms × 8)
    { src: 'img_5.gif',  duration: 2000 }, // 5 幀循環 (500ms × 4)
  ];

  // 獎項權重（總計 = 100）
  // 高機率 2 項各 37%、一般機率 5 項各 5%、低機率 1 項 1%（limit: 1 限定只抽出 1 次）
  const PRIZES = [
    { id: 1, name: '燙金明信片', weight: 37, tier: 'high' },
    { id: 2, name: '一般明信片', weight: 37, tier: 'high' },
    { id: 3, name: '印章',       weight: 5,  tier: 'normal' },
    { id: 4, name: '鼠鼠布偶',   weight: 1,  tier: 'rare', limit: 1 },
    { id: 5, name: '貼紙',       weight: 5,  tier: 'normal' },
    { id: 6, name: '束口袋',     weight: 5,  tier: 'normal' },
    { id: 7, name: '壓克力吊飾', weight: 5,  tier: 'normal' },
    { id: 8, name: '卡套',       weight: 5,  tier: 'normal' },
  ];

  const TIER_META = {
    high: {
      tag: '小鼠',
      sparkCount: 0,
      sparkColors: [],
    },
    normal: {
      tag: '中鼠',
      sparkCount: 16,
      sparkColors: ['#ff7eb8', '#ffa8cf', '#8ad8ff', '#ffd666'],
    },
    rare: {
      tag: '★ 大鼠 ★',
      sparkCount: 28,
      sparkColors: ['#ffbe2e', '#ff7eb8', '#7ed96d', '#74ccff', '#c084fc'],
    },
  };

  // ==============================
  // DOM 節點
  // ==============================
  const stageEl = document.getElementById('stage');
  const mastheadPillEl = document.querySelector('.masthead-pill');
  const idleHeroEl = document.getElementById('idle-hero');
  const resultCardEl = document.getElementById('result-card');
  const resultTagEl = document.getElementById('result-tag');
  const resultNameEl = document.getElementById('result-name');
  const sparkLayerEl = document.getElementById('spark-layer');
  const drawBtnEl = document.getElementById('draw-btn');
  const gifOverlayEl = document.getElementById('gif-overlay');
  const gifPlayerEl = document.getElementById('gif-player');
  const gifProgressBarEl = document.getElementById('gif-progress-bar');
  const preloadStatusEl = document.getElementById('preload-status');

  // ==============================
  // 狀態
  // ==============================
  let isDrawing = false;
  let activeObjectUrl = null;
  let gifQueue = [];
  let lastPlayedSrc = null;
  let claimedCounts = loadClaimedCounts();
  let resetTapCount = 0;
  let resetTapTimer = null;
  const gifBlobCache = new Map();
  const preloadedImages = [];

  // ==============================
  // 限量獎項紀錄（同裝置跨重整保存）
  // ==============================
  function loadClaimedCounts() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function saveClaimedCounts() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(claimedCounts));
    } catch {
      // 無痕模式或儲存受限時維持記憶體紀錄
    }
  }

  function getClaimedCount(prizeId) {
    return Number(claimedCounts[prizeId]) || 0;
  }

  function markPrizeClaimed(prize) {
    if (!prize.limit) return;
    claimedCounts[prize.id] = getClaimedCount(prize.id) + 1;
    saveClaimedCounts();
  }

  function getAvailablePrizes() {
    return PRIZES.filter((prize) => !prize.limit || getClaimedCount(prize.id) < prize.limit);
  }

  // ==============================
  // 預載所有 GIF（零延遲且每次從第 1 幀開始播放）
  // ==============================
  function preloadAllGifs() {
    let loadedCount = 0;

    GIF_POOL.forEach(({ src }) => {
      // 備用預載（相容本機 file:// 直接開啟）
      const img = new Image();
      img.src = src;
      preloadedImages.push(img);

      // HTTP / GitHub Pages 環境預載為 Blob 常駐記憶體
      fetch(src)
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.blob();
        })
        .then((blob) => {
          gifBlobCache.set(src, blob);
          loadedCount += 1;
          if (loadedCount === GIF_POOL.length) {
            preloadStatusEl.textContent = '全部動畫預載完成';
          }
        })
        .catch(() => {
          // file:// 環境下 fetch 可能受 CORS 限制，自動改用本地路徑重載模式
        });
    });
  }

  // 洗牌袋抽取動畫：全部播完一輪才重洗，且保證相鄰兩次絕對不重複
  function pickNextGif() {
    if (gifQueue.length === 0) {
      gifQueue = [...GIF_POOL];
      for (let i = gifQueue.length - 1; i > 0; i--) {
        const j = Math.floor(secureRandomFloat() * (i + 1));
        [gifQueue[i], gifQueue[j]] = [gifQueue[j], gifQueue[i]];
      }
      // 避免新一輪第一張剛好跟上一輪最後一張相同
      if (gifQueue.length > 1 && gifQueue[0].src === lastPlayedSrc) {
        const swapIndex = 1 + Math.floor(secureRandomFloat() * (gifQueue.length - 1));
        [gifQueue[0], gifQueue[swapIndex]] = [gifQueue[swapIndex], gifQueue[0]];
      }
    }

    const picked = gifQueue.shift();
    lastPlayedSrc = picked.src;
    return picked;
  }

  function startGifPlayback(gifItem) {
    if (activeObjectUrl) {
      URL.revokeObjectURL(activeObjectUrl);
      activeObjectUrl = null;
    }

    const cachedBlob = gifBlobCache.get(gifItem.src);
    if (cachedBlob) {
      activeObjectUrl = URL.createObjectURL(cachedBlob);
      gifPlayerEl.src = activeObjectUrl;
    } else {
      gifPlayerEl.src = '';
      gifPlayerEl.src = `${gifItem.src}?t=${Date.now()}`;
    }

    gifOverlayEl.classList.remove('hidden');

    // 同步進度條長度與當前 GIF 播放時間
    gifProgressBarEl.style.setProperty('--gif-duration', `${gifItem.duration}ms`);
    gifProgressBarEl.classList.remove('is-running');
    void gifProgressBarEl.offsetWidth;
    gifProgressBarEl.classList.add('is-running');
  }

  function stopGifPlayback() {
    gifOverlayEl.classList.add('hidden');
    gifProgressBarEl.classList.remove('is-running');
    gifPlayerEl.removeAttribute('src');
    if (activeObjectUrl) {
      URL.revokeObjectURL(activeObjectUrl);
      activeObjectUrl = null;
    }
  }

  // ==============================
  // 機率抽獎（密碼學安全亂數 + 排除已抽完的限量獎項）
  // ==============================
  function secureRandomFloat() {
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      const buf = new Uint32Array(1);
      window.crypto.getRandomValues(buf);
      return buf[0] / 4294967296;
    }
    return Math.random();
  }

  function pickPrize() {
    const pool = getAvailablePrizes();
    const totalWeight = pool.reduce((sum, item) => sum + item.weight, 0);
    let roll = secureRandomFloat() * totalWeight;

    for (const prize of pool) {
      roll -= prize.weight;
      if (roll < 0) return prize;
    }
    return pool[pool.length - 1];
  }

  // ==============================
  // 開獎畫面與粒子光效
  // ==============================
  function spawnSparks(count, colors) {
    sparkLayerEl.innerHTML = '';
    if (!count || !colors.length) return;

    for (let i = 0; i < count; i++) {
      const dot = document.createElement('span');
      dot.className = 'spark-dot';

      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.3;
      const distance = 68 + Math.random() * 92;
      const size = 4 + Math.random() * 5;
      const color = colors[i % colors.length];

      dot.style.left = '50%';
      dot.style.top = '50%';
      dot.style.width = `${size}px`;
      dot.style.height = `${size}px`;
      dot.style.backgroundColor = color;
      dot.style.boxShadow = `0 0 10px ${color}`;
      dot.style.setProperty('--tx', `${Math.cos(angle) * distance}px`);
      dot.style.setProperty('--ty', `${Math.sin(angle) * distance}px`);
      dot.style.animationDelay = `${Math.random() * 0.14}s`;
      sparkLayerEl.appendChild(dot);
    }
  }

  function renderResult(prize) {
    const meta = TIER_META[prize.tier] || TIER_META.high;

    idleHeroEl.classList.add('hidden');
    stageEl.dataset.tier = prize.tier;

    resultCardEl.classList.remove('hidden', 'tier-high', 'tier-normal', 'tier-rare');
    resultCardEl.classList.add(`tier-${prize.tier}`);

    // 重新觸發進場與掃光動畫
    resultCardEl.style.animation = 'none';
    const sheen = resultCardEl.querySelector('.card-sheen');
    if (sheen) sheen.style.animation = 'none';
    void resultCardEl.offsetWidth;
    resultCardEl.style.animation = '';
    if (sheen) sheen.style.animation = '';

    resultTagEl.textContent = meta.tag;
    resultNameEl.textContent = prize.name;

    spawnSparks(meta.sparkCount, meta.sparkColors);
  }

  // ==============================
  // 隱藏攤主重置（2.5 秒內連點頂部 HAVE A MICE DAY 5 下）
  // ==============================
  function handleSecretResetTap() {
    if (isDrawing) return;

    resetTapCount += 1;
    window.clearTimeout(resetTapTimer);
    resetTapTimer = window.setTimeout(() => {
      resetTapCount = 0;
    }, RESET_TAP_WINDOW_MS);

    if (resetTapCount < RESET_TAP_COUNT) return;
    resetTapCount = 0;
    window.clearTimeout(resetTapTimer);

    const limitedPrizes = PRIZES.filter((p) => p.limit);
    const statusLines = limitedPrizes.map((p) => {
      const remaining = Math.max(0, p.limit - getClaimedCount(p.id));
      return `${p.name}：剩餘 ${remaining} / ${p.limit} 個`;
    });

    const ok = window.confirm(
      `【攤主管理】\n${statusLines.join('\n')}\n\n是否要重置大鼠名額為滿額？`
    );

    if (ok) {
      claimedCounts = {};
      saveClaimedCounts();
      window.alert('已重置！大鼠（鼠鼠布偶）名額已恢復為 1 個。');
    }
  }

  // ==============================
  // 抽獎流程
  // ==============================
  function handleDraw() {
    if (isDrawing) return;
    isDrawing = true;
    drawBtnEl.disabled = true;

    const nextPrize = pickPrize();
    const nextGif = pickNextGif();
    startGifPlayback(nextGif);

    window.setTimeout(() => {
      stopGifPlayback();
      markPrizeClaimed(nextPrize);
      renderResult(nextPrize);
      isDrawing = false;
      drawBtnEl.disabled = false;
    }, nextGif.duration);
  }

  // ==============================
  // 初始化
  // ==============================
  function init() {
    preloadAllGifs();
    drawBtnEl.addEventListener('click', handleDraw);
    if (mastheadPillEl) {
      mastheadPillEl.addEventListener('click', handleSecretResetTap);
    }
  }

  init();
})();
