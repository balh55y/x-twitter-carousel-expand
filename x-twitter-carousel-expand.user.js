// ==UserScript==
// @name         X / Twitter 轮播图展开 (画质与体积优化版)
// @namespace    https://github.com/balh55y/x-twitter-carousel-expand
// @version      6.8.4
// @description  展开、选择和排版 X 帖子及博主照片页图片；支持懒加载、拼图复制、原图和视频下载，多文件打包 ZIP
// @author       ChatGPT & DeepSeek
// @match        https://x.com/*
// @match        https://twitter.com/*
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      pbs.twimg.com
// @connect      abs.twimg.com
// @connect      video.twimg.com
// @connect      x.com
// @connect      twitter.com
// @homepageURL  https://github.com/balh55y/x-twitter-carousel-expand
// @supportURL   https://github.com/balh55y/x-twitter-carousel-expand/issues
// @downloadURL  https://raw.githubusercontent.com/balh55y/x-twitter-carousel-expand/main/x-twitter-carousel-expand.user.js
// @updateURL    https://raw.githubusercontent.com/balh55y/x-twitter-carousel-expand/main/x-twitter-carousel-expand.user.js
// ==/UserScript==
/*
 * Media API adaptation: Copyright (c) Azuki
 * Source: One-Click X/Twitter Media Downloader 1.5.2 (MIT).
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

(() => {
    'use strict';

    const VERSION = '6.8.4';

    const EXPORT_LIMITS = {
        MAX_PIXELS: 64000000,
        MAX_EDGE: 32767,
        WEBP_MAX_EDGE: 16383
    };
    const SCALE_MODES = ['1', 'auto', '0.75', '0.5', '0.25', 'max-w-3840', 'max-w-2560', 'max-1440', 'max-1080'];

    const TWEET_SELECTOR = 'article[data-testid="tweet"], main article:not(article article)';
    const GROK_BUTTON_SELECTOR = 'button[aria-label="Grok 操作"], button:has(svg[data-icon="icon-logo-grok"])';
    const BUTTON_CLASS = '__x_carousel_expand_v6__';
    const MEDIA_BUTTON_CLASS = '__x_media_download_v6__';
    const PROFILE_BUTTON_ID = '__x_carousel_profile_media_v6__';
    const RESERVED_PROFILE_PATHS = new Set([
        'home', 'explore', 'notifications', 'messages', 'bookmarks', 'lists', 'settings',
        'search', 'compose', 'i', 'intent', 'login', 'logout', 'signup', 'tos', 'privacy',
        'jobs', 'grok', 'communities', 'share', 'download', 'about', 'help'
    ]);
    const PHOTO_MEDIA_FILTERS = new Set(['', 'photo', 'photos', 'image', 'images', 'media']);
    const EXPAND_ICON_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h6v2H6v4H4V4Zm10 0h6v6h-2V6h-4V4ZM4 14h2v4h4v2H4v-6Zm14 0h2v6h-6v-2h4v-4Z"></path></svg>';
    const tweetJobs = new WeakMap();
    const viewerResources = new WeakMap();
    const OVERLAY_ID = '__x_carousel_overlay_v6__';
    const STYLE_ID = '__x_carousel_style_v6__';
    const LAYOUT_CONTROLS_ID = '__x_carousel_layout_controls_v6__';
    const WIDTH_BUTTON_ID = '__x_carousel_width_v6__';
    const IMAGE_LAYOUTS = [
        { id: 'horizontal', label: '横向' },
        { id: 'vertical', label: '纵向' },
        { id: 'vertical-fit', label: '等宽长图' },
        { id: 'grid-2', label: '两列' },
        { id: 'grid-3', label: '三列' },
        { id: 'grid-4', label: '四列' },
        { id: 'masonry', label: '瀑布流' },
        { id: 'justified', label: '智能排版' }
    ];
    const SCALED_LAYOUTS = new Set(['justified', 'vertical-fit', 'masonry']);
    const WIDTH_MODES = [
        { id: 'standard', label: '标准', width: '600px', px: 600 },
        { id: 'wide', label: '加宽', width: '960px', px: 960 },
        { id: 'full', label: '全宽', width: '100%', px: null }
    ];
    const CUSTOM_WIDTH_MIN = 480;
    const CUSTOM_WIDTH_MAX = 2000;
    const CUSTOM_WIDTH_STEP = 10;

    // 本地持久化配置键名
    const STORAGE_KEYS = {
        FORMAT: '__x_carousel_format_v6__',
        QUALITY: '__x_carousel_quality_v6__',
        SCALE: '__x_carousel_scale_v6__',
        CONTENT_WIDTH: '__x_carousel_content_width_v6__',
        CONTENT_POSITION: '__x_carousel_content_position_v6__',
        LAYOUT: '__x_carousel_layout_v6__'
    };

    const sessionSettings = new Map();
    const pendingTweets = new Set();
    let scanScheduled = false;

    // ==========================================================
    // 读取与保存设置
    // ==========================================================
    function readSetting(key) {
        if (sessionSettings.has(key)) return sessionSettings.get(key);
        try {
            return localStorage.getItem(key);
        } catch {
            return null;
        }
    }

    function writeSetting(key, value) {
        sessionSettings.set(key, String(value));
        try {
            localStorage.setItem(key, String(value));
        } catch {
            // 存储不可用时，设置仍在本次页面中生效。
        }
    }

    function getStoredSettings() {
        const format = readSetting(STORAGE_KEYS.FORMAT);
        const quality = Number.parseFloat(readSetting(STORAGE_KEYS.QUALITY));
        const scaleMode = readSetting(STORAGE_KEYS.SCALE);
        const layout = readSetting(STORAGE_KEYS.LAYOUT);
        return {
            format: ['image/jpeg', 'image/png', 'image/webp'].includes(format) ? format : 'image/jpeg',
            quality: Number.isFinite(quality) ? Math.min(1, Math.max(0.3, quality)) : 0.85,
            scaleMode: SCALE_MODES.includes(scaleMode) ? scaleMode : '1',
            layout: IMAGE_LAYOUTS.some(item => item.id === layout) ? layout : 'horizontal'
        };
    }

    function saveStoredSettings(settings) {
        if (settings.format) writeSetting(STORAGE_KEYS.FORMAT, settings.format);
        if (Number.isFinite(settings.quality)) writeSetting(STORAGE_KEYS.QUALITY, settings.quality);
        if (settings.scaleMode) writeSetting(STORAGE_KEYS.SCALE, settings.scaleMode);
        if (IMAGE_LAYOUTS.some(item => item.id === settings.layout)) writeSetting(STORAGE_KEYS.LAYOUT, settings.layout);
    }

    function resolveContentWidthState(rawValue) {
        const text = typeof rawValue === 'string' ? rawValue.trim().toLowerCase() : '';
        const preset = WIDTH_MODES.find(mode => mode.id === text);
        if (preset) {
            return {
                mode: preset.id,
                presetId: preset.id,
                width: preset.width,
                sliderValue: preset.px ?? CUSTOM_WIDTH_MAX,
                displayLabel: preset.id === 'full' ? '全宽' : `${preset.px}px`,
                storageValue: preset.id
            };
        }
        const match = text.match(/^(\d{3,4})(?:px)?$/);
        if (match) {
            const rawPx = Number.parseInt(match[1], 10);
            const px = Math.min(
                CUSTOM_WIDTH_MAX,
                Math.max(CUSTOM_WIDTH_MIN, Math.round(rawPx / CUSTOM_WIDTH_STEP) * CUSTOM_WIDTH_STEP)
            );
            const matchedPreset = WIDTH_MODES.find(mode => mode.px === px);
            if (matchedPreset) {
                return {
                    mode: matchedPreset.id,
                    presetId: matchedPreset.id,
                    width: matchedPreset.width,
                    sliderValue: px,
                    displayLabel: `${px}px`,
                    storageValue: matchedPreset.id
                };
            }
            return {
                mode: 'custom',
                presetId: '',
                width: `${px}px`,
                sliderValue: px,
                displayLabel: `${px}px`,
                storageValue: `${px}px`
            };
        }
        const fallback = WIDTH_MODES[1];
        return {
            mode: fallback.id,
            presetId: fallback.id,
            width: fallback.width,
            sliderValue: fallback.px,
            displayLabel: `${fallback.px}px`,
            storageValue: fallback.id
        };
    }

    function initLayoutControls(onLayoutChange) {
        if (document.getElementById(LAYOUT_CONTROLS_ID)) return;

        let widthState = resolveContentWidthState(readSetting(STORAGE_KEYS.CONTENT_WIDTH));

        const controls = document.createElement('div');
        controls.id = LAYOUT_CONTROLS_ID;

        const positionLabel = document.createElement('label');
        positionLabel.className = 'x-layout-slider-row';
        const positionName = document.createElement('span');
        positionName.textContent = '内容位置';
        const position = document.createElement('input');
        position.type = 'range';
        position.dir = 'ltr';
        position.min = '0';
        position.max = '100';
        position.step = '1';
        const storedPos = Number.parseFloat(readSetting(STORAGE_KEYS.CONTENT_POSITION));
        position.value = Number.isFinite(storedPos) ? String(Math.min(100, Math.max(0, Math.round(storedPos)))) : '50';
        const positionValue = document.createElement('span');
        positionValue.className = 'x-layout-value';
        positionLabel.append(positionName, position, positionValue);

        const widthLabel = document.createElement('label');
        widthLabel.className = 'x-layout-slider-row';
        const widthName = document.createElement('span');
        widthName.textContent = '内容宽度';
        const widthSlider = document.createElement('input');
        widthSlider.type = 'range';
        widthSlider.dir = 'ltr';
        widthSlider.min = String(CUSTOM_WIDTH_MIN);
        widthSlider.max = String(CUSTOM_WIDTH_MAX);
        widthSlider.step = String(CUSTOM_WIDTH_STEP);
        widthSlider.value = String(widthState.sliderValue);
        widthSlider.setAttribute('aria-label', '自定义内容宽度');
        const widthValue = document.createElement('span');
        widthValue.className = 'x-layout-value';
        widthLabel.append(widthName, widthSlider, widthValue);

        const presets = document.createElement('div');
        presets.id = WIDTH_BUTTON_ID;
        presets.setAttribute('role', 'group');
        presets.setAttribute('aria-label', '预设内容宽度');

        const presetButtons = WIDTH_MODES.map(mode => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.dataset.mode = mode.id;
            btn.textContent = mode.label;
            btn.title = mode.id === 'full' ? '内容占满导航栏右侧的空间' : `内容宽度上限：${mode.px} px`;
            btn.setAttribute('aria-pressed', 'false');
            btn.addEventListener('click', () => {
                applyWidth(resolveContentWidthState(mode.id));
                writeSetting(STORAGE_KEYS.CONTENT_WIDTH, widthState.storageValue);
            });
            presets.appendChild(btn);
            return btn;
        });

        function applyWidth(nextState) {
            widthState = nextState;
            document.documentElement.style.setProperty('--x-carousel-content-width', widthState.width);
            controls.dataset.widthMode = widthState.mode;
            widthSlider.value = String(widthState.sliderValue);
            widthSlider.setAttribute('aria-valuetext', widthState.displayLabel);
            widthValue.textContent = widthState.displayLabel;
            widthLabel.title = widthState.mode === 'full'
                ? '当前为全宽（100%），拖动滑条可切换为自定义像素宽度'
                : `内容宽度上限：${widthState.displayLabel}`;
            for (const btn of presetButtons) {
                btn.setAttribute('aria-pressed', String(btn.dataset.mode === widthState.presetId));
            }
            position.disabled = widthState.mode === 'full';
            positionLabel.title = position.disabled ? '全宽时内容区没有移动空间' : '';
            onLayoutChange?.();
        }

        function applyPosition() {
            const raw = Number.isFinite(position.valueAsNumber) ? position.valueAsNumber : Number(position.value);
            const value = Number.isFinite(raw) ? Math.min(100, Math.max(0, Math.round(raw))) : 50;
            document.documentElement.style.setProperty('--x-carousel-content-position', value / 100);
            const landmarks = { 0: '最左', 50: '居中', 100: '最右' };
            const label = landmarks[value] ?? `${value}%`;
            position.setAttribute('aria-valuetext', label);
            positionValue.textContent = label;
            onLayoutChange?.();
        }

        widthSlider.addEventListener('input', () => {
            applyWidth(resolveContentWidthState(`${widthSlider.value}px`));
        });
        widthSlider.addEventListener('change', () => {
            writeSetting(STORAGE_KEYS.CONTENT_WIDTH, widthState.storageValue);
        });
        position.addEventListener('input', applyPosition);
        position.addEventListener('change', () => {
            writeSetting(STORAGE_KEYS.CONTENT_POSITION, position.value);
        });

        applyWidth(widthState);
        applyPosition();
        controls.append(positionLabel, widthLabel, presets);
        document.body.appendChild(controls);
        syncLayoutControlTheme(controls);
    }

    function syncLayoutControlTheme(controls) {
        const systemTheme = matchMedia('(prefers-color-scheme: dark)');

        function updateTheme() {
            const bodyColor = getComputedStyle(document.body).backgroundColor;
            const pageColor = bodyColor === 'rgba(0, 0, 0, 0)'
                ? getComputedStyle(document.documentElement).backgroundColor : bodyColor;
            const channels = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(pageColor);
            if (channels) {
                const [, red, green, blue] = channels;
                const brightness = red * 0.299 + green * 0.587 + blue * 0.114;
                controls.dataset.theme = brightness < 128 ? 'dark' : 'light';
                controls.style.setProperty('--x-carousel-toolbar-surface', pageColor);
            } else {
                controls.dataset.theme = systemTheme.matches ? 'dark' : 'light';
                controls.style.removeProperty('--x-carousel-toolbar-surface');
            }
        }

        // X can set a page theme independently of the system theme.
        const observer = new MutationObserver(updateTheme);
        observer.observe(document.body, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] });
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
        systemTheme.addEventListener('change', updateTheme);
        updateTheme();
    }

    // 保留原生搜索组件及搜索建议，避免移动 React 管理的节点。
    function initSearchLayout() {
        let frame = null;
        let markedPath = [];
        let searchHost = null;
        let header = null;
        let columns = null;
        let primary = null;
        let observedSidebar = null;
        const observedWidths = new WeakMap();
        const resizeObserver = new ResizeObserver(entries => {
            let changed = false;
            for (const entry of entries) {
                if (entry.contentRect.width !== observedWidths.get(entry.target)) {
                    observedWidths.set(entry.target, entry.contentRect.width);
                    changed = true;
                }
            }
            if (changed) schedule();
        });

        function schedule() {
            if (frame !== null) return;
            frame = requestAnimationFrame(() => {
                frame = null;
                sync();
            });
        }

        function sync() {
            const nextPrimary = document.querySelector('#react-root [data-testid="primaryColumn"]') || document.querySelector('main');
            const sidebar = document.querySelector('#react-root [data-testid="sidebarColumn"]') ||
                nextPrimary?.parentElement?.querySelector(':scope > aside');
            const form = sidebar?.querySelector('form[role="search"], form:has([data-testid="SearchBox_Search_Input"]), form');
            if (nextPrimary !== primary) {
                if (primary) resizeObserver.unobserve(primary);
                primary = nextPrimary;
                if (primary) resizeObserver.observe(primary);
            }
            if (sidebar !== observedSidebar) {
                if (observedSidebar) resizeObserver.unobserve(observedSidebar);
                observedSidebar = sidebar;
                if (sidebar) resizeObserver.observe(sidebar);
            }

            const nextColumns = primary?.parentElement;

            let nextHost = null;
            if (form) {
                nextHost = searchHost?.contains(form) ? searchHost : form;
                if (nextHost === form) {
                    for (let node = form.parentElement; node && node !== sidebar; node = node.parentElement) {
                        if (['fixed', 'sticky'].includes(getComputedStyle(node).position)) {
                            nextHost = node;
                            break;
                        }
                    }
                }
            }

            const nextPath = [];
            for (let node = nextHost; node && node !== sidebar; node = node.parentElement) {
                nextPath.push(node);
            }
            const nextHeader = primary && form
                ? (primary.querySelector(':scope > div > header[data-page-header], :scope > header[data-page-header]') ||
                    [...primary.querySelectorAll(':scope > div, :scope > div > div')]
                        .find(node => getComputedStyle(node).position === 'sticky'))
                : null;

            // 样式读取完成后，再集中更新布局标记。
            if (nextColumns !== columns) {
                columns?.removeAttribute('data-x-carousel-columns');
                columns = nextColumns;
                columns?.setAttribute('data-x-carousel-columns', '');
            }
            for (const node of markedPath) {
                if (!nextPath.includes(node)) node.removeAttribute('data-x-carousel-search-path');
            }
            for (const node of nextPath) {
                if (!node.hasAttribute('data-x-carousel-search-path')) node.setAttribute('data-x-carousel-search-path', '');
            }
            markedPath = nextPath;
            if (searchHost !== nextHost) {
                searchHost?.removeAttribute('data-x-carousel-search-host');
                searchHost = nextHost;
                searchHost?.setAttribute('data-x-carousel-search-host', '');
            }

            if (nextHeader !== header) {
                header?.removeAttribute('data-x-carousel-search-header');
                header?.style.removeProperty('--x-carousel-search-inset');
                header = nextHeader;
                header?.setAttribute('data-x-carousel-search-header', '');
            }
            if (header) {
                requestAnimationFrame(() => {
                    if (!header?.isConnected || !primary?.isConnected || !sidebar?.isConnected) return;
                    const searchRect = sidebar.getBoundingClientRect();
                    const inset = innerWidth >= 1000 && searchHost && searchRect.width > 0
                        ? Math.max(0, Math.ceil(primary.getBoundingClientRect().right - searchRect.left + 16)) : 0;
                    const value = `${inset}px`;
                    if (header.style.getPropertyValue('--x-carousel-search-inset') !== value) {
                        header.style.setProperty('--x-carousel-search-inset', value);
                    }
                });
            }
        }

        const layoutSelector = '[data-testid="primaryColumn"], [data-testid="sidebarColumn"], main, aside, form[role="search"], [data-testid="SearchBox_Search_Input"]';
        new MutationObserver(mutations => {
            for (const mutation of mutations) {
                const target = mutation.target;
                if (target.closest?.(`article[data-testid="tweet"], main article:not(article article), #${OVERLAY_ID}, #${PROFILE_BUTTON_ID}, form[role="search"]`)) continue;
                if (target === header?.parentElement ||
                    [...mutation.addedNodes, ...mutation.removedNodes].some(node =>
                        node.nodeType === 1 && (node.matches(layoutSelector) || node.querySelector(layoutSelector)))) {
                    schedule();
                    break;
                }
            }
        }).observe(document.body, { childList: true, subtree: true });
        window.addEventListener('resize', schedule, { passive: true });
        sync();
        return schedule;
    }

    // ==========================================================
    // 工具函数：格式化字节大小
    // ==========================================================
    function formatBytes(bytes) {
        if (!bytes || bytes <= 0) return '0 B';
        if (bytes < 1024) return bytes.toFixed(0) + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
        return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
    }

    // ==========================================================
    // 注入样式
    // ==========================================================
    function injectStyle() {
        if (document.getElementById(STYLE_ID)) return;

        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
            /* 桌面内容宽度随按钮选择变化。 */
            @media (min-width: 1000px) {
                #react-root:has([data-testid="primaryColumn"]) {
                    --x-carousel-nav-width: 88px;
                }

                #react-root:has([data-testid="primaryColumn"]) header[role="banner"] {
                    flex: 0 0 var(--x-carousel-nav-width) !important;
                    width: var(--x-carousel-nav-width) !important;
                    min-width: 0 !important;
                    align-items: flex-start !important;
                }

                #react-root:has([data-testid="primaryColumn"]) header[role="banner"] > div,
                #react-root:has([data-testid="primaryColumn"]) header[role="banner"] > div > div {
                    width: var(--x-carousel-nav-width) !important;
                    max-width: 100% !important;
                }

                #react-root:has([data-testid="primaryColumn"]) main[role="main"] {
                    flex: 1 1 0% !important;
                    width: 0 !important;
                    min-width: 0 !important;
                    max-width: none !important;
                    align-items: stretch !important;
                }

                #react-root:has([data-testid="primaryColumn"]) main[role="main"] > div {
                    width: 100% !important;
                    min-width: 0 !important;
                    max-width: none !important;
                    justify-content: center !important;
                }

                #react-root [data-x-carousel-columns] {
                    justify-content: center !important;
                    width: 100% !important;
                    min-width: 0 !important;
                    max-width: none !important;
                }

                #react-root main[role="main"] [data-testid="primaryColumn"] {
                    flex: 1 1 0% !important;
                    width: 100% !important;
                    min-width: 0 !important;
                    max-width: var(--x-carousel-content-width, 960px) !important;
                    box-sizing: border-box !important;
                }

                #react-root [data-x-carousel-columns] > [data-testid="primaryColumn"] {
                    --x-carousel-content-space: max(0px, 100% - var(--x-carousel-content-width, 960px));
                    --x-carousel-position: var(--x-carousel-content-position, .5);
                    margin-left: calc(var(--x-carousel-content-space) * var(--x-carousel-position)) !important;
                    margin-right: calc(var(--x-carousel-content-space) * (1 - var(--x-carousel-position))) !important;
                }

                /* 解除信息流内部居中容器和推文卡片的宽度上限。 */
                #react-root [data-testid="primaryColumn"] :is(div, section):has(article[data-testid="tweet"]),
                #react-root [data-testid="primaryColumn"] article[data-testid="tweet"] {
                    width: 100% !important;
                    min-width: 0 !important;
                    max-width: none !important;
                    margin-inline: 0 !important;
                    align-self: stretch !important;
                    box-sizing: border-box !important;
                }

                /* 只展开正文和媒体的容器，保留头像、按钮及多图网格。 */
                #react-root [data-testid="primaryColumn"] article[data-testid="tweet"] div:has([data-testid="tweetText"], [data-testid="tweetPhoto"], [data-testid="videoPlayer"]) {
                    min-width: 0 !important;
                    max-width: none !important;
                    margin-inline: 0 !important;
                    align-self: stretch !important;
                    box-sizing: border-box !important;
                }

                #react-root [data-testid="primaryColumn"] article[data-testid="tweet"] [data-testid="tweetText"] {
                    width: 100% !important;
                    min-width: 0 !important;
                    max-width: none !important;
                }

                #react-root main[role="main"] [data-testid="sidebarColumn"] {
                    display: none !important;
                }

                #react-root main[role="main"] [data-testid="sidebarColumn"]:has([data-x-carousel-search-host]) {
                    display: flex !important;
                    position: fixed !important;
                    top: 6px !important;
                    right: 16px !important;
                    bottom: auto !important;
                    left: auto !important;
                    width: clamp(200px, 22vw, 350px) !important;
                    min-width: 0 !important;
                    height: auto !important;
                    margin: 0 !important;
                    padding: 0 !important;
                    z-index: 10 !important;
                    overflow: visible !important;
                }

                #react-root [data-testid="sidebarColumn"] > :not([data-x-carousel-search-path]),
                #react-root [data-testid="sidebarColumn"] [data-x-carousel-search-path]:not([data-x-carousel-search-host]) > :not([data-x-carousel-search-path]) {
                    display: none !important;
                }

                #react-root [data-testid="sidebarColumn"] [data-x-carousel-search-path] {
                    position: relative !important;
                    inset: auto !important;
                    width: 100% !important;
                    min-width: 0 !important;
                    max-width: none !important;
                    height: auto !important;
                    min-height: 0 !important;
                    margin: 0 !important;
                    padding: 0 !important;
                    box-sizing: border-box !important;
                    overflow: visible !important;
                }

                #react-root [data-x-carousel-search-header],
                [data-x-carousel-search-header] {
                    padding-inline-end: var(--x-carousel-search-inset, 0px) !important;
                    box-sizing: border-box !important;
                }

                /* 适配 X 新版前端（app-frame / main / aside） */
                body > div:has(> div > div > main) {
                    max-width: none !important;
                    --x-main-column-width: var(--x-carousel-content-width, 960px) !important;
                }

                body > div > div:has(> div > main) {
                    width: 100% !important;
                    grid-template-columns: auto minmax(0, 1fr) !important;
                    justify-content: stretch !important;
                }

                [data-x-carousel-columns]:has(> main) {
                    display: flex !important;
                    justify-content: flex-start !important;
                    width: 100% !important;
                    min-width: 0 !important;
                    max-width: none !important;
                }

                [data-x-carousel-columns] > main {
                    flex: 1 1 0% !important;
                    width: 100% !important;
                    min-width: 0 !important;
                    max-width: var(--x-carousel-content-width, 960px) !important;
                    box-sizing: border-box !important;
                    --x-timeline-max-width: none !important;
                    --x-carousel-content-space: max(0px, 100% - var(--x-carousel-content-width, 960px));
                    --x-carousel-position: var(--x-carousel-content-position, .5);
                    margin-left: calc(var(--x-carousel-content-space) * var(--x-carousel-position)) !important;
                    margin-right: calc(var(--x-carousel-content-space) * (1 - var(--x-carousel-position))) !important;
                }

                [data-x-carousel-columns] > aside {
                    display: none !important;
                }

                [data-x-carousel-columns] > aside:has([data-x-carousel-search-host]) {
                    display: flex !important;
                    position: fixed !important;
                    top: 6px !important;
                    right: 16px !important;
                    bottom: auto !important;
                    left: auto !important;
                    width: clamp(200px, 22vw, 350px) !important;
                    min-width: 0 !important;
                    height: auto !important;
                    margin: 0 !important;
                    padding: 0 !important;
                    z-index: 30 !important;
                    overflow: visible !important;
                }

                [data-x-carousel-columns] > aside > :not([data-x-carousel-search-path]),
                [data-x-carousel-columns] > aside [data-x-carousel-search-path]:not([data-x-carousel-search-host]) > :not([data-x-carousel-search-path]) {
                    display: none !important;
                }

                [data-x-carousel-columns] > aside [data-x-carousel-search-path] {
                    position: relative !important;
                    inset: auto !important;
                    width: 100% !important;
                    min-width: 0 !important;
                    max-width: none !important;
                    height: auto !important;
                    min-height: 0 !important;
                    margin: 0 !important;
                    padding: 0 !important;
                    box-sizing: border-box !important;
                    overflow: visible !important;
                }
            }

            @media (min-width: 1265px) {
                #react-root:has([data-testid="primaryColumn"]) {
                    --x-carousel-nav-width: 260px;
                }
            }

            #${LAYOUT_CONTROLS_ID} {
                --x-carousel-toolbar-default: #fff;
                --x-carousel-toolbar-border: #cfd9de;
                --x-carousel-toolbar-text: #0f1419;
                --x-carousel-toolbar-muted: #536471;
                --x-carousel-toolbar-hover: #eff3f4;
                --x-carousel-toolbar-active: #0f1419;
                --x-carousel-toolbar-active-text: #fff;
                --x-carousel-toolbar-focus: #0077c8;
                display: none !important;
                position: fixed !important;
                right: 22px !important;
                bottom: 148px !important;
                z-index: 9999 !important;
                width: 224px !important;
                grid-template-columns: minmax(0, 1fr) !important;
                gap: 8px !important;
                color: var(--x-carousel-toolbar-text) !important;
                color-scheme: light;
                font: 13px/1.4 system-ui, sans-serif !important;
                white-space: nowrap !important;
            }

            #${LAYOUT_CONTROLS_ID}[data-theme="dark"] {
                --x-carousel-toolbar-default: #15202b;
                --x-carousel-toolbar-border: #38444d;
                --x-carousel-toolbar-text: #e7e9ea;
                --x-carousel-toolbar-muted: #a1b0bb;
                --x-carousel-toolbar-hover: #253341;
                --x-carousel-toolbar-active: #eff3f4;
                --x-carousel-toolbar-active-text: #0f1419;
                --x-carousel-toolbar-focus: #1d9bf0;
                color-scheme: dark;
            }

            #${LAYOUT_CONTROLS_ID} > label,
            #${WIDTH_BUTTON_ID} {
                display: flex !important;
                align-items: center !important;
                box-sizing: border-box !important;
                width: 100% !important;
                min-height: 42px !important;
                padding: 0 12px !important;
                border: 1px solid var(--x-carousel-toolbar-border) !important;
                border-radius: 16px !important;
                background: var(--x-carousel-toolbar-surface, var(--x-carousel-toolbar-default)) !important;
                color: inherit !important;
                font: inherit !important;
                box-shadow: 0 1px 4px rgb(0 0 0 / .12) !important;
            }

            #${LAYOUT_CONTROLS_ID} > label {
                gap: 6px !important;
                color: var(--x-carousel-toolbar-muted) !important;
                font-size: 12px !important;
            }

            #${LAYOUT_CONTROLS_ID} > label:has(input:disabled) {
                opacity: .6 !important;
            }

            #${LAYOUT_CONTROLS_ID} .x-layout-value {
                min-width: 44px !important;
                text-align: right !important;
                font-variant-numeric: tabular-nums !important;
                color: var(--x-carousel-toolbar-text) !important;
                font-weight: 600 !important;
            }

            #${LAYOUT_CONTROLS_ID} input[type="range"] {
                flex: 1 1 0 !important;
                min-width: 0 !important;
                height: 32px !important;
                margin: 0 !important;
                accent-color: var(--x-carousel-toolbar-muted);
                cursor: pointer;
            }

            #${LAYOUT_CONTROLS_ID} input:disabled {
                cursor: default;
            }

            #${WIDTH_BUTTON_ID} {
                display: grid !important;
                grid-template-columns: repeat(3, minmax(0, 1fr)) !important;
                gap: 4px !important;
                padding: 4px !important;
            }

            #${WIDTH_BUTTON_ID} > button {
                appearance: none !important;
                display: inline-flex !important;
                align-items: center !important;
                justify-content: center !important;
                box-sizing: border-box !important;
                width: 100% !important;
                min-height: 32px !important;
                padding: 0 6px !important;
                border: 0 !important;
                border-radius: 12px !important;
                background: transparent !important;
                color: var(--x-carousel-toolbar-muted) !important;
                font: inherit !important;
                font-weight: 600 !important;
                cursor: pointer !important;
            }

            #${WIDTH_BUTTON_ID} > button:hover {
                background: var(--x-carousel-toolbar-hover) !important;
                color: var(--x-carousel-toolbar-text) !important;
            }

            #${WIDTH_BUTTON_ID} > button[aria-pressed="true"] {
                background: var(--x-carousel-toolbar-active) !important;
                color: var(--x-carousel-toolbar-active-text) !important;
            }

            #${LAYOUT_CONTROLS_ID} :is(button, input):focus-visible {
                outline: 2px solid var(--x-carousel-toolbar-focus) !important;
                outline-offset: 1px !important;
            }

            @media (min-width: 1000px) {
                body:has(#react-root [data-testid="primaryColumn"], main):not(:has(#layers [aria-modal="true"], [role="dialog"][aria-modal="true"])) #${LAYOUT_CONTROLS_ID} {
                    display: grid !important;
                }
            }

            /* 帖子右上角展开按钮 */
            :is(.${BUTTON_CLASS}, .${MEDIA_BUTTON_CLASS}) {
                width: 34px !important;
                height: 34px !important;
                display: flex !important;
                align-items: center !important;
                justify-content: center !important;
                flex: 0 0 34px !important;
                margin: 0 !important;
                padding: 0 !important;
            }

            :is(.${BUTTON_CLASS}, .${MEDIA_BUTTON_CLASS}) > button {
                appearance: none !important;
                width: 34px !important;
                height: 34px !important;
                display: flex !important;
                align-items: center !important;
                justify-content: center !important;
                margin: 0 !important;
                padding: 0 !important;
                border: 0 !important;
                border-radius: 9999px !important;
                background: transparent !important;
                color: rgb(83, 100, 113) !important;
                cursor: pointer !important;
                transition: background-color .15s ease !important;
            }

            :is(.${BUTTON_CLASS}, .${MEDIA_BUTTON_CLASS}) > button:hover {
                background: rgba(15, 20, 25, .10) !important;
            }

            :is(.${BUTTON_CLASS}, .${MEDIA_BUTTON_CLASS}) svg {
                width: 20px !important;
                height: 20px !important;
                fill: currentColor !important;
                pointer-events: none !important;
            }

            /* 查看器采用独立的浅色界面。 */
            #${OVERLAY_ID} {
                position: fixed !important;
                inset: 0 !important;
                inline-size: 100% !important;
                block-size: 100% !important;
                max-inline-size: none !important;
                max-block-size: none !important;
                margin: 0 !important;
                padding: 0 !important;
                border: 0 !important;
                background: #f3f4f5 !important;
                color: #25292d !important;
                color-scheme: only light !important;
                font: 14px/1.5 system-ui, sans-serif !important;
                overflow: auto !important;
                overscroll-behavior: contain !important;
                box-sizing: border-box !important;
            }

            #${OVERLAY_ID}[open] {
                display: flex !important;
                flex-direction: column !important;
            }

            #${OVERLAY_ID}::backdrop {
                background: rgba(30, 34, 38, .18);
                overflow: hidden;
                overscroll-behavior: contain;
            }

            #${OVERLAY_ID} .x-expand-toolbar {
                display: flex !important;
                flex-direction: column !important;
                flex: 0 0 auto !important;
                gap: 0 !important;
                padding: 0 !important;
                max-block-size: 46dvh !important;
                overflow-y: auto !important;
                overflow-x: hidden !important;
                overscroll-behavior: contain !important;
                scrollbar-gutter: stable !important;
                border-block-end: 1px solid #d8dce0 !important;
                background: #fff !important;
                color: #25292d !important;
                box-sizing: border-box !important;
            }

            #${OVERLAY_ID} .x-toolbar-row {
                inline-size: 100% !important;
                padding-inline: 24px !important;
                box-sizing: border-box !important;
            }

            #${OVERLAY_ID} .x-toolbar-row + .x-toolbar-row {
                border-block-start: 1px solid #e6eaee !important;
            }

            #${OVERLAY_ID} .x-toolbar-primary {
                background: #fff !important;
            }

            #${OVERLAY_ID} .x-toolbar-controls {
                background: #f7f8fa !important;
            }

            #${OVERLAY_ID} .x-toolbar-selection {
                background: #fff !important;
            }

            #${OVERLAY_ID} .x-toolbar-inner {
                display: flex !important;
                align-items: center !important;
                flex-wrap: wrap !important;
                gap: 8px 16px !important;
                inline-size: 100% !important;
                max-inline-size: 1480px !important;
                margin-inline: auto !important;
                box-sizing: border-box !important;
            }

            #${OVERLAY_ID} .x-toolbar-primary .x-toolbar-inner {
                justify-content: space-between !important;
                padding-block: 10px !important;
            }

            #${OVERLAY_ID} .x-toolbar-controls .x-toolbar-inner {
                padding-block: 8px !important;
            }

            #${OVERLAY_ID} .x-toolbar-selection .x-toolbar-inner {
                justify-content: space-between !important;
                padding-block: 8px !important;
            }

            #${OVERLAY_ID} .x-toolbar-left {
                display: flex !important;
                align-items: center !important;
                flex-wrap: wrap !important;
                gap: 10px 12px !important;
                flex: 0 1 auto !important;
                min-inline-size: 0 !important;
            }

            #${OVERLAY_ID} .x-expand-title {
                margin: 0 !important;
                font: 600 16px/1.25 system-ui, sans-serif !important;
                color: #1f2328 !important;
            }

            #${OVERLAY_ID} .x-image-count {
                display: inline-flex !important;
                align-items: center !important;
                block-size: 24px !important;
                padding: 0 9px !important;
                border-radius: 9999px !important;
                background: #eff2f5 !important;
                color: #535b62 !important;
                font-size: 12px !important;
                font-weight: 500 !important;
                font-variant-numeric: tabular-nums !important;
                white-space: nowrap !important;
            }

            #${OVERLAY_ID} .x-toolbar-divider {
                display: inline-block !important;
                flex: 0 0 auto !important;
                inline-size: 1px !important;
                block-size: 18px !important;
                background: #d8dce0 !important;
            }

            #${OVERLAY_ID} .x-toolbar-settings {
                display: flex !important;
                flex: 1 1 auto !important;
                align-items: center !important;
                flex-wrap: wrap !important;
                gap: 8px 16px !important;
                min-inline-size: 0 !important;
            }

            #${OVERLAY_ID} .x-ctrl-group,
            #${OVERLAY_ID} .x-slider-container {
                display: inline-flex !important;
                align-items: center !important;
                gap: 8px !important;
                min-block-size: 32px !important;
            }

            #${OVERLAY_ID} .x-ctrl-group label,
            #${OVERLAY_ID} .x-field-label {
                color: #535b62 !important;
                font: 500 13px/1 system-ui, sans-serif !important;
                white-space: nowrap !important;
            }

            #${OVERLAY_ID} .x-sr-only {
                position: absolute !important;
                inline-size: 1px !important;
                block-size: 1px !important;
                margin: 0 !important;
                padding: 0 !important;
                overflow: hidden !important;
                clip-path: inset(50%) !important;
                white-space: nowrap !important;
            }

            #${OVERLAY_ID} .x-select {
                appearance: auto !important;
                block-size: 32px !important;
                min-block-size: 32px !important;
                padding: 0 8px !important;
                border: 1px solid #c4cbd2 !important;
                border-radius: 6px !important;
                background: #fff !important;
                color: #25292d !important;
                font: 13px/1.2 system-ui, sans-serif !important;
                cursor: pointer !important;
                box-sizing: border-box !important;
            }

            #${OVERLAY_ID} .x-slider {
                appearance: auto !important;
                inline-size: 84px !important;
                block-size: 32px !important;
                min-block-size: 32px !important;
                margin: 0 !important;
                accent-color: #434b52 !important;
                cursor: pointer !important;
            }

            #${OVERLAY_ID} .x-quality-val {
                min-inline-size: 34px !important;
                color: #3d454c !important;
                font-variant-numeric: tabular-nums !important;
                font-size: 13px !important;
                text-align: end !important;
            }

            #${OVERLAY_ID} .x-size-info {
                display: inline-flex !important;
                align-items: center !important;
                justify-content: flex-end !important;
                flex-wrap: wrap !important;
                gap: 8px !important;
                margin-inline-start: auto !important;
                min-block-size: 30px !important;
            }

            #${OVERLAY_ID} .x-size-badge {
                color: #596168 !important;
                font-size: 12.5px !important;
                line-height: 1.4 !important;
                font-variant-numeric: tabular-nums !important;
                overflow-wrap: anywhere !important;
            }

            #${OVERLAY_ID} .x-size-badge.warning {
                color: #805000 !important;
            }

            #${OVERLAY_ID} .x-auto-fit-button {
                display: inline-flex !important;
                align-items: center !important;
                block-size: 28px !important;
                min-block-size: 28px !important;
                padding: 0 10px !important;
                border: 1px solid #805000 !important;
                border-radius: 6px !important;
                background: #fff8eb !important;
                color: #6b4200 !important;
                font: 500 12px/1 system-ui, sans-serif !important;
                white-space: nowrap !important;
                cursor: pointer !important;
                box-sizing: border-box !important;
            }

            #${OVERLAY_ID} .x-auto-fit-button:hover {
                background: #ffefd2 !important;
            }

            #${OVERLAY_ID} .x-auto-fit-button:disabled {
                opacity: .5 !important;
                cursor: default !important;
            }

            #${OVERLAY_ID} .x-expand-actions {
                display: flex !important;
                flex-wrap: wrap !important;
                align-items: center !important;
                gap: 8px !important;
                margin-inline-start: auto !important;
            }

            #${OVERLAY_ID} .x-expand-actions > button {
                display: inline-flex !important;
                align-items: center !important;
                justify-content: center !important;
                block-size: 32px !important;
                min-block-size: 32px !important;
                padding: 0 12px !important;
                border: 1px solid #c4cbd2 !important;
                border-radius: 6px !important;
                background: #fff !important;
                color: #25292d !important;
                font: 500 13px/1 system-ui, sans-serif !important;
                white-space: nowrap !important;
                cursor: pointer !important;
                box-sizing: border-box !important;
            }

            #${OVERLAY_ID} .x-expand-actions > .x-copy-button {
                border-color: #25292d !important;
                background: #25292d !important;
                color: #fff !important;
            }

            #${OVERLAY_ID} .x-expand-actions > button:hover {
                background: #f0f2f4 !important;
            }

            #${OVERLAY_ID} .x-expand-actions > .x-copy-button:hover {
                background: #40464d !important;
            }

            #${OVERLAY_ID} .x-expand-actions > button:disabled,
            #${OVERLAY_ID} .x-slider:disabled {
                opacity: .5 !important;
                cursor: default !important;
            }

            #${OVERLAY_ID} .x-expand-viewport {
                flex: 1 1 auto !important;
                min-block-size: 0 !important;
                min-inline-size: 0 !important;
                padding: 24px !important;
                overflow: auto !important;
                overscroll-behavior: contain !important;
                scrollbar-gutter: stable !important;
                box-sizing: border-box !important;
            }

            #${OVERLAY_ID} .x-expand-content {
                display: flex !important;
                align-items: center !important;
                justify-content: safe center !important;
                inline-size: max-content !important;
                min-inline-size: 100% !important;
                block-size: 100% !important;
                gap: 2px !important;
            }

            #${OVERLAY_ID} .x-expand-image {
                display: block !important;
                flex: 0 0 auto !important;
                inline-size: auto !important;
                block-size: 100% !important;
                max-inline-size: none !important;
                object-fit: contain !important;
                background: #fff !important;
                user-select: none !important;
                -webkit-user-drag: none !important;
            }

            #${OVERLAY_ID} .x-copy-status {
                position: fixed !important;
                inset-inline-start: 50% !important;
                inset-block-end: 20px !important;
                transform: translateX(-50%) !important;
                max-inline-size: calc(100% - 32px) !important;
                padding: 10px 16px !important;
                border: 1px solid #858b91 !important;
                border-radius: 5px !important;
                background: #fff !important;
                color: #30373d !important;
                font-size: 13px !important;
                overflow-wrap: anywhere !important;
                pointer-events: none !important;
                opacity: 0 !important;
                box-sizing: border-box !important;
            }

            #${OVERLAY_ID} .x-copy-status.show {
                opacity: 1 !important;
            }

            #${OVERLAY_ID} :is(button, select, input):focus-visible,
            :is(.${BUTTON_CLASS}, .${MEDIA_BUTTON_CLASS}) > button:focus-visible {
                outline: 3px solid #005fcc !important;
                outline-offset: 3px !important;
            }

            #${OVERLAY_ID} .x-export-progress {
                display: block !important;
                inline-size: 100% !important;
                block-size: 3px !important;
                margin: 0 !important;
                border: 0 !important;
                border-radius: 0 !important;
                background: #e6eaee !important;
                accent-color: #32729b !important;
            }

            #${OVERLAY_ID} .x-export-progress[hidden] {
                display: none !important;
            }

            @media (width < 720px) {
                #${OVERLAY_ID} .x-toolbar-row {
                    padding-inline: 12px !important;
                }
                #${OVERLAY_ID} .x-toolbar-divider {
                    display: none !important;
                }
                #${OVERLAY_ID} .x-toolbar-settings {
                    flex-basis: 100% !important;
                    gap: 8px 12px !important;
                }
                #${OVERLAY_ID} .x-expand-actions,
                #${OVERLAY_ID} .x-size-info {
                    margin-inline-start: 0 !important;
                    justify-content: flex-start !important;
                }
                #${OVERLAY_ID} .x-selection-check {
                    inline-size: 38px !important;
                    block-size: 38px !important;
                }
                #${OVERLAY_ID} .x-expand-viewport {
                    padding: 12px !important;
                }
            }

            @media (forced-colors: active) {
                #${OVERLAY_ID},
                #${OVERLAY_ID} .x-expand-toolbar,
                #${OVERLAY_ID} .x-toolbar-row {
                    background: Canvas !important;
                    color: CanvasText !important;
                }
                #${OVERLAY_ID} :is(.x-select, .x-expand-actions > button, .x-auto-fit-button, .x-profile-bar > button, .x-selection-row > button, .x-copy-status) {
                    border-color: ButtonText !important;
                    background: ButtonFace !important;
                    color: ButtonText !important;
                }
                #${OVERLAY_ID} :is(.x-view-tabs, .x-layout-options) {
                    border-color: ButtonText !important;
                    background: Canvas !important;
                }
                #${OVERLAY_ID} .x-view-tab[aria-pressed="true"],
                #${OVERLAY_ID} .x-layout-choice input:checked + label {
                    background: Highlight !important;
                    color: HighlightText !important;
                }
                #${OVERLAY_ID} :is(button, select, input):focus-visible,
                #${OVERLAY_ID} .x-layout-choice input:focus-visible + label {
                    outline-color: Highlight !important;
                }
            }

            @media (prefers-reduced-motion: reduce) {
                :is(.${BUTTON_CLASS}, .${MEDIA_BUTTON_CLASS}) > button {
                    transition: none !important;
                }
            }

            #${OVERLAY_ID} .x-selection-group,
            #${OVERLAY_ID} .x-layout-group {
                display: inline-flex !important;
                align-items: center !important;
                flex-wrap: wrap !important;
                gap: 8px !important;
                min-inline-size: 0 !important;
                margin: 0 !important;
                padding: 0 !important;
                border: 0 !important;
            }
            #${OVERLAY_ID} .x-selection-group {
                flex: 0 1 auto !important;
            }
            #${OVERLAY_ID} .x-selection-row {
                display: flex !important;
                align-items: center !important;
                flex-wrap: wrap !important;
                gap: 6px !important;
            }
            #${OVERLAY_ID} .x-layout-options {
                display: inline-flex !important;
                align-items: center !important;
                flex-wrap: wrap !important;
                gap: 2px !important;
                padding: 2px !important;
                min-block-size: 32px !important;
                border: 1px solid #d0d5db !important;
                border-radius: 7px !important;
                background: #eceff2 !important;
                box-sizing: border-box !important;
            }
            #${OVERLAY_ID} .x-selection-choice { position: relative !important; display: inline-flex !important; flex: 0 0 auto !important; }
            #${OVERLAY_ID} .x-selection-check {
                appearance: none !important;
                inline-size: 30px !important;
                block-size: 30px !important;
                margin: 0 !important;
                border: 1px solid #c4cbd2 !important;
                border-radius: 6px !important;
                background: #fff !important;
                cursor: pointer !important;
                box-sizing: border-box !important;
            }
            #${OVERLAY_ID} .x-selection-check:checked { border-color: #32729b !important; background: #eaf3fa !important; }
            #${OVERLAY_ID} .x-selection-choice label {
                position: absolute !important; inset: 0 !important; display: grid !important; place-content: center !important;
                color: #25292d !important; font-size: 12.5px !important; font-variant-numeric: tabular-nums !important;
                cursor: pointer !important; pointer-events: none !important;
            }
            #${OVERLAY_ID} .x-selection-choice label::after {
                content: '✓'; position: absolute; inset-block-start: 0px; inset-inline-end: 2px;
                font-size: 9px; color: #32729b; visibility: hidden;
            }
            #${OVERLAY_ID} .x-selection-check:checked + label::after { visibility: visible; }
            #${OVERLAY_ID} .x-selection-row > button {
                display: inline-flex !important;
                align-items: center !important;
                block-size: 30px !important;
                min-block-size: 30px !important;
                padding: 0 11px !important;
                border: 1px solid #c4cbd2 !important;
                border-radius: 6px !important;
                background: #fff !important;
                color: #25292d !important;
                font: 500 12.5px/1 system-ui, sans-serif !important;
                cursor: pointer !important;
                box-sizing: border-box !important;
            }
            #${OVERLAY_ID} .x-selection-row > button:hover { background: #f0f2f4 !important; }
            #${OVERLAY_ID} .x-selection-summary {
                color: #596168 !important;
                font-size: 12.5px !important;
                line-height: 1.4 !important;
                margin-inline-start: 4px !important;
            }
            #${OVERLAY_ID} .x-layout-choice {
                position: relative !important;
                display: inline-flex !important;
                align-items: center !important;
                margin: 0 !important;
                padding: 0 !important;
            }
            #${OVERLAY_ID} .x-layout-choice input {
                position: absolute !important;
                opacity: 0 !important;
                inline-size: 1px !important;
                block-size: 1px !important;
                margin: 0 !important;
                pointer-events: none !important;
            }
            #${OVERLAY_ID} .x-layout-choice label {
                display: inline-flex !important;
                align-items: center !important;
                justify-content: center !important;
                block-size: 26px !important;
                padding: 0 9px !important;
                border-radius: 5px !important;
                color: #4b535b !important;
                font: 500 12.5px/1 system-ui, sans-serif !important;
                white-space: nowrap !important;
                cursor: pointer !important;
                user-select: none !important;
            }
            #${OVERLAY_ID} .x-layout-choice label:hover {
                color: #1f2328 !important;
            }
            #${OVERLAY_ID} .x-layout-choice input:checked + label {
                background: #fff !important;
                color: #1f2328 !important;
                font-weight: 600 !important;
                box-shadow: 0 1px 2px rgba(15, 20, 25, .12), 0 0 0 1px rgba(15, 20, 25, .06) !important;
            }
            #${OVERLAY_ID} .x-layout-choice input:focus-visible + label {
                outline: 2px solid #005fcc !important;
                outline-offset: 1px !important;
            }
            #${OVERLAY_ID} .x-layout-choice input:disabled + label {
                opacity: .5 !important;
                cursor: default !important;
            }
            #${OVERLAY_ID} .x-preview-stage { position: relative; margin-inline: auto; background: #fff; }
            #${OVERLAY_ID} .x-preview-stage .x-preview-item { position: absolute; }
            #${OVERLAY_ID} .x-preview-item {
                display: block; margin: 0; padding: 0; border: 0; background: #fff; color: #30373d;
                box-sizing: border-box; cursor: pointer; isolation: isolate;
            }
            #${OVERLAY_ID} .x-preview-item[aria-pressed="true"]::after {
                content: ''; position: absolute; inset: 0; pointer-events: none; z-index: 1;
                border: 1px solid #5b9bc5;
                box-shadow: inset 0 0 0 1px rgba(255,255,255,.75), 0 0 4px rgba(80,145,190,.32);
            }
            #${OVERLAY_ID} .x-preview-item img { display: block; inline-size: 100%; block-size: 100%; object-fit: contain; }
            #${OVERLAY_ID} .x-preview-number {
                position: absolute; inset-block-start: 5px; inset-inline-start: 5px;
                background: #fff; color: #30373d; border: 1px solid #858b91; border-radius: 3px;
                padding: 1px 5px; font-size: 12px; pointer-events: none; z-index: 2;
            }
            #${OVERLAY_ID} .x-preview-empty { margin: 32px 0; color: #535b62; text-align: center; }
            #${OVERLAY_ID} .x-unselected { margin-block-start: 24px; }
            #${OVERLAY_ID} .x-unselected h3 { font: 500 13px/1.5 system-ui, sans-serif; color: #535b62; margin: 0 0 10px; }
            #${OVERLAY_ID} .x-unselected-images { display: flex; flex-wrap: wrap; gap: 10px; }
            #${OVERLAY_ID} .x-unselected .x-preview-item { inline-size: 110px; block-size: 110px; border: 1px solid #a1a7ad; }
            #${OVERLAY_ID} .x-selection-check:disabled,
            #${OVERLAY_ID} .x-layout-choice input:disabled,
            #${OVERLAY_ID} .x-selection-row > button:disabled { opacity: .5; cursor: default; }
            #${OVERLAY_ID} .x-view-tabs {
                display: inline-flex !important;
                align-items: center !important;
                gap: 2px !important;
                padding: 2px !important;
                min-block-size: 32px !important;
                border: 1px solid #d0d5db !important;
                border-radius: 7px !important;
                background: #eceff2 !important;
                box-sizing: border-box !important;
            }
            #${OVERLAY_ID} .x-view-tab {
                display: inline-flex !important;
                align-items: center !important;
                justify-content: center !important;
                block-size: 26px !important;
                min-block-size: 26px !important;
                padding: 0 11px !important;
                border: 0 !important;
                border-radius: 5px !important;
                background: transparent !important;
                color: #4b535b !important;
                font: 500 12.5px/1 system-ui, sans-serif !important;
                white-space: nowrap !important;
                cursor: pointer !important;
            }
            #${OVERLAY_ID} .x-view-tab:hover:not(:disabled) {
                color: #1f2328 !important;
            }
            #${OVERLAY_ID} .x-view-tab[aria-pressed="true"] {
                background: #fff !important;
                color: #1f2328 !important;
                font-weight: 600 !important;
                box-shadow: 0 1px 2px rgba(15, 20, 25, .12), 0 0 0 1px rgba(15, 20, 25, .06) !important;
            }
            #${OVERLAY_ID} .x-view-tab:disabled { opacity: .5 !important; cursor: default !important; }
            #${OVERLAY_ID} .x-profile-bar {
                flex: 0 1 auto !important;
                display: flex !important;
                align-items: center !important;
                flex-wrap: wrap !important;
                gap: 8px !important;
                min-inline-size: 0 !important;
            }
            #${OVERLAY_ID} .x-profile-bar > button,
            #${OVERLAY_ID} .x-gallery-load-more {
                display: inline-flex !important;
                align-items: center !important;
                justify-content: center !important;
                block-size: 30px !important;
                min-block-size: 30px !important;
                padding: 0 11px !important;
                border: 1px solid #c4cbd2 !important;
                border-radius: 6px !important;
                background: #fff !important;
                color: #25292d !important;
                font: 500 12.5px/1 system-ui, sans-serif !important;
                white-space: nowrap !important;
                cursor: pointer !important;
                box-sizing: border-box !important;
            }
            #${OVERLAY_ID} .x-profile-bar > button:hover,
            #${OVERLAY_ID} .x-gallery-load-more:hover {
                background: #f0f2f4 !important;
            }
            #${OVERLAY_ID} .x-profile-bar > button:disabled,
            #${OVERLAY_ID} .x-gallery-load-more:disabled {
                opacity: .5 !important;
                cursor: default !important;
            }
            #${OVERLAY_ID} .x-gallery-grid {
                display: grid !important;
                grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)) !important;
                gap: 12px !important;
                align-items: start !important;
                inline-size: 100% !important;
                max-inline-size: 1480px !important;
                margin-inline: auto !important;
            }
            #${OVERLAY_ID} .x-gallery-card {
                position: relative !important;
                display: block !important;
                inline-size: 100% !important;
                aspect-ratio: 4 / 5 !important;
                border: 1px solid #cfd5db !important;
                border-radius: 6px !important;
                background: #e9ecef !important;
                overflow: hidden !important;
                box-sizing: border-box !important;
            }
            #${OVERLAY_ID} .x-gallery-card[data-selected="true"] {
                border-color: #32729b !important;
                box-shadow: inset 0 0 0 2px #32729b, 0 0 0 1px #32729b !important;
            }
            #${OVERLAY_ID} .x-gallery-select {
                appearance: none !important;
                position: absolute !important;
                inset: 0 !important;
                display: block !important;
                inline-size: 100% !important;
                block-size: 100% !important;
                margin: 0 !important;
                padding: 0 !important;
                border: 0 !important;
                background: transparent !important;
                color: #535b62 !important;
                font: 12px/1.4 system-ui, sans-serif !important;
                cursor: pointer !important;
            }
            #${OVERLAY_ID} .x-gallery-select:disabled { cursor: default !important; }
            #${OVERLAY_ID} .x-gallery-select img {
                display: block !important;
                inline-size: 100% !important;
                block-size: 100% !important;
                object-fit: contain !important;
                pointer-events: none !important;
                user-select: none !important;
            }
            #${OVERLAY_ID} .x-gallery-check {
                position: absolute !important;
                inset-block-start: 6px !important;
                inset-inline-end: 6px !important;
                inline-size: 24px !important;
                block-size: 24px !important;
                display: grid !important;
                place-content: center !important;
                border: 1.5px solid #858b91 !important;
                border-radius: 9999px !important;
                background: rgba(255, 255, 255, .92) !important;
                color: transparent !important;
                font-size: 13px !important;
                font-weight: 700 !important;
                pointer-events: none !important;
                z-index: 2 !important;
            }
            #${OVERLAY_ID} .x-gallery-card[data-selected="true"] .x-gallery-check {
                border-color: #32729b !important;
                background: #32729b !important;
                color: #fff !important;
            }
            #${OVERLAY_ID} .x-gallery-meta {
                position: absolute !important;
                inset-block-end: 6px !important;
                inset-inline-start: 6px !important;
                padding: 1px 6px !important;
                border-radius: 3px !important;
                background: rgba(25, 30, 35, .72) !important;
                color: #fff !important;
                font-size: 11px !important;
                font-variant-numeric: tabular-nums !important;
                pointer-events: none !important;
                opacity: 0 !important;
                transition: opacity .12s ease !important;
                z-index: 2 !important;
            }
            #${OVERLAY_ID} .x-gallery-card:is(:hover, :focus-within) .x-gallery-meta {
                opacity: 1 !important;
            }
            #${OVERLAY_ID} .x-gallery-source {
                position: absolute !important;
                inset-block-end: 6px !important;
                inset-inline-end: 6px !important;
                padding: 2px 7px !important;
                border: 1px solid rgba(255, 255, 255, .35) !important;
                border-radius: 4px !important;
                background: rgba(25, 30, 35, .72) !important;
                color: #fff !important;
                font: 500 11px/1.3 system-ui, sans-serif !important;
                text-decoration: none !important;
                z-index: 3 !important;
            }
            #${OVERLAY_ID} .x-gallery-source:hover {
                background: rgba(25, 30, 35, .9) !important;
                text-decoration: underline !important;
            }
            #${OVERLAY_ID} .x-gallery-footer {
                display: flex !important;
                flex-direction: column !important;
                align-items: center !important;
                gap: 10px !important;
                padding: 20px 12px 28px !important;
                color: #535b62 !important;
                font-size: 13px !important;
                text-align: center !important;
            }
            #${OVERLAY_ID} .x-gallery-sentinel {
                inline-size: 100% !important;
                block-size: 1px !important;
            }
            #${PROFILE_BUTTON_ID} {
                display: inline-flex !important;
                align-items: center !important;
                flex: 0 0 auto !important;
                margin: 0 4px !important;
                padding: 0 !important;
            }
            #${PROFILE_BUTTON_ID} > button {
                appearance: none !important;
                display: inline-flex !important;
                align-items: center !important;
                justify-content: center !important;
                gap: 5px !important;
                min-inline-size: 34px !important;
                block-size: 34px !important;
                padding: 0 10px !important;
                border: 1px solid color-mix(in srgb, currentColor 24%, transparent) !important;
                border-radius: 9999px !important;
                background: transparent !important;
                color: var(--x-carousel-profile-btn-color, rgb(15, 20, 25)) !important;
                font: 600 13px/1 system-ui, sans-serif !important;
                white-space: nowrap !important;
                cursor: pointer !important;
                transition: background-color .15s ease !important;
            }
            #${PROFILE_BUTTON_ID} > button:hover {
                background: color-mix(in srgb, currentColor 10%, transparent) !important;
            }
            #${PROFILE_BUTTON_ID} > button:focus-visible {
                outline: 3px solid #005fcc !important;
                outline-offset: 2px !important;
            }
            #${PROFILE_BUTTON_ID} svg {
                inline-size: 18px !important;
                block-size: 18px !important;
                fill: currentColor !important;
                flex: 0 0 auto !important;
                pointer-events: none !important;
            }
            @media (width < 520px) {
                #${PROFILE_BUTTON_ID} > button {
                    padding: 0 !important;
                    inline-size: 34px !important;
                }
                #${PROFILE_BUTTON_ID} .x-profile-btn-label {
                    display: none !important;
                }
            }
            #${OVERLAY_ID} .x-lightbox {
                position: fixed !important;
                inset: 0 !important;
                z-index: 20 !important;
                display: flex !important;
                flex-direction: column !important;
                background: rgba(15, 20, 25, .94) !important;
                color: #fff !important;
                overflow: hidden !important;
                box-sizing: border-box !important;
            }
            #${OVERLAY_ID} .x-lightbox-bar {
                position: relative !important;
                z-index: 2 !important;
                flex: 0 0 auto !important;
                display: flex !important;
                align-items: center !important;
                justify-content: space-between !important;
                flex-wrap: wrap !important;
                gap: 12px !important;
                padding: 10px 16px !important;
                border-block-end: 1px solid rgba(255, 255, 255, .12) !important;
                background: rgba(15, 20, 25, .92) !important;
                color: #fff !important;
                box-sizing: border-box !important;
            }
            #${OVERLAY_ID} .x-lightbox-caption {
                flex: 1 1 220px !important;
                min-inline-size: 0 !important;
                font-size: 13px !important;
                line-height: 1.4 !important;
                font-variant-numeric: tabular-nums !important;
                overflow-wrap: anywhere !important;
            }
            #${OVERLAY_ID} .x-lightbox-actions {
                display: flex !important;
                align-items: center !important;
                flex-wrap: wrap !important;
                gap: 8px !important;
            }
            #${OVERLAY_ID} .x-lightbox-btn {
                display: inline-flex !important;
                align-items: center !important;
                justify-content: center !important;
                min-block-size: 32px !important;
                padding: 4px 12px !important;
                border: 1px solid rgba(255, 255, 255, .36) !important;
                border-radius: 9999px !important;
                background: rgba(255, 255, 255, .1) !important;
                color: #fff !important;
                font: 500 13px/1.4 system-ui, sans-serif !important;
                text-decoration: none !important;
                white-space: nowrap !important;
                cursor: pointer !important;
                box-sizing: border-box !important;
            }
            #${OVERLAY_ID} .x-lightbox-btn:hover {
                background: rgba(255, 255, 255, .2) !important;
            }
            #${OVERLAY_ID} .x-lightbox-btn[aria-pressed="true"] {
                border-color: #5b9bc5 !important;
                background: #32729b !important;
                color: #fff !important;
            }
            #${OVERLAY_ID} .x-lightbox-btn:disabled {
                opacity: .45 !important;
                cursor: default !important;
            }
            #${OVERLAY_ID} .x-lightbox-body {
                position: relative !important;
                flex: 1 1 auto !important;
                min-block-size: 0 !important;
                display: grid !important;
                grid-template-rows: minmax(0, 1fr) !important;
                grid-template-columns: minmax(0, 1fr) !important;
                place-items: center !important;
                overflow: auto !important;
                padding: 16px 56px !important;
                box-sizing: border-box !important;
            }
            #${OVERLAY_ID} .x-lightbox-body[data-zoomed="true"] {
                grid-template-rows: auto !important;
                grid-template-columns: auto !important;
                place-items: safe center !important;
                padding: 16px !important;
            }
            #${OVERLAY_ID} .x-lightbox-img {
                display: block !important;
                min-inline-size: 0 !important;
                min-block-size: 0 !important;
                max-inline-size: 100% !important;
                max-block-size: 100% !important;
                inline-size: auto !important;
                block-size: auto !important;
                object-fit: contain !important;
                cursor: zoom-in !important;
                user-select: none !important;
                -webkit-user-drag: none !important;
                box-shadow: 0 8px 32px rgba(0, 0, 0, .45) !important;
                background: #161b22 !important;
            }
            #${OVERLAY_ID} .x-lightbox-body[data-zoomed="true"] .x-lightbox-img {
                max-inline-size: none !important;
                max-block-size: none !important;
                cursor: zoom-out !important;
            }
            #${OVERLAY_ID} .x-lightbox-nav {
                position: fixed !important;
                inset-block-start: 50% !important;
                transform: translateY(-50%) !important;
                z-index: 21 !important;
                display: grid !important;
                place-content: center !important;
                inline-size: 40px !important;
                block-size: 56px !important;
                padding: 0 !important;
                border: 1px solid rgba(255, 255, 255, .28) !important;
                border-radius: 8px !important;
                background: rgba(15, 20, 25, .62) !important;
                color: #fff !important;
                font: 400 26px/1 system-ui, sans-serif !important;
                cursor: pointer !important;
            }
            #${OVERLAY_ID} .x-lightbox-nav:hover:not(:disabled) {
                background: rgba(15, 20, 25, .86) !important;
            }
            #${OVERLAY_ID} .x-lightbox-nav:disabled {
                opacity: .3 !important;
                cursor: default !important;
            }
            #${OVERLAY_ID} .x-lightbox-prev {
                inset-inline-start: 10px !important;
            }
            #${OVERLAY_ID} .x-lightbox-next {
                inset-inline-end: 10px !important;
            }
            @media (width < 720px) {
                #${OVERLAY_ID} .x-gallery-grid {
                    grid-template-columns: repeat(auto-fill, minmax(145px, 1fr)) !important;
                    gap: 8px !important;
                }
                #${OVERLAY_ID} .x-lightbox-body {
                    padding: 12px 42px !important;
                }
                #${OVERLAY_ID} .x-lightbox-nav {
                    inline-size: 32px !important;
                    block-size: 44px !important;
                    font-size: 22px !important;
                }
                #${OVERLAY_ID} .x-lightbox-prev {
                    inset-inline-start: 6px !important;
                }
                #${OVERLAY_ID} .x-lightbox-next {
                    inset-inline-end: 6px !important;
                }
            }
            #${OVERLAY_ID} [hidden] { display: none !important; }
            @media (forced-colors: active) {
                #${OVERLAY_ID} .x-selection-check { border-color: ButtonText; background: Canvas; }
                #${OVERLAY_ID} .x-selection-check:checked { border: 2px solid Highlight; }
                #${OVERLAY_ID} .x-preview-item[aria-pressed="true"]::after { border-color: Highlight; box-shadow: none; }
                #${OVERLAY_ID} .x-lightbox-btn,
                #${OVERLAY_ID} .x-lightbox-nav {
                    border-color: ButtonText !important;
                    background: ButtonFace !important;
                    color: ButtonText !important;
                }
                #${OVERLAY_ID} .x-lightbox-btn[aria-pressed="true"] {
                    border: 2px solid Highlight !important;
                }
            }


            #__x_media_status_v6__ {
                position: fixed; z-index: 2147483647; inset-inline-start: 50%; inset-block-end: 24px;
                transform: translateX(-50%); max-inline-size: calc(100% - 32px); padding: 10px 16px;
                background: #fff; color: #30373d; border: 1px solid #858b91; border-radius: 5px;
                font: 13px/1.5 system-ui, sans-serif; overflow-wrap: anywhere; pointer-events: none;
            }
            #__x_media_status_v6__ progress { display: block; inline-size: 100%; margin-block-start: 8px; accent-color: #434b52; }
            #__x_media_status_v6__ progress[hidden] { display: none; }
        `;
        document.head.appendChild(style);
    }

    // ==========================================================
    // 获取帖子中的 X 图片原图链接
    // ==========================================================
    function normalizeImageUrl(src) {
        try {
            const url = new URL(src);
            if (url.protocol !== 'https:' || url.hostname !== 'pbs.twimg.com' || !url.pathname.startsWith('/media/')) return '';
            const ext = url.pathname.match(/\.(jpe?g|png|webp|avif)$/i);
            if (ext) {
                url.pathname = url.pathname.slice(0, -ext[0].length);
                if (!url.searchParams.has('format')) url.searchParams.set('format', ext[1].toLowerCase());
            }
            url.searchParams.set('name', 'orig');
            return url.toString();
        } catch { return ''; }
    }

    function toPreviewImageUrl(origUrl, size = 'small') {
        try {
            const url = new URL(origUrl);
            if (url.protocol !== 'https:' || url.hostname !== 'pbs.twimg.com' || !url.pathname.startsWith('/media/')) return origUrl;
            url.searchParams.set('name', size);
            return url.toString();
        } catch { return origUrl; }
    }

    function parseProfileMediaRoute(urlLike) {
        try {
            const url = urlLike instanceof URL ? urlLike : new URL(String(urlLike || ''));
            if (url.protocol !== 'https:' || (url.hostname !== 'x.com' && url.hostname !== 'twitter.com')) return null;
            const match = url.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/media\/?$/i);
            if (!match) return null;
            const handle = match[1];
            if (RESERVED_PROFILE_PATHS.has(handle.toLowerCase())) return null;
            const rawFilter = (url.searchParams.get('filter') || '').trim().toLowerCase();
            if (!PHOTO_MEDIA_FILTERS.has(rawFilter)) return null;
            const filter = rawFilter === 'photo' || rawFilter === 'photos' || rawFilter === 'image' || rawFilter === 'images' ? 'photo' : 'all';
            return { handle, filter, key: `${handle.toLowerCase()}|${filter}` };
        } catch { return null; }
    }

    function parseUserMediaRequestUrl(urlLike) {
        try {
            const url = urlLike instanceof URL ? urlLike : new URL(String(urlLike || ''), 'https://x.com');
            if (url.protocol !== 'https:' || (url.hostname !== 'x.com' && url.hostname !== 'twitter.com')) return null;
            if (!/^\/i\/api\/graphql\/[^/]+\/UserMedia[A-Za-z0-9_]*$/.test(url.pathname)) return null;
            const rawVars = url.searchParams.get('variables');
            const variables = rawVars ? JSON.parse(rawVars) : {};
            const userId = variables?.userId != null ? String(variables.userId) : '';
            const cursor = typeof variables?.cursor === 'string' ? variables.cursor : '';
            return { userId, cursor, hasCursor: Boolean(cursor) };
        } catch { return null; }
    }

    function unwrapTweetObject(input) {
        let tweet = input;
        for (let i = 0; tweet?.tweet && i < 4; i++) tweet = tweet.tweet;
        if (!tweet || typeof tweet !== 'object' || tweet.__typename === 'TweetTombstone') return null;
        return tweet;
    }

    function readUserScreenName(userInput) {
        const user = userInput?.user || userInput;
        if (!user || typeof user !== 'object') return '';
        return String(user.core?.screen_name || user.legacy?.screen_name || '');
    }

    function extractPhotosFromTweetData(rawTweet, expectedPostId = '') {
        const tweet = unwrapTweetObject(rawTweet);
        if (!tweet) return [];
        const postId = String(tweet.rest_id || tweet.id_str || tweet.legacy?.id_str || '');
        if (expectedPostId && postId !== expectedPostId) return [];
        const userResult = tweet.core?.user_results?.result;
        const userObj = userResult?.user || userResult;
        const authorId = String(userObj?.rest_id || tweet.legacy?.user_id_str || '');
        const userId = readUserScreenName(userObj);
        let media = tweet.extended_entities?.media || tweet.legacy?.extended_entities?.media;
        if (!media?.length) {
            const bindings = tweet.card?.legacy?.binding_values || tweet.card?.binding_values;
            const json = Array.isArray(bindings) ? bindings.find(item => item.key === 'unified_card')?.value?.string_value : null;
            if (json) {
                try { media = Object.values(JSON.parse(json).media_entities || {}); } catch { media = []; }
            }
        }
        const photos = [];
        const seen = new Set();
        let photoIndex = 0;
        for (const item of media || []) {
            if (item?.type !== 'photo') continue;
            const url = normalizeImageUrl(item.media_url_https || item.media_url);
            if (!url || seen.has(url)) continue;
            seen.add(url);
            photoIndex++;
            const width = Number(item.original_info?.width);
            const height = Number(item.original_info?.height);
            photos.push({
                url,
                previewUrl: toPreviewImageUrl(url),
                postId,
                userId,
                authorId,
                photoIndex,
                width: Number.isFinite(width) && width > 0 ? Math.round(width) : 0,
                height: Number.isFinite(height) && height > 0 ? Math.round(height) : 0
            });
        }
        return photos;
    }

    function extractUserMediaPage(data, requestUserId = '') {
        const userRaw = data?.data?.user?.result;
        const user = userRaw?.user || userRaw;
        const instructions = user?.timeline?.timeline?.instructions || user?.timeline_v2?.timeline?.instructions || [];
        const photos = [];
        const seen = new Set();
        let tweetCount = 0;
        let bottomCursor = '';
        let ownerHandle = readUserScreenName(user);

        function inspectTweet(rawTweet) {
            const tweet = unwrapTweetObject(rawTweet);
            if (!tweet) return;
            tweetCount++;
            if (!ownerHandle && requestUserId) {
                const authorRaw = tweet.core?.user_results?.result;
                const author = authorRaw?.user || authorRaw;
                const authorId = String(author?.rest_id || tweet.legacy?.user_id_str || '');
                if (authorId === requestUserId) ownerHandle = readUserScreenName(author);
            }
            for (const photo of extractPhotosFromTweetData(tweet)) {
                if (seen.has(photo.url)) continue;
                seen.add(photo.url);
                photos.push(photo);
            }
        }

        function inspectEntry(entry, cursorOnly = false) {
            const content = entry?.content;
            if (!content || typeof content !== 'object') return;
            if (content.cursorType === 'Bottom' && typeof content.value === 'string') {
                bottomCursor = content.value;
            }
            if (cursorOnly) return;
            if (Array.isArray(content.items)) {
                for (const moduleItem of content.items) {
                    inspectTweet(moduleItem?.item?.itemContent?.tweet_results?.result);
                }
            } else if (content.itemContent?.tweet_results?.result) {
                inspectTweet(content.itemContent.tweet_results.result);
            }
        }

        for (const instruction of instructions) {
            if (!instruction || typeof instruction !== 'object') continue;
            if (instruction.type === 'TimelinePinEntry') {
                inspectEntry(instruction.entry);
            } else if (instruction.type === 'TimelineAddEntries' && Array.isArray(instruction.entries)) {
                for (const entry of instruction.entries) inspectEntry(entry);
            } else if (instruction.type === 'TimelineAddToModule' && Array.isArray(instruction.moduleItems)) {
                for (const moduleItem of instruction.moduleItems) {
                    inspectTweet(moduleItem?.item?.itemContent?.tweet_results?.result);
                }
            } else if (instruction.type === 'TimelineReplaceEntry') {
                inspectEntry(instruction.entry, true);
            }
        }
        return { photos, tweetCount, bottomCursor, ownerHandle };
    }

    function createProfileMediaStore(maxBuckets = 5) {
        const buckets = new Map();

        function getBucket(route) {
            if (!route?.key) return null;
            let bucket = buckets.get(route.key);
            if (!bucket) {
                bucket = {
                    key: route.key,
                    handle: route.handle,
                    filter: route.filter,
                    userId: '',
                    items: [],
                    indexByUrl: new Map(),
                    lastCursor: '',
                    hasApiData: false,
                    reachedEnd: false,
                    inFlight: 0,
                    listeners: new Set()
                };
                buckets.set(route.key, bucket);
                while (buckets.size > maxBuckets) {
                    const oldestKey = buckets.keys().next().value;
                    if (oldestKey === route.key) break;
                    buckets.delete(oldestKey);
                }
            } else {
                bucket.handle = route.handle;
                buckets.delete(route.key);
                buckets.set(route.key, bucket);
            }
            return bucket;
        }

        function rebuildIndex(bucket, fromIndex = 0) {
            for (let i = fromIndex; i < bucket.items.length; i++) {
                bucket.indexByUrl.set(bucket.items[i].url, i);
            }
        }

        function notify(bucket) {
            for (const listener of [...bucket.listeners]) {
                try { listener(bucket); } catch { /* Keep remaining subscribers isolated. */ }
            }
        }

        function mergeItems(route, incoming) {
            const bucket = getBucket(route);
            if (!bucket || !incoming?.length) return 0;
            let added = 0;
            let updated = false;
            for (const raw of incoming) {
                const url = normalizeImageUrl(raw?.url);
                if (!url) continue;
                const existingIndex = bucket.indexByUrl.get(url);
                if (existingIndex !== undefined) {
                    const current = bucket.items[existingIndex];
                    if ((!current.width && raw.width > 0) || (!current.height && raw.height > 0)) {
                        current.width = raw.width;
                        current.height = raw.height;
                        updated = true;
                    }
                    if (!current.postId && raw.postId) { current.postId = raw.postId; updated = true; }
                    if (!current.userId && raw.userId) { current.userId = raw.userId; updated = true; }
                    if (raw.photoIndex > 0 && current.photoIndex !== raw.photoIndex) { current.photoIndex = raw.photoIndex; updated = true; }
                    continue;
                }
                const entry = {
                    url,
                    previewUrl: raw.previewUrl || toPreviewImageUrl(url),
                    postId: String(raw.postId || ''),
                    userId: String(raw.userId || bucket.handle || ''),
                    photoIndex: Number.isInteger(raw.photoIndex) && raw.photoIndex > 0 ? raw.photoIndex : 0,
                    width: Number.isFinite(raw.width) && raw.width > 0 ? Math.round(raw.width) : 0,
                    height: Number.isFinite(raw.height) && raw.height > 0 ? Math.round(raw.height) : 0
                };
                // Keep photos belonging to an already-seen multi-photo post grouped together.
                let insertAt = bucket.items.length;
                if (entry.postId) {
                    for (let i = bucket.items.length - 1; i >= 0; i--) {
                        if (bucket.items[i].postId !== entry.postId) continue;
                        if (entry.photoIndex > 0 && bucket.items[i].photoIndex > entry.photoIndex) {
                            insertAt = i;
                        } else {
                            insertAt = i + 1;
                            break;
                        }
                    }
                }
                if (insertAt === bucket.items.length) {
                    bucket.indexByUrl.set(url, bucket.items.length);
                    bucket.items.push(entry);
                } else {
                    bucket.items.splice(insertAt, 0, entry);
                    rebuildIndex(bucket, insertAt);
                }
                added++;
            }
            if (added || updated) notify(bucket);
            return added;
        }

        function beginRequest(route) {
            const bucket = getBucket(route);
            if (!bucket) return;
            bucket.inFlight++;
            notify(bucket);
        }

        function endRequest(route) {
            const bucket = route?.key ? buckets.get(route.key) : null;
            if (!bucket || bucket.inFlight <= 0) return;
            bucket.inFlight--;
            notify(bucket);
        }

        function ingestGraphQL(route, reqMeta, data, expectedUserId = '') {
            if (!route?.key || !reqMeta || !data) return 0;
            const page = extractUserMediaPage(data, reqMeta.userId);
            if (page.ownerHandle && page.ownerHandle.toLowerCase() !== route.handle.toLowerCase()) return 0;
            const bucket = getBucket(route);
            if (reqMeta.userId) {
                if (bucket.userId && bucket.userId !== reqMeta.userId) return 0;
                if (!bucket.userId && expectedUserId && expectedUserId !== reqMeta.userId) return 0;
                bucket.userId = reqMeta.userId;
            }
            const added = mergeItems(route, page.photos);
            bucket.hasApiData = true;
            if (!page.bottomCursor || page.tweetCount === 0 || (reqMeta.hasCursor && page.bottomCursor === reqMeta.cursor)) {
                bucket.reachedEnd = true;
            } else {
                bucket.lastCursor = page.bottomCursor;
                bucket.reachedEnd = false;
            }
            notify(bucket);
            return added;
        }

        function subscribe(route, listener) {
            const bucket = getBucket(route);
            if (!bucket) return () => {};
            bucket.listeners.add(listener);
            return () => bucket.listeners.delete(listener);
        }

        return { getBucket, mergeItems, beginRequest, endRequest, ingestGraphQL, subscribe };
    }

    const profileMediaStore = createProfileMediaStore();

    function readFiberPhotos(element, postId) {
        if (!element || !postId) return [];
        try {
            let node = element;
            if (typeof unsafeWindow !== 'undefined' && unsafeWindow?.document) {
                const href = element.getAttribute?.('href') || '';
                node = (href && unsafeWindow.document.querySelector(`a[href="${href.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`)) || element;
            }
            const key = Object.keys(node).find(name => name.startsWith('__reactFiber$'));
            let fiber = key && node[key];
            for (let depth = 0; fiber && depth < 32; depth++, fiber = fiber.return) {
                const props = fiber.memoizedProps;
                const candidates = [
                    props?.tweet,
                    props?.item?.itemContent?.tweet_results?.result,
                    props?.entry?.content?.itemContent?.tweet_results?.result,
                    props?.children?.props?.tweet
                ];
                for (const candidate of candidates) {
                    const photos = extractPhotosFromTweetData(candidate, postId);
                    if (photos.length) return photos;
                }
                if (props?.media?.type === 'photo') {
                    const linkHref = String(props?.link?.href || element.getAttribute?.('href') || '');
                    const match = linkHref.match(/\/([A-Za-z0-9_]{1,15})\/status\/(\d{1,21})\/photo\/(\d+)/i);
                    if (!match || match[2] === postId) {
                        const url = normalizeImageUrl(props.media.media_url_https || props.media.media_url);
                        if (url) {
                            const width = Number(props.media.original_info?.width);
                            const height = Number(props.media.original_info?.height);
                            return [{
                                url,
                                previewUrl: toPreviewImageUrl(url),
                                postId,
                                userId: match?.[1] || '',
                                photoIndex: match ? Number.parseInt(match[3], 10) || 1 : 1,
                                width: Number.isFinite(width) && width > 0 ? Math.round(width) : 0,
                                height: Number.isFinite(height) && height > 0 ? Math.round(height) : 0
                            }];
                        }
                    }
                }
            }
        } catch { /* Sandboxed hosts can deny page React properties. */ }
        return [];
    }

    function readProfileUserIdFromDom(handle) {
        if (!handle) return '';
        const target = handle.toLowerCase();
        try {
            const doc = (typeof unsafeWindow !== 'undefined' && unsafeWindow?.document) || document;
            const primary = doc.querySelector?.('#react-root [data-testid="primaryColumn"]') || doc.querySelector?.('main');
            if (!primary) return '';
            const seeds = [
                primary.querySelector('[data-testid="UserName"]'),
                primary.querySelector('a[href*="/status/"][href*="/photo/"]'),
                primary.querySelector('a[href$="/header_photo"], a[href$="/photo"]')
            ].filter(Boolean);
            for (const node of seeds) {
                const key = Object.keys(node).find(name => name.startsWith('__reactFiber$'));
                let fiber = key && node[key];
                for (let depth = 0; fiber && depth < 32; depth++, fiber = fiber.return) {
                    const props = fiber.memoizedProps;
                    const users = [
                        props?.user,
                        props?.userResult?.result,
                        props?.tweet?.core?.user_results?.result,
                        props?.item?.itemContent?.tweet_results?.result?.core?.user_results?.result
                    ];
                    for (const raw of users) {
                        const user = raw?.user || raw;
                        const name = readUserScreenName(user);
                        const restId = user?.rest_id ? String(user.rest_id) : '';
                        if (restId && name.toLowerCase() === target) return restId;
                    }
                }
            }
        } catch { /* Ignore sandboxed fiber errors. */ }
        return '';
    }

    function collectProfileDomPhotos(root, handle = '', fiberReader = readFiberPhotos) {
        if (!root?.querySelectorAll) return [];
        const links = root.querySelectorAll('a[href*="/status/"][href*="/photo/"]');
        const results = [];
        const seenUrls = new Set();
        const resolvedPosts = new Set();
        for (const link of links) {
            if (link.closest?.('[data-testid="card.wrapper"], [data-testid="videoPlayer"]')) continue;
            const href = link.getAttribute?.('href') || link.href || '';
            const match = href.match(/\/([A-Za-z0-9_]{1,15})\/status\/(\d{1,21})\/photo\/(\d+)/i);
            if (!match) continue;
            const [, postHandle, postId, indexText] = match;
            const roleLink = link.closest?.('div[role="link"][tabindex="0"]');
            if (roleLink) {
                const roleHref = roleLink.getAttribute?.('data-href') || roleLink.dataset?.href || '';
                if (roleLink.closest?.('article') || !roleHref.includes(`/status/${postId}`)) continue;
            }
            if (!resolvedPosts.has(postId)) {
                const fiberPhotos = fiberReader ? fiberReader(link, postId) : [];
                if (fiberPhotos.length) {
                    if (fiberPhotos.length > 1) resolvedPosts.add(postId);
                    for (const photo of fiberPhotos) {
                        if (seenUrls.has(photo.url)) continue;
                        seenUrls.add(photo.url);
                        results.push({ ...photo, userId: photo.userId || postHandle || handle });
                    }
                    continue;
                }
            } else {
                continue;
            }
            const img = link.querySelector?.('img[src*="pbs.twimg.com/media/"]');
            const url = normalizeImageUrl(img?.currentSrc || img?.src || '');
            if (!url || seenUrls.has(url)) continue;
            seenUrls.add(url);
            results.push({
                url,
                previewUrl: toPreviewImageUrl(url),
                postId,
                userId: postHandle || handle,
                photoIndex: Number.parseInt(indexText, 10) || 1,
                width: 0,
                height: 0
            });
        }
        return results;
    }

    function syncProfileDom(route) {
        if (!route) return 0;
        const primary = document.querySelector?.('#react-root [data-testid="primaryColumn"]') || document.querySelector?.('main');
        if (!primary) return 0;
        const bucket = profileMediaStore.getBucket(route);
        if (bucket && !bucket.userId) {
            const domUserId = readProfileUserIdFromDom(route.handle);
            if (domUserId) bucket.userId = domUserId;
        }
        return profileMediaStore.mergeItems(route, collectProfileDomPhotos(primary, route.handle));
    }

    // Passively read X's own UserMedia responses without forging or storing auth headers.
    function installProfileMediaObserver(targetWindow) {
        const win = targetWindow || (typeof unsafeWindow !== 'undefined' ? unsafeWindow : globalThis);
        if (!win) return;
        const flag = '__xCarouselProfileMediaObserverV6__';
        try {
            if (win[flag]) return;
            Object.defineProperty(win, flag, { value: true, configurable: false });
        } catch { return; }

        const currentRoute = () => parseProfileMediaRoute(win.location?.href || globalThis.location?.href || '');

        if (typeof win.fetch === 'function') {
            try {
                const originalFetch = win.fetch;
                win.fetch = function (...args) {
                    const input = args[0];
                    const rawUrl = typeof input === 'string' ? input : input?.url || '';
                    const meta = parseUserMediaRequestUrl(rawUrl);
                    if (!meta) return originalFetch.apply(this, args);
                    const route = currentRoute();
                    if (route) profileMediaStore.beginRequest(route);
                    let settled = false;
                    const finish = () => {
                        if (settled) return;
                        settled = true;
                        if (route) profileMediaStore.endRequest(route);
                    };
                    return Promise.resolve(originalFetch.apply(this, args)).then(response => {
                        const activeRoute = route || currentRoute();
                        if (response?.ok && typeof response.clone === 'function' && activeRoute) {
                            response.clone().json()
                                .then(data => profileMediaStore.ingestGraphQL(activeRoute, meta, data, readProfileUserIdFromDom(activeRoute.handle)))
                                .catch(() => {})
                                .finally(finish);
                        } else {
                            finish();
                        }
                        return response;
                    }, error => {
                        finish();
                        throw error;
                    });
                };
            } catch { /* Ignore non-writable fetch on restricted hosts. */ }
        }

        const xhrProto = win.XMLHttpRequest?.prototype;
        if (xhrProto && typeof xhrProto.open === 'function' && typeof xhrProto.send === 'function') {
            try {
                const pendingMeta = new WeakMap();
                const originalOpen = xhrProto.open;
                const originalSend = xhrProto.send;
                xhrProto.open = function (method, url, ...rest) {
                    const meta = String(method || 'GET').toUpperCase() === 'GET' ? parseUserMediaRequestUrl(url) : null;
                    if (meta) pendingMeta.set(this, meta);
                    else pendingMeta.delete(this);
                    return originalOpen.call(this, method, url, ...rest);
                };
                xhrProto.send = function (...args) {
                    const meta = pendingMeta.get(this);
                    if (meta) {
                        pendingMeta.delete(this);
                        const route = currentRoute();
                        if (route) profileMediaStore.beginRequest(route);
                        this.addEventListener('loadend', () => {
                            try {
                                const activeRoute = route || currentRoute();
                                if (activeRoute && this.status >= 200 && this.status < 300) {
                                    const data = this.responseType === 'json'
                                        ? this.response
                                        : (this.responseType === '' || this.responseType === 'text') && this.responseText
                                            ? JSON.parse(this.responseText)
                                            : null;
                                    if (data) profileMediaStore.ingestGraphQL(activeRoute, meta, data, readProfileUserIdFromDom(activeRoute.handle));
                                }
                            } catch { /* Ignore malformed responses. */ }
                            finally {
                                if (route) profileMediaStore.endRequest(route);
                            }
                        }, { once: true });
                    }
                    return originalSend.apply(this, args);
                };
            } catch { /* Ignore non-writable XHR prototype on restricted hosts. */ }
        }
    }

    function findOwnerTweet(element) {
        const legacy = element?.closest?.('article[data-testid="tweet"]');
        if (legacy) return legacy;
        let node = element?.closest?.('article') || null;
        while (node?.parentElement?.closest) {
            const parent = node.parentElement.closest('article');
            if (!parent) break;
            node = parent;
        }
        return node;
    }

    function isPostMedia(element, tweet) {
        return findOwnerTweet(element) === tweet &&
            !element.closest('div[role="link"][tabindex="0"], [data-testid="card.wrapper"]');
    }

    function getImages(tweet) {
        if (!tweet) return [];
        const imgs = tweet.querySelectorAll('[data-testid="tweetPhoto"] img, img[src*="pbs.twimg.com/media/"]');
        const urls = [];
        for (const img of imgs) {
            if (!isPostMedia(img, tweet) || img.closest('[data-testid="videoPlayer"], [data-testid="previewInterstitial"]')) continue;
            const url = normalizeImageUrl(img.currentSrc || img.src || '');
            if (url) urls.push(url);
        }
        return [...new Set(urls)];
    }

    function getPostIdentity(tweet) {
        if (!tweet) return { userId: 'x', postId: 'media' };
        const links = [...tweet.querySelectorAll('a[href*="/status/"]')].filter(link => isPostMedia(link, tweet));
        const link = links.find(item => item.querySelector('time')) || links[0];
        const match = link?.href.match(/^https:\/\/(?:x|twitter)\.com\/([^/]+)\/status\/(\d+)/);
        if (match) return { userId: match[1], postId: match[2] };
        const main = tweet.closest?.('main');
        if (main && main.querySelector?.('article') === tweet && typeof location !== 'undefined') {
            const urlMatch = location.href?.match(/^https:\/\/(?:x|twitter)\.com\/([^/]+)\/status\/(\d+)/);
            if (urlMatch) return { userId: urlMatch[1], postId: urlMatch[2] };
        }
        return { userId: 'x', postId: 'media' };
    }

    function safeMediaUrl(src, type) {
        try {
            const url = new URL(src);
            if (url.protocol !== 'https:') return '';
            if (type === 'photo') return normalizeImageUrl(url.href);
            return url.hostname === 'video.twimg.com' && /\.mp4$/i.test(url.pathname) ? url.href : '';
        } catch { return ''; }
    }

    // Media extraction and highest-bitrate selection adapted from Azuki's MIT-licensed
    // One-Click X/Twitter Media Downloader 1.5.2. See THIRD_PARTY_NOTICES.md.
    function mediaFromTweetData(input, postId) {
        let tweet = input;
        for (let i = 0; tweet?.tweet && i < 4; i++) tweet = tweet.tweet;
        const id = String(tweet?.rest_id || tweet?.id_str || tweet?.legacy?.id_str || '');
        if (id !== postId) return [];
        let media = tweet.extended_entities?.media || tweet.legacy?.extended_entities?.media;
        if (!media?.length) {
            const bindings = tweet.card?.legacy?.binding_values || tweet.card?.binding_values;
            const json = Array.isArray(bindings) ? bindings.find(item => item.key === 'unified_card')?.value?.string_value : null;
            if (json) {
                try { media = Object.values(JSON.parse(json).media_entities || {}); } catch { /* Try DOM fallback. */ }
            }
        }
        const result = [];
        for (const item of media || []) {
            if (item.type === 'photo') {
                const url = normalizeImageUrl(item.media_url_https || item.media_url);
                if (!url) throw new Error('图片地址无效，请刷新 X 页面后重试');
                result.push({ type: 'photo', url });
            } else if (item.type === 'video' || item.type === 'animated_gif') {
                const variants = (item.video_info?.variants || []).filter(v => v.content_type === 'video/mp4' && safeMediaUrl(v.url, item.type));
                variants.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
                if (!variants[0]) throw new Error('视频未提供可下载的 MP4，请稍后重试');
                result.push({ type: item.type, url: variants[0].url });
            }
        }
        return result.filter((item, i) => result.findIndex(other => other.url === item.url) === i);
    }

    function readTweetMedia(tweet, postId) {
        let node = tweet;
        // Use the page document when a userscript host isolates DOM expando properties.
        if (typeof unsafeWindow !== 'undefined') {
            node = [...unsafeWindow.document.querySelectorAll(TWEET_SELECTOR)]
                .find(article => getPostIdentity(article).postId === postId) || tweet;
        }
        const key = Object.keys(node).find(name => name.startsWith('__reactFiber$'));
        let fiber = key && node[key];
        for (let depth = 0; fiber && depth < 32; depth++, fiber = fiber.return) {
            const props = fiber.memoizedProps;
            const media = mediaFromTweetData(props?.tweet, postId);
            if (media.length) return media;
        }
        return [];
    }

    function collectDomMedia(tweet) {
        const result = getImages(tweet).map(url => ({ type: 'photo', url }));
        for (const element of tweet.querySelectorAll('video, [data-testid="videoPlayer"] img, [data-testid="previewInterstitial"] img')) {
            if (!isPostMedia(element, tweet)) continue;
            const src = element.currentSrc || element.src || '';
            const direct = safeMediaUrl(src, 'video');
            if (direct) result.push({ type: src.includes('/tweet_video/') ? 'animated_gif' : 'video', url: direct });
            else {
                const poster = element.poster || src;
                const gif = poster.match(/^https:\/\/pbs\.twimg\.com\/tweet_video_thumb\/([\w-]+)(?:\.[\w]+)?(?:\?|$)/);
                if (gif) result.push({ type: 'animated_gif', url: 'https://video.twimg.com/tweet_video/' + gif[1] + '.mp4' });
            }
        }
        return result.filter((item, i) => result.findIndex(other => other.url === item.url) === i);
    }

    function hasPostVideo(tweet) {
        return [...tweet.querySelectorAll('[data-testid="videoPlayer"], [data-testid="previewInterstitial"], video')]
            .some(element => isPostMedia(element, tweet));
    }

    async function getPostMedia(tweet, identity) {
        let media = [];
        try { media = readTweetMedia(tweet, identity.postId); } catch { /* Sandboxed hosts can deny page React properties. */ }
        const video = hasPostVideo(tweet);
        if (!video && media.length) return media;
        if (video && media.some(item => item.type !== 'photo')) return media;
        if (video && /^\d+$/.test(identity.postId)) {
            try {
                const data = await fetchTweetMedia(identity.postId);
                media = mediaFromTweetData(data?.data?.tweetResult?.result, identity.postId);
                if (media.some(item => item.type !== 'photo')) return media;
            } catch { /* Direct MP4 and GIF URLs remain usable without the API. */ }
        }
        const domMedia = collectDomMedia(tweet);
        if (video && !domMedia.some(item => item.type !== 'photo')) {
            throw new Error('无法读取视频地址，请刷新 X 页面后重试');
        }
        return domMedia.length ? domMedia : media;
    }

    function mediaFilename(identity, media, index, blob) {
        const basename = (identity.userId + '-' + identity.postId).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 160);
        const type = media.type === 'photo' ? 'image' : media.type === 'animated_gif' ? 'gif' : 'video';
        let ext = 'mp4';
        if (media.type === 'photo') {
            const mime = (blob.type || '').split(';')[0];
            const mimeExt = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif', 'image/gif': 'gif' };
            const url = new URL(media.url);
            ext = mimeExt[mime] || url.searchParams.get('format') || url.pathname.match(/\.([a-z0-9]+)$/i)?.[1] || 'jpg';
            if (!/^(?:jpe?g|png|webp|avif|gif)$/i.test(ext)) ext = 'jpg';
        }
        return basename + '-' + type + '-' + String(index + 1).padStart(2, '0') + '.' + ext;
    }

    const CRC32_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
        for (let i = 0; i < 8; i++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
        return value >>> 0;
    });

    // ZIP STORE keeps already-compressed media bytes intact and avoids a runtime library.
    async function buildMediaZip(files, onProgress) {
        if (!files.length || files.length >= 65535) throw new Error('媒体数量不支持打包，请减少选择');
        const parts = [], central = [];
        let offset = 0, centralSize = 0;
        for (let i = 0; i < files.length; i++) {
            const { name, blob } = files[i];
            if (blob.size >= 0xffffffff) throw new Error('单个文件超过 ZIP 大小限制');
            const encodedName = new TextEncoder().encode(name);
            if (encodedName.length > 65535 || /[\\/]/.test(name)) throw new Error('文件名不支持打包');
            let crc = 0xffffffff;
            for (let position = 0; position < blob.size; position += 1048576) {
                const bytes = new Uint8Array(await blob.slice(position, position + 1048576).arrayBuffer());
                for (let k = 0; k < bytes.length; k++) crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ bytes[k]) & 255];
                await yieldToMain();
            }
            crc = (crc ^ 0xffffffff) >>> 0;
            const local = new Uint8Array(30 + encodedName.length), view = new DataView(local.buffer);
            view.setUint32(0, 0x04034b50, true); view.setUint16(4, 20, true); view.setUint16(6, 0x0800, true);
            view.setUint16(12, 33, true); view.setUint32(14, crc, true);
            view.setUint32(18, blob.size, true); view.setUint32(22, blob.size, true); view.setUint16(26, encodedName.length, true);
            local.set(encodedName, 30);
            const directory = new Uint8Array(46 + encodedName.length), entry = new DataView(directory.buffer);
            entry.setUint32(0, 0x02014b50, true); entry.setUint16(4, 20, true); entry.setUint16(6, 20, true);
            entry.setUint16(8, 0x0800, true); entry.setUint16(14, 33, true); entry.setUint32(16, crc, true);
            entry.setUint32(20, blob.size, true); entry.setUint32(24, blob.size, true); entry.setUint16(28, encodedName.length, true);
            entry.setUint32(42, offset, true); directory.set(encodedName, 46);
            parts.push(local, blob); central.push(directory);
            offset += local.byteLength + blob.size; centralSize += directory.byteLength;
            if (offset + centralSize + 22 >= 0xffffffff) throw new Error('媒体总大小超过 ZIP 限制，请减少选择');
            onProgress?.(`正在打包媒体（${i + 1}/${files.length}）`, i + 1, files.length);
        }
        const end = new Uint8Array(22), footer = new DataView(end.buffer);
        footer.setUint32(0, 0x06054b50, true); footer.setUint16(8, files.length, true); footer.setUint16(10, files.length, true);
        footer.setUint32(12, centralSize, true); footer.setUint32(16, offset, true);
        return new Blob([...parts, ...central, end], { type: 'application/zip' });
    }

    function uniqueFilename(name, used) {
        if (!used.has(name)) { used.add(name); return name; }
        const dot = name.lastIndexOf('.');
        const stem = dot > 0 ? name.slice(0, dot) : name;
        const ext = dot > 0 ? name.slice(dot) : '';
        let suffix = 2;
        while (used.has(`${stem}-${suffix}${ext}`)) suffix++;
        const candidate = `${stem}-${suffix}${ext}`;
        used.add(candidate);
        return candidate;
    }

    async function prepareMediaDownload(media, identity, imageCache, onProgress) {
        if (!media.length) throw new Error('帖子中没有可下载的媒体');
        const files = [];
        const usedNames = new Set();
        for (let i = 0; i < media.length; i++) {
            const item = media[i];
            if (!safeMediaUrl(item.url, item.type)) throw new Error('媒体地址无效，请刷新 X 页面后重试');
            onProgress?.(`正在下载媒体（${i + 1}/${media.length}）`, i, media.length);
            const blob = item.type === 'photo' && imageCache ? await imageCache.get(item.url)
                : await gmRequest(item.url, { timeout: 120000, onProgress: event => {
                    const fraction = event.lengthComputable && event.total > 0 ? event.loaded / event.total : 0;
                    onProgress?.(`正在下载媒体（${i + 1}/${media.length}，${formatBytes(event.loaded)}）`, i + fraction, media.length);
                } });
            if (!blob.size || /(?:text\/|application\/json)/i.test(blob.type)) throw new Error('媒体文件无效，请重试');
            const itemIdentity = item.postId ? { userId: item.userId || identity.userId, postId: item.postId } : identity;
            const itemIndex = Number.isInteger(item.photoIndex) && item.photoIndex > 0 ? item.photoIndex - 1 : i;
            files.push({ name: uniqueFilename(mediaFilename(itemIdentity, item, itemIndex, blob), usedNames), blob });
            onProgress?.(`已读取媒体（${i + 1}/${media.length}）`, i + 1, media.length);
        }
        if (files.length === 1) return { blob: files[0].blob, filename: files[0].name, count: 1 };
        const blob = await buildMediaZip(files, onProgress);
        if (identity.archiveName) {
            const cleanArchive = identity.archiveName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 180);
            return { blob, filename: cleanArchive.endsWith('.zip') ? cleanArchive : cleanArchive + '.zip', count: files.length };
        }
        const base = mediaFilename(identity, media[0], 0, files[0].blob).replace(/-(image|gif|video)-01\.[^.]+$/, '');
        return { blob, filename: base + '-media.zip', count: files.length };
    }

    function showMediaStatus(message, done = false, completed, total) {
        let status = document.getElementById('__x_media_status_v6__');
        if (!status) {
            status = document.createElement('div'); status.id = '__x_media_status_v6__'; status.setAttribute('role', 'status');
            const text = document.createElement('span'); text.className = 'x-media-message';
            const progress = document.createElement('progress'); progress.setAttribute('aria-label', '下载媒体进度');
            status.append(text, progress); document.body.append(status);
        }
        clearTimeout(status._timer);
        status.querySelector('.x-media-message').textContent = message;
        const progress = status.querySelector('progress');
        progress.hidden = done;
        if (Number.isFinite(total) && total > 0) { progress.max = total; progress.value = completed; }
        else progress.removeAttribute('value');
        if (done) status._timer = setTimeout(() => status.remove(), 6000);
    }

    async function handlePostMediaDownload(tweet, button) {
        if (tweetJobs.has(tweet)) return;
        tweetJobs.set(tweet, true); button.disabled = true; button.setAttribute('aria-busy', 'true');
        const identity = getPostIdentity(tweet);
        const existingCache = viewerResources.get(tweet);
        const cache = existingCache || createImageCache();
        try {
            showMediaStatus('正在读取帖子媒体');
            const media = await getPostMedia(tweet, identity);
            const result = await prepareMediaDownload(media, identity, cache, (message, completed, total) => {
                button.title = message; showMediaStatus(message, false, completed, total);
            });
            downloadBlob(result.blob, result.filename);
            showMediaStatus(`已生成下载：${result.filename}（${result.count} 个媒体）`, true);
        } catch (error) {
            showMediaStatus(`下载媒体失败：${error?.message || '请重试'}`, true);
        } finally {
            if (!existingCache) cache.dispose();
            tweetJobs.delete(tweet); button.disabled = false; button.removeAttribute('aria-busy'); button.title = '下载媒体';
        }
    }

    function addMediaButton(tweet) {
        const existing = tweet.querySelector('.' + MEDIA_BUTTON_CLASS);
        const hasMedia = getImages(tweet).length || hasPostVideo(tweet);
        if (!hasMedia) { existing?.remove(); return; }
        if (existing) return;
        const caret = findMoreButton(tweet);
        const action = caret && (findActionRow(caret) || findFallbackActionRow(caret));
        const group = tweet.querySelector('[role="group"]');
        const parent = action?.row || group;
        if (!parent) return;
        const wrapper = document.createElement('div'); wrapper.className = MEDIA_BUTTON_CLASS;
        const button = document.createElement('button'); button.type = 'button'; button.title = '下载媒体'; button.setAttribute('aria-label', '下载媒体');
        button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 3h2v10l3.5-3.5 1.4 1.4L12 16.8l-5.9-5.9 1.4-1.4L11 13V3ZM5 16h2v3h10v-3h2v5H5v-5Z"/></svg>';
        button.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); void handlePostMediaDownload(tweet, button); });
        wrapper.append(button);
        if (action) parent.insertBefore(wrapper, action.more); else parent.append(wrapper);
    }

    async function handleOriginalDownload(items, button, status, cache, identity) {
        if (!items.length || status._exporting) return;
        setExportBusy(status, true);
        const ownedCache = !cache;
        const activeCache = cache || createImageCache();
        if (ownedCache) status._activeDownloadCache = activeCache;
        try {
            const media = items.map(item => typeof item === 'string' ? { type: 'photo', url: item } : { type: 'photo', ...item });
            const result = await prepareMediaDownload(media, identity, activeCache, (message, done, total) => {
                showStatus(status, message, false); status._progress.max = total; status._progress.value = done;
            });
            if (!status.isConnected) return;
            downloadBlob(result.blob, result.filename);
            showStatus(status, `已生成下载：${result.filename}（${result.count} 个文件）`);
        } catch (error) { showStatus(status, `下载原图失败：${error?.message || '请重试'}`); }
        finally {
            if (ownedCache) {
                if (status._activeDownloadCache === activeCache) status._activeDownloadCache = null;
                activeCache.dispose();
            }
            status._progress.removeAttribute('value'); setExportBusy(status, false); hideStatus(status, 6000);
        }
    }

    // Public web-client identifier supplied by the referenced downloader; never store session cookies.
    const MEDIA_API_BEARER = "Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";
    async function fetchTweetMedia(postId) {
        if (!/^\d{1,21}$/.test(postId)) throw new Error('无法读取帖子编号，请刷新 X 页面后重试');
        const TWEET_RESULT_BY_REST_ID_QUERY_ID = "zAz9764BcLZOJ0JU2wrd1A";

        const TWEET_DETAIL_FEATURES = {
            "creator_subscriptions_tweet_preview_api_enabled": true,
            "premium_content_api_read_enabled": false,
            "communities_web_enable_tweet_community_results_fetch": true,
            "c9s_tweet_anatomy_moderator_badge_enabled": true,
            "responsive_web_grok_analyze_button_fetch_trends_enabled": false,
            "responsive_web_grok_analyze_post_followups_enabled": false,
            "responsive_web_jetfuel_frame": false,
            "responsive_web_grok_share_attachment_enabled": true,
            "articles_preview_enabled": true,
            "responsive_web_edit_tweet_api_enabled": true,
            "graphql_is_translatable_rweb_tweet_is_translatable_enabled": true,
            "view_counts_everywhere_api_enabled": true,
            "longform_notetweets_consumption_enabled": true,
            "responsive_web_twitter_article_tweet_consumption_enabled": true,
            "tweet_awards_web_tipping_enabled": false,
            "responsive_web_grok_show_grok_translated_post": false,
            "responsive_web_grok_analysis_button_from_backend": false,
            "creator_subscriptions_quote_tweet_preview_enabled": false,
            "freedom_of_speech_not_reach_fetch_enabled": true,
            "standardized_nudges_misinfo": true,
            "tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled": true,
            "longform_notetweets_rich_text_read_enabled": true,
            "longform_notetweets_inline_media_enabled": true,
            "profile_label_improvements_pcf_label_in_post_enabled": true,
            "rweb_tipjar_consumption_enabled": true,
            "verified_phone_label_enabled": false,
            "responsive_web_grok_image_annotation_enabled": true,
            "responsive_web_graphql_skip_user_profile_image_extensions_enabled": false,
            "responsive_web_graphql_timeline_navigation_enabled": true,
            "responsive_web_enhance_cards_enabled": false
        };

        const TWEET_DETAIL_FIELD_TOGGLES = {
            "withArticleRichContentState": true, "withArticlePlainText": false,
            "withGrokAnalyze": false, "withDisallowedReplyControls": false
        };

        const variables = {
            "tweetId": postId, "withCommunity": false,
            "includePromotedContent": false, "withVoice": false
        };

        const apiUrl = `https://x.com/i/api/graphql/${TWEET_RESULT_BY_REST_ID_QUERY_ID}/TweetResultByRestId`;
        const url = `${apiUrl}?variables=${encodeURIComponent(JSON.stringify(variables))}&features=${encodeURIComponent(JSON.stringify(TWEET_DETAIL_FEATURES))}&fieldToggles=${encodeURIComponent(JSON.stringify(TWEET_DETAIL_FIELD_TOGGLES))}`;

        const csrf = document.cookie.split(';').find(value => value.trim().startsWith('ct0='));
        if (!csrf) throw new Error('请登录 X 后重试');
        const headers = {
            authorization: MEDIA_API_BEARER,
            'x-csrf-token': decodeURIComponent(csrf.slice(csrf.indexOf('=') + 1)),
            'x-twitter-active-user': 'yes', 'x-twitter-auth-type': 'OAuth2Session',
            'x-twitter-client-language': 'en'
        };
        return await new Promise((resolve, reject) => GM_xmlhttpRequest({
            method: 'GET', url, headers, responseType: 'json', timeout: 30000,
            onload(response) {
                if (response.status < 200 || response.status >= 300) { reject(new Error('帖子媒体接口请求失败')); return; }
                try { resolve(typeof response.response === 'string' ? JSON.parse(response.response) : response.response); }
                catch { reject(new Error('无法读取帖子媒体信息')); }
            },
            onerror: () => reject(new Error('帖子媒体接口连接失败')),
            ontimeout: () => reject(new Error('帖子媒体接口请求超时'))
        }));
    }


    // ==========================================================
    // 查找正确的 Action Row
    // ==========================================================
    function findMoreButton(tweet) {
        if (!tweet?.querySelector) return null;
        const legacy = tweet.querySelector('button[data-testid="caret"]');
        if (legacy) return legacy;
        const grok = tweet.querySelector(GROK_BUTTON_SELECTOR);
        if (grok) {
            let current = grok;
            for (let i = 0; i < 4 && current.parentElement && current !== tweet; i++) {
                const parent = current.parentElement;
                const siblingBtn = [...(parent.children || [])].find(child =>
                    child !== current &&
                    child.tagName === 'BUTTON' &&
                    !child.closest(`.${BUTTON_CLASS}, .${MEDIA_BUTTON_CLASS}`)
                );
                if (siblingBtn) return siblingBtn;
                current = parent;
            }
        }
        return tweet.querySelector('button[aria-label="更多"], button[aria-label="More"]');
    }

    function findFallbackActionRow(caret) {
        const parent = caret?.parentElement;
        if (!parent || typeof getComputedStyle !== 'function') return null;
        try {
            const style = getComputedStyle(parent);
            if (style.display.includes('flex') && !style.flexDirection.startsWith('column')) {
                return { row: parent, more: caret };
            }
        } catch { /* Ignore non-element nodes. */ }
        return null;
    }

    function findActionRow(caret) {
        let current = caret;
        const tweet = findOwnerTweet(caret);

        for (let i = 0; i < 10; i++) {
            if (!current.parentElement || current === tweet) break;
            const parent = current.parentElement;
            const children = [...parent.children];

            const moreChild = children.find(child => child === current || child.contains(caret));
            const grokChild = children.find(child => child.matches?.(GROK_BUTTON_SELECTOR) || child.querySelector?.(GROK_BUTTON_SELECTOR));

            if (moreChild && grokChild && moreChild !== grokChild) {
                return { row: parent, more: moreChild };
            }
            current = parent;
        }

        return null;
    }

    // ==========================================================
    // 添加推文右上角展开按钮
    // ==========================================================
    function addButton(tweet) {
        if (!tweet || !tweet.isConnected || tweet.parentElement?.closest?.('article')) return;
        addMediaButton(tweet);
        const existing = tweet.querySelector(`.${BUTTON_CLASS}`);
        const images = getImages(tweet);
        if (images.length < 2) {
            existing?.remove();
            return;
        }
        if (existing) {
            const button = existing.querySelector('button');
            const label = `展开 ${images.length} 张图片`;
            if (button.getAttribute('aria-label') !== label) {
                button.setAttribute('aria-label', label);
                button.title = `展开并拼接 ${images.length} 张图片`;
            }
            return;
        }

        const caret = findMoreButton(tweet);
        if (!caret) return;

        const action = findActionRow(caret) || findFallbackActionRow(caret);
        if (!action) return;

        const wrapper = document.createElement('div');
        wrapper.className = BUTTON_CLASS;

        const button = document.createElement('button');
        button.type = 'button';
        button.title = `展开并拼接 ${images.length} 张图片`;
        button.setAttribute('aria-label', `展开 ${images.length} 张图片`);
        button.innerHTML = EXPAND_ICON_SVG;

        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();

            const currentImages = getImages(tweet);
            if (currentImages.length < 2) return;

            openViewer(currentImages, tweet);
        }, true);

        wrapper.appendChild(button);
        action.row.insertBefore(wrapper, action.more);
    }

    function findProfileButtonAnchor(primary) {
        if (!primary) return null;
        const header = [...primary.querySelectorAll(':scope > div, :scope > div > div')]
            .find(node => getComputedStyle(node).position === 'sticky');
        if (header) {
            const rightButton = [...header.querySelectorAll('button')]
                .find(btn => !btn.closest(`#${PROFILE_BUTTON_ID}`) &&
                    btn.dataset.testid !== 'app-bar-back' &&
                    (Boolean(btn.querySelector('svg[data-icon="icon-logo-grok"], svg[data-icon="icon-search"]')) ||
                        /grok|search|搜索/i.test(`${btn.dataset.testid || ''} ${btn.getAttribute('aria-label') || ''}`)));
            if (rightButton) {
                let target = rightButton;
                while (target && target !== header) {
                    const parent = target.parentElement;
                    if (!parent) break;
                    const style = getComputedStyle(parent);
                    if (style.display.includes('flex') && !style.flexDirection.startsWith('column')) {
                        return { parent, before: target, color: getComputedStyle(rightButton).color };
                    }
                    target = parent;
                }
            }
        }
        const userActions = primary.querySelector('button[data-testid="userActions"]');
        if (userActions?.parentElement) {
            return { parent: userActions.parentElement, before: userActions, color: getComputedStyle(userActions).color };
        }
        const back = header?.querySelector('button[data-testid="app-bar-back"], button:has(svg[data-icon="icon-arrow-left"])');
        let bar = back?.parentElement;
        while (bar && bar !== header?.parentElement) {
            const style = getComputedStyle(bar);
            if (style.display.includes('flex') && !style.flexDirection.startsWith('column') && bar.children.length >= 2) {
                return { parent: bar, before: null, color: getComputedStyle(back).color };
            }
            bar = bar.parentElement;
        }
        return null;
    }

    function initProfileMediaButton() {
        let frame = null;

        function sync() {
            const route = parseProfileMediaRoute(location.href);
            const existing = document.getElementById(PROFILE_BUTTON_ID);
            if (!route) {
                existing?.remove();
                return;
            }
            syncProfileDom(route);
            const primary = document.querySelector('#react-root [data-testid="primaryColumn"]') || document.querySelector('main');
            const anchor = findProfileButtonAnchor(primary);
            if (!anchor) return;
            const bucket = profileMediaStore.getBucket(route);
            const loaded = bucket?.items.length || 0;
            let wrapper = existing;
            if (!wrapper) {
                wrapper = document.createElement('div');
                wrapper.id = PROFILE_BUTTON_ID;
                const button = document.createElement('button');
                button.type = 'button';
                button.innerHTML = `${EXPAND_ICON_SVG}<span class="x-profile-btn-label">展开照片</span>`;
                button.addEventListener('click', event => {
                    event.preventDefault();
                    event.stopPropagation();
                    const activeRoute = parseProfileMediaRoute(location.href);
                    if (activeRoute) openProfileViewer(activeRoute);
                });
                wrapper.append(button);
            }
            const button = wrapper.firstElementChild;
            const label = loaded
                ? `展开 @${route.handle} 的照片（已收集 ${loaded} 张，支持懒加载更多）`
                : `展开并懒加载 @${route.handle} 的全部照片`;
            if (button.title !== label) {
                button.title = label;
                button.setAttribute('aria-label', label);
            }
            if (anchor.color && button.style.getPropertyValue('--x-carousel-profile-btn-color') !== anchor.color) {
                button.style.setProperty('--x-carousel-profile-btn-color', anchor.color);
            }
            if (wrapper.parentElement !== anchor.parent || wrapper.nextSibling !== anchor.before) {
                anchor.parent.insertBefore(wrapper, anchor.before);
            }
        }

        function schedule() {
            if (frame !== null) return;
            frame = requestAnimationFrame(() => {
                frame = null;
                sync();
            });
        }

        window.addEventListener('popstate', schedule);
        window.addEventListener('hashchange', schedule);
        sync();
        return schedule;
    }

    // ==========================================================
    // Tampermonkey 跨域下载
    // ==========================================================
    function gmRequest(url, { timeout = 30000, onProgress } = {}) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url,
                responseType: 'blob',
                timeout,
                headers: { 'Accept': url.includes('video.twimg.com/') ? 'video/mp4,video/*;q=0.9,*/*;q=0.8' : 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' },
                onprogress: onProgress,
                onload: response => {
                    if (response.status >= 200 && response.status < 300) {
                        if (response.response) {
                            resolve(response.response);
                            return;
                        }
                        reject(new Error('服务器未返回媒体数据'));
                        return;
                    }
                    reject(new Error(`HTTP ${response.status}`));
                },
                onerror: () => reject(new Error('媒体下载网络错误')),
                ontimeout: () => reject(new Error('媒体下载超时')),
                onabort: () => reject(new Error('媒体下载已取消'))
            });
        });
    }

    // The viewer owns compressed source blobs; decoded bitmaps still live for one draw only.
    function createImageCache(concurrency = 3) {
        const entries = new Map();
        const queue = [];
        let active = 0;
        let disposed = false;

        async function run(entry) {
            active++;
            try {
                const blob = await gmRequest(entry.url);
                if (disposed) throw new Error('图片预览已关闭');
                entry.blob = blob;
                entry.resolve(blob);
            } catch (error) {
                if (entries.get(entry.url) === entry) entries.delete(entry.url);
                entry.reject(error);
            } finally {
                active--;
                pump();
            }
        }
        function pump() {
            while (!disposed && active < concurrency && queue.length) {
                void run(queue.shift());
            }
        }
        function get(url) {
            if (disposed) return Promise.reject(new Error('图片预览已关闭'));
            let entry = entries.get(url);
            if (!entry) {
                entry = { url, blob: null, objectURL: null };
                entry.promise = new Promise((resolve, reject) => {
                    entry.resolve = resolve;
                    entry.reject = reject;
                });
                entries.set(url, entry);
                queue.push(entry);
                pump();
            }
            return entry.promise;
        }
        async function getObjectURL(url) {
            await get(url);
            if (disposed) throw new Error('图片预览已关闭');
            const entry = entries.get(url);
            if (!entry.objectURL) entry.objectURL = URL.createObjectURL(entry.blob);
            return entry.objectURL;
        }
        function invalidate(url) {
            const entry = entries.get(url);
            if (entry?.objectURL) URL.revokeObjectURL(entry.objectURL);
            entries.delete(url);
        }
        function dispose() {
            if (disposed) return;
            disposed = true;
            for (const entry of entries.values()) {
                if (entry.objectURL) URL.revokeObjectURL(entry.objectURL);
                entry.blob = null;
                entry.reject(new Error('图片预览已关闭'));
            }
            entries.clear();
            queue.length = 0;
        }
        return { get, getObjectURL, invalidate, dispose };
    }

    // ==========================================================
    // Blob → ImageBitmap / Image
    // ==========================================================
    async function blobToBitmap(blob) {
        if (typeof createImageBitmap === 'function') {
            return await createImageBitmap(blob);
        }
        const objectURL = URL.createObjectURL(blob);
        try {
            const img = new Image();
            await new Promise((resolve, reject) => {
                img.onload = resolve;
                img.onerror = reject;
                img.src = objectURL;
            });
            return img;
        } finally {
            URL.revokeObjectURL(objectURL);
        }
    }

    // ==========================================================
    // 读取所有原图
    // ==========================================================
    function releaseBitmaps(bitmaps) {
        for (const bitmap of bitmaps) {
            if (typeof bitmap.close === 'function') bitmap.close();
        }
    }

    async function loadAllImages(urls, onProgress, imageCache) {
        const sources = [];
        const sizes = [];
        for (let i = 0; i < urls.length; i++) {
            onProgress?.(`正在准备原图（${i + 1}/${urls.length}）`);
            const blob = await (imageCache ? imageCache.get(urls[i]) : gmRequest(urls[i]));
            let bitmap;
            try {
                bitmap = await blobToBitmap(blob);
            } catch (error) {
                imageCache?.invalidate(urls[i]);
                throw error;
            }
            try {
                sizes.push({ width: bitmap.width, height: bitmap.height });
                sources.push(blob);
            } finally {
                releaseBitmaps([bitmap]);
            }
        }
        return { sources, sizes };
    }

    function medianValue(values) {
        const sorted = [...values].sort((a, b) => a - b);
        const middle = Math.floor(sorted.length / 2);
        return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
    }

    function planJustifiedLayout(sizes) {
        if (sizes.length === 1) {
            return { ...sizes[0], placements: [{ x: 0, y: 0, ...sizes[0] }] };
        }
        // Use typical source dimensions so panoramas cannot enlarge the collage and landscape photos are not upscaled 2x.
        const medianWidth = medianValue(sizes.map(size => size.width));
        const medianHeight = medianValue(sizes.map(size => size.height));
        const width = Math.max(1, Math.round(medianWidth * 2));
        const targetHeight = Math.max(1, Math.min(width / 2, medianHeight));
        const ratios = sizes.map(size => size.width / size.height);
        const costs = Array(sizes.length + 1).fill(Infinity);
        const breaks = [];
        costs[sizes.length] = 0;
        // Score complete partitions so the last row can share images with earlier rows.
        for (let start = sizes.length - 1; start >= 0; start--) {
            let ratioSum = 0;
            for (let end = start + 1; end <= sizes.length; end++) {
                ratioSum += ratios[end - 1];
                const height = width / ratioSum;
                const cost = (end - start) * (height / targetHeight - 1) ** 2 + costs[end];
                if (cost < costs[start]) {
                    costs[start] = cost;
                    breaks[start] = end;
                }
            }
        }
        const placements = [];
        let y = 0;
        for (let start = 0; start < sizes.length;) {
            const end = breaks[start];
            const ratioSum = ratios.slice(start, end).reduce((sum, ratio) => sum + ratio, 0);
            const height = width / ratioSum;
            let x = 0;
            for (let index = start; index < end; index++) {
                const right = index === end - 1 ? width : x + height * ratios[index];
                placements.push({ x, y, width: right - x, height });
                x = right;
            }
            y += height;
            start = end;
        }
        return { width, height: y, placements };
    }

    function planVerticalFitLayout(sizes) {
        if (sizes.length === 1) {
            return { ...sizes[0], placements: [{ x: 0, y: 0, ...sizes[0] }] };
        }
        const width = Math.max(1, Math.round(medianValue(sizes.map(size => size.width))));
        let y = 0;
        const placements = sizes.map(size => {
            const height = width * (size.height / size.width);
            const item = { x: 0, y, width, height };
            y += height;
            return item;
        });
        return { width, height: y, placements };
    }

    function planMasonryLayout(sizes) {
        if (sizes.length === 1) {
            return { ...sizes[0], placements: [{ x: 0, y: 0, ...sizes[0] }] };
        }
        const columns = Math.min(sizes.length <= 5 ? 2 : sizes.length <= 11 ? 3 : 4, sizes.length);
        const colWidth = Math.max(1, Math.round(medianValue(sizes.map(size => size.width))));
        const heights = Array(columns).fill(0);
        const placements = sizes.map(size => {
            let column = 0;
            for (let i = 1; i < columns; i++) {
                if (heights[i] < heights[column] - 1e-6) column = i;
            }
            const height = colWidth * (size.height / size.width);
            const item = { x: column * colWidth, y: heights[column], width: colWidth, height };
            heights[column] += height;
            return item;
        });
        return { width: colWidth * columns, height: Math.max(...heights), placements };
    }

    // 预览和导出共用同一组坐标，保留原图比例和帖子顺序。
    function planImageLayout(sizes, layout = 'horizontal') {
        if (!sizes.length) throw new Error('请至少选择 1 张图片');
        if (sizes.some(size => !Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width <= 0 || size.height <= 0)) {
            throw new Error('无法读取图片尺寸，请重新打开预览');
        }
        if (layout === 'justified') return planJustifiedLayout(sizes);
        if (layout === 'vertical-fit') return planVerticalFitLayout(sizes);
        if (layout === 'masonry') return planMasonryLayout(sizes);
        const placements = [];
        if (layout === 'horizontal' || layout === 'vertical') {
            let offset = 0;
            let cross = 0;
            for (const size of sizes) {
                const horizontal = layout === 'horizontal';
                placements.push({ x: horizontal ? offset : 0, y: horizontal ? 0 : offset, width: size.width, height: size.height });
                offset += horizontal ? size.width : size.height;
                cross = Math.max(cross, horizontal ? size.height : size.width);
            }
            return { width: layout === 'horizontal' ? offset : cross, height: layout === 'horizontal' ? cross : offset, placements };
        }
        const columns = Math.min(layout === 'grid-4' ? 4 : layout === 'grid-3' ? 3 : 2, sizes.length);
        const cellWidth = Math.max(...sizes.map(size => size.width));
        let y = 0;
        for (let start = 0; start < sizes.length; start += columns) {
            const row = sizes.slice(start, start + columns);
            const rowHeight = Math.max(...row.map(size => size.height));
            row.forEach((size, column) => placements.push({
                x: column * cellWidth + (cellWidth - size.width) / 2,
                y, width: size.width, height: size.height
            }));
            y += rowHeight;
        }
        return { width: cellWidth * columns, height: y, placements };
    }

    function getExportLimits(format) {
        return {
            maxEdge: format === 'image/webp' ? EXPORT_LIMITS.WEBP_MAX_EDGE : EXPORT_LIMITS.MAX_EDGE,
            maxPixels: EXPORT_LIMITS.MAX_PIXELS
        };
    }

    function getAutoFitScale(plan, format) {
        const { maxEdge, maxPixels } = getExportLimits(format);
        const edgeScale = maxEdge / Math.max(plan.width, plan.height);
        const areaScale = Math.sqrt(maxPixels / (plan.width * plan.height));
        let scale = Math.min(1, edgeScale, areaScale);
        while (scale > 0) {
            const width = Math.max(1, Math.round(plan.width * scale));
            const height = Math.max(1, Math.round(plan.height * scale));
            if (width <= maxEdge && height <= maxEdge && width * height <= maxPixels) break;
            const over = Math.max(width / maxEdge, height / maxEdge, Math.sqrt((width * height) / maxPixels));
            const nextScale = Math.min(scale * 0.9999, (scale / over) * 0.99999);
            if (!(nextScale < scale)) break;
            scale = nextScale;
        }
        return scale;
    }

    function scaleImageLayout(plan, scaleMode = '1', format = 'image/jpeg') {
        const scale = scaleMode === 'auto' ? getAutoFitScale(plan, format)
            : scaleMode === 'max-w-3840' ? Math.min(1, 3840 / plan.width)
            : scaleMode === 'max-w-2560' ? Math.min(1, 2560 / plan.width)
            : scaleMode === 'max-1440' ? Math.min(1, 1440 / plan.height)
            : scaleMode === 'max-1080' ? Math.min(1, 1080 / plan.height)
            : Number.parseFloat(scaleMode) || 1;
        return {
            width: Math.max(1, Math.round(plan.width * scale)),
            height: Math.max(1, Math.round(plan.height * scale)),
            scale,
            placements: plan.placements.map(item => {
                const x = Math.round(item.x * scale);
                const y = Math.round(item.y * scale);
                return { x, y, width: Math.round((item.x + item.width) * scale) - x, height: Math.round((item.y + item.height) * scale) - y };
            })
        };
    }

    function getExportSizeError(plan, format) {
        // Chromium can encode an oversized WebP without reporting that it cropped the image.
        if (format === 'image/webp' && (plan.width > EXPORT_LIMITS.WEBP_MAX_EDGE || plan.height > EXPORT_LIMITS.WEBP_MAX_EDGE)) {
            return `WebP 图片尺寸为 ${plan.width}×${plan.height}，单边上限 ${EXPORT_LIMITS.WEBP_MAX_EDGE} px。请改选「自动适配上限」、降低尺寸或改用 JPEG/PNG`;
        }
        if (plan.width > EXPORT_LIMITS.MAX_EDGE || plan.height > EXPORT_LIMITS.MAX_EDGE || plan.width * plan.height > EXPORT_LIMITS.MAX_PIXELS) {
            return `图片尺寸为 ${plan.width}×${plan.height}，请改选「自动适配上限」、减少选择或降低尺寸`;
        }
        return '';
    }

    function selectedImageUrls(images, selected) {
        return images.filter((_, index) => selected.has(index));
    }

    // Reuse source blobs while releasing each decoded image immediately after drawing.
    async function combineImages(urls, options, onProgress, imageCache) {
        if (!urls.length) throw new Error('请至少选择 1 张图片');
        const { format, quality, scaleMode, layout = 'horizontal' } = options;
        const { sources, sizes } = await loadAllImages(urls, onProgress, imageCache);
        let canvas;
        try {
            const plan = scaleImageLayout(planImageLayout(sizes, layout), scaleMode, format);
            const sizeError = getExportSizeError(plan, format);
            if (sizeError) throw new Error(sizeError);
            canvas = document.createElement('canvas');
            canvas.width = plan.width;
            canvas.height = plan.height;
            const ctx = canvas.getContext('2d');
            if (!ctx) throw new Error('无法创建画布，请降低尺寸后重试');
            ctx.imageSmoothingEnabled = SCALED_LAYOUTS.has(layout) || plan.scale < 1;
            if (ctx.imageSmoothingEnabled) ctx.imageSmoothingQuality = 'high';
            if (format === 'image/jpeg') {
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, plan.width, plan.height);
            }
            let deadline = performance.now() + 8;
            for (let index = 0; index < sources.length; index++) {
                const item = plan.placements[index];
                const bitmap = await blobToBitmap(sources[index]);
                try {
                    ctx.drawImage(bitmap, item.x, item.y, item.width, item.height);
                } finally {
                    releaseBitmaps([bitmap]);
                    sources[index] = null;
                }
                if (performance.now() >= deadline) {
                    await yieldToMain();
                    deadline = performance.now() + 8;
                }
            }
            const fmtName = format === 'image/jpeg' ? 'JPEG' : format === 'image/webp' ? 'WebP' : 'PNG';
            onProgress?.(`正在编码 ${fmtName} 图片`);
            const blob = await new Promise((resolve, reject) => {
                canvas.toBlob(result => {
                    if (result) resolve(result);
                    else reject(new Error('图片编码失败，请降低尺寸后重试'));
                }, format, quality);
            });
            // Release the full canvas before decoding the file for an independent size check.
            canvas.width = 1; canvas.height = 1;
            onProgress?.('正在检查导出图片');
            let encoded;
            try {
                encoded = await blobToBitmap(blob);
            } catch {
                throw new Error('无法检查导出图片，请降低尺寸或更换格式后重试');
            }
            try {
                if (encoded.width !== plan.width || encoded.height !== plan.height) {
                    throw new Error(`导出图片尺寸不完整（${encoded.width}×${encoded.height}，应为 ${plan.width}×${plan.height}），请降低尺寸或更换格式后重试`);
                }
            } finally {
                releaseBitmaps([encoded]);
            }
            return { blob, width: plan.width, height: plan.height, size: blob.size, format: blob.type || format };
        } finally {
            sources.length = 0;
            if (canvas) { canvas.width = 1; canvas.height = 1; }
        }
    }


    // ==========================================================
    // 写入系统剪贴板 (带安全回退)
    // ==========================================================
    async function copyToClipboard(blob, mimeType, fallbackBlobProducer) {
        if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
            throw new Error('浏览器不支持复制图片，请使用下载');
        }

        let supported = true;
        if (typeof ClipboardItem !== 'undefined' && typeof ClipboardItem.supports === 'function') {
            try {
                supported = ClipboardItem.supports(mimeType);
            } catch {
                supported = true;
            }
        }

        if (supported) {
            try {
                const item = new ClipboardItem({ [mimeType]: blob });
                await navigator.clipboard.write([item]);
                return { success: true, mimeType, isFallback: false, size: blob.size };
            } catch (err) {
                console.warn(`[X轮播展开] 写入 ${mimeType} 到剪贴板被浏览器拒绝:`, err);
            }
        }

        // 兼容回退：如果当前浏览器仅允许 image/png 写入剪贴板
        if (fallbackBlobProducer) {
            const pngBlob = await fallbackBlobProducer();
            const item = new ClipboardItem({ 'image/png': pngBlob });
            await navigator.clipboard.write([item]);
            return { success: true, mimeType: 'image/png', isFallback: true, requestedFormat: mimeType, size: pngBlob.size };
        }

        throw new Error(`浏览器剪贴板不支持 ${mimeType} 格式`);
    }

    // ==========================================================
    // 下载图片到本地
    // ==========================================================
    function downloadBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
            a.remove();
            URL.revokeObjectURL(url);
        }, 1000);
    }

    // ==========================================================
    // 状态提示
    // ==========================================================
    function showStatus(statusEl, message, announce = true) {
        if (!statusEl) return;
        statusEl.setAttribute('aria-live', announce ? 'polite' : 'off');
        statusEl.textContent = message;
        statusEl.classList.add('show');
    }

    function setExportBusy(statusEl, busy) {
        const dialog = statusEl.closest('dialog');
        statusEl._exporting = busy;
        statusEl._progress.hidden = !busy;
        for (const button of dialog.querySelectorAll('.x-copy-button, .x-download-button, .x-originals-button')) {
            button.disabled = busy;
        }
        const closeButton = dialog.querySelector('.x-expand-close');
        if (busy) closeButton.focus({ preventScroll: true });
        statusEl._updateControls?.();
    }

    function hideStatus(statusEl, delay = 0) {
        if (!statusEl) return;
        if (delay > 0) {
            setTimeout(() => statusEl.classList.remove('show'), delay);
        } else {
            statusEl.classList.remove('show');
        }
    }

    // ==========================================================
    // 复制操作处理
    // ==========================================================
    async function handleCopy(urls, copyBtn, statusEl, getOptions, imageCache) {
        if (copyBtn.disabled || statusEl._exporting || !urls.length) return;
        setExportBusy(statusEl, true);

        try {
            copyBtn.disabled = true;
            copyBtn.textContent = '处理中...';

            const options = getOptions();
            showStatus(statusEl, '正在准备原图', false);

            const result = await combineImages(urls, options, msg => showStatus(statusEl, msg, false), imageCache);
            if (!statusEl.isConnected) return;

            showStatus(statusEl, `正在写入剪贴板（${formatBytes(result.size)}）`, false);

            const copyRes = await copyToClipboard(result.blob, result.format, async () => {
                // 如果浏览器剪贴板只吃 PNG，回退生成同样尺寸的 PNG
                showStatus(statusEl, '正在生成剪贴板支持的 PNG 图片', false);
                const pngResult = await combineImages(urls, { ...options, format: 'image/png' }, undefined, imageCache);
                return pngResult.blob;
            });

            const actualSizeStr = formatBytes(copyRes.size);

            if (copyRes.isFallback) {
                copyBtn.textContent = '已复制';
                showStatus(statusEl, `已复制为 PNG（${actualSizeStr}）`);
            } else {
                copyBtn.textContent = '已复制';
                showStatus(statusEl, `已复制（${actualSizeStr}，${result.width}×${result.height}）`);
            }

            setTimeout(() => {
                copyBtn.textContent = '复制所选';
                hideStatus(statusEl, 2800);
            }, 1800);

        } catch (error) {
            console.error('[X轮播展开] 复制失败:', error);
            copyBtn.textContent = '复制所选';
            showStatus(statusEl, `复制失败：${error?.message || '未知错误'}`);
            hideStatus(statusEl, 4000);
        } finally {
            setExportBusy(statusEl, false);
        }
    }

    // ==========================================================
    // 下载操作处理
    // ==========================================================
    function buildCollageIdentity(items, fallbackUserId = '') {
        const list = Array.isArray(items) ? items : [];
        const postIds = [...new Set(list.map(item => String(item?.postId || '').trim()).filter(id => /^\d{1,21}$/.test(id)))];
        const userId = String(list.find(item => item?.userId)?.userId || fallbackUserId || '').trim();
        let postId = 'media';
        if (postIds.length === 1) postId = postIds[0];
        else if (postIds.length === 2) postId = `${postIds[0]}_${postIds[1]}`;
        else if (postIds.length > 2) postId = `${postIds[0]}-plus${postIds.length - 1}`;
        return { userId: userId || 'x', postId };
    }

    function collageFilename(identity, ext, now = Date.now()) {
        const userId = String(identity?.userId || '').trim();
        const postId = String(identity?.postId || '').trim();
        if ((!userId && !postId) || (userId === 'x' && postId === 'media')) {
            return `x_carousel_${now}.${ext}`;
        }
        const basename = `${userId || 'x'}-${postId || 'media'}`
            .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
            .slice(0, 140);
        return `${basename}-collage-${now}.${ext}`;
    }

    async function handleDownload(urls, downloadBtn, statusEl, getOptions, imageCache, identity = null) {
        if (downloadBtn.disabled || statusEl._exporting || !urls.length) return;
        setExportBusy(statusEl, true);

        try {
            downloadBtn.disabled = true;
            downloadBtn.textContent = '生成中...';

            const options = getOptions();
            showStatus(statusEl, '正在生成下载文件', false);

            const result = await combineImages(urls, options, msg => showStatus(statusEl, msg, false), imageCache);
            if (!statusEl.isConnected) return;

            const ext = result.format === 'image/jpeg' ? 'jpg' : result.format === 'image/webp' ? 'webp' : 'png';
            const resolvedIdentity = typeof identity === 'function' ? identity() : identity;
            const filename = collageFilename(resolvedIdentity, ext);

            downloadBlob(result.blob, filename);

            downloadBtn.textContent = '已下载';
            showStatus(statusEl, `已保存： ${filename} (${formatBytes(result.size)})`);

            setTimeout(() => {
                downloadBtn.textContent = '下载所选';
                hideStatus(statusEl, 2500);
            }, 1800);

        } catch (error) {
            console.error('[X轮播展开] 下载失败:', error);
            downloadBtn.textContent = '下载所选';
            showStatus(statusEl, `下载失败：${error?.message || '未知错误'}`);
            hideStatus(statusEl, 4000);
        } finally {
            setExportBusy(statusEl, false);
        }
    }

    // ==========================================================
    // 单双击防冲突与悬浮原图预览
    // ==========================================================
    function clearPendingTimers(pendingTimers) {
        if (!pendingTimers) return;
        for (const timer of pendingTimers) clearTimeout(timer);
        pendingTimers.clear();
    }

    function bindClickAndDoubleClick(element, onSingleClick, onDoubleClick, pendingTimers, delay = 220) {
        let timer = null;
        const cancelTimer = () => {
            if (timer === null) return;
            clearTimeout(timer);
            pendingTimers?.delete(timer);
            timer = null;
        };
        element.addEventListener('click', event => {
            if (event.detail === 0 || event.shiftKey) {
                cancelTimer();
                onSingleClick(event);
                return;
            }
            if (event.detail >= 2) {
                cancelTimer();
                return;
            }
            cancelTimer();
            timer = setTimeout(() => {
                pendingTimers?.delete(timer);
                timer = null;
                onSingleClick(event);
            }, delay);
            pendingTimers?.add(timer);
        });
        element.addEventListener('dblclick', event => {
            event.preventDefault();
            event.stopPropagation();
            cancelTimer();
            onDoubleClick(event);
        });
    }

    function computeLightboxPan(clientX, clientY, rect, maxScrollX, maxScrollY, edgeRatio = 0.08) {
        const mapAxis = (pos, start, size, maxScroll) => {
            if (!(maxScroll > 0) || !(size > 0)) return 0;
            const raw = (pos - start) / size;
            const span = Math.max(0.01, 1 - edgeRatio * 2);
            const normalized = Math.min(1, Math.max(0, (raw - edgeRatio) / span));
            return Math.round(normalized * maxScroll);
        };
        return {
            scrollLeft: mapAxis(clientX, rect.left, rect.width, maxScrollX),
            scrollTop: mapAxis(clientY, rect.top, rect.height, maxScrollY)
        };
    }

    function createImageLightbox(overlay, { onToggleSelect } = {}) {
        const root = document.createElement('div');
        root.className = 'x-lightbox';
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'true');
        root.setAttribute('aria-label', '原图悬浮预览');
        root.hidden = true;

        const bar = document.createElement('div');
        bar.className = 'x-lightbox-bar';
        const caption = document.createElement('div');
        caption.className = 'x-lightbox-caption';
        const actions = document.createElement('div');
        actions.className = 'x-lightbox-actions';

        const selectBtn = document.createElement('button');
        selectBtn.type = 'button';
        selectBtn.className = 'x-lightbox-btn';
        selectBtn.hidden = true;

        const openOrigLink = document.createElement('a');
        openOrigLink.className = 'x-lightbox-btn';
        openOrigLink.target = '_blank';
        openOrigLink.rel = 'noopener noreferrer';
        openOrigLink.textContent = '新标签打开';
        openOrigLink.hidden = true;

        const openPostLink = document.createElement('a');
        openPostLink.className = 'x-lightbox-btn';
        openPostLink.target = '_blank';
        openPostLink.rel = 'noopener noreferrer';
        openPostLink.textContent = '原帖';
        openPostLink.hidden = true;

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'x-lightbox-btn';
        closeBtn.textContent = '关闭';

        actions.append(selectBtn, openOrigLink, openPostLink, closeBtn);
        bar.append(caption, actions);

        const body = document.createElement('div');
        body.className = 'x-lightbox-body';
        body.dataset.zoomed = 'false';

        const img = document.createElement('img');
        img.className = 'x-lightbox-img';
        img.alt = '';
        img.decoding = 'async';

        const prevBtn = document.createElement('button');
        prevBtn.type = 'button';
        prevBtn.className = 'x-lightbox-nav x-lightbox-prev';
        prevBtn.setAttribute('aria-label', '上一张');
        prevBtn.textContent = '‹';

        const nextBtn = document.createElement('button');
        nextBtn.type = 'button';
        nextBtn.className = 'x-lightbox-nav x-lightbox-next';
        nextBtn.setAttribute('aria-label', '下一张');
        nextBtn.textContent = '›';

        body.append(img, prevBtn, nextBtn);
        root.append(bar, body);
        overlay.append(root);

        let items = [];
        let currentIndex = 0;
        let zoomed = false;
        let requestToken = 0;
        let previousFocus = null;
        let busyState = false;
        let disposed = false;

        const isOpen = () => !disposed && !root.hidden;

        function currentItem() {
            return items[currentIndex] || null;
        }

        function setZoomed(next) {
            zoomed = Boolean(next);
            body.dataset.zoomed = String(zoomed);
            img.title = zoomed ? '移动鼠标聚焦原图，点击适应窗口' : '点击查看原尺寸';
        }

        function panToClientPoint(clientX, clientY) {
            if (!zoomed || disposed || root.hidden) return;
            if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
            const maxScrollX = Math.max(0, body.scrollWidth - body.clientWidth);
            const maxScrollY = Math.max(0, body.scrollHeight - body.clientHeight);
            if (!maxScrollX && !maxScrollY) return;
            const { scrollLeft, scrollTop } = computeLightboxPan(
                clientX,
                clientY,
                body.getBoundingClientRect(),
                maxScrollX,
                maxScrollY
            );
            body.scrollLeft = scrollLeft;
            body.scrollTop = scrollTop;
        }

        function formatCaption(item, width, height, note = '') {
            const parts = [
                items.length > 1 ? `${currentIndex + 1} / ${items.length}` : '',
                item.label || '',
                width > 0 && height > 0 ? `${width}×${height}` : '',
                zoomed ? '原尺寸（移动鼠标查看）' : '适应窗口',
                note
            ].filter(Boolean);
            return parts.join(' · ');
        }

        function syncSelection(busy = busyState) {
            busyState = Boolean(busy);
            const item = currentItem();
            if (!item || !onToggleSelect || typeof item.isSelected !== 'function') {
                selectBtn.hidden = true;
                return;
            }
            const chosen = Boolean(item.isSelected());
            selectBtn.hidden = false;
            selectBtn.disabled = busyState;
            selectBtn.setAttribute('aria-pressed', String(chosen));
            selectBtn.textContent = chosen ? '已选中 ✓' : '选中此图';
        }

        function show(index) {
            if (!items.length || disposed) return;
            currentIndex = Math.max(0, Math.min(items.length - 1, index));
            const item = items[currentIndex];
            const token = ++requestToken;
            setZoomed(false);
            body.scrollTop = 0;
            body.scrollLeft = 0;

            const safeOrigUrl = normalizeImageUrl(item.url || '');
            if (safeOrigUrl) {
                openOrigLink.href = safeOrigUrl;
                openOrigLink.hidden = false;
            } else {
                openOrigLink.removeAttribute('href');
                openOrigLink.hidden = true;
            }
            if (item.postUrl) {
                openPostLink.href = item.postUrl;
                openPostLink.hidden = false;
            } else {
                openPostLink.removeAttribute('href');
                openPostLink.hidden = true;
            }
            prevBtn.hidden = nextBtn.hidden = items.length <= 1;
            prevBtn.disabled = currentIndex <= 0;
            nextBtn.disabled = currentIndex >= items.length - 1;
            syncSelection();

            let knownWidth = item.width > 0 ? item.width : 0;
            let knownHeight = item.height > 0 ? item.height : 0;
            img.removeAttribute('src');
            img.alt = '';

            if (item.previewUrl && item.previewUrl !== safeOrigUrl) {
                img.src = item.previewUrl;
                caption.textContent = formatCaption(item, knownWidth, knownHeight, '正在加载原图…');
            } else {
                caption.textContent = formatCaption(item, knownWidth, knownHeight, '正在加载原图…');
            }

            if (typeof item.getObjectURL === 'function') {
                Promise.resolve(item.getObjectURL()).then(objectUrl => {
                    if (disposed || token !== requestToken || root.hidden) return;
                    img.onload = () => {
                        if (disposed || token !== requestToken || root.hidden) return;
                        knownWidth = img.naturalWidth || knownWidth;
                        knownHeight = img.naturalHeight || knownHeight;
                        caption.textContent = formatCaption(item, knownWidth, knownHeight);
                    };
                    img.onerror = () => {
                        if (disposed || token !== requestToken || root.hidden) return;
                        caption.textContent = formatCaption(item, knownWidth, knownHeight, '原图加载失败');
                    };
                    img.src = objectUrl;
                }, () => {
                    if (disposed || token !== requestToken || root.hidden) return;
                    caption.textContent = formatCaption(item, knownWidth, knownHeight, '原图加载失败');
                });
                return;
            }

            if (!safeOrigUrl) {
                caption.textContent = formatCaption(item, knownWidth, knownHeight, item.previewUrl ? '' : '图片地址无效');
                return;
            }

            const loader = new Image();
            loader.decoding = 'async';
            loader.onload = () => {
                if (disposed || token !== requestToken || root.hidden) return;
                knownWidth = loader.naturalWidth || knownWidth;
                knownHeight = loader.naturalHeight || knownHeight;
                img.src = safeOrigUrl;
                caption.textContent = formatCaption(item, knownWidth, knownHeight);
            };
            loader.onerror = () => {
                if (disposed || token !== requestToken || root.hidden) return;
                caption.textContent = formatCaption(item, knownWidth, knownHeight, '原图加载失败');
            };
            loader.src = safeOrigUrl;
        }

        function open(nextItems, startIndex = 0) {
            if (disposed || !Array.isArray(nextItems) || !nextItems.length) return;
            if (root.hidden) previousFocus = document.activeElement;
            items = nextItems;
            root.hidden = false;
            show(startIndex);
            closeBtn.focus({ preventScroll: true });
        }

        function close() {
            if (root.hidden) return;
            requestToken++;
            root.hidden = true;
            img.onload = null;
            img.onerror = null;
            img.removeAttribute('src');
            items = [];
            const restore = previousFocus;
            previousFocus = null;
            if (restore && restore.isConnected && typeof restore.focus === 'function') {
                restore.focus({ preventScroll: true });
            }
        }

        function handleOverlayKeydown(event) {
            if (!isOpen()) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                close();
            } else if (event.key === 'ArrowLeft') {
                if (currentIndex > 0) {
                    event.preventDefault();
                    event.stopPropagation();
                    show(currentIndex - 1);
                }
            } else if (event.key === 'ArrowRight') {
                if (currentIndex < items.length - 1) {
                    event.preventDefault();
                    event.stopPropagation();
                    show(currentIndex + 1);
                }
            }
        }

        function handleOverlayCancel(event) {
            if (!isOpen()) return;
            event.preventDefault();
            event.stopPropagation();
            close();
        }

        img.addEventListener('click', event => {
            event.stopPropagation();
            const item = currentItem();
            if (!item) return;
            setZoomed(!zoomed);
            if (zoomed) panToClientPoint(event.clientX, event.clientY);
            else {
                body.scrollTop = 0;
                body.scrollLeft = 0;
            }
            const width = img.naturalWidth || item.width || 0;
            const height = img.naturalHeight || item.height || 0;
            caption.textContent = formatCaption(item, width, height);
        });
        body.addEventListener('pointermove', event => {
            if (!zoomed || (event.pointerType && event.pointerType !== 'mouse' && event.pointerType !== 'pen')) return;
            if (event.target === prevBtn || event.target === nextBtn) return;
            panToClientPoint(event.clientX, event.clientY);
        });
        body.addEventListener('click', event => {
            if (event.target === body) close();
        });
        closeBtn.addEventListener('click', close);
        prevBtn.addEventListener('click', event => {
            event.stopPropagation();
            if (currentIndex > 0) show(currentIndex - 1);
        });
        nextBtn.addEventListener('click', event => {
            event.stopPropagation();
            if (currentIndex < items.length - 1) show(currentIndex + 1);
        });
        selectBtn.addEventListener('click', () => {
            const item = currentItem();
            if (!item || !onToggleSelect || busyState) return;
            onToggleSelect(item);
            syncSelection();
        });

        overlay.addEventListener('keydown', handleOverlayKeydown, true);
        overlay.addEventListener('cancel', handleOverlayCancel);

        function dispose() {
            if (disposed) return;
            disposed = true;
            close();
            overlay.removeEventListener('keydown', handleOverlayKeydown, true);
            overlay.removeEventListener('cancel', handleOverlayCancel);
        }

        return { open, close, isOpen, syncSelection, dispose };
    }

    function makeToolbarRow(className, ...children) {
        const row = document.createElement('div');
        row.className = `x-toolbar-row ${className}`;
        const inner = document.createElement('div');
        inner.className = 'x-toolbar-inner';
        inner.append(...children);
        row.append(inner);
        return row;
    }

    function makeToolbarDivider() {
        const divider = document.createElement('span');
        divider.className = 'x-toolbar-divider';
        divider.setAttribute('aria-hidden', 'true');
        return divider;
    }

    // ==========================================================
    // 打开查看器
    // ==========================================================
    function openViewer(images, tweet = null) {
        closeViewer();
        const stored = getStoredSettings();
        const selected = new Set(images.slice(0, 4).map((_, index) => index));
        const overlay = document.createElement('dialog');
        overlay.id = OVERLAY_ID;
        overlay.lang = 'zh-CN';
        overlay.setAttribute('aria-labelledby', `${OVERLAY_ID}_title`);
        overlay.setAttribute('closedby', 'any');
        let renderFrame = null;
        const imageCache = createImageCache();
        if (tweet) viewerResources.set(tweet, imageCache);
        const clickTimers = new Set();
        let disposed = false;

        const toolbar = document.createElement('div');
        toolbar.className = 'x-expand-toolbar';
        const leftBox = document.createElement('div');
        leftBox.className = 'x-toolbar-left';
        const title = document.createElement('h2');
        title.id = `${OVERLAY_ID}_title`;
        title.className = 'x-expand-title';
        title.textContent = '图片预览';
        const count = document.createElement('span');
        count.className = 'x-image-count';
        count.textContent = `${images.length} 张`;
        leftBox.append(title, count);
        const settingsBox = document.createElement('div');
        settingsBox.className = 'x-toolbar-settings';

        function makeSelect(id, text, options, value) {
            const group = document.createElement('div');
            group.className = 'x-ctrl-group';
            const label = document.createElement('label');
            label.htmlFor = id;
            label.textContent = text;
            const select = document.createElement('select');
            select.id = id;
            select.className = 'x-select';
            for (const [key, name] of options) {
                const option = document.createElement('option');
                option.value = key;
                option.textContent = name;
                select.append(option);
            }
            select.value = value;
            group.append(label, select);
            settingsBox.append(group);
            return select;
        }
        const fmtSelect = makeSelect('x-format-select', '格式', [['image/jpeg', 'JPEG'], ['image/png', 'PNG'], ['image/webp', 'WebP']], stored.format);
        const qualityGroup = document.createElement('div');
        qualityGroup.className = 'x-ctrl-group';
        const qualityName = document.createElement('label');
        qualityName.htmlFor = 'x-quality-slider';
        qualityName.textContent = '质量';
        const qualitySlider = document.createElement('input');
        qualitySlider.type = 'range';
        qualitySlider.id = 'x-quality-slider';
        qualitySlider.className = 'x-slider';
        qualitySlider.min = '30';
        qualitySlider.max = '100';
        qualitySlider.step = '5';
        qualitySlider.value = String(Math.round(stored.quality * 100));
        const qualityLabel = document.createElement('span');
        qualityLabel.className = 'x-quality-val';
        qualityGroup.append(qualityName, qualitySlider, qualityLabel);
        settingsBox.append(qualityGroup);
        const scaleSelect = makeSelect('x-scale-select', '尺寸', [
            ['1', '100%（原图）'], ['auto', '自动适配上限'], ['0.75', '75%'], ['0.5', '50%'], ['0.25', '25%'],
            ['max-w-3840', '限宽 3840 px'], ['max-w-2560', '限宽 2560 px'],
            ['max-1440', '限高 1440 px'], ['max-1080', '限高 1080 px']
        ], stored.scaleMode);

        settingsBox.append(makeToolbarDivider());
        const layoutGroup = document.createElement('fieldset');
        layoutGroup.className = 'x-layout-group';
        const layoutLegend = document.createElement('legend');
        layoutLegend.className = 'x-sr-only';
        layoutLegend.textContent = '排版';
        const layoutLabel = document.createElement('span');
        layoutLabel.className = 'x-field-label';
        layoutLabel.setAttribute('aria-hidden', 'true');
        layoutLabel.textContent = '排版';
        const layoutOptions = document.createElement('div');
        layoutOptions.className = 'x-layout-options';
        const layoutInputs = IMAGE_LAYOUTS.map(mode => {
            const choice = document.createElement('div');
            choice.className = 'x-layout-choice';
            const input = document.createElement('input');
            input.type = 'radio';
            input.name = 'x-image-layout';
            input.id = `x-layout-${mode.id}`;
            input.value = mode.id;
            input.checked = mode.id === stored.layout;
            const label = document.createElement('label');
            label.htmlFor = input.id;
            label.textContent = mode.label;
            choice.append(input, label);
            layoutOptions.append(choice);
            return input;
        });
        layoutGroup.append(layoutLegend, layoutLabel, layoutOptions);
        settingsBox.append(layoutGroup);
        function makeButton(text, className) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = text;
            button.className = className;
            return button;
        }
        const sizeInfo = document.createElement('div');
        sizeInfo.className = 'x-size-info';
        const sizeBadge = document.createElement('div');
        sizeBadge.className = 'x-size-badge';
        const autoFitButton = makeButton('一键适配上限', 'x-auto-fit-button');
        autoFitButton.hidden = true;
        sizeInfo.append(sizeBadge, autoFitButton);
        const actions = document.createElement('div');
        actions.className = 'x-expand-actions';
        const copyButton = makeButton('复制所选', 'x-copy-button');
        const downloadButton = makeButton('下载所选', 'x-download-button');
        const originalsButton = makeButton('下载原图', 'x-originals-button');
        const closeButton = makeButton('关闭', 'x-expand-close');
        closeButton.autofocus = true;
        actions.append(copyButton, downloadButton, originalsButton, closeButton);

        const selectionGroup = document.createElement('fieldset');
        selectionGroup.className = 'x-selection-group';
        const legend = document.createElement('legend');
        legend.className = 'x-sr-only';
        legend.textContent = '选择图片';
        const selectionRow = document.createElement('div');
        selectionRow.className = 'x-selection-row';
        const selectionLabel = document.createElement('span');
        selectionLabel.className = 'x-field-label';
        selectionLabel.setAttribute('aria-hidden', 'true');
        selectionLabel.textContent = '选择';
        selectionRow.append(selectionLabel);
        const checks = images.map((_, index) => {
            const choice = document.createElement('div');
            choice.className = 'x-selection-choice';
            const input = document.createElement('input');
            input.type = 'checkbox';
            input.className = 'x-selection-check';
            input.id = `x-image-select-${index}`;
            input.checked = selected.has(index);
            const label = document.createElement('label');
            label.htmlFor = input.id;
            label.textContent = String(index + 1);
            input.addEventListener('change', () => toggleSelection(index, input.checked));
            choice.append(input, label);
            selectionRow.append(choice);
            return input;
        });
        const selectAll = makeButton('全选', 'x-select-all');
        const clearAll = makeButton('清空', 'x-clear-all');
        const summary = document.createElement('span');
        summary.className = 'x-selection-summary';
        selectionRow.append(selectAll, clearAll, summary);
        selectionGroup.append(legend, selectionRow);
        toolbar.append(
            makeToolbarRow('x-toolbar-primary', leftBox, actions),
            makeToolbarRow('x-toolbar-controls', settingsBox),
            makeToolbarRow('x-toolbar-selection', selectionGroup, sizeInfo)
        );

        const viewport = document.createElement('div');
        viewport.className = 'x-expand-viewport';
        const stage = document.createElement('div');
        stage.className = 'x-preview-stage';
        const empty = document.createElement('p');
        empty.className = 'x-preview-empty';
        empty.textContent = '选择图片后可复制或下载';
        const unused = document.createElement('section');
        unused.className = 'x-unselected';
        const unusedTitle = document.createElement('h3');
        unusedTitle.textContent = '未选图片';
        const unusedImages = document.createElement('div');
        unusedImages.className = 'x-unselected-images';
        unused.append(unusedTitle, unusedImages);
        viewport.append(stage, empty, unused);

        const imageObserver = typeof IntersectionObserver === 'function'
            ? new IntersectionObserver(observations => {
                for (const observation of observations) {
                    if (!observation.isIntersecting) continue;
                    imageObserver.unobserve(observation.target);
                    void loadPreview(entries[Number(observation.target.dataset.index)]);
                }
            }, { root: viewport, rootMargin: '400px' })
            : null;
        const entries = images.map((url, index) => {
            const button = makeButton('', 'x-preview-item');
            button.dataset.index = String(index);
            button.setAttribute('aria-label', `图片 ${index + 1}`);
            const img = document.createElement('img');
            img.alt = '';
            img.decoding = 'async';
            img.loading = selected.has(index) ? 'eager' : 'lazy';
            img.addEventListener('load', scheduleRender);
            img.addEventListener('error', () => {
                imageCache.invalidate(url);
                img.removeAttribute('src');
                img.alt = '加载失败，请取消后重新选择';
                scheduleRender();
            });
            const number = document.createElement('span');
            number.className = 'x-preview-number';
            number.setAttribute('aria-hidden', 'true');
            number.textContent = String(index + 1);
            button.append(img, number);
            bindClickAndDoubleClick(
                button,
                () => toggleSelection(index, !selected.has(index)),
                () => openEntryLightbox(index),
                clickTimers
            );
            return { button, img, url, loading: false };
        });
        async function loadPreview(entry) {
            if (disposed || entry.loading || entry.img.hasAttribute('src')) return;
            entry.loading = true;
            try {
                const objectURL = await imageCache.getObjectURL(entry.url);
                if (disposed) return;
                entry.img.alt = '';
                entry.img.src = objectURL;
            } catch {
                if (!disposed) entry.img.alt = '加载失败，请取消后重新选择';
            } finally {
                entry.loading = false;
            }
        }

        const status = document.createElement('div');
        status.className = 'x-copy-status';
        status.setAttribute('role', 'status');
        status.setAttribute('aria-live', 'off');
        const progress = document.createElement('progress');
        progress.className = 'x-export-progress';
        progress.setAttribute('aria-label', '生成图片');
        progress.hidden = true;
        status._progress = progress;
        status._updateControls = updateControls;
        toolbar.append(progress);
        overlay.append(toolbar, viewport, status);
        const lightbox = createImageLightbox(overlay, {
            onToggleSelect: item => {
                if (status._exporting) return;
                toggleSelection(item.index, !selected.has(item.index));
            }
        });
        function openEntryLightbox(index) {
            const items = entries.map((entry, itemIndex) => ({
                url: entry.url,
                previewUrl: entry.img.src || '',
                width: entry.img.naturalWidth || 0,
                height: entry.img.naturalHeight || 0,
                label: `图片 ${itemIndex + 1}`,
                index: itemIndex,
                isSelected: () => selected.has(itemIndex),
                getObjectURL: () => imageCache.getObjectURL(entry.url)
            }));
            lightbox.open(items, index);
        }
        document.body.append(overlay);
        overlay.showModal();

        function getCurrentOptions() {
            return { format: fmtSelect.value, quality: Number(qualitySlider.value) / 100,
                scaleMode: scaleSelect.value, layout: layoutInputs.find(input => input.checked).value };
        }
        function updateControls() {
            const busy = Boolean(status._exporting);
            copyButton.disabled = downloadButton.disabled = originalsButton.disabled = busy || !selected.size;
            selectionGroup.disabled = layoutGroup.disabled = busy;
            fmtSelect.disabled = scaleSelect.disabled = autoFitButton.disabled = busy;
            qualitySlider.disabled = busy || fmtSelect.value === 'image/png';
            selectAll.disabled = busy || selected.size === images.length;
            clearAll.disabled = busy || !selected.size;
            entries.forEach(entry => { entry.button.disabled = busy; });
            lightbox.syncSelection(busy);
        }
        function toggleSelection(index, checked) {
            if (status._exporting) return;
            if (checked) selected.add(index); else selected.delete(index);
            checks[index].checked = checked;
            if (checked) { entries[index].img.loading = 'eager'; void loadPreview(entries[index]); }
            render();
        }
        function scheduleRender() {
            if (!overlay.isConnected || renderFrame !== null) return;
            renderFrame = requestAnimationFrame(() => { renderFrame = null; render(); });
        }
        function render() {
            if (!overlay.isConnected) return;
            const options = getCurrentOptions();
            scaleSelect.options[0].textContent = SCALED_LAYOUTS.has(options.layout) ? '100%（排版尺寸）' : '100%（原图）';
            const indexes = images.map((_, index) => index).filter(index => selected.has(index));
            summary.textContent = `已选 ${indexes.length} / ${images.length} 张`;
            qualityLabel.textContent = options.format === 'image/png' ? '无损' : `${Math.round(options.quality * 100)}%`;
            empty.hidden = indexes.length > 0;
            stage.hidden = !indexes.length;
            unused.hidden = indexes.length === images.length;
            const active = document.activeElement;
            let selectedPosition = 0;
            let unusedPosition = 0;
            entries.forEach((entry, index) => {
                const chosen = selected.has(index);
                entry.button.setAttribute('aria-pressed', String(chosen));
                entry.button.setAttribute('aria-description', chosen ? '已选；点击取消' : '未选；点击加入');
                const parent = chosen ? stage : unusedImages;
                const position = chosen ? selectedPosition++ : unusedPosition++;
                if (!chosen) entry.button.removeAttribute('style');
                const sibling = parent.children[position] || null;
                if (sibling !== entry.button) parent.insertBefore(entry.button, sibling);
            });
            if (active?.classList.contains('x-preview-item') && active.isConnected) active.focus({ preventScroll: true });
            updateControls();
            if (!indexes.length) {
                sizeBadge.textContent = '未选择图片';
                sizeBadge.className = 'x-size-badge';
                autoFitButton.hidden = true;
                stage.style.width = stage.style.height = '0px';
                return;
            }
            const sizes = indexes.map(index => ({ width: entries[index].img.naturalWidth || 1000, height: entries[index].img.naturalHeight || 1000 }));
            const plan = planImageLayout(sizes, options.layout);
            const usableWidth = Math.max(1, viewport.clientWidth - (innerWidth < 720 ? 24 : 48));
            const usableHeight = Math.max(160, viewport.clientHeight - 48);
            const scale = options.layout === 'horizontal'
                ? Math.min(1, usableHeight / plan.height)
                : Math.min(1, Math.min(usableWidth, 1200) / plan.width);
            stage.style.width = `${plan.width * scale}px`;
            stage.style.height = `${plan.height * scale}px`;
            plan.placements.forEach((item, offset) => {
                const style = entries[indexes[offset]].button.style;
                style.left = `${item.x * scale}px`; style.top = `${item.y * scale}px`;
                style.width = `${item.width * scale}px`; style.height = `${item.height * scale}px`;
            });
            if (indexes.some(index => !entries[index].img.naturalWidth)) {
                sizeBadge.textContent = '正在读取已选图片尺寸';
                sizeBadge.className = 'x-size-badge';
                autoFitButton.hidden = true;
                return;
            }
            const output = scaleImageLayout(plan, options.scaleMode, options.format);
            const factor = options.format === 'image/png' ? 1.35 : options.format === 'image/webp'
                ? 0.03 + 0.22 * Math.pow(options.quality, 2.5) : 0.04 + 0.30 * Math.pow(options.quality, 2.4);
            const bytes = output.width * output.height * factor;
            const autoNote = options.scaleMode === 'auto' && output.scale < 1
                ? `（已自动缩放至 ${Math.max(1, Math.round(output.scale * 100))}%）` : '';
            sizeBadge.textContent = `预估约 ${formatBytes(bytes)} · ${output.width}×${output.height}${autoNote}`;
            sizeBadge.className = 'x-size-badge';
            const sizeError = getExportSizeError(output, options.format);
            autoFitButton.hidden = !sizeError || options.scaleMode === 'auto';
            if (sizeError) {
                sizeBadge.textContent = sizeError;
                sizeBadge.classList.add('warning');
            }
            sizeBadge.title = sizeError || '文件大小为估算值，各平台的发送限制可能不同';
        }
        selectAll.addEventListener('click', () => {
            images.forEach((_, index) => { selected.add(index); checks[index].checked = true; entries[index].img.loading = 'eager'; void loadPreview(entries[index]); });
            render();
        });
        clearAll.addEventListener('click', () => { selected.clear(); checks.forEach(input => { input.checked = false; }); render(); });
        for (const control of [fmtSelect, qualitySlider, scaleSelect, ...layoutInputs]) {
            control.addEventListener(control === qualitySlider ? 'input' : 'change', () => { saveStoredSettings(getCurrentOptions()); render(); });
        }
        autoFitButton.addEventListener('click', () => {
            if (status._exporting) return;
            scaleSelect.value = 'auto';
            saveStoredSettings(getCurrentOptions());
            render();
        });
        copyButton.addEventListener('click', () => handleCopy(selectedImageUrls(images, selected), copyButton, status, getCurrentOptions, imageCache));
        downloadButton.addEventListener('click', () => handleDownload(selectedImageUrls(images, selected), downloadButton, status, getCurrentOptions, imageCache, () => getPostIdentity(tweet)));
        originalsButton.addEventListener('click', () => handleOriginalDownload(selectedImageUrls(images, selected), originalsButton, status, imageCache, getPostIdentity(tweet)));
        closeButton.addEventListener('click', closeViewer);
        overlay.addEventListener('click', event => event.stopPropagation());
        if (!('closedBy' in HTMLDialogElement.prototype)) {
            const outside = event => {
                const rect = overlay.getBoundingClientRect();
                return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
            };
            let pressedOutside = false;
            overlay.addEventListener('pointerdown', event => { pressedOutside = outside(event); });
            overlay.addEventListener('pointerup', event => { if (pressedOutside && outside(event)) overlay.close(); });
        }
        viewport.addEventListener('wheel', event => {
            if (getCurrentOptions().layout !== 'horizontal' || event.ctrlKey || event.shiftKey || event.deltaX || !event.deltaY ||
                viewport.scrollWidth <= viewport.clientWidth || viewport.scrollHeight > viewport.clientHeight + 1) return;
            const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientWidth : 1;
            const previous = viewport.scrollLeft;
            viewport.scrollLeft += event.deltaY * unit;
            if (viewport.scrollLeft !== previous) event.preventDefault();
        }, { passive: false });
        const resize = new ResizeObserver(scheduleRender);
        resize.observe(viewport);
        function disposeViewer() {
            if (disposed) return;
            disposed = true;
            clearPendingTimers(clickTimers);
            lightbox.dispose();
            resize.disconnect();
            imageObserver?.disconnect();
            if (renderFrame !== null) cancelAnimationFrame(renderFrame);
            entries.forEach(entry => entry.img.removeAttribute('src'));
            imageCache.dispose();
            if (tweet && viewerResources.get(tweet) === imageCache) viewerResources.delete(tweet);
        }
        overlay._dispose = disposeViewer;
        overlay.addEventListener('close', () => { disposeViewer(); overlay.remove(); }, { once: true });
        render();
        entries.forEach((entry, index) => {
            if (selected.has(index) || !imageObserver) void loadPreview(entry);
            else imageObserver.observe(entry.button);
        });
    }


    // ==========================================================
    // 打开博主照片页懒加载查看器
    // ==========================================================
    function openProfileViewer(route) {
        closeViewer();
        syncProfileDom(route);
        const bucket = profileMediaStore.getBucket(route);
        const stored = getStoredSettings();
        const selectedUrls = new Set();
        const exportCache = createImageCache(3);
        const cardByUrl = new Map();
        const previewSizeByUrl = new Map();
        const galleryClickTimers = new Set();
        const collageClickTimers = new Set();
        const initialScrollX = window.scrollX;
        const initialScrollY = window.scrollY;
        let didScrollBackground = false;
        let displayedItems = [];
        let activeTab = 'gallery';
        let lastClickedUrl = '';
        let loadingMore = false;
        let autoPaused = false;
        let cooldownTimer = null;
        let renderFrame = null;
        let disposed = false;
        const waitWakeups = new Set();
        const wakeWaiters = () => {
            for (const wake of [...waitWakeups]) wake();
        };

        const overlay = document.createElement('dialog');
        overlay.id = OVERLAY_ID;
        overlay.lang = 'zh-CN';
        overlay.setAttribute('aria-labelledby', `${OVERLAY_ID}_title`);
        overlay.setAttribute('closedby', 'any');

        function makeButton(text, className) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = text;
            button.className = className;
            return button;
        }
        function makeSelect(id, text, options, value, parent) {
            const group = document.createElement('div');
            group.className = 'x-ctrl-group';
            const label = document.createElement('label');
            label.htmlFor = id;
            label.textContent = text;
            const select = document.createElement('select');
            select.id = id;
            select.className = 'x-select';
            for (const [key, name] of options) {
                const option = document.createElement('option');
                option.value = key;
                option.textContent = name;
                select.append(option);
            }
            select.value = value;
            group.append(label, select);
            parent.append(group);
            return select;
        }

        const toolbar = document.createElement('div');
        toolbar.className = 'x-expand-toolbar';
        const leftBox = document.createElement('div');
        leftBox.className = 'x-toolbar-left';
        const title = document.createElement('h2');
        title.id = `${OVERLAY_ID}_title`;
        title.className = 'x-expand-title';
        title.textContent = `@${route.handle} 的照片`;
        const count = document.createElement('span');
        count.className = 'x-image-count';
        const viewTabs = document.createElement('div');
        viewTabs.className = 'x-view-tabs';
        const galleryTab = makeButton('图库浏览', 'x-view-tab');
        const collageTab = makeButton('拼图预览', 'x-view-tab');
        viewTabs.append(galleryTab, collageTab);
        leftBox.append(title, count, makeToolbarDivider(), viewTabs);

        const settingsBox = document.createElement('div');
        settingsBox.className = 'x-toolbar-settings';
        const fmtSelect = makeSelect('x-format-select', '格式', [['image/jpeg', 'JPEG'], ['image/png', 'PNG'], ['image/webp', 'WebP']], stored.format, settingsBox);
        const qualityGroup = document.createElement('div');
        qualityGroup.className = 'x-ctrl-group';
        const qualityName = document.createElement('label');
        qualityName.htmlFor = 'x-quality-slider';
        qualityName.textContent = '质量';
        const qualitySlider = document.createElement('input');
        qualitySlider.type = 'range';
        qualitySlider.id = 'x-quality-slider';
        qualitySlider.className = 'x-slider';
        qualitySlider.min = '30';
        qualitySlider.max = '100';
        qualitySlider.step = '5';
        qualitySlider.value = String(Math.round(stored.quality * 100));
        const qualityLabel = document.createElement('span');
        qualityLabel.className = 'x-quality-val';
        qualityGroup.append(qualityName, qualitySlider, qualityLabel);
        settingsBox.append(qualityGroup);
        const scaleSelect = makeSelect('x-scale-select', '尺寸', [
            ['1', '100%（原图）'], ['auto', '自动适配上限'], ['0.75', '75%'], ['0.5', '50%'], ['0.25', '25%'],
            ['max-w-3840', '限宽 3840 px'], ['max-w-2560', '限宽 2560 px'],
            ['max-1440', '限高 1440 px'], ['max-1080', '限高 1080 px']
        ], stored.scaleMode, settingsBox);

        settingsBox.append(makeToolbarDivider());
        const layoutGroup = document.createElement('fieldset');
        layoutGroup.className = 'x-layout-group';
        const layoutLegend = document.createElement('legend');
        layoutLegend.className = 'x-sr-only';
        layoutLegend.textContent = '排版';
        const layoutLabel = document.createElement('span');
        layoutLabel.className = 'x-field-label';
        layoutLabel.setAttribute('aria-hidden', 'true');
        layoutLabel.textContent = '排版';
        const layoutOptions = document.createElement('div');
        layoutOptions.className = 'x-layout-options';
        const layoutInputs = IMAGE_LAYOUTS.map(mode => {
            const choice = document.createElement('div');
            choice.className = 'x-layout-choice';
            const input = document.createElement('input');
            input.type = 'radio';
            input.name = 'x-image-layout';
            input.id = `x-layout-${mode.id}`;
            input.value = mode.id;
            input.checked = mode.id === stored.layout;
            const label = document.createElement('label');
            label.htmlFor = input.id;
            label.textContent = mode.label;
            choice.append(input, label);
            layoutOptions.append(choice);
            return input;
        });
        layoutGroup.append(layoutLegend, layoutLabel, layoutOptions);
        settingsBox.append(layoutGroup);

        const sizeInfo = document.createElement('div');
        sizeInfo.className = 'x-size-info';
        const sizeBadge = document.createElement('div');
        sizeBadge.className = 'x-size-badge';
        const autoFitButton = makeButton('一键适配上限', 'x-auto-fit-button');
        autoFitButton.hidden = true;
        sizeInfo.append(sizeBadge, autoFitButton);

        const actions = document.createElement('div');
        actions.className = 'x-expand-actions';
        const copyButton = makeButton('复制所选', 'x-copy-button');
        const downloadButton = makeButton('下载所选', 'x-download-button');
        const originalsButton = makeButton('下载原图', 'x-originals-button');
        const closeButton = makeButton('关闭', 'x-expand-close');
        closeButton.autofocus = true;
        actions.append(copyButton, downloadButton, originalsButton, closeButton);

        const profileBar = document.createElement('div');
        profileBar.className = 'x-profile-bar';
        const selectAllButton = makeButton('全选已加载', 'x-select-all');
        const clearAllButton = makeButton('清空', 'x-clear-all');
        const topLoadMoreButton = makeButton('加载更多', 'x-load-more');
        const summary = document.createElement('span');
        summary.className = 'x-selection-summary';
        profileBar.append(selectAllButton, clearAllButton, topLoadMoreButton, summary);

        const status = document.createElement('div');
        status.className = 'x-copy-status';
        status.setAttribute('role', 'status');
        status.setAttribute('aria-live', 'off');
        const progress = document.createElement('progress');
        progress.className = 'x-export-progress';
        progress.setAttribute('aria-label', '生成或下载图片');
        progress.hidden = true;
        status._progress = progress;
        status._updateControls = updateControls;

        toolbar.append(
            makeToolbarRow('x-toolbar-primary', leftBox, actions),
            makeToolbarRow('x-toolbar-controls', settingsBox),
            makeToolbarRow('x-toolbar-selection', profileBar, sizeInfo),
            progress
        );

        const viewport = document.createElement('div');
        viewport.className = 'x-expand-viewport';
        const galleryGrid = document.createElement('div');
        galleryGrid.className = 'x-gallery-grid';
        const galleryFooter = document.createElement('div');
        galleryFooter.className = 'x-gallery-footer';
        const sentinel = document.createElement('div');
        sentinel.className = 'x-gallery-sentinel';
        sentinel.setAttribute('aria-hidden', 'true');
        const footerText = document.createElement('span');
        const footerLoadMoreButton = makeButton('加载更多', 'x-gallery-load-more');
        galleryFooter.append(sentinel, footerText, footerLoadMoreButton);

        const stage = document.createElement('div');
        stage.className = 'x-preview-stage';
        stage.hidden = true;
        const empty = document.createElement('p');
        empty.className = 'x-preview-empty';
        empty.textContent = '请先在“图库浏览”中选择至少 1 张照片';
        empty.hidden = true;
        viewport.append(galleryGrid, galleryFooter, stage, empty);

        overlay.append(toolbar, viewport, status);
        const lightbox = createImageLightbox(overlay, {
            onToggleSelect: item => {
                if (status._exporting) return;
                setCardSelected(item.url, !selectedUrls.has(item.url));
                renderStatusAndCollage();
            }
        });
        function buildLightboxItems(list) {
            return list.map((entry, idx) => ({
                url: entry.url,
                previewUrl: entry.previewUrl,
                width: entry.width || previewSizeByUrl.get(entry.url)?.width || 0,
                height: entry.height || previewSizeByUrl.get(entry.url)?.height || 0,
                label: `照片 ${idx + 1}`,
                postUrl: /^\d{1,21}$/.test(entry.postId)
                    ? `https://x.com/${encodeURIComponent(entry.userId || route.handle)}/status/${entry.postId}`
                    : '',
                isSelected: () => selectedUrls.has(entry.url)
            }));
        }
        document.body.append(overlay);
        overlay.showModal();

        let sentinelVisible = false;
        function activateCardImage(record) {
            if (!record || record.img.hasAttribute('src')) return;
            record.img.loading = 'eager';
            record.img.alt = '';
            record.img.src = record.item.previewUrl;
            galleryObserver?.unobserve(record.card);
        }

        const galleryObserver = typeof IntersectionObserver === 'function'
            ? new IntersectionObserver(observations => {
                for (const observation of observations) {
                    if (!observation.isIntersecting) continue;
                    const url = observation.target.dataset.url;
                    const record = url && cardByUrl.get(url);
                    if (record) activateCardImage(record);
                }
            }, { root: viewport, rootMargin: '600px' })
            : null;

        function loadVisibleCards() {
            const vpRect = viewport.getBoundingClientRect();
            const hasViewport = vpRect.height > 0;
            for (let i = 0; i < displayedItems.length; i++) {
                const record = cardByUrl.get(displayedItems[i].url);
                if (!record || record.img.hasAttribute('src')) continue;
                if (!hasViewport) {
                    if (i < 18) activateCardImage(record);
                    continue;
                }
                const rect = record.card.getBoundingClientRect();
                if (rect.height > 0 && rect.top <= vpRect.bottom + 400 && rect.bottom >= vpRect.top - 400) {
                    activateCardImage(record);
                }
            }
        }

        const sentinelObserver = typeof IntersectionObserver === 'function'
            ? new IntersectionObserver(observations => {
                sentinelVisible = observations.some(entry => entry.isIntersecting);
                if (sentinelVisible && activeTab === 'gallery' && !loadingMore && !autoPaused && !bucket.reachedEnd && !status._exporting) {
                    void requestLoadMore(true);
                }
            }, { root: viewport, rootMargin: '250px' })
            : null;

        function getCurrentOptions() {
            return {
                format: fmtSelect.value,
                quality: Number(qualitySlider.value) / 100,
                scaleMode: scaleSelect.value,
                layout: layoutInputs.find(input => input.checked).value
            };
        }

        function getSelectedItems() {
            return displayedItems.filter(item => selectedUrls.has(item.url));
        }

        function ensureCard(item) {
            let record = cardByUrl.get(item.url);
            if (record) {
                record.item = item;
                const metaText = item.width > 0 && item.height > 0 ? `${item.width}×${item.height}` : '';
                if (record.meta.textContent !== metaText) {
                    record.meta.textContent = metaText;
                    record.meta.hidden = !metaText;
                }
                return record;
            }
            const card = document.createElement('div');
            card.className = 'x-gallery-card';
            card.dataset.url = item.url;
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'x-gallery-select';
            button.setAttribute('aria-pressed', 'false');
            const img = document.createElement('img');
            img.alt = '';
            img.decoding = 'async';
            img.loading = 'lazy';
            img.addEventListener('load', () => {
                if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                    previewSizeByUrl.set(item.url, { width: img.naturalWidth, height: img.naturalHeight });
                    if (selectedUrls.has(item.url)) scheduleRender();
                }
            });
            img.addEventListener('error', () => {
                img.removeAttribute('src');
                img.alt = '预览加载失败，导出仍会尝试原图';
            });
            button.append(img);
            const number = document.createElement('span');
            number.className = 'x-preview-number';
            number.setAttribute('aria-hidden', 'true');
            const check = document.createElement('span');
            check.className = 'x-gallery-check';
            check.setAttribute('aria-hidden', 'true');
            check.textContent = '✓';
            const meta = document.createElement('span');
            meta.className = 'x-gallery-meta';
            meta.setAttribute('aria-hidden', 'true');
            const metaText = item.width > 0 && item.height > 0 ? `${item.width}×${item.height}` : '';
            meta.textContent = metaText;
            meta.hidden = !metaText;
            card.append(button, number, check, meta);
            if (/^\d{1,21}$/.test(item.postId)) {
                const source = document.createElement('a');
                source.className = 'x-gallery-source';
                source.href = `https://x.com/${encodeURIComponent(item.userId || route.handle)}/status/${item.postId}`;
                source.target = '_blank';
                source.rel = 'noopener noreferrer';
                source.textContent = '原帖';
                source.title = '在新标签页打开原帖';
                source.addEventListener('click', event => event.stopPropagation());
                card.append(source);
            }
            bindClickAndDoubleClick(
                button,
                event => {
                    if (status._exporting) return;
                    const currentIndex = displayedItems.findIndex(entry => entry.url === item.url);
                    if (currentIndex < 0) return;
                    const nextChecked = !selectedUrls.has(item.url);
                    const anchorIndex = event.shiftKey && lastClickedUrl
                        ? displayedItems.findIndex(entry => entry.url === lastClickedUrl)
                        : -1;
                    if (anchorIndex >= 0) {
                        const start = Math.min(anchorIndex, currentIndex);
                        const end = Math.max(anchorIndex, currentIndex);
                        for (let i = start; i <= end; i++) {
                            setCardSelected(displayedItems[i].url, nextChecked);
                        }
                    } else {
                        setCardSelected(item.url, nextChecked);
                    }
                    lastClickedUrl = item.url;
                    renderStatusAndCollage();
                },
                () => {
                    const currentIndex = displayedItems.findIndex(entry => entry.url === item.url);
                    if (currentIndex >= 0) lightbox.open(buildLightboxItems(displayedItems), currentIndex);
                },
                galleryClickTimers
            );
            record = { card, button, img, number, meta, item, index: -1 };
            cardByUrl.set(item.url, record);
            return record;
        }

        function setCardSelected(url, checked) {
            if (checked) selectedUrls.add(url);
            else selectedUrls.delete(url);
            const record = cardByUrl.get(url);
            if (!record) return;
            record.card.dataset.selected = String(checked);
            record.button.setAttribute('aria-pressed', String(checked));
            record.button.setAttribute('aria-description', checked ? '已选；点击取消' : '未选；点击加入');
        }

        function syncGalleryFromBucket() {
            const nextItems = bucket.items.slice();
            let prefixMatch = true;
            for (let i = 0; i < displayedItems.length; i++) {
                if (nextItems[i]?.url !== displayedItems[i].url) {
                    prefixMatch = false;
                    break;
                }
            }
            displayedItems = nextItems;
            if (prefixMatch) {
                const start = galleryGrid.children.length;
                for (let i = 0; i < start; i++) ensureCard(displayedItems[i]);
                for (let i = start; i < displayedItems.length; i++) {
                    const record = ensureCard(displayedItems[i]);
                    record.index = i;
                    record.number.textContent = String(i + 1);
                    record.button.setAttribute('aria-label', `照片 ${i + 1}`);
                    setCardSelected(displayedItems[i].url, selectedUrls.has(displayedItems[i].url));
                    galleryGrid.append(record.card);
                    if (!record.img.hasAttribute('src')) {
                        if (galleryObserver) galleryObserver.observe(record.card);
                        else activateCardImage(record);
                    }
                }
            } else {
                const validUrls = new Set(displayedItems.map(item => item.url));
                for (const url of [...selectedUrls]) {
                    if (!validUrls.has(url)) selectedUrls.delete(url);
                }
                for (let i = 0; i < displayedItems.length; i++) {
                    const record = ensureCard(displayedItems[i]);
                    if (record.index !== i) {
                        record.index = i;
                        record.number.textContent = String(i + 1);
                        record.button.setAttribute('aria-label', `照片 ${i + 1}`);
                    }
                    setCardSelected(displayedItems[i].url, selectedUrls.has(displayedItems[i].url));
                    const sibling = galleryGrid.children[i] || null;
                    if (sibling !== record.card) galleryGrid.insertBefore(record.card, sibling);
                    if (!record.img.hasAttribute('src')) {
                        if (galleryObserver) galleryObserver.observe(record.card);
                        else activateCardImage(record);
                    }
                }
                while (galleryGrid.children.length > displayedItems.length) {
                    galleryGrid.lastElementChild.remove();
                }
            }
            loadVisibleCards();
            renderStatusAndCollage();
        }

        function updateControls() {
            const busy = Boolean(status._exporting);
            const hasSelection = selectedUrls.size > 0;
            const loadDisabled = busy || loadingMore || (bucket.hasApiData && bucket.reachedEnd);
            copyButton.disabled = downloadButton.disabled = originalsButton.disabled = busy || !hasSelection;
            galleryTab.disabled = collageTab.disabled = busy;
            layoutGroup.disabled = busy;
            fmtSelect.disabled = scaleSelect.disabled = autoFitButton.disabled = busy;
            qualitySlider.disabled = busy || fmtSelect.value === 'image/png';
            selectAllButton.disabled = busy || !displayedItems.length || selectedUrls.size === displayedItems.length;
            clearAllButton.disabled = busy || !hasSelection;
            topLoadMoreButton.disabled = footerLoadMoreButton.disabled = loadDisabled;
            const loadText = loadingMore ? '加载中...' : (bucket.hasApiData && bucket.reachedEnd) ? '已全部加载' : autoPaused ? '重试加载' : '加载更多';
            topLoadMoreButton.textContent = footerLoadMoreButton.textContent = loadText;
            for (const record of cardByUrl.values()) record.button.disabled = busy;
            lightbox.syncSelection(busy);
        }

        function renderCollage(selectedItems, options) {
            clearPendingTimers(collageClickTimers);
            stage.textContent = '';
            if (!selectedItems.length) {
                stage.hidden = true;
                empty.hidden = false;
                return;
            }
            empty.hidden = true;
            stage.hidden = false;
            const sizes = selectedItems.map(item => {
                if (item.width > 0 && item.height > 0) return { width: item.width, height: item.height };
                const preview = previewSizeByUrl.get(item.url);
                return preview || { width: 1000, height: 1000 };
            });
            const plan = planImageLayout(sizes, options.layout);
            const usableWidth = Math.max(1, viewport.clientWidth - (innerWidth < 720 ? 24 : 48));
            const usableHeight = Math.max(160, viewport.clientHeight - 48);
            const scale = options.layout === 'horizontal'
                ? Math.min(1, usableHeight / plan.height)
                : Math.min(1, Math.min(usableWidth, 1200) / plan.width);
            stage.style.width = `${plan.width * scale}px`;
            stage.style.height = `${plan.height * scale}px`;
            const fragment = document.createDocumentFragment();
            plan.placements.forEach((rect, offset) => {
                const item = selectedItems[offset];
                const tile = makeButton('', 'x-preview-item');
                tile.setAttribute('aria-pressed', 'true');
                tile.setAttribute('aria-label', `已选照片 ${offset + 1}，点击移出`);
                tile.style.left = `${rect.x * scale}px`;
                tile.style.top = `${rect.y * scale}px`;
                tile.style.width = `${rect.width * scale}px`;
                tile.style.height = `${rect.height * scale}px`;
                const img = document.createElement('img');
                img.alt = '';
                img.decoding = 'async';
                img.src = item.previewUrl;
                img.addEventListener('load', () => {
                    if (img.naturalWidth > 0 && img.naturalHeight > 0 && !previewSizeByUrl.has(item.url)) {
                        previewSizeByUrl.set(item.url, { width: img.naturalWidth, height: img.naturalHeight });
                        scheduleRender();
                    }
                });
                const badge = document.createElement('span');
                badge.className = 'x-preview-number';
                badge.setAttribute('aria-hidden', 'true');
                badge.textContent = String(offset + 1);
                tile.append(img, badge);
                bindClickAndDoubleClick(
                    tile,
                    () => {
                        if (status._exporting) return;
                        setCardSelected(item.url, false);
                        renderStatusAndCollage();
                    },
                    () => {
                        lightbox.open(buildLightboxItems(selectedItems), offset);
                    },
                    collageClickTimers
                );
                fragment.append(tile);
            });
            stage.append(fragment);
        }

        function renderStatusAndCollage() {
            if (disposed || !overlay.isConnected) return;
            const options = getCurrentOptions();
            scaleSelect.options[0].textContent = SCALED_LAYOUTS.has(options.layout) ? '100%（排版尺寸）' : '100%（原图）';
            qualityLabel.textContent = options.format === 'image/png' ? '无损' : `${Math.round(options.quality * 100)}%`;
            const stateSuffix = loadingMore || bucket.inFlight > 0 ? ' · 加载中…' : (bucket.hasApiData && bucket.reachedEnd) ? ' · 已全部加载' : '';
            count.textContent = `已加载 ${displayedItems.length} 张${stateSuffix}`;
            summary.textContent = `已选 ${selectedUrls.size} 张 · 单击选择，双击看原图，Shift 连选`;
            galleryTab.setAttribute('aria-pressed', String(activeTab === 'gallery'));
            collageTab.setAttribute('aria-pressed', String(activeTab === 'collage'));
            collageTab.textContent = selectedUrls.size ? `拼图预览（${selectedUrls.size}）` : '拼图预览';
            const inGallery = activeTab === 'gallery';
            galleryGrid.hidden = !inGallery;
            galleryFooter.hidden = !inGallery;
            if (inGallery) {
                stage.hidden = true;
                empty.hidden = true;
                footerText.textContent = loadingMore || bucket.inFlight > 0
                    ? `正在懒加载更多照片（当前 ${displayedItems.length} 张）…`
                    : (bucket.hasApiData && bucket.reachedEnd)
                        ? `已全部加载，共 ${displayedItems.length} 张照片`
                        : autoPaused
                            ? (displayedItems.length ? '暂未发现更多照片，可点击下方按钮重试加载' : '暂未读取到照片，请确认已登录后点击重试加载')
                            : '向下滚动将自动懒加载更多照片';
            }
            const selectedItems = getSelectedItems();
            if (!inGallery) renderCollage(selectedItems, options);
            updateControls();
            if (!selectedItems.length) {
                sizeBadge.textContent = '选择照片后可复制、拼图或打包下载原图';
                sizeBadge.className = 'x-size-badge';
                sizeBadge.title = '';
                autoFitButton.hidden = true;
                return;
            }
            const hasExactSizes = selectedItems.every(item => item.width > 0 && item.height > 0);
            if (!hasExactSizes) {
                sizeBadge.textContent = `已选 ${selectedItems.length} 张（导出时按原图实际尺寸计算）`;
                sizeBadge.className = 'x-size-badge';
                sizeBadge.title = '下载原图不受拼图尺寸限制';
                autoFitButton.hidden = true;
                return;
            }
            const plan = planImageLayout(selectedItems.map(item => ({ width: item.width, height: item.height })), options.layout);
            const output = scaleImageLayout(plan, options.scaleMode, options.format);
            const factor = options.format === 'image/png' ? 1.35 : options.format === 'image/webp'
                ? 0.03 + 0.22 * Math.pow(options.quality, 2.5) : 0.04 + 0.30 * Math.pow(options.quality, 2.4);
            const bytes = output.width * output.height * factor;
            const autoNote = options.scaleMode === 'auto' && output.scale < 1
                ? `（已自动缩放至 ${Math.max(1, Math.round(output.scale * 100))}%）` : '';
            sizeBadge.textContent = `拼图预估约 ${formatBytes(bytes)} · ${output.width}×${output.height}${autoNote}`;
            sizeBadge.className = 'x-size-badge';
            const sizeError = getExportSizeError(output, options.format);
            autoFitButton.hidden = !sizeError || options.scaleMode === 'auto';
            if (sizeError) {
                sizeBadge.textContent = `${sizeError}（下载原图不受此限）`;
                sizeBadge.classList.add('warning');
            }
            sizeBadge.title = sizeError || '文件大小为估算值，下载原图会保留原始文件并打包为 ZIP';
        }

        function scheduleRender() {
            if (disposed || !overlay.isConnected || renderFrame !== null) return;
            renderFrame = requestAnimationFrame(() => {
                renderFrame = null;
                renderStatusAndCollage();
            });
        }

        function waitForSignal(timeoutMs, predicate) {
            if (disposed || predicate()) return Promise.resolve();
            return new Promise(resolve => {
                const done = () => {
                    clearTimeout(timer);
                    waitWakeups.delete(check);
                    resolve();
                };
                const check = () => { if (disposed || predicate()) done(); };
                const timer = setTimeout(done, timeoutMs);
                waitWakeups.add(check);
            });
        }

        async function requestLoadMore(isAuto = false) {
            if (disposed || loadingMore) return;
            if (isAuto && (autoPaused || bucket.reachedEnd || activeTab !== 'gallery' || status._exporting)) return;
            if (!isAuto) {
                autoPaused = false;
                if (!bucket.hasApiData) bucket.reachedEnd = false;
            }
            loadingMore = true;
            clearTimeout(cooldownTimer);
            renderStatusAndCollage();
            const startCount = bucket.items.length;
            let stalledRounds = 0;
            try {
                for (let attempt = 0; attempt < 4; attempt++) {
                    if (disposed || (bucket.hasApiData && bucket.reachedEnd)) break;
                    if (bucket.inFlight > 0) {
                        await waitForSignal(12000, () => bucket.inFlight === 0);
                        if (disposed) break;
                        syncProfileDom(route);
                        if (bucket.items.length > startCount || (bucket.hasApiData && bucket.reachedEnd)) break;
                    }
                    const doc = document.documentElement;
                    const beforeHeight = doc.scrollHeight;
                    const maxY = Math.max(0, beforeHeight - window.innerHeight);
                    didScrollBackground = true;
                    if (window.scrollY >= maxY - 2 && maxY > 0) {
                        window.scrollTo(0, Math.max(0, maxY - 240));
                        await new Promise(resolve => requestAnimationFrame(resolve));
                        if (disposed) break;
                    }
                    window.scrollTo(0, doc.scrollHeight);
                    window.dispatchEvent(new Event('scroll'));
                    await waitForSignal(1600, () => bucket.items.length > startCount || bucket.inFlight > 0 || bucket.reachedEnd);
                    if (disposed) break;
                    if (bucket.inFlight > 0) {
                        await waitForSignal(12000, () => bucket.inFlight === 0);
                        if (disposed) break;
                    }
                    syncProfileDom(route);
                    if (bucket.items.length > startCount) {
                        await waitForSignal(80, () => false);
                        break;
                    }
                    if (bucket.hasApiData && bucket.reachedEnd) break;
                    if (doc.scrollHeight <= beforeHeight) {
                        if (++stalledRounds >= 2) break;
                    } else {
                        stalledRounds = 0;
                    }
                }
                if (!disposed && bucket.items.length === startCount && !(bucket.hasApiData && bucket.reachedEnd)) {
                    autoPaused = true;
                }
            } finally {
                loadingMore = false;
                if (!disposed) {
                    syncGalleryFromBucket();
                    if (sentinelVisible && activeTab === 'gallery' && !autoPaused && !(bucket.hasApiData && bucket.reachedEnd) && !status._exporting &&
                        sentinel.getBoundingClientRect().top <= viewport.getBoundingClientRect().bottom + 250) {
                        cooldownTimer = setTimeout(() => { void requestLoadMore(true); }, 350);
                    }
                }
            }
        }

        const unsubscribe = profileMediaStore.subscribe(route, () => {
            if (disposed) return;
            syncGalleryFromBucket();
            wakeWaiters();
        });

        galleryTab.addEventListener('click', () => {
            if (status._exporting || activeTab === 'gallery') return;
            activeTab = 'gallery';
            renderStatusAndCollage();
            loadVisibleCards();
        });
        collageTab.addEventListener('click', () => {
            if (status._exporting || activeTab === 'collage') return;
            activeTab = 'collage';
            renderStatusAndCollage();
        });
        selectAllButton.addEventListener('click', () => {
            if (status._exporting) return;
            for (const item of displayedItems) setCardSelected(item.url, true);
            renderStatusAndCollage();
        });
        clearAllButton.addEventListener('click', () => {
            if (status._exporting) return;
            for (const item of displayedItems) setCardSelected(item.url, false);
            selectedUrls.clear();
            lastClickedUrl = '';
            renderStatusAndCollage();
        });
        topLoadMoreButton.addEventListener('click', () => { void requestLoadMore(false); });
        footerLoadMoreButton.addEventListener('click', () => { void requestLoadMore(false); });
        for (const control of [fmtSelect, qualitySlider, scaleSelect, ...layoutInputs]) {
            control.addEventListener(control === qualitySlider ? 'input' : 'change', () => {
                saveStoredSettings(getCurrentOptions());
                renderStatusAndCollage();
            });
        }
        autoFitButton.addEventListener('click', () => {
            if (status._exporting) return;
            scaleSelect.value = 'auto';
            saveStoredSettings(getCurrentOptions());
            renderStatusAndCollage();
        });
        copyButton.addEventListener('click', () => handleCopy(getSelectedItems().map(item => item.url), copyButton, status, getCurrentOptions, exportCache));
        downloadButton.addEventListener('click', () => {
            const items = getSelectedItems();
            return handleDownload(items.map(item => item.url), downloadButton, status, getCurrentOptions, exportCache, () => buildCollageIdentity(items, route.handle));
        });
        originalsButton.addEventListener('click', () => handleOriginalDownload(
            getSelectedItems(),
            originalsButton,
            status,
            null,
            { userId: route.handle, postId: 'media', archiveName: `${route.handle}-photos.zip` }
        ));
        closeButton.addEventListener('click', closeViewer);
        overlay.addEventListener('click', event => event.stopPropagation());
        const resize = new ResizeObserver(scheduleRender);
        resize.observe(viewport);

        function disposeViewer() {
            if (disposed) return;
            disposed = true;
            clearPendingTimers(galleryClickTimers);
            clearPendingTimers(collageClickTimers);
            lightbox.dispose();
            clearTimeout(cooldownTimer);
            unsubscribe();
            wakeWaiters();
            resize.disconnect();
            galleryObserver?.disconnect();
            sentinelObserver?.disconnect();
            if (renderFrame !== null) cancelAnimationFrame(renderFrame);
            status._activeDownloadCache?.dispose();
            exportCache.dispose();
            if (didScrollBackground) window.scrollTo(initialScrollX, initialScrollY);
        }
        overlay._dispose = disposeViewer;
        overlay.addEventListener('close', () => { disposeViewer(); overlay.remove(); }, { once: true });

        syncGalleryFromBucket();
        sentinelObserver?.observe(sentinel);
        if (!displayedItems.length) void requestLoadMore(true);
    }

    // ==========================================================
    // 关闭查看器
    // ==========================================================
    function closeViewer() {
        const overlay = document.getElementById(OVERLAY_ID);
        if (!overlay) return;
        overlay._dispose?.();

        if (overlay.open) overlay.close();
        overlay.remove();
    }

    // ==========================================================
    // 扫描 Tweet
    // ==========================================================
    function queueTweets(root) {
        if (root.matches?.(TWEET_SELECTOR)) pendingTweets.add(root);
        for (const tweet of root.querySelectorAll?.(TWEET_SELECTOR) || []) {
            pendingTweets.add(tweet);
        }
        if (scanScheduled || !pendingTweets.size) return;
        scanScheduled = true;
        flushTweets();
    }

    async function yieldToMain() {
        if (typeof globalThis.scheduler?.yield === 'function') {
            await globalThis.scheduler.yield();
        } else {
            await new Promise(resolve => setTimeout(resolve, 0));
        }
    }

    async function flushTweets() {
        try {
            while (pendingTweets.size) {
                await new Promise((resolve, reject) => requestAnimationFrame(() => {
                    try {
                        const deadline = performance.now() + 8;
                        let count = 0;
                        for (const tweet of pendingTweets) {
                            pendingTweets.delete(tweet);
                            if (tweet.isConnected) addButton(tweet);
                            if (++count >= 20 || performance.now() >= deadline) break;
                        }
                        resolve();
                    } catch (error) {
                        reject(error);
                    }
                }));
                if (pendingTweets.size) await yieldToMain();
            }
        } catch (error) {
            console.warn('[X轮播展开] 添加展开按钮失败:', error);
        } finally {
            scanScheduled = false;
            if (pendingTweets.size) queueTweets(document.createDocumentFragment());
        }
    }

    function startApp() {
        injectStyle();
        const scheduleSearchLayout = initSearchLayout();
        const scheduleProfileButton = initProfileMediaButton();
        initLayoutControls(scheduleSearchLayout);
        queueTweets(document);
        // 仅检查新增或内部变化的推文与博主照片页，忽略脚本自己的界面更新。
        new MutationObserver(mutations => {
            let profileChanged = false;
            for (const mutation of mutations) {
                if (mutation.target.closest?.('#' + OVERLAY_ID + ', #' + PROFILE_BUTTON_ID + ', .' + BUTTON_CLASS + ', .' + MEDIA_BUTTON_CLASS)) continue;
                profileChanged = true;
                const tweet = mutation.target.closest?.(TWEET_SELECTOR);
                if (tweet) queueTweets(tweet);
                for (const node of mutation.addedNodes) {
                    if (node.nodeType !== 1 || node.matches('.' + BUTTON_CLASS + ', .' + MEDIA_BUTTON_CLASS + ', #' + OVERLAY_ID + ', #' + PROFILE_BUTTON_ID)) continue;
                    queueTweets(node);
                }
            }
            if (profileChanged) scheduleProfileButton();
        }).observe(document.body, { childList: true, subtree: true });
        console.log(`[X轮播展开] v${VERSION} 已启动 (支持博主照片页懒加载/格式选择/压缩调节/体积预估)`);
    }

    // ==========================================================
    // 初始化执行
    // ==========================================================
    installProfileMediaObserver();
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', startApp, { once: true });
    } else {
        startApp();
    }
})();
