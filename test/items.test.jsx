/*
* @jest-environment ./test/utils/zotero-env.js
*/

import '@testing-library/jest-dom';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { fireEvent, getAllByRole, getByRole, getByText, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from './utils/render';
import { JSONtoState } from './utils/state';
import { setupMSWLifecycle } from './utils/msw-lifecycle';
import { MainZotero } from '../src/js/component/main';
import { applyAdditionalJestTweaks, waitForPosition } from './utils/common';
import stateRaw from './fixtures/state/desktop-test-user-item-view.json';
import stateLibraryView from './fixtures/state/desktop-test-user-library-view.json';
import zoteroFormattingCollectionStateRaw from './fixtures/state/desktop-test-user-formatting-collection.json';
import itemTypeFieldsBook from './fixtures/response/item-type-fields-book.json';
import itemTypeCreatorTypesBook from './fixtures/response/item-type-creator-types-book.json';
import responseAddItemToCollections from './fixtures/response/test-user-add-item-to-collection.json';
import newItemJournalArticle from './fixtures/response/new-item-journal-article.json';
import newItemNote from './fixtures/response/new-item-note.json';
import testUserAddNewItem from './fixtures/response/test-user-add-new-item.json';
import testUserRemoveItemFromCollection from './fixtures/response/test-user-remove-item-from-collection.json';
import testUserTrashItem from './fixtures/response/test-user-trash-item.json';
import searchByIdentifier from './fixtures/response/search-by-identifier.json';
import responseAddByIdentifier from './fixtures/response/test-user-add-by-identifier.json';
import testUserDuplicateItem from './fixtures/response/test-user-duplicate-item.json';
import testUserSearchResults from './fixtures/response/test-user-search-results.json';
import testUserSearchResultsTags from './fixtures/response/test-user-search-results-tags.json';
import testUserItemsGolden from './fixtures/response/test-user-get-items-golden.json';
import testUserItemsGoldenTags from './fixtures/response/test-user-get-items-golden-tags.json';
import minimalState from './fixtures/state/minimal.json';

const state = JSONtoState(stateRaw);
const libraryViewState = JSONtoState(stateLibraryView);
const formattingState = JSONtoState(zoteroFormattingCollectionStateRaw);

describe('Items', () => {
	const handlers = [];
	const server = setupServer(...handlers)
	applyAdditionalJestTweaks();
	setupMSWLifecycle(server);

	beforeEach(() => {
		window.jsdom.reconfigure({ url: 'http://localhost/testuser/collections/WTTJ2J56/items/VR82JUX8/item-details' });
	});

	test('Add new items using "plus" button', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		const plusBtn = screen.getByRole('button', { name: 'New Item' });
		await userEvent.click(plusBtn);
		await waitForPosition();

		// menu should be open
		expect(screen.getByRole('button',
			{ name: 'New Item', expanded: true })
		).toBeInTheDocument();

		let hasBeenPosted = false;

		server.use(
			http.get('https://api.zotero.org/items/new', ({request}) => {
				const url = new URL(request.url);
				const itemKey = url.searchParams.get('itemType');
				expect(itemKey).toBe('journalArticle');
				return HttpResponse.json(newItemJournalArticle);
			}),
			http.post('https://api.zotero.org/users/1/items', async ({request}) => {
				const items = await request.json();
				expect(items[0].itemType).toEqual('journalArticle');
				expect(items[0].collections).toEqual(['WTTJ2J56']);
				hasBeenPosted = true;
				return HttpResponse.json(testUserAddNewItem);
			}),
		);

		const itemTypeOpt = screen.getByRole('menuitem', { name: 'Journal Article' });
		await userEvent.click(itemTypeOpt);
		await waitForPosition();

		// menu should be closed
		expect(screen.getByRole('button',
			{ name: 'New Item', expanded: false })
		).toBeInTheDocument();

		expect(hasBeenPosted).toBe(true);
	});

	test('Add new item using "Add By Identifier" button', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		const addBtn = screen.getByRole('button', { name: 'Add By Identifier' });
		await userEvent.click(addBtn);
		await waitForPosition();

		expect(screen.getByRole('dialog',
			{ name: 'Add By Identifier' })
		).toBeInTheDocument();

		let hasBeenSearched = false;
		let hasBeenCreated = false;

		server.use(
			http.post('https://localhost/translate/search', async ({request}) => {
				const identifier = await request.text();
				expect(identifier).toEqual('0312558066');
				hasBeenSearched = true;
				return HttpResponse.json(searchByIdentifier);
			}),
			http.post('https://api.zotero.org/users/1/items', async ({request}) => {
				const items = await request.json();
				expect(items[0].key).toBe('UHRGBS8D');
				expect(items[0].ISBN).toBe('9780312558062');
				expect(items[0].collections).toEqual(["WTTJ2J56"]);
				hasBeenCreated = true;
				return HttpResponse.json(responseAddByIdentifier);
			}),
			http.get('https://api.zotero.org/itemTypeCreatorTypes', () => {
				return HttpResponse.json(itemTypeCreatorTypesBook);
			}),
			http.get('https://api.zotero.org/itemTypeFields', () => {
				return HttpResponse.json(itemTypeFieldsBook);
			}),
		);

		const input = screen.getByRole('textbox',
			{ name: 'Enter a URL, ISBNs, DOIs, PMIDs, arXiv IDs, or ADS Bibcodes to add to your library:' }
		);

		await userEvent.type(
			input, '0312558066{enter}', { skipClick: true }
		);
		await waitForPosition();
		await screen.findByRole('row', { name: 'Hachiko waits' })

		expect(screen.queryByRole('dialog',
			{ name: 'Add By Identifier' }
		)).not.toBeInTheDocument();

		expect(hasBeenSearched).toBe(true);
		expect(hasBeenCreated).toBe(true);
	});

	test('Ignore Enter and Escape that drive an input method composition in "Add By Identifier"', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		await userEvent.click(screen.getByRole('button', { name: 'Add By Identifier' }));
		await waitForPosition();

		let searchesCount = 0;

		server.use(
			http.post('https://localhost/translate/search', () => {
				searchesCount++;
				return HttpResponse.text('No items returned from any translator', { status: 501 });
			}),
		);

		const input = screen.getByRole('textbox',
			{ name: 'Enter a URL, ISBNs, DOIs, PMIDs, arXiv IDs, or ADS Bibcodes to add to your library:' }
		);

		await userEvent.type(input, '0312558066', { skipClick: true });
		fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true });
		fireEvent.keyDown(input, { key: 'Escape', code: 'Escape', keyCode: 229, isComposing: true });
		fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 229 });
		await waitForPosition();

		expect(screen.getByRole('dialog', { name: 'Add By Identifier' })).toBeInTheDocument();
		expect(input).toHaveValue('0312558066');
		expect(searchesCount).toBe(0);

		await userEvent.keyboard('{Enter}');
		await waitForPosition();

		expect(await screen.findByText(
			'Zotero could not recognize the specified identifier. Please verify the identifier and try again.'
		)).toBeInTheDocument();
		expect(searchesCount).toBe(1);
	});

	test('Show a message when the identifier is not recognized by the translation server', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		await userEvent.click(screen.getByRole('button', { name: 'Add By Identifier' }));
		await waitForPosition();

		let hasBeenSearched = false;

		server.use(
			http.post('https://localhost/translate/search', async ({ request }) => {
				const identifier = await request.text();
				expect(identifier).toEqual('0312558066');
				hasBeenSearched = true;
				return HttpResponse.text('No items returned from any translator', { status: 501 });
			}),
		);

		const input = screen.getByRole('textbox',
			{ name: 'Enter a URL, ISBNs, DOIs, PMIDs, arXiv IDs, or ADS Bibcodes to add to your library:' }
		);

		await userEvent.type(
			input, '0312558066{enter}', { skipClick: true }
		);
		await waitForPosition();

		expect(await screen.findByText(
			'Zotero could not recognize the specified identifier. Please verify the identifier and try again.'
		)).toBeInTheDocument();
		expect(hasBeenSearched).toBe(true);
	});

	test('Show a message when some of the identifiers are not recognized by the translation server', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		await userEvent.click(screen.getByRole('button', { name: 'Add By Identifier' }));
		await waitForPosition();

		const searchedIdentifiers = [];
		let hasBeenCreated = false;

		server.use(
			http.post('https://localhost/translate/search', async ({ request }) => {
				const identifier = await request.text();
				searchedIdentifiers.push(identifier);
				if (identifier === '0312558066') {
					return HttpResponse.json(searchByIdentifier);
				}
				return HttpResponse.text('No items returned from any translator', { status: 501 });
			}),
			http.post('https://api.zotero.org/users/1/items', async ({ request }) => {
				const items = await request.json();
				expect(items).toHaveLength(1);
				expect(items[0].ISBN).toBe('9780312558062');
				hasBeenCreated = true;
				return HttpResponse.json(responseAddByIdentifier);
			}),
			http.get('https://api.zotero.org/itemTypeCreatorTypes', () => {
				return HttpResponse.json(itemTypeCreatorTypesBook);
			}),
			http.get('https://api.zotero.org/itemTypeFields', () => {
				return HttpResponse.json(itemTypeFieldsBook);
			}),
		);

		const input = screen.getByRole('textbox',
			{ name: 'Enter a URL, ISBNs, DOIs, PMIDs, arXiv IDs, or ADS Bibcodes to add to your library:' }
		);

		await userEvent.type(
			input, '0312558066 9780262033848{enter}', { skipClick: true }
		);
		await waitForPosition();
		await screen.findByRole('row', { name: 'Hachiko waits' });

		expect(await screen.findByText(
			'Zotero could not recognize the following identifier: 9780262033848.'
		)).toBeInTheDocument();
		expect(searchedIdentifiers.sort()).toEqual(['0312558066', '9780262033848']);
		expect(hasBeenCreated).toBe(true);
	});

	test('Show a message when none of the identifiers are recognized by the translation server', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		await userEvent.click(screen.getByRole('button', { name: 'Add By Identifier' }));
		await waitForPosition();

		const searchedIdentifiers = [];
		let hasBeenCreated = false;

		server.use(
			http.post('https://localhost/translate/search', async ({ request }) => {
				searchedIdentifiers.push(await request.text());
				return HttpResponse.text('No items returned from any translator', { status: 501 });
			}),
			http.post('https://api.zotero.org/users/1/items', () => {
				hasBeenCreated = true;
				return HttpResponse.json([]);
			}),
		);

		const input = screen.getByRole('textbox',
			{ name: 'Enter a URL, ISBNs, DOIs, PMIDs, arXiv IDs, or ADS Bibcodes to add to your library:' }
		);

		await userEvent.type(
			input, '0312558066 9780262033848{enter}', { skipClick: true }
		);
		await waitForPosition();

		expect(await screen.findByText(
			'Zotero could not recognize any of the specified identifiers. Please verify the identifiers and try again.'
		)).toBeInTheDocument();
		expect(searchedIdentifiers.sort()).toEqual(['0312558066', '9780262033848']);
		expect(hasBeenCreated).toBe(false);
	});

	test('Show separate messages for unrecognized identifiers and failed lookups', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		await userEvent.click(screen.getByRole('button', { name: 'Add By Identifier' }));
		await waitForPosition();

		let hasBeenCreated = false;

		server.use(
			http.post('https://localhost/translate/search', async ({ request }) => {
				const identifier = await request.text();
				if (identifier === '0312558066') {
					return HttpResponse.json(searchByIdentifier);
				}
				if (identifier === '9780262033848') {
					return HttpResponse.text('No items returned from any translator', { status: 501 });
				}
				return HttpResponse.text(
					'An error occurred during translation. Please check translation with the Zotero client.',
					{ status: 500 }
				);
			}),
			http.post('https://api.zotero.org/users/1/items', async ({ request }) => {
				const items = await request.json();
				expect(items).toHaveLength(1);
				expect(items[0].ISBN).toBe('9780312558062');
				hasBeenCreated = true;
				return HttpResponse.json(responseAddByIdentifier);
			}),
			http.get('https://api.zotero.org/itemTypeCreatorTypes', () => {
				return HttpResponse.json(itemTypeCreatorTypesBook);
			}),
			http.get('https://api.zotero.org/itemTypeFields', () => {
				return HttpResponse.json(itemTypeFieldsBook);
			}),
		);

		const input = screen.getByRole('textbox',
			{ name: 'Enter a URL, ISBNs, DOIs, PMIDs, arXiv IDs, or ADS Bibcodes to add to your library:' }
		);

		await userEvent.type(
			input, '0312558066 9780262033848 9780131103627{enter}', { skipClick: true }
		);
		await waitForPosition();
		await screen.findByRole('row', { name: 'Hachiko waits' });

		expect(await screen.findByText(
			'Zotero could not recognize the following identifier: 9780262033848.'
		)).toBeInTheDocument();
		expect(await screen.findByText(
			'An error occurred while looking up the following identifier: 9780131103627. Please try again later.'
		)).toBeInTheDocument();
		expect(hasBeenCreated).toBe(true);
	});

	test('Look up a URL containing a literal percent sign', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		await userEvent.click(screen.getByRole('button', { name: 'Add By Identifier' }));
		await waitForPosition();

		let hasBeenTranslated = false;

		server.use(
			http.post('https://localhost/translate/web', async ({ request }) => {
				expect(await request.text()).toEqual('https://example.com/100%-cotton');
				hasBeenTranslated = true;
				return HttpResponse.json(searchByIdentifier);
			}),
		);

		const input = screen.getByRole('textbox',
			{ name: 'Enter a URL, ISBNs, DOIs, PMIDs, arXiv IDs, or ADS Bibcodes to add to your library:' }
		);

		await userEvent.type(
			input, 'https://example.com/100%-cotton{enter}', { skipClick: true }
		);
		await waitForPosition();

		expect(await screen.findByText('Hachiko waits')).toBeInTheDocument();
		expect(hasBeenTranslated).toBe(true);
	});

	test('Add items picked from a URL with multiple results', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		await userEvent.click(screen.getByRole('button', { name: 'Add By Identifier' }));
		await waitForPosition();

		let sessionRequest = null;
		let hasBeenCreated = false;

		server.use(
			http.post('https://localhost/translate/web', async ({ request }) => {
				if (request.headers.get('content-type').startsWith('application/json')) {
					sessionRequest = await request.json();
					return HttpResponse.json(searchByIdentifier);
				}
				expect(await request.text()).toEqual('https://example.com/books');
				return HttpResponse.json({
					url: 'https://example.com/books',
					session: 'SESSION1',
					items: { '0': 'First choice', '1': 'Second choice' }
				}, { status: 300 });
			}),
			http.post('https://api.zotero.org/users/1/items', async ({ request }) => {
				const items = await request.json();
				expect(items).toHaveLength(1);
				expect(items[0].ISBN).toBe('9780312558062');
				hasBeenCreated = true;
				return HttpResponse.json(responseAddByIdentifier);
			}),
			http.get('https://api.zotero.org/itemTypeCreatorTypes', () => {
				return HttpResponse.json(itemTypeCreatorTypesBook);
			}),
			http.get('https://api.zotero.org/itemTypeFields', () => {
				return HttpResponse.json(itemTypeFieldsBook);
			}),
		);

		const input = screen.getByRole('textbox',
			{ name: 'Enter a URL, ISBNs, DOIs, PMIDs, arXiv IDs, or ADS Bibcodes to add to your library:' }
		);

		await userEvent.type(
			input, 'https://example.com/books{enter}', { skipClick: true }
		);
		await waitForPosition();

		await screen.findByText('First choice');
		await userEvent.click(screen.getByRole('button', { name: 'Select All' }));
		await userEvent.click(screen.getByRole('button', { name: 'Add 2 Items' }));
		await waitForPosition();
		await screen.findByRole('row', { name: 'Hachiko waits' });

		expect(sessionRequest).toEqual({
			items: { '0': 'First choice', '1': 'Second choice' },
			url: 'https://example.com/books',
			session: 'SESSION1'
		});
		expect(hasBeenCreated).toBe(true);
	});

	test('Show the server message when a URL selection is rejected', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		await userEvent.click(screen.getByRole('button', { name: 'Add By Identifier' }));
		await waitForPosition();

		let hasBeenCreated = false;

		server.use(
			http.post('https://localhost/translate/web', async ({ request }) => {
				if (request.headers.get('content-type').startsWith('application/json')) {
					return HttpResponse.text('Items specified do not match items available', { status: 409 });
				}
				return HttpResponse.json({
					url: 'https://example.com/books',
					session: 'SESSION1',
					items: { '0': 'First choice', '1': 'Second choice' }
				}, { status: 300 });
			}),
			http.post('https://api.zotero.org/users/1/items', () => {
				hasBeenCreated = true;
				return HttpResponse.json([]);
			}),
		);

		const input = screen.getByRole('textbox',
			{ name: 'Enter a URL, ISBNs, DOIs, PMIDs, arXiv IDs, or ADS Bibcodes to add to your library:' }
		);

		await userEvent.type(
			input, 'https://example.com/books{enter}', { skipClick: true }
		);
		await waitForPosition();

		await screen.findByText('First choice');
		await userEvent.click(screen.getByRole('button', { name: 'Select All' }));
		await userEvent.click(screen.getByRole('button', { name: 'Add 2 Items' }));
		await waitForPosition();

		expect(await screen.findByText('Items specified do not match items available')).toBeInTheDocument();
		expect(hasBeenCreated).toBe(false);
	});

	test('Show a message when the translation server cannot be reached for an identifier', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		await userEvent.click(screen.getByRole('button', { name: 'Add By Identifier' }));
		await waitForPosition();

		server.use(
			http.post('https://localhost/translate/search', () => HttpResponse.error()),
		);

		const input = screen.getByRole('textbox',
			{ name: 'Enter a URL, ISBNs, DOIs, PMIDs, arXiv IDs, or ADS Bibcodes to add to your library:' }
		);

		await userEvent.type(
			input, '0312558066{enter}', { skipClick: true }
		);
		await waitForPosition();

		expect(await screen.findByText(
			'An error occurred while looking up the specified identifier. Please try again later.'
		)).toBeInTheDocument();
	});

	test('Show a message when the translation server cannot be reached for a URL', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		await userEvent.click(screen.getByRole('button', { name: 'Add By Identifier' }));
		await waitForPosition();

		server.use(
			http.post('https://localhost/translate/web', () => HttpResponse.error()),
		);

		const input = screen.getByRole('textbox',
			{ name: 'Enter a URL, ISBNs, DOIs, PMIDs, arXiv IDs, or ADS Bibcodes to add to your library:' }
		);

		await userEvent.type(
			input, 'https://example.com/books{enter}', { skipClick: true }
		);
		await waitForPosition();

		expect(await screen.findByText(
			'Unable to communicate with Zotero servers. Please check your connection and try again.'
		)).toBeInTheDocument();
		expect(screen.getByRole('dialog', { name: 'Add By Identifier' })).toBeInTheDocument();
	});

	test.each([
		[500, () => HttpResponse.text('Internal Server Error', { status: 500 }),
			'Zotero could not retrieve data from this URL. Please try again later.'],
		[501, () => HttpResponse.text('No translators available', { status: 501 }),
			'Zotero could not find any identifiers in your input. Please verify your input and try again.'],
		[504, () => HttpResponse.json({ message: 'Endpoint request timed out' }, { status: 504 }),
			'Zotero could not retrieve data from this URL. Please try again later.'],
	])('Show a message when the translation server responds with %i for a URL', async (_status, respond, expectedMessage) => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		await userEvent.click(screen.getByRole('button', { name: 'Add By Identifier' }));
		await waitForPosition();

		server.use(
			http.post('https://localhost/translate/web', respond),
		);

		const input = screen.getByRole('textbox',
			{ name: 'Enter a URL, ISBNs, DOIs, PMIDs, arXiv IDs, or ADS Bibcodes to add to your library:' }
		);

		await userEvent.type(
			input, 'https://example.com/books{enter}', { skipClick: true }
		);
		await waitForPosition();

		expect(await screen.findByText(expectedMessage)).toBeInTheDocument();
	});

	test('Show a message when importing a file in an unrecognized format', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		server.use(
			http.post('https://localhost/translate/import', () => HttpResponse.text('No suitable translators found', { status: 500 })),
		);

		const fileInput = screen.getAllByTitle('Import from a File (BibTeX, RIS, etc.)')
			.find(el => el.matches('input[type="file"]'));
		await userEvent.upload(fileInput, new File(['not a bibliography'], 'notes.txt', { type: 'text/plain' }));
		await waitForPosition();

		expect(await screen.findByText(
			'Zotero could not recognize the format of the provided data.'
		)).toBeInTheDocument();
	});

	test('Add item to a collection using modal', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		const addToCollectionBtn = screen.getByRole('button',
			{ name: 'Add To Collection' }
		);

		await userEvent.click(addToCollectionBtn);

		const dialog = screen.getByRole('dialog', { name: 'Select Collection' });
		expect(dialog).toBeInTheDocument();

		expect(getByRole(dialog, 'button', { name: 'Close Dialog' })).toBeInTheDocument();

		const myLibraryNode = getByRole(dialog, 'treeitem', { name: 'My Library' });
		await userEvent.click(getByRole(myLibraryNode, 'button', { name: 'Expand' }));

		// "Dogs" collection is disabled because current item is already in it
		expect(getByRole(dialog, 'treeitem',
			{ name: 'Dogs', expanded: false }
		)).toHaveAttribute('aria-disabled', 'true');

		// Add button is disabled because no collection is selected yet
		expect(getByRole(dialog, 'button',
			{ name: 'Add' }
		)).toBeDisabled();

		const musicNode = getByRole(dialog, 'treeitem', { name: 'Music' });
		await userEvent.click(musicNode);

		const addBtn = getByRole(dialog, 'button',{ name: 'Add' });
		expect(addBtn).toBeEnabled();

		let hasBeenUpdated = false;

		server.use(
			http.post('https://api.zotero.org/users/1/items', async ({request}) => {
				const items = await request.json();
				expect(items[0].key).toBe('VR82JUX8');
				expect(items[0].collections).toEqual(["WTTJ2J56", "4VM2BFHN"]);

				hasBeenUpdated = true;
				return HttpResponse.json(responseAddItemToCollections);
			})
		);

		await userEvent.click(addBtn);
		expect(hasBeenUpdated).toBe(true);
	});

	test('Remove item from a colection using toolbar button', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		const grid = screen.getByRole('grid', { name: 'items' });
		const gridBody = getByRole(grid, 'rowgroup');

		expect(getAllByRole(gridBody, 'row')).toHaveLength(7);

		let hasBeenPosted = false;

		server.use(
			http.get('https://api.zotero.org/items/new', ({request}) => {
				const url = new URL(request.url);
				const itemKey = url.searchParams.get('itemType');
				expect(itemKey).toBe('note');
				return HttpResponse.json(newItemNote);
			}),
			http.post('https://api.zotero.org/users/1/items', async ({request}) => {
				const items = await request.json();
				expect(items[0].key).toEqual('VR82JUX8');
				expect(items[0].collections).toEqual([]);
				hasBeenPosted = true;
				return HttpResponse.json(testUserRemoveItemFromCollection);
			}),
		);

		const removeFromCollectionBtn = screen.getByRole('button',
			{ name: 'Remove From Collection' }
		);

		await userEvent.click(removeFromCollectionBtn);
		expect(hasBeenPosted).toBe(true);
		await waitFor(() => expect(getAllByRole(gridBody, 'row')).toHaveLength(6));
	});

	test('Trash item using toolbar button', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		const grid = screen.getByRole('grid', { name: 'items' });
		const gridBody = getByRole(grid, 'rowgroup');

		expect(getAllByRole(gridBody, 'row')).toHaveLength(7);

		let hasBeenPosted = false;

		server.use(
			http.get('https://api.zotero.org/items/new', ({request}) => {
				const url = new URL(request.url);
				const itemKey = url.searchParams.get('itemType');
				expect(itemKey).toBe('note');
				return HttpResponse.json(newItemNote);
			}),
			http.post('https://api.zotero.org/users/1/items', async ({request}) => {
				const items = await request.json();
				expect(items[0].key).toEqual('VR82JUX8');
				expect(items[0].deleted).toEqual(1);
				hasBeenPosted = true;
				return HttpResponse.json(testUserTrashItem);
			}),
		);

		const trashBtn = screen.getByRole('button',
			{ name: 'Move To Trash' }
		);

		await userEvent.click(trashBtn);
		expect(hasBeenPosted).toBe(true);
		await waitFor(() => expect(getAllByRole(gridBody, 'row')).toHaveLength(6));
	});

	test('Duplicate item using toolbar button', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		expect(screen.getByRole('row', { name: 'Effects of diet restriction on life span and age-related changes in dogs' })).toBeInTheDocument();

		const toolbar = screen.getByRole('toolbar', { name: 'items toolbar' });

		const moreBtn = getByRole(toolbar, 'button', { name: 'More' });
		await userEvent.click(moreBtn);
		await waitForPosition();

		// menu should be open
		expect(getByRole(toolbar, 'button',
			{ name: 'More', expanded: true })
		).toBeInTheDocument();

		let hasBeenPosted = false;

		server.use(
			http.post('https://api.zotero.org/users/1/items', async ({request}) => {
				const items = await request.json();
				expect(items[0].title).toEqual('Effects of diet restriction on life span and age-related changes in dogs');
				expect(items[0].collections).toEqual(['WTTJ2J56']);
				hasBeenPosted = true;
				return HttpResponse.json(testUserDuplicateItem);
			})
		);

		const duplicateOpt = screen.getByRole('menuitem', { name: 'Duplicate Item' });

		await userEvent.click(duplicateOpt);
		expect(hasBeenPosted).toBe(true);
		await waitFor(() => expect(screen.getAllByRole('row', { name: 'Effects of diet restriction on life span and age-related changes in dogs' })).toHaveLength(2));
	});

	test('Renders formatted titles in the items list', async () => {
		window.jsdom.reconfigure({ url: 'http://localhost/testuser/collections/5PB9WKTC/items/MNRM7HER/collection' });
		renderWithProviders(<MainZotero />, { preloadedState: formattingState });
		await waitForPosition();
		expect(screen.getByRole('grid', { name: 'items' })).toBeInTheDocument();
		const grid = screen.getByRole('grid', { name: 'items' });
		const gridBody = getByRole(grid, 'rowgroup');
		expect(getAllByRole(gridBody, 'row')).toHaveLength(10);

		const row1 = getByRole(gridBody, 'row', { name: 'has subscript and superscript' });
		expect(row1.innerHTML).toEqual(expect.stringContaining('has <sub>subscript</sub> and <sup>superscript</sup>'));

		const row2 = getByRole(gridBody, 'row', { name: 'has small-caps' });
		expect(row2.innerHTML).toEqual(expect.stringContaining('has <span style="font-variant: small-caps;">small-caps</span>'));

		const row3 = getByRole(gridBody, 'row', { name: 'has nocase span' });
		expect(row3.innerHTML).toEqual(expect.stringContaining('has <span>nocase</span> span'));

		const row4 = getByRole(gridBody, 'row', { name: 'has nested not bold' });
		expect(row4.innerHTML).toEqual(expect.stringContaining('<span>has <b>nested <b style="font-weight: normal;">not</b> bold</b></span>'));

		const row5 = getByRole(gridBody, 'row', { name: 'everything nested' });
		expect(row5.innerHTML).toEqual(expect.stringContaining('everything <i><b><sub><sup><span style="font-variant: small-caps;">nested</span></sup></sub></b></i>'));

		const row6 = getByRole(gridBody, 'row', { name: '<span class="test">random</span> class names not allowed' });
		expect(row6.innerHTML).toEqual(expect.stringContaining('&lt;span class="test"&gt;random&lt;/span&gt; class names not allowed'));

		const row7 = getByRole(gridBody, 'row', { name: '<button onclick="javascript:alert(\'hello\')">js</button> not allowed' });
		expect(row7.innerHTML).toEqual(expect.stringContaining('&lt;button onclick="javascript:alert(\'hello\')"&gt;js&lt;/button&gt; not allowed'));

		const row8 = getByRole(gridBody, 'row', { name: 'bold and italic' });
		expect(row8.innerHTML).toEqual(expect.stringContaining('<b>bold</b> and <i>italic</i>'));

		const row9 = getByRole(gridBody, 'row', { name: '<a href="http://zotero.org">links</a> not allowed' });
		expect(row9.innerHTML).toEqual(expect.stringContaining('&lt;a href="http://zotero.org"&gt;links&lt;/a&gt; <b>not</b> allowed'));
	});

	test("Renders correctly ordered tag color swatches in the items list", async () => {
		window.jsdom.reconfigure({ url: 'http://localhost/testuser' });
		const user = userEvent.setup();
		renderWithProviders(<MainZotero />, { preloadedState: libraryViewState });
		await waitForPosition();

		// derived data for current view is already present in fixture so we need to "fetch" different view to test this feature
		server.use(
			http.get('https://api.zotero.org/users/1/items/top/tags', () => {
				return HttpResponse.json(testUserSearchResultsTags, {
					headers: { 'Total-Results': testUserSearchResultsTags.length }
				});
			}),
			http.get('https://api.zotero.org/users/1/items/top', () => {
				return HttpResponse.json(testUserSearchResults, {
					headers: { 'Total-Results': testUserSearchResults.length }
				});
			})
		);

		const searchBox = screen.getByRole('searchbox', { name: 'Title, Creator, Year' });
		await user.type(searchBox, 'pathfinding');

		await waitFor(() => expect(searchBox).toHaveValue('pathfinding'));

		const row = screen.getByRole('row', { name: 'A*-based pathfinding in modern computer games' });
		const violetSwatch = getAllByRole(row, 'img', { name: 'violet circle icon' })[0]; // position 1
		const greenSwatch = getAllByRole(row, 'img', { name: 'green circle icon' })[0]; // position 2

		// https://developer.mozilla.org/en-US/docs/Web/API/Node/compareDocumentPosition#node.document_position_following
		// otherNode follows the node, i.e. greenSwatch follows violetSwatch
		expect(violetSwatch.compareDocumentPosition(greenSwatch) & Node.DOCUMENT_POSITION_FOLLOWING).toBeGreaterThan(0);
	});

	test("Includes emoji from non-colored tags in the items list", async () => {
		window.jsdom.reconfigure({ url: 'http://localhost/testuser' });
		const user = userEvent.setup();
		renderWithProviders(<MainZotero />, { preloadedState: libraryViewState });
		await waitForPosition();

		// derived data for current view is already present in fixture so we need to "fetch" different view to test this feature
		server.use(
			http.get('https://api.zotero.org/users/1/collections/9WZDZ7YA/items/top/tags', () => {
				return HttpResponse.json(testUserItemsGoldenTags, {
					headers: { 'Total-Results': testUserItemsGoldenTags.length }
				});
			}),
			http.get('https://api.zotero.org/users/1/collections/9WZDZ7YA/items/top', () => {
				return HttpResponse.json(testUserItemsGolden, {
					headers: { 'Total-Results': testUserItemsGolden.length }
				});
			})
		);

		await user.click(getByRole(screen.getByRole('treeitem', { name: 'Dogs' }), 'button', { name: 'Expand' }));
		await user.click(screen.getByRole('treeitem', { name: 'Goldens' }));

		await waitFor(() => expect(screen.getByText('5 items in this view')).toBeInTheDocument());

		const row = screen.getByRole('row', { name: 'Retriever' });
		expect(getByText(row, '🐕')).toBeInTheDocument();
	});

	test("Loads items around the item from the URL", async () => {
		let counter = 0;
		server.use(
			http.get('https://api.zotero.org/users/475425/settings/tagColors', () => {
				return HttpResponse.json({ "version": 1, "value": [{ "name": "green", "color": "#00FF00" }, { "name": "violet", "color": "#8A2BE2" }] });
			}),
			http.get('https://api.zotero.org/users/475425/collections', async () => {
				return HttpResponse.json([], {
					headers: { 'Total-Results': '0' },
				});
			}),
			http.get('https://api.zotero.org/users/475425/items', ({ request }) => {
				const url = new URL(request.url);
				const itemKey = url.searchParams.get('itemKey');
				expect(itemKey).toBe('QWERTY12');
				return HttpResponse.json([{ "key": "QWERTY12", "version": 1, itemType: "book", title: "", creators: [] }]);
			}),
			http.get('https://api.zotero.org/users/475425/items/top', ({ request }) => {
				const url = new URL(request.url);
				const format = url.searchParams.get('format');

				if(counter === 0) {
					// First request to items should be for keys, return 5000 + QWERTY12
					expect(format).toBe('keys');
					const arr = Array.from({ length: 5000 }, (_, i) => `ABCD${String(i + 1).padStart(4, '0')}`);
					arr.splice(1489, 0, 'QWERTY12');
					counter++;
					return HttpResponse.text(arr.join('\n'), {
						headers: { 'Total-Results': '5001', 'Content-Type': 'text/plain' },
					});
				} else {
					// Second request to items should be for json, starting around where the item was found
					expect(format).toBe('json');
					expect(parseInt(url.searchParams.get('start'))).toBeGreaterThan(1400);
					counter++;
					return HttpResponse.json(testUserItemsGolden, {
						headers: {
							'Total-Results': '5001',
						},
					});
				}
			}),
			http.get('https://api.zotero.org/users/475425/items/top/tags', () => {
				return HttpResponse.json([], {
					headers: {
						'Total-Results': '0',
					},
				});
			})
		);

		window.jsdom.reconfigure({ url: 'http://localhost/testuser/items/QWERTY12/library' });
		renderWithProviders(<MainZotero />, { preloadedState: minimalState });
		await waitForPosition();
		// Ensure that we fetched items twice: first keys, then json.
		await waitFor(() => expect(counter).toBeGreaterThan(1), { timeout: 3000 });
	});
});

