/*
* @jest-environment ./test/utils/zotero-env.js
*/

import '@testing-library/jest-dom';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { fireEvent, screen, getAllByRole, getByRole, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from './utils/render';
import { JSONtoState } from './utils/state';
import { MainZotero } from '../src/js/component/main';
import { applyAdditionalJestTweaks, waitForPosition } from './utils/common';
import { setupMSWLifecycle } from './utils/msw-lifecycle';
import { makeSuccessResponse } from './utils/response';
import stateRaw from './fixtures/state/desktop-test-user-item-view.json';
import testUserUpdateDateDMY from './fixtures/response/test-user-update-date-dmy.json';
import testUserUpdateDateMDY from './fixtures/response/test-user-update-date-mdy.json';
import testUserUpdateItemType from './fixtures/response/test-user-update-item-type.json';

const state = JSONtoState(stateRaw);

const makeStateWithURL = url => {
	const raw = JSON.parse(JSON.stringify(stateRaw));
	raw.libraries.u1.items.VR82JUX8.url = url;
	raw.libraries.u1.dataObjects.VR82JUX8.url = url;
	return JSONtoState(raw);
};

describe('Item info', () => {
	const handlers = [];
	const server = setupServer(...handlers)
	applyAdditionalJestTweaks();
	setupMSWLifecycle(server);

	beforeEach(() => {
		delete window.location;
		window.jsdom.reconfigure({ url: 'http://localhost/testuser/collections/WTTJ2J56/items/VR82JUX8/item-details' });;
	});

	test('Displays fields with accessible names', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		const user = userEvent.setup();

		const titleField = screen.getByRole('textbox', { name: 'Title' });

		expect(titleField).toHaveTextContent('Effects of diet restriction on life span and age-related changes in dogs');
		await user.click(titleField);
		expect(await screen.findByRole('textbox', { name: 'Title' })).toHaveFocus();
		expect(await screen.findByRole('textbox',
			{ name: 'Title' })
		).toHaveValue('Effects of diet restriction on life span and age-related changes in dogs');
		expect(screen.getAllByRole('listitem', { name: 'Author' })).toHaveLength(10);
		expect(screen.getByRole('textbox',
			{ name: 'Publication' })
		).toHaveTextContent('Journal of the American Veterinary Medical Association');
		expect(screen.getByRole('textbox', { name: 'Series' })).toBeInTheDocument();
		expect(screen.getByRole('textbox', { name: 'Abstract' })).toBeInTheDocument();
	});

	test('Links the URL field to an http(s) URL', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: makeStateWithURL('example.com/article') });
		await waitForPosition();

		expect(screen.getByRole('link', { name: 'URL' })).toHaveAttribute('href', 'http://example.com/article');
	});

	test.each([
		'zotero://select/library/items/VR82JUX8',
		'javascript:alert(1)',
		'mailto:a@example.com',
	])('Does not link the URL field to %p', async url => {
		renderWithProviders(<MainZotero />, { preloadedState: makeStateWithURL(url) });
		await waitForPosition();

		expect(screen.getByRole('textbox', { name: 'URL' })).toHaveTextContent(url);
		expect(screen.queryByRole('link', { name: 'URL' })).not.toBeInTheDocument();
	});

	test('It parses date as dmy in the UK', async () => {
		jest.spyOn(window.navigator, 'language', 'get').mockReturnValue('en-GB');
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		const user = userEvent.setup();

		await user.click(screen.getByRole('textbox', { name: 'Date' }));
		expect(await screen.findByRole('textbox', { name: 'Date' })).toHaveFocus();

		let hasBeenPosted = false;
		server.use(
			http.post('https://api.zotero.org/users/1/items', async ({request}) => {
				const items = await request.json();
				expect(items[0].key).toBe('VR82JUX8');
				expect(items[0].date).toBe('2021-10-04');
				hasBeenPosted = true;
				return HttpResponse.json(testUserUpdateDateDMY);
			}),
		);

		await user.type(
			screen.getByRole('textbox', { name: 'Date' }),
			'04/10/21{enter}', { skipClick: true }
		);

		await waitFor(() => expect(screen.getByRole('textbox',
			{ name: 'Date' })
		).toHaveTextContent('2021-10-04'));

		expect(hasBeenPosted).toBe(true);
	});

	test('It parses date as mdy in the US', async () => {
		expect(window.navigator.language).toBe('en-US');
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		const user = userEvent.setup();

		await user.click(screen.getByRole('textbox', { name: 'Date' }));
		expect(await screen.findByRole('textbox', { name: 'Date' })).toHaveFocus();

		let hasBeenPosted = false;
		server.use(
			http.post('https://api.zotero.org/users/1/items', async ({request}) => {
				const items = await request.json();
				expect(items[0].key).toBe('VR82JUX8');
				expect(items[0].date).toBe('2021-04-10');
				hasBeenPosted = true;
				return HttpResponse.json(testUserUpdateDateMDY);
			}),
		);

		await user.type(
			screen.getByRole('textbox', { name: 'Date' }),
			'04/10/21{enter}', { skipClick: true }
		);

		await waitFor(() => expect(screen.getByRole('textbox',
			{ name: 'Date' })
		).toHaveTextContent('2021-04-10'));

		expect(hasBeenPosted).toBe(true);
	});

	test('It understands month names in the date field', async () => {
		expect(window.navigator.language).toBe('en-US');
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		const user = userEvent.setup();

		await user.click(screen.getByRole('textbox', { name: 'Date' }));
		expect(await screen.findByRole('textbox', { name: 'Date' })).toHaveFocus();

		let hasBeenPosted = false;
		server.use(
			http.post('https://api.zotero.org/users/1/items', async ({request}) => {
				const items = await request.json();
				expect(items[0].key).toBe('VR82JUX8');
				expect(items[0].date).toBe('2021-04-10');
				hasBeenPosted = true;
				return HttpResponse.json(testUserUpdateDateMDY);
			}),
		);

		//@TODO: day suiffixes, e.g. April 10th, 2021 should also work
		await user.type(
			screen.getByRole('textbox', { name: 'Date' }),
			'April 10, 2021', { skipClick: true }
		);

		expect(await screen.findByText('mdy')).toBeInTheDocument();
		await user.type(screen.getByRole('textbox', { name: 'Date' }) , '{enter}');
		await waitFor(() => expect(screen.queryByText('mdy')).not.toBeInTheDocument());

		await waitFor(() => expect(screen.getByRole('textbox',
			{ name: 'Date' })
		).toHaveTextContent('2021-04-10'));

		expect(hasBeenPosted).toBe(true);
	});

	test('It understands month names in polish in the date field', async () => {
		jest.spyOn(window.navigator, 'language', 'get').mockReturnValue('pl-PL');
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		const user = userEvent.setup();

		await user.click(screen.getByRole('textbox', { name: 'Date' }));
		expect(await screen.findByRole('textbox', { name: 'Date' })).toHaveFocus();

		let hasBeenPosted = false;
		server.use(
			http.post('https://api.zotero.org/users/1/items', async ({request}) => {
				const items = await request.json();
				expect(items[0].key).toBe('VR82JUX8');
				expect(items[0].date).toBe('2021-10-04');
				hasBeenPosted = true;
				return HttpResponse.json(testUserUpdateDateDMY);
			}),
		);

		//@TODO: day suiffixes, e.g. "4ty Październik 2021" should also work
		await user.type(
			screen.getByRole('textbox', { name: 'Date' }),
			'4 Październik 2021', { skipClick: true }
		);

		expect(await screen.findByText('dmy')).toBeInTheDocument();
		await user.type(screen.getByRole('textbox', { name: 'Date' }), '{enter}');
		await waitFor(() => expect(screen.queryByText('dmy')).not.toBeInTheDocument());
		await waitFor(() => expect(screen.getByRole('textbox',
			{ name: 'Date' })
		).toHaveTextContent('2021-10-04'));

		expect(hasBeenPosted).toBe(true);
	});

	test.each([
		'1995-1996',
		'circa 1995',
		'2004-06~',
		'-429',
		'1000-900 BCE',
		'"May 2021"',
		'January 20BC',
		'March 15, 44 BC',
	])('It saves date %s as typed', async (date) => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		const user = userEvent.setup();

		await user.click(screen.getByRole('textbox', { name: 'Date' }));
		expect(await screen.findByRole('textbox', { name: 'Date' })).toHaveFocus();

		let hasBeenPosted = false;
		server.use(
			http.post('https://api.zotero.org/users/1/items', async ({request}) => {
				const items = await request.json();
				expect(items[0].key).toBe('VR82JUX8');
				expect(items[0].date).toBe(date);
				hasBeenPosted = true;
				return HttpResponse.json(makeSuccessResponse(['VR82JUX8'], state.libraries.u1.dataObjects, 375, { date }));
			}),
		);

		await user.type(
			screen.getByRole('textbox', { name: 'Date' }),
			`${date}{enter}`, { skipClick: true }
		);

		await waitFor(() => expect(screen.getByRole('textbox',
			{ name: 'Date' })
		).toHaveTextContent(date));

		expect(hasBeenPosted).toBe(true);
	});

	test('It should display valid item types, sorted by label', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		const user = userEvent.setup();

		const itemTypeCombo = screen.getByRole('combobox', { name: 'Item Type' });
		await user.click(itemTypeCombo);
		const itemTypeListbox = screen.getByRole('listbox', { name: 'Item Type' });
		const bookOpt = getByRole(itemTypeListbox, 'option', { name: 'Book' });
		const journalArticleOpt = getByRole(itemTypeListbox, 'option', { name: 'Journal Article' });
		const patentOpt = getByRole(itemTypeListbox, 'option', { name: 'Patent' });
		const softwareOpt = getByRole(itemTypeListbox, 'option', { name: 'Software' });
		expect(bookOpt).toBeInTheDocument();
		expect(journalArticleOpt).toBeInTheDocument();
		expect(patentOpt).toBeInTheDocument();
		expect(softwareOpt).toBeInTheDocument();
		expect(bookOpt.compareDocumentPosition(journalArticleOpt) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
		expect(journalArticleOpt.compareDocumentPosition(patentOpt) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
		expect(patentOpt.compareDocumentPosition(softwareOpt) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
	});

	test('It should use base-type-mappings when changing item types', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		const user = userEvent.setup();
		let hasBeenPosted = false

		expect(await screen.findByRole('textbox',
			{ name: 'Publication' })
		).toHaveTextContent('Journal of the American Veterinary Medical Association');

		server.use(
			http.post('https://api.zotero.org/users/1/items', async ({request}) => {
				const items = await request.json();
				expect(items[0].key).toBe('VR82JUX8');
				expect(items[0].itemType).toBe('radioBroadcast');
				expect(items[0].programTitle).toBe('Journal of the American Veterinary Medical Association');
				hasBeenPosted = true;
				return HttpResponse.json(testUserUpdateItemType);
			}),
		);

		const inputTypeCombo = screen.getByRole('combobox', { name: 'Item Type' });
		await user.click(inputTypeCombo);
		await user.selectOptions(screen.getByRole('listbox', { name: 'Item Type' }), 'Radio Broadcast');

		expect(await screen.findByRole('textbox',
			{ name: 'Program Title' })
		).toHaveTextContent('Journal of the American Veterinary Medical Association');
		expect(screen.queryByRole('textbox', { name: 'Publication' })).not.toBeInTheDocument();
		expect(hasBeenPosted).toBe(true);
	});

	test("Patch an item and update date modified", async () => {
		let hasBeenPatched = false;
		const user = userEvent.setup();
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		server.use(
			http.patch('https://api.zotero.org/users/1/items/VR82JUX8', async ({ request }) => {
				const item = await request.json();
				expect(item.title).toBe('updated title');
				hasBeenPatched = true;
				return new HttpResponse(null, { status: 204 });
			}),
		);

		const titleField = screen.getByRole('textbox', { name: 'Title' });
		expect(titleField).toHaveTextContent('Effects of diet restriction on life span and age-related changes in dogs');

		let expectedDate = new Date().toLocaleString(window.navigator.language);

		await user.click(screen.getByRole('textbox', { name: 'Title' }));
		expect(await screen.findByRole('textbox', { name: 'Title' })).toHaveFocus();
		await user.type(
			screen.getByRole('textbox', { name: 'Title' }),
			'updated title{enter}', { skipClick: true }
		);

		await waitFor(() => expect(screen.getByRole('textbox',
			{ name: 'Title' })
		).toHaveTextContent('updated title'));
		await waitFor(() => expect(screen.getByRole('textbox',
			{ name: 'Date Modified' })
		).toHaveTextContent(new RegExp(`^${expectedDate.split(',')[0]}`)));
		expect(hasBeenPatched).toBe(true);
	});

	test('Ignores Enter and Escape that drive an input method composition', async () => {
		let patchedTitle = null;
		const user = userEvent.setup();
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		server.use(
			http.patch('https://api.zotero.org/users/1/items/VR82JUX8', async ({ request }) => {
				patchedTitle = (await request.json()).title;
				return new HttpResponse(null, { status: 204 });
			}),
		);

		await user.click(screen.getByRole('textbox', { name: 'Title' }));
		const titleInput = await screen.findByRole('textbox', { name: 'Title' });
		expect(titleInput).toHaveFocus();
		await user.clear(titleInput);
		await user.type(titleInput, '寿命', { skipClick: true });

		// Chrome and Firefox report keys that confirm or cancel a composition with isComposing
		fireEvent.keyDown(titleInput, { key: 'Enter', keyCode: 229, isComposing: true });
		fireEvent.keyDown(titleInput, { key: 'Escape', keyCode: 229, isComposing: true });
		// Safari reports the confirming Enter after the composition has ended, but with keyCode 229
		fireEvent.keyDown(titleInput, { key: 'Enter', keyCode: 229 });
		await waitForPosition();

		expect(titleInput).toHaveFocus();
		expect(titleInput).toHaveValue('寿命');
		expect(patchedTitle).toBeNull();

		await user.keyboard('{Enter}');
		await waitFor(() => expect(patchedTitle).toBe('寿命'));
	});

	test('It should update creator types after changing the item type', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		const user = userEvent.setup();

		server.use(
			http.post('https://api.zotero.org/users/1/items', async ({ request }) => {
				const items = await request.json();
				expect(items[0].key).toBe('VR82JUX8');
				expect(items[0].itemType).toBe('radioBroadcast');
				return HttpResponse.json(testUserUpdateItemType);
			}),
		);

		const mapNodesToLabels = nodes => nodes.map(node => node.textContent);
		expect(screen.queryByRole('textbox', { name: 'Program Title' })).not.toBeInTheDocument();

		let firstAuthorTypeCombo = screen.getAllByRole('combobox', { name: 'Creator Type' })[0];
		await user.click(firstAuthorTypeCombo);

		screen

		expect(mapNodesToLabels(getAllByRole(screen.getByRole('listbox', { name: 'Creator Type' }), 'option'))).toEqual(expect.arrayContaining([
			'Author',
			'Contributor',
			'Editor',
			'Translator',
			'Reviewed Author',
			'Move Down'
		]));

		const itemTypeCombo = screen.getByRole('combobox', { name: 'Item Type' });
		await user.click(itemTypeCombo);
		await user.selectOptions(screen.getByRole('listbox', { name: 'Item Type' }), 'Radio Broadcast');

		await waitFor(() => expect(screen.getByRole('textbox', { name: 'Program Title' })).toBeInTheDocument());
		const expectedAuthorTypes = ['Director','Scriptwriter','Producer','Cast Member','Contributor','Guest',];

		firstAuthorTypeCombo = screen.getAllByRole('combobox', { name: 'Creator Type' })[0];
		await user.click(firstAuthorTypeCombo);
		expect(mapNodesToLabels(getAllByRole(screen.getByRole('listbox', { name: 'Creator Type' }), 'option'))).toEqual(expect.arrayContaining([...expectedAuthorTypes, 'Move Down']));

		const secondAuthorTypeCombo = screen.getAllByRole('combobox', { name: 'Creator Type' })[1];
		await user.click(secondAuthorTypeCombo);
		expect(mapNodesToLabels(getAllByRole(screen.getByRole('listbox', { name: 'Creator Type' }), 'option'))).toEqual(expect.arrayContaining([...expectedAuthorTypes, 'Move Up', 'Move Down']));

		const lastAuthorTypeCombo = screen.getAllByRole('combobox', { name: 'Creator Type' })[9];
		await user.click(lastAuthorTypeCombo);
		expect(mapNodesToLabels(getAllByRole(screen.getByRole('listbox', { name: 'Creator Type' }), 'option'))).toEqual(expect.arrayContaining([...expectedAuthorTypes, 'Move Up', 'Move to Top']));
	});
});
