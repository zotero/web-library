import { generateTestItems, makePaginatedHandler } from './fixed-state-server.js';

export const TRASH_ITEMS_PATH = '/api/users/1/items/trash';
const FIXTURE_TRASHED_COLLECTION_KEY = 'Z7B4P73I';

// Items titled "Trash Item 000", "Trash Item 001" and so on, i.e. in ascending title order
export function generateTrashItems(count) {
	return generateTestItems(count, { keyPrefix: 'TRSH', titlePrefix: 'Trash Item' })
		.map(item => ({ ...item, data: { ...item.data, deleted: 1 } }));
}

// "Name 00", "Name 01" and so on
export function getNumberedNames(name, count) {
	return Array.from({ length: count }, (_, index) => `${name} ${String(index).padStart(2, '0')}`);
}

// For a trash fixture: replaces the trashed collection with one per name and drops the trashed
// items, so that these are fetched from the server.
export function withDeletedCollections(names) {
	return {
		patchState: state => {
			const library = state.libraries.u1;
			const template = library.dataObjects[FIXTURE_TRASHED_COLLECTION_KEY];
			const collections = names.map((name, index) => {
				const key = `DELC${String(index).padStart(4, '0')}`;
				return { ...template, key, name, '@@derived@@': { ...template['@@derived@@'], key, title: name } };
			});
			for(const objects of [library.items, library.dataObjects]) {
				delete objects[FIXTURE_TRASHED_COLLECTION_KEY];
				for(const collection of collections) {
					objects[collection.key] = collection;
				}
			}
			library.collections.keys = [
				...library.collections.keys.filter(key => key !== FIXTURE_TRASHED_COLLECTION_KEY),
				...collections.map(collection => collection.key),
			];
			library.collections.totalResults = library.collections.keys.length;
			library.itemsTrash = {};
			library.itemsAndCollectionsTrash = {};
			return state;
		}
	};
}

// Serves `items`, given in ascending order, in the direction requested. With a `gate`, every
// page but the first is held until gate.release() is called (see makeGate).
export function makeTrashItemsHandler(items, { gate = null } = {}) {
	const handlers = {
		asc: makePaginatedHandler(TRASH_ITEMS_PATH, items),
		desc: makePaginatedHandler(TRASH_ITEMS_PATH, [...items].reverse()),
	};
	return (req, resp) => {
		const { pathname, searchParams } = new URL(req.url, 'http://localhost');
		if(pathname !== TRASH_ITEMS_PATH) {
			return false;
		}
		const respond = () => handlers[searchParams.get('direction') ?? 'asc'](req, resp);
		if(gate && req.method === 'GET' && searchParams.get('start') !== '0') {
			gate.ready.then(respond);
			return true;
		}
		return respond();
	};
}

export function recordTrashItemsRequests(page) {
	const requests = [];
	page.on('request', request => {
		const url = new URL(request.url());
		if(request.method() === 'GET' && url.pathname === TRASH_ITEMS_PATH) {
			requests.push({ start: Number(url.searchParams.get('start')), limit: Number(url.searchParams.get('limit')) });
		}
	});
	return requests;
}

// Consecutive pages of `pageSize` items from `start`, as many as there are `requests`
export function getConsecutivePages(requests, start, pageSize) {
	return requests.map((_, index) => ({ start: start + index * pageSize, limit: pageSize }));
}
