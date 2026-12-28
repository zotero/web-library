import { test, expect } from '../utils/playwright-fixtures.js';
import { closeServer, getServer, generateTestItems, generateTestTags, loadFixtureState, makeCustomHandler, makeGate, makeGatedHandler, makePaginatedHandler } from '../utils/fixed-state-server.js';
import { getPatchedState, getStateWithout } from '../utils/state.js';
import { waitForLoad } from '../utils/common.js';
import testUserManageTags from '../fixtures/response/test-user-manage-tags.json' with { type: 'json' };

// Navigate to an arbitrary path (e.g. a URL with a pre-selected tag) on a fixed-state server.
async function loadFixtureAtPath(stateName, path, serverPort, page, handlers = [], opts = {}) {
	const server = await getServer(stateName, serverPort, handlers, opts);
	await page.goto(`http://localhost:${serverPort}/${path}`);
	await waitForLoad(page);
	await page.waitForLoadState('networkidle');
	return server;
}

// Serve `count` generated tags as the top-level tag source and drop any colored tags, so the desktop
// tag selector list is deterministic regardless of the fixture's own tags. The same endpoint also
// serves the query-scoped request issued once a tag is selected.
const withGeneratedTags = count => {
	const handlers = [
		makePaginatedHandler('/api/users/1/items/top/tags', generateTestTags(count)),
		makeCustomHandler('/api/', [], { totalResults: 0 }), // catch-all for filtered item requests
	];
	const patchState = state => {
		let s = getStateWithout(state, 'libraries.u1.tagsTop');
		return getPatchedState(s, 'libraries.u1.tagColors', { value: [], lookup: {} });
	};
	return { handlers, patchState };
};

// Serves `/items?itemKey=` from `availableItems` and accepts every multi-item write. The `/items?itemKey=`
// responses are held until `gate` is released, if given.
const makeItemsHandler = (availableItems, { fetchedKeys, writes, gate = null }) => (req, resp) => {
	const url = new URL(req.url, 'http://localhost');
	if (url.pathname !== '/api/users/1/items') {
		return false;
	}
	resp.setHeader('Content-Type', 'application/json');
	resp.setHeader('Last-Modified-Version', '1000001');
	if (req.method === 'POST') {
		let body = '';
		req.on('data', chunk => body += chunk);
		req.on('end', () => {
			const multiPatch = JSON.parse(body);
			writes.push(multiPatch);
			resp.end(JSON.stringify({
				successful: Object.fromEntries(multiPatch.map((patch, index) => [index, { key: patch.key, data: patch }])),
				success: Object.fromEntries(multiPatch.map((patch, index) => [index, patch.key])),
				unchanged: {},
				failed: {},
			}));
		});
		return true;
	}
	const itemKeys = url.searchParams.get('itemKey')?.split(',') ?? [];
	fetchedKeys.push(...itemKeys);
	const items = availableItems.filter(item => itemKeys.includes(item.key));
	(gate?.ready ?? Promise.resolve()).then(() => {
		resp.setHeader('Total-Results', String(items.length));
		resp.end(JSON.stringify(items));
	});
	return true;
};

test.describe('Desktop Tag Selector -- pre-selected tags shown first', () => {
	let server;

	test.afterEach(async () => {
		await closeServer(server);
	});

	test('A pre-selected tag beyond the first fetched page is shown first and not duplicated', async ({ page, serverPort }) => {
		const { handlers, patchState } = withGeneratedTags(150);
		server = await loadFixtureAtPath('desktop-test-user-library-view', 'testuser/tags/Tag%20149', serverPort, page, handlers, { patchState });

		const selectedList = page.locator('.tag-selector-list.selected-tags');
		const mainList = page.locator('.tag-selector-container .tag-selector-list:not(.selected-tags)');

		// The selected tag surfaces in the dedicated selected row even though only the first page
		// (Tag 000..Tag 099) has been fetched.
		await expect(selectedList.getByRole('button', { name: 'Tag 149', exact: true })).toBeVisible();

		// It is not duplicated in the main list, while first-page tags are shown there.
		await expect(mainList.getByRole('button', { name: 'Tag 000', exact: true })).toBeVisible();
		await expect(mainList.getByRole('button', { name: 'Tag 149', exact: true })).toHaveCount(0);
	});

	test('Deselecting a tag returns it to its place in the list', async ({ page, serverPort }) => {
		const { handlers, patchState } = withGeneratedTags(10);
		server = await loadFixtureAtPath('desktop-test-user-library-view', 'testuser/tags/Tag%20005', serverPort, page, handlers, { patchState });

		const selectedList = page.locator('.tag-selector-list.selected-tags');
		const mainList = page.locator('.tag-selector-container .tag-selector-list:not(.selected-tags)');

		await expect(selectedList.getByRole('button', { name: 'Tag 005', exact: true })).toBeVisible();
		await expect(mainList.getByRole('button', { name: 'Tag 005', exact: true })).toHaveCount(0);

		// Clicking the selected tag deselects it; the selected row disappears and the tag is back in
		// the main list.
		await selectedList.getByRole('button', { name: 'Tag 005', exact: true }).click();
		await expect(page.locator('.tag-selector-list.selected-tags')).toHaveCount(0);
		await expect(mainList.getByRole('button', { name: 'Tag 005', exact: true })).toBeVisible();
	});

	test('Keyboard focus follows a tag selected with the keyboard and crosses between the rows', async ({ page, serverPort }) => {
		const { handlers, patchState } = withGeneratedTags(10);
		server = await loadFixtureAtPath('desktop-test-user-library-view', 'testuser', serverPort, page, handlers, { patchState });

		const selectedList = page.locator('.tag-selector-list.selected-tags');
		const mainList = page.locator('.tag-selector-container .tag-selector-list:not(.selected-tags)');

		// Focus a tag in the main list and select it with the keyboard.
		await mainList.getByRole('button', { name: 'Tag 003', exact: true }).focus();
		await page.keyboard.press('Enter');

		// Focus follows the tag into the selected row.
		const selectedTag = selectedList.getByRole('button', { name: 'Tag 003', exact: true });
		await expect(selectedTag).toBeFocused();
		await expect(mainList.getByRole('button', { name: 'Tag 000', exact: true })).toBeVisible();

		// Arrow navigation crosses from the selected row into the main list and back.
		await page.keyboard.press('ArrowDown');
		await expect(mainList.getByRole('button', { name: 'Tag 000', exact: true })).toBeFocused();
		await page.keyboard.press('ArrowUp');
		await expect(selectedTag).toBeFocused();
	});
});

test.describe('Desktop Tag Selector -- tags of a search', () => {
	let server;

	test.afterEach(async () => {
		await closeServer(server);
	});

	test('A late response to an earlier search does not replace tags of the current search', async ({ page, serverPort }) => {
		const TAGS_PATH = '/api/users/1/items/top/tags';
		const earlierGate = makeGate();
		// a request for colored tags lists them in the `tag` parameter
		const makeSearchHandler = (phrase, coloredTag, gate) => {
			const [tagsHandler, coloredTagsHandler] = [
				generateTestTags(3, { prefix: `Tag for ${phrase}` }),
				[{ tag: coloredTag, meta: { type: 0, numItems: 1 } }]
			].map(tags => gate ? makeGatedHandler(TAGS_PATH, tags, gate) : makeCustomHandler(TAGS_PATH, tags));
			return (req, resp) => {
				const { searchParams } = new URL(req.url, 'http://localhost');
				return searchParams.get('itemQ') === phrase &&
					(searchParams.has('tag') ? coloredTagsHandler : tagsHandler)(req, resp);
			};
		};
		const isTagsRequest = (phrase, isColored) => request => {
			const url = new URL(request.url());
			return url.pathname === TAGS_PATH && url.searchParams.get('itemQ') === phrase && url.searchParams.has('tag') === isColored;
		};
		server = await loadFixtureState('desktop-test-user-library-view', serverPort, page, [
			makeSearchHandler('alpha', 'cute', earlierGate),
			makeSearchHandler('beta', 'to read'),
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		]);

		const searchBox = page.getByRole('searchbox', { name: 'Title, Creator, Year' });
		const tags = page.locator('.tag-selector .tag:not(.colored)');
		const enabledColoredTags = page.locator('.tag-selector .tag.colored:not(.disabled)');
		const earlierResponses = Promise.all([true, false].map(isColored =>
			page.waitForResponse(response => isTagsRequest('alpha', isColored)(response.request()))
		));
		const earlierRequests = Promise.all([true, false].map(isColored => page.waitForRequest(isTagsRequest('alpha', isColored))));
		await searchBox.fill('alpha');
		await earlierRequests;

		await searchBox.fill('beta');
		await expect(tags).toHaveText(['Tag for beta 000', 'Tag for beta 001', 'Tag for beta 002']);
		await expect(enabledColoredTags).toHaveText(['to read']);

		earlierGate.release();
		await Promise.all((await earlierResponses).map(response => response.finished()));
		await page.waitForTimeout(250);
		await expect(tags).toHaveText(['Tag for beta 000', 'Tag for beta 001', 'Tag for beta 002']);
		await expect(enabledColoredTags).toHaveText(['to read']);
	});
});

test.describe('Desktop Tag Selector -- dropping items onto a tag', () => {
	let server;

	// Items at index 61 and beyond are not in the fixture state. With more than one key in the URL the
	// library does not fetch the selected items, so the second one stays unfetched.
	const [unfetchedItem] = generateTestItems(1, { keyPrefix: 'UNFCH', titlePrefix: 'Unfetched Item', startIndex: 70 });
	const path = `testuser/items/C74GF3H6,${unfetchedItem.key}`;

	test.afterEach(async () => {
		await closeServer(server);
	});

	test('Dropping a selection that includes an unfetched item tags every selected item', async ({ page, serverPort }) => {
		const fetchedKeys = [];
		const writes = [];
		const { handlers, patchState } = withGeneratedTags(10);
		const itemsHandler = makeItemsHandler([unfetchedItem], { fetchedKeys, writes });
		server = await loadFixtureAtPath('desktop-test-user-library-view', path, serverPort, page, [itemsHandler, ...handlers], { patchState });

		const firstRow = page.locator('.items-table [role="row"][data-index="0"]');
		await expect(firstRow).toHaveAttribute('aria-selected', 'true');
		await expect(page.getByText('2 items selected')).toBeVisible();
		expect(fetchedKeys).not.toContain(unfetchedItem.key);

		const mainList = page.locator('.tag-selector-container .tag-selector-list:not(.selected-tags)');
		await firstRow.dragTo(mainList.getByRole('button', { name: 'Tag 003', exact: true }));

		await expect.poll(() => writes.length).toBe(1);
		expect(fetchedKeys).toContain(unfetchedItem.key);
		expect(writes[0]).toEqual([
			{ key: 'C74GF3H6', tags: [{ tag: 'Tag 003' }] },
			{ key: unfetchedItem.key, tags: [{ tag: 'Tag 003' }] },
		]);
	});

	test('A selected item that cannot be fetched fails the tag write without blocking later writes', async ({ page, serverPort }) => {
		const fetchedKeys = [];
		const writes = [];
		const { handlers, patchState } = withGeneratedTags(10);
		const itemsHandler = makeItemsHandler([], { fetchedKeys, writes });
		server = await loadFixtureAtPath('desktop-test-user-library-view', path, serverPort, page, [itemsHandler, ...handlers], { patchState });

		const firstRow = page.locator('.items-table [role="row"][data-index="0"]');
		await expect(page.getByText('2 items selected')).toBeVisible();

		const mainList = page.locator('.tag-selector-container .tag-selector-list:not(.selected-tags)');
		await firstRow.dragTo(mainList.getByRole('button', { name: 'Tag 003', exact: true }));
		await expect(page.getByText('Some updates failed.')).toBeVisible();
		expect(fetchedKeys).toContain(unfetchedItem.key);

		await firstRow.click();
		await expect(page.getByText('2 items selected')).toHaveCount(0);
		await firstRow.dragTo(mainList.getByRole('button', { name: 'Tag 004', exact: true }));

		await expect.poll(() => writes.length).toBe(1);
		expect(writes[0]).toEqual([{ key: 'C74GF3H6', tags: [{ tag: 'Tag 004' }] }]);
	});
});

test.describe('Desktop Tag Selector -- coloured tag keys', () => {
	let server;

	// MCJ8XUBI has "cute", the first coloured tag, and C74GF3H6 has no tags. With more than one key in the
	// URL the library does not fetch the selected items, so the second one stays unfetched.
	const makeUnfetchedItem = tags => {
		const [item] = generateTestItems(1, { keyPrefix: 'UNFCH', titlePrefix: 'Unfetched Item', startIndex: 70 });
		item.data.tags = tags;
		return item;
	};

	const loadWithSelection = async (page, serverPort, itemKeys, unfetchedItem, { gate = null, handlers: extraHandlers = [] } = {}) => {
		const fetchedKeys = [];
		const writes = [];
		const handlers = [
			...extraHandlers,
			makeItemsHandler([unfetchedItem], { fetchedKeys, writes, gate }),
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		];
		server = await loadFixtureAtPath('desktop-test-user-library-view', `testuser/items/${itemKeys.join(',')}`, serverPort, page, handlers);
		await expect(page.getByText('2 items selected')).toBeVisible();
		expect(fetchedKeys).not.toContain(unfetchedItem.key);
		await page.locator('.items-table').focus();
		return { fetchedKeys, writes };
	};

	test.afterEach(async () => {
		await closeServer(server);
	});

	test('A coloured tag key fetches unfetched items before removing a tag every selected item has', async ({ page, serverPort }) => {
		const gate = makeGate();
		const unfetchedItem = makeUnfetchedItem([{ tag: 'cute' }]);
		const { fetchedKeys, writes } = await loadWithSelection(page, serverPort, ['MCJ8XUBI', unfetchedItem.key], unfetchedItem, { gate });

		await page.keyboard.press('1');
		await expect(page.getByRole('toolbar', { name: 'items toolbar' }).getByRole('status')).toContainText('Loading selected items');
		await expect.poll(() => fetchedKeys).toContain(unfetchedItem.key);
		expect(writes).toHaveLength(0);

		gate.release();
		await expect.poll(() => writes.length).toBe(1);
		expect(writes[0]).toEqual([
			{ key: 'MCJ8XUBI', tags: [{ tag: 'annotated' }, { tag: 'coding' }, { tag: 'pathfinding' }] },
			{ key: unfetchedItem.key, tags: [] },
		]);
	});

	test('A coloured tag key adds the tag when an unfetched selected item lacks it', async ({ page, serverPort }) => {
		const unfetchedItem = makeUnfetchedItem([]);
		const { writes } = await loadWithSelection(page, serverPort, ['MCJ8XUBI', unfetchedItem.key], unfetchedItem);

		await page.keyboard.press('1');
		await expect.poll(() => writes.length).toBe(1);
		expect(writes[0]).toEqual([
			{ key: 'MCJ8XUBI', tags: [{ tag: 'annotated' }, { tag: 'coding' }, { tag: 'cute' }, { tag: 'pathfinding' }] },
			{ key: unfetchedItem.key, tags: [{ tag: 'cute' }] },
		]);
	});

	test('A coloured tag key writes nothing when fetching an unfetched selected item fails', async ({ page, serverPort }) => {
		const unfetchedItem = makeUnfetchedItem([{ tag: 'cute' }]);
		// Fails the next item fetch only, so fetching again would succeed
		let isFailingNextFetch = false;
		const failingFetchHandler = (req, resp) => {
			const url = new URL(req.url, 'http://localhost');
			if (!isFailingNextFetch || req.method !== 'GET' || url.pathname !== '/api/users/1/items' || !url.searchParams.has('itemKey')) {
				return false;
			}
			isFailingNextFetch = false;
			resp.statusCode = 400;
			resp.end('Test failure');
			return true;
		};
		const { writes } = await loadWithSelection(page, serverPort, ['MCJ8XUBI', unfetchedItem.key], unfetchedItem, { handlers: [failingFetchHandler] });

		isFailingNextFetch = true;
		await page.keyboard.press('1');
		await expect(page.getByText('Some updates failed.')).toBeVisible();
		expect(writes).toHaveLength(0);
	});

	test('Coloured tag keys skip a selected trashed collection', async ({ page, serverPort }) => {
		const fetchedKeys = [];
		const writes = [];
		server = await loadFixtureAtPath('desktop-test-user-trash-view', 'testuser/trash/items/BPM2IS2N,Z7B4P73I', serverPort, page, [
			makeItemsHandler([], { fetchedKeys, writes }),
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		]);
		await expect(page.getByText('2 objects selected')).toBeVisible();
		await page.locator('.items-table').focus();

		await page.keyboard.press('1');
		await expect.poll(() => writes.length).toBe(1);
		await page.keyboard.press('0');
		await expect.poll(() => writes.length).toBe(2);
		expect(writes).toEqual([
			[{ key: 'BPM2IS2N', tags: [{ tag: 'cute' }] }],
			[{ key: 'BPM2IS2N', tags: [] }],
		]);
		expect(fetchedKeys).toEqual([]);
	});

	test('A coloured tag key is written before a later write while it fetches unfetched items', async ({ page, serverPort }) => {
		const gate = makeGate();
		const unfetchedItem = makeUnfetchedItem([]);
		const { writes } = await loadWithSelection(page, serverPort, ['MCJ8XUBI', unfetchedItem.key], unfetchedItem, { gate });

		await page.keyboard.press('1');
		await expect(page.getByRole('toolbar', { name: 'items toolbar' }).getByRole('status')).toContainText('Loading selected items');

		const row = page.getByRole('row', { name: 'A*-based pathfinding in modern computer games' });
		await row.click();
		await expect(page.getByText('2 items selected')).toBeHidden();
		await page.keyboard.press('0');

		gate.release();
		await expect.poll(() => writes.length).toBe(2);
		expect(writes[0]).toEqual([
			{ key: 'MCJ8XUBI', tags: [{ tag: 'annotated' }, { tag: 'coding' }, { tag: 'cute' }, { tag: 'pathfinding' }] },
			{ key: unfetchedItem.key, tags: [{ tag: 'cute' }] },
		]);
		expect(writes[1]).toEqual([
			{ key: 'MCJ8XUBI', tags: [{ tag: 'coding' }, { tag: 'pathfinding' }] },
		]);
		await expect(row.locator('.tag-circles [data-color]')).toHaveCount(0);
	});

	test('A coloured tag key adds the tag when a loaded selected item lacks it', async ({ page, serverPort }) => {
		const unfetchedItem = makeUnfetchedItem([{ tag: 'cute' }]);
		const { writes } = await loadWithSelection(page, serverPort, ['C74GF3H6', unfetchedItem.key], unfetchedItem);

		await page.keyboard.press('1');
		await expect.poll(() => writes.length).toBe(1);
		expect(writes[0]).toEqual([
			{ key: 'C74GF3H6', tags: [{ tag: 'cute' }] },
			{ key: unfetchedItem.key, tags: [{ tag: 'cute' }] },
		]);
	});
});

test.describe('Desktop Tag Colors', () => {
	let server;

	test.afterEach(async () => {
		await closeServer(server);
	});

	test('Removing a tag color that conflicts with a remote change reloads the library', async ({ page, serverPort }) => {
		let isWriteAttempted = false;
		const rejectTagColorsWrite = (req, resp) => {
			if (new URL(req.url, 'http://localhost').pathname !== '/api/users/1/settings/tagColors' || req.method !== 'PUT') {
				return false;
			}
			isWriteAttempted = true;
			resp.statusCode = 412;
			resp.setHeader('Last-Modified-Version', '1000001');
			resp.end();
			return true;
		};
		const handlers = [
			rejectTagColorsWrite,
			makeCustomHandler('/api/users/1/tags', testUserManageTags, { totalResults: testUserManageTags.length }),
			makeCustomHandler('/api/', [], { totalResults: 0 }), // the library reloads after the conflict
		];
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, handlers);

		await page.getByRole('button', { name: 'Tag Selector Options' }).click();
		await page.getByRole('menuitem', { name: 'Manage Tags' }).click();
		const modal = page.getByRole('dialog', { name: 'Manage Tags' });
		const tagItem = modal.getByRole('list', { name: 'Tags' }).getByRole('listitem', { name: 'to read' });
		await tagItem.getByRole('button', { name: 'More' }).click();
		await page.getByRole('menuitem', { name: 'Remove Color' }).click();

		await expect.poll(() => isWriteAttempted).toBe(true);
		await expect(page.getByText('The library was modified remotely and has been reloaded to show current data.')).toBeVisible();
	});

	test('A tag color can only be assigned once tag colors of the library are loaded', async ({ page, serverPort }) => {
		const gate = makeGate();
		server = await loadFixtureState('desktop-test-user-library-view', serverPort, page, [
			makeGatedHandler('/api/groups/5119976/settings/tagColors', { value: [{ name: 'cute', color: '#A28AE5' }], version: 1 }, gate),
			makeCustomHandler('/api/groups/5119976/tags', testUserManageTags, { totalResults: testUserManageTags.length }),
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		]);

		await page.getByRole('treeitem', { name: 'Animals' }).click();
		await page.getByRole('button', { name: 'Tag Selector Options' }).click();
		await page.getByRole('menuitem', { name: 'Manage Tags' }).click();
		const modal = page.getByRole('dialog', { name: 'Manage Tags' });
		await modal.getByRole('listitem', { name: 'to read' }).getByRole('button', { name: 'More' }).click();
		const assignColor = page.getByRole('menuitem', { name: 'Assign Color' });
		await expect(assignColor).toBeDisabled();

		gate.release();
		await expect(assignColor).toBeEnabled();
		await assignColor.click();
		await expect(modal.getByRole('button', { name: 'Set Color' })).toBeVisible();
		await expect(modal.getByText('by pressing the 2 key')).toBeVisible(); // the first position is taken by "cute"
	});

	test('Tag color manager stays open when the library is reloaded after a conflict', async ({ page, serverPort }) => {
		const gate = makeGate();
		const rejectTagColorsWrite = (req, resp) => {
			if (new URL(req.url, 'http://localhost').pathname !== '/api/users/1/settings/tagColors' || req.method !== 'PUT') {
				return false;
			}
			gate.ready.then(() => {
				resp.statusCode = 412;
				resp.setHeader('Last-Modified-Version', '1000001');
				resp.end();
			});
			return true;
		};
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, [
			rejectTagColorsWrite,
			makeCustomHandler('/api/users/1/tags', testUserManageTags, { totalResults: testUserManageTags.length }),
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		]);

		await page.getByRole('button', { name: 'Tag Selector Options' }).click();
		await page.getByRole('menuitem', { name: 'Manage Tags' }).click();
		const modal = page.getByRole('dialog', { name: 'Manage Tags' });
		await modal.getByRole('listitem', { name: 'to read' }).getByRole('button', { name: 'More' }).click();
		await page.getByRole('menuitem', { name: 'Remove Color' }).click();
		await modal.getByRole('listitem', { name: 'cute' }).getByRole('button', { name: 'More' }).click();
		await page.getByRole('menuitem', { name: 'Assign Color' }).click();
		await expect(modal.getByRole('button', { name: 'Set Color' })).toBeVisible();

		gate.release();
		await expect(page.getByText('The library was modified remotely and has been reloaded to show current data.')).toBeVisible();
		await expect(modal.getByRole('button', { name: 'Set Color' })).toBeVisible();
	});
});
