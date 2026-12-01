// ==UserScript==
// @name         广联达开发者控制台-右侧内容滚动阴影
// @namespace    zhongct.glodon.console.scroll-shadow
// @version      1.0.0
// @description  右侧内容区有滚动时，顶部页签条(.page-tab-content)底部出现阴影：在顶部有内容可滚但未滚时淡提示，开始滚动后加深；外层 el-scrollbar 滚动 + iframe/微前端内部滚动都能检测到
// @author       zhongct
// @match        https://console.developer.glodon.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(() => {
  'use strict';

  // 顶部栏（页签条 / 组件页签条）选择器——两者都是 .page-tab-content，
  // 只是组件详情页会同时出现 collapse 按钮。
  const TOPBAR = '.page-tab-content';

  // 外层 el-scrollbar 滚动容器。Element UI 把滚动发生在 wrap 上。
  const OUTER_WRAP = '.main-scrollbar__wrap';

  // iframe 子应用的选择器（微前端直接挂载用的是 div#subapp-viewport）
  const IFRAME_SEL = '.subapp-iframe';

  // 阴影层 class
  const SHADOW_LAYER_CLASS = 'gcs-shadow-layer';

  // 阴影强度：顶部有内容但未滚用弱阴影，滚了之后用强阴影
  const STATE_NONE = 0;    // 无可滚动内容 → 无阴影
  const STATE_TOP = 1;     // 可滚但停在顶部 → 弱阴影
  const STATE_SCROLLED = 2; // 已经往下滚了 → 强阴影

  const SHADOW_NONE = 'none';
  const SHADOW_TOP = '0 1px 2px rgba(0,0,0,.08), 0 4px 8px rgba(0,0,0,.06)';
  const SHADOW_SCROLLED = '0 2px 4px rgba(0,0,0,.12), 0 8px 20px rgba(0,0,0,.10)';

  // 记录同源 iframe 的 document 引用——跨源 iframe 读不到
  const watchedDocuments = new WeakSet();

  let state = STATE_NONE;
  let rafPending = false;
  let shadowLayer = null;
  let styleEl = null;

  function injectStyles() {
    if (styleEl) return;
    styleEl = document.createElement('style');
    styleEl.textContent = `
      /* 确保阴影层相对顶部栏定位 */
      .page-tab-content { position: relative !important; z-index: 2 !important; }
      /* 阴影层：底部贴边，铺满宽度，向下扩散 */
      .${SHADOW_LAYER_CLASS} {
        position: absolute;
        left: 0; right: 0; bottom: -6px;
        height: 8px;
        pointer-events: none;
        border-radius: 0 0 4px 4px;
        box-shadow: none;
        opacity: 0;
        transition: opacity .18s ease, box-shadow .18s ease;
        z-index: 1;
      }
      .${SHADOW_LAYER_CLASS}.gcs-top {
        box-shadow: ${SHADOW_TOP};
        opacity: 1;
      }
      .${SHADOW_LAYER_CLASS}.gcs-scrolled {
        box-shadow: ${SHADOW_SCROLLED};
        opacity: 1;
      }
    `;
    document.head.appendChild(styleEl);
  }

  function ensureShadowLayer() {
    const topbar = document.querySelector(TOPBAR);
    if (!topbar) return null;
    shadowLayer = topbar.querySelector(`.${SHADOW_LAYER_CLASS}`);
    if (!shadowLayer) {
      shadowLayer = document.createElement('div');
      shadowLayer.className = SHADOW_LAYER_CLASS;
      topbar.appendChild(shadowLayer);
    }
    return shadowLayer;
  }

  function applyState(newState) {
    if (newState === state) return;
    state = newState;
    const el = shadowLayer || ensureShadowLayer();
    if (!el) return;
    el.classList.toggle('gcs-top', state === STATE_TOP);
    el.classList.toggle('gcs-scrolled', state === STATE_SCROLLED);
  }

  // —— 外层 el-scrollbar 检测 ——
  function checkOuterScroll() {
    const wrap = document.querySelector(OUTER_WRAP);
    if (!wrap) return STATE_NONE;
    const canScroll = wrap.scrollHeight > wrap.clientHeight + 1;
    if (!canScroll) return STATE_NONE;
    return wrap.scrollTop > 0 ? STATE_SCROLLED : STATE_TOP;
  }

  // —— iframe 内部滚动检测（仅同源）——
  // 跨源 iframe 读不到内部 scrollTop，跳过，让外层检测兜底。
  function watchIframeScroll() {
    const iframes = document.querySelectorAll(IFRAME_SEL);
    iframes.forEach((iframe) => {
      try {
        // 同源时才能访问 contentDocument
        if (!iframe.contentDocument) return;
        if (watchedDocuments.has(iframe.contentDocument)) return;
        watchedDocuments.add(iframe.contentDocument);
        iframe.contentDocument.addEventListener('scroll', scheduleUpdate, true);
      } catch (e) {
        // 跨源，忽略
      }
    });
  }

  function checkIframeScroll() {
    let worst = STATE_NONE;
    const iframes = document.querySelectorAll(IFRAME_SEL);
    iframes.forEach((iframe) => {
      try {
        const doc = iframe.contentDocument;
        if (!doc) return; // 跨源
        const root = doc.documentElement || doc.body;
        const canScroll = root.scrollHeight > root.clientHeight + 1;
        if (!canScroll) return;
        const subState = root.scrollTop > 0 ? STATE_SCROLLED : STATE_TOP;
        if (subState > worst) worst = subState;
      } catch (e) { /* 跨源 */ }
    });
    return worst;
  }

  // —— 合并多路检测结果（取最严重的那个）——
  function computeState() {
    let worst = checkOuterScroll();
    const iframeState = checkIframeScroll();
    if (iframeState > worst) worst = iframeState;
    return worst;
  }

  function scheduleUpdate() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      applyState(computeState());
    });
  }

  // 捕获阶段监听全文档滚动（外层 wrap、微前端 div#subapp-viewport 里的内部滚动都能抓到）
  document.addEventListener('scroll', scheduleUpdate, true);

  // iframe 加载完/SPA 切页后需要重新尝试绑定同源 iframe 的 scroll
  function scanForIframes() {
    watchIframeScroll();
    scheduleUpdate();
  }

  // SPA 路由切换/子应用挂载会重建 DOM
  const bodyObserver = new MutationObserver(() => {
    // 顶栏可能被重建（切到不同子应用可能替换了 .page-tab-content）
    const topbar = document.querySelector(TOPBAR);
    if (!topbar || !topbar.querySelector(`.${SHADOW_LAYER_CLASS}`)) {
      shadowLayer = null;
      ensureShadowLayer();
      scheduleUpdate();
    }
    // iframe 可能新出现
    watchIframeScroll();
    scheduleUpdate();
  });

  // —— 启动 ——
  function boot() {
    injectStyles();
    ensureShadowLayer();
    scanForIframes();
    bodyObserver.observe(document.body, { childList: true, subtree: true });
    // 首轮初始化（页面刚加载时 scrollTop 都是 0，但可能已经有可滚内容）
    scheduleUpdate();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }

  // SPA 页面切换后 contentDocument 可能重建，这里给个兜底轮询（低频 2s）
  // 主要应对：iframe 内容重新加载但没触发 MutationObserver 的情况
  setInterval(() => {
    watchIframeScroll();
    scheduleUpdate();
  }, 2000);

  console.log('[滚动阴影] 已启动：右侧内容滚动时顶部页签条底部出现阴影');
})();
