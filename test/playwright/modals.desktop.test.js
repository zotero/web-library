import {test, expect} from "../utils/playwright-fixtures.js";
import {closeServer, generateTestItems, generateTestTags, getServer, loadFixtureState, makeCustomHandler, makeGate, makePaginatedHandler, makeTextHandler, makeWriteHandler} from "../utils/fixed-state-server.js";
import { waitForLoad } from "../utils/common.js";
import { passTime } from "../utils/request-backoff.js";
import testUserManageTags from '../fixtures/response/test-user-manage-tags.json' with { type: 'json' };
import identifierSearchResults from '../fixtures/response/identifier-search-web-results.json' with { type: 'json' };
import itemsInCollectionAlgorithms from '../fixtures/response/test-user-get-items-in-collection-algorithms.json' with { type: 'json' };
import testUserAddItemToCollection from '../fixtures/response/test-user-add-item-to-collection.json' with { type: 'json' };

// Tab enters the collection tree at the selected collection, Dogs, three nodes below AI
async function tabToAIInCollectionTree(page) {
	await page.keyboard.press('Tab');
	await expect(page.getByRole('treeitem', { name: 'Dogs' })).toBeFocused();
	for(let i = 0; i < 3; i++) {
		await page.keyboard.press('ArrowUp');
	}
	await expect(page.getByRole('treeitem', { name: 'AI' })).toBeFocused();
}

test.describe('Desktop Modal Focus Management', () => {
	let server;

	test.afterEach(async () => {
		await closeServer(server);
	});

	test('Focus management in tag manager modal', async ({ page, serverPort }) => {
		const handlers = [
			makeCustomHandler('/api/users/1/tags', testUserManageTags, { totalResults: testUserManageTags.length }),
		];
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, handlers);

		// Open tag manager modal
		await page.getByRole('button', { name: 'Tag Selector Options' }).click();
		await page.getByRole('menuitem', { name: 'Manage Tags' }).click();

		const modal = page.getByRole('dialog', { name: 'Manage Tags' });
		await expect(modal).toBeVisible();

		// Focus is automatically put on the first focusable element inside the modal
		await expect(modal.getByRole('searchbox', { name: 'Filter Tags' })).toBeFocused();

		// Focus is trapped within the modal
		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Manage Tags"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}

		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Shift+Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Manage Tags"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}

		// The react-window scroll container should not be a tab stop (tabIndex=-1)
		await modal.getByRole('searchbox', { name: 'Filter Tags' }).focus();
		await expect(modal.getByRole('searchbox', { name: 'Filter Tags' })).toBeFocused();

		// Wait for tags to load in the list
		const tagList = modal.getByRole('list', { name: 'Tags' });
		await expect(tagList.locator('li.tag').first()).toBeVisible();

		// The react-window overflow container should have tabIndex=-1 to prevent it from being
		// an extra tab stop
		expect(await page.evaluate(() => {
			return document.querySelector('.tag-selector-list')?.getAttribute('tabindex');
		})).toBe('-1');

		// Tab from search input goes to the tag list, Shift+Tab goes back to the input
		// without any extra focus stops
		await page.keyboard.press('Tab');
		expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('LI');
		expect(await page.evaluate(() => document.activeElement?.classList.contains('tag'))).toBe(true);

		await page.keyboard.press('Shift+Tab');
		await expect(modal.getByRole('searchbox', { name: 'Filter Tags' })).toBeFocused();
	});

	test('Color picker opens with focus on the current color', async ({ page, serverPort }) => {
		const handlers = [
			makeCustomHandler('/api/users/1/tags', testUserManageTags, { totalResults: testUserManageTags.length }),
		];
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, handlers);

		await page.getByRole('button', { name: 'Tag Selector Options' }).click();
		await page.getByRole('menuitem', { name: 'Manage Tags' }).click();

		const modal = page.getByRole('dialog', { name: 'Manage Tags' });
		const tagItem = modal.getByRole('list', { name: 'Tags' }).getByRole('listitem', { name: 'cute' });
		await tagItem.getByRole('button', { name: 'More' }).click();
		await page.getByRole('menuitem', { name: 'Assign Color' }).click();

		// "cute" is violet, which is not the first color in the picker
		const colorPicker = page.getByRole('combobox', { name: 'Color' });
		await colorPicker.click();
		await expect(colorPicker.getByRole('option', { name: 'violet' })).toBeFocused();
	});

	test('Focus returns to trigger button after closing tag color manager', async ({ page, serverPort }) => {
		const handlers = [
			makeCustomHandler('/api/users/1/tags', testUserManageTags, { totalResults: testUserManageTags.length }),
		];
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, handlers);

		// Open tag manager modal
		await page.getByRole('button', { name: 'Tag Selector Options' }).click();
		await page.getByRole('menuitem', { name: 'Manage Tags' }).click();

		const modal = page.getByRole('dialog', { name: 'Manage Tags' });
		await expect(modal).toBeVisible();

		const tagList = modal.getByRole('list', { name: 'Tags' });
		const tagItem = tagList.getByRole('listitem', { name: 'to read' });
		await expect(tagItem).toBeVisible();

		// Open the dot menu for the tag, then open the tag color manager
		await tagItem.getByRole('button', { name: 'More' }).click();
		await page.getByRole('menuitem', { name: 'Assign Color' }).click();
		await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible();

		// Close the tag color manager
		await page.getByRole('button', { name: 'Cancel' }).click();

		// Focus should return to the "More" button that triggered the edit
		await expect(tagItem.getByRole('button', { name: 'More' })).toBeFocused();
	});

	test('Focus is trapped within Change Parent Item modal', async ({ page, serverPort }) => {
		const handlers = [
			makeTextHandler('/api/users/1/items/37V7V4NT/file/view/url', 'https://files.zotero.net/abcdefgh/18726.html'),
			makeTextHandler('/api/users/1/items/K24TUDDL/file/view/url', 'https://files.zotero.net/abcdefgh/Silver%20-%202005%20-%20Cooperative%20pathfinding.pdf'),
			makeCustomHandler('/api/users/1/collections/CSB4KZUU/items/top', itemsInCollectionAlgorithms),
		];
		server = await loadFixtureState('desktop-test-user-attachment-in-collection-view', serverPort, page, handlers);

		// Navigate to the Attachments tab and open the Change Parent Item modal via Full Text's dropdown.
		// Full Text is a PDF web attachment, so "Convert to Standalone Attachment" button is available.
		await page.getByRole('tab', { name: 'Attachments' }).click();
		const fullText = page.getByRole('listitem', { name: 'Full Text' });
		await fullText.getByRole('button', { name: 'Attachment Options' }).click();
		await page.getByRole('menuitem', { name: 'Change Parent Item' }).click();

		const modal = page.getByRole('dialog', { name: 'Change Parent Item' });
		await expect(modal).toBeVisible();

		// Focus should be inside the modal
		expect(await page.evaluate(() => {
			const modal = document.querySelector('[role="dialog"][aria-label="Change Parent Item"]');
			return modal?.contains(document.activeElement);
		})).toBe(true);

		// Tab multiple times -- focus should stay within the modal
		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Change Parent Item"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}

		// Shift+Tab multiple times -- focus should stay within the modal
		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Shift+Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Change Parent Item"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}

		// Tab from the header into the collection tree, then Shift+Tab back.
		// Shift+Tab should return focus to the search input, not the dropdown toggle.
		await modal.getByRole('searchbox').focus();
		await expect(modal.getByRole('searchbox')).toBeFocused();

		await page.keyboard.press('Tab');
		expect(await page.evaluate(() => {
			const nav = document.querySelector('[role="dialog"][aria-label="Change Parent Item"] nav.collection-tree');
			return nav?.contains(document.activeElement);
		})).toBe(true);

		await page.keyboard.press('Shift+Tab');
		await expect(modal.getByRole('searchbox')).toBeFocused();

		// Arrow key navigation within the header
		await page.keyboard.press('ArrowLeft');
		await expect(modal.getByRole('button', { name: 'Search Mode' })).toBeFocused();

		await page.keyboard.press('ArrowLeft');
		await expect(modal.getByRole('button', { name: 'Close Dialog' })).toBeFocused();

		await page.keyboard.press('ArrowRight');
		await expect(modal.getByRole('button', { name: 'Search Mode' })).toBeFocused();

		await page.keyboard.press('ArrowRight');
		await expect(modal.getByRole('searchbox')).toBeFocused();

		await page.keyboard.press('ArrowRight');
		await expect(modal.getByRole('button', { name: 'Close Dialog' })).toBeFocused();

		// Footer focus management tests.
		// Tab through: searchbox → collection tree → items table → footer.
		// Tabbing through the items table auto-selects the first item, enabling the Select button.
		// The footer's initialQuerySelector targets '.modal-footer-right button' (Select).
		await modal.getByRole('searchbox').focus();
		await page.keyboard.press('Tab'); // → collection tree
		await page.keyboard.press('Tab'); // → items table
		await page.keyboard.press('Tab'); // → footer

		await expect(modal.getByRole('button', { name: 'Select' })).toBeFocused();

		// Arrow key navigation between footer buttons
		await page.keyboard.press('ArrowLeft');
		await expect(modal.getByRole('button', { name: /Convert to Standalone/ })).toBeFocused();

		await page.keyboard.press('ArrowLeft');
		await expect(modal.getByRole('button', { name: 'Select' })).toBeFocused();

		await page.keyboard.press('ArrowRight');
		await expect(modal.getByRole('button', { name: /Convert to Standalone/ })).toBeFocused();

		await page.keyboard.press('ArrowRight');
		await expect(modal.getByRole('button', { name: 'Select' })).toBeFocused();
	});

	test('PageDown navigates through unfetched items in Change Parent Item modal', async ({ page, serverPort }) => {
		const allItems = generateTestItems(83, { keyPrefix: 'PICK', titlePrefix: 'Picker Item', collections: ['CSB4KZUU'] });
		const handlers = [
			makeTextHandler('/api/users/1/items/37V7V4NT/file/view/url', 'https://files.zotero.net/abcdefgh/18726.html'),
			makeTextHandler('/api/users/1/items/K24TUDDL/file/view/url', 'https://files.zotero.net/abcdefgh/Silver%20-%202005%20-%20Cooperative%20pathfinding.pdf'),
			makePaginatedHandler('/api/users/1/collections/CSB4KZUU/items/top', allItems),
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		];
		server = await loadFixtureState('desktop-test-user-attachment-in-collection-view', serverPort, page, handlers);

		// Open the Change Parent Item modal
		await page.getByRole('tab', { name: 'Attachments' }).click();
		const fullText = page.getByRole('listitem', { name: 'Full Text' });
		await fullText.getByRole('button', { name: 'Attachment Options' }).click();
		await page.getByRole('menuitem', { name: 'Change Parent Item' }).click();

		const modal = page.getByRole('dialog', { name: 'Change Parent Item' });
		await expect(modal).toBeVisible();

		// Wait for items to load and click the first row to select it and
		// give the items table focus
		const firstRow = modal.locator('[role="row"][data-index="0"]');
		await expect(firstRow).toBeVisible();
		await firstRow.click();
		await expect(firstRow).toHaveAttribute('aria-selected', 'true');

		// Helper to get the selected row index
		const getSelectedIndex = () => page.evaluate(() => {
			const modal = document.querySelector('[role="dialog"][aria-label="Change Parent Item"]');
			const sel = modal?.querySelector('[role="row"][aria-selected="true"]');
			return sel ? parseInt(sel.dataset.index) : -1;
		});

		// First PageDown -- should move selection forward by one page
		await page.keyboard.press('PageDown');
		await page.waitForTimeout(300);
		const indexAfterFirst = await getSelectedIndex();
		expect(indexAfterFirst).toBeGreaterThan(0);

		// Second PageDown -- should advance further
		await page.keyboard.press('PageDown');
		await page.waitForTimeout(300);
		const indexAfterSecond = await getSelectedIndex();
		expect(indexAfterSecond).toBeGreaterThan(indexAfterFirst);

		// Third PageDown -- reaches the unfetched zone (> index 50). Once
		// items load, the pending selection should be resolved.
		await page.keyboard.press('PageDown');
		await page.waitForTimeout(1000);
		const indexAfterThird = await getSelectedIndex();
		expect(indexAfterThird).toBeGreaterThan(indexAfterSecond);

		// Focus should remain within the modal
		expect(await page.evaluate(() => {
			const modal = document.querySelector('[role="dialog"][aria-label="Change Parent Item"]');
			return modal?.contains(document.activeElement);
		})).toBe(true);
	});

	test('Shift+PageDown extends selection through unfetched items in Add Related modal', async ({ page, serverPort }) => {
		const allItems = generateTestItems(83, { keyPrefix: 'RLAT', titlePrefix: 'Related Item', collections: ['WTTJ2J56'] });
		const handlers = [
			makePaginatedHandler('/api/users/1/collections/WTTJ2J56/items/top', allItems),
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		];
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, handlers);

		// Open the Add Related modal
		await page.getByRole('tab', { name: 'Related' }).click();
		await page.getByRole('button', { name: 'Add Related Item' }).click();

		const modal = page.getByRole('dialog', { name: 'Add Related Items' });
		await expect(modal).toBeVisible();

		// Wait for items to load and click the first row
		const firstRow = modal.locator('[role="row"][data-index="0"]');
		await expect(firstRow).toBeVisible();
		await firstRow.click();
		await expect(firstRow).toHaveAttribute('aria-selected', 'true');

		// Helper: get all selected row indices visible in the DOM
		const getSelectedIndices = () => page.evaluate(() => {
			const modal = document.querySelector('[role="dialog"][aria-label="Add Related Items"]');
			return Array.from(modal?.querySelectorAll('[role="row"][aria-selected="true"]') ?? [])
				.map(r => parseInt(r.dataset.index))
				.sort((a, b) => a - b);
		});

		// Shift+PageDown extends the selection forward by one page each press.
		// Each page is ~19 rows (viewport height ~502px / 26px row height).
		// Press until cursorIndex exceeds the initial fetch boundary (50 items).
		let prevMax = 0;
		for (let press = 0; press < 4; press++) {
			await page.keyboard.press('Shift+PageDown');

			// Wait for the selection to advance beyond the previous extent.
			// When the target is unfetched, give extra time for the fetch +
			// pending selection resolution.
			await page.waitForFunction(
				(prev) => {
					const modal = document.querySelector('[role="dialog"][aria-label="Add Related Items"]');
					const rows = modal?.querySelectorAll('[role="row"][aria-selected="true"]');
					if (!rows?.length) return false;
					const indices = Array.from(rows).map(r => parseInt(r.dataset.index));
					return Math.max(...indices) > prev;
				},
				prevMax,
				{ timeout: 10000 }
			);

			const indices = await getSelectedIndices();
			prevMax = Math.max(...indices);
		}

		// After 4 Shift+PageDown presses the cursor should be past the initial
		// fetch boundary (index > 50), confirming unfetched items were loaded
		expect(prevMax).toBeGreaterThan(50);

		// The selected range is contiguous from 0 to prevMax. Verify that
		// every visible row within that range is selected and every row
		// beyond is not.
		const visibleSelected = await getSelectedIndices();
		for (let i = 1; i < visibleSelected.length; i++) {
			expect(visibleSelected[i]).toBe(visibleSelected[i - 1] + 1);
		}

		const { selectedIndices, unselectedIndices } = await page.evaluate(() => {
			const modal = document.querySelector('[role="dialog"][aria-label="Add Related Items"]');
			const rows = Array.from(modal?.querySelectorAll('[role="row"][data-index]') ?? []);
			const selected = [], unselected = [];
			for (const r of rows) {
				const idx = parseInt(r.dataset.index);
				if (isNaN(idx)) continue;
				(r.getAttribute('aria-selected') === 'true' ? selected : unselected).push(idx);
			}
			return { selectedIndices: selected.sort((a, b) => a - b), unselectedIndices: unselected.sort((a, b) => a - b) };
		});
		// All visible rows within the selection range (0..prevMax) must be selected
		expect(selectedIndices.every(i => i <= prevMax)).toBe(true);
		// All visible rows beyond the selection must not be selected
		expect(unselectedIndices.every(i => i > prevMax)).toBe(true);
		// There must be selected rows visible
		expect(selectedIndices.length).toBeGreaterThan(0);
	});

	test('Shift+Home extends selection from anchor to the first item in Add Related modal', async ({ page, serverPort }) => {
		const allItems = generateTestItems(83, { keyPrefix: 'RLAT', titlePrefix: 'Related Item', collections: ['WTTJ2J56'] });
		const handlers = [
			makePaginatedHandler('/api/users/1/collections/WTTJ2J56/items/top', allItems),
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		];
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, handlers);

		await page.getByRole('tab', { name: 'Related' }).click();
		await page.getByRole('button', { name: 'Add Related Item' }).click();

		const modal = page.getByRole('dialog', { name: 'Add Related Items' });
		await expect(modal).toBeVisible();

		const anchorRow = modal.locator('[role="row"][data-index="3"]');
		await expect(anchorRow).toBeVisible();
		await anchorRow.click();
		await expect(anchorRow).toHaveAttribute('aria-selected', 'true');

		await page.keyboard.press('Shift+Home');

		await expect(modal.locator('[role="row"][aria-selected="true"]')).toHaveCount(4);
		for (let i = 0; i <= 3; i++) {
			await expect(modal.locator(`[role="row"][data-index="${i}"]`)).toHaveAttribute('aria-selected', 'true');
		}
	});

	test('Focus is trapped within Add Related modal', async ({ page, serverPort }) => {
		const handlers = [
			makeCustomHandler('/api/users/1/collections/WTTJ2J56/items/top', [], { totalResults: 0 }),
		];
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, handlers);

		// Navigate to the Related tab and open the Add Related modal
		await page.getByRole('tab', { name: 'Related' }).click();
		await page.getByRole('button', { name: 'Add Related Item' }).click();

		const modal = page.getByRole('dialog', { name: 'Add Related Items' });
		await expect(modal).toBeVisible();

		// Focus should be inside the modal
		expect(await page.evaluate(() => {
			const modal = document.querySelector('[role="dialog"][aria-label="Add Related Items"]');
			return modal?.contains(document.activeElement);
		})).toBe(true);

		// Tab multiple times -- focus should stay within the modal
		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Add Related Items"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}

		// Shift+Tab multiple times -- focus should stay within the modal
		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Shift+Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Add Related Items"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}

		// Tab from the header into the collection tree, then Shift+Tab back.
		// Shift+Tab should return focus to the search input, not the dropdown toggle.
		await modal.getByRole('searchbox').focus();
		await expect(modal.getByRole('searchbox')).toBeFocused();

		await page.keyboard.press('Tab');
		expect(await page.evaluate(() => {
			const nav = document.querySelector('[role="dialog"][aria-label="Add Related Items"] nav.collection-tree');
			return nav?.contains(document.activeElement);
		})).toBe(true);

		await page.keyboard.press('Shift+Tab');
		await expect(modal.getByRole('searchbox')).toBeFocused();

		// Arrow key navigation within the header
		await page.keyboard.press('ArrowLeft');
		await expect(modal.getByRole('button', { name: 'Search Mode' })).toBeFocused();

		await page.keyboard.press('ArrowLeft');
		await expect(modal.getByRole('button', { name: 'Close Dialog' })).toBeFocused();

		await page.keyboard.press('ArrowRight');
		await expect(modal.getByRole('button', { name: 'Search Mode' })).toBeFocused();

		await page.keyboard.press('ArrowRight');
		await expect(modal.getByRole('searchbox')).toBeFocused();

		await page.keyboard.press('ArrowRight');
		await expect(modal.getByRole('button', { name: 'Close Dialog' })).toBeFocused();
	});

	test('Focus is trapped within Bibliography modal', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		// Open the Bibliography modal
		await page.getByRole('button', { name: 'Create Bibliography' }).click();

		const modal = page.getByRole('dialog', { name: 'Bibliography' });
		await expect(modal).toBeVisible();
		await page.waitForFunction(() => document.querySelector('.bibliography-modal').classList.contains('ReactModal__Content--after-open'));

		// Focus should be on the "Copy to Clipboard" button
		await expect(modal.getByRole('button', { name: 'Copy to Clipboard' })).toBeFocused();

		// Tab multiple times -- focus should stay within the modal
		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Bibliography"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}

		// Shift+Tab multiple times -- focus should stay within the modal
		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Shift+Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Bibliography"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}
	});

	test('Focus is trapped within Copy Citation modal', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		// Open the Copy Citation modal
		await page.getByRole('button', { name: 'Create Citations' }).click();

		const modal = page.getByRole('dialog', { name: 'Copy Citation' });
		await expect(modal).toBeVisible();
		await page.waitForFunction(() => document.querySelector('.copy-citation-modal').classList.contains('ReactModal__Content--after-open'));

		// Focus should be on the copy button in the footer
		await expect(modal.getByRole('button', { name: 'Copy Citation' })).toBeFocused();

		// Tab multiple times -- focus should stay within the modal
		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Copy Citation"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}

		// Shift+Tab multiple times -- focus should stay within the modal
		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Shift+Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Copy Citation"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}
	});

	test('Focus is trapped within Settings modal', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		// Open the Settings modal
		await page.getByRole('button', { name: 'Open Settings' }).click();

		const modal = page.getByRole('dialog', { name: 'Settings' });
		await expect(modal).toBeVisible();
		await page.waitForFunction(() => document.querySelector('.modal-settings').classList.contains('ReactModal__Content--after-open'));

		// Focus should be on the first switch (Color Scheme). focusOnModalOpen defers focus via
		// requestAnimationFrame, toBeFocused retries until it lands.
		await expect(modal.getByRole('switch', { name: 'Color Scheme' })).toBeFocused();

		// Tab multiple times -- focus should stay within the modal
		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Settings"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}

		// Shift+Tab multiple times -- focus should stay within the modal
		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Shift+Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Settings"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}
	});

	test('Focus is trapped within Select Collection modal opened via keyboard', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		// Wait for the app to place initial focus on the search box, otherwise Tab may be
		// pressed before the app has mounted and land somewhere else entirely
		await expect(page.getByRole('searchbox', { name: 'Title, Creator, Year' })).toBeFocused();

		// Focus the collection tree and navigate to "AI" collection
		await tabToAIInCollectionTree(page);

		// ArrowRight to reach the "More" button
		await page.keyboard.press('ArrowRight');
		await expect(page.getByTitle('More').first()).toBeFocused();

		// Open the dropdown with Enter
		await page.keyboard.press('Enter');
		await expect(page.getByRole('menuitem', { name: 'Move Collection' })).toBeVisible();

		// Navigate to "Move Collection" and activate it
		await page.getByRole('menuitem', { name: 'Move Collection' }).focus();
		await page.keyboard.press('Enter');

		// The "Select Collection" modal should open
		const modal = page.getByRole('dialog', { name: 'Select Collection' });
		await expect(modal).toBeVisible();
		await page.waitForFunction(() => document.querySelector('.collection-select-modal').classList.contains('ReactModal__Content--after-open'));

		// Focus should be on the collection tree inside the modal.
		// Use waitForFunction because the modal's onAfterOpen uses setTimeout(0) to set focus,
		// which may not have fired yet on Firefox when opened via keyboard through a dropdown.
		await page.waitForFunction(() => {
			const modal = document.querySelector('[role="dialog"][aria-label="Select Collection"]');
			const tree = modal?.querySelector('[aria-label="Libraries and Collections"]');
			return tree === document.activeElement || tree?.contains(document.activeElement);
		});

		// Tab multiple times -- focus should stay within the modal
		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Select Collection"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}

		// Shift+Tab multiple times -- focus should stay within the modal
		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Shift+Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Select Collection"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}
	});

	test('Focus is trapped within Add To Collection modal', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		// Click an item to select it
		await page.getByRole('row', {
			name: 'Effects of diet restriction on life span and age-related changes in dogs'
		}).click();

		// Click the "Add To Collection" toolbar button
		await page.getByRole('button', { name: 'Add To Collection' }).click();

		const modal = page.getByRole('dialog', { name: 'Select Collection' });
		await expect(modal).toBeVisible();
		await page.waitForFunction(() => document.querySelector('.collection-select-modal').classList.contains('ReactModal__Content--after-open'));

		// Focus should be on the collection tree inside the modal.
		// Use waitForFunction because focusOnModalOpen defers focus via requestAnimationFrame,
		// which may not have fired yet when the --after-open class is already present.
		await page.waitForFunction(() => {
			const modal = document.querySelector('[role="dialog"][aria-label="Select Collection"]');
			const tree = modal?.querySelector('[aria-label="Libraries and Collections"]');
			return tree === document.activeElement || tree?.contains(document.activeElement);
		});

		// Tab multiple times -- focus should stay within the modal
		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Select Collection"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}

		// Shift+Tab multiple times -- focus should stay within the modal
		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Shift+Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Select Collection"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}
	});

	test('Focus is placed on input when Add By Identifier dialog opens', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		// Click the "Add By Identifier" toolbar button
		await page.getByRole('button', { name: 'Add By Identifier' }).click();

		// The dialog should be visible
		const dialog = page.getByRole('dialog', { name: 'Add By Identifier' });
		await expect(dialog).toBeVisible();

		// Focus should be on the input which has an accessible label via a <label> element
		await expect(dialog.getByRole('textbox', { name: /Enter a URL/ })).toBeFocused();
	});

	test.describe('Style Installer', () => {
		const stylesData = [{ name: 'style-one', title: 'First Test Style' }];
		const serverError = { status: 500, contentType: 'application/json', body: '{}' };
		const notFound = { status: 404, contentType: 'text/html', body: '<html>Not Found</html>' };

		// `getFailure` is called with the number of the request, starting from 1
		const routeStyles = async (page, getFailure) => {
			const requests = { count: 0 };
			await page.route('**/_styles', route =>
				route.fulfill(getFailure(++requests.count) ?? { contentType: 'application/json', body: JSON.stringify(stylesData) })
			);
			return requests;
		};

		const openInstaller = async page => {
			const bibModal = page.getByRole('dialog', { name: 'Bibliography' });
			await bibModal.getByRole('combobox', { name: 'Citation Style' }).click();
			await page.getByRole('option', { name: /other styles available/ }).click();
		};

		test('Opens if fetching the list of styles succeeds on a retry', async ({ page, serverPort }) => {
			// first attempt consists of two requests, the second one accepts a cached response
			const requests = await routeStyles(page, count => count <= 2 ? serverError : null);
			server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

			await page.getByRole('button', { name: 'Create Bibliography' }).click();
			await openInstaller(page);

			await expect(page.getByRole('dialog', { name: 'Citation Style Installer' })).toBeVisible();
			await expect(page.locator('.messages .message')).toHaveCount(0);
			expect(requests.count).toBe(3);
		});

		test('Returns to the previous dialog if the list of styles cannot be fetched', async ({ page, serverPort }) => {
			let isFailing = true;
			const requests = await routeStyles(page, () => isFailing ? notFound : null);
			await page.clock.install();
			server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);
			const bibModal = page.getByRole('dialog', { name: 'Bibliography' });
			const installer = page.getByRole('dialog', { name: 'Citation Style Installer' });

			await page.getByRole('button', { name: 'Create Bibliography' }).click();
			await openInstaller(page);
			await expect(page.locator('.modal-backdrop.loading')).toBeVisible();
			await expect(page.locator('.messages .message')).toHaveCount(0);

			// retries wait 1, 2 and 5 seconds
			await passTime(page, 8);
			// time passed faster than requests were answered, so some of the last delay might be left
			await page.clock.resume();
			await expect(page.locator('.messages .message'))
				.toHaveText(/^Error\s*List of citation styles could not be downloaded\.$/, { timeout: 10000 });
			await expect(bibModal).toBeVisible();
			await expect(installer).toBeHidden();
			await expect(page.locator('.modal-backdrop.loading')).toHaveCount(0);
			expect(requests.count).toBe(5);

			await passTime(page, 60);
			await page.clock.resume();
			expect(requests.count).toBe(5);

			// opening the installer again starts a fresh attempt
			isFailing = false;
			await openInstaller(page);
			await expect(installer).toBeVisible();
			expect(requests.count).toBe(6);
		});
	});

	test('Focus is placed on search input in Style Installer modal and focus is trapped', async ({ page, serverPort }) => {
		const stylesData = [
			{ name: 'style-one', title: 'First Test Style' },
			{ name: 'style-two', title: 'Second Test Style' },
			{ name: 'style-three', title: 'Third Test Style' },
		];
		const handlers = [
			makeCustomHandler('/_styles', stylesData),
		];
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, handlers);

		// Open the Bibliography modal
		await page.getByRole('button', { name: 'Create Bibliography' }).click();
		const bibModal = page.getByRole('dialog', { name: 'Bibliography' });
		await expect(bibModal).toBeVisible();
		await page.waitForFunction(() => document.querySelector('.bibliography-modal').classList.contains('ReactModal__Content--after-open'));

		// Click on the Citation Style select to open the dropdown
		const styleCombobox = bibModal.getByRole('combobox', { name: 'Citation Style' });
		await styleCombobox.click();

		// Select the "N+ other styles available" option
		await page.getByRole('option', { name: /other styles available/ }).click();

		// Wait for the Style Installer modal to appear (styles data loads from mock endpoint)
		const styleModal = page.getByRole('dialog', { name: 'Citation Style Installer' });
		await expect(styleModal).toBeVisible();

		// Focus should be on the search input
		const searchInput = styleModal.getByRole('textbox', { name: 'Search Citation Styles' });
		await expect(searchInput).toBeFocused();

		// Search for fixture styles and verify they appear in the list
		await searchInput.fill('Test Style');
		await expect(styleModal.getByText('First Test Style')).toBeVisible();
		await expect(styleModal.getByText('Second Test Style')).toBeVisible();
		await expect(styleModal.getByText('Third Test Style')).toBeVisible();

		// Clear search to return to default list before testing focus trap.
		await searchInput.fill('');
		await expect(styleModal.getByText('APA Style 7th edition')).toBeVisible();

		// Focus is trapped within the modal
		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Citation Style Installer"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}

		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Shift+Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Citation Style Installer"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}
	});

	test('Focus is placed in Metadata Retrieval modal and focus is trapped', async ({ page, serverPort }) => {
		const handlers = [
			makeTextHandler('/api/users/1/items/UMPPCXU4/file/view/url', 'http://localhost/attention.pdf'),
			makeCustomHandler('/api/users/1/collections/CSB4KZUU/items/top/tags', [], { totalResults: 0 }),
		];
		server = await loadFixtureState('desktop-test-user-top-level-attachment-view', serverPort, page, handlers);

		// Click the "Retrieve Metadata" toolbar button
		await page.getByRole('button', { name: 'Retrieve Metadata' }).click();

		// The Metadata Retrieval modal should open
		const modal = page.getByRole('dialog', { name: 'Metadata Retrieval' });
		await expect(modal).toBeVisible();

		// The attachment should appear in the list and be focused
		const firstRow = modal.getByRole('row', { name: 'attention-is-all-you-need.pdf' });
		await expect(firstRow).toBeVisible();
		await expect(firstRow).toBeFocused();

		// Focus is trapped within the modal
		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Metadata Retrieval"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}

		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Shift+Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Metadata Retrieval"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}
	});

	test('Focus is placed on input in Create Parent Item dialog and focus is trapped', async ({ page, serverPort }) => {
		const handlers = [
			makeTextHandler('/api/users/1/items/UMPPCXU4/file/view/url', 'http://localhost/attention.pdf'),
			makeCustomHandler('/api/users/1/collections/CSB4KZUU/items/top/tags', [], { totalResults: 0 }),
		];
		server = await loadFixtureState('desktop-test-user-top-level-attachment-view', serverPort, page, handlers);

		// Open the "More" dropdown in the toolbar and click "Create Parent Item"
		await page.getByRole('button', { name: 'More' }).click();
		await page.getByRole('menuitem', { name: 'Create Parent Item' }).click();

		// The Create Parent Item dialog should open
		const modal = page.getByRole('dialog', { name: 'Create Parent Item' });
		await expect(modal).toBeVisible();
		await page.waitForFunction(() => document.querySelector('.create-parent-item-modal').classList.contains('ReactModal__Content--after-open'));

		// Focus should be on the input
		await expect(modal.getByRole('textbox', { name: /Enter a DOI/ })).toBeFocused();

		// Tab multiple times -- focus should stay within the modal
		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Create Parent Item"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}

		// Shift+Tab multiple times -- focus should stay within the modal
		for (let i = 0; i < 5; i++) {
			await page.keyboard.press('Shift+Tab');
			expect(await page.evaluate(() => {
				const modal = document.querySelector('[role="dialog"][aria-label="Create Parent Item"]');
				return modal?.contains(document.activeElement);
			})).toBe(true);
		}
	});

	test('Identifier picker shows results and focuses Add button after search', async ({ page, serverPort }) => {
		const handlers = [
			makeCustomHandler('/_translate/web', identifierSearchResults),
		];
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, handlers);

		// Click the "Add By Identifier" toolbar button
		await page.getByRole('button', { name: 'Add By Identifier' }).click();
		const dialog = page.getByRole('dialog', { name: 'Add By Identifier' });
		await expect(dialog).toBeVisible();
		const identifierInput = dialog.getByRole('textbox', { name: /Enter a URL/ });
		await expect(identifierInput).toBeFocused();

		// Type a URL and submit
		await identifierInput.fill('https://example.com/database.bib');
		await page.keyboard.press('Enter');

		// The identifier picker modal should open with results
		const modal = page.locator('.identifier-picker-modal');
		await expect(modal).toBeVisible();
		await page.waitForFunction(() =>
			document.querySelector('.identifier-picker-modal')?.classList.contains('ReactModal__Content--after-open')
		);

		// Verify the results list contains all 3 items
		await expect(modal.getByText('Obstruction classes and local Euler characteristics')).toBeVisible();
		await expect(modal.getByText('Stratified Morse theory and applications')).toBeVisible();
		await expect(modal.getByText('Characteristic cycles and index theorems')).toBeVisible();

		// Focus should be on the "Add 3 Items" button (all items auto-selected for MULTIPLE result)
		await expect(modal.getByRole('button', { name: 'Add 3 Items' })).toBeFocused();
	});

	test('Focus returns to toggle button after closing Move Collection modal', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		// Wait for the app to place initial focus on the search box, otherwise Tab may be
		// pressed before the app has mounted and land somewhere else entirely
		await expect(page.getByRole('searchbox', { name: 'Title, Creator, Year' })).toBeFocused();

		// Navigate to "AI" collection
		await tabToAIInCollectionTree(page);

		// Press ArrowRight to reach the "More" button, open the dropdown
		await page.keyboard.press('ArrowRight');
		await expect(page.getByTitle('More').first()).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(page.getByRole('menuitem', { name: 'Move Collection' })).toBeVisible();

		// Activate "Move Collection"
		await page.getByRole('menuitem', { name: 'Move Collection' }).focus();
		await page.keyboard.press('Enter');

		// The modal should open
		const modal = page.getByRole('dialog', { name: 'Select Collection' });
		await expect(modal).toBeVisible();

		// Close the modal with Escape
		await page.keyboard.press('Escape');
		await expect(modal).not.toBeVisible();

		// Toggle button should be focused
		await expect(page.getByRole('treeitem', { name: 'AI' }).getByTitle('More')).toBeFocused();
	});

	test('Focus returns to toggle button after closing Bibliography modal', async ({ page, serverPort }) => {
		const handlers = [
			makeTextHandler('/api/users/1/collections/I6WUED2Y/items/top', ''),
		];
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, handlers);

		// Wait for the app to place initial focus on the search box, otherwise Tab may be
		// pressed before the app has mounted and land somewhere else entirely
		await expect(page.getByRole('searchbox', { name: 'Title, Creator, Year' })).toBeFocused();

		// Navigate to "AI" collection
		await tabToAIInCollectionTree(page);

		// Press ArrowRight to reach the "More" button, open the dropdown
		await page.keyboard.press('ArrowRight');
		await expect(page.getByTitle('More').first()).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(page.getByRole('menuitem', { name: 'Create Bibliography' })).toBeVisible();

		// Activate "Create Bibliography"
		await page.getByRole('menuitem', { name: 'Create Bibliography' }).focus();
		await page.keyboard.press('Enter');

		// The Bibliography modal should open
		const modal = page.getByRole('dialog', { name: 'Bibliography' });
		await expect(modal).toBeVisible();
		await page.waitForFunction(() => document.querySelector('.bibliography-modal').classList.contains('ReactModal__Content--after-open'));

		// Close the modal with Escape
		await page.keyboard.press('Escape');
		await expect(modal).not.toBeVisible();

		// Toggle button should be focused
		await expect(page.getByRole('treeitem', { name: 'AI' }).getByTitle('More')).toBeFocused();
	});

	test('Scrolling tag list closes open dot menu dropdown', async ({ page, serverPort }) => {
		const handlers = [
			makeCustomHandler('/api/users/1/tags', testUserManageTags, { totalResults: testUserManageTags.length }),
		];
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, handlers);

		// Open tag manager modal
		await page.getByRole('button', { name: 'Tag Selector Options' }).click();
		await page.getByRole('menuitem', { name: 'Manage Tags' }).click();

		const modal = page.getByRole('dialog', { name: 'Manage Tags' });
		await expect(modal).toBeVisible();

		const tagList = modal.getByRole('list', { name: 'Tags' });
		const tagItem = tagList.getByRole('listitem', { name: 'to read' });
		await expect(tagItem).toBeVisible();

		// Open the dot menu for a tag
		await tagItem.getByRole('button', { name: 'More' }).click();
		const assignColor = page.getByRole('menuitem', { name: 'Assign Color' });
		await expect(assignColor).toBeVisible();

		// Scroll the tag list -- the capture-phase listener on .scroll-container should close the dropdown
		await page.evaluate(() => {
			document.querySelector('.manage-tags .tag-selector-list').dispatchEvent(new Event('scroll'));
		});

		await expect(assignColor).not.toBeVisible();
	});

	test('PageDown/PageUp/Home/End navigate through many tags in Manage Tags modal', async ({ page, serverPort }) => {
		const allTags = generateTestTags(200);
		const handlers = [
			makePaginatedHandler('/api/users/1/tags', allTags),
		];
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, handlers);

		// Open tag manager modal
		await page.getByRole('button', { name: 'Tag Selector Options' }).click();
		await page.getByRole('menuitem', { name: 'Manage Tags' }).click();

		const modal = page.getByRole('dialog', { name: 'Manage Tags' });
		await expect(modal).toBeVisible();

		// Wait for tags to load in the list
		const tagList = modal.getByRole('list', { name: 'Tags' });
		await expect(tagList.locator('li.tag').first()).toBeVisible();

		// Tab into the tag list so the first tag gets focus
		await modal.getByRole('searchbox', { name: 'Filter Tags' }).focus();
		await page.keyboard.press('Tab');
		expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('LI');

		// Press End -- should scroll to and focus the last tag (index 199)
		await page.keyboard.press('End');
		await page.waitForFunction(
			() => document.activeElement?.dataset?.index === '199',
			{ timeout: 10000 }
		);
		expect(await page.evaluate(() => document.activeElement?.dataset?.index)).toBe('199');

		// Press Home -- should scroll back to and focus the first tag (index 0)
		await page.keyboard.press('Home');
		await page.waitForFunction(
			() => document.activeElement?.dataset?.index === '0',
			{ timeout: 10000 }
		);
		expect(await page.evaluate(() => document.activeElement?.dataset?.index)).toBe('0');

		// Press PageDown -- should jump forward by approximately one viewport page
		await page.keyboard.press('PageDown');
		await page.waitForFunction(
			() => {
				const idx = parseInt(document.activeElement?.dataset?.index);
				return !isNaN(idx) && idx > 0;
			},
			{ timeout: 5000 }
		);
		const indexAfterPageDown = await page.evaluate(() => parseInt(document.activeElement?.dataset?.index));
		expect(indexAfterPageDown).toBeGreaterThan(0);

		// Press PageUp -- should jump back toward the beginning
		await page.keyboard.press('PageUp');
		await page.waitForFunction(
			(prev) => {
				const idx = parseInt(document.activeElement?.dataset?.index);
				return !isNaN(idx) && idx < prev;
			},
			indexAfterPageDown,
			{ timeout: 5000 }
		);
		const indexAfterPageUp = await page.evaluate(() => parseInt(document.activeElement?.dataset?.index));
		expect(indexAfterPageUp).toBeLessThan(indexAfterPageDown);

		// Focus should remain within the modal throughout
		expect(await page.evaluate(() => {
			const modal = document.querySelector('[role="dialog"][aria-label="Manage Tags"]');
			return modal?.contains(document.activeElement);
		})).toBe(true);
	});

	test('Focus returns to toggle button after closing Manage Tags modal', async ({ page, serverPort }) => {
		const handlers = [
			makeCustomHandler('/api/users/1/tags', testUserManageTags, { totalResults: testUserManageTags.length }),
		];
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, handlers);

		// Open the tag selector options dropdown
		await page.getByRole('button', { name: 'Tag Selector Options' }).click();
		await expect(page.getByRole('menuitem', { name: 'Manage Tags' })).toBeVisible();

		// Click "Manage Tags" to open the modal
		await page.getByRole('menuitem', { name: 'Manage Tags' }).click();
		const modal = page.getByRole('dialog', { name: 'Manage Tags' });
		await expect(modal).toBeVisible();

		// Close the modal with Escape
		await page.keyboard.press('Escape');
		await expect(modal).not.toBeVisible();

		// Toggle button should be focused
		await expect(page.getByRole('button', { name: 'Tag Selector Options' })).toBeFocused();
	});

	test('Focus returns to toggle button after closing Change Parent Item modal (notes)', async ({ page, serverPort }) => {
		const handlers = [
			makeCustomHandler('/api/users/1/collections/CSB4KZUU/items/top', [], { totalResults: 0 }),
		];
		server = await loadFixtureState('desktop-test-user-note-view', serverPort, page, handlers);

		// Navigate to the Notes tab and open the dropdown for the note
		await page.getByRole('tab', { name: 'Notes' }).click();
		const noteItem = page.locator('.note').first();
		await expect(noteItem).toBeVisible();

		// Open the note's dropdown
		await noteItem.getByRole('button', { name: 'Note Options' }).click();
		await expect(page.getByRole('menuitem', { name: 'Change Parent Item' })).toBeVisible();

		// Click "Change Parent Item"
		await page.getByRole('menuitem', { name: 'Change Parent Item' }).click();
		const modal = page.getByRole('dialog', { name: 'Change Parent Item' });
		await expect(modal).toBeVisible();

		// Close the modal with Escape
		await page.keyboard.press('Escape');
		await expect(modal).not.toBeVisible();

		// Toggle button should be focused
		await expect(noteItem.getByRole('button', { name: 'Note Options' })).toBeFocused();
	});
});

test.describe('Desktop Modal Clipboard', () => {
	let server;

	test.afterEach(async () => {
		await closeServer(server);
	});

	// Replaces `navigator.clipboard.write` with a stub that captures ClipboardItems instead of
	// writing to the real clipboard. Assertions read the captured item directly, so the test
	// needs no clipboard permissions (grantable only on Chromium), no document focus, and leaves
	// the host clipboard untouched
	const captureClipboardWrites = async page => {
		await page.addInitScript(() => {
			window.clipboardItemsWritten = [];
			navigator.clipboard.write = async items => { window.clipboardItemsWritten.push(...items); };
		});
	};

	const readCapturedClipboardItem = async page => {
		await page.waitForFunction(() => window.clipboardItemsWritten.length > 0);
		return await page.evaluate(async () => {
			const item = window.clipboardItemsWritten[0];
			return {
				types: [...item.types],
				plain: await (await item.getType('text/plain')).text(),
				html: await (await item.getType('text/html')).text(),
			};
		});
	};

	test('Copy to Clipboard in Bibliography modal includes the text/html flavor', async ({ page, serverPort }) => {
		await captureClipboardWrites(page);
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		// Open the Bibliography modal and wait for the bibliography to render
		await page.getByRole('button', { name: 'Create Bibliography' }).click();
		const modal = page.getByRole('dialog', { name: 'Bibliography' });
		await expect(modal).toBeVisible();
		await expect(modal.locator('.bibliography .csl-entry')).toContainText('Kealy');

		await modal.getByRole('button', { name: 'Copy to Clipboard' }).click();

		const { types, plain, html } = await readCapturedClipboardItem(page);
		expect(types).toContain('text/plain');
		expect(types).toContain('text/html');
		expect(html).toContain('csl-entry');
		expect(html).toContain('Kealy');
		expect(plain).toContain('Kealy');
		expect(plain).not.toContain('<');
	});

	test('Copy Citation in Copy Citation modal includes the text/html flavor', async ({ page, serverPort }) => {
		await captureClipboardWrites(page);
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);

		// Open the Copy Citation modal and wait for the citation preview to render
		await page.getByRole('button', { name: 'Create Citations' }).click();
		const modal = page.getByRole('dialog', { name: 'Copy Citation' });
		await expect(modal).toBeVisible();
		await expect(modal.locator('.copy-citation-container .preview')).toContainText('Kealy');

		await modal.getByRole('button', { name: 'Copy Citation' }).click();

		const { types, plain, html } = await readCapturedClipboardItem(page);
		expect(types).toContain('text/plain');
		expect(types).toContain('text/html');
		expect(html).toContain('Kealy');
		expect(plain).toContain('Kealy');
	});
});

test.describe('Desktop Modals -- waiting for writes', () => {
	let server;

	test.afterEach(async () => {
		await closeServer(server);
	});

	const openAddToCollectionAndPickMusic = async page => {
		await page.getByRole('button', { name: 'Add To Collection' }).click();
		const modal = page.getByRole('dialog', { name: 'Select Collection' });
		await expect(modal).toBeVisible();
		await modal.getByRole('treeitem', { name: 'My Library' }).getByTitle('Expand').click();
		await modal.getByRole('treeitem', { name: 'Music' }).click();
		return modal;
	};

	const openMoveCollectionForAI = async page => {
		const aiNode = page.getByRole('treeitem', { name: 'AI' });
		await aiNode.hover();
		await aiNode.getByTitle('More').click();
		await page.getByRole('menuitem', { name: 'Move Collection' }).click();
		const modal = page.getByRole('dialog', { name: 'Select Collection' });
		await expect(modal).toBeVisible();
		await modal.getByRole('treeitem', { name: 'My Library' }).getByTitle('Expand').click();
		await modal.getByRole('treeitem', { name: 'Music' }).click();
		return modal;
	};

	test('Add To Collection modal stays busy until the items are added', async ({ page, serverPort }) => {
		const gate = makeGate();
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, [
			makeWriteHandler('/api/users/1/items', 'POST', testUserAddItemToCollection, { gate }),
		]);

		const modal = await openAddToCollectionAndPickMusic(page);
		const writeRequest = page.waitForRequest(req => req.method() === 'POST' && new URL(req.url()).pathname === '/api/users/1/items');
		await modal.getByRole('button', { name: 'Add' }).click();
		await writeRequest;

		await expect(page.locator('.modal-backdrop.loading')).toBeVisible();
		gate.release();
		await expect(page.locator('.modal-backdrop')).toHaveCount(0);
		await expect(modal).toHaveCount(0);
	});

	test('Add To Collection modal stays open when adding fails', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, [
			makeWriteHandler('/api/users/1/items', 'POST', testUserAddItemToCollection, { failures: 1 }),
		]);

		const modal = await openAddToCollectionAndPickMusic(page);
		await modal.getByRole('button', { name: 'Add' }).click();

		await expect(page.getByText('Received error from Zotero server: Test failure.')).toBeVisible();
		await expect(modal).toBeVisible();
		await expect(page.locator('.modal-backdrop.loading')).toHaveCount(0);

		// The picked collection is kept, so adding can be retried right away
		await modal.getByRole('button', { name: 'Add' }).click();
		await expect(modal).toHaveCount(0);
	});

	test('Move Collection modal stays open when moving fails', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, [
			makeWriteHandler('/api/users/1/collections/I6WUED2Y', 'PATCH', null, { failures: 1 }),
		]);

		const modal = await openMoveCollectionForAI(page);
		await modal.getByRole('button', { name: 'Move' }).click();

		await expect(page.getByText('Received error from Zotero server: Test failure.')).toBeVisible();
		await expect(modal).toBeVisible();
		await expect(page.locator('.modal-backdrop.loading')).toHaveCount(0);

		await modal.getByRole('button', { name: 'Move' }).click();
		await expect(modal).toHaveCount(0);
	});

	// Fails the first item write and answers the later ones as successful
	const failFirstItemWrite = async page => {
		let writeCount = 0;
		await page.route(url => url.pathname === '/api/users/1/items', async route => {
			if(route.request().method() !== 'POST') {
				return route.fallback();
			}
			if(writeCount++ === 0) {
				return route.fulfill({ status: 400, contentType: 'text/plain', body: 'Test failure' });
			}
			const patches = route.request().postDataJSON();
			return route.fulfill({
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
	};

	test('Change Parent Item modal stays open when changing the parent fails', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-attachment-in-collection-view', serverPort, page, [
			makeTextHandler('/api/users/1/items/37V7V4NT/file/view/url', 'https://files.zotero.net/abcdefgh/18726.html'),
			makeTextHandler('/api/users/1/items/K24TUDDL/file/view/url', 'https://files.zotero.net/abcdefgh/Silver%20-%202005%20-%20Cooperative%20pathfinding.pdf'),
			makeCustomHandler('/api/users/1/collections/CSB4KZUU/items/top', itemsInCollectionAlgorithms),
		]);
		await failFirstItemWrite(page);

		await page.getByRole('tab', { name: 'Attachments' }).click();
		await page.getByRole('listitem', { name: 'Full Text' }).getByRole('button', { name: 'Attachment Options' }).click();
		await page.getByRole('menuitem', { name: 'Change Parent Item' }).click();
		const modal = page.getByRole('dialog', { name: 'Change Parent Item' });
		await modal.getByRole('button', { name: 'Convert to Standalone Attachment' }).click();

		await expect(page.getByText('Received error from Zotero server: Test failure.')).toBeVisible();
		await expect(modal).toBeVisible();
		await expect(page.locator('.modal-backdrop.loading')).toHaveCount(0);

		await modal.getByRole('button', { name: 'Convert to Standalone Attachment' }).click();
		await expect(modal).toHaveCount(0);
	});

	test('Add Related modal stays open when adding fails', async ({ page, serverPort }) => {
		const relatedItems = generateTestItems(1, { keyPrefix: 'RLAT', titlePrefix: 'Related Item', collections: ['WTTJ2J56'] });
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, [
			makeCustomHandler('/api/users/1/collections/WTTJ2J56/items/top', relatedItems, { totalResults: 1 }),
		]);
		await failFirstItemWrite(page);

		await page.getByRole('tab', { name: 'Related' }).click();
		await page.getByRole('button', { name: 'Add Related Item' }).click();
		const modal = page.getByRole('dialog', { name: 'Add Related Items' });
		await modal.getByRole('row', { name: /Related Item/ }).click();
		await modal.getByRole('button', { name: 'Add', exact: true }).click();

		await expect(page.getByText('Received error from Zotero server: Test failure.')).toBeVisible();
		await expect(modal).toBeVisible();
		await expect(page.locator('.modal-backdrop.loading')).toHaveCount(0);

		// The picked item is kept, so adding can be retried right away
		await modal.getByRole('button', { name: 'Add', exact: true }).click();
		await expect(modal).toHaveCount(0);
	});

	// Goldens is in Dogs, near the end of My Library, so a short dialog has to scroll to show it.
	// Dogs is aria-disabled when adding (the item is already in it), so Playwright won't click its twisty.
	const pickGoldens = async modal => {
		await modal.getByRole('treeitem', { name: 'My Library' }).getByTitle('Expand').click();
		await modal.getByRole('treeitem', { name: 'Dogs' }).press('ArrowRight');
		await modal.getByRole('treeitem', { name: 'Goldens' }).click();
	};

	const failedWriteCases = [
		['adding', 'Add', '/api/users/1/items', 'POST', async page => {
			await page.getByRole('button', { name: 'Add To Collection' }).click();
		}],
		['moving', 'Move', '/api/users/1/collections/I6WUED2Y', 'PATCH', async page => {
			const aiNode = page.getByRole('treeitem', { name: 'AI' });
			await aiNode.hover();
			await aiNode.getByTitle('More').click();
			await page.getByRole('menuitem', { name: 'Move Collection' }).click();
		}],
	];

	for (const [verb, buttonName, path, method, openModal] of failedWriteCases) {
		test(`Picked collection is shown and focused again when ${verb} fails`, async ({ page, serverPort }) => {
			server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, [
				makeWriteHandler(path, method, null, { failures: 1 }),
			]);
			await page.setViewportSize({ width: 1300, height: 300 });

			await openModal(page);
			const modal = page.getByRole('dialog', { name: 'Select Collection' });
			await expect(modal).toBeVisible();
			await pickGoldens(modal);
			await modal.getByRole('button', { name: buttonName }).click();

			await expect(page.getByText('Received error from Zotero server: Test failure.')).toBeVisible();
			const goldens = modal.getByRole('treeitem', { name: 'Goldens' });
			await expect(goldens).toBeInViewport({ ratio: 1 });
			await expect(goldens).toBeFocused();
		});
	}
});

test.describe('Desktop Modals -- unfetched selected items', () => {
	let server;

	test.afterEach(async () => {
		await closeServer(server);
	});

	// MCJ8XUBI is in "Algorithms". With more than one key in the URL the library does not fetch the
	// selected items, so the second one stays unfetched.
	const [unfetchedItem] = generateTestItems(1, { keyPrefix: 'UNFCH', titlePrefix: 'Unfetched Item', startIndex: 70, collections: ['CSB4KZUU'] });

	// Answers the request for the unfetched selected item with `respond`
	const makeSelectedItemsHandler = respond => (req, resp) => {
		const url = new URL(req.url, 'http://localhost');
		if (req.method !== 'GET' || url.pathname !== '/api/users/1/items' || !url.searchParams.has('itemKey')) {
			return false;
		}
		respond(resp);
		return true;
	};

	const respondWithItems = items => resp => {
		resp.setHeader('Content-Type', 'application/json');
		resp.setHeader('Total-Results', String(items.length));
		resp.end(JSON.stringify(items));
	};

	const loadWithUnfetchedSelectedItem = async (page, serverPort, selectedItemsHandler) => {
		server = await getServer('desktop-test-user-library-view', serverPort, [
			selectedItemsHandler,
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		]);
		await page.goto(`http://localhost:${serverPort}/testuser/items/MCJ8XUBI,${unfetchedItem.key}`);
		await waitForLoad(page);
		await expect(page.getByText('2 items selected')).toBeVisible();
	};

	test('Add To Collection modal loads unfetched selected items', async ({ page, serverPort }) => {
		const gate = makeGate();
		await loadWithUnfetchedSelectedItem(page, serverPort, makeSelectedItemsHandler(
			resp => gate.ready.then(() => respondWithItems([unfetchedItem])(resp))
		));

		await page.getByRole('button', { name: 'Add To Collection' }).click();
		await expect(page.locator('.modal-backdrop.loading')).toBeVisible();
		await expect(page.getByRole('toolbar', { name: 'items toolbar' }).getByRole('status')).toContainText('Loading selected items');

		gate.release();
		const modal = page.getByRole('dialog', { name: 'Select Collection' });
		await expect(modal).toBeVisible();
		await modal.getByRole('treeitem', { name: 'My Library' }).getByTitle('Expand').click();
		// Both selected items are in "Algorithms", so it can't be picked
		await expect(modal.getByRole('treeitem', { name: 'Algorithms' })).toHaveAttribute('aria-disabled', 'true');
	});

	const unloadableCases = [
		['the request fails', resp => {
			resp.statusCode = 400;
			resp.end('Test failure');
		}],
		['the item no longer exists', respondWithItems([])],
	];

	for (const [name, respond] of unloadableCases) {
		test(`Add To Collection modal closes when an unfetched selected item can't be loaded because ${name}`, async ({ page, serverPort }) => {
			await loadWithUnfetchedSelectedItem(page, serverPort, makeSelectedItemsHandler(respond));

			await page.getByRole('button', { name: 'Add To Collection' }).click();
			await expect(page.getByText('Some of the selected items could not be loaded.')).toBeVisible();
			// The modal closes as the message appears, not once it unmounts
			expect(await page.locator('.modal-backdrop').count()).toBe(0);
			await expect(page.getByRole('dialog', { name: 'Select Collection' })).toHaveCount(0);
		});
	}
});

test.describe('Desktop Modal Close Button', () => {
	let server;

	test.afterEach(async () => {
		await closeServer(server);
	});

	// Export is left out: on desktop it closes itself as soon as it opens
	const dialogs = [
		{
			name: 'Manage Tags',
			handlers: [makeCustomHandler('/api/users/1/tags', testUserManageTags, { totalResults: testUserManageTags.length })],
			open: async page => {
				await page.getByRole('button', { name: 'Tag Selector Options' }).click();
				await page.getByRole('menuitem', { name: 'Manage Tags' }).click();
			},
		},
		{
			name: 'Select Collection',
			open: async page => {
				const aiTreeItem = page.getByRole('treeitem', { name: 'AI' });
				await aiTreeItem.hover();
				await aiTreeItem.getByTitle('More').click();
				await page.getByRole('menuitem', { name: 'Move Collection' }).click();
			},
		},
		{
			name: 'Copy Citation',
			open: page => page.getByRole('button', { name: 'Create Citations' }).click(),
		},
		{
			name: 'Bibliography',
			open: page => page.getByRole('button', { name: 'Create Bibliography' }).click(),
		},
		{
			name: 'Citation Style Installer',
			handlers: [makeCustomHandler('/_styles', [])],
			open: async page => {
				await page.getByRole('button', { name: 'Create Bibliography' }).click();
				await page.getByRole('dialog', { name: 'Bibliography' }).getByRole('combobox', { name: 'Citation Style' }).click();
				await page.getByRole('option', { name: /other styles available/ }).click();
			},
		},
	];

	for (const { name, handlers = [], open } of dialogs) {
		test(`${name} dialog closes with its "Close Dialog" button`, async ({ page, serverPort }) => {
			server = await loadFixtureState('desktop-test-user-item-view', serverPort, page, handlers);

			await open(page);
			const dialog = page.getByRole('dialog', { name });
			await expect(dialog).toBeVisible();

			await dialog.getByRole('button', { name: 'Close Dialog' }).click();
			await expect(dialog).toHaveCount(0);
		});
	}
});

test.describe('Desktop Collection Picker', () => {
	let server;

	test.afterEach(async () => {
		await closeServer(server);
	});

	test('Only the picked collection is selected in Add To Collection modal', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-item-view', serverPort, page);
		await page.getByRole('button', { name: 'Add To Collection' }).click();
		const modal = page.getByRole('dialog', { name: 'Select Collection' });
		await expect(modal).toBeVisible();
		const selected = modal.getByRole('treeitem', { selected: true });
		const highlighted = modal.locator('li.selected, li.picked');
		const myLibrary = modal.getByRole('treeitem', { name: 'My Library' });
		await expect(selected).toHaveCount(0);

		// the items are already in My Library, so it can't be picked and a click only opens it
		await myLibrary.click({ position: { x: 60, y: 10 } });
		await expect(myLibrary).toHaveAttribute('aria-expanded', 'true');
		await expect(selected).toHaveCount(0);
		await expect(highlighted).toHaveCount(0);

		await modal.getByRole('treeitem', { name: 'Music' }).click();
		await expect(selected).toHaveAccessibleName('Music');
		await expect(highlighted).toHaveCount(1);

		await myLibrary.click({ position: { x: 60, y: 10 } });
		await expect(myLibrary).toHaveAttribute('aria-expanded', 'true');
		await expect(selected).toHaveAccessibleName('Music');
		await expect(highlighted).toHaveCount(1);

		await modal.getByRole('treeitem', { name: 'AI' }).click();
		await expect(selected).toHaveAccessibleName('AI');
		await expect(highlighted).toHaveCount(1);

		// picking the picked collection again keeps it picked
		await modal.getByRole('treeitem', { name: 'AI' }).click();
		await expect(selected).toHaveAccessibleName('AI');
		await expect(modal.getByRole('button', { name: 'Add' })).toBeEnabled();
	});
});
