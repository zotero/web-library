import { test, expect } from "../utils/playwright-fixtures.js";
import { closeServer, generateTestItems, loadFixtureState, makeCustomHandler, makeGate, makePaginatedHandler } from "../utils/fixed-state-server.js";
import { generateTrashItems, getConsecutivePages, getNumberedNames, makeTrashItemsHandler, recordTrashItemsRequests, withDeletedCollections } from "../utils/trash-paging.js";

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

// Scrolls the items table to `toRow` over `frames` animation frames, like dragging the scrollbar or
// scrolling with a trackpad, and returns the text of the rows rendered once scrolling ends.
async function scrollItemsTableOverFrames(page, { toRow, frames }) {
	return page.evaluate(({ targetScrollTop, frames }) => new Promise(resolve => {
		const tableBody = document.querySelector('.items-table-body');
		const startScrollTop = tableBody.scrollTop;
		let frame = 0;
		const nextFrame = () => {
			frame++;
			tableBody.scrollTop = startScrollTop + (targetScrollTop - startScrollTop) * frame / frames;
			if(frame < frames) {
				requestAnimationFrame(nextFrame);
				return;
			}
			// let the last position render
			requestAnimationFrame(() => requestAnimationFrame(() => {
				resolve([...tableBody.querySelectorAll('[role="row"]')].map(row => row.textContent));
			}));
		};
		requestAnimationFrame(nextFrame);
	}), { targetScrollTop: toRow * ROW_HEIGHT, frames });
}

// Scrolls the items table to `toRow` at about 80 rows per second, slow enough for rows to be
// requested on the way.
async function scrollItemsTableSlowlyTo(page, toRow) {
	for(let row = 4; row <= toRow; row += 4) {
		await scrollItemsTableTo(page, row * ROW_HEIGHT);
		await page.waitForTimeout(50);
	}
}

// Opens the trash with 1000 items and a deleted collection per name. Requests are recorded once
// the first page of items has loaded.
async function openTrashWithDeletedCollections(page, serverPort, collectionNames, { gate = null } = {}) {
	const server = await loadFixtureState('desktop-test-user-trash-view', serverPort, page, [
		makeTrashItemsHandler(generateTrashItems(1000), { gate }),
		makeCustomHandler('/api/', [], { totalResults: 0 }),
	], withDeletedCollections(collectionNames));
	const requests = recordTrashItemsRequests(page);
	return { server, requests };
}

async function openCollectionWithManyItems(page, serverPort, count = 1000) {
	const items = generateTestItems(count, { keyPrefix: 'PAGE', titlePrefix: 'Paging Item', collections: [COLLECTION_KEY] });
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
-
	test('Dragging the scrollbar quickly only loads where scrolling stops', async ({ page, serverPort }) => {
		let requests;
		({ server, requests } = await openCollectionWithManyItems(page, serverPort, 10000));
		// The fixture records 23 items in the collection; the next page is requested once the
		// server has reported 10000, i.e. once the table can scroll that far.
		await expect.poll(() => requests.some(({ start }) => start === 23)).toBe(true);
		const requestsBeforeDrag = requests.length;

		await scrollItemsTableOverFrames(page, { toRow: 5000, frames: 60 });
		await expect(page.getByRole('row', { name: 'Paging Item 5005' })).toBeVisible();

		// Requesting the rows in view on every frame would take 60 requests
		expect(requests.length - requestsBeforeDrag).toBeLessThanOrEqual(5);
	});

	test('Scrolling slowly loads rows ahead while still scrolling', async ({ page, serverPort }) => {
		let requests;
		({ server, requests } = await openCollectionWithManyItems(page, serverPort));
		await expect.poll(() => requests.some(({ start }) => start === 23)).toBe(true);

		// About 50 rows per second at 60 frames per second
		const rowTexts = await scrollItemsTableOverFrames(page, { toRow: 150, frames: 180 });

		expect(rowTexts.some(text => text.includes('Paging Item 150'))).toBe(true);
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
		await scrollItemsTableSlowlyTo(page, 160);

		// The first page after sorting has loaded 50 items
		const scrollRequests = requests.slice(requestsBeforeScrolling);
		expect(scrollRequests).toEqual(getConsecutivePages(scrollRequests, 50, 50));
		expect(scrollRequests.length).toBeGreaterThanOrEqual(3);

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
