import { test, expect } from "../utils/playwright-fixtures.js";
import { closeServer, loadFixtureState, makeCustomHandler } from "../utils/fixed-state-server.js";
import { makeFailingItemsHandler, MAX_REQUESTS_WITH_FAILURES, MIN_REQUESTS_WITH_FAILURES, passTime, TIME_TO_RECOVER, TIME_WITH_FAILURES } from "../utils/request-backoff.js";

const COLLECTION_KEY = 'WTTJ2J56';

test.describe('Request backoff', () => {
	let server;

	test.afterEach(async () => {
		await closeServer(server);
	});

	test('A failing request for the first items is retried once per backoff delay', async ({ page, serverPort }) => {
		const itemsHandler = makeFailingItemsHandler(`/api/users/1/collections/${COLLECTION_KEY}/items/top`);
		await page.clock.install();
		server = await loadFixtureState('mobile-test-user-item-list-view', serverPort, page, [
			itemsHandler,
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		], {
			patchState: state => {
				delete state.libraries.u1.itemsByCollection[COLLECTION_KEY];
				return state;
			}
		});

		await passTime(page, TIME_WITH_FAILURES);
		expect(itemsHandler.getRequestCount()).toBeLessThanOrEqual(MAX_REQUESTS_WITH_FAILURES);
		expect(itemsHandler.getRequestCount()).toBeGreaterThanOrEqual(MIN_REQUESTS_WITH_FAILURES);

		itemsHandler.recover();
		await passTime(page, TIME_TO_RECOVER);
		await page.clock.resume();
		await expect(page.getByRole('list', { name: 'items' }).getByRole('listitem').first()).toContainText('Backoff Item 000');
	});
});
