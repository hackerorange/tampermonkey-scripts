// ==UserScript==
// @name         广联达开发者控制台-滚动阴影
// @namespace    zhongct.glodon.console.scroll-shadow
// @version      1.1.0
// @description  顶部应用头部（.open-header/.app-header）常驻底部阴影，下方内容有滚动时加深；右侧页签条(.page-tab-content)在有可滚内容时出现阴影，外层 el-scrollbar + 同源 iframe + 微前端都能检测
// @author       zhongct
// @match        https://console.developer.glodon.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(() => {
  'use strict';

  // —— 两个加阴影的目标 ——
  // 1. 顶部应用头部（截图里 AECOS 那根蓝条）：固定在顶部不参与滚动，
  //    只要下方有内容就应该有阴影让层级感出来，有滚动时加深。
  //    .open-header 是主框架 Header（所有页面都有），.app-header 是
  //    应用/应用重构详情页里的应用头部——两者可能同时出现。
  const HEADER_SEL = 'el-header.open-header, .open-header.app-header, .open-header';

  // 2. 右侧页签条（切页签的小横条）：仅当下方内容有滚动空间时才加阴影。
  const TABBAR_SEL = '.page-tab-content';

  // —— 滚动容器 ——
  const OUTER_WRAP = '.main-scrollbar__wrap';
  const IFRAME_SEL = '.subapp-iframe';

  // —— 状态 ——
  const STATE_NONE = 0;
  const STATE_TOP = 1;
  const STATE_SCROLLED = 2;

  // 头部常驻阴影：下方无可滚内容时也有一点（淡提示），有滚时加深。
  // 头部比较高（蓝色那根 ≈50px），阴影可以比页签条厚重一些。
  const HEADER_SHADOW_IDLE = '0 2px 4px rgba(0,0,0,.06), 0 6px 16px rgba(0,0,0,.04)';
  const HEADER_SHADOW_SCROLLED = '0 3px 6px rgba(0,0,0,.12), 0 12px 28px rgba(0,0,0,.10)';

  // 页签条阴影：只在可滚时出现
  const TABBAR_SHADOW_TOP = '0 1px 2px rgba(0,0,0,.08), 0 4px 8px rgba(0,0,0,.06)';
  const TABBAR_SHADOW_SCROLLED = '0 2px 4px rgba(0,0,0,.12), 0 8px 20px rgba(0,0,0,.10)';

  const watchedDocuments = new WeakSet();

  let state = STATE_NONE;
  let rafPending = false;
  let tabShadowEl = null;
  let styleEl = null;

  // —— 样式注入 ——
  function injectStyles() {
    if (styleEl) return;
    styleEl = document.createElement('style');
    styleEl.textContent = `
      /* ===== 顶部应用头部阴影（常驻） ===== */
      /* 保证 header 上挂的 :after 伪元素不被下方布局盖住 */
      ${HEADER_SEL} { position: relative !important; z-index: 10 !important; }
      ${HEADER_SEL}::after {
        content: "";
        position: absolute;
        left: 0; right: 0; bottom: -4px;
        height: 6px;
        pointer-events: none;
        box-shadow: ${HEADER_SHADOW_IDLE};
        opacity: .7;
        transition: box-shadow .2s ease, opacity .2s ease;
        z-index: 1;
      }
      ${HEADER_SEL}.gcs-scrolled::after {
        box-shadow: ${HEADER_SHADOW_SCROLLED};
        opacity: 1;
      }

      /* ===== 页签条阴影 ===== */
      ${TABBAR_SEL} { position: relative !important; z-index: 2 !important; }
      .gcs-tab-shadow {
        position: absolute;
        left: 0; right: 0; bottom: -6px;
        height: 8px;
        pointer-events: none;
        box-shadow: none;
        opacity: 0;
        transition: opacity .18s ease, box-shadow .18s ease;
        z-index: 1;
      }
      .gcs-tab-shadow.gcs-top {
        box-shadow: ${TABBAR_SHADOW_TOP};
        opacity: 1;
      }
      .gcs-tab-shadow.gcs-scrolled {
        box-shadow: ${TABBAR_SHADOW_SCROLLED};
        opacity: 1;
      }
    `;
    document.head.appendChild(styleEl);
  }

  // —— 页签条阴影层（DOM 注入）——
  // 头部用 :after 伪元素不需要 DOM 注入；页签条保留原来的 div 注入
  // 因为 `.page-tab-content` 是 scoped 组件，伪元素可能被 scoped 哈希挡掉。
  function ensureTabShadow() {
    const tabbar = document.querySelector(TABBAR_SEL);
    if (!tabbar) { tabShadowEl = null; return null; }
    tabShadowEl = tabbar.querySelector('.gcs-tab-shadow');
    if (!tabShadowEl) {
      tabShadowEl = document.createElement('div');
      tabShadowEl.className = 'gcs-tab-shadow';
      tabbar.appendChild(tabShadowEl);
    }
    return tabShadowEl;
  }

  // —— 头部状态切换（类）——
  function applyHeaderState(newState) {
    const headers = document.querySelectorAll(HEADER_SEL);
    // 头部只要存在就必须有 idle 阴影（下方无可滚内容时也淡提示一下层级）。
    // 只有下方真的在滚时切到更深的阴影。
    headers.forEach((h) => {
      h.classList.toggle('gcs-scrolled', newState === STATE_SCROLLED);
    });
  }

  // —— 页签条状态切换（类）——
  function applyTabState(newState) {
    if (!tabShadowEl) ensureTabShadow();
    if (!tabShadowEl) return;
    // 页签条只在下方可滚时才显示阴影
    tabShadowEl.classList.toggle('gcs-top', newState === STATE_TOP);
    tabShadowEl.classList.toggle('gcs-scrolled', newState === STATE_SCROLLED);
  }

  // —— 合并应用 ——
  function applyState(newState) {
    if (newState === state) return;
    state = newState;
    applyHeaderState(newState);
    applyTabState(newState);
  }

  // —— 滚动检测（跟 v1.0 一样）——
  function checkOuterScroll() {
    const wrap = document.querySelector(OUTER_WRAP);
    if (!wrap) return STATE_NONE;
    const canScroll = wrap.scrollHeight > wrap.clientHeight + 1;
    if (!canScroll) return STATE_NONE;
    return wrap.scrollTop > 0 ? STATE_SCROLLED : STATE_TOP;
  }

  const scrollWatched = new WeakSet();
  function watchIframeScroll() {
    const iframes = document.querySelectorAll(IFRAME_SEL);
    iframes.forEach((iframe) => {
      try {
        if (!iframe.contentDocument) return;
        if (scrollWatched.has(iframe.contentDocument)) return;
        scrollWatched.add(iframe.contentDocument);
        iframe.contentDocument.addEventListener('scroll', scheduleUpdate, true);
      } catch (e) { /* 跨源 */ }
    });
  }

  function checkIframeScroll() {
    let worst = STATE_NONE;
    const iframes = document.querySelectorAll(IFRAME_SEL);
    iframes.forEach((iframe) => {
      try {
        const doc = iframe.contentDocument;
        if (!doc) return;
        const root = doc.documentElement || doc.body;
        const canScroll = root.scrollHeight > root.clientHeight + 1;
        if (!canScroll) return;
        const subState = root.scrollTop > 0 ? STATE_SCROLLED : STATE_TOP;
        if (subState > worst) worst = subState;
      } catch (e) { /* 跨源 */ }
    });
    return worst;
  }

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

  document.addEventListener('scroll', scheduleUpdate, true);

  // —— DOM 变化监听（SPA 切换/子应用挂载会重建节点）——
  const bodyObserver = new MutationObserver(() => {
    // 头部可能重建（切到应用/应用重构等不同子帧时，.open-header 会挂不同 class）
    // 头部阴影走 :after 伪元素，样式注入一次就覆盖所有匹配元素，不用补 DOM。
    // 页签条会被重建：发现没阴影层就补插一次
    const tabbar = document.querySelector(TABBAR_SEL);
    if (tabbar && !tabbar.querySelector('.gcs-tab-shadow')) {
      tabShadowEl = null;
      ensureTabShadow();
    }
    // iframe 新出现时绑定
    watchIframeScroll();
    scheduleUpdate();
  });

  // —— 启动 ——
  function boot() {
    injectStyles();
    ensureTabShadow();
    watchIframeScroll();
    bodyObserver.observe(document.body, { childList: true, subtree: true });
    scheduleUpdate();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }

  setInterval(() => {
    watchIframeScroll();
    scheduleUpdate();
  }, 2000);

  console.log('[滚动阴影] v1.1.0 已启动：顶部应用头部常驻阴影（滚时加深），右侧页签条有滚动时显示阴影');
})();
