/*
* @jest-environment ./test/utils/zotero-env.js
*/

import '@testing-library/jest-dom';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { findByRole, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getZotero } from 'web-common/zotero';
import schema from 'zotero-schema/schema.json';

import { renderWithProviders } from './utils/render';
import { MainZotero } from '../src/js/component/main';
import { applyAdditionalJestTweaks } from './utils/common';
import { setupMSWLifecycle } from './utils/msw-lifecycle';
import { setupStore } from '../src/js/store';
import { initialize, updateSchemaIfNewer } from '../src/js/actions/init';
import { schemaUpdateMiddleware } from '../src/js/middleware/schema-update';
import { RECEIVE_ADD_BY_IDENTIFIER, RECEIVE_CREATE_ITEMS, RECEIVE_LIBRARY_SETTINGS, RECEIVE_TOP_ITEMS, RECEIVE_UPDATE_ITEM,
	REQUEST_TOP_ITEMS } from '../src/js/constants/actions';
import minState from './fixtures/state/minimal.json';

applyAdditionalJestTweaks();

// The bundled schema with a `registryNumber` field added to journal articles
const makeSchemaWithNewField = version => {
	const newerSchema = JSON.parse(JSON.stringify(schema));
	newerSchema.version = version;
	newerSchema.itemTypes.find(({ itemType }) => itemType === 'journalArticle').fields.push({ field: 'registryNumber' });
	newerSchema.locales['en-US'].fields.registryNumber = 'Registry Number';
	return newerSchema;
};

// The bundled schema with a `clinicalTrial` item type added, whose `studyTitle` field maps to `title`
const makeSchemaWithNewItemType = version => {
	const newerSchema = JSON.parse(JSON.stringify(schema));
	newerSchema.version = version;
	newerSchema.itemTypes.push({
		itemType: 'clinicalTrial',
		fields: [{ field: 'studyTitle', baseField: 'title' }, { field: 'abstractNote' }],
		creatorTypes: [{ creatorType: 'author', primary: true }],
	});
	newerSchema.locales['en-US'].itemTypes.clinicalTrial = 'Clinical Trial';
	newerSchema.locales['en-US'].fields.studyTitle = 'Study Title';
	return newerSchema;
};

const makeJournalArticle = (data = {}) => ({
	key: 'ABCD2345',
	version: 1,
	itemType: 'journalArticle',
	title: 'A Registered Study',
	creators: [{ creatorType: 'author', firstName: 'Ann', lastName: 'Author' }],
	tags: [],
	collections: [],
	relations: {},
	dateAdded: '2024-01-01T00:00:00Z',
	dateModified: '2024-01-01T00:00:00Z',
	...data,
});

// An item of the item type that only `makeSchemaWithNewItemType` has
const makeClinicalTrial = (data = {}) => {
	const item = makeJournalArticle({ itemType: 'clinicalTrial', studyTitle: 'A Registered Study', ...data });
	delete item.title;
	return item;
};

// Stands in for the API client's response to a read, which read actions carry
const readResponse = { getResponseType: () => 'MultiReadResponse' };

const toApiResponse = item => ({
	key: item.key,
	version: item.version,
	library: { type: 'user', id: 475425, name: 'testuser', links: {} },
	links: {},
	meta: {},
	data: item,
});

describe('Schema update', () => {
	const server = setupServer();
	setupMSWLifecycle(server);
	let schemaRequests;

	const serveSchema = (makeResponse) => {
		server.use(http.get('https://api.zotero.org/schema', ({ request }) => {
			schemaRequests.push(request);
			return makeResponse();
		}));
	};

	beforeEach(() => {
		schemaRequests = [];
		delete window.location;
		window.jsdom.reconfigure({ url: 'http://localhost/testuser' });
		server.use(
			http.get('https://api.zotero.org/users/475425/settings/tagColors', () => HttpResponse.json({})),
			http.get('https://api.zotero.org/users/475425/collections', () => {
				return HttpResponse.json([], { headers: { 'Total-Results': '0' } });
			}),
			http.get('https://api.zotero.org/users/475425/items/top/tags', () => {
				return HttpResponse.json([], { headers: { 'Total-Results': '0' } });
			}),
		);
	});

	const serveTopItems = items => {
		server.use(http.get('https://api.zotero.org/users/475425/items/top', () => {
			return HttpResponse.json(items.map(toApiResponse), { headers: { 'Total-Results': String(items.length) } });
		}));
	};

	const openItem = async () => {
		renderWithProviders(<MainZotero />, { preloadedState: minState });
		const grid = await screen.findByRole('grid', { name: 'items' });
		await userEvent.click(await findByRole(grid, 'row', { name: /A Registered Study/ }));
		expect(await screen.findByRole('textbox', { name: 'Title' })).toHaveTextContent('A Registered Study');
	};

	test('Shows a field that only the API\'s newer schema has', async () => {
		serveTopItems([makeJournalArticle({ registryNumber: 'NCT00000001' })]);
		serveSchema(() => HttpResponse.json(makeSchemaWithNewField(schema.version + 1)));
		const fetchSpy = jest.spyOn(globalThis, 'fetch');

		await openItem();

		expect(await screen.findByRole('textbox', { name: 'Registry Number' })).toHaveTextContent('NCT00000001');
		expect(schemaRequests).toHaveLength(1);
		// revalidated rather than taken from the browser's cache
		const schemaFetch = fetchSpy.mock.calls.find(([url]) => new URL(url).pathname === '/schema');
		expect(schemaFetch[1]).toMatchObject({ cache: 'no-cache' });
		fetchSpy.mockRestore();
	});

	test('Shows the title of an item type that only the API\'s newer schema has', async () => {
		serveTopItems([makeClinicalTrial()]);
		serveSchema(() => HttpResponse.json(makeSchemaWithNewItemType(schema.version + 1)));

		renderWithProviders(<MainZotero />, { preloadedState: minState });
		const grid = await screen.findByRole('grid', { name: 'items' });

		expect(await findByRole(grid, 'row', { name: /A Registered Study/ })).toBeInTheDocument();
		expect(schemaRequests).toHaveLength(1);
	});

	test('Doesn\'t request the schema when every item matches the bundled schema', async () => {
		serveTopItems([makeJournalArticle()]);
		serveSchema(() => HttpResponse.json(makeSchemaWithNewField(schema.version + 1)));

		await openItem();

		expect(screen.getByRole('textbox', { name: 'Publication' })).toBeInTheDocument();
		expect(schemaRequests).toHaveLength(0);
	});

	describe('updateSchemaIfNewer', () => {
		const setupStoreWithBundledSchema = () => {
			const store = setupStore(minState);
			store.dispatch(initialize());
			return store;
		};

		test('Applies a newer schema to the item fields, the API requests and the Zotero shim', async () => {
			serveSchema(() => HttpResponse.json(makeSchemaWithNewField(schema.version + 1)));
			const store = setupStoreWithBundledSchema();

			await store.dispatch(updateSchemaIfNewer());

			const { meta, config } = store.getState();
			expect(meta.schema.version).toBe(schema.version + 1);
			expect(meta.itemTypeFields.journalArticle).toContainEqual({ field: 'registryNumber', localized: 'Registry Number' });
			expect(config.apiConfig.zoteroSchemaVersion).toBe(schema.version + 1);
			expect(getZotero().ItemFields.isValidForType('registryNumber', 'journalArticle')).toBe(true);
		});

		test('Recalculates the derived data of items already received', async () => {
			serveSchema(() => HttpResponse.json(makeSchemaWithNewItemType(schema.version + 1)));
			const store = setupStoreWithBundledSchema();
			store.dispatch({
				type: RECEIVE_LIBRARY_SETTINGS,
				libraryKey: 'u475425',
				settingsKey: 'tagColors',
				value: [{ name: 'Phase 3', color: '#FF6666' }],
			});
			store.dispatch({
				type: RECEIVE_TOP_ITEMS,
				libraryKey: 'u475425',
				items: [makeClinicalTrial({ tags: [{ tag: 'Phase 3' }] })],
				queryOptions: { start: 0, limit: 1 },
				totalResults: 1,
			});
			const receivedItem = store.getState().libraries.u475425.dataObjects.ABCD2345;
			expect(receivedItem[Symbol.for('derived')]).toMatchObject({ title: '', itemType: 'clinicalTrial' });

			await store.dispatch(updateSchemaIfNewer());

			const { dataObjects, items } = store.getState().libraries.u475425;
			expect(dataObjects.ABCD2345).not.toBe(receivedItem);
			expect(items).toBe(dataObjects);
			expect(dataObjects.ABCD2345[Symbol.for('derived')]).toMatchObject({
				title: 'A Registered Study', itemType: 'Clinical Trial', itemTypeRaw: 'clinicalTrial', colors: ['#FF6666']
			});
		});

		test('Keeps the schema in use when the API\'s isn\'t newer', async () => {
			serveSchema(() => HttpResponse.json(makeSchemaWithNewField(schema.version)));
			const store = setupStoreWithBundledSchema();

			await store.dispatch(updateSchemaIfNewer());

			const { meta } = store.getState();
			expect(meta.schema).toBe(schema);
			expect(meta.itemTypeFields.journalArticle.map(({ field }) => field)).not.toContain('registryNumber');
			expect(getZotero().ItemFields.isValidForType('registryNumber', 'journalArticle')).toBe(false);
		});

		test('Warns in the console without showing an error, keeping the schema in use', async () => {
			serveSchema(() => HttpResponse.json({}, { status: 400 }));
			const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
			const store = setupStoreWithBundledSchema();

			await store.dispatch(updateSchemaIfNewer());

			expect(store.getState().meta.schema).toBe(schema);
			expect(store.getState().errors).toEqual([]);
			expect(warnSpy).toHaveBeenCalledTimes(1);
			expect(warnSpy).toHaveBeenCalledWith(
				`Failed to fetch the latest schema, continuing with schema version ${schema.version}`,
				expect.objectContaining({ response: expect.objectContaining({ status: 400 }) })
			);
		});

		test('Requests the schema once per session', async () => {
			serveSchema(() => HttpResponse.json(makeSchemaWithNewField(schema.version)));
			const store = setupStoreWithBundledSchema();
			const receiveUnknownField = () => store.dispatch({
				type: RECEIVE_TOP_ITEMS,
				libraryKey: 'u475425',
				items: [makeJournalArticle({ registryNumber: 'NCT00000001' })],
				queryOptions: { start: 0, limit: 1 },
				totalResults: 1,
				response: readResponse,
			});

			receiveUnknownField();
			await waitFor(() => expect(schemaRequests).toHaveLength(1));
			receiveUnknownField();
			await new Promise(resolve => setTimeout(resolve, 50));

			expect(schemaRequests).toHaveLength(1);
		});
	});
});

describe('schemaUpdateMiddleware', () => {
	// Returns whether passing `action` through the middleware starts a schema update
	const startsSchemaUpdate = (action, meta = { schema }) => {
		const dispatch = jest.fn();
		schemaUpdateMiddleware({ getState: () => ({ meta }), dispatch })(() => {})(action);
		return dispatch.mock.calls.length > 0;
	};
	const receive = items => ({ type: RECEIVE_TOP_ITEMS, items, response: readResponse });

	test('Starts an update for an item type, field or creator type the schema doesn\'t have', () => {
		expect(startsSchemaUpdate(receive([makeJournalArticle({ itemType: 'clinicalTrial' })]))).toBe(true);
		expect(startsSchemaUpdate(receive([makeJournalArticle({ registryNumber: 'NCT00000001' })]))).toBe(true);
		expect(startsSchemaUpdate(receive([makeJournalArticle({ creators: [{ creatorType: 'sponsor', name: 'Sponsor' }] })]))).toBe(true);
	});

	test('Accepts fields valid for the item type, and properties of notes, attachments and annotations', () => {
		expect(startsSchemaUpdate(receive([makeJournalArticle({ DOI: '10.1000/1', deleted: 1, inPublications: true })]))).toBe(false);
		expect(startsSchemaUpdate(receive([{
			key: 'EFGH2345', version: 1, itemType: 'attachment', parentItem: 'ABCD2345', linkMode: 'imported_file',
			contentType: 'application/pdf', filename: 'study.pdf', md5: null, mtime: null, tags: [], relations: {},
		}]))).toBe(false);
		expect(startsSchemaUpdate(receive([{
			key: 'IJKL2345', version: 1, itemType: 'annotation', parentItem: 'EFGH2345', annotationType: 'highlight',
			annotationText: 'Text', annotationPosition: '{}', tags: [], relations: {},
		}]))).toBe(false);
	});

	test('Checks only items that the API returned for a read', () => {
		const unknownField = [makeJournalArticle({ registryNumber: 'NCT00000001' })];
		const writeResponse = { getResponseType: () => 'MultiWriteResponse' };
		// written items combine the sent data with the API's response
		expect(startsSchemaUpdate({ type: RECEIVE_CREATE_ITEMS, items: unknownField, response: writeResponse })).toBe(false);
		expect(startsSchemaUpdate({ type: RECEIVE_UPDATE_ITEM, item: unknownField[0], response: writeResponse })).toBe(false);
		// from the translation server
		expect(startsSchemaUpdate({ type: RECEIVE_ADD_BY_IDENTIFIER, items: unknownField, response: new Response() })).toBe(false);
		expect(startsSchemaUpdate({ type: REQUEST_TOP_ITEMS, items: unknownField })).toBe(false);
		expect(startsSchemaUpdate({ type: RECEIVE_TOP_ITEMS, items: ['ABCD2345'], response: readResponse })).toBe(false);
	});

	test('Starts at most one update, and only once a schema is loaded', () => {
		const unknownField = receive([makeJournalArticle({ registryNumber: 'NCT00000001' })]);
		expect(startsSchemaUpdate(unknownField, { schema, hasRequestedSchemaUpdate: true })).toBe(false);
		expect(startsSchemaUpdate(unknownField, {})).toBe(false);
	});
});
