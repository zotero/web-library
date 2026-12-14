/*
* @jest-environment ./test/utils/zotero-env.js
*/

import '@testing-library/jest-dom';
import { delay, http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { act, findByRole, getByRole, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from './utils/render';
import { JSONtoState, getPatchedState } from './utils/state';
import { setupMSWLifecycle } from './utils/msw-lifecycle';
import { MainZotero } from '../src/js/component/main';
import { applyAdditionalJestTweaks, waitForPosition } from './utils/common';
import { setupStore } from '../src/js/store';
import { fetchAllCollections } from '../src/js/actions/collections';
import { maxConcurrentCollectionPages } from '../src/js/constants/constants';
import stateRaw from './fixtures/state/desktop-test-user-item-view.json';
import stateSearchRaw from './fixtures/state/desktop-test-user-search-phrase-selected.json';
import testuserAddCollection from './fixtures/response/test-user-add-collection.json';

const state = JSONtoState(stateRaw);
const stateSearch = JSONtoState(stateSearchRaw);

const makeAddCollectionResponse = (key, name) => ({
	successful: {
		"0": {
			key,
			version: 158,
			library: { type: "user", id: 1, name: "testuser", links: {} },
			links: {},
			meta: { numCollections: 0, numItems: 0 },
			data: { key, version: 158, name, parentCollection: false, relations: {} }
		}
	},
	success: { "0": key },
	unchanged: {},
	failed: {}
});

// Serves the page of `count` generated collections requested by `start` and `limit`
const makeCollectionsPage = (request, libraryType, libraryID, count) => {
	const url = new URL(request.url);
	const start = parseInt(url.searchParams.get('start'), 10);
	const limit = parseInt(url.searchParams.get('limit'), 10);
	const collections = Array.from({ length: count }, (_, index) => {
		const key = String(index).padStart(8, 'C');
		return {
			key,
			version: 1,
			library: { type: libraryType, id: libraryID, name: `Library ${libraryID}`, links: {} },
			links: {},
			meta: { numCollections: 0, numItems: 0 },
			data: { key, version: 1, name: `Collection ${index}`, parentCollection: false, relations: {} }
		};
	}).slice(start, start + limit);
	return HttpResponse.json(collections, { headers: { 'Total-Results': String(count), 'Last-Modified-Version': '1' } });
};

const makeEmptyTopItemsHandlers = baseUrl => [
	http.get(`${baseUrl}/items/top`, () => {
		return HttpResponse.json([], { headers: { 'Total-Results': '0' } });
	}),
	http.get(`${baseUrl}/items/top/tags`, () => {
		return HttpResponse.json([], { headers: { 'Total-Results': '0' } });
	}),
];

// Holds each PATCH to the "Dogs" collection until its `release` is called
const holdCollectionPatches = server => {
	const patches = [];
	server.use(
		http.patch('https://api.zotero.org/users/1/collections/WTTJ2J56', async ({ request }) => {
			const patch = await request.json();
			let release;
			const gate = new Promise(resolve => { release = resolve; });
			patches.push({ patch, release });
			await gate;
			return new HttpResponse(null, { status: 204, headers: { 'Last-Modified-Version': String(1000 + patches.length) } });
		}),
	);
	return patches;
};

const renameCollection = async (user, currentName, newName) => {
	const treeItem = screen.getByRole('treeitem', { name: currentName });
	await user.dblClick(treeItem);
	const renameBox = await findByRole(treeItem, 'textbox', { name: 'Rename Collection' });
	await waitFor(() => expect(renameBox).toHaveFocus());
	await user.type(renameBox, `${newName}{enter}`, { skipClick: true });
};

// lets pending responses and the re-renders they cause run
const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 50)));

describe('Test User: Collections', () => {
	const handlers = [];
	const server = setupServer(...handlers)
	applyAdditionalJestTweaks();
	setupMSWLifecycle(server);

	beforeEach(() => {
		delete window.location;
		window.jsdom.reconfigure({ url: 'http://localhost/testuser/collections/WTTJ2J56/items/VR82JUX8/item-details' });;
	});

	test('Add a subcollection using "More" menu', async () => {
		const user = userEvent.setup();
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		const dogsTreeItem = screen.getByRole('treeitem', { name: 'Dogs', expanded: false });
		await user.click(getByRole(dogsTreeItem, 'button', { name: 'More' }));
		const newSubCollectionOpt = await screen.findByRole('menuitem', { name: 'New Subcollection' });
		await user.click(newSubCollectionOpt);

		await screen.findByRole('treeitem', { name: 'Dogs', expanded: true });
		const newCollectionTextBox = await screen.findByRole('textbox', { name: 'New Collection' });
		expect(newCollectionTextBox).toHaveFocus();
		expect(newCollectionTextBox).toHaveValue('');

		let hasBeenPosted = false;
		server.use(
			http.post('https://api.zotero.org/users/1/collections', async ({request}) => {
				const collections = await request.json();
				expect(collections[0].name).toBe('Irish Setter');
				expect(collections[0].parentCollection).toBe('WTTJ2J56');
				hasBeenPosted = true;
				return HttpResponse.json(testuserAddCollection);
			}),
		);

		await user.type(newCollectionTextBox, 'Irish Setter{enter}', { skipClick: true });
		expect(await screen.findByRole('treeitem', { name: 'Irish Setter' })).toBeInTheDocument();
		expect(hasBeenPosted).toBe(true);
		await waitFor(() => expect(screen.getByRole('treeitem', { name: 'Irish Setter' })).toHaveFocus());
	});

	test('Cancel adding a subcollection restores focus to More button', async () => {
		const user = userEvent.setup();
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		const dogsTreeItem = screen.getByRole('treeitem', { name: 'Dogs', expanded: false });
		await user.click(getByRole(dogsTreeItem, 'button', { name: 'More' }));
		const newSubCollectionOpt = await screen.findByRole('menuitem', { name: 'New Subcollection' });
		await user.click(newSubCollectionOpt);

		const newCollectionTextBox = await screen.findByRole('textbox', { name: 'New Collection' });
		expect(newCollectionTextBox).toHaveFocus();

		await user.keyboard('{Escape}');
		expect(screen.queryByRole('textbox', { name: 'New Collection' })).not.toBeInTheDocument();

		const dogsTreeItemAfter = screen.getByRole('treeitem', { name: 'Dogs' });
		await waitFor(() => expect(getByRole(dogsTreeItemAfter, 'button', { name: 'More' })).toHaveFocus());
	});

	test('Cancel adding a top-level collection restores focus to Add Collection button', async () => {
		const user = userEvent.setup();
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		const myLibraryTreeItem = screen.getByRole('treeitem', { name: 'My Library' });
		await user.click(getByRole(myLibraryTreeItem, 'button', { name: 'Add Collection' }));

		const newCollectionTextBox = await screen.findByRole('textbox', { name: 'New Collection' });
		expect(newCollectionTextBox).toHaveFocus();

		await user.keyboard('{Escape}');
		expect(screen.queryByRole('textbox', { name: 'New Collection' })).not.toBeInTheDocument();

		await waitFor(() => expect(getByRole(myLibraryTreeItem, 'button', { name: 'Add Collection' })).toHaveFocus());
	});

	test('Add a top-level collection focuses the new collection', async () => {
		const user = userEvent.setup();
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		const myLibraryTreeItem = screen.getByRole('treeitem', { name: 'My Library' });
		await user.click(getByRole(myLibraryTreeItem, 'button', { name: 'Add Collection' }));

		const newCollectionTextBox = await screen.findByRole('textbox', { name: 'New Collection' });
		expect(newCollectionTextBox).toHaveFocus();

		let hasBeenPosted = false;
		server.use(
			http.post('https://api.zotero.org/users/1/collections', async ({request}) => {
				const collections = await request.json();
				expect(collections[0].name).toBe('Physics');
				expect(collections[0].parentCollection).toBeFalsy();
				hasBeenPosted = true;
				return HttpResponse.json({
					successful: {
						"0": {
							key: "NEWCOL01",
							version: 158,
							library: { type: "user", id: 1, name: "testuser", links: { alternate: { href: "https://www.zotero.org/testuser", type: "text/html" } } },
							links: { self: { href: "https://api.zotero.org/users/1/collections/NEWCOL01", type: "application/json" }, alternate: { href: "https://www.zotero.org/testuser/collections/NEWCOL01", type: "text/html" } },
							meta: { numCollections: 0, numItems: 0 },
							data: { key: "NEWCOL01", version: 158, name: "Physics", parentCollection: false, relations: {} }
						}
					},
					success: { "0": "NEWCOL01" },
					unchanged: {},
					failed: {}
				});
			}),
		);

		await user.type(newCollectionTextBox, 'Physics{enter}', { skipClick: true });
		expect(await screen.findByRole('treeitem', { name: 'Physics' })).toBeInTheDocument();
		expect(hasBeenPosted).toBe(true);
		await waitFor(() => expect(screen.getByRole('treeitem', { name: 'Physics' })).toHaveFocus());
	});

	test('Blur or repeated Enter while a new collection is saving neither cancels nor posts again', async () => {
		const user = userEvent.setup();
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		const myLibraryTreeItem = screen.getByRole('treeitem', { name: 'My Library' });
		await user.click(getByRole(myLibraryTreeItem, 'button', { name: 'Add Collection' }));
		const newCollectionTextBox = await screen.findByRole('textbox', { name: 'New Collection' });

		let postCount = 0;
		let release;
		const gate = new Promise(resolve => { release = resolve; });
		server.use(
			http.post('https://api.zotero.org/users/1/collections', async () => {
				postCount++;
				await gate;
				return HttpResponse.json(makeAddCollectionResponse('NEWCOL01', 'Physics'));
			}),
		);

		await user.type(newCollectionTextBox, 'Physics{enter}', { skipClick: true });
		await waitFor(() => expect(postCount).toBe(1));
		await user.keyboard('{enter}');
		await user.tab();
		expect(newCollectionTextBox).not.toHaveFocus();
		expect(newCollectionTextBox).toBeInTheDocument();

		release();
		await waitFor(() => expect(screen.queryByRole('textbox', { name: 'New Collection' })).not.toBeInTheDocument());
		await waitFor(() => expect(screen.getByRole('treeitem', { name: 'Physics' })).toHaveFocus());
		expect(postCount).toBe(1);
	});

	test('New collection commits on blur after another collection has been added', async () => {
		const user = userEvent.setup();
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		const postedNames = [];
		server.use(
			http.post('https://api.zotero.org/users/1/collections', async ({ request }) => {
				const [collection] = await request.json();
				postedNames.push(collection.name);
				return HttpResponse.json(makeAddCollectionResponse(`NEWCOL0${postedNames.length}`, collection.name));
			}),
		);

		const myLibraryTreeItem = screen.getByRole('treeitem', { name: 'My Library' });
		await user.click(getByRole(myLibraryTreeItem, 'button', { name: 'Add Collection' }));
		await user.type(await screen.findByRole('textbox', { name: 'New Collection' }), 'Physics{enter}', { skipClick: true });
		await waitFor(() => expect(screen.getByRole('treeitem', { name: 'Physics' })).toHaveFocus());

		await user.click(getByRole(myLibraryTreeItem, 'button', { name: 'Add Collection' }));
		await user.type(await screen.findByRole('textbox', { name: 'New Collection' }), 'Chemistry', { skipClick: true });
		await user.tab();
		await waitFor(() => expect(screen.queryByRole('textbox', { name: 'New Collection' })).not.toBeInTheDocument());
		expect(screen.getByRole('treeitem', { name: 'Chemistry' })).toBeInTheDocument();
		expect(postedNames).toEqual(['Physics', 'Chemistry']);
	});

	test('Rename a collection using "More" menu', async () => {
		const user = userEvent.setup();
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		const dogsTreeItem = screen.getByRole('treeitem', { name: 'Dogs' });
		await userEvent.click(getByRole(dogsTreeItem, 'button', { name: 'More' }));
		const renameOpt = await screen.findByRole('menuitem', { name: 'Rename' });

		// there is a 100ms delay between clicking "Rename" and actually opening the rename box
		await user.click(renameOpt, 'Zotero');
		const renameCollectionBox = await findByRole(dogsTreeItem, 'textbox', { name: 'Rename Collection' }, { timeout: 3000 });
		await waitFor(() => expect(renameCollectionBox).toHaveFocus());
		expect(renameCollectionBox).toHaveValue('Dogs');
		expect(renameCollectionBox.selectionStart).toBe(0);
		expect(renameCollectionBox.selectionEnd).toBe(4);

		let hasBeenPatched = false;
		server.use(
			http.patch('https://api.zotero.org/users/1/collections/WTTJ2J56', async ({request}) => {
				const patch = await request.json();
				expect(patch.name).toBe('Cats');
				hasBeenPatched = true;
				return new HttpResponse(null, { status: 204 });
			}),
		);

		await user.type(renameCollectionBox, 'Cats{enter}', { skipClick: true });
		expect(await screen.findByRole('treeitem', { name: 'Cats' })).toBeInTheDocument();
		expect(hasBeenPatched).toBe(true);
	});

	test('Rename a collection using double click', async () => {
		const user = userEvent.setup();
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		const dogsTreeItem = screen.getByRole('treeitem', { name: 'Dogs' });
		await user.dblClick(dogsTreeItem);
		const renameCollectionBox = await findByRole(dogsTreeItem, 'textbox', { name: 'Rename Collection' });
		await waitFor(() => expect(renameCollectionBox).toHaveFocus());

		let hasBeenPatched = false;
		server.use(
			http.patch('https://api.zotero.org/users/1/collections/WTTJ2J56', async ({request}) => {
				const patch = await request.json();
				expect(patch.name).toBe('Cats');
				hasBeenPatched = true;
				return new HttpResponse(null, { status: 204 });
			}),
		);

		await user.type(renameCollectionBox, 'Cats{enter}', { skipClick: true });
		expect(await screen.findByRole('treeitem', { name: 'Cats' })).toBeInTheDocument();
		expect(hasBeenPatched).toBe(true);
	});

	test('Quick second rename keeps its name shown while the first one finishes', async () => {
		const user = userEvent.setup();
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		const patches = holdCollectionPatches(server);

		await renameCollection(user, 'Dogs', 'Cats');
		await waitFor(() => expect(patches).toHaveLength(1));
		await renameCollection(user, 'Cats', 'Birds');
		expect(screen.getByRole('treeitem', { name: 'Birds' })).toBeInTheDocument();

		patches[0].release();
		await waitFor(() => expect(patches).toHaveLength(2));
		await settle();
		expect(screen.queryByRole('treeitem', { name: 'Cats' })).not.toBeInTheDocument();
		expect(screen.getByRole('treeitem', { name: 'Birds' })).toBeInTheDocument();

		patches[1].release();
		await settle();
		expect(screen.getByRole('treeitem', { name: 'Birds' })).toBeInTheDocument();
		expect(patches.map(p => p.patch.name)).toEqual(['Cats', 'Birds']);
	});

	test('Renaming back to the saved name while a rename is pending', async () => {
		const user = userEvent.setup();
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		const patches = holdCollectionPatches(server);

		await renameCollection(user, 'Dogs', 'Cats');
		await waitFor(() => expect(patches).toHaveLength(1));
		await renameCollection(user, 'Cats', 'Dogs');
		expect(screen.getByRole('treeitem', { name: 'Dogs' })).toBeInTheDocument();

		patches[0].release();
		await waitFor(() => expect(patches).toHaveLength(2));
		patches[1].release();
		expect(patches.map(p => p.patch.name)).toEqual(['Cats', 'Dogs']);
		await settle();
		expect(screen.getByRole('treeitem', { name: 'Dogs' })).toBeInTheDocument();
	});

	test('Moving a collection while it is being renamed keeps showing the new name', async () => {
		const user = userEvent.setup();
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		const patches = holdCollectionPatches(server);

		await renameCollection(user, 'Dogs', 'Cats');
		await waitFor(() => expect(patches).toHaveLength(1));

		await user.click(getByRole(screen.getByRole('treeitem', { name: 'Cats' }), 'button', { name: 'More' }));
		await user.click(await screen.findByRole('menuitem', { name: 'Move Collection' }));
		const dialog = await screen.findByRole('dialog', { name: 'Select Collection' });
		await user.click(getByRole(getByRole(dialog, 'treeitem', { name: 'My Library' }), 'button', { name: 'Expand' }));
		await user.click(getByRole(dialog, 'treeitem', { name: 'Algorithms' }));
		await user.click(getByRole(dialog, 'button', { name: 'Move' }));

		// the busy dialog hides the rest of the app from the accessibility tree
		expect(screen.getByRole('treeitem', { name: 'Cats', hidden: true })).toBeInTheDocument();
		expect(screen.queryByRole('treeitem', { name: 'Dogs', hidden: true })).not.toBeInTheDocument();

		patches[0].release();
		await waitFor(() => expect(patches).toHaveLength(2));
		expect(patches[1].patch).toEqual({ parentCollection: 'CSB4KZUU' });
		patches[1].release();
		await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Select Collection' })).not.toBeInTheDocument());
	});

	test('Trash a collection using "More" menu', async () => {
		const libVer = state.libraries.u1.sync.version;
		const user = userEvent.setup();
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		const collectionTreeItem = screen.getByRole('treeitem', { name: 'Algorithms' });
		await user.click(getByRole(collectionTreeItem, 'button', { name: 'More' }));
		const deleteOpt = await screen.findByRole('menuitem', { name: 'Delete' });

		let hasBeenTrashed = false;
		server.use(
			http.post('https://api.zotero.org/users/1/collections', async ({ request }) => {
				const collections = await request.json();
				expect(collections[0].deleted).toBe(1);
				expect(collections[0].key).toBe('CSB4KZUU');
				hasBeenTrashed = true;
				const responseBody = { success: { "0": 'CSB4KZUU' }, successful: { "0": { key: 'CSB4KZUU', version: libVer, data: { ...state.libraries.u1.dataObjects.CSB4KZUU, deleted: 1 } } }, unchanged: {}, failed: {} };
				return HttpResponse.json(responseBody);
			}),
		);

		await user.click(deleteOpt);
		await waitFor(() => expect(screen.queryByRole('treeitem', { name: 'Algorithms' })).not.toBeInTheDocument());
		expect(hasBeenTrashed).toBe(true);
	});

	test('Move a collection using "More" menu', async () => {
		const user = userEvent.setup();
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		const dogsTreeItem = screen.getByRole('treeitem', { name: 'Dogs', expanded: false });
		await user.click(getByRole(dogsTreeItem, 'button', { name: 'More' }));
		const moveColOpt = await screen.findByRole('menuitem', { name: 'Move Collection' });
		await user.click(moveColOpt);

		const dialog = await screen.findByRole('dialog', { name: 'Select Collection' });
		const myLibrary = getByRole(dialog, 'treeitem', { name: 'My Library' });
		await user.click(getByRole(myLibrary, 'button', { name: 'Expand' }));

		// "Dogs" collection is disabled because it's the current collection
		expect(getByRole(dialog, 'treeitem', { name: 'Dogs' } )).toHaveAttribute('aria-disabled', 'true');

		const musicNode = getByRole(dialog, 'treeitem', { name: 'Algorithms' });
		await userEvent.click(musicNode);

		const moveBtn = getByRole(dialog, 'button', { name: 'Move' });
		expect(moveBtn).toBeEnabled();

		let hasBeenPatched = false;

		server.use(
			http.patch('https://api.zotero.org/users/1/collections/WTTJ2J56', async ({request}) => {
				const patch = await request.json();
				expect(patch.parentCollection).toBe('CSB4KZUU');
				hasBeenPatched = true;
				return new HttpResponse(null, { status: 204 });
			}),
		);

		await userEvent.click(moveBtn);
		expect(hasBeenPatched).toBe(true);
	});

	test('Deleted collection does not appear in the tree', async () => {
		const modifiedState = getPatchedState(state, 'libraries.u1.dataObjects.SGQRGR2J', { deleted: 1 });
		renderWithProviders(<MainZotero />, { preloadedState: modifiedState });
		await waitForPosition();
		expect(screen.queryByRole('treeitem', { name: 'Board Games' })).not.toBeInTheDocument();
	});

	test("Non-deleted collection appears in the tree", async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		expect(screen.queryByRole('treeitem', { name: 'Board Games' })).toBeInTheDocument();
	});

	test('Collection with all subcollections trashed does not show expand arrow', async () => {
		let modifiedState = getPatchedState(state, 'libraries.u1.dataObjects.HNLXYCXS', { deleted: 1 });
		modifiedState = getPatchedState(modifiedState, 'libraries.u1.dataObjects.9WZDZ7YA', { deleted: 1 });
		renderWithProviders(<MainZotero />, { preloadedState: modifiedState });
		await waitForPosition();
		const dogsTreeItem = screen.getByRole('treeitem', { name: 'Dogs' });
		expect(dogsTreeItem).not.toHaveAttribute('aria-expanded');
	});

	test('Selected collection in trash, with all its siblings in trash, renders the tree', async () => {
		window.jsdom.reconfigure({ url: 'http://localhost/testuser/collections/HNLXYCXS/item-list' });
		server.use(...makeEmptyTopItemsHandlers('https://api.zotero.org/users/1/collections/HNLXYCXS'));
		let modifiedState = getPatchedState(state, 'libraries.u1.dataObjects.HNLXYCXS', { deleted: 1 });
		modifiedState = getPatchedState(modifiedState, 'libraries.u1.dataObjects.9WZDZ7YA', { deleted: 1 });
		renderWithProviders(<MainZotero />, { preloadedState: modifiedState });
		await waitForPosition();
		expect(screen.getByRole('treeitem', { name: 'Dogs' })).toBeInTheDocument();
		expect(screen.queryByRole('treeitem', { name: 'Border Collie' })).not.toBeInTheDocument();
	});

	test('Trash a collection while its subcollection is selected', async () => {
		window.jsdom.reconfigure({ url: 'http://localhost/testuser/collections/HNLXYCXS/item-list' });
		server.use(...makeEmptyTopItemsHandlers('https://api.zotero.org/users/1/collections/HNLXYCXS'));
		const libVer = state.libraries.u1.sync.version;
		const user = userEvent.setup();
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		const dogsTreeItem = screen.getByRole('treeitem', { name: 'Dogs' });
		await user.click(getByRole(dogsTreeItem, 'button', { name: 'More' }));
		const deleteOpt = await screen.findByRole('menuitem', { name: 'Delete' });

		server.use(
			http.post('https://api.zotero.org/users/1/collections', async ({ request }) => {
				const collections = await request.json();
				expect(collections.map(c => c.key).sort()).toEqual(['9WZDZ7YA', 'HNLXYCXS', 'WTTJ2J56']);
				const success = {}, successful = {};
				collections.forEach(({ key }, index) => {
					success[index] = key;
					successful[index] = { key, version: libVer, data: { ...state.libraries.u1.dataObjects[key], deleted: 1 } };
				});
				return HttpResponse.json({ success, successful, unchanged: {}, failed: {} });
			}),
			...makeEmptyTopItemsHandlers('https://api.zotero.org/users/1'),
		);

		await user.click(deleteOpt);
		await waitFor(() => expect(screen.queryByRole('treeitem', { name: 'Dogs' })).not.toBeInTheDocument());
		expect(screen.getByRole('treeitem', { name: 'Algorithms' })).toBeInTheDocument();
		expect(screen.getByRole('treeitem', { name: 'My Library', selected: true })).toBeInTheDocument();
		expect(window.location.pathname).toBe('/testuser');
	});

	["Windows", "MacOS"].forEach((platform) => {
		test(`Should highlight collection in which the item is present on ${platform}`, async () => {
			let userAgent, key, wrongKey;
			switch (platform) {
				case "MacOS":
					userAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:128.0) Gecko/20100101 Firefox/128.0";
					key = "Alt";
					wrongKey = "Control";
					break;
				case "Windows":
					userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0";
					key = "Control";
					wrongKey = "Alt";
					break;
			}

			jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(userAgent);
			delete window.location;
			window.jsdom.reconfigure({ url: 'http://localhost/testuser/search/retriever/titleCreatorYear/items/KBFTPTI4/item-list' });;

			renderWithProviders(<MainZotero />, { preloadedState: stateSearch });
			await waitForPosition();
			const user = userEvent.setup();

			act(() => screen.getByRole('row',
				{ name: 'Retriever' }
			).focus());


			expect(screen.getByRole('treeitem', { name: 'Dogs', expanded: false })).toBeInTheDocument();

			await user.keyboard(`{${key}>}`);
			// Parent collection is automatically expanded
			expect(screen.getByRole('treeitem', { name: 'Dogs', expanded: true })).toBeInTheDocument();
			expect(screen.getByRole('treeitem', { name: 'Goldens' }).parentNode).toHaveClass('highlighted');
			await user.keyboard(`{/${key}}`);
			await user.keyboard(`{${wrongKey}>}`);
			expect(screen.getByRole('treeitem', { name: 'Goldens' }).parentNode).not.toHaveClass('highlighted');
			await user.keyboard(`{/${wrongKey}}`);
		});
	});

	test("Should not expand highlighted collection", async () => {
		jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:128.0) Gecko/20100101 Firefox/128.0');
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		const user = userEvent.setup();

		act(() => screen.getByRole('row',
			{ name: 'Effects of diet restriction on life span and age-related changes in dogs' }
		).focus()
		);

		await user.keyboard(`{Alt>}`);
		expect(screen.getByRole('treeitem', { name: 'Dogs', expanded: false })).toBeInTheDocument();
		expect(screen.getByRole('treeitem', { name: 'Dogs' }).parentNode).toHaveClass('highlighted');
		await user.keyboard(`{Alt>}`);
	});

	test('Finishes fetching all collections in one library while another library\'s collections are still loading', async () => {
		const store = setupStore(state);
		let releaseOtherLibrary;
		const otherLibraryHeld = new Promise(resolve => releaseOtherLibrary = resolve);
		server.use(
			http.get('https://api.zotero.org/groups/5119976/collections', async ({ request }) => {
				await otherLibraryHeld;
				return makeCollectionsPage(request, 'group', 5119976, 120);
			}),
			http.get('https://api.zotero.org/groups/7/collections', ({ request }) => {
				return makeCollectionsPage(request, 'group', 7, 150);
			}),
		);

		const fetchingOtherLibrary = store.dispatch(fetchAllCollections('g5119976'));
		const fetchingLibrary = store.dispatch(fetchAllCollections('g7'));
		try {
			await waitFor(() => expect(store.getState().libraries.g7.collections.isFetchingAll).toBe(false));
			expect(store.getState().libraries.g7.collections.keys).toHaveLength(150);
		} finally {
			releaseOtherLibrary();
			await Promise.all([fetchingOtherLibrary, fetchingLibrary]);
		}
		expect(store.getState().libraries.g5119976.collections.keys).toHaveLength(120);
	});

	test('Fetches the remaining collection pages with limited concurrency', async () => {
		const store = setupStore(state);
		const starts = [];
		let inFlight = 0;
		let maxInFlight = 0;
		server.use(
			http.get('https://api.zotero.org/groups/7/collections', async ({ request }) => {
				starts.push(parseInt(new URL(request.url).searchParams.get('start'), 10));
				inFlight++;
				maxInFlight = Math.max(maxInFlight, inFlight);
				await delay(20);
				inFlight--;
				return makeCollectionsPage(request, 'group', 7, 2345);
			}),
		);

		await store.dispatch(fetchAllCollections('g7'));

		expect(store.getState().libraries.g7.collections.keys).toHaveLength(2345);
		expect(maxInFlight).toBe(maxConcurrentCollectionPages);
		expect(starts.toSorted((a, b) => a - b)).toEqual(Array.from({ length: 24 }, (_, i) => i * 100));
	});

	test('Retries a failed collection page until all collections are fetched', async () => {
		const store = setupStore(state);
		let hasFailed = false;
		server.use(
			http.get('https://api.zotero.org/groups/7/collections', ({ request }) => {
				if(new URL(request.url).searchParams.get('start') === '300' && !hasFailed) {
					hasFailed = true;
					return new HttpResponse(null, { status: 400 });
				}
				return makeCollectionsPage(request, 'group', 7, 1234);
			}),
		);

		await store.dispatch(fetchAllCollections('g7'));

		expect(hasFailed).toBe(true);
		expect(store.getState().libraries.g7.collections.keys).toHaveLength(1234);
	});

});
