import { test, expect } from "../utils/playwright-fixtures.js";
import { closeServer, getServer, makeCustomHandler, makeGate } from "../utils/fixed-state-server.js";
import { waitForLoad } from "../utils/common.js";
import { generateTrashItems, getConsecutivePages, getNumberedNames, makeTrashItemsHandler, recordTrashItemsRequests, withDeletedCollections } from "../utils/trash-paging.js";

const LIST_ROW_HEIGHT = 61;

const getItemsList = page => page.getByRole('list', { name: 'items' });

// Scrolls the items list to `toRow` at about 80 rows per second, slow enough for rows to be
// requested on the way.
async function scrollItemsListSlowlyTo(page, toRow) {
	for(let row = 4; row <= toRow; row += 4) {
		await getItemsList(page).evaluate((list, scrollTop) => {
			list.firstElementChild.scrollTop = scrollTop;
		}, row * LIST_ROW_HEIGHT);
		await page.waitForTimeout(50);
	}
}

test.describe('Trash paging with deleted collections', () => {
	let server;

	test.afterEach(async () => {
		await closeServer(server);
	});

	test('Scrolling requests every item once while collections are listed above', async ({ page, serverPort }) => {
		const gate = makeGate();
		server = await getServer('mobile-test-user-trash-collection-details-view', serverPort, [
			makeTrashItemsHandler(generateTrashItems(1000), { gate }),
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		], withDeletedCollections(getNumberedNames('Aardvark', 30)));
		await page.goto(`http://localhost:${serverPort}/testuser/trash/item-list`);
		await waitForLoad(page);
		// In ascending order of titles the collections come before all items
		await expect(getItemsList(page).getByRole('listitem').first()).toContainText('Aardvark 00');
		const requests = recordTrashItemsRequests(page);

		// Responses are held back, so that rows scroll into view while earlier pages are loading
		await scrollItemsListSlowlyTo(page, 160);

		// The first page has loaded 51 items
		expect(requests).toEqual(getConsecutivePages(requests, 51, 50));
		expect(requests.length).toBeGreaterThanOrEqual(3);

		gate.release();
		// 30 collections and 135 items come before it
		await expect(getItemsList(page).locator('[data-index="165"]')).toContainText('Trash Item 135');
	});
});
