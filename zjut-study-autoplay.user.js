// ==UserScript==
// @name         实验室安全教育平台 - 自动连播下一节
// @namespace    local.zjut.study.autoplay
// @version      1.1.0
// @description  视频正常播放结束后，自动点击课程目录里的下一节并尝试播放。不快进、不改计时。
// @match        http://172.16.15.137/education/study/*
// @match        http://172.16.15.137/education/study*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  const CONFIG = {
    enabled: true,
    pollMs: 1000,
    switchDelayMs: 5000,
    switchCooldownMs: 15000,
    endToleranceSec: 1.5,
    debug: true,
  };

  let lastSwitchAt = 0;
  let lastVideo = null;
  let attachedVideos = new WeakSet();

  const DURATION_RE = /\d+\s*分\s*\d+\s*秒/;
  const SECTION_COUNT_RE = /\d+\s*节/;

  const log = (...args) => {
    if (CONFIG.debug) console.log('[自动连播]', ...args);
  };

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const textOf = (el) => (el && (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim()) || '';

  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };

  const parseClock = (value) => {
    const parts = String(value || '').trim().split(':').map((part) => Number(part));
    if (parts.some((part) => Number.isNaN(part))) return NaN;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return NaN;
  };

  const getBestVideo = () => {
    const videos = Array.from(document.querySelectorAll('video')).filter(visible);
    if (!videos.length) return null;
    return videos.sort((a, b) => {
      const ar = a.getBoundingClientRect();
      const br = b.getBoundingClientRect();
      return br.width * br.height - ar.width * ar.height;
    })[0];
  };

  const clickLikeUser = (el) => {
    if (!el) return false;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const opts = { bubbles: true, cancelable: true, view: window };
    el.dispatchEvent(new MouseEvent('mouseover', opts));
    el.dispatchEvent(new MouseEvent('mousedown', opts));
    el.dispatchEvent(new MouseEvent('mouseup', opts));
    el.dispatchEvent(new MouseEvent('click', opts));
    return true;
  };

  const findByText = (regex, root = document) => {
    return Array.from(root.querySelectorAll('button, a, div, span'))
      .filter(visible)
      .find((el) => regex.test(textOf(el)));
  };

  const clickPlayButton = () => {
    const button = findByText(/^(播放|继续播放|开始学习|继续学习)$/);
    if (button) {
      log('点击播放按钮:', textOf(button));
      return clickLikeUser(button);
    }
    return false;
  };

  const tryPlay = async () => {
    await sleep(700);

    const video = getBestVideo();
    if (video) {
      try {
        await video.play();
        log('已调用 video.play()');
        return true;
      } catch (error) {
        log('video.play() 被浏览器拦截，改为点击播放按钮:', error && error.message);
      }
    }

    return clickPlayButton();
  };

  const findCatalog = () => {
    const containers = Array.from(document.querySelectorAll('aside, section, div'))
      .filter(visible)
      .filter((el) => /课程目录/.test(textOf(el)));

    const scored = containers.map((el) => {
      const rect = el.getBoundingClientRect();
      const itemCount = Array.from(el.querySelectorAll('*')).filter((child) => {
        const t = textOf(child);
        const r = child.getBoundingClientRect();
        return (DURATION_RE.test(t) || SECTION_COUNT_RE.test(t)) && r.width > 120 && r.height > 20;
      }).length;

      return { el, rect, itemCount, score: itemCount * 1000 - rect.width * rect.height / 100000 };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored[0] && scored[0].itemCount > 0 ? scored[0].el : null;
  };

  const dedupeByRow = (items) => {
    const rows = [];
    for (const item of items) {
      const rect = item.getBoundingClientRect();
      const existing = rows.find((row) => Math.abs(row.rect.top - rect.top) < 6);
      if (!existing) {
        rows.push({ item, rect });
        continue;
      }

      const oldArea = existing.rect.width * existing.rect.height;
      const newArea = rect.width * rect.height;
      if (newArea > oldArea) {
        existing.item = item;
        existing.rect = rect;
      }
    }
    return rows
      .sort((a, b) => a.rect.top - b.rect.top)
      .map((row) => row.item);
  };

  const getCatalogItems = () => {
    const catalog = findCatalog();
    if (!catalog) return [];

    const rawItems = Array.from(catalog.querySelectorAll('li, a, button, div'))
      .filter(visible)
      .filter((el) => {
        const rect = el.getBoundingClientRect();
        const t = textOf(el);
        return (
          DURATION_RE.test(t) &&
          rect.width > 130 &&
          rect.height >= 28 &&
          rect.height <= 130 &&
          t.length <= 120 &&
          !/^课程目录/.test(t)
        );
      });

    return dedupeByRow(rawItems);
  };

  const getCurrentTitle = () => {
    const playingLabel = Array.from(document.querySelectorAll('div, span, p'))
      .filter(visible)
      .map(textOf)
      .find((text) => /^正在播放\s+/.test(text));

    return playingLabel ? playingLabel.replace(/^正在播放\s+/, '').trim() : '';
  };

  const getCurrentTitleParts = () => {
    const full = getCurrentTitle();
    const parts = full.split(/\s*[·・•]\s*/).filter(Boolean);
    return {
      full,
      section: parts.length > 1 ? parts[0].trim() : '',
      lesson: parts.length > 1 ? parts.slice(1).join(' · ').trim() : full,
    };
  };

  const getDocumentRows = () => {
    const catalog = findCatalog();
    if (!catalog) return [];

    const rawRows = Array.from(catalog.querySelectorAll('li, a, button, div'))
      .filter(visible)
      .filter((el) => {
        const rect = el.getBoundingClientRect();
        const t = textOf(el);
        return (
          SECTION_COUNT_RE.test(t) &&
          !DURATION_RE.test(t) &&
          !/^课程目录/.test(t) &&
          rect.width > 130 &&
          rect.height >= 28 &&
          rect.height <= 100 &&
          t.length <= 80
        );
      });

    return dedupeByRow(rawRows);
  };

  const hasActiveClass = (el) => {
    let node = el;
    while (node && node !== document.body) {
      if (/(active|current|selected|playing|is-active)/i.test(node.className || '')) return true;
      node = node.parentElement;
    }
    return false;
  };

  const findCurrentIndex = (items) => {
    const currentTitle = getCurrentTitleParts();
    const titleCandidates = [currentTitle.full, currentTitle.lesson].filter(Boolean);
    if (titleCandidates.length) {
      const byTitle = items.findIndex((item) => {
        const itemText = textOf(item);
        return titleCandidates.some((title) => itemText.includes(title));
      });
      if (byTitle >= 0) return byTitle;
    }

    const byText = items.findIndex((item) => /正在播放|当前/.test(textOf(item)));
    if (byText >= 0) return byText;

    const byClass = items.findIndex(hasActiveClass);
    if (byClass >= 0) return byClass;

    return -1;
  };

  const getClickableItem = (item) => {
    return item.querySelector('button, a, [role="button"], [onclick]') || item;
  };

  const getItemsBetween = (items, startRow, endRow) => {
    const startRect = startRow.getBoundingClientRect();
    const endTop = endRow ? endRow.getBoundingClientRect().top : Number.POSITIVE_INFINITY;

    return items.filter((item) => {
      const rect = item.getBoundingClientRect();
      return rect.top > startRect.top + 4 && rect.top < endTop - 4;
    });
  };

  const findCurrentDocumentIndex = (documentRows, items, currentIndex) => {
    const currentTitle = getCurrentTitleParts();
    if (currentTitle.section) {
      const byTitle = documentRows.findIndex((row) => textOf(row).includes(currentTitle.section));
      if (byTitle >= 0) return byTitle;
    }

    if (currentIndex >= 0 && items[currentIndex]) {
      const itemTop = items[currentIndex].getBoundingClientRect().top;
      let byPosition = -1;
      documentRows.forEach((row, index) => {
        if (row.getBoundingClientRect().top < itemTop) byPosition = index;
      });
      if (byPosition >= 0) return byPosition;
    }

    return documentRows.findIndex(hasActiveClass);
  };

  const findFirstItemInNextDocument = async (items, currentIndex) => {
    const documentRows = getDocumentRows();
    if (!documentRows.length) return null;

    const currentDocumentIndex = findCurrentDocumentIndex(documentRows, items, currentIndex);
    const nextDocumentRow = documentRows[currentDocumentIndex + 1];
    if (!nextDocumentRow) return null;

    let nextDocumentItems = getItemsBetween(getCatalogItems(), nextDocumentRow, documentRows[currentDocumentIndex + 2]);
    if (!nextDocumentItems.length) {
      const nextDocumentTitle = textOf(nextDocumentRow).replace(SECTION_COUNT_RE, '').trim();
      log('当前文档已播完，展开下一个文档:', nextDocumentTitle || textOf(nextDocumentRow));
      clickLikeUser(getClickableItem(nextDocumentRow));
      await sleep(1000);
      const refreshedDocumentRows = getDocumentRows();
      const refreshedNextRow =
        refreshedDocumentRows.find((row) => nextDocumentTitle && textOf(row).includes(nextDocumentTitle)) ||
        nextDocumentRow;
      const refreshedNextIndex = refreshedDocumentRows.indexOf(refreshedNextRow);
      nextDocumentItems = getItemsBetween(
        getCatalogItems(),
        refreshedNextRow,
        refreshedNextIndex >= 0 ? refreshedDocumentRows[refreshedNextIndex + 1] : null
      );
    }

    return nextDocumentItems[0] || null;
  };

  const findNextPlayableItem = async () => {
    const items = getCatalogItems();
    if (!items.length) return null;

    const currentIndex = findCurrentIndex(items);
    if (currentIndex >= 0 && items[currentIndex + 1]) {
      return items[currentIndex + 1];
    }

    const firstInNextDocument = await findFirstItemInNextDocument(items, currentIndex);
    if (firstInNextDocument) return firstInNextDocument;

    if (currentIndex < 0) {
      return items.find((item) => !/已完成|完成/.test(textOf(item))) || null;
    }

    return null;
  };

  const switchToNext = async (reason) => {
    if (!CONFIG.enabled) return;

    const now = Date.now();
    if (now - lastSwitchAt < CONFIG.switchCooldownMs) return;
    lastSwitchAt = now;

    log('检测到视频结束，等待 5 秒后切换。触发原因:', reason);
    setBadge('自动连播：等待5秒');
    await sleep(CONFIG.switchDelayMs);
    if (!CONFIG.enabled) return;

    const nextItem = await findNextPlayableItem();
    if (!nextItem) {
      log('已经到最后一节，停止连播。触发原因:', reason);
      setBadge('自动连播：已到最后一节');
      return;
    }

    log('切换下一节。触发原因:', reason, '下一节:', textOf(nextItem));
    setBadge('自动连播：切换下一节');
    clickLikeUser(getClickableItem(nextItem));

    await sleep(1200);
    await tryPlay();
    setBadge('自动连播：开启');
  };

  const readTextProgress = () => {
    const bodyText = textOf(document.body);
    const match = bodyText.match(/(\d{1,2}:\d{2}(?::\d{2})?)\s*\/\s*(\d{1,2}:\d{2}(?::\d{2})?)/);
    if (!match) return null;

    const current = parseClock(match[1]);
    const total = parseClock(match[2]);
    if (!Number.isFinite(current) || !Number.isFinite(total) || total <= 0) return null;
    return { current, total };
  };

  const isNearEndByText = () => {
    const progress = readTextProgress();
    return Boolean(
      progress &&
      progress.total >= 10 &&
      progress.current / progress.total >= 0.985 &&
      progress.total - progress.current <= CONFIG.endToleranceSec
    );
  };

  const watchVideo = (video) => {
    if (!video || attachedVideos.has(video)) return;
    attachedVideos.add(video);

    video.addEventListener('ended', () => switchToNext('video ended'), true);
    log('已监听 video ended 事件');
  };

  const tick = () => {
    if (!CONFIG.enabled) return;

    const video = getBestVideo();
    if (video) {
      lastVideo = video;
      watchVideo(video);

      const duration = Number(video.duration);
      const current = Number(video.currentTime);
      const nearEnd =
        Number.isFinite(duration) &&
        duration > 10 &&
        Number.isFinite(current) &&
        current / duration >= 0.985 &&
        duration - current <= CONFIG.endToleranceSec;

      if (video.ended || nearEnd) {
        switchToNext(video.ended ? 'video ended flag' : 'video near end');
      }
      return;
    }

    if (!lastVideo && isNearEndByText()) {
      switchToNext('text progress near end');
    }
  };

  const setBadge = (text) => {
    const badge = document.getElementById('zjut-autoplay-badge');
    if (badge) badge.textContent = text;
  };

  const addBadge = () => {
    if (document.getElementById('zjut-autoplay-badge')) return;

    const badge = document.createElement('button');
    badge.id = 'zjut-autoplay-badge';
    badge.type = 'button';
    badge.textContent = '自动连播：开启';
    badge.title = '点击开启/关闭自动连播';
    badge.style.cssText = [
      'position:fixed',
      'right:18px',
      'bottom:18px',
      'z-index:2147483647',
      'border:0',
      'border-radius:6px',
      'padding:8px 10px',
      'background:#1677ff',
      'color:#fff',
      'font-size:12px',
      'box-shadow:0 4px 14px rgba(0,0,0,.18)',
      'cursor:pointer',
    ].join(';');
    badge.addEventListener('click', () => {
      CONFIG.enabled = !CONFIG.enabled;
      badge.textContent = CONFIG.enabled ? '自动连播：开启' : '自动连播：关闭';
      badge.style.background = CONFIG.enabled ? '#1677ff' : '#8c8c8c';
    });
    document.documentElement.appendChild(badge);
  };

  const start = () => {
    addBadge();
    setInterval(tick, CONFIG.pollMs);

    const observer = new MutationObserver(() => {
      const video = getBestVideo();
      if (video) watchVideo(video);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });

    watchVideo(getBestVideo());
    log('脚本已启动');
  };

  start();
})();
