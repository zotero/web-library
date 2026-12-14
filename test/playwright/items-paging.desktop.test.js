import { test, expect } from "../utils/playwright-fixtures.js";
import { closeServer, generateTestItems, loadFixtureState, makeCustomHandler, makePaginatedHandler } from "../utils/fixed-state-server.js";

const COLLECTION_KEY = 'CSB4KZUU';
const COLLECTION_ITEMS_PATH = `/api/users/1/collections/${COLLECTION_KEY}/items/top`;
const ROW_HEIGHT = 26;

function recordItemsPageRequests(page) {
	const requests = [];
	page.on('request', request => {
		const url = new URL(request.url());
		if(request.method() === 'GET' && url.pathname === COLLECTION_ITEMS_PATH) {
			requests.push({ start: Number(url.searchParams.get('start')), limit: Number(url.searchParams.get('limit')) });
		}
	});
	return requests;
}

async function scrollItemsTableTo(page, scrollTop) {
	await page.evaluate(scrollTop => {
		document.querySelector('.items-table-body').scrollTop = scrollTop;
	}, scrollTop);
}

async function openCollectionWithManyItems(page, serverPort) {
	const items = generateTestItems(1000, { keyPrefix: 'PAGE', titlePrefix: 'Paging Item', collections: [COLLECTION_KEY] });
	const server = await loadFixtureState('desktop-test-user-library-view', serverPort, page, [
		makePaginatedHandler(COLLECTION_ITEMS_PATH, items),
		makeCustomHandler('/api/', [], { totalResults: 0 }),
	]);
	const requests = recordItemsPageRequests(page);
	await page.getByRole('treeitem', { name: 'Algorithms' }).click();
	await expect(page.getByRole('row', { name: 'Paging Item 000' })).toBeVisible();
	return { server, requests };
}

test.describe('Items table paging', () => {
	let server;

	test.afterEach(async () => {
		await closeServer(server);
	});

	test('Scrolling a few rows at a time requests at least 50 items per page', async ({ page, serverPort }) => {
		let requests;
		({ server, requests } = await openCollectionWithManyItems(page, serverPort));

		for(let i = 1; i <= 50; i++) {
			await scrollItemsTableTo(page, i * 4 * ROW_HEIGHT);
			await page.waitForTimeout(50);
		}
		await expect(page.getByRole('row', { name: 'Paging Item 210' })).toBeVisible();

		// The fixture records 23 items in the collection, so the first page stops there; the
		// server then reports 1000.
		const [firstPage, ...laterPages] = requests;
		expect(firstPage).toEqual({ start: 0, limit: 23 });
		expect(laterPages.length).toBeGreaterThan(1);
		for(const { limit } of laterPages) {
			expect(limit).toBeGreaterThanOrEqual(50);
			expect(limit).toBeLessThanOrEqual(100);
		}
	});

	test('A range of more than 100 items is fetched as even pages of at most 100', async ({ page, serverPort }) => {
		await page.setViewportSize({ width: 1280, height: 3200 });
		let requests;
		({ server, requests } = await openCollectionWithManyItems(page, serverPort));
		await expect(page.getByRole('row', { name: 'Paging Item 100' })).toBeVisible();
		const requestsBeforeJump = requests.length;

		await scrollItemsTableTo(page, 500 * ROW_HEIGHT);
		await expect(page.getByRole('row', { name: 'Paging Item 500' })).toBeVisible();
		await expect(page.getByRole('row', { name: 'Paging Item 600' })).toBeVisible();

		const jumpRequests = requests.slice(requestsBeforeJump).sort((a, b) => a.start - b.start);
		expect(jumpRequests).toHaveLength(2);
		const [first, second] = jumpRequests;
		expect(first.limit + second.limit).toBeGreaterThan(100);
		expect(Math.abs(first.limit - second.limit)).toBeLessThanOrEqual(1);
		expect(second.start).toBe(first.start + first.limit);
	});
});
