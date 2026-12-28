import { test, expect } from "../utils/playwright-fixtures.js";
import { closeServer, generateTestItems, loadFixtureState, makeCustomHandler, makeGate, makeGatedHandler, makePaginatedHandler } from "../utils/fixed-state-server.js";
import { makeFailingItemsHandler, MAX_REQUESTS_WITH_FAILURES, MIN_REQUESTS_WITH_FAILURES, passTime, TIME_TO_RECOVER, TIME_WITH_FAILURES } from "../utils/request-backoff.js";

const COLLECTION_KEY = 'CSB4KZUU';
const TOP_ITEMS_PATH = '/api/users/1/items/top';
const COLLECTION_ITEMS_PATH = `/api/users/1/collections/${COLLECTION_KEY}/items/top`;

// Serves the first page (start=0) from a paginated item set and fails every subsequent page
// with a 400. The first failure puts the request type into requestWithBackoff's backoff
// window; while it is active, every new page request is queued and synchronously drops the
// previously queued one (there is a single waiting slot per request type).
function makeFirstPageOnlyHandler(urlPath, allItems) {
	const paginated = makePaginatedHandler(urlPath, allItems);
	let failedCount = 0;
	const handler = (req, resp) => {
		const parsedUrl = new URL(req.url, 'http://localhost');
		if (parsedUrl.pathname !== urlPath) {
			return false;
		}
		const start = parseInt(parsedUrl.searchParams.get('start') || '0');
		if (req.method !== 'OPTIONS' && start > 0) {
			failedCount++;
			resp.statusCode = 400;
			resp.setHeader('Access-Control-Allow-Origin', '*');
			resp.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
			resp.setHeader('Access-Control-Allow-Headers', '*');
			resp.setHeader('Access-Control-Expose-Headers', '*');
			resp.end('Bad Request');
			return true;
		}
		return paginated(req, resp);
	};
	handler.getFailedCount = () => failedCount;
	return handler;
}

const isSearchFor = phrase => request => {
	const url = new URL(request.url());
	return url.pathname === TOP_ITEMS_PATH && url.searchParams.get('q') === phrase;
};

test.describe('Request backoff', () => {
	let server;

	test.afterEach(async () => {
		await closeServer(server);
	});

	// With ITEMS_IN_COLLECTION in the API-error backoff window, scrolling the items table
	// into unfetched rows makes useInfiniteLoader request a new range while another is
	// queued. Queueing the new range synchronously DROPs the queued one, which in turn triggers
	// a change of isItemLoaded's identity, resets the loader and immediately re-requests them,
	// dropping the newer range in turn. The result is a synchronous REQUEST/DROP loop commits on
	// every cycle until React throws "Maximum update depth exceeded".
	test('scrolling into unfetched items during backoff must not crash the items table', async ({ page, serverPort }) => {
		const items = generateTestItems(300, { keyPrefix: 'BCKF', titlePrefix: 'Backoff Item', collections: [COLLECTION_KEY] });
		const collectionItemsHandler = makeFirstPageOnlyHandler(COLLECTION_ITEMS_PATH, items);
		const handlers = [
			collectionItemsHandler,
			// catch-all for any other API requests (e.g. tags)
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		];

		const errors = [];
		page.on('pageerror', error => errors.push(error.message));
		page.on('console', message => {
			if (message.type() === 'error') {
				errors.push(message.text());
			}
		});

		server = await loadFixtureState('desktop-test-user-library-view', serverPort, page, handlers);

		await page.getByRole('treeitem', { name: 'Algorithms' }).click();

		// The first page (start=0) loads with Total-Results: 300, leaving rows 23-299
		// unfetched, so the infinite loader immediately requests the rows just below the
		// fold. That request fails with a 400, opening the backoff window;
		await expect(page.getByRole('row', { name: 'Backoff Item 000' })).toBeVisible();
		await expect.poll(() => collectionItemsHandler.getFailedCount()).toBeGreaterThan(0);

		// Scroll down in viewport-sized steps.
		for (let i = 1; i <= 3; i++) {
			await page.evaluate(scrollTop => {
				const el = document.querySelector('.items-table-body');
				if (el) {
					el.scrollTop = scrollTop;
				}
			}, i * 500);
			await page.waitForTimeout(250);
		}

		expect(errors.filter(text => /Maximum update depth|Minified React error #185/.test(text))).toEqual([]);
		await expect(page.locator('.crash-handler')).toHaveCount(0);

		// The table must still be alive: scrolling back up shows the fetched first page.
		await page.evaluate(() => {
			const el = document.querySelector('.items-table-body');
			if (el) {
				el.scrollTop = 0;
			}
		});
		await expect(page.getByRole('row', { name: 'Backoff Item 000' })).toBeVisible();
	});

	test('A failing request for the first items is retried once per backoff delay', async ({ page, serverPort }) => {
		const itemsHandler = makeFailingItemsHandler(TOP_ITEMS_PATH);
		await page.clock.install();
		server = await loadFixtureState('desktop-test-user-library-view', serverPort, page, [
			itemsHandler,
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		], {
			patchState: state => {
				delete state.libraries.u1.itemsTop;
				return state;
			}
		});

		await passTime(page, TIME_WITH_FAILURES);
		expect(itemsHandler.getRequestCount()).toBeLessThanOrEqual(MAX_REQUESTS_WITH_FAILURES);
		expect(itemsHandler.getRequestCount()).toBeGreaterThanOrEqual(MIN_REQUESTS_WITH_FAILURES);

		itemsHandler.recover();
		await passTime(page, TIME_TO_RECOVER);
		await page.clock.resume();
		await expect(page.getByRole('row', { name: 'Backoff Item 000' })).toBeVisible();
	});

	// The number of items in the collection is known, so the table renders rows straight away and these
	// are requested by the infinite loader
	test('A failing request for items in view is retried once per backoff delay', async ({ page, serverPort }) => {
		const itemsHandler = makeFailingItemsHandler(COLLECTION_ITEMS_PATH);
		await page.clock.install();
		server = await loadFixtureState('desktop-test-user-library-view', serverPort, page, [
			itemsHandler,
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		]);

		await page.getByRole('treeitem', { name: 'Algorithms' }).click();
		await expect.poll(() => itemsHandler.getRequestCount()).toBe(1);

		await passTime(page, TIME_WITH_FAILURES);
		expect(itemsHandler.getRequestCount()).toBeLessThanOrEqual(MAX_REQUESTS_WITH_FAILURES);
		expect(itemsHandler.getRequestCount()).toBeGreaterThanOrEqual(MIN_REQUESTS_WITH_FAILURES);

		itemsHandler.recover();
		await passTime(page, TIME_TO_RECOVER);
		await page.clock.resume();
		await expect(page.getByRole('row', { name: 'Backoff Item 000' })).toBeVisible();
	});

	test('Results of a search are requested once when an earlier search completes in the meantime', async ({ page, serverPort }) => {
		const earlierGate = makeGate();
		const laterGate = makeGate();
		const makeSearchHandler = (phrase, gate) => {
			const items = generateTestItems(3, { keyPrefix: phrase.toUpperCase(), titlePrefix: `Result for ${phrase}` });
			const gated = makeGatedHandler(TOP_ITEMS_PATH, items, gate);
			return (req, resp) => new URL(req.url, 'http://localhost').searchParams.get('q') === phrase && gated(req, resp);
		};
		server = await loadFixtureState('desktop-test-user-library-view', serverPort, page, [
			makeCustomHandler(`${TOP_ITEMS_PATH}/tags`, []),
			makeSearchHandler('alpha', earlierGate),
			makeSearchHandler('beta', laterGate),
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		]);
		let laterRequestCount = 0;
		page.on('request', request => {
			if(isSearchFor('beta')(request)) {
				laterRequestCount++;
			}
		});

		const searchBox = page.getByRole('searchbox', { name: 'Title, Creator, Year' });
		const earlierRequest = page.waitForRequest(isSearchFor('alpha'));
		await searchBox.fill('alpha');
		await earlierRequest;
		const laterRequest = page.waitForRequest(isSearchFor('beta'));
		await searchBox.fill('beta');
		await laterRequest;

		const earlierResponse = page.waitForResponse(response => isSearchFor('alpha')(response.request()));
		earlierGate.release();
		await (await earlierResponse).finished();
		laterGate.release();

		await expect(page.getByRole('row', { name: 'Result for beta 000' })).toBeVisible();
		expect(laterRequestCount).toBe(1);
	});

	// Both searches request the same range of items. The earlier one never completes in this test.
	test('A failing search is retried while an earlier search is still pending', async ({ page, serverPort }) => {
		const earlierHandler = makeGatedHandler(TOP_ITEMS_PATH, [], makeGate());
		const laterHandler = makeFailingItemsHandler(TOP_ITEMS_PATH);
		const getPhrase = req => new URL(req.url, 'http://localhost').searchParams.get('q');
		await page.clock.install();
		server = await loadFixtureState('desktop-test-user-library-view', serverPort, page, [
			makeCustomHandler(`${TOP_ITEMS_PATH}/tags`, []),
			(req, resp) => getPhrase(req) === 'alpha' && earlierHandler(req, resp),
			(req, resp) => getPhrase(req) === 'beta' && laterHandler(req, resp),
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		]);

		const searchBox = page.getByRole('searchbox', { name: 'Title, Creator, Year' });
		const earlierRequest = page.waitForRequest(isSearchFor('alpha'));
		await searchBox.fill('alpha');
		await earlierRequest;
		const laterResponse = page.waitForResponse(response => isSearchFor('beta')(response.request()));
		await searchBox.fill('beta');
		expect((await laterResponse).status()).toBe(400);

		laterHandler.recover();
		await passTime(page, TIME_TO_RECOVER);
		await page.clock.resume();
		await expect(page.getByRole('row', { name: 'Backoff Item 000' })).toBeVisible();
	});

	test('Failing requests for tags do not multiply with every search', async ({ page, serverPort }) => {
		const phrases = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'];
		const isColoredTagsRequest = req => new URL(req.url, 'http://localhost').searchParams.has('tag');
		const tagsHandler = makeFailingItemsHandler(`${TOP_ITEMS_PATH}/tags`);
		const coloredTagsHandler = makeFailingItemsHandler(`${TOP_ITEMS_PATH}/tags`);
		await page.clock.install();
		server = await loadFixtureState('desktop-test-user-library-view', serverPort, page, [
			(req, resp) => (isColoredTagsRequest(req) ? coloredTagsHandler : tagsHandler)(req, resp),
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		]);

		const searchBox = page.getByRole('searchbox', { name: 'Title, Creator, Year' });
		for (const phrase of phrases) {
			const request = page.waitForRequest(isSearchFor(phrase));
			await searchBox.fill(phrase);
			await request;
		}

		// every search is requested at least once, only the current one is retried afterwards
		await passTime(page, 45);
		const getCounts = () => [tagsHandler, coloredTagsHandler].map(handler => handler.getRequestCount());
		const initialCounts = getCounts();
		// longer than the longest delay, which is a minute
		await passTime(page, 65);
		for (const [index, count] of getCounts().entries()) {
			expect(count - initialCounts[index]).toBeGreaterThanOrEqual(1);
			expect(count - initialCounts[index]).toBeLessThan(phrases.length);
		}
	});
});
