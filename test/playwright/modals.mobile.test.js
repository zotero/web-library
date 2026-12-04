import { loadFixtureState, closeServer, makeCustomHandler } from '../utils/fixed-state-server.js';
import { test, expect } from '../utils/playwright-fixtures.js';
import { isSingleColumn } from '../utils/common.js';
import itemsInCollectionAlgorithms from '../fixtures/response/test-user-get-items-in-collection-algorithms.json' with { type: 'json' };
import testUserManageTags from '../fixtures/response/test-user-manage-tags.json' with { type: 'json' };

// Selects the first item in the list, opens the "Add to Collection" modal for it and navigates
// into the "Dogs" collection. Returns the modal.
const openAddToCollectionInDogs = async (page, testInfo) => {
	// Enter select mode
	if (isSingleColumn(testInfo)) {
		// The header toggle is only rendered outside select mode. The touch footer's "More" toggle shares
		// the class but is hidden once select mode ends, so an unscoped locator can resolve to it and wait forever.
		const dropdownToggle = page.locator('.touch-header .item-actions-touch');
		await expect(dropdownToggle).toBeVisible();
		await dropdownToggle.tap();

		const selectItems = page.getByRole('menuitem', { name: 'Select Items' });
		await expect(selectItems).toBeVisible();
		await selectItems.tap();
	} else {
		const selectButton = page.getByRole('button', { name: 'Select', exact: true });
		await expect(selectButton).toBeVisible();
		await selectButton.tap();
	}

	// Select the first item in the list
	const firstItem = page.getByRole('option').first();
	await expect(firstItem).toBeVisible();
	await firstItem.tap();

	// Tap the "Add to Collection" button in the touch footer
	const addToCollectionButton = page.locator('.touch-footer button:has(.icon-add-to-collection)');
	await expect(addToCollectionButton).toBeVisible();
	await addToCollectionButton.tap();

	// Wait for the modal to appear and settle
	const modal = page.getByRole('dialog', { name: 'Select Collection' });
	await expect(modal).toBeVisible();
	await page.waitForFunction(() =>
		document.querySelector('.collection-select-modal')?.classList.contains('ReactModal__Content--after-open')
	);

	// Wait for the slide transition to complete
	await page.waitForTimeout(600);

	// Navigate into "My Library"
	const myLibrary = modal.getByRole('treeitem', { name: 'My Library' });
	await expect(myLibrary).toBeVisible();
	await myLibrary.tap();

	// Navigate into the "Dogs" collection
	// force: true -- Dogs is disabled (items already belong to it) but tapping
	// still navigates into its subcollections in drill-down mode
	const dogs = modal.getByRole('treeitem', { name: 'Dogs' });
	await expect(dogs).toBeVisible();
	await dogs.tap({ force: true });

	return modal;
};

test.describe('Mobile Modals', () => {
	let server;

	test.afterEach(async () => {
		await closeServer(server);
	});

	test('should focus input in New Subcollection modal', async ({ page, serverPort }) => {
		server = await loadFixtureState('mobile-test-user-library-view', serverPort, page);

		// Open the "More" dropdown on the "AI" collection.
		// force: true -- on iPad the expanded "Dogs" subcollection list visually
		// overlaps sibling tree items.
		const aiTreeItem = page.getByRole('treeitem', { name: 'AI' });
		await expect(aiTreeItem).toBeVisible();
		const moreButton = aiTreeItem.getByTitle('More');
		await moreButton.tap({ force: true });

		const menuItem = page.getByRole('menuitem', { name: 'New Subcollection' });
		await expect(menuItem).toBeVisible();
		await menuItem.tap();

		// Wait for the modal to appear and settle
		const modal = page.getByRole('dialog', { name: 'Add a New Collection' });
		await expect(modal).toBeVisible();
		await page.waitForFunction(() =>
			document.querySelector('.new-collection')?.classList.contains('ReactModal__Content--after-open')
		);

		// Wait for the slide transition to complete (500ms CSS transition)
		// The focusOnModalOpen utility waits for transitionend, so we just need
		// to wait long enough for the transition + focus to settle
		await page.waitForTimeout(600);

		// Verify that focus is placed on the input
		const input = modal.getByRole('textbox');
		await expect(input).toBeFocused();

		await page.close();
	});

	test('should focus input in Rename Collection modal', async ({ page, serverPort }) => {
		server = await loadFixtureState('mobile-test-user-library-view', serverPort, page);

		// Open the "More" dropdown on the "AI" collection.
		// force: true -- on iPad the expanded "Dogs" subcollection list visually
		// overlaps sibling tree items.
		const aiTreeItem = page.getByRole('treeitem', { name: 'AI' });
		await expect(aiTreeItem).toBeVisible();
		const moreButton = aiTreeItem.getByTitle('More');
		await moreButton.tap({ force: true });

		const menuItem = page.getByRole('menuitem', { name: 'Rename' });
		await expect(menuItem).toBeVisible();
		await menuItem.tap();

		// Wait for the modal to appear and settle
		const modal = page.getByRole('dialog', { name: 'Rename Collection' });
		await expect(modal).toBeVisible();
		await page.waitForFunction(() =>
			document.querySelector('[aria-label="Rename Collection"]')?.classList.contains('ReactModal__Content--after-open')
		);

		// Wait for the slide transition to complete (500ms CSS transition)
		// The focusOnModalOpen utility waits for transitionend, so we just need
		// to wait long enough for the transition + focus to settle
		await page.waitForTimeout(600);

		// Verify that focus is placed on the input
		const input = modal.getByRole('textbox');
		await expect(input).toBeFocused();

		await page.close();
	});

	test('should open Change Parent Item modal without changing view', async ({ page, serverPort }) => {
		const customHandler = makeCustomHandler('/api/users/1/collections/CSB4KZUU/items/top', itemsInCollectionAlgorithms);
		server = await loadFixtureState('mobile-test-user-item-details-view-edit', serverPort, page, customHandler);

		const urlBefore = page.url();

		const fullText = page.getByRole('listitem', { name: 'Full Text' });
		await expect(fullText).toBeVisible();
		const optionsButton = fullText.getByRole('button', { name: 'Attachment Options' });
		await optionsButton.tap();

		const menuItem = page.getByRole('menuitem', { name: 'Change Parent Item' });
		await expect(menuItem).toBeVisible();
		await menuItem.tap();

		// Wait for the modal to appear and settle
		const modal = page.getByRole('dialog', { name: 'Change Parent Item' });
		await expect(modal).toBeVisible();
		await page.waitForFunction(() =>
			document.querySelector('.change-parent-item-modal')?.classList.contains('ReactModal__Content--after-open')
		);

		// Wait for the slide transition to complete
		await page.waitForTimeout(600);

		// The modal should still be visible
		await expect(modal).toBeVisible();

		// The URL should not have changed -- opening the modal should not navigate
		// to the attachment details view
		expect(page.url()).toBe(urlBefore);

		await page.close();
	});

	test('should open Change Parent Item modal for a note without changing view', async ({ page, serverPort }) => {
		const customHandler = makeCustomHandler('/api/users/1/collections/CSB4KZUU/items/top', itemsInCollectionAlgorithms);
		server = await loadFixtureState('mobile-test-user-item-with-notes-edit', serverPort, page, customHandler);

		const urlBefore = page.url();

		const noteItem = page.locator('[data-key="WEH38V9X"]');
		await noteItem.scrollIntoViewIfNeeded();
		await expect(noteItem).toBeVisible();
		const optionsButton = noteItem.getByRole('button', { name: 'Note Options' });
		await optionsButton.tap();

		const menuItem = page.getByRole('menuitem', { name: 'Change Parent Item' });
		await expect(menuItem).toBeVisible();
		await menuItem.tap();

		// Wait for the modal to appear and settle
		const modal = page.getByRole('dialog', { name: 'Change Parent Item' });
		await expect(modal).toBeVisible();
		await page.waitForFunction(() =>
			document.querySelector('.change-parent-item-modal')?.classList.contains('ReactModal__Content--after-open')
		);

		// Wait for the slide transition to complete
		await page.waitForTimeout(600);

		// The modal should still be visible
		await expect(modal).toBeVisible();

		// The URL should not have changed -- opening the modal should not navigate
		// to the note details view
		expect(page.url()).toBe(urlBefore);

		await page.close();
	});

	test('should navigate to Libraries in Change Parent Item modal without crashing', async ({ page, serverPort }) => {
		const handlers = [
			makeCustomHandler('/api/users/1/collections/CSB4KZUU/items/top', itemsInCollectionAlgorithms),
			makeCustomHandler('/api/users/1/items/top', [], { totalResults: 0 }),
		];
		server = await loadFixtureState('mobile-test-user-item-details-view-edit', serverPort, page, handlers);

		// Listen for page errors to detect the crash
		const errors = [];
		page.on('pageerror', error => errors.push(error));

		// Open the Change Parent Item modal
		const fullText = page.getByRole('listitem', { name: 'Full Text' });
		await expect(fullText).toBeVisible();
		const optionsButton = fullText.getByRole('button', { name: 'Attachment Options' });
		await optionsButton.tap();

		const menuItem = page.getByRole('menuitem', { name: 'Change Parent Item' });
		await expect(menuItem).toBeVisible();
		await menuItem.tap();

		// Wait for the modal to appear and settle
		const modal = page.getByRole('dialog', { name: 'Change Parent Item' });
		await expect(modal).toBeVisible();
		await page.waitForFunction(() =>
			document.querySelector('.change-parent-item-modal')?.classList.contains('ReactModal__Content--after-open')
		);
		await page.waitForTimeout(600);

		// Navigate back through the touch header breadcrumbs to the "Libraries" level
		const pickerNav = modal.getByRole('navigation', { name: 'Picker' });
		await expect(pickerNav).toBeVisible();

		// Step back from "All Items" to "Algorithms"
		const algorithmsBreadcrumb = pickerNav.locator('.previous .truncate', { hasText: 'Algorithms' });
		await expect(algorithmsBreadcrumb).toBeVisible();
		await algorithmsBreadcrumb.tap();
		await page.waitForTimeout(300);

		// Step back from "Algorithms" to "My Library"
		const myLibraryBreadcrumb = pickerNav.locator('.previous .truncate', { hasText: 'My Library' });
		await expect(myLibraryBreadcrumb).toBeVisible();
		await myLibraryBreadcrumb.tap();
		await page.waitForTimeout(300);

		// Step back from "My Library" to "Libraries" -- this triggered the crash
		const librariesBreadcrumb = pickerNav.locator('.previous .truncate', { hasText: 'Libraries' });
		await expect(librariesBreadcrumb).toBeVisible();
		await librariesBreadcrumb.tap();
		await page.waitForTimeout(300);

		// The modal should still be visible (no crash)
		await expect(modal).toBeVisible();

		// Verify the Libraries view is showing
		const myLibraryTreeItem = modal.getByRole('treeitem', { name: 'My Library' });
		await expect(myLibraryTreeItem).toBeVisible();

		// Verify no page errors occurred
		expect(errors).toHaveLength(0);

		await page.close();
	});

	test('Scrolling tag list closes open dot menu dropdown', async ({ page, serverPort }) => {
		const handlers = [
			makeCustomHandler('/api/users/1/tags', testUserManageTags, { totalResults: testUserManageTags.length }),
			makeCustomHandler('/api/users/1/collections/WTTJ2J56/items/top/tags', [], { totalResults: 0 }),
		];
		server = await loadFixtureState('mobile-test-user-item-list-view', serverPort, page, handlers);

		if (isSingleColumn(test.info())) {
			await page.getByRole('button', { name: 'Toggle tag selector' }).tap();
		} else {
			await page.getByRole('button', { name: 'Open Tag Selector' }).tap();
		}

		await page.getByRole('button', { name: 'Tag Selector Options' }).tap();
		await page.getByRole('menuitem', { name: 'Manage Tags' }).tap();

		const modal = page.getByRole('dialog', { name: 'Manage Tags' });
		await expect(modal).toBeVisible();
		await page.waitForFunction(() =>
			document.querySelector('.manage-tags')?.classList.contains('ReactModal__Content--after-open')
		);

		const list = modal.getByRole('list', { name: 'Tags' });
		const tagItem = list.getByRole('listitem', { name: 'to read' });
		await expect(tagItem).toBeVisible();

		// Open the dot menu for a tag
		await tagItem.getByRole('button', { name: 'More' }).tap();
		const assignColor = page.getByRole('menuitem', { name: 'Assign Color' });
		await expect(assignColor).toBeVisible();

		// Scroll the tag list -- the capture-phase listener on .scroll-container should close the dropdown
		await page.evaluate(() => {
			document.querySelector('.manage-tags .tag-selector-list').dispatchEvent(new Event('scroll'));
		});

		await expect(assignColor).not.toBeVisible();
	});

	test('Add item to a collection using modal', async ({ page, serverPort }, testInfo) => {
		const handlers = [
			makeCustomHandler('/api/users/1/settings/tagColors', { value: [] }),
		];
		server = await loadFixtureState('mobile-test-user-item-list-view', serverPort, page, handlers);

		const modal = await openAddToCollectionInDogs(page, testInfo);

		// Assert that subcollections are visible
		const borderCollie = modal.getByRole('treeitem', { name: 'Border Collie' });
		await expect(borderCollie).toBeVisible();
		await expect(borderCollie).toBeEnabled();

		// Pick "Border Collie" as the target collection
		const borderCollieCheckbox = borderCollie.getByRole('checkbox');
		await borderCollieCheckbox.tap();

		// The "Add" button should now be enabled
		const addButton = modal.getByRole('button', { name: 'Add' });
		await expect(addButton).toBeEnabled();

		// Intercept the POST request to verify the item is added to the correct collection
		const requestPromise = page.waitForRequest(
			req => req.url().includes('/api/users/1/items') && req.method() === 'POST'
		);
		// Fulfil the write as successful. Matched by pathname, as the request URL carries a query string.
		await page.route(url => url.pathname === '/api/users/1/items', route => {
			if (route.request().method() !== 'POST') {
				return route.fallback();
			}
			const patches = route.request().postDataJSON();
			return route.fulfill({
				status: 200,
				contentType: 'application/json',
				headers: { 'Last-Modified-Version': '411' },
				body: JSON.stringify({
					success: Object.fromEntries(patches.map((patch, index) => [index, patch.key])),
					successful: Object.fromEntries(patches.map((patch, index) => [index, { key: patch.key, version: 411, data: patch }])),
					unchanged: {},
					failed: {},
				}),
			});
		});

		await addButton.tap();
		const request = await requestPromise;
		const body = request.postDataJSON();

		// First selected item (HHVQTHFT) should be added to Border Collie (HNLXYCXS)
		// while retaining its existing Dogs (WTTJ2J56) collection
		expect(body[0].key).toBe('HHVQTHFT');
		expect(body[0].collections).toContain('WTTJ2J56');
		expect(body[0].collections).toContain('HNLXYCXS');
		expect(body[0].collections).toHaveLength(2);

		// Once the item belongs to Border Collie, reopening the modal for it shows Border Collie
		// disabled and without a checkbox, and no error is shown
		await expect(modal).toBeHidden();
		await openAddToCollectionInDogs(page, testInfo);
		await expect(borderCollie).toBeDisabled();
		await expect(borderCollieCheckbox).toHaveCount(0);
		await expect(page.locator('.message.error')).toHaveCount(0);

		await page.close();
	});

	test('New Item modal can be cancelled after creating the item fails', async ({ page, serverPort }) => {
		const handlers = [
			makeCustomHandler('/api/users/1/settings/tagColors', { value: [] }),
		];
		server = await loadFixtureState('mobile-test-user-item-list-view', serverPort, page, handlers);

		// item templates are requested from the default API host
		await page.route(url => url.hostname === 'api.zotero.org' && url.pathname === '/items/new', route => route.fulfill({
			status: 200,
			contentType: 'application/json',
			headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' },
			body: JSON.stringify({ itemType: 'book', title: '', creators: [], tags: [], collections: [], relations: {} }),
		}));
		await page.route(url => url.pathname === '/api/users/1/items', route => {
			if (route.request().method() !== 'POST') {
				return route.fallback();
			}
			return route.fulfill({ status: 400, contentType: 'text/plain', body: 'Invalid item' });
		});

		await page.locator('.item-actions-touch:visible').tap();
		await page.getByRole('menuitem', { name: 'New Item' }).tap();

		const modal = page.getByRole('dialog', { name: 'Create a New Item' });
		await expect(modal).toBeVisible();
		await page.waitForFunction(() =>
			document.querySelector('[aria-label="Create a New Item"]')?.classList.contains('ReactModal__Content--after-open')
		);
		await page.waitForTimeout(600);

		await modal.getByRole('button', { name: 'Create' }).tap();
		const message = page.locator('.message.error');
		await expect(message).toContainText('Invalid item');

		// On narrow screens the message covers the dialog's header. The open modal hides the message
		// from the accessibility tree, so its close button can't be found by role.
		await message.locator('button').tap();
		await modal.getByRole('button', { name: 'Cancel' }).tap();
		await expect(modal).toBeHidden();
		await expect(page.locator('.modal-backdrop.loading')).toHaveCount(0);
	});
});
