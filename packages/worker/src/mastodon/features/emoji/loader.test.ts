import { IDBFactory } from 'fake-indexeddb';

const emoji = {
  hexcode: '1F600',
  label: 'grinning face',
  unicode: '😀',
  group: 0,
  order: 1,
  tags: ['face'],
};

const respondWith = (path: string): unknown => {
  if (path.includes('custom_emojis')) {
    return [
      {
        shortcode: 'party',
        url: 'https://example.com/party.png',
        static_url: 'https://example.com/party.png',
        visible_in_picker: true,
      },
    ];
  }
  return path.includes('compact')
    ? [{ ...emoji }]
    : { '1F600': ['grinning_face'] };
};

/** The modules as another page or the Web Worker loads them: only IndexedDB is shared. */
const openRealm = async () => {
  vi.resetModules();
  const database = await import('./database');
  const loader = await import('./loader');
  return { database, loader };
};

/** Every write to `store` fails, as when the page goes away before it is made. */
const interruptWrites = (store: string) => {
  const put = IDBObjectStore.prototype.put;
  return vi
    .spyOn(IDBObjectStore.prototype, 'put')
    .mockImplementation(function (this: IDBObjectStore, value, key) {
      if (this.name === store) {
        throw new Error('interrupted');
      }
      return put.call(this, value, key);
    });
};

describe('emoji loader', () => {
  beforeEach(() => {
    indexedDB = new IDBFactory();
    vi.stubGlobal(
      'fetch',
      vi.fn((url: URL) =>
        Promise.resolve(
          new Response(JSON.stringify(respondWith(url.href)), {
            headers: { ETag: '"1"' },
          }),
        ),
      ),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test('imports a locale in the page and the worker at once', async () => {
    const page = await openRealm();
    const worker = await openRealm();

    // Both start before either has stored anything, and the worker ends first.
    const respond = vi.mocked(fetch).getMockImplementation();
    let release = () => {};
    const workerEnded = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(fetch).mockImplementationOnce(async (...args) => {
      await workerEnded;
      return respond?.(...args) ?? Response.error();
    });
    const pageImport = page.loader.importEmojiData('en');
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalled();
    });
    await worker.loader.importEmojiData('en');
    release();
    await pageImport;

    for (const { database } of [page, worker]) {
      await expect(database.loadAllUnicodeEmojis('en')).resolves.toMatchObject([
        { hexcode: '1F600', shortcodes: ['grinning_face'] },
      ]);
    }
  });

  test('does not fetch a locale that is already stored', async () => {
    const first = await openRealm();
    await first.loader.importEmojiData('en');
    vi.mocked(fetch).mockClear();

    const second = await openRealm();
    await second.loader.importEmojiData('en');

    expect(fetch).not.toHaveBeenCalled();
  });

  test.each([
    {
      store: 'en',
      load: 'importEmojiData',
      read: 'loadAllUnicodeEmojis',
    },
    {
      store: 'shortcodes',
      load: 'importLegacyShortcodes',
      read: 'loadAllShortcodes',
    },
    {
      store: 'custom',
      load: 'importCustomEmojiData',
      read: 'loadAllCustomEmoji',
    },
  ] as const)(
    'imports $store again after an import that stored nothing',
    async ({ store, load, read }) => {
      const interrupted = await openRealm();
      const writes = interruptWrites(store);
      await expect(interrupted.loader[load]('en')).rejects.toThrow();
      writes.mockRestore();

      const next = await openRealm();
      await next.loader[load]('en');

      await expect(next.database[read]('en')).resolves.toHaveLength(1);
      // The custom emoji's ETag is not sent for emoji that were not stored.
      for (const [, init] of vi.mocked(fetch).mock.calls) {
        expect(new Headers(init?.headers).has('If-None-Match')).toBe(false);
      }
    },
  );
});
