import { closeServer, getServer, loadFixtureState, makeCustomHandler } from '../utils/fixed-state-server.js';
import { test, expect } from '../utils/playwright-fixtures.js';
import { isSingleColumn, waitForLoad } from '../utils/common.js';

const DOGS_COLLECTION_KEY = 'WTTJ2J56';
const ITEM_KEY = '3JCLFUG4';

// Phones, tablets and large tablets each render the item touch header in a differently named navigation.
// Large tablets also show a separate "Items" navigation next to it.
const getItemNavigation = page => {
	if(isSingleColumn(test.info())) {
		return page.getByRole('navigation', { name: 'Main' });
	}
	if(page.viewportSize().width >= 1200) {
		return page.getByRole('navigation', { name: 'Item Details' });
	}
	return page.getByRole('navigation', { name: 'Items' });
};

const withDogsCollectionName = name => ({
	patchState: state => {
		state.libraries.u1.dataObjects[DOGS_COLLECTION_KEY].name = name;
		return state;
	}
});

// Turns the fixture's conference paper into an item type whose title field has a different name
const asItemType = (itemType, titleField) => ({
	patchState: state => {
		for (const objects of [state.libraries.u1.items, state.libraries.u1.dataObjects]) {
			const { title, ...item } = objects[ITEM_KEY];
			objects[ITEM_KEY] = { ...item, itemType, [titleField]: title };
		}
		return state;
	}
});

// A read-only group, as configured when viewing a public group. "Parent" has a subcollection, so the touch header
// shows it as the current node on every device.
const withPublicGroup = {
	patchState: state => {
		state.config.libraries.push({ key: 'g777', id: 777, name: 'Public Group', slug: 'public_group',
			isGroupLibrary: true, isReadOnly: true, isFileUploadAllowed: false, isExternal: true, isPublic: true });
		return state;
	}
};

const makePublicGroupCollection = (key, name, parentCollection = false, numCollections = 0) => ({
	key, version: 1, library: { type: 'group', id: 777, name: 'Public Group' },
	meta: { numCollections, numItems: 0 },
	data: { key, version: 1, name, parentCollection, relations: {} },
});

const publicGroupHandlers = [
	makeCustomHandler('/api/groups/777/collections', [
		makePublicGroupCollection('PARENT77', 'Parent', false, 1),
		makePublicGroupCollection('CHILD777', 'Child', 'PARENT77'),
	]),
	makeCustomHandler('/api/groups/777/settings/', { value: null, version: 1 }),
	makeCustomHandler('/api/groups/777/', [], { totalResults: 0 }),
	makeCustomHandler('/api/groups/5119976/settings/', { value: null, version: 1 }),
	makeCustomHandler('/api/groups/5119976/', [], { totalResults: 0 }),
];

// The touch header showing the collection tree: the only one on phones, the one above the sidebar on tablets
const getCollectionsHeader = page => page.locator('.touch-header').filter({
	has: page.getByRole('navigation', { name: 'Breadcrumb' }).or(page.getByRole('navigation', { name: 'Main' }))
});

test.describe('Mobile Interaction', () => {
	let server;

	test.afterEach(async () => {
		await closeServer(server);
	});

	test('Tapping "Libraries" in touch header navigates to root libraries view', async ({ page, serverPort }) => {
		server = await loadFixtureState('mobile-test-user-library-view', serverPort, page);

		// Target the collections touch-nav (on iPad there are two: "Breadcrumb" and "Items")
		const collectionsNav = page.getByRole('navigation', { name: 'Breadcrumb' }).or(
			page.getByRole('navigation', { name: 'Main' })
		);
		await expect(collectionsNav).toBeVisible();

		// Only the previous and the current title are exposed, the previous one as a button
		await expect(collectionsNav).toMatchAriaSnapshot(`
			- list:
			  - listitem:
			    - button "Libraries"
			  - listitem: My Library
		`);
		await expect(collectionsNav.locator('[aria-current="page"] .label')).toHaveText('My Library');

		const librariesButton = collectionsNav.getByRole('button', { name: 'Libraries' });
		await expect(librariesButton).toBeVisible();

		// Tap the "Libraries" back button
		await librariesButton.tap();

		// URL should now be the root path
		await expect(page).toHaveURL(/^http:\/\/localhost:\d+\/$/);

		// Both libraries should be visible as tappable tree items in the root view
		await expect(page.getByRole('treeitem', { name: 'My Library' })).toBeVisible();
		await expect(page.getByRole('treeitem', { name: 'Animals' })).toBeVisible();
	});

	test('Scrolling collection tree closes open dot menu dropdown', async ({ page, serverPort }) => {
		server = await loadFixtureState('mobile-test-user-library-view', serverPort, page);

		const aiTreeItem = page.getByRole('treeitem', { name: 'AI' });
		await expect(aiTreeItem).toBeVisible();
		const moreButton = aiTreeItem.getByTitle('More');
		await moreButton.tap({ force: true });

		const menuItem = page.getByRole('menuitem', { name: 'New Subcollection' });
		await expect(menuItem).toBeVisible();

		// Scroll the collection tree -- find and dispatch scroll on the nearest scrollable
		// ancestor of a collection node (mirrors the production code's scroll parent detection)
		await page.evaluate(() => {
			const node = document.querySelector('[data-collection-key]');
			let el = node.parentElement;
			while (el && el !== document.body) {
				const { overflow, overflowY } = getComputedStyle(el);
				if (['auto', 'scroll'].includes(overflow) || ['auto', 'scroll'].includes(overflowY)) {
					break;
				}
				el = el.parentElement;
			}
			if (el && el !== document.body) {
				el.dispatchEvent(new Event('scroll'));
			}
		});

		await expect(menuItem).not.toBeVisible();
	});

	test('Touch header "…" menu offers the group page alongside New Collection where the library is writable', async ({ page, serverPort }) => {
		server = await getServer('mobile-test-user-library-view', serverPort, publicGroupHandlers, withPublicGroup);

		for(const [path, items] of [
			['/testuser/library', ['New Collection']],
			['/groups/5119976/animals/library', ['New Collection', 'Group Details']],
			['/groups/777/public_group/library', ['Group Details']],
		]) {
			await page.goto(`http://localhost:${serverPort}${path}`);
			await waitForLoad(page);
			await getCollectionsHeader(page).locator('.dropdown-toggle').tap();
			await expect(page.getByRole('menu').getByRole('menuitem')).toHaveText(items);
		}

		await expect(page.getByRole('menuitem', { name: 'Group Details' })).toHaveAttribute('href', 'https://www.zotero.org/groups/777');
		await page.route('https://www.zotero.org/groups/777', route => route.fulfill({
			contentType: 'text/html', body: '<!doctype html><title>zotero.org</title>'
		}));
		await page.getByRole('menuitem', { name: 'Group Details' }).tap();
		await expect(page).toHaveURL('https://www.zotero.org/groups/777');
		expect(page.context().pages()).toHaveLength(1);
	});

	test('Touch header has no "…" menu in a collection of a read-only library', async ({ page, serverPort }) => {
		server = await getServer('mobile-test-user-library-view', serverPort, publicGroupHandlers, withPublicGroup);
		await page.goto(`http://localhost:${serverPort}/groups/777/public_group/collections/PARENT77/library`);
		await waitForLoad(page);

		const header = getCollectionsHeader(page);
		await expect(header.getByText('Parent', { exact: true })).toBeVisible();
		await expect(page.getByRole('treeitem', { name: 'Child' })).toBeVisible();
		await expect(header.locator('.dropdown-toggle')).toHaveCount(0);
	});

	test('Collection tree level slides out as the item list slides in', async ({ page, serverPort }) => {
		test.skip(!isSingleColumn(test.info()), 'Item list covers the collection tree only on phones');
		server = await loadFixtureState('mobile-test-user-library-view', serverPort, page);

		const level = page.locator('.collection-tree .level-1');
		const getLevelX = () => level.evaluate(element => element.getBoundingClientRect().x);
		await expect.poll(getLevelX).toBe(0);

		await page.getByRole('treeitem', { name: 'All Items' }).tap();
		await expect(page).toHaveURL(/\/item-list$/);
		await expect.poll(getLevelX).toBeCloseTo(-page.viewportSize().width / 4, 0);
	});

	test('Item details renders as sections without tab semantics', async ({ page, serverPort }) => {
		server = await loadFixtureState('mobile-test-user-item-details-view', serverPort, page);
		await expect(page.getByRole('heading', { name: 'Cooperative pathfinding' })).toBeVisible();

		// The header is hidden in sections mode, so hidden elements must be included for these queries to be meaningful
		const itemDetails = page.locator('.item-details');
		await expect(itemDetails.locator('.tabs .tab').first()).toBeAttached();
		await expect(itemDetails.getByRole('tablist', { includeHidden: true })).toHaveCount(0);
		await expect(itemDetails.getByRole('tab', { includeHidden: true })).toHaveCount(0);
		await expect(itemDetails.locator('.tabs .tab[aria-controls]')).toHaveCount(0);
		await expect(itemDetails.locator('.tab-pane').first()).toBeAttached();
		await expect(itemDetails.getByRole('tabpanel', { includeHidden: true })).toHaveCount(0);
		await expect(itemDetails.locator('.tab-pane[aria-labelledby]')).toHaveCount(0);
	});

	test('Touch header replaces a previous title that does not fit with "Back"', async ({ page, serverPort }) => {
		server = await loadFixtureState('mobile-test-user-item-list-view', serverPort, page, [],
			withDogsCollectionName('Domesticated Dogs and Their Wild Ancestors Across Continents and Centuries')
		);

		// On phones the long collection name is the previous title. On tablets it is the current title
		// in the collections navigation, leaving no room for the previous title.
		const nav = page.getByRole('navigation', { name: 'Breadcrumb' }).or(
			page.getByRole('navigation', { name: 'Main' })
		);
		const previous = nav.locator('.previous');
		await expect(previous).toHaveClass(/collapsed/);
		await expect(previous.locator('.back-label')).toHaveCSS('opacity', '1');
		await expect(previous.locator('.label')).toHaveCSS('opacity', '0');

		await previous.getByRole('button', { name: /^Back to / }).tap();
		await expect(page).not.toHaveURL(/\/item-list$/);
	});

	test('Touch header shifts the current title instead of truncating titles', async ({ page, serverPort }) => {
		test.skip(!isSingleColumn(test.info()), 'Collection name is the previous title only on phones');
		server = await loadFixtureState('mobile-test-user-item-list-view', serverPort, page, [],
			withDogsCollectionName('Dogs, Wolves and Coyotes')
		);

		const nav = page.getByRole('navigation', { name: 'Main' });
		const previousLabel = nav.locator('.previous .label');
		const currentLabel = nav.locator('.current .label');
		await expect(previousLabel).toHaveText('Dogs, Wolves and Coyotes');
		await expect(currentLabel).toHaveText('Items');
		await expect(nav.locator('.previous')).not.toHaveClass(/collapsed/);

		const isTruncated = label => label.evaluate(element => element.scrollWidth > element.clientWidth);
		expect(await isTruncated(previousLabel)).toBe(false);
		expect(await isTruncated(currentLabel)).toBe(false);

		// Centered, "Items" would overlap the previous title
		const navBox = await nav.boundingBox();
		const previousBox = await previousLabel.boundingBox();
		const currentBox = await currentLabel.boundingBox();
		expect(currentBox.x).toBeGreaterThan(previousBox.x + previousBox.width);
		expect(currentBox.x + currentBox.width / 2).toBeGreaterThan(navBox.x + navBox.width / 2);
	});

	for (const { type, fixture, key, label } of [
		{ type: 'note', fixture: 'mobile-test-user-item-with-notes-edit', key: 'WEH38V9X', label: 'Note' },
		{ type: 'attachment', fixture: 'mobile-test-user-item-details-view-edit', key: '37V7V4NT', label: 'Attachment' },
	]) {
		test(`Touch header shows "Back" when ${type} is opened in edit mode`, async ({ page, serverPort }) => {
			server = await loadFixtureState(fixture, serverPort, page);

			const nav = getItemNavigation(page);
			const doneButton = page.getByRole('button', { name: 'Done' });
			await expect(doneButton).toBeVisible();
			await expect(nav).not.toBeVisible();

			const row = page.locator(`.${type}[data-key="${key}"]`);
			await row.scrollIntoViewIfNeeded();
			await row.tap();
			await expect(page).toHaveURL(new RegExp(`/${type}/${key}/`));

			await expect(nav.locator('.previous .label')).toHaveText('Back');
			await expect(nav.locator('.current .label')).toHaveText(label);
			await expect(doneButton).toBeVisible();

			await nav.locator('.previous .title').tap();
			await expect(page).not.toHaveURL(new RegExp(`/${type}/`));
			await expect(doneButton).toBeVisible();
			await expect(nav).not.toBeVisible();
		});
	}

	test('Pressing Enter in a text field in edit mode saves the item once', async ({ page, serverPort }) => {
		const patches = [];
		const patchHandler = (req, resp) => {
			if (req.method !== 'PATCH' || !req.url.startsWith('/api/users/1/items/3JCLFUG4')) {
				return false;
			}
			patches.push(req.url);
			resp.statusCode = 204;
			resp.setHeader('Last-Modified-Version', `${410 + patches.length}`);
			resp.end();
			return true;
		};
		server = await loadFixtureState('mobile-test-user-item-details-view-edit', serverPort, page, patchHandler);

		const title = page.locator('[data-key="title"] textarea');
		await title.tap();
		await title.fill('Cooperative pathfinding revisited');
		const patchRequest = page.waitForRequest(req => req.method() === 'PATCH');
		await title.press('Enter');
		await patchRequest;

		// Every queued save keeps the field busy, so a duplicate save would be sent before it settles
		await expect(page.locator('[data-key="title"] .busy')).toHaveCount(0);
		expect(patches).toHaveLength(1);
		await expect(title).toHaveValue('Cooperative pathfinding revisited');
	});

	test('Attachment drilldown shows the attachment title', async ({ page, serverPort }) => {
		server = await loadFixtureState('mobile-test-user-item-details-view', serverPort, page);

		await page.getByRole('listitem', { name: 'Full Text' }).tap();
		await expect(page).toHaveURL(/\/attachment\/[A-Z0-9]{8}\/item-details$/);

		const titleField = page.locator('.touch-details-drilldown').getByRole('listitem', { name: 'Title', exact: true });
		await expect(titleField).toBeVisible();
		await expect(titleField).toContainText('Full Text');
	});

	test('Standalone attachment shows its title', async ({ page, serverPort }) => {
		server = await loadFixtureState('desktop-test-user-top-level-attachment-view', serverPort, page);
		// This fixture's device state is for a mouse user, and a large tablet in mouse mode shows the title row anyway
		await page.locator('.standalone-attachment').dispatchEvent('touchstart');
		await expect(page.locator('html')).toHaveClass(/\btouch\b/);

		const titleField = page.locator('.standalone-attachment').getByRole('listitem', { name: 'Title', exact: true });
		await expect(titleField).toBeVisible();
		await expect(titleField).toContainText('attention-is-all-you-need.pdf');
	});

	for (const { itemType, titleField, label } of [
		{ itemType: 'conferencePaper', titleField: 'title', label: 'Title' },
		{ itemType: 'case', titleField: 'caseName', label: 'Case Name' },
		{ itemType: 'email', titleField: 'subject', label: 'Subject' },
		{ itemType: 'statute', titleField: 'nameOfAct', label: 'Name of Act' },
	]) {
		test(`Item details shows the ${label} of a ${itemType} as the heading instead of a field`, async ({ page, serverPort }) => {
			server = await loadFixtureState('mobile-test-user-item-details-view', serverPort, page, [], asItemType(itemType, titleField));

			const fields = page.locator('.info .metadata-list');
			await expect(page.getByRole('heading', { name: 'Cooperative pathfinding' })).toBeVisible();
			await expect(fields.getByRole('listitem', { name: 'Author' })).toBeVisible();
			const titleRow = fields.getByRole('listitem', { name: label, exact: true, includeHidden: true });
			await expect(titleRow).toHaveCount(1);
			await expect(titleRow).toBeHidden();
		});
	}

	test('Item details in edit mode shows the Case Name field', async ({ page, serverPort }) => {
		server = await loadFixtureState('mobile-test-user-item-details-view-edit', serverPort, page, [], asItemType('case', 'caseName'));

		await expect(page.locator('.info .metadata-list').getByRole('listitem', { name: 'Case Name', exact: true })).toBeVisible();
	});

	test('Item details in edit mode shows Date Added and Date Modified as read-only local dates', async ({ page, serverPort }) => {
		server = await loadFixtureState('mobile-test-user-item-details-view-edit', serverPort, page);

		const fields = page.locator('.info .metadata-list');
		const dateAdded = fields.getByRole('textbox', { name: 'Date Added', exact: true });
		const dateModified = fields.getByRole('textbox', { name: 'Date Modified', exact: true });
		await expect(dateAdded).toHaveValue('1/13/2023, 5:58:57 AM');
		await expect(dateAdded).toBeDisabled();
		await expect(dateModified).toHaveValue('1/17/2023, 10:30:17 AM');
		await expect(dateModified).toBeDisabled();
	});

	test('Attachment drilldown in edit mode shows Date Modified as a read-only local date', async ({ page, serverPort }) => {
		server = await loadFixtureState('mobile-test-user-item-details-view-edit', serverPort, page);

		const row = page.locator('.attachment[data-key="37V7V4NT"]');
		await row.scrollIntoViewIfNeeded();
		await row.tap();
		await expect(page).toHaveURL(/\/attachment\/37V7V4NT\//);

		const dateModified = page.locator('.touch-details-drilldown').getByRole('textbox', { name: 'Date Modified', exact: true });
		await expect(dateModified).toHaveValue('1/13/2023, 6:00:19 AM');
		await expect(dateModified).toBeDisabled();
	});
});
