import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../x-twitter-carousel-expand.user.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const marker = '    // ==========================================================\n    // 初始化执行';
assert.ok(source.includes(marker), 'Initialization marker missing');
const testSource = source.slice(0, source.indexOf(marker)) +
    'globalThis.api = { computeLightboxPan, readFiberPhotos, parseProfileMediaRoute, parseUserMediaRequestUrl, toPreviewImageUrl, extractPhotosFromTweetData, extractUserMediaPage, createProfileMediaStore, collectProfileDomPhotos, installProfileMediaObserver, profileMediaStore, prepareMediaDownload, bindClickAndDoubleClick, clearPendingTimers };})();';

function harness({ href = 'https://x.com/torotoro_cos/media?filter=photo' } = {}) {
    const context = {
        console, Blob, TextEncoder, setTimeout, clearTimeout,
        performance: { now: () => 100 },
        Map, Set, WeakMap, URL,
        location: { href },
        document: {
            body: null,
            readyState: 'loading',
            querySelector: () => null,
            createElement: () => ({})
        },
        GM_xmlhttpRequest(options) {
            options.onload({ status: 200, response: new Blob([options.url], { type: 'image/jpeg' }) });
        }
    };
    vm.createContext(context);
    vm.runInContext(testSource, context);
    return { api: context.api, context };
}

function makeTweet(postId, handle, authorId, media) {
    return {
        rest_id: postId,
        core: {
            user_results: {
                result: {
                    rest_id: authorId,
                    core: { screen_name: handle }
                }
            }
        },
        legacy: {
            id_str: postId,
            user_id_str: authorId,
            extended_entities: { media }
        }
    };
}

function photoMedia(name, width = 2048, height = 3072) {
    return {
        type: 'photo',
        media_url_https: `https://pbs.twimg.com/media/${name}.jpg`,
        original_info: { width, height }
    };
}

test('parses valid blogger photo/media routes and skips video filter or reserved paths', () => {
    const { api } = harness();
    assert.deepEqual(
        JSON.parse(JSON.stringify(api.parseProfileMediaRoute('https://x.com/torotoro_cos/media?filter=photo'))),
        { handle: 'torotoro_cos', filter: 'photo', key: 'torotoro_cos|photo' }
    );
    assert.deepEqual(
        JSON.parse(JSON.stringify(api.parseProfileMediaRoute('https://twitter.com/Artist_01/media'))),
        { handle: 'Artist_01', filter: 'all', key: 'artist_01|all' }
    );
    assert.equal(api.parseProfileMediaRoute('https://x.com/torotoro_cos/media?filter=video'), null);
    assert.equal(api.parseProfileMediaRoute('https://x.com/home/media'), null);
    assert.equal(api.parseProfileMediaRoute('https://x.com/torotoro_cos'), null);
    assert.equal(api.parseProfileMediaRoute('https://evil.test/torotoro_cos/media'), null);
});

test('parses same-origin UserMedia GraphQL URLs and ignores unrelated or foreign routes', () => {
    const { api } = harness();
    const vars = encodeURIComponent(JSON.stringify({ userId: '42', count: 20, cursor: 'CUR-1' }));
    assert.deepEqual(
        JSON.parse(JSON.stringify(api.parseUserMediaRequestUrl(`/i/api/graphql/liveHash99/UserMedia?variables=${vars}`))),
        { userId: '42', cursor: 'CUR-1', hasCursor: true }
    );
    assert.equal(api.parseUserMediaRequestUrl('/i/api/graphql/liveHash99/UserTweets?variables=%7B%7D'), null);
    assert.equal(api.parseUserMediaRequestUrl(`https://evil.test/i/api/graphql/x/UserMedia?variables=${vars}`), null);
});

test('extracts multi-photo posts from initial module entries and TimelineAddToModule follow-up pages', () => {
    const { api } = harness();
    const page1 = {
        data: {
            user: {
                result: {
                    timeline_v2: {
                        timeline: {
                            instructions: [
                                {
                                    type: 'TimelineAddEntries',
                                    entries: [
                                        {
                                            content: {
                                                items: [
                                                    {
                                                        item: {
                                                            itemContent: {
                                                                tweet_results: {
                                                                    result: {
                                                                        tweet: makeTweet('100', 'torotoro_cos', '42', [
                                                                            photoMedia('A1', 1200, 1800),
                                                                            { type: 'video', video_info: { variants: [] } },
                                                                            photoMedia('A2', 1400, 2100)
                                                                        ])
                                                                    }
                                                                }
                                                            }
                                                        }
                                                    }
                                                ]
                                            }
                                        },
                                        { content: { cursorType: 'Bottom', value: 'CUR-2' } }
                                    ]
                                }
                            ]
                        }
                    }
                }
            }
        }
    };
    const parsed1 = api.extractUserMediaPage(page1, '42');
    assert.equal(parsed1.ownerHandle, 'torotoro_cos');
    assert.equal(parsed1.bottomCursor, 'CUR-2');
    assert.equal(parsed1.tweetCount, 1);
    assert.deepEqual(Array.from(parsed1.photos, p => [p.url, p.previewUrl, p.photoIndex, p.width, p.height]), [
        ['https://pbs.twimg.com/media/A1?format=jpg&name=orig', 'https://pbs.twimg.com/media/A1?format=jpg&name=small', 1, 1200, 1800],
        ['https://pbs.twimg.com/media/A2?format=jpg&name=orig', 'https://pbs.twimg.com/media/A2?format=jpg&name=small', 2, 1400, 2100]
    ]);

    const page2 = {
        data: {
            user: {
                result: {
                    timeline: {
                        timeline: {
                            instructions: [
                                {
                                    type: 'TimelineAddToModule',
                                    moduleItems: [
                                        {
                                            item: {
                                                itemContent: {
                                                    tweet_results: {
                                                        result: makeTweet('101', 'torotoro_cos', '42', [photoMedia('B1', 1600, 2400)])
                                                    }
                                                }
                                            }
                                        }
                                    ]
                                },
                                {
                                    type: 'TimelineReplaceEntry',
                                    entry: { content: { cursorType: 'Bottom', value: 'CUR-3' } }
                                }
                            ]
                        }
                    }
                }
            }
        }
    };
    const parsed2 = api.extractUserMediaPage(page2, '42');
    assert.equal(parsed2.bottomCursor, 'CUR-3');
    assert.deepEqual(Array.from(parsed2.photos, p => p.url), ['https://pbs.twimg.com/media/B1?format=jpg&name=orig']);
});

test('profile store groups expanded multi-photo tweets, rejects cross-user payloads and tracks end cursor', () => {
    const { api } = harness();
    const store = api.createProfileMediaStore();
    const route = api.parseProfileMediaRoute('https://x.com/torotoro_cos/media?filter=photo');

    store.mergeItems(route, [
        { url: 'https://pbs.twimg.com/media/P1?format=jpg&name=small', postId: '100', userId: 'torotoro_cos', photoIndex: 1 },
        { url: 'https://pbs.twimg.com/media/Q1?format=jpg&name=small', postId: '200', userId: 'torotoro_cos', photoIndex: 1 }
    ]);

    const data = {
        data: {
            user: {
                result: {
                    timeline: {
                        timeline: {
                            instructions: [{
                                type: 'TimelineAddEntries',
                                entries: [
                                    { content: { itemContent: { tweet_results: { result: makeTweet('100', 'torotoro_cos', '42', [photoMedia('P1', 1000, 1500), photoMedia('P2', 1100, 1600)]) } } } },
                                    { content: { cursorType: 'Bottom', value: 'CUR-2' } }
                                ]
                            }]
                        }
                    }
                }
            }
        }
    };
    assert.equal(store.ingestGraphQL(route, { userId: '42', cursor: '', hasCursor: false }, data), 1);
    const bucket = store.getBucket(route);
    assert.deepEqual(Array.from(bucket.items, i => [i.postId, i.photoIndex, i.width]), [
        ['100', 1, 1000],
        ['100', 2, 1100],
        ['200', 1, 0]
    ]);
    assert.equal(bucket.reachedEnd, false);

    // Late payload from a different user must not pollute this profile bucket.
    const otherUser = {
        data: {
            user: {
                result: {
                    timeline: {
                        timeline: {
                            instructions: [{
                                type: 'TimelineAddEntries',
                                entries: [
                                    { content: { itemContent: { tweet_results: { result: makeTweet('999', 'other_user', '99', [photoMedia('X1')]) } } } }
                                ]
                            }]
                        }
                    }
                }
            }
        }
    };
    assert.equal(store.ingestGraphQL(route, { userId: '99', cursor: '', hasCursor: false }, otherUser), 0);
    assert.equal(bucket.items.length, 3);

    // Repeating cursor marks timeline exhausted.
    const emptyTail = {
        data: { user: { result: { timeline: { timeline: { instructions: [{ type: 'TimelineAddEntries', entries: [{ content: { cursorType: 'Bottom', value: 'CUR-2' } }] }] } } } } }
    };
    store.ingestGraphQL(route, { userId: '42', cursor: 'CUR-2', hasCursor: true }, emptyTail);
    assert.equal(bucket.reachedEnd, true);
});

test('DOM collector prefers fiber multi-photo lists and falls back cleanly to grid thumbnails', () => {
    const { api } = harness();
    const makeLink = (href, imgSrc) => ({
        getAttribute: name => (name === 'href' ? href : ''),
        closest: () => null,
        querySelector: () => (imgSrc ? { src: imgSrc } : null)
    });
    const root = {
        querySelectorAll: () => [
            makeLink('/torotoro_cos/status/100/photo/1', 'https://pbs.twimg.com/media/A1?format=jpg&name=360x360'),
            makeLink('/torotoro_cos/status/200/photo/1', 'https://pbs.twimg.com/media/B1?format=jpg&name=360x360')
        ]
    };
    const photos = api.collectProfileDomPhotos(root, 'torotoro_cos', (_el, postId) => (
        postId === '100'
            ? [
                { url: 'https://pbs.twimg.com/media/A1?format=jpg&name=orig', previewUrl: 'https://pbs.twimg.com/media/A1?format=jpg&name=small', postId: '100', userId: 'torotoro_cos', photoIndex: 1, width: 800, height: 1200 },
                { url: 'https://pbs.twimg.com/media/A2?format=jpg&name=orig', previewUrl: 'https://pbs.twimg.com/media/A2?format=jpg&name=small', postId: '100', userId: 'torotoro_cos', photoIndex: 2, width: 900, height: 1200 }
            ]
            : []
    ));
    assert.deepEqual(Array.from(photos, p => [p.postId, p.photoIndex, p.url]), [
        ['100', 1, 'https://pbs.twimg.com/media/A1?format=jpg&name=orig'],
        ['100', 2, 'https://pbs.twimg.com/media/A2?format=jpg&name=orig'],
        ['200', 1, 'https://pbs.twimg.com/media/B1?format=jpg&name=orig']
    ]);
});

test('passive observer ingests UserMedia responses from fetch without altering the caller response', async () => {
    const { api } = harness();
    const payload = {
        data: {
            user: {
                result: {
                    timeline: {
                        timeline: {
                            instructions: [{
                                type: 'TimelineAddEntries',
                                entries: [
                                    { content: { itemContent: { tweet_results: { result: makeTweet('501', 'torotoro_cos', '42', [photoMedia('F1', 1500, 2000)]) } } } },
                                    { content: { cursorType: 'Bottom', value: 'NEXT' } }
                                ]
                            }]
                        }
                    }
                }
            }
        }
    };
    const fakeResponse = { ok: true, clone: () => ({ json: async () => payload }), bodyTag: 'original' };
    const fakeWindow = {
        location: { href: 'https://x.com/torotoro_cos/media?filter=photo' },
        fetch: async () => fakeResponse
    };
    api.installProfileMediaObserver(fakeWindow);
    const returned = await fakeWindow.fetch('https://x.com/i/api/graphql/hash1/UserMedia?variables=%7B%22userId%22%3A%2242%22%7D');
    assert.equal(returned.bodyTag, 'original');
    await new Promise(resolve => setTimeout(resolve, 10));
    const route = api.parseProfileMediaRoute('https://x.com/torotoro_cos/media?filter=photo');
    const bucket = api.profileMediaStore.getBucket(route);
    assert.equal(bucket.items.length, 1);
    assert.equal(bucket.items[0].url, 'https://pbs.twimg.com/media/F1?format=jpg&name=orig');
    assert.equal(bucket.inFlight, 0);
});

test('multi-post original photo downloads keep per-post filenames, deduplicate collisions and use archiveName', async () => {
    const { api } = harness();
    const output = await api.prepareMediaDownload(
        [
            { type: 'photo', url: 'https://pbs.twimg.com/media/A1?format=jpg&name=orig', postId: '100', userId: 'torotoro_cos', photoIndex: 1 },
            { type: 'photo', url: 'https://pbs.twimg.com/media/A2?format=jpg&name=orig', postId: '100', userId: 'torotoro_cos', photoIndex: 2 },
            { type: 'photo', url: 'https://pbs.twimg.com/media/A2dup?format=jpg&name=orig', postId: '100', userId: 'torotoro_cos', photoIndex: 2 },
            { type: 'photo', url: 'https://pbs.twimg.com/media/B1?format=jpg&name=orig', postId: '200', userId: 'torotoro_cos', photoIndex: 1 }
        ],
        { userId: 'torotoro_cos', postId: 'media', archiveName: 'torotoro_cos-photos.zip' }
    );
    assert.equal(output.filename, 'torotoro_cos-photos.zip');
    assert.equal(output.count, 4);
    const bytes = new Uint8Array(await output.blob.arrayBuffer());
    const view = new DataView(bytes.buffer);
    const names = [];
    let offset = 0;
    while (view.getUint32(offset, true) === 0x04034b50) {
        const size = view.getUint32(offset + 18, true);
        const nameSize = view.getUint16(offset + 26, true);
        const extra = view.getUint16(offset + 28, true);
        names.push(new TextDecoder().decode(bytes.slice(offset + 30, offset + 30 + nameSize)));
        offset += 30 + nameSize + extra + size;
    }
    assert.deepEqual(names, [
        'torotoro_cos-100-image-01.jpg',
        'torotoro_cos-100-image-02.jpg',
        'torotoro_cos-100-image-02-2.jpg',
        'torotoro_cos-200-image-01.jpg'
    ]);
});

function createEventTarget() {
    const listeners = new Map();
    return {
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        dispatchEvent(type, extra = {}) {
            const event = {
                type,
                detail: 1,
                shiftKey: false,
                defaultPrevented: false,
                stopped: false,
                preventDefault() { this.defaultPrevented = true; },
                stopPropagation() { this.stopped = true; },
                ...extra
            };
            for (const fn of listeners.get(type) || []) fn(event);
            return event;
        }
    };
}

test('single click selects after delay while double click cancels selection and opens lightbox', async () => {
    const { api } = harness();
    const timers = new Set();
    const target = createEventTarget();
    let singles = 0;
    let doubles = 0;
    api.bindClickAndDoubleClick(target, () => { singles++; }, () => { doubles++; }, timers, 30);

    target.dispatchEvent('click', { detail: 1 });
    assert.equal(singles, 0);
    await new Promise(resolve => setTimeout(resolve, 45));
    assert.equal(singles, 1);
    assert.equal(doubles, 0);
    assert.equal(timers.size, 0);

    target.dispatchEvent('click', { detail: 1 });
    target.dispatchEvent('click', { detail: 2 });
    const dbl = target.dispatchEvent('dblclick', { detail: 2 });
    await new Promise(resolve => setTimeout(resolve, 45));
    assert.equal(singles, 1);
    assert.equal(doubles, 1);
    assert.equal(dbl.defaultPrevented, true);
    assert.equal(dbl.stopped, true);
    assert.equal(timers.size, 0);
});

test('shift-click and keyboard click act immediately and clearPendingTimers cancels queued clicks', async () => {
    const { api } = harness();
    const timers = new Set();
    const target = createEventTarget();
    let singles = 0;
    api.bindClickAndDoubleClick(target, () => { singles++; }, () => {}, timers, 40);

    target.dispatchEvent('click', { detail: 0 });
    target.dispatchEvent('click', { detail: 1, shiftKey: true });
    assert.equal(singles, 2);

    target.dispatchEvent('click', { detail: 1 });
    assert.equal(timers.size, 1);
    api.clearPendingTimers(timers);
    assert.equal(timers.size, 0);
    await new Promise(resolve => setTimeout(resolve, 55));
    assert.equal(singles, 2);
});

test('collectProfileDomPhotos includes new X media grid role="link" cards and skips quoted role="link" cards', () => {
    const { api } = harness();
    const gridCard = (postId) => ({
        getAttribute: name => (name === 'data-href' ? `/Nicht40490/status/${postId}` : null),
        closest: () => null
    });
    const quotedCard = {
        getAttribute: () => '/other/status/999',
        closest: sel => (sel === 'article' ? {} : null)
    };
    const makeLink = (href, roleLink, imgSrc, fiberProps) => ({
        getAttribute: name => (name === 'href' ? href : ''),
        closest: sel => (sel === 'div[role="link"][tabindex="0"]' ? roleLink : null),
        querySelector: () => (imgSrc ? { src: imgSrc } : null),
        __reactFiber$test: fiberProps ? { memoizedProps: fiberProps, return: null } : undefined
    });
    const root = {
        querySelectorAll: () => [
            makeLink('/Nicht40490/status/111/photo/1', gridCard('111'), 'https://pbs.twimg.com/media/P1?format=jpg&name=medium', {
                link: { href: '/Nicht40490/status/111/photo/1' },
                media: { type: 'photo', media_url_https: 'https://pbs.twimg.com/media/P1.jpg', original_info: { width: 3112, height: 2110 } }
            }),
            makeLink('/Nicht40490/status/111/photo/2', gridCard('111'), 'https://pbs.twimg.com/media/P2?format=jpg&name=medium', {
                link: { href: '/Nicht40490/status/111/photo/2' },
                media: { type: 'photo', media_url_https: 'https://pbs.twimg.com/media/P2.jpg', original_info: { width: 1200, height: 1800 } }
            }),
            makeLink('/other/status/999/photo/1', quotedCard, 'https://pbs.twimg.com/media/Quoted?format=jpg&name=medium', null)
        ]
    };
    const photos = api.collectProfileDomPhotos(root, 'Nicht40490');
    assert.deepEqual(Array.from(photos, p => [p.postId, p.photoIndex, p.width, p.height, p.url]), [
        ['111', 1, 3112, 2110, 'https://pbs.twimg.com/media/P1?format=jpg&name=orig'],
        ['111', 2, 1200, 1800, 'https://pbs.twimg.com/media/P2?format=jpg&name=orig']
    ]);
});

test('computeLightboxPan centers cursor focus and reaches full edges within margin', () => {
    const { api } = harness();
    const rect = { left: 100, top: 50, width: 1000, height: 800 };
    assert.deepEqual(
        JSON.parse(JSON.stringify(api.computeLightboxPan(600, 450, rect, 1200, 1600))),
        { scrollLeft: 600, scrollTop: 800 }
    );
    assert.deepEqual(
        JSON.parse(JSON.stringify(api.computeLightboxPan(180, 114, rect, 1200, 1600))),
        { scrollLeft: 0, scrollTop: 0 }
    );
    assert.deepEqual(
        JSON.parse(JSON.stringify(api.computeLightboxPan(1020, 786, rect, 1200, 1600))),
        { scrollLeft: 1200, scrollTop: 1600 }
    );
    assert.deepEqual(
        JSON.parse(JSON.stringify(api.computeLightboxPan(350, 250, rect, 0, 1000))),
        { scrollLeft: 0, scrollTop: 202 }
    );
});
