import {test, expect} from "../utils/playwright-fixtures.js";
import {closeServer, generateTestItems, getServer, loadFixtureState, makeCustomHandler, makeGate, makeGatedHandler, makePaginatedHandler, makeTextHandler, makeWriteHandler} from "../utils/fixed-state-server.js";
import testUserAddCollection from '../fixtures/response/test-user-add-collection.json' with { type: 'json' };
import newItemFileAttachment from '../fixtures/response/new-item-file-attachment.json' with { type: 'json' };
import testUserAddNewAttachmentFile from '../fixtures/response/test-user-add-new-attachment-file.json' with { type: 'json' };
import testUserChildren from '../fixtures/response/test-user-children.json' with { type: 'json' };
import testUserManageTags from '../fixtures/response/test-user-manage-tags.json' with { type: 'json' };
import testUserRemoveItemFromCollection from '../fixtures/response/test-user-remove-item-from-collection.json' with { type: 'json' };
import testUserTrashItem from '../fixtures/response/test-user-trash-item.json' with { type: 'json' };
import { getStateWithout } from '../utils/state.js';
import { waitForLoad } from '../utils/common.js';

// Generate Zotero API items covering the whole desktop-test-user-library-view item list, so that
// indices 61-82 -- the unfetched range in that fixture -- can be served when the virtual list
// scrolls into the sparse zone. The full set is needed because it is served through
// makePaginatedHandler, which slices by the requested `start`/`limit`: a handler that ignores those
// lands the same items at whichever offset happened to be requested, shifting the indices the tests
// assert on. Indices 0-60 are already in the fixture state, so they are never re-requested.
function generateLibraryItems() {
	return generateTestItems(83, { keyPrefix: 'UNFCH', titlePrefix: 'Unfetched Item' });
}

// Tab enters the collection tree at the selected collection, Dogs, three nodes below AI
async function tabToAIInCollectionTree(page) {
	await page.keyboard.press('Tab');
	await expect(page.getByRole('treeitem', { name: 'Dogs' })).toBeFocused();
	for(let i = 0; i < 3; i++) {
		await page.keyboard.press('ArrowUp');
	}
	await expect(page.getByRole('treeitem', { name: 'AI' })).toBeFocused();
}

// The highlight key is Control on Windows and Alt elsewhere. Desktop Chrome and Desktop Firefox report a
// Windows user agent.
function getHighlightKey(page) {
	return page.evaluate(() => navigator.userAgent.includes('Windows') ? 'Control' : 'Alt');
}

// Holds item writes to My Library until the returned function is called, then answers each as successful.
async function holdItemWrites(page) {
	let release;
	const released = new Promise(resolve => { release = resolve; });
	await page.route(url => url.pathname === '/api/users/1/items', async route => {
		if(route.request().method() !== 'POST') {
			return route.fallback();
		}
		const patches = route.request().postDataJSON();
		await released;
		await route.fulfill({
			contentType: 'application/json',
			headers: { 'Last-Modified-Version': '2000' },
			body: JSON.stringify({
				success: Object.fromEntries(patches.map((patch, index) => [index, patch.key])),
				successful: Object.fromEntries(patches.map((patch, index) => [index, { key: patch.key, version: 2000, data: { ...patch, version: 2000 } }])),
				unchanged: {},
				failed: {},
			}),
		});
	});
	return release;
}

// Answers each collection write to My Library as successful.
function answerCollectionWrites(page) {
	return page.route(url => url.pathname === '/api/users/1/collections', route => {
		if(route.request().method() !== 'POST') {
			return route.fallback();
		}
		const patches = route.request().postDataJSON();
		return route.fulfill({
			contentType: 'application/json',
			headers: { 'Last-Modified-Version': '1000001' },
			body: JSON.stringify({
				success: Object.fromEntries(patches.map((patch, index) => [index, patch.key])),
				successful: Object.fromEntries(patches.map((patch, index) => [index, { key: patch.key, version: 1000001, data: patch }])),
				unchanged: {},
				failed: {},
			}),
		});
	});
}

function recordApiRequests(page) {
	const requests = [];
	page.on('request', request => {
		const url = new URL(request.url());
		if(url.pathname.startsWith('/api/')) {
			requests.push({ method: request.method(), pathname: url.pathname, params: url.searchParams, body: request.postData() });
		}
	});
	return requests;
}

const animalsGroupHandlers = [
	makeCustomHandler('/api/groups/5119976/settings/', { value: null, version: 1 }),
	makeCustomHandler('/api/groups/5119976/', [], { totalResults: 0 }),
];

// A read-only group and another user's library, as configured when viewing public libraries
const withOtherLibraries = {
	patchState: state => {
		state.config.libraries.push(
			{ key: 'g777', id: 777, name: 'Public Group', slug: 'public_group', isGroupLibrary: true, isReadOnly: true,
				isFileUploadAllowed: false, isExternal: true, isPublic: true },
			{ key: 'u999', id: '999', name: "jdoe's Library", slug: 'jdoe', isGroupLibrary: false, isReadOnly: true,
				isFileUploadAllowed: false, isExternal: true, isPublic: true },
		);
		return state;
	}
};

// zotero.org is not served in tests, so a blank page stands in for it
function routeWebsitePage(page, url) {
	return page.route(url, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>zotero.org</title>' }));
}

async function switchToAnimalsGroup(page) {
	await page.getByRole('treeitem', { name: 'Animals' }).click();
	await expect(page).toHaveURL(/\/groups\/5119976\//);
}

// Gives a file to `target` -- a file input, or a drop target otherwise -- and switches to the Animals group in the
// same task, so that the library changes while the file is still being read.
async function addFileAndSwitchToAnimalsGroup(page, target) {
	const groupNode = await page.getByRole('treeitem', { name: 'Animals' }).elementHandle();
	await target.evaluate((element, groupNode) => {
		const dataTransfer = new DataTransfer();
		dataTransfer.items.add(new File(['%PDF-1.4'], 'hello.pdf', { type: 'application/pdf' }));
		if(element instanceof HTMLInputElement) {
			element.files = dataTransfer.files;
			element.dispatchEvent(new Event('change', { bubbles: true }));
		} else {
			for(const type of ['dragenter', 'dragover', 'drop']) {
				element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
			}
		}
		// collection tree nodes select on mousedown
		groupNode.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
	}, groupNode);
	await expect(page).toHaveURL(/\/groups\/5119976\//);
}

const fileAttachmentHandlers = [
	makeWriteHandler('/api/users/1/items', 'POST', testUserAddNewAttachmentFile),
	makeWriteHandler('/api/users/1/items/FFIILLEE/file', 'POST', { exists: 1 }),
];

// Item templates are fetched from api.zotero.org, not the configured API
function routeFileAttachmentTemplate(page) {
	return page.route(url => url.hostname === 'api.zotero.org' && url.pathname === '/items/new', route => {
		return route.fulfill({ json: newItemFileAttachment, headers: { 'Access-Control-Allow-Origin': '*' } });
	});
}

// Selects C74GF3H6 and an item that is not fetched on load, both in the "Formatting" collection. The response
// that fetches the second item is held until `gate` is released.
async function loadWithUnfetchedSelectedItem(page, serverPort) {
	const [unfetchedItem] = generateTestItems(1, { keyPrefix: 'UNFCH', titlePrefix: 'Unfetched Item', startIndex: 70, collections: ['5PB9WKTC'] });
	const gate = makeGate();
	const server = await getServer('desktop-test-user-library-view', serverPort, [
		makeGatedHandler('/api/users/1/items?', [unfetchedItem], gate),
	]);
	// With two keys in the URL, the second item is not fetched
	await page.goto(`http://localhost:${serverPort}/testuser/items/C74GF3H6,${unfetchedItem.key}`);
	await waitForLoad(page);
	return { server, gate, unfetchedItem };
}

test.describe('Desktop Interaction', () => {
	let server;

	test.afterEach(async () => {
		await closeServer(server);
	});

	test('Tabulate through the UI', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		await expect(await page.getByRole('searchbox', { name: 'Title, Creator, Year' })).toBeFocused();

		// the tree is entered at the selected collection
		await page.keyboard.press('Tab');
		await expect(await page.getByRole('treeitem', { name: 'Dogs' })).toBeFocused();

		await page.keyboard.press('Tab');
		await expect(await page.getByRole('button', {name: 'Collapse Tag Selector'})).toBeFocused();

		await page.keyboard.press('Tab');
		await expect(await page.getByRole('button', {name: 'cute'})).toBeFocused();

		await page.keyboard.press('Tab');
		await expect(await page.getByRole('searchbox', {name: 'Filter Tags'})).toBeFocused();

		await page.keyboard.press('Tab');
		await expect(await page.getByRole('button', {name: 'New Item'})).toBeFocused();

		await page.keyboard.press('Tab');
		await expect(await page.getByRole('row', {name: 'Effects of diet restriction on life span and age-related changes in dogs'})).toBeFocused();

		await page.keyboard.press('Tab');
		await expect(await page.getByRole('tab', {name: 'Info'})).toBeFocused();

		await page.keyboard.press('Tab');
		await expect(await page.getByRole('combobox', {name: 'Item Type'})).toBeFocused();

		await page.keyboard.press('Tab');
		await expect(await page.getByRole('textbox', {name: 'Title', exact: true })).toBeFocused();

		await page.keyboard.press('Tab');
		await expect(await page.getByRole('combobox', {name: 'Creator Type'}).first()).toBeFocused();
	});

	test('Tabulate back through the UI', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		await page.getByRole('textbox', {name: 'Title', exact: true}).click();
		await expect(await page.getByRole('textbox', {name: 'Title', exact: true})).toBeFocused();

		await page.keyboard.press('Shift+Tab');
		await expect(await page.getByRole('combobox', {name: 'Item Type'})).toBeFocused();

		await page.keyboard.press('Shift+Tab');
		await expect(await page.getByRole('tab', {name: 'Info'})).toBeFocused();

		await page.keyboard.press('Shift+Tab');
		await expect(await page.getByRole('row', {name: 'Effects of diet restriction on life span and age-related changes in dogs'})).toBeFocused();

		await page.keyboard.press('Shift+Tab');
		await expect(await page.getByRole('button', {name: 'New Item'})).toBeFocused();

		await page.keyboard.press('Shift+Tab');
		await expect(await page.getByRole('searchbox', {name: 'Filter Tags'})).toBeFocused();

		await page.keyboard.press('Shift+Tab');
		await expect(await page.getByRole('button', {name: 'cute'})).toBeFocused();

		await page.keyboard.press('Shift+Tab');
		await expect(await page.getByRole('button', {name: 'Collapse Tag Selector'})).toBeFocused();

		await page.keyboard.press('Shift+Tab');
		await expect(await page.getByRole('treeitem', {name: 'Dogs'})).toBeFocused();

		await page.keyboard.press('Shift+Tab');
		await expect(await page.getByRole('searchbox', {name: 'Title, Creator, Year'})).toBeFocused();
	});

	test('Tabbing back to item details tabs should focus on the last selected tab', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		await page.getByRole('tab', {name: 'Tags'}).click();
		await page.keyboard.press('Tab');
		await expect(page.getByRole('button', {name: 'Add Tag'})).toBeFocused();

		await page.keyboard.press('Shift+Tab');
		await expect(page.getByRole('tab', {name: 'Tags'})).toBeFocused();
	});

	for (const fieldKey of ['url', 'publisher']) {
		test(`Enter commit in the ${fieldKey} field returns focus to the items table`, async ({ page, serverPort }) => {
			const gate = makeGate();
			const patchHandler = (req, resp) => {
				if (req.method !== 'PATCH' || !req.url.startsWith('/api/users/1/items/VR82JUX8')) {
					return false;
				}
				gate.ready.then(() => {
					resp.statusCode = 204;
					resp.setHeader('Last-Modified-Version', '100000');
					resp.end();
				});
				return true;
			};
			server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, [patchHandler]);
			const field = page.locator(`[data-key="${fieldKey}"]`);
			const row = page.getByRole('row', { name: 'Effects of diet restriction on life span and age-related changes in dogs' });

			await field.locator('.editable').click();
			await expect(field.locator('.editable-control')).toBeFocused();
			await page.keyboard.type('Example');

			const patchRequest = page.waitForRequest(req => req.method() === 'PATCH');
			await page.keyboard.press('Enter');
			await patchRequest;
			await expect(row).toBeFocused();

			gate.release();
			await expect(field.locator('.editable-control')).toHaveCount(0);
			await expect(row).toBeFocused();
		});
	}

	test('Enter in a multi-line item pane field inserts a line break, Shift+Enter commits', async ({ page, serverPort }) => {
		const patchHandler = (req, resp) => {
			if (req.method !== 'PATCH' || !req.url.startsWith('/api/users/1/items/VR82JUX8')) {
				return false;
			}
			resp.statusCode = 204;
			resp.setHeader('Last-Modified-Version', '100000');
			resp.end();
			return true;
		};
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, [patchHandler]);
		const textarea = page.locator('[data-key="extra"] textarea');
		const row = page.getByRole('row', { name: 'Effects of diet restriction on life span and age-related changes in dogs' });
		const patchRequests = [];
		page.on('request', req => req.method() === 'PATCH' && patchRequests.push(req));

		await page.locator('[data-key="extra"] .editable').click();
		await expect(textarea).toBeFocused();
		await textarea.evaluate(el => el.setSelectionRange(el.value.length, el.value.length));
		await page.keyboard.press('Enter');
		await page.keyboard.type('Second line');
		await expect(textarea).toBeFocused();
		await expect(textarea).toHaveValue('Publisher: Am Vet Med Assoc\nSecond line');

		await page.keyboard.press('Shift+Enter');
		await expect(row).toBeFocused();
		await expect(textarea).toHaveCount(0);
		expect(patchRequests).toHaveLength(1);
	});

	test('Navigate through attachments pane using keyboard', async ({ page, serverPort }) => {
		const handlers = [
			makeTextHandler('/api/users/1/items/37V7V4NT/file/view/url', 'https://files.zotero.net/abcdefgh/18726.html'),
			makeTextHandler('/api/users/1/items/K24TUDDL/file/view/url', 'https://files.zotero.net/abcdefgh/Silver%20-%202005%20-%20Cooperative%20pathfinding.pdf')
		];
		server = await loadFixtureState('desktop-test-user-attachment-in-collection-view', serverPort, page, handlers);

		await page.getByRole('tab', {name: 'Attachments'}).focus();

		await page.keyboard.press('Tab');
		await expect(page.getByLabel('Add File')).toBeFocused();

		await page.keyboard.press('ArrowRight');
		await expect(page.getByRole('button', {name: 'Add Linked URL'})).toBeFocused();

		await page.keyboard.press('Shift+Tab');
		await expect(page.getByRole('tab', {name: 'Attachments'})).toBeFocused();

		await page.keyboard.press('Tab');
		await page.keyboard.press('Tab');
		await expect(page.getByRole('listitem', {name: 'Snapshot'})).toBeFocused();

		await page.keyboard.press('ArrowUp');
		await expect(page.getByRole('listitem', {name: 'Full Text'})).toBeFocused();

		await page.keyboard.press('ArrowUp');
		await expect(page.getByLabel('Add File')).toBeFocused();

		await page.keyboard.press('ArrowDown');
		const listItem = page.getByRole('listitem', {name: 'Full Text'});
		await expect(listItem).toBeFocused();

		await page.keyboard.press('ArrowRight');
		await expect(listItem.getByRole('button', {name: 'Open In Reader'})).toBeFocused();

		await page.keyboard.press('ArrowRight');
		await expect(listItem.getByRole('button', {name: 'Export Attachment With Annotations'})).toBeFocused();

		await page.keyboard.press('ArrowRight');
		await expect(listItem.getByRole('button', { name: 'Attachment Options' })).toBeFocused();
	})

	test('Focus management when opening and closing Add Linked URL form', async ({ page, serverPort }) => {
		const handlers = [
			makeTextHandler('/api/users/1/items/37V7V4NT/file/view/url', 'https://files.zotero.net/abcdefgh/18726.html'),
			makeTextHandler('/api/users/1/items/K24TUDDL/file/view/url', 'https://files.zotero.net/abcdefgh/Silver%20-%202005%20-%20Cooperative%20pathfinding.pdf')
		];
		server = await loadFixtureState('desktop-test-user-attachment-in-collection-view', serverPort, page, handlers);

		// Click the "Add Linked URL" button
		const addLinkedUrlButton = page.getByRole('button', { name: 'Add Linked URL' });
		await addLinkedUrlButton.click();

		// Wait for the slide-down animation to complete and the URL input to be visible
		const urlInput = page.locator('#linked-url-form-url');
		await expect(urlInput).toBeVisible();

		// Focus should be on the URL input (autoFocus)
		await expect(urlInput).toBeFocused();

		// Press Escape to close the form
		await page.keyboard.press('Escape');

		// Wait for the exit animation to complete (form unmounts after 500ms transition)
		await expect(urlInput).not.toBeVisible();

		// Focus should return to the "Add Linked URL" button
		await expect(addLinkedUrlButton).toBeFocused();
	});

	test('Navigate through collections tree using keyboard', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		await page.keyboard.press('Tab');
		await expect(page.locator('html')).toHaveClass(/keyboard/);
		await expect(page.getByRole('treeitem', {name: 'Dogs'})).toBeFocused();

		for(const name of ['Board Games', 'Algorithms', 'AI', 'My Library']) {
			await page.keyboard.press('ArrowUp');
			await expect(page.getByRole('treeitem', { name })).toBeFocused();
		}

		await page.keyboard.press('ArrowRight');
		await expect(page.getByRole('button', {name: 'Add Collection'})).toBeFocused();

		await page.keyboard.press('ArrowLeft');
		await page.keyboard.press('ArrowDown');
		await expect(page.getByRole('treeitem', {name: 'AI'})).toBeFocused();
	});

	test('Focus returns to the collection tree node last reached with the arrow keys', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);
		await expect(page.getByRole('searchbox', { name: 'Title, Creator, Year' })).toBeFocused();

		await page.keyboard.press('Tab');
		await expect(page.getByRole('treeitem', { name: 'Dogs' })).toBeFocused();
		await page.keyboard.press('ArrowUp');
		await expect(page.getByRole('treeitem', { name: 'Board Games' })).toBeFocused();

		await page.keyboard.press('Tab');
		await expect(page.getByRole('button', { name: 'Collapse Tag Selector' })).toBeFocused();
		await page.keyboard.press('Shift+Tab');
		await expect(page.getByRole('treeitem', { name: 'Board Games' })).toBeFocused();
	});

	test('Focus returns to the clicked collection tree node rather than the one reached with the arrow keys', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);
		await expect(page.getByRole('searchbox', { name: 'Title, Creator, Year' })).toBeFocused();

		await page.keyboard.press('Tab');
		await expect(page.getByRole('treeitem', { name: 'Dogs' })).toBeFocused();
		await page.keyboard.press('ArrowUp');
		await expect(page.getByRole('treeitem', { name: 'Board Games' })).toBeFocused();

		// Dogs is already selected, so only the click itself makes focus return there
		await page.getByRole('treeitem', { name: 'Dogs' }).click();
		await page.keyboard.press('Tab');
		await expect(page.getByRole('button', { name: 'Collapse Tag Selector' })).toBeFocused();
		await page.keyboard.press('Shift+Tab');
		await expect(page.getByRole('treeitem', { name: 'Dogs' })).toBeFocused();
	});

	test('Focus returns to dropdown toggle on Escape in collection tree', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		// Wait for the page to be ready, then tab into the collection tree
		await expect(page.getByRole('searchbox', { name: 'Title, Creator, Year' })).toBeFocused();
		await tabToAIInCollectionTree(page);

		// ArrowRight to reach the "More" button
		await page.keyboard.press('ArrowRight');
		const moreButton = page.getByTitle('More').first();
		await expect(moreButton).toBeFocused();

		// Open the dropdown with Enter
		await page.keyboard.press('Enter');
		await expect(page.getByRole('menuitem', { name: 'Move Collection' })).toBeVisible();

		// Close the dropdown with Escape
		await page.keyboard.press('Escape');

		// Focus should return to the "More" toggle button
		await expect(moreButton).toBeFocused();
	});

	test('ArrowLeft inside open dropdown closes dropdown and returns focus to tree node', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		// Tab into collection tree, navigate to "AI"
		await expect(page.getByRole('searchbox', { name: 'Title, Creator, Year' })).toBeFocused();
		await tabToAIInCollectionTree(page);

		// ArrowRight to reach the "More" button
		await page.keyboard.press('ArrowRight');
		await expect(page.getByTitle('More').first()).toBeFocused();

		// Open the dropdown with Enter
		await page.keyboard.press('Enter');
		await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible();

		// Press ArrowLeft -- should close dropdown and focus the tree node
		await page.keyboard.press('ArrowLeft');
		await expect(page.getByRole('menuitem', { name: 'Rename' })).not.toBeVisible();
		await expect(page.getByRole('treeitem', { name: 'AI' })).toBeFocused();
	});

	test('ArrowLeft from dropdown toggle moves focus back to tree node', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		// Tab into collection tree, navigate to "AI"
		await expect(page.getByRole('searchbox', { name: 'Title, Creator, Year' })).toBeFocused();
		await tabToAIInCollectionTree(page);

		// ArrowRight to reach the "More" button (without opening)
		await page.keyboard.press('ArrowRight');
		await expect(page.getByTitle('More').first()).toBeFocused();

		// Press ArrowLeft -- should move focus back to tree node
		await page.keyboard.press('ArrowLeft');
		await expect(page.getByRole('treeitem', { name: 'AI' })).toBeFocused();
	});

	test('Focus returns to collection node after cancelling rename with Escape', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		// Tab into collection tree, navigate to "AI"
		await expect(page.getByRole('searchbox', { name: 'Title, Creator, Year' })).toBeFocused();
		await tabToAIInCollectionTree(page);

		// ArrowRight to reach the "More" button, open the dropdown
		await page.keyboard.press('ArrowRight');
		await expect(page.getByTitle('More').first()).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible();

		// Activate "Rename"
		await page.getByRole('menuitem', { name: 'Rename' }).focus();
		await page.keyboard.press('Enter');

		// The rename input should appear and be focused
		const renameInput = page.getByRole('textbox', { name: 'Rename Collection' });
		await expect(renameInput).toBeVisible();
		await expect(renameInput).toBeFocused();

		// Press Escape to cancel the rename
		await page.keyboard.press('Escape');

		// Focus should return to the collection treeitem
		await expect(page.getByRole('treeitem', { name: 'AI' })).toBeFocused();
	});

	test('Deleting a collection moves focus to the row below without scrolling the tree', async ({ page, serverPort }) => {
		await page.setViewportSize({ width: 1280, height: 400 });
		server = await loadFixtureState('desktop-test-user-library-view', serverPort, page);
		await answerCollectionWrites(page);
		const myLibraryNode = page.getByRole('treeitem', { name: 'My Library' });
		const musicNode = page.getByRole('treeitem', { name: 'Music' });

		await musicNode.evaluate(el => el.scrollIntoView({ block: 'start' }));
		await expect(myLibraryNode).not.toBeInViewport();

		await musicNode.hover();
		await musicNode.getByRole('button', { name: 'More' }).click();
		await page.getByRole('menuitem', { name: 'Delete' }).click();
		await expect(musicNode).toHaveCount(0);
		await expect(page.getByRole('treeitem', { name: 'My Publications' })).toBeFocused();
		await expect(myLibraryNode).not.toBeInViewport();
	});

	test('Deleting an expanded collection moves focus past its subcollections', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-library-view', serverPort, page);
		await answerCollectionWrites(page);
		const dogsNode = page.getByRole('treeitem', { name: 'Dogs' });

		await dogsNode.getByTitle('Expand').click();
		await expect(page.getByRole('treeitem', { name: 'Goldens' })).toBeVisible();

		await dogsNode.getByRole('button', { name: 'More' }).click();
		await page.getByRole('menuitem', { name: 'Delete' }).click();
		await expect(dogsNode).toHaveCount(0);
		await expect(page.getByRole('treeitem', { name: 'Formatting' })).toBeFocused();
	});

	test('Tabbing away while a new subcollection is saving does not cancel it', async ({ page, serverPort }) => {
		const gate = makeGate();
		let postCount = 0;
		page.on('request', request => {
			if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/users/1/collections') {
				postCount++;
			}
		});
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, [
			makeGatedHandler('/api/users/1/collections', testUserAddCollection, gate)
		]);

		const dogsTreeItem = page.getByRole('treeitem', { name: 'Dogs' });
		await dogsTreeItem.hover();
		await dogsTreeItem.getByTitle('More').first().click();
		await page.getByRole('menuitem', { name: 'New Subcollection' }).click();
		const newCollectionInput = page.locator('.new-collection input');
		await expect(newCollectionInput).toBeFocused();

		await page.keyboard.type('Irish Setter');
		await page.keyboard.press('Enter');
		await expect.poll(() => postCount).toBe(1);

		await page.keyboard.press('Tab');
		await expect(newCollectionInput).toBeAttached();
		await expect(newCollectionInput).not.toBeFocused();

		gate.release();
		await expect(page.locator('[data-collection-key="COL12345"]')).toBeFocused();
		await expect(newCollectionInput).not.toBeAttached();
		expect(postCount).toBe(1);
	});

	test('Navigate through items table using keyboard', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		await page.getByRole('row', {
			name: 'Effects of diet restriction on life span and age-related changes in dogs'
		}).click();

		await page.keyboard.press('ArrowDown');

		await expect(page.getByRole('row', {
			name: 'Genius of Dogs: Discovering The Unique Intelligence Of Man\'s Best Friend: Amazon.co.uk: Hare, Brian, Woods, Vanessa: 9781780743684: Books'
		})).toBeFocused();

		await page.keyboard.press('ArrowUp');
		await page.keyboard.press('ArrowUp');
		await page.keyboard.press('ArrowUp');

		await expect(page.getByRole('columnheader', {name: 'Title'})).toBeFocused();

		await page.keyboard.press('ArrowRight');

		await expect(page.getByRole('columnheader', {name: 'Creator'})).toBeFocused();
	});

	test('Select multiple items using keyboard', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		await page.getByRole('row', {
			name: 'Effects of diet restriction on life span and age-related changes in dogs'
		}).focus();

		await page.keyboard.down('Shift');
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('ArrowDown');
		await page.keyboard.up('Shift');

		await expect(page.getByRole('row', {selected: true})).toHaveCount(3);
		await expect(page.getByText('3 items selected')).toBeVisible();

		await page.keyboard.down('Shift');
		await page.keyboard.press('ArrowUp');
		await page.keyboard.up('Shift');

		await expect(page.getByRole('row', {selected: true})).toHaveCount(2);
		await expect(page.getByText('2 items selected')).toBeVisible();
	});

	test('Navigate through the toolbar and items table using keyboard', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		await page.getByRole('button', {name: 'New Item'}).focus();

		await page.keyboard.press('ArrowLeft');
		await expect(page.getByRole('button', {name: 'Column Selector'})).toBeFocused();

		await page.keyboard.press('ArrowLeft');
		await expect(page.getByRole('button', {name: 'More'})).toBeFocused();

		await page.keyboard.press('ArrowLeft');
		await expect(page.getByRole('button', {name: 'Create Bibliography'})).toBeFocused();

		await page.keyboard.press('ArrowRight');
		await expect(page.getByRole('button', {name: 'More'})).toBeFocused();
	});

	test('Navigate through navbar using keyboard', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		await expect(page.getByRole('searchbox', { name: 'Title, Creator, Year' })).toBeFocused();

		await page.keyboard.press('ArrowLeft');
		await expect(page.getByRole('button', {name: 'Search Mode'})).toBeFocused();
	});

	test('Escape moves focus from an empty search field to the selected item', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);
		const searchBox = page.getByRole('searchbox', { name: 'Search Title, Creator, Year' });

		await expect(searchBox).toBeFocused();
		await searchBox.fill('"');
		await page.keyboard.press('Escape');
		await expect(searchBox).toBeFocused();

		await searchBox.fill('');
		await page.keyboard.press('Escape');
		await expect(page.getByRole('row', { selected: true })).toBeFocused();
	});

	test('Clicking the twisty expands the collection and focuses its node', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);
		const dogsNode = page.getByRole('treeitem', { name: 'Dogs' });

		// Screen readers get the state from the node instead
		await expect(dogsNode.getByRole('button', { name: 'Expand' })).toHaveCount(0);
		await dogsNode.getByTitle('Expand').click();
		await expect(dogsNode).toHaveAttribute('aria-expanded', 'true');
		await expect(dogsNode).toBeFocused();

		await page.keyboard.press('ArrowDown');
		await expect(page.getByRole('treeitem', { name: 'Border Collie' })).toBeFocused();
	});

	test('Navigate through the toolbar in trash view using keyboard', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-trash-view', serverPort, page);

		await expect(page.getByRole('searchbox', { name: 'Title, Creator, Year' })).toBeFocused();

		// Tab through: searchbox -> collection tree -> collapse tag selector -> tag selector -> filter tags -> toolbar
		// In trash view, all toolbar buttons before "More" are disabled (no item selected), so focus lands on "More"
		await page.keyboard.press('Tab');
		await page.keyboard.press('Tab');
		await page.keyboard.press('Tab');
		await page.keyboard.press('Tab');
		await page.keyboard.press('Tab');
		await expect(page.getByRole('button', {name: 'More'})).toBeFocused();

		await page.keyboard.press('ArrowRight');
		await expect(page.getByRole('button', {name: 'Column Selector'})).toBeFocused();

		await page.keyboard.press('ArrowLeft');
		await expect(page.getByRole('button', {name: 'More'})).toBeFocused();
	});

	test('Navigate through tag selector using keyboard', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		await page.getByRole('button', {name: 'cute'}).focus();
		await page.keyboard.press('ArrowRight');
		await expect(page.getByRole('button', {name: 'to read'})).toBeFocused();
	});

	test('Scrolling collection tree closes open dot menu dropdown', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		// Navigate to "AI" and open its dot menu via keyboard (the "More" button
		// is only visible on hover/:focus-within)
		await tabToAIInCollectionTree(page);
		await page.keyboard.press('ArrowRight');
		await expect(page.getByTitle('More').first()).toBeFocused();
		await page.keyboard.press('Enter');

		const renameItem = page.getByRole('menuitem', { name: 'Rename' });
		await expect(renameItem).toBeVisible();

		// Scroll the collection tree -- should close the dropdown
		await page.evaluate(() => {
			document.querySelector('nav.collection-tree').dispatchEvent(new Event('scroll'));
		});

		await expect(renameItem).not.toBeVisible();
	});

	test('Dropdown focuses first item on every opening in collection tree', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		// Tab into collection tree, navigate to "AI"
		await expect(page.getByRole('searchbox', { name: 'Title, Creator, Year' })).toBeFocused();
		await tabToAIInCollectionTree(page);

		// ArrowRight to reach the "More" button
		await page.keyboard.press('ArrowRight');
		const moreButton = page.getByRole('treeitem', { name: 'AI' }).getByTitle('More');
		await expect(moreButton).toBeFocused();

		// First opening: open the dropdown with Enter
		await page.keyboard.press('Enter');
		const renameItem = page.getByRole('menuitem', { name: 'Rename' });
		await expect(renameItem).toBeVisible();
		// The first non-disabled item ("Rename") should be focused
		await expect(renameItem).toBeFocused();

		// Close the dropdown with Escape
		await page.keyboard.press('Escape');
		await expect(renameItem).not.toBeVisible();
		await expect(moreButton).toBeFocused();

		// Second opening: open the dropdown again with Enter
		await page.keyboard.press('Enter');
		await expect(renameItem).toBeVisible();
		// The first non-disabled item ("Rename") should be focused again
		await expect(renameItem).toBeFocused();
	});

	test('Library "More" menu links groups and other libraries to their pages on the website', async ({ page, serverPort }) => {
		server = await getServer('desktop-test-user-library-view', serverPort, [], withOtherLibraries);
		await page.goto(`http://localhost:${serverPort}/testuser/library`);
		await waitForLoad(page);

		// My Library has no page to link to, so it keeps the "+" button
		const myLibraryNode = page.getByRole('treeitem', { name: 'My Library', exact: true });
		await expect(myLibraryNode.getByTitle('More')).toHaveCount(0);
		await expect(myLibraryNode.getByTitle('Add Collection')).toHaveCount(1);

		for(const [name, items, href] of [
			['Animals', ['New Collection', 'Group Details'], 'https://www.zotero.org/groups/5119976'],
			['Public Group', ['Group Details'], 'https://www.zotero.org/groups/777'],
			["jdoe's Library", ['User Profile'], 'https://www.zotero.org/jdoe'],
		]) {
			const libraryNode = page.getByRole('treeitem', { name, exact: true });
			await expect(libraryNode.getByTitle('Add Collection')).toHaveCount(0);
			await libraryNode.hover();
			await libraryNode.getByTitle('More').click();
			const menuItems = page.getByRole('menu').getByRole('menuitem');
			await expect(menuItems).toHaveText(items);
			await expect(menuItems.last()).toHaveAttribute('href', href);
			await menuItems.last().hover();
			await expect(menuItems.last()).toHaveCSS('text-decoration-line', 'none');
			await page.keyboard.press('Escape');
			await expect(menuItems).toHaveCount(0);
		}

		await routeWebsitePage(page, 'https://www.zotero.org/jdoe');
		const libraryNode = page.getByRole('treeitem', { name: "jdoe's Library", exact: true });
		await libraryNode.hover();
		await libraryNode.getByTitle('More').click();
		await page.getByRole('menuitem', { name: 'User Profile' }).click();
		await expect(page).toHaveURL('https://www.zotero.org/jdoe');
		expect(page.context().pages()).toHaveLength(1);
	});

	test('Library "More" menu is reachable using keyboard', async ({ page, serverPort }) => {
		server = await getServer('desktop-test-user-library-view', serverPort, [
			makeCustomHandler('/api/groups/777/', [], { totalResults: 0 }),
		], withOtherLibraries);
		await page.goto(`http://localhost:${serverPort}/testuser/library`);
		await waitForLoad(page);
		await routeWebsitePage(page, 'https://www.zotero.org/groups/777');

		const libraryNode = page.getByRole('treeitem', { name: 'Public Group', exact: true });
		await libraryNode.focus();

		// The first ArrowRight opens the library, which has no collections, so the second one reaches the "More" button
		await page.keyboard.press('ArrowRight');
		await expect(libraryNode).not.toHaveAttribute('aria-expanded');
		await page.keyboard.press('ArrowRight');
		const moreButton = libraryNode.getByTitle('More');
		await expect(moreButton).toBeFocused();

		await page.keyboard.press('Enter');
		const link = page.getByRole('menuitem', { name: 'Group Details' });
		await expect(link).toBeFocused();

		await page.keyboard.press('ArrowLeft');
		await expect(link).toHaveCount(0);
		await expect(libraryNode).toBeFocused();

		await page.keyboard.press('ArrowRight');
		await expect(moreButton).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(link).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(page).toHaveURL('https://www.zotero.org/groups/777');
	});

	test('New Collection in the library "More" menu adds a collection to the library', async ({ page, serverPort }) => {
		const birds = { key: 'BIRDS001', version: 1000000, library: { type: 'group', id: 5119976, name: 'Animals' },
			meta: { numCollections: 0, numItems: 0 }, data: { key: 'BIRDS001', version: 1000000, name: 'Birds', parentCollection: false, relations: {} } };
		server = await getServer('desktop-test-user-library-view', serverPort, [
			makeWriteHandler('/api/groups/5119976/collections', 'POST', { success: { 0: birds.key }, successful: { 0: birds }, unchanged: {}, failed: {} }),
			...animalsGroupHandlers,
		]);
		await page.goto(`http://localhost:${serverPort}/testuser/library`);
		await waitForLoad(page);

		const libraryNode = page.getByRole('treeitem', { name: 'Animals', exact: true });
		await libraryNode.hover();
		await libraryNode.getByTitle('More').click();
		await page.getByRole('menuitem', { name: 'New Collection' }).click();

		const input = page.getByRole('textbox', { name: 'New Collection' });
		await expect(input).toBeFocused();
		await expect(page.getByRole('menu')).toHaveCount(0);
		await input.fill('Birds');
		await page.keyboard.press('Enter');
		await expect(page.getByRole('treeitem', { name: 'Birds', exact: true })).toBeFocused();
	});

	test('Cancelling a new collection started from the library "More" menu returns focus to the menu button', async ({ page, serverPort }) => {
		server = await getServer('desktop-test-user-library-view', serverPort, animalsGroupHandlers);
		await page.goto(`http://localhost:${serverPort}/testuser/library`);
		await waitForLoad(page);

		const libraryNode = page.getByRole('treeitem', { name: 'Animals', exact: true });
		await libraryNode.focus();
		await page.keyboard.press('ArrowRight');
		await expect(libraryNode).toHaveAttribute('aria-expanded', 'true');
		await page.keyboard.press('ArrowRight');
		const moreButton = libraryNode.getByTitle('More');
		await expect(moreButton).toBeFocused();

		await page.keyboard.press('Enter');
		await expect(page.getByRole('menuitem', { name: 'New Collection' })).toBeFocused();
		await page.keyboard.press('Enter');
		const input = page.getByRole('textbox', { name: 'New Collection' });
		await expect(input).toBeFocused();

		await page.keyboard.press('Escape');
		await expect(input).toHaveCount(0);
		await expect(moreButton).toBeFocused();
	});

	test('Column Selector dropdown focuses first column option', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		// Focus the Column Selector button
		const columnSelector = page.getByRole('button', { name: 'Column Selector' });
		await columnSelector.focus();
		await expect(columnSelector).toBeFocused();

		// Open the dropdown via keyboard
		await page.keyboard.press('Enter');

		// The first menuitemcheckbox (Creator) should be focused
		const creatorOption = page.getByRole('menuitemcheckbox', { name: 'Creator' });
		await expect(creatorOption).toBeVisible();
		await expect(creatorOption).toBeFocused();
	});

	test('Focus remains in toolbar after Remove From Collection', async ({ page, serverPort }) => {
		const handlers = [
			makeCustomHandler('/api/users/1/items', testUserRemoveItemFromCollection),
		];
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, handlers);

		// Focus the "Remove From Collection" button and activate with Enter
		const removeButton = page.getByRole('button', { name: 'Remove From Collection' });
		await removeButton.focus();
		await expect(removeButton).toBeFocused();
		await page.keyboard.press('Enter');

		// After the item is removed from the collection, the button becomes disabled
		await expect(removeButton).toBeDisabled();

		// Focus should remain within the toolbar, not be lost to the body
		expect(await page.evaluate(() => {
			const toolbar = document.querySelector('[aria-label="items toolbar"]');
			return toolbar?.contains(document.activeElement);
		})).toBe(true);
	});

	test('Focus remains in toolbar after Move To Trash', async ({ page, serverPort }) => {
		const handlers = [
			makeCustomHandler('/api/users/1/items', testUserTrashItem),
		];
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, handlers);

		// Focus the "Move To Trash" button and activate with Enter
		const trashButton = page.getByRole('button', { name: 'Move To Trash' });
		await trashButton.focus();
		await expect(trashButton).toBeFocused();
		await page.keyboard.press('Enter');

		// After the item is trashed, the button becomes disabled
		await expect(trashButton).toBeDisabled();

		// Focus should remain within the toolbar, not be lost to the body
		expect(await page.evaluate(() => {
			const toolbar = document.querySelector('[aria-label="items toolbar"]');
			return toolbar?.contains(document.activeElement);
		})).toBe(true);
	});

	test('Selection is kept when Move To Trash fails', async ({ page, serverPort }) => {
		const handlers = [
			makeWriteHandler('/api/users/1/items', 'POST', testUserTrashItem, { failures: 1 }),
		];
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, handlers);

		const row = page.getByRole('row', { name: 'Effects of diet restriction on life span and age-related changes in dogs' });
		const trashButton = page.getByRole('button', { name: 'Move To Trash' });
		await trashButton.click();

		await expect(page.getByText('Received error from Zotero server: Test failure.')).toBeVisible();
		await expect(row).toHaveAttribute('aria-selected', 'true');
		await expect(trashButton).toBeEnabled();

		// Retrying succeeds and clears the selection
		await trashButton.click();
		await expect(trashButton).toBeDisabled();
	});

	test('Move To Trash queued behind another is sent to its library after switching library', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, [
			makeCustomHandler('/api/users/1/items/VR82JUX8/children', []),
			...animalsGroupHandlers,
		]);
		const releaseWrites = await holdItemWrites(page);
		const requests = recordApiRequests(page);
		const trashButton = page.getByRole('button', { name: 'Move To Trash' });
		const queuedRow = page.getByRole('row', { name: 'Understanding dogs' });

		// The first write is held, so the second waits in the queue
		await trashButton.click();
		await queuedRow.click();
		await trashButton.click();
		await switchToAnimalsGroup(page);
		releaseWrites();
		await expect.poll(() => requests.filter(r => r.method === 'POST').map(r => r.pathname))
			.toEqual(['/api/users/1/items', '/api/users/1/items']);

		await page.getByRole('treeitem', { name: 'My Library' }).click();
		await page.getByRole('treeitem', { name: 'Dogs' }).click();
		await expect(page.getByRole('row', { name: 'Effects of diet restriction on life span and age-related changes in dogs' })).toHaveCount(0);
		await expect(queuedRow).toHaveCount(0);
	});

	test('Parent item is refetched from its library after trashing an attachment and switching library', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, [
			makeCustomHandler('/api/users/1/items/VR82JUX8/children', testUserChildren),
			...animalsGroupHandlers,
		]);
		const releaseWrites = await holdItemWrites(page);
		await page.route(url => url.pathname === '/api/users/1/items' && url.searchParams.get('itemKey') === 'VR82JUX8', route => {
			return route.fulfill({ json: [], headers: { 'Total-Results': '0' } });
		});
		const requests = recordApiRequests(page);

		await page.getByRole('tab', { name: 'Attachments' }).click();
		const attachment = page.locator('.attachment[data-key="MWVZPK6B"]');
		await attachment.hover();
		await attachment.getByRole('button', { name: 'Attachment Options' }).click();
		await page.getByRole('menuitem', { name: 'Delete' }).click();
		await expect.poll(() => requests.some(r => r.method === 'POST')).toBe(true);
		await switchToAnimalsGroup(page);
		releaseWrites();
		await expect.poll(() => requests.filter(r => r.params.get('itemKey') === 'VR82JUX8').map(r => r.pathname))
			.toEqual(['/api/users/1/items']);
	});

	test('Every chunk of a large Move To Trash is sent to its library after switching library', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-library-view', serverPort, page, [
			makePaginatedHandler('/api/users/1/items/top', generateLibraryItems()),
			...animalsGroupHandlers,
		]);
		const releaseWrites = await holdItemWrites(page);
		const requests = recordApiRequests(page);
		const postedPaths = () => requests.filter(r => r.method === 'POST').map(r => r.pathname);

		// 51 items are written in two chunks, the second once the first is done
		await page.getByRole('row', { name: 'A comparison of sequential Delaunay' }).click();
		for(let i = 0; i < 50; i++) {
			await page.keyboard.press('Shift+ArrowDown');
		}
		await page.getByRole('button', { name: 'Move To Trash' }).click();
		await expect.poll(postedPaths).toEqual(['/api/users/1/items']);
		await switchToAnimalsGroup(page);
		releaseWrites();
		await expect.poll(postedPaths).toEqual(['/api/users/1/items', '/api/users/1/items']);
	});

	test('Note text typed just before switching library is saved to its library', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-note-view', serverPort, page, animalsGroupHandlers);
		await page.route(url => url.pathname === '/api/users/1/items/GNVWD3U4', route => {
			if(route.request().method() !== 'PATCH') {
				return route.fallback();
			}
			return route.fulfill({ status: 204, headers: { 'Last-Modified-Version': '2000' } });
		});
		const requests = recordApiRequests(page);
		const patches = () => requests.filter(r => r.method === 'PATCH');

		await page.getByRole('tab', { name: 'Notes' }).click();
		await page.locator('.note').first().click();
		const editor = page.locator('.rich-editor iframe').contentFrame().locator('[contenteditable="true"]').first();
		await editor.pressSequentially('Typed before switching');
		await switchToAnimalsGroup(page);

		await expect.poll(() => patches().some(r => r.body.includes('Typed before switching'))).toBe(true);
		expect(patches().every(r => r.pathname === '/api/users/1/items/GNVWD3U4')).toBe(true);
	});

	test('Deleting a colored tag deletes it in its library after switching library', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, [
			makeCustomHandler('/api/users/1/tags', testUserManageTags, { totalResults: testUserManageTags.length }),
			...animalsGroupHandlers,
		]);
		let releaseColorsWrite;
		const colorsWriteReleased = new Promise(resolve => { releaseColorsWrite = resolve; });
		await page.route(url => url.pathname === '/api/users/1/settings/tagColors', async route => {
			if(route.request().method() === 'GET') {
				return route.fallback();
			}
			await colorsWriteReleased;
			return route.fulfill({ status: 204, headers: { 'Last-Modified-Version': '2000' } });
		});
		await page.route(url => url.pathname === '/api/users/1/tags', route => {
			if(route.request().method() !== 'DELETE') {
				return route.fallback();
			}
			return route.fulfill({ status: 204, headers: { 'Last-Modified-Version': '2000' } });
		});
		const requests = recordApiRequests(page);

		await page.getByRole('button', { name: 'Tag Selector Options' }).click();
		await page.getByRole('menuitem', { name: 'Manage Tags' }).click();
		const modal = page.getByRole('dialog', { name: 'Manage Tags' });
		await modal.getByRole('list', { name: 'Tags' }).getByRole('listitem', { name: 'cute' }).getByRole('button', { name: 'More' }).click();
		await page.getByRole('menuitem', { name: 'Delete Tag' }).click();
		// The tag is deleted once its color is removed, which is held until after the switch
		await expect.poll(() => requests.some(r => r.pathname === '/api/users/1/settings/tagColors' && r.method !== 'GET')).toBe(true);
		await modal.press('Escape');
		await expect(modal).not.toBeVisible();
		await switchToAnimalsGroup(page);
		releaseColorsWrite();

		await expect.poll(() => requests.filter(r => r.method === 'DELETE').map(r => `${r.pathname}?tag=${r.params.get('tag')}`))
			.toEqual(['/api/users/1/tags?tag=cute']);
	});

	for (const { name, getTarget } of [
		{ name: 'dropped on the item pane', getTarget: page => page.getByRole('tabpanel', { name: 'Attachments' }) },
		{ name: 'added with Add File', getTarget: page => page.getByLabel('Add File', { exact: true }) },
	]) {
		test(`File ${name} just before switching library is added to its library`, async ({ page, serverPort }) => {
			server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, [
				makeCustomHandler('/api/users/1/items/VR82JUX8/children', []),
				...fileAttachmentHandlers,
				...animalsGroupHandlers,
			]);
			await routeFileAttachmentTemplate(page);
			const requests = recordApiRequests(page);

			await page.getByRole('tab', { name: 'Attachments' }).click();
			await expect(page.getByText('0 attachments')).toBeVisible();
			await addFileAndSwitchToAnimalsGroup(page, getTarget(page));

			await expect.poll(() => requests.filter(r => r.method === 'POST').map(r => r.pathname))
				.toEqual(['/api/users/1/items', '/api/users/1/items/FFIILLEE/file']);
		});
	}

	test('File added with Upload File just before switching library is added to its library', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-library-view', serverPort, page, [
			...fileAttachmentHandlers,
			...animalsGroupHandlers,
		]);
		await routeFileAttachmentTemplate(page);
		const requests = recordApiRequests(page);

		await page.getByRole('button', { name: 'New Item' }).click();
		await addFileAndSwitchToAnimalsGroup(page, page.getByRole('menuitem', { name: 'Upload File' }).locator('input'));

		await expect.poll(() => requests.filter(r => r.method === 'POST').map(r => r.pathname))
			.toEqual(['/api/users/1/items', '/api/users/1/items/FFIILLEE/file']);
	});

	for (const { action, response, trigger } of [
		{ action: 'Move To Trash', response: testUserTrashItem, trigger: page => page.getByRole('button', { name: 'Move To Trash' }).click() },
		{ action: 'pressing Delete', response: testUserTrashItem, trigger: page => page.keyboard.press('Delete') },
		{ action: 'Remove From Collection', response: testUserRemoveItemFromCollection, trigger: page => page.getByRole('button', { name: 'Remove From Collection' }).click() },
	]) {
		test(`Going back after ${action} returns to the item selected before`, async ({ page, serverPort }) => {
			server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, [
				makeWriteHandler('/api/users/1/items', 'POST', response),
			]);
			const previousRow = page.getByRole('row', { name: 'Understanding dogs' });
			const removedRow = page.getByRole('row', { name: 'Effects of diet restriction on life span and age-related changes in dogs' });
			await previousRow.click();
			await expect(previousRow).toHaveAttribute('aria-selected', 'true');
			await removedRow.click();
			await expect(removedRow).toHaveAttribute('aria-selected', 'true');

			await trigger(page);
			await expect(removedRow).toHaveCount(0);

			await page.goBack();
			await expect(previousRow).toHaveAttribute('aria-selected', 'true');
		});
	}

	test('Going back after deleting the current collection returns to the collection shown before', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);
		await answerCollectionWrites(page);
		const aiNode = page.locator('[data-collection-key="I6WUED2Y"]');
		const dogsNode = page.locator('[data-collection-key="WTTJ2J56"]');
		await aiNode.click();
		await expect(aiNode).toHaveAttribute('aria-selected', 'true');
		await dogsNode.click();
		await expect(dogsNode).toHaveAttribute('aria-selected', 'true');

		await dogsNode.getByRole('button', { name: 'More' }).click();
		await page.getByRole('menuitem', { name: 'Delete' }).click();
		await expect(dogsNode).toHaveCount(0);

		await page.goBack();
		await expect(aiNode).toHaveAttribute('aria-selected', 'true');
		await expect(dogsNode).toHaveCount(0);
	});

	test('Going back after a redirect from a missing collection does not return to it', async ({ page, serverPort }) => {
		server = await getServer('desktop-test-user-library-view', serverPort);
		await page.goto(`http://localhost:${serverPort}/testuser/library`);
		await waitForLoad(page);
		await page.goto(`http://localhost:${serverPort}/testuser/collections/ZZZZZZZZ`);
		await waitForLoad(page);
		await expect(page).toHaveURL(/\/testuser\/library$/);

		await page.goBack();
		await expect(page).toHaveURL(/\/testuser\/library$/);
		await expect(page.getByRole('row', { name: 'A comparison of sequential Delaunay' })).toBeVisible();
	});

	test('Going back after a redirect from a child item to its parent does not return to the child item', async ({ page, serverPort }) => {
		server = await getServer('desktop-test-user-attachment-in-collection-view', serverPort);
		await page.goto(`http://localhost:${serverPort}/testuser/library`);
		await waitForLoad(page);
		await page.goto(`http://localhost:${serverPort}/testuser/items/37V7V4NT`);
		await waitForLoad(page);
		await expect(page).toHaveURL(/\/testuser\/items\/3JCLFUG4\/attachment\/37V7V4NT\/item-details$/);

		await page.goBack();
		await expect(page).toHaveURL(/\/testuser\/library$/);
	});

	for (const { name, path, redirect } of [
		{ name: 'reader without an item', path: '/testuser/reader', redirect: /\/testuser\/item-list$/ },
		{ name: 'reader for a parent item to its best attachment', path: '/testuser/items/G5I8928Z/reader', redirect: /\/testuser\/items\/G5I8928Z\/attachment\/[A-Z0-9]{8}\/reader$/ },
		{ name: 'reader for an item without attachments to item details', path: '/testuser/items/WHSKZHSN/reader', redirect: /\/testuser\/items\/WHSKZHSN\/item-details$/ },
	]) {
		test(`Going back after a redirect from ${name} does not return to the reader`, async ({ page, serverPort }) => {
			server = await getServer('desktop-test-user-library-view', serverPort);
			await page.goto(`http://localhost:${serverPort}/testuser/library`);
			await waitForLoad(page);
			await page.goto(`http://localhost:${serverPort}${path}`);
			await expect(page).toHaveURL(redirect);

			await page.goBack();
			await expect(page).toHaveURL(/\/testuser\/library$/);
		});
	}

	test('Delete Permanently removes the selected items when one was never fetched', async ({ page, serverPort }) => {
		const errors = [];
		page.on('pageerror', error => errors.push(error.message));
		server = await getServer('desktop-test-user-trash-view', serverPort, [
			makeWriteHandler('/api/users/1/items', 'DELETE', null),
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		]);
		// With two keys in the URL, the second item is not fetched
		await page.goto(`http://localhost:${serverPort}/testuser/trash/items/BPM2IS2N,UNFCH001`);
		await waitForLoad(page);

		const row = page.getByRole('row', { name: 'How to Tell If Your Cat Is Plotting to Kill You' });
		await expect(row).toBeVisible();
		// The unfetched item may have had tags, so the trash tags are fetched again
		const trashTagsRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/api/users/1/items/trash/tags');
		await page.getByRole('button', { name: 'Delete Permanently' }).click();

		await expect(row).toHaveCount(0);
		await trashTagsRequest;
		await expect(page.getByText('Some updates failed.')).toHaveCount(0);
		expect(errors).toEqual([]);
	});

	test('Shift+Tab from note editor iframe should move focus back to notes list', async ({ page, browserName, serverPort }) => {
		// Playwright's Firefox handles iframe focus entry differently than a real
		// browser -- Shift+Tab cycles through internal iframe elements instead of
		// exiting. Verified working manually in Firefox.
		test.skip(browserName === 'firefox', 'Firefox iframe Tab handling differs in Playwright vs real browser');
		server = await loadFixtureState('desktop-test-user-note-view', serverPort, page);

		// Navigate to the Notes tab
		const notesTab = page.getByRole('tab', { name: 'Notes' });
		await notesTab.click();

		// Locate the notes tab panel and its note list
		const notesPanel = page.getByRole('tabpanel', { name: 'Notes' });
		await expect(notesPanel).toBeVisible();
		const notesList = notesPanel.locator('.scroll-container-mouse');
		await expect(notesList).toBeVisible();

		// Select the first note
		const noteItem = notesPanel.locator('.note').first();
		await expect(noteItem).toBeVisible();
		await noteItem.click();

		// Wait for the note editor iframe to appear
		const editorIframe = notesPanel.locator('.rich-editor iframe');
		await expect(editorIframe).toBeVisible();

		// Tab from the notes list into the note editor iframe
		await notesList.focus();
		await expect(notesList).toBeFocused();
		await page.keyboard.press('Tab');

		// The iframe should now be focused
		await expect(editorIframe).toBeFocused();

		// Shift+Tab from the iframe should move focus back to the notes list
		await page.keyboard.press('Shift+Tab');
		await expect(noteItem).toBeFocused();
	});

	test('Note editor shows the note selected while the editor was loading', async ({ page, serverPort }) => {
		const makeChildNote = (key, text) => ({
			key, version: 100,
			library: { type: 'user', id: 1, name: 'testuser', links: {} },
			links: {}, meta: {},
			data: {
				key, version: 100, itemType: 'note', parentItem: 'C74GF3H6', note: `<p>${text}</p>`,
				tags: [], collections: [], relations: {},
			},
		});
		server = await loadFixtureState('desktop-test-user-library-view', serverPort, page, [
			makeCustomHandler('/api/users/1/items/C74GF3H6/children', [
				makeChildNote('NOTE0001', 'First note'), makeChildNote('NOTE0002', 'Second note')
			], { totalResults: 2 }),
			// leaving a note looks up its embedded images
			makeCustomHandler('/api/users/1/items/NOTE0001/children', [], { totalResults: 0 }),
		]);
		let releaseEditor;
		const editorReleased = new Promise(resolve => { releaseEditor = resolve; });
		await page.route(url => url.pathname.endsWith('/note-editor/editor.html'), async route => {
			await editorReleased;
			await route.fallback();
		});

		await page.locator('[role="row"][data-index="0"]').click();
		await page.getByRole('tab', { name: 'Notes' }).click();
		const notesPanel = page.getByRole('tabpanel', { name: 'Notes' });
		await notesPanel.locator('.note', { hasText: 'First note' }).click();
		await notesPanel.locator('.note', { hasText: 'Second note' }).click();
		await expect(notesPanel.locator('.note', { hasText: 'Second note' })).toHaveClass(/selected/);
		releaseEditor();

		const editor = notesPanel.locator('.rich-editor iframe').contentFrame().locator('[contenteditable="true"]').first();
		await expect(editor).toHaveText('Second note');
	});

	test('PageDown into unfetched items selects the target row once loaded', async ({ page, serverPort }) => {
		const libraryItems = generateLibraryItems();
		const handlers = [
			makePaginatedHandler('/api/users/1/items/top', libraryItems),
			// catch-all for any other API requests (e.g. tags, item details)
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		];
		server = await loadFixtureState('desktop-test-user-library-view', serverPort, page, handlers);

		// Click on the first row to select it and give the table keyboard focus
		await page.locator('[role="row"][data-index="0"]').click();
		await expect(page.locator('[role="row"][data-index="0"]')).toHaveAttribute('aria-selected', 'true');

		// Press PageDown repeatedly until the selected row is in the unfetched
		// zone (indices > 60). Each press jumps ~18 rows (viewport height / row
		// height), so ~4 presses from index 0 should reach the unfetched zone.
		// A small delay between presses ensures React has finished re-rendering
		// and the scroll container ref (outerRef) is set before the next press.
		let selectedIndex = 0;
		for (let i = 0; i < 8 && selectedIndex <= 60; i++) {
			await page.keyboard.press('PageDown');
			await page.waitForFunction(
				(prev) => {
					const sel = document.querySelector('.items-table [role="row"][aria-selected="true"]');
					return sel && parseInt(sel.dataset.index) !== prev;
				},
				selectedIndex,
			);
			selectedIndex = await page.evaluate(() => {
				const sel = document.querySelector('.items-table [role="row"][aria-selected="true"]');
				return sel ? parseInt(sel.dataset.index) : -1;
			});
			await page.waitForTimeout(100);
		}

		// Verify the selected row is in the unfetched zone
		expect(selectedIndex).toBeGreaterThan(60);

		// Verify focus is within the items table
		expect(await page.evaluate(() => {
			const table = document.querySelector('.items-table');
			return table?.contains(document.activeElement);
		})).toBe(true);

		// Arrow keys should navigate from the new position
		await page.keyboard.press('ArrowUp');
		const prevRow = page.locator(`.items-table [role="row"][data-index="${selectedIndex - 1}"]`);
		await expect(prevRow).toHaveAttribute('aria-selected', 'true');
	});

	test('End key navigates to unfetched last item and selects it once loaded', async ({ page, serverPort }) => {
		const libraryItems = generateLibraryItems();
		const handlers = [
			makePaginatedHandler('/api/users/1/items/top', libraryItems),
			// catch-all for any other API requests
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		];
		server = await loadFixtureState('desktop-test-user-library-view', serverPort, page, handlers);

		// Click on the first row to select it and give the table keyboard focus
		const firstRow = page.locator('.items-table [role="row"][data-index="0"]');
		await firstRow.click();
		await expect(firstRow).toHaveAttribute('aria-selected', 'true');

		// Press End to jump to the last item (index 82, which is unfetched)
		await page.keyboard.press('End');

		// Wait for the last row to become selected (pending selection effect
		// dispatches navigation after the API response loads the item data)
		const lastRow = page.locator('.items-table [role="row"][data-index="82"]');
		await expect(lastRow).toHaveAttribute('aria-selected', 'true', { timeout: 10000 });

		// Verify focus is within the items table
		expect(await page.evaluate(() => {
			const table = document.querySelector('.items-table');
			return table?.contains(document.activeElement);
		})).toBe(true);

		// Arrow keys should navigate from the last item
		await page.keyboard.press('ArrowUp');
		const prevRow = page.locator('.items-table [role="row"][data-index="81"]');
		await expect(prevRow).toHaveAttribute('aria-selected', 'true');
	});

	test('Shift+PageDown into unfetched items extends selection from anchor', async ({ page, serverPort }) => {
		const libraryItems = generateLibraryItems();
		const handlers = [
			makePaginatedHandler('/api/users/1/items/top', libraryItems),
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		];
		server = await loadFixtureState('desktop-test-user-library-view', serverPort, page, handlers);

		// Click on first row, then PageDown to navigate near the unfetched zone
		await page.locator('[role="row"][data-index="0"]').click();
		await expect(page.locator('[role="row"][data-index="0"]')).toHaveAttribute('aria-selected', 'true');

		// Navigate to near the boundary (indices 0-60 are fetched, 61+ are not).
		// Use PageDown (without shift) to get close to the boundary.
		// A small delay between presses ensures outerRef is set after re-render.
		let anchorIndex = 0;
		for (let i = 0; i < 3; i++) {
			await page.keyboard.press('PageDown');
			await page.waitForFunction(
				(prev) => {
					const sel = document.querySelector('.items-table [role="row"][aria-selected="true"]');
					return sel && parseInt(sel.dataset.index) !== prev;
				},
				anchorIndex,
			);
			anchorIndex = await page.evaluate(() => {
				const sel = document.querySelector('.items-table [role="row"][aria-selected="true"]');
				return sel ? parseInt(sel.dataset.index) : -1;
			});
			await page.waitForTimeout(100);
		}

		// Now Shift+PageDown to extend selection into the unfetched zone
		await page.keyboard.press('Shift+PageDown');

		// Wait for multiple rows to become selected (shift extends the range)
		await page.waitForFunction(
			() => {
				const rows = document.querySelectorAll('.items-table [role="row"][aria-selected="true"]');
				return rows.length > 1;
			},
			{ timeout: 10000 }
		);

		const selectedIndices = await page.evaluate(() => {
			const rows = document.querySelectorAll('.items-table [role="row"][aria-selected="true"]');
			return Array.from(rows).map(r => parseInt(r.dataset.index)).sort((a, b) => a - b);
		});

		// Selection should include the anchor and extend contiguously into the unfetched zone
		expect(selectedIndices[0]).toBe(anchorIndex);
		expect(selectedIndices[selectedIndices.length - 1]).toBeGreaterThan(60);
		expect(selectedIndices.length).toBeGreaterThan(1);
		// Verify the range is contiguous
		for (let i = 1; i < selectedIndices.length; i++) {
			expect(selectedIndices[i]).toBe(selectedIndices[i - 1] + 1);
		}
	});

	test('Shift+End into unfetched items falls back to selecting last item when range has holes', async ({ page, serverPort }) => {
		const libraryItems = generateLibraryItems();
		const handlers = [
			makePaginatedHandler('/api/users/1/items/top', libraryItems),
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		];
		server = await loadFixtureState('desktop-test-user-library-view', serverPort, page, handlers);

		// Select the first row as anchor. Items 0-60 are pre-fetched, 61-82
		// are not. The range 0-82 will have sparse holes, so the shift
		// extension falls back to selecting only the target (last item).
		await page.locator('[role="row"][data-index="0"]').click();
		await expect(page.locator('[role="row"][data-index="0"]')).toHaveAttribute('aria-selected', 'true');

		// Shift+End to attempt extending selection to the last item
		await page.keyboard.press('Shift+End');

		// The last row should become selected (via fallback single selection)
		const lastRow = page.locator('.items-table [role="row"][data-index="82"]');
		await expect(lastRow).toHaveAttribute('aria-selected', 'true', { timeout: 10000 });

		// Verify focus is within the items table
		expect(await page.evaluate(() => {
			const table = document.querySelector('.items-table');
			return table?.contains(document.activeElement);
		})).toBe(true);

		// Arrow keys should navigate from the last item
		await page.keyboard.press('ArrowUp');
		const prevRow = page.locator('.items-table [role="row"][data-index="81"]');
		await expect(prevRow).toHaveAttribute('aria-selected', 'true');
	});

	test('Shift+click across unfetched items falls back to selecting the clicked item', async ({ page, serverPort }) => {
		const libraryItems = generateTestItems(1000, { keyPrefix: 'UNFCH', titlePrefix: 'Unfetched Item' });
		const handlers = [
			makePaginatedHandler('/api/users/1/items/top', libraryItems),
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		];
		const errors = [];
		page.on('pageerror', error => errors.push(error.message));
		server = await loadFixtureState('desktop-test-user-library-view', serverPort, page, handlers, {
			patchState: state => getStateWithout(state, 'libraries.u1.itemsTop'),
		});

		const firstRow = page.locator('.items-table [role="row"][data-index="0"]');
		await firstRow.click();
		await expect(firstRow).toHaveAttribute('aria-selected', 'true');

		// Jumping to the bottom fetches only the rows around the viewport, most rows in between stay unfetched
		await page.locator('.items-table-body').evaluate(el => { el.scrollTop = el.scrollHeight; });
		const lastRow = page.locator('.items-table [role="row"][data-index="999"]');
		await expect(lastRow).toContainText('Unfetched Item 999');

		await lastRow.click({ modifiers: ['Shift'] });

		await expect(lastRow).toHaveAttribute('aria-selected', 'true');
		await expect(page.locator('.items-table [role="row"][aria-selected="true"]')).toHaveCount(1);
		await expect(page).toHaveURL(/\/testuser\/items\/UNFCH999\/library$/);

		// A range of fetched items still extends from the anchor
		await page.locator('.items-table [role="row"][data-index="995"]').click({ modifiers: ['Shift'] });
		await expect(page.locator('.items-table [role="row"][aria-selected="true"]')).toHaveCount(5);
		await expect(page).toHaveURL(/\/testuser\/items\/UNFCH999,UNFCH998,UNFCH997,UNFCH996,UNFCH995\/library$/);
		expect(errors).toEqual([]);
	});

	test('Holding the highlight key fetches unfetched selected items, then highlights their collections', async ({ page, serverPort }) => {
		const errors = [];
		page.on('pageerror', error => errors.push(error.message));
		let gate;
		({ server, gate } = await loadWithUnfetchedSelectedItem(page, serverPort));

		const status = page.getByRole('toolbar', { name: 'items toolbar' }).getByRole('status');
		const formattingNode = page.getByRole('treeitem', { name: 'Formatting', exact: true }).locator('xpath=..');
		const highlightKey = await getHighlightKey(page);
		await page.locator('.items-table').focus();
		await page.keyboard.down(highlightKey);
		await expect(status).toContainText('Loading selected items');
		await expect(formattingNode).not.toHaveClass(/highlighted/);

		gate.release();
		await expect(formattingNode).toHaveClass(/highlighted/);
		await expect(status).toBeEmpty();

		await page.keyboard.up(highlightKey);
		await expect(formattingNode).not.toHaveClass(/highlighted/);
		expect(errors).toEqual([]);
	});

	test('Releasing the highlight key before the selected items are fetched highlights nothing', async ({ page, serverPort }) => {
		const errors = [];
		page.on('pageerror', error => errors.push(error.message));
		let gate, unfetchedItem;
		({ server, gate, unfetchedItem } = await loadWithUnfetchedSelectedItem(page, serverPort));

		const status = page.getByRole('toolbar', { name: 'items toolbar' }).getByRole('status');
		const formattingNode = page.getByRole('treeitem', { name: 'Formatting', exact: true }).locator('xpath=..');
		const highlightKey = await getHighlightKey(page);
		await page.locator('.items-table').focus();
		await page.keyboard.down(highlightKey);
		await expect(status).toContainText('Loading selected items');
		await page.keyboard.up(highlightKey);
		await expect(status).toBeEmpty();

		gate.release();
		// Wait until the fetched item is in the store before checking that nothing was highlighted
		await page.waitForFunction(key => !!window.WebLibStore.getState().libraries.u1.items[key], unfetchedItem.key);
		await expect(formattingNode).not.toHaveClass(/highlighted/);

		// The fetched item is used straight away the next time
		await page.keyboard.down(highlightKey);
		await expect(formattingNode).toHaveClass(/highlighted/);
		await page.keyboard.up(highlightKey);
		expect(errors).toEqual([]);
	});

	test('The first row shows as a single selected row when an unfetched item is also selected', async ({ page, serverPort }) => {
		server = await getServer('desktop-test-user-library-view', serverPort, [makeCustomHandler('/api/', [], { totalResults: 0 })]);
		// C74GF3H6 is the first row. With more than one key in the URL the library does not fetch the
		// selected items, so UNFCH070 stays unfetched.
		await page.goto(`http://localhost:${serverPort}/testuser/items/C74GF3H6,UNFCH070`);
		await waitForLoad(page);
		await expect(page.getByText('2 items selected')).toBeVisible();

		const firstRow = page.locator('.items-table [role="row"][data-index="0"]');
		await expect(firstRow).toHaveAttribute('aria-selected', 'true');
		await expect(firstRow).toHaveClass(/\bfirst-active\b/);
		await expect(firstRow).toHaveClass(/\blast-active\b/);
	});

	test('Shift+Arrow extends the selection from a fetched item when an unfetched item is also selected', async ({ page, serverPort }) => {
		server = await getServer('desktop-test-user-library-view', serverPort, [makeCustomHandler('/api/', [], { totalResults: 0 })]);
		const selectedRows = page.locator('.items-table [role="row"][aria-selected="true"]');

		for (const [key, expectedRowIndexes] of [['Shift+ArrowUp', ['4', '5']], ['Shift+ArrowDown', ['5', '6']]]) {
			// 65WVZHGE is row 5. With more than one key in the URL the library does not fetch the
			// selected items, so UNFCH070 stays unfetched.
			await page.goto(`http://localhost:${serverPort}/testuser/items/65WVZHGE,UNFCH070`);
			await waitForLoad(page);
			await expect(page.getByText('2 items selected')).toBeVisible();
			await page.locator('.items-table').focus();

			await page.keyboard.press(key);
			await expect(selectedRows).toHaveCount(2);
			await expect(selectedRows.nth(0)).toHaveAttribute('data-index', expectedRowIndexes[0]);
			await expect(selectedRows.nth(1)).toHaveAttribute('data-index', expectedRowIndexes[1]);
		}
	});

	test('Shift+Arrow when none of the selected items is in the list', async ({ page, serverPort }) => {
		server = await getServer('desktop-test-user-library-view', serverPort, [makeCustomHandler('/api/', [], { totalResults: 0 })]);
		// Stands in for a link to several items that have since been deleted. Only a single missing item
		// is redirected away from.
		await page.goto(`http://localhost:${serverPort}/testuser/items/ZZZZ0001,ZZZZ0002`);
		await waitForLoad(page);
		await expect(page.getByText('2 items selected')).toBeVisible();
		await page.locator('.items-table').focus();

		// There is no row to extend the selection upwards from
		await page.keyboard.press('Shift+ArrowUp');
		await expect(page.getByText('2 items selected')).toBeVisible();

		await page.keyboard.press('Shift+ArrowDown');
		const firstRow = page.locator('.items-table [role="row"][data-index="0"]');
		await expect(firstRow).toHaveAttribute('aria-selected', 'true');
		await expect(page.locator('.items-table [role="row"][aria-selected="true"]')).toHaveCount(1);
	});

	test('Shift+Home extends selection from anchor to the first item', async ({ page, serverPort }) => {
		const libraryItems = generateLibraryItems();
		const handlers = [
			makePaginatedHandler('/api/users/1/items/top', libraryItems),
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		];
		server = await loadFixtureState('desktop-test-user-library-view', serverPort, page, handlers);

		const selectedRows = page.locator('.items-table [role="row"][aria-selected="true"]');
		const anchorRow = page.locator('.items-table [role="row"][data-index="5"]');
		await anchorRow.click();
		await expect(anchorRow).toHaveAttribute('aria-selected', 'true');

		await page.keyboard.press('Shift+Home');

		await expect(selectedRows).toHaveCount(6);
		for (let i = 0; i <= 5; i++) {
			await expect(page.locator(`.items-table [role="row"][data-index="${i}"]`)).toHaveAttribute('aria-selected', 'true');
		}
		await page.waitForFunction(() => document.activeElement?.closest('[data-index]')?.dataset.index === '0');

		// The anchor stays on row 5, so Shift+ArrowDown shrinks the selection from the top
		await page.keyboard.press('Shift+ArrowDown');
		await expect(selectedRows).toHaveCount(5);
		await expect(page.locator('.items-table [role="row"][data-index="0"]')).not.toHaveAttribute('aria-selected', 'true');
	});

	test('Shift+End extends selection from anchor to the last item', async ({ page, serverPort }) => {
		const libraryItems = generateLibraryItems();
		const handlers = [
			makePaginatedHandler('/api/users/1/items/top', libraryItems),
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		];
		server = await loadFixtureState('desktop-test-user-library-view', serverPort, page, handlers);

		// Items 61-82 are not pre-fetched, End loads them
		await page.locator('.items-table [role="row"][data-index="0"]').click();
		await page.keyboard.press('End');
		await expect(page.locator('.items-table [role="row"][data-index="82"]')).toHaveAttribute('aria-selected', 'true', { timeout: 10000 });

		const selectedRows = page.locator('.items-table [role="row"][aria-selected="true"]');
		const anchorRow = page.locator('.items-table [role="row"][data-index="78"]');
		await anchorRow.click();
		await expect(anchorRow).toHaveAttribute('aria-selected', 'true');

		await page.keyboard.press('Shift+End');

		await expect(selectedRows).toHaveCount(5);
		for (let i = 78; i <= 82; i++) {
			await expect(page.locator(`.items-table [role="row"][data-index="${i}"]`)).toHaveAttribute('aria-selected', 'true');
		}
		await page.waitForFunction(() => document.activeElement?.closest('[data-index]')?.dataset.index === '82');
	});

	test('Shift+Tab from standalone attachment note editor iframe should move focus back to download options', async ({ page, browserName, serverPort }) => {
		test.skip(browserName === 'firefox', 'Firefox iframe Tab handling differs in Playwright vs real browser');
		const handlers = [
			makeTextHandler('/api/users/1/items/UMPPCXU4/file/view/url', 'https://files.zotero.net/abcdefgh/test.pdf')
		];
		server = await loadFixtureState('desktop-test-user-top-level-attachment-view', serverPort, page, handlers);

		// The standalone attachment tab should be active
		const attachmentPanel = page.locator('.tab-pane.standalone-attachment');
		await expect(attachmentPanel).toBeVisible();

		// Wait for the editor iframe to initialize
		const editorIframe = attachmentPanel.locator('.rich-editor iframe');
		await expect(editorIframe).toBeVisible();
		await expect(attachmentPanel.locator('.editor-container.initialized')).toBeVisible();

		// Focus the download options (directly before the iframe), then Tab into it
		const downloadOptions = attachmentPanel.locator('.download-options');
		await downloadOptions.focus();
		await page.keyboard.press('Tab');
		await expect(editorIframe).toBeFocused();

		// Shift+Tab from the iframe should move focus back to the download options
		await page.keyboard.press('Shift+Tab');
		await expect(downloadOptions.getByRole('button', { name: 'Open' })).toBeFocused();
	});
});
