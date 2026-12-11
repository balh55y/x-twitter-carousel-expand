import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../x-twitter-carousel-expand.user.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const marker = '    // ==========================================================\n    // 初始化执行';
assert.ok(source.includes(marker), 'Initialization marker missing');
const testSource = source.slice(0, source.indexOf(marker)) +
    'globalThis.api = { createImageCache, combineImages, planImageLayout, scaleImageLayout, getExportSizeError, selectedImageUrls, getStoredSettings, saveStoredSettings, copyToClipboard, yieldToMain, resolveContentWidthState, initLayoutControls };})();';

function harness({ failAt = -1, encodeFailure = false, deniedStorage = false, scheduler, dimensions = {}, drawFailure = false, encodedDimensions, encodedDecodeFailure = false } = {}) {
    const state = { closed: [], draws: [], canvas: null, requests: 0, urls: [], decoded: 0, active: 0, maxActive: 0 };
    const values = new Map();
    const encodedSizes = new WeakMap();
    const context = {
        console, Blob, setTimeout, clearTimeout, performance: { now: () => 100 },
        Map, Set, URL, scheduler,
        MutationObserver: class { observe() {} },
        document: {
            body: {},
            createElement(tag) {
                assert.equal(tag, 'canvas');
                state.canvas = {
                    width: 0, height: 0,
                    getContext: () => ({ fillRect() {}, drawImage: (...args) => { if (drawFailure) throw new Error('draw failed'); state.draws.push(args.slice(1)); } }),
                    toBlob(callback, type) {
                        if (encodeFailure) { callback(null); return; }
                        const blob = new Blob(['encoded'], { type });
                        encodedSizes.set(blob, encodedDimensions || { width: this.width, height: this.height });
                        callback(blob);
                    }
                };
                return state.canvas;
            }
        },
        GM_xmlhttpRequest(options) {
            state.urls.push(options.url);
            const index = state.requests++;
            if (index === failAt) options.onerror();
            else options.onload({ status: 200, response: new Blob([options.url]) });
        },
        async createImageBitmap(blob) {
            const id = ++state.decoded;
            if (encodedSizes.has(blob)) {
                assert.equal(state.canvas.width, 1, 'release canvas before validating encoded file');
                assert.equal(state.canvas.height, 1);
                if (encodedDecodeFailure) throw new Error('decode failed');
            }
            const size = encodedSizes.get(blob) || dimensions[await blob.text()] || { width: 3, height: 4 };
            state.active++;
            state.maxActive = Math.max(state.maxActive, state.active);
            return { ...size, close() { state.closed.push(id); state.active--; } };
        }
    };
    Object.defineProperty(context, 'localStorage', { get() {
        if (deniedStorage) throw new Error('Storage denied');
        return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
    } });
    vm.createContext(context);
    vm.runInContext(testSource, context);
    return { api: context.api, context, state, values };
}

const options = { format: 'image/png', quality: 0.85, scaleMode: '0.5' };

test('scaled tiles meet at rounded cumulative boundaries and resources are released', async () => {
    const { api, state } = harness();
    const output = await api.combineImages(['a', 'b', 'c'], options);
    assert.equal(output.width, 5);
    assert.equal(output.height, 2);
    assert.deepEqual(state.draws.map(([x, , width]) => [x, width]), [[0, 2], [2, 1], [3, 2]]);
    assert.equal(state.closed.length, 7);
    assert.equal(state.active, 0);
    assert.equal(state.maxActive, 1);
    assert.equal(state.canvas.width, 1);
    assert.equal(state.canvas.height, 1);
});

test('a later failed image download releases earlier decoded bitmaps', async () => {
    const { api, state } = harness({ failAt: 1 });
    await assert.rejects(api.combineImages(['a', 'b'], options), /网络错误/);
    assert.equal(state.closed.length, 1);
});

test('failed encoding releases every bitmap and resets canvas memory', async () => {
    const { api, state } = harness({ encodeFailure: true });
    await assert.rejects(api.combineImages(['a', 'b'], options), /图片编码失败/);
    assert.equal(state.closed.length, 4);
    assert.equal(state.active, 0);
    assert.equal(state.canvas.width, 1);
    assert.equal(state.canvas.height, 1);
});

test('invalid stored values fall back to valid export settings', () => {
    const { api, values } = harness();
    values.set('__x_carousel_format_v6__', '<invalid>');
    values.set('__x_carousel_quality_v6__', 'NaN');
    values.set('__x_carousel_scale_v6__', 'javascript:invalid');
    const settings = api.getStoredSettings();
    assert.equal(settings.format, 'image/jpeg');
    assert.equal(settings.quality, 0.85);
    assert.equal(settings.scaleMode, '1');
});

test('export settings remain usable when browser storage is denied', () => {
    const { api } = harness({ deniedStorage: true });
    api.saveStoredSettings({ format: 'image/webp', quality: 0.6, scaleMode: '0.75' });
    const settings = api.getStoredSettings();
    assert.equal(settings.format, 'image/webp');
    assert.equal(settings.quality, 0.6);
    assert.equal(settings.scaleMode, '0.75');
});

test('yield uses native scheduler when present and timer fallback otherwise', async () => {
    let nativeCalls = 0;
    const native = harness({ scheduler: { yield: async () => { nativeCalls++; } } });
    await native.api.yieldToMain();
    assert.equal(nativeCalls, 1);
    await harness().api.yieldToMain();
});

test('PNG clipboard fallback reports the actual written byte size', async () => {
    const { api, context } = harness();
    let writes = 0;
    context.navigator = { clipboard: { async write() { writes++; } } };
    context.ClipboardItem = class { static supports(type) { return type === 'image/png'; } constructor(data) { this.data = data; } };
    const requested = new Blob(['x'], { type: 'image/jpeg' });
    const fallback = new Blob(['larger png bytes'], { type: 'image/png' });
    const result = await api.copyToClipboard(requested, 'image/jpeg', async () => fallback);
    assert.equal(result.isFallback, true);
    assert.equal(result.size, fallback.size);
    assert.equal(writes, 1);
});

test('nonconsecutive selection retains post order and downloads only selected URLs', async () => {
    const { api, state } = harness();
    const images = Array.from({ length: 20 }, (_, index) => 'image-' + index);
    const urls = api.selectedImageUrls(images, new Set([18, 1, 7]));
    assert.deepEqual(Array.from(urls), ['image-1', 'image-7', 'image-18']);
    await api.combineImages(urls, { ...options, layout: 'grid-2' });
    assert.deepEqual(state.urls, ['image-1', 'image-7', 'image-18']);
});

test('empty selection cannot create a blank export or start network requests', async () => {
    const { api, state } = harness();
    await assert.rejects(api.combineImages([], options), /至少选择/);
    assert.equal(state.requests, 0);
    assert.equal(state.canvas, null);
});

test('vertical layout sums heights and keeps each image aspect ratio', async () => {
    const { api, state } = harness({ dimensions: { a: { width: 4, height: 3 }, b: { width: 2, height: 5 } } });
    const output = await api.combineImages(['a', 'b'], { ...options, scaleMode: '1', layout: 'vertical' });
    assert.deepEqual([output.width, output.height], [4, 8]);
    assert.deepEqual(state.draws, [[0, 0, 4, 3], [0, 3, 2, 5]]);
});

test('two-column grid leaves an incomplete last row without cropping', () => {
    const { api } = harness();
    const plan = api.planImageLayout([{width:4,height:3},{width:2,height:5},{width:3,height:2}], 'grid-2');
    assert.deepEqual([plan.width, plan.height], [8, 7]);
    assert.deepEqual(JSON.parse(JSON.stringify(plan.placements)), [
        {x:0,y:0,width:4,height:3},{x:5,y:0,width:2,height:5},{x:0.5,y:5,width:3,height:2}
    ]);
});

test('20 photos use seven rows in a three-column grid and preserve order', async () => {
    const { api, state } = harness();
    const result = await api.combineImages(Array.from({length:20},(_,i)=>String(i)), {...options,scaleMode:'1',layout:'grid-3'});
    assert.deepEqual([result.width,result.height],[9,28]);
    assert.equal(state.draws.length,20);
    assert.deepEqual(state.draws[19],[3,24,3,4]);
    assert.equal(state.closed.length,41);
    assert.equal(state.active,0);
    assert.equal(state.maxActive,1);
});

test('single selection yields the same dimensions in all layouts', () => {
    const { api } = harness();
    for (const layout of ['horizontal','vertical','vertical-fit','grid-2','grid-3','grid-4','masonry','justified']) {
        const plan = api.planImageLayout([{width:800,height:600}],layout);
        assert.deepEqual([plan.width,plan.height],[800,600]);
    }
});

test('height cap applies to the composed output, not individual rows', () => {
    const { api } = harness();
    const plan = api.planImageLayout([{width:800,height:1200},{width:800,height:1200}], 'vertical');
    const result = api.scaleImageLayout(plan,'max-1080');
    assert.deepEqual([result.width,result.height],[360,1080]);
});

test('oversized canvas is rejected before allocation and decoded images are released', async () => {
    const { api, state } = harness({dimensions:{a:{width:9000,height:9000}}});
    await assert.rejects(api.combineImages(['a'], {...options,scaleMode:'1'}), /减少选择或降低尺寸/);
    assert.equal(state.canvas,null);
    assert.equal(state.closed.length,1);
});

test('layout and 25 percent scale persist; invalid layout falls back', () => {
    const { api, values } = harness();
    values.set('__x_carousel_layout_v6__','invalid');
    assert.equal(api.getStoredSettings().layout,'horizontal');
    api.saveStoredSettings({layout:'grid-3',scaleMode:'0.25'});
    assert.equal(api.getStoredSettings().layout,'grid-3');
    assert.equal(api.getStoredSettings().scaleMode,'0.25');
});


test('draw failure releases the currently decoded image and canvas', async () => {
    const { api, state } = harness({ drawFailure: true });
    await assert.rejects(api.combineImages(['a', 'b'], options), /draw failed/);
    assert.equal(state.active, 0);
    assert.equal(state.closed.length, state.decoded);
    assert.equal(state.canvas.width, 1);
});


for (const axis of ['width', 'height']) {
    test('WebP rejects oversized ' + axis + ' before canvas allocation', async () => {
        const size = { width: 20, height: 20, [axis]: 16384 };
        const { api, state } = harness({ dimensions: { a: size } });
        await assert.rejects(api.combineImages(['a'], { ...options, format: 'image/webp', scaleMode: '1' }), /16383 px.*JPEG[\/]PNG/);
        assert.equal(state.canvas, null);
        assert.equal(state.closed.length, 1);
        assert.equal(state.active, 0);
    });

    test('WebP accepts the exact ' + axis + ' limit', async () => {
        const size = { width: 20, height: 20, [axis]: 16383 };
        const { api, state } = harness({ dimensions: { a: size } });
        const result = await api.combineImages(['a'], { ...options, format: 'image/webp', scaleMode: '1' });
        assert.equal(result[axis], 16383);
        assert.equal(state.active, 0);
    });
}

test('WebP size validation uses the selected scale', async () => {
    const { api, state } = harness({ dimensions: { a: { width: 3072, height: 19965 } } });
    const result = await api.combineImages(['a'], { ...options, format: 'image/webp', scaleMode: '0.75' });
    assert.deepEqual([result.width, result.height], [2304, 14974]);
    assert.equal(state.active, 0);
});

test('JPEG and PNG keep full height above the WebP limit', async () => {
    for (const format of ['image/jpeg', 'image/png']) {
        const { api, state } = harness({ dimensions: { a: { width: 3072, height: 19965 } } });
        const result = await api.combineImages(['a'], { ...options, format, scaleMode: '1' });
        assert.deepEqual([result.width, result.height], [3072, 19965]);
        assert.equal(state.active, 0);
    }
});

test('preview and export share WebP limits and canvas area checks', () => {
    const { api } = harness();
    assert.match(api.getExportSizeError({width:3072,height:19965}, 'image/webp'), /16383 px/);
    assert.equal(api.getExportSizeError({width:3072,height:19965}, 'image/jpeg'), '');
    assert.match(api.getExportSizeError({width:9000,height:9000}, 'image/webp'), /减少选择或降低尺寸/);
});

for (const encodedDimensions of [{width:4,height:4},{width:6,height:3}]) {
    test('cropped encoded file ' + JSON.stringify(encodedDimensions) + ' cannot report success', async () => {
        const { api, state } = harness({ encodedDimensions });
        await assert.rejects(api.combineImages(['a','b'], {...options,scaleMode:'1'}), /导出图片尺寸不完整/);
        assert.equal(state.closed.length, 5);
        assert.equal(state.active, 0);
        assert.equal(state.canvas.width, 1);
        assert.equal(state.canvas.height, 1);
    });
}

test('unreadable encoded output is rejected and canvas memory is released', async () => {
    const { api, state } = harness({ encodedDecodeFailure: true });
    await assert.rejects(api.combineImages(['a'], options), /无法检查导出图片/);
    assert.equal(state.closed.length, 2);
    assert.equal(state.active, 0);
    assert.equal(state.canvas.width, 1);
});


function checkJustifiedLayout(api, sizes) {
    const plan = api.planImageLayout(sizes, 'justified');
    assert.equal(plan.placements.length, sizes.length);
    const rows = [];
    plan.placements.forEach((item, index) => {
        assert.ok(Number.isFinite(item.x) && Number.isFinite(item.y));
        assert.ok(item.width > 0 && item.height > 0);
        assert.ok(Math.abs(item.width / item.height - sizes[index].width / sizes[index].height) < 1e-8);
        if (!rows.length || rows.at(-1)[0].y !== item.y) rows.push([]);
        rows.at(-1).push(item);
    });
    let bottom = 0;
    for (const row of rows) {
        assert.ok(Math.abs(row[0].y - bottom) < 1e-8);
        assert.equal(row[0].x, 0);
        let right = 0;
        for (const item of row) {
            assert.ok(Math.abs(item.x - right) < 1e-8);
            assert.equal(item.height, row[0].height);
            right = item.x + item.width;
        }
        assert.ok(Math.abs(right - plan.width) < 1e-8);
        bottom = row[0].y + row[0].height;
    }
    assert.ok(Math.abs(bottom - plan.height) < 1e-8);
    for (const scale of ['1', 'auto', '0.75', '0.5', '0.25', 'max-w-3840', 'max-w-2560', 'max-1080', 'max-1440']) {
        const output = api.scaleImageLayout(plan, scale, 'image/webp');
        let offset = 0;
        let y = 0;
        for (const row of rows) {
            const tiles = output.placements.slice(offset, offset + row.length);
            let right = 0;
            for (const tile of tiles) {
                assert.equal(tile.x, right);
                assert.equal(tile.y, y);
                assert.ok(tile.width > 0 && tile.height > 0);
                right += tile.width;
            }
            assert.equal(right, output.width);
            y += tiles[0].height;
            offset += row.length;
        }
        assert.equal(y, output.height);
    }
    return { plan, rows };
}

test('smart layout fills every row, keeps aspect ratios and tiles at every output scale', () => {
    const { api } = harness();
    for (let count = 2; count <= 20; count++) {
        const sizes = Array.from({ length: count }, (_, i) => ({ width: 450 + (i * 337) % 1400, height: 500 + (i * 487) % 1600 }));
        checkJustifiedLayout(api, sizes);
    }
});

test('smart layout balances an odd portrait selection instead of leaving an enlarged last tile', () => {
    const { api } = harness();
    const sizes = Array.from({ length: 7 }, () => ({ width: 800, height: 1200 }));
    const { rows } = checkJustifiedLayout(api, sizes);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map(row => row.length).sort(), [3, 4]);
});

test('smart layout handles panoramas and tall images without cutting source content', () => {
    const { api } = harness();
    checkJustifiedLayout(api, [{width:4000,height:400}, {width:400,height:2400}, {width:1200,height:800}, {width:800,height:1200}, {width:1200,height:800}]);
});

test('smart layout uses typical source width rather than a panorama outlier', () => {
    const { api } = harness();
    const sizes = [{width:800,height:1200},{width:800,height:1200},{width:12000,height:800}];
    const plan = api.planImageLayout(sizes, 'justified');
    assert.equal(plan.width, 1600);
});

test('smart export preserves selected order and draws the same geometry used by preview', async () => {
    const dimensions = { a:{width:800,height:1200}, b:{width:1200,height:800}, c:{width:700,height:1100}, d:{width:900,height:600}, e:{width:800,height:1200} };
    const { api, state } = harness({ dimensions });
    const urls = api.selectedImageUrls(['a','b','c','d','e'], new Set([4,0,2]));
    const expected = api.scaleImageLayout(api.planImageLayout(Array.from(urls, url => dimensions[url]), 'justified'), '0.75');
    const result = await api.combineImages(urls, {...options,scaleMode:'0.75',layout:'justified'});
    assert.deepEqual(state.urls, ['a','c','e']);
    assert.deepEqual([result.width,result.height], [expected.width,expected.height]);
    assert.deepEqual(state.draws, Array.from(expected.placements, p => [p.x,p.y,p.width,p.height]));
    assert.equal(state.active, 0);
    assert.equal(state.maxActive, 1);
});

test('smart mode persists alongside existing fixed-column settings', () => {
    const { api } = harness();
    assert.equal(api.getStoredSettings().layout, 'horizontal');
    for (const layout of ['grid-2','justified','grid-3']) {
        api.saveStoredSettings({layout});
        assert.equal(api.getStoredSettings().layout, layout);
    }
});

test('smart mode rejects empty and invalid dimensions before partitioning', () => {
    const { api } = harness();
    assert.throws(() => api.planImageLayout([], 'justified'), /至少选择/);
    for (const size of [{width:0,height:1},{width:1,height:-1},{width:NaN,height:4}]) {
        assert.throws(() => api.planImageLayout([size], 'justified'), /无法读取图片尺寸/);
    }
});


test('preview Blob URL and repeated exports share the same original requests', async () => {
    const { api, state } = harness();
    const cache = api.createImageCache();
    try {
        const urls = await Promise.all(['a','b','c'].map(url => cache.getObjectURL(url)));
        assert.ok(urls.every(url => url.startsWith('blob:')));
        assert.equal(await cache.getObjectURL('a'), urls[0]);
        assert.equal(state.requests, 3);
        for (const format of ['image/png','image/jpeg','image/webp']) {
            await api.combineImages(['a','b','c'], {...options,format,layout:'justified'}, undefined, cache);
        }
        assert.equal(state.requests, 3);
        assert.equal(state.active, 0);
        assert.equal(state.maxActive, 1);
    } finally { cache.dispose(); }
});

test('a later export downloads only source URLs absent from the viewer cache', async () => {
    const { api, state } = harness();
    const cache = api.createImageCache();
    await cache.get('a');
    await api.combineImages(['a','c'], options, undefined, cache);
    assert.deepEqual(state.urls, ['a','c']);
    cache.dispose();
});

test('pending requests are deduplicated and network concurrency is bounded', async () => {
    const { api, context } = harness();
    const pending = [];
    let requests = 0, active = 0, peak = 0;
    context.GM_xmlhttpRequest = options => {
        requests++; active++; peak = Math.max(peak, active);
        pending.push(() => { active--; options.onload({status:200,response:new Blob([options.url])}); });
    };
    const cache = api.createImageCache(2);
    const first = cache.get('a');
    assert.equal(cache.get('a'), first);
    const tasks = [first, cache.get('b'), cache.get('c'), cache.get('d')];
    assert.equal(requests, 2);
    while (pending.length) {
        pending.shift()();
        await Promise.resolve();
        await Promise.resolve();
    }
    await Promise.all(tasks);
    assert.equal(requests, 4);
    assert.equal(peak, 2);
    cache.dispose();
});

test('a failed source can retry while completed sources remain cached', async () => {
    const { api, state } = harness({failAt:1});
    const cache = api.createImageCache();
    const first = await cache.get('a');
    await assert.rejects(cache.get('b'), /网络错误/);
    const second = await cache.get('b');
    assert.ok(second instanceof Blob);
    assert.equal(await cache.get('a'), first);
    assert.deepEqual(state.urls, ['a','b','b']);
    cache.dispose();
});

test('PNG clipboard fallback reuses the originals already used for JPEG', async () => {
    const { api, context, state } = harness();
    const cache = api.createImageCache();
    let writes = 0;
    context.navigator = {clipboard:{async write(){writes++;}}};
    context.ClipboardItem = class {static supports(type){return type==='image/png';} constructor(data){this.data=data;}};
    const jpeg = await api.combineImages(['a','b'], {...options,format:'image/jpeg'}, undefined, cache);
    const result = await api.copyToClipboard(jpeg.blob, jpeg.format, async () => {
        const png = await api.combineImages(['a','b'], {...options,format:'image/png'}, undefined, cache);
        return png.blob;
    });
    assert.equal(result.isFallback, true);
    assert.equal(writes, 1);
    assert.equal(state.requests, 2);
    cache.dispose();
});

test('dispose revokes preview URLs, blocks future requests and is idempotent', async () => {
    const { api, context, state } = harness();
    const created = [], revoked = [];
    context.URL = {createObjectURL(blob){const url='blob:'+created.length;created.push({blob,url});return url;},revokeObjectURL(url){revoked.push(url);}};
    const cache = api.createImageCache();
    const url = await cache.getObjectURL('a');
    assert.equal(await cache.getObjectURL('a'), url);
    cache.dispose(); cache.dispose();
    assert.deepEqual(revoked, [url]);
    await assert.rejects(cache.get('a'), /预览已关闭/);
    assert.equal(state.requests, 1);
});

test('closing during a request rejects waiters and never starts queued requests', async () => {
    const { api, context } = harness();
    let finish, requests=0, created=0;
    context.GM_xmlhttpRequest = options => { requests++; finish=()=>options.onload({status:200,response:new Blob(['a'])}); };
    context.URL = {createObjectURL(){created++;return 'blob:late';},revokeObjectURL(){}};
    const cache = api.createImageCache(1);
    const active = cache.getObjectURL('a');
    const queued = cache.get('b');
    const checked = Promise.all([assert.rejects(active,/预览已关闭/),assert.rejects(queued,/预览已关闭/)]);
    cache.dispose();
    finish();
    await checked;
    await Promise.resolve();
    assert.equal(requests, 1);
    assert.equal(created, 0);
});

test('invalidating a broken preview revokes it and permits a fresh source request', async () => {
    const { api, context, state } = harness();
    const revoked=[];
    context.URL={createObjectURL(){return 'blob:preview-'+state.requests;},revokeObjectURL(url){revoked.push(url);}};
    const cache=api.createImageCache();
    const first=await cache.getObjectURL('a');
    cache.invalidate('a');
    assert.deepEqual(revoked,[first]);
    const second=await cache.getObjectURL('a');
    assert.notEqual(second,first);
    assert.equal(state.requests,2);
    cache.dispose();
});


test('source decoding failure invalidates only that Blob and allows export retry', async () => {
    const { api, context, state } = harness();
    const cache = api.createImageCache();
    const nativeDecode=context.createImageBitmap;
    let fail=true;
    context.createImageBitmap=async blob=>{
        if (fail && await blob.text()==='b') { fail=false;throw new Error('bad source'); }
        return nativeDecode(blob);
    };
    await assert.rejects(api.combineImages(['a','b'], options, undefined, cache), /bad source/);
    await api.combineImages(['a','b'], options, undefined, cache);
    assert.deepEqual(state.urls,['a','b','b']);
    assert.equal(state.active,0);
    cache.dispose();
});

test('encoding failure does not discard sources needed for a second attempt', async () => {
    const { api, state } = harness({encodeFailure:true});
    const cache=api.createImageCache();
    await assert.rejects(api.combineImages(['a','b'], options, undefined, cache), /图片编码失败/);
    await assert.rejects(api.combineImages(['a','b'], options, undefined, cache), /图片编码失败/);
    assert.equal(state.requests,2);
    assert.equal(state.active,0);
    cache.dispose();
});

test('auto scale fits oversized layouts cleanly within WebP and JPEG/PNG limits', () => {
    const { api } = harness();
    const oversized = { width: 8192, height: 35490, placements: [{ x: 0, y: 0, width: 8192, height: 35490 }] };

    const webp = api.scaleImageLayout(oversized, 'auto', 'image/webp');
    assert.equal(api.getExportSizeError(webp, 'image/webp'), '');
    assert.ok(webp.width <= 16383 && webp.height <= 16383 && webp.width * webp.height <= 64000000);
    assert.deepEqual([webp.width, webp.height], [3782, 16383]);

    for (const format of ['image/jpeg', 'image/png']) {
        const fitted = api.scaleImageLayout(oversized, 'auto', format);
        assert.equal(api.getExportSizeError(fitted, format), '');
        assert.ok(fitted.width <= 32767 && fitted.height <= 32767 && fitted.width * fitted.height <= 64000000);
    }

    for (const edgeCase of [
        { width: 8001, height: 8001 },
        { width: 40000, height: 10 },
        { width: 10, height: 40000 },
        { width: 10000, height: 10000 }
    ]) {
        const plan = { ...edgeCase, placements: [{ x: 0, y: 0, ...edgeCase }] };
        for (const format of ['image/webp', 'image/jpeg', 'image/png']) {
            const fitted = api.scaleImageLayout(plan, 'auto', format);
            assert.equal(api.getExportSizeError(fitted, format), '');
        }
    }

    const normal = { width: 2400, height: 1800, placements: [{ x: 0, y: 0, width: 2400, height: 1800 }] };
    const unchanged = api.scaleImageLayout(normal, 'auto', 'image/webp');
    assert.equal(unchanged.scale, 1);
    assert.deepEqual([unchanged.width, unchanged.height], [2400, 1800]);
});

test('width cap options limit composed width without upscaling smaller collages', () => {
    const { api } = harness();
    const wide = { width: 8192, height: 35490, placements: [{ x: 0, y: 0, width: 8192, height: 35490 }] };
    assert.deepEqual([api.scaleImageLayout(wide, 'max-w-3840').width, api.scaleImageLayout(wide, 'max-w-3840').height], [3840, 16636]);
    assert.deepEqual([api.scaleImageLayout(wide, 'max-w-2560').width, api.scaleImageLayout(wide, 'max-w-2560').height], [2560, 11091]);

    const narrow = { width: 1600, height: 2400, placements: [{ x: 0, y: 0, width: 1600, height: 2400 }] };
    assert.deepEqual([api.scaleImageLayout(narrow, 'max-w-2560').width, api.scaleImageLayout(narrow, 'max-w-2560').height], [1600, 2400]);
});

test('new scale modes persist in settings and export oversized collages cleanly', async () => {
    const { api, state } = harness({ dimensions: { a: { width: 8192, height: 35490 } } });
    for (const mode of ['auto', 'max-w-3840', 'max-w-2560']) {
        api.saveStoredSettings({ scaleMode: mode });
        assert.equal(api.getStoredSettings().scaleMode, mode);
    }

    const webp = await api.combineImages(['a'], { format: 'image/webp', quality: 0.85, scaleMode: 'auto', layout: 'vertical' });
    assert.deepEqual([webp.width, webp.height], [3782, 16383]);
    const png = await api.combineImages(['a'], { format: 'image/png', quality: 0.85, scaleMode: 'auto', layout: 'vertical' });
    assert.ok(png.width <= 32767 && png.height <= 32767 && png.width * png.height <= 64000000);
    assert.equal(state.active, 0);
});

test('smart layout avoids upscaling landscape photos onto single-image rows', () => {
    const { api } = harness();
    const four16x9 = Array.from({ length: 4 }, () => ({ width: 4096, height: 2304 }));
    const plan4 = api.planImageLayout(four16x9, 'justified');
    assert.deepEqual([plan4.width, plan4.height], [8192, 4608]);
    assert.equal(api.getExportSizeError(plan4, 'image/webp'), '');

    const eight16x9 = Array.from({ length: 8 }, () => ({ width: 4096, height: 2304 }));
    const plan8 = api.planImageLayout(eight16x9, 'justified');
    assert.deepEqual([plan8.width, plan8.height], [8192, 9216]);
    assert.ok(plan8.placements.every(item => item.width <= 4096 && item.height <= 2304));
});

test('vertical-fit unifies width using median source width and tiles seamlessly', () => {
    const { api } = harness();
    const sizes = [{ width: 1200, height: 1800 }, { width: 1200, height: 900 }, { width: 4096, height: 2048 }];
    const plan = api.planImageLayout(sizes, 'vertical-fit');
    assert.deepEqual([plan.width, plan.height], [1200, 3300]);
    assert.deepEqual(JSON.parse(JSON.stringify(plan.placements)), [
        { x: 0, y: 0, width: 1200, height: 1800 },
        { x: 0, y: 1800, width: 1200, height: 900 },
        { x: 0, y: 2700, width: 1200, height: 600 }
    ]);
    for (const scale of ['1', 'auto', '0.75', '0.5', 'max-w-2560', 'max-1080']) {
        const output = api.scaleImageLayout(plan, scale, 'image/webp');
        let y = 0;
        for (const tile of output.placements) {
            assert.equal(tile.x, 0);
            assert.equal(tile.width, output.width);
            assert.equal(tile.y, y);
            assert.ok(tile.height > 0);
            y += tile.height;
        }
        assert.equal(y, output.height);
    }
});

test('four-column grid fills five full rows for 20 photos and preserves order', async () => {
    const { api, state } = harness();
    const result = await api.combineImages(Array.from({ length: 20 }, (_, i) => String(i)), { ...options, scaleMode: '1', layout: 'grid-4' });
    assert.deepEqual([result.width, result.height], [12, 20]);
    assert.equal(state.draws.length, 20);
    assert.deepEqual(state.draws[19], [9, 16, 3, 4]);
    assert.equal(state.active, 0);
});

test('masonry balances columns by shortest height, scales seamlessly and persists', async () => {
    const { api, state } = harness({
        dimensions: {
            a: { width: 1000, height: 2000 },
            b: { width: 1000, height: 800 },
            c: { width: 1000, height: 800 },
            d: { width: 1000, height: 1000 }
        }
    });
    const sizes = [
        { width: 1000, height: 2000 },
        { width: 1000, height: 800 },
        { width: 1000, height: 800 },
        { width: 1000, height: 1000 }
    ];
    const plan = api.planImageLayout(sizes, 'masonry');
    assert.deepEqual([plan.width, plan.height], [2000, 2600]);
    assert.deepEqual(JSON.parse(JSON.stringify(plan.placements)), [
        { x: 0, y: 0, width: 1000, height: 2000 },
        { x: 1000, y: 0, width: 1000, height: 800 },
        { x: 1000, y: 800, width: 1000, height: 800 },
        { x: 1000, y: 1600, width: 1000, height: 1000 }
    ]);

    for (const [count, expectedCols] of [[2, 2], [5, 2], [6, 3], [11, 3], [12, 4], [20, 4]]) {
        const batch = Array.from({ length: count }, (_, i) => ({ width: 800 + (i % 3) * 200, height: 600 + (i * 251) % 1200 }));
        const multi = api.planImageLayout(batch, 'masonry');
        const colXs = new Set(multi.placements.map(item => item.x));
        assert.equal(colXs.size, expectedCols);
        for (const scale of ['1', 'auto', '0.5', 'max-w-2560']) {
            const output = api.scaleImageLayout(multi, scale, 'image/webp');
            const byCol = new Map();
            for (const tile of output.placements) {
                assert.ok(tile.width > 0 && tile.height > 0);
                if (!byCol.has(tile.x)) byCol.set(tile.x, []);
                byCol.get(tile.x).push(tile);
            }
            for (const columnTiles of byCol.values()) {
                let y = 0;
                for (const tile of columnTiles) {
                    assert.equal(tile.y, y);
                    y += tile.height;
                }
                assert.ok(y <= output.height);
            }
        }
    }

    const exported = await api.combineImages(['a', 'b', 'c', 'd'], { format: 'image/webp', quality: 0.85, scaleMode: '0.5', layout: 'masonry' });
    assert.deepEqual([exported.width, exported.height], [1000, 1300]);
    assert.deepEqual(state.draws, [[0, 0, 500, 1000], [500, 0, 500, 400], [500, 400, 500, 400], [500, 800, 500, 500]]);
    assert.equal(state.active, 0);

    for (const layout of ['vertical-fit', 'grid-4', 'masonry']) {
        api.saveStoredSettings({ layout });
        assert.equal(api.getStoredSettings().layout, layout);
    }
});

function createLayoutDomHarness(initialStorage = {}) {
    const values = new Map(Object.entries(initialStorage));
    const cssVars = new Map();
    const byId = new Map();

    function makeNode(tagName) {
        const listeners = new Map();
        const attrs = new Map();
        const children = [];
        const node = {
            tagName: tagName.toUpperCase(),
            children,
            dataset: {},
            style: {
                setProperty: (name, value) => cssVars.set(name, String(value)),
                removeProperty: name => cssVars.delete(name),
                getPropertyValue: name => cssVars.get(name) || ''
            },
            disabled: false,
            value: '',
            title: '',
            textContent: '',
            get id() { return attrs.get('id') || ''; },
            set id(val) { attrs.set('id', String(val)); byId.set(String(val), node); },
            get valueAsNumber() { return Number(node.value); },
            setAttribute(name, value) { attrs.set(name, String(value)); },
            getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
            appendChild(child) { children.push(child); return child; },
            append(...items) { children.push(...items); },
            addEventListener(type, fn) {
                if (!listeners.has(type)) listeners.set(type, []);
                listeners.get(type).push(fn);
            },
            dispatchEvent(type) {
                for (const fn of listeners.get(type) || []) fn({ type, target: node });
            }
        };
        return node;
    }

    const docElement = makeNode('html');
    const body = makeNode('body');
    const context = {
        console, Map, Set, Number, String, Math,
        MutationObserver: class { observe() {} },
        matchMedia: () => ({ matches: false, addEventListener() {} }),
        getComputedStyle: () => ({ backgroundColor: 'rgb(255, 255, 255)' }),
        document: {
            documentElement: docElement,
            body,
            getElementById: id => byId.get(id) || null,
            createElement: tag => makeNode(tag)
        }
    };
    Object.defineProperty(context, 'localStorage', {
        get: () => ({
            getItem: key => values.get(key) ?? null,
            setItem: (key, value) => values.set(key, String(value))
        })
    });

    vm.createContext(context);
    vm.runInContext(testSource, context);
    return { api: context.api, values, cssVars, body };
}

test('resolveContentWidthState supports presets, clamped custom pixel widths and fallback', () => {
    const { api } = harness();
    assert.deepEqual(JSON.parse(JSON.stringify(api.resolveContentWidthState('standard'))), {
        mode: 'standard', presetId: 'standard', width: '600px', sliderValue: 600, displayLabel: '600px', storageValue: 'standard'
    });
    assert.deepEqual(JSON.parse(JSON.stringify(api.resolveContentWidthState('full'))), {
        mode: 'full', presetId: 'full', width: '100%', sliderValue: 2000, displayLabel: '全宽', storageValue: 'full'
    });
    assert.deepEqual(JSON.parse(JSON.stringify(api.resolveContentWidthState('1280px'))), {
        mode: 'custom', presetId: '', width: '1280px', sliderValue: 1280, displayLabel: '1280px', storageValue: '1280px'
    });
    assert.deepEqual(JSON.parse(JSON.stringify(api.resolveContentWidthState('960px'))), {
        mode: 'wide', presetId: 'wide', width: '960px', sliderValue: 960, displayLabel: '960px', storageValue: 'wide'
    });
    assert.equal(api.resolveContentWidthState('200px').width, '480px');
    assert.equal(api.resolveContentWidthState('3200px').width, '2000px');
    assert.equal(api.resolveContentWidthState('not-a-width').mode, 'wide');
});

test('layout controls combine preset buttons with custom width slider and persist selection', () => {
    const { api, values, cssVars, body } = createLayoutDomHarness({
        __x_carousel_content_width_v6__: '1240px',
        __x_carousel_content_position_v6__: '30'
    });
    let layoutCalls = 0;
    api.initLayoutControls(() => { layoutCalls++; });

    const controls = body.children[0];
    const [posRow, widthRow, presetGroup] = controls.children;
    const posSlider = posRow.children[1];
    const widthSlider = widthRow.children[1];
    const widthValue = widthRow.children[2];
    const [stdBtn, wideBtn, fullBtn] = presetGroup.children;

    assert.equal(cssVars.get('--x-carousel-content-width'), '1240px');
    assert.equal(cssVars.get('--x-carousel-content-position'), '0.3');
    assert.equal(widthSlider.value, '1240');
    assert.equal(widthValue.textContent, '1240px');
    assert.equal(posSlider.disabled, false);
    assert.equal(stdBtn.getAttribute('aria-pressed'), 'false');
    assert.equal(wideBtn.getAttribute('aria-pressed'), 'false');
    assert.equal(fullBtn.getAttribute('aria-pressed'), 'false');

    // Switch to full width preset: disables position slider and persists immediately.
    fullBtn.dispatchEvent('click');
    assert.equal(cssVars.get('--x-carousel-content-width'), '100%');
    assert.equal(widthValue.textContent, '全宽');
    assert.equal(posSlider.disabled, true);
    assert.equal(fullBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(values.get('__x_carousel_content_width_v6__'), 'full');

    // Dragging the width slider from full mode switches to custom px and re-enables position slider.
    widthSlider.value = '1420';
    widthSlider.dispatchEvent('input');
    assert.equal(cssVars.get('--x-carousel-content-width'), '1420px');
    assert.equal(widthValue.textContent, '1420px');
    assert.equal(posSlider.disabled, false);
    assert.equal(fullBtn.getAttribute('aria-pressed'), 'false');

    widthSlider.dispatchEvent('change');
    assert.equal(values.get('__x_carousel_content_width_v6__'), '1420px');

    // Sliding to an exact preset width highlights that preset and normalizes storage.
    widthSlider.value = '600';
    widthSlider.dispatchEvent('input');
    widthSlider.dispatchEvent('change');
    assert.equal(stdBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(values.get('__x_carousel_content_width_v6__'), 'standard');
    assert.ok(layoutCalls >= 5);
});
