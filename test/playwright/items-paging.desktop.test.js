import { test, expect } from "../utils/playwright-fixtures.js";
import { closeServer, generateTestItems, loadFixtureState, makeCustomHandler, makeGate, makePaginatedHandler } from "../utils/fixed-state-server.js";
import { generateTrashItems, getNumberedNames, makeTrashItemsHandler, recordTrashItemsRequests, withDeletedCollections } from "../utils/trash-paging.js";

const COLLECTION_KEY = 'CSB4KZUU';
const COLLECTION_ITEMS_PATH = `/api/users/1/collections/${COLLECTION_KEY}/items/top`;
const ROW_HEIGHT = 26;
// 120 rows per second, slow enough for rows to be requested on the way
const SLOW_SCROLL = { rowsPerStep: 6, msPerStep: 50 };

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

// Scrolls the items table to `toRow` in steps of `rowsPerStep` rows, `msPerStep` apart on the
// page's clock, so that the scroll speed seen by the page doesn't depend on how quickly the browser
// renders. Every step waits for the rendered rows to move. Requires page.clock.install() before the
// page loads. The clock stays paused afterwards.
async function scrollItemsTableInSteps(page, { toRow, rowsPerStep, msPerStep }) {
	await page.clock.pauseAt(Date.now() + 1000);
	for(let step = 1; step <= Math.ceil(toRow / rowsPerStep); step++) {
		const row = Math.min(step * rowsPerStep, toRow);
		await page.evaluate(scrollTop => new Promise(resolve => {
			const tableBody = document.querySelector('.items-table-body');
			const getFirstRenderedRow = () => tableBody.querySelector('[role="row"]').getAttribute('aria-rowindex');
			const firstRenderedRow = getFirstRenderedRow();
			const observer = new MutationObserver(() => {
				if(getFirstRenderedRow() !== firstRenderedRow) {
					observer.disconnect();
					resolve();
				}
			});
			observer.observe(tableBody, { childList: true, subtree: true, attributeFilter: ['aria-rowindex'] });
			tableBody.scrollTop = scrollTop;
		}), row * ROW_HEIGHT);
		await page.clock.runFor(msPerStep);
	}
}

// Opens the trash with 1000 items and a deleted collection per name. Requests are recorded once
// the first page of items has loaded.
async function openTrashWithDeletedCollections(page, serverPort, collectionNames, { gate = null } = {}) {
	await page.clock.install();
	const server = await loadFixtureState('desktop-test-user-trash-view', serverPort, page, [
		makeTrashItemsHandler(generateTrashItems(1000), { gate }),
		makeCustomHandler('/api/', [], { totalResults: 0 }),
	], withDeletedCollections(collectionNames));
	const requests = recordTrashItemsRequests(page);
	return { server, requests };
}

// Opens a collection with 1000 items. The fixture records 23 items in the collection, so the
// first page stops there; the table can scroll further once the server has reported 1000, i.e.
// once the next page has been requested.
async function openCollectionWithManyItems(page, serverPort) {
	await page.clock.install();
	const items = generateTestItems(1000, { keyPrefix: 'PAGE', titlePrefix: 'Paging Item', collections: [COLLECTION_KEY] });
	const server = await loadFixtureState('desktop-test-user-library-view', serverPort, page, [
		makePaginatedHandler(COLLECTION_ITEMS_PATH, items),
		makeCustomHandler('/api/', [], { totalResults: 0 }),
	]);
	const requests = recordItemsPageRequests(page);
	await page.getByRole('treeitem', { name: 'Algorithms' }).click();
	await expect(page.getByRole('row', { name: 'Paging Item 000' })).toBeVisible();
	await expect.poll(() => requests.some(({ start }) => start === 23)).toBe(true);
	return { server, requests };
}

test.describe('Items table paging', () => {
	let server;

	test.afterEach(async () => {
		await closeServer(server);
	});

	test('Scrolling slowly loads rows ahead while still scrolling, at least 50 items per page', async ({ page, serverPort }) => {
		let requests;
		({ server, requests } = await openCollectionWithManyItems(page, serverPort));

		await scrollItemsTableInSteps(page, { toRow: 120, ...SLOW_SCROLL });

		// The clock is paused, so this row can only have been requested while scrolling
		await expect(page.getByRole('row', { name: 'Paging Item 120' })).toBeVisible();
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

	test('Dragging the scrollbar quickly only loads where scrolling stops', async ({ page, serverPort }) => {
		let requests;
		({ server, requests } = await openCollectionWithManyItems(page, serverPort));
		const requestsBeforeDrag = requests.length;

		// About 5600 rows per second
		await scrollItemsTableInSteps(page, { toRow: 900, rowsPerStep: 90, msPerStep: 16 });
		await page.clock.resume();
		await expect(page.getByRole('row', { name: 'Paging Item 900' })).toBeVisible();

		// The first step loads straight away. Loading the rows in view at every step would take 10
		// requests.
		expect(requests.length - requestsBeforeDrag).toBeLessThanOrEqual(2);
	});
});

test.describe('Trash paging with deleted collections', () => {
	let server;

	test.afterEach(async () => {
		await closeServer(server);
	});

	test('Scrolling requests every item once while collections are listed above', async ({ page, serverPort }) => {
		const gate = makeGate();
		let requests;
		({ server, requests } = await openTrashWithDeletedCollections(page, serverPort, getNumberedNames('Zebra', 30), { gate }));
		// In descending order of titles the collections come before all items
		await page.getByRole('columnheader', { name: 'Title' }).click();
		await expect(page.getByRole('row', { name: 'Zebra 29' })).toHaveAttribute('aria-rowindex', '1');
		const requestsBeforeScrolling = requests.length;

		// Responses are held back, so that rows scroll into view while earlier pages are loading
		await scrollItemsTableInSteps(page, { toRow: 160, ...SLOW_SCROLL });

		// The first page after sorting has loaded 50 items
		await expect.poll(() => requests.slice(requestsBeforeScrolling)).toEqual([
			{ start: 50, limit: 50 },
			{ start: 100, limit: 50 },
			{ start: 150, limit: 50 },
		]);

		await page.clock.resume();
		gate.release();
		// 30 collections and 134 items come before it
		await expect(page.getByRole('row', { name: 'Trash Item 865' })).toHaveAttribute('aria-rowindex', '165');
	});

	test('Collections are listed in sort order while only some of the items have loaded', async ({ page, serverPort }) => {
		({ server } = await openTrashWithDeletedCollections(page, serverPort, ['Aardvark', 'Trash Item 100 Mid', 'Zebra']));

		await expect(page.getByRole('row', { name: 'Aardvark' })).toHaveAttribute('aria-rowindex', '1');

		// Loads the items "Trash Item 100 Mid" sorts between
		await scrollItemsTableTo(page, 90 * ROW_HEIGHT);
		await expect(page.getByRole('row', { name: 'Trash Item 100 Mid' })).toHaveAttribute('aria-rowindex', '103');

		await scrollItemsTableTo(page, 1003 * ROW_HEIGHT);
		await expect(page.getByRole('row', { name: 'Zebra' })).toHaveAttribute('aria-rowindex', '1003');
	});

	test('Collections without a value in the sort column are listed at the end, not after the loaded rows', async ({ page, serverPort }) => {
		({ server } = await openTrashWithDeletedCollections(page, serverPort, getNumberedNames('Aardvark', 30)));
		await expect(page.getByRole('row', { name: 'Aardvark 00' })).toHaveAttribute('aria-rowindex', '1');

		await page.getByRole('columnheader', { name: 'Creator' }).click();
		await expect(page.getByRole('row', { name: 'Trash Item 000' })).toHaveAttribute('aria-rowindex', '1');

		await scrollItemsTableTo(page, 60 * ROW_HEIGHT);
		await expect(page.getByRole('row', { name: 'Trash Item 080' })).toBeVisible();
		await expect(page.getByRole('row', { name: /Aardvark/ })).toHaveCount(0);

		await scrollItemsTableTo(page, 1030 * ROW_HEIGHT);
		await expect(page.getByRole('row', { name: /Aardvark/ }).last()).toHaveAttribute('aria-rowindex', '1030');
	});
});
