import { BEGIN_STATUS, END_STATUS, ERROR_FETCH_SELECTED_ITEMS, SORT_ITEMS, REQUEST_ATTACHMENT_URL, RECEIVE_ATTACHMENT_URL, ERROR_ATTACHMENT_URL, QUERY_SECONDARY, SORT_ITEMS_SECONDARY } from '../constants/actions';
import api from 'zotero-api-client';
import { escapeBooleanSearches, extractItems, getApiForItems } from '../common/actions';
import { getItemKeysPath } from '../common/state';
import { get, getAbortController, getUniqueId, mapRelationsToItemKeys, splitIntoPages } from '../utils';
import { FETCH_SELECTED_ITEMS } from '../constants/status';
import { maxItemsPageSize } from '../constants/constants';
import columnProperties from '../constants/column-properties';
import { connectionIssues, requestTracker, requestWithBackoff, toggleModal } from '.';

const fetchItems = (
	type,
	queryConfig,
	queryOptions = {},
	overrides = {},
	requestId = null
) => {
	return async (dispatch, getState) => {
		const state = getState();
		const config = 'config' in overrides ? overrides.config : state.config;
		const { libraryKey } = 'current' in overrides ? overrides.current : state.current;
		const api = getApiForItems({ config, libraryKey }, type, queryConfig);
		const id = requestId || requestTracker.id++;
		const abortController = getAbortController();

		dispatch({
			type: `REQUEST_${type}`, id,
			libraryKey, ...queryConfig, queryOptions
		});

		if(abortController) {
			queryOptions['signal'] = abortController.signal;
			requestTracker[id] = abortController;
		}

		const makeRequest = async () => {
			const response = await api.get(escapeBooleanSearches(queryOptions, 'tag'));
			if(abortController?.signal.aborted) {
				// Aborted requests should reject the fetch promise, however real-world testing
				// shows this can execute. Throwing an error ensures this is handled correctly.
				throw new Error('aborted');
			}
			const items = extractItems(response, state);
			const totalResults = response.getTotalResults();
			const isFulltextReindexing = response.response?.headers?.get('Zotero-Full-Text-Reindexing') === '1';
			return { items, response, totalResults, isFulltextReindexing };
		}

		const payload = { libraryKey, ...queryConfig, queryOptions };
		return dispatch(requestWithBackoff(makeRequest, { id, type, payload }));
	}
}

const fetchTopItems = (queryOptions, overrides) => {
	return fetchItems('TOP_ITEMS', {}, queryOptions, overrides);
}

const fetchTrashItems = (queryOptions, overrides) => {
	return fetchItems('TRASH_ITEMS', {}, queryOptions, overrides);
}

const fetchPublicationsItems = (queryOptions, overrides) => {
	return fetchItems('PUBLICATIONS_ITEMS', {}, queryOptions, overrides);
}

const fetchItemsInCollection = (collectionKey, queryOptions, overrides) => {
	return fetchItems('ITEMS_IN_COLLECTION', { collectionKey }, queryOptions, overrides);
}

const fetchItemsQuery = (query, queryOptions, overrides) => {
	const { collectionKey = null, tag = null, q = null, qmode = null, isTrash,
		isMyPublications } = query;
	const queryConfig = { collectionKey, isTrash, isMyPublications };
	return fetchItems(
		'ITEMS_BY_QUERY', queryConfig, { ...queryOptions, tag, q, qmode }, overrides
	);
}

const fetchItemsSecondary = (query, queryOptions, overrides) => {
	const { collectionKey = null, tag = null, q = null, qmode = null, isTrash,
		isMyPublications } = query;
	const queryConfig = { collectionKey, isTrash, isMyPublications };
	return fetchItems(
		'ITEMS_SECONDARY', queryConfig, { ...queryOptions, tag, q, qmode }, overrides
	);
}

const fetchChildItems = (itemKey, queryOptions, overrides) => {
	return fetchItems('CHILD_ITEMS', { itemKey }, queryOptions, overrides);
}

const fetchItemsByKeys = (itemKeys, queryOptions, overrides) => {
	return async (dispatch) => {
		itemKeys = Array.from(new Set(itemKeys));
		const batchSize = 100;
		let promises = [];
		for (let i = 0; i < itemKeys.length; i += batchSize) {
			const batch = itemKeys.slice(i, i + batchSize);
			promises.push(dispatch(fetchItems(
				'FETCH_ITEMS', {}, { ...queryOptions, itemKey: batch.join(',') }, overrides
			)));
		}
		return Promise.all(promises);
	}
}

// Fetches the selected items that are not loaded yet (e.g. beyond the loaded range) while the status
// indicator shows a spinner. Resolves once done, also when the request fails.
const fetchMissingSelectedItems = (itemKeys, libraryKey) => {
	return async (dispatch, getState) => {
		const missingKeys = itemKeys.filter(key => !getState().libraries[libraryKey]?.items?.[key]);
		if(missingKeys.length === 0) {
			return;
		}
		const id = getUniqueId();
		dispatch({ type: BEGIN_STATUS, id, kind: FETCH_SELECTED_ITEMS });
		try {
			await dispatch(fetchItemsByKeys(missingKeys, { includeTrashed: 1 }, { current: { libraryKey } }));
		} finally {
			dispatch({ type: END_STATUS, id });
		}
	}
}

// Like fetchMissingSelectedItems, but shows an error if any of the items still isn't loaded, e.g. because
// it no longer exists. Resolves to whether every item is loaded.
const loadSelectedItems = (itemKeys, libraryKey) => {
	return async (dispatch, getState) => {
		await dispatch(fetchMissingSelectedItems(itemKeys, libraryKey));
		const items = getState().libraries[libraryKey].items;
		if(itemKeys.every(key => items[key])) {
			return true;
		}
		dispatch({ type: ERROR_FETCH_SELECTED_ITEMS, error: 'Some of the selected items could not be loaded.' });
		return false;
	}
}

// Loads the items a modal shows. If any of them can't be loaded, closes the modal, unless it has been
// closed or given other items in the meantime.
const loadModalItems = (modalId, itemKeys, libraryKey) => {
	return async (dispatch, getState) => {
		if(await dispatch(loadSelectedItems(itemKeys, libraryKey))) {
			return;
		}
		const { modal } = getState();
		if(modal.id === modalId && modal.itemKeys === itemKeys) {
			dispatch(toggleModal(modalId, false, { itemKeys, libraryKey }));
		}
	}
}

// @NOTE: same as fetch items but limited to one item and ignored when considering membership
// 		  (collection, trash etc.).
const fetchItemDetails = (itemKey, queryOptions, overrides) => {
	return async (dispatch, getState) => {
		const state = getState();
		const includeTrashed = state.current.isTrash ? 1 : 0;
		return dispatch(fetchItems(
			'FETCH_ITEM_DETAILS', {}, { ...queryOptions, includeTrashed, itemKey }, overrides
		));
	};
}

// Paginated since-fetch for items. The returned promise resolves only after
// every page succeeds or the retry budget is exhausted, so `remoteLibraryUpdate`
// can await completion via `Promise.allSettled`.
const fetchAllItemsSince = (version, queryOptions, overrides) => {
	return async (dispatch) => {
		const limit = 100;
		let pointer = 0;
		let errorRetries = 0;
		const maxRetries = 3;

		while(true) {
			const requestId = requestTracker.id++;
			const outcome = await dispatch(
				fetchItems('FETCH_ITEMS', {}, { ...queryOptions, start: pointer, limit, since: version }, overrides, requestId)
			);

			if(!outcome) {
				// requestWithBackoff resolves with undefined when the request errors
				if(errorRetries < maxRetries) {
					errorRetries++;
					continue;
				}
				dispatch(connectionIssues());
				return;
			}

			errorRetries = 0;
			pointer += limit;
			if(outcome.totalResults <= pointer) {
				return;
			}
		}
	}
}

const fetchRelatedItems = (itemKey, queryOptions, overrides) => {
	return async (dispatch, getState) => {
		const state = getState();
		const { libraryKey } = state.current;
		const item = state.libraries[libraryKey].items[itemKey];

		if(!item) {
			dispatch({
				type: 'ERROR_RELATED_ITEMS',
				error: `Item ${itemKey} is not found in local state`,
			});
			throw new Error(`Item ${itemKey} is not found in local state`);
		}

		const relatedItemsKeys = mapRelationsToItemKeys(item.relations || {}, libraryKey);

		if(relatedItemsKeys.length === 0) {
			dispatch({
				type: 'REQUEST_RELATED_ITEMS', itemKey, libraryKey,...queryOptions
			});
			dispatch({
				type: 'RECEIVE_RELATED_ITEMS', itemKey, libraryKey,...queryOptions, items: []
			});
			return [];
		}

		dispatch(fetchItems(
			'RELATED_ITEMS', { itemKey }, { ...queryOptions, itemKey: relatedItemsKeys.join(',') }, overrides
		));
	}
}

const sortItems = (sortBy, sortDirection) => {
	return (dispatch, getState) => {
		const { libraryKey } = getState().current;
		dispatch({
			type: SORT_ITEMS,
			sortBy,
			sortDirection,
			libraryKey,
		});
	}
};

const sortItemsSecondary = (sortBy, sortDirection) => {
	return {
		type: SORT_ITEMS_SECONDARY,
		sortBy,
		sortDirection,
	}
};

const getAttachmentUrl = (itemKey, forceFresh = false, libraryKey = null, { silent = false } = {}) => {
	return async (dispatch, getState) => {
		const state = getState();
		libraryKey = libraryKey ?? state.current.libraryKey;
		const attachmentURLdata = state.libraries[libraryKey]?.attachmentsUrl[itemKey];

		try {
			const isURLFresh = !forceFresh && (attachmentURLdata && Date.now() - attachmentURLdata.timestamp < 60000);
			const isPromise = attachmentURLdata?.promise instanceof Promise;
			const promise = (isURLFresh && isPromise) ? attachmentURLdata.promise : api(state.config.apiKey, state.config.apiConfig)
				.library(libraryKey)
				.items(itemKey)
				.attachmentUrl()
				.get();

			dispatch({
				type: REQUEST_ATTACHMENT_URL,
				libraryKey,
				itemKey,
				forceFresh,
				promise
			});

			const response = await promise;
			const url = response.getData();

			dispatch({
				type: RECEIVE_ATTACHMENT_URL,
				libraryKey,
				itemKey,
				forceFresh,
				url
			});

			return url;
		} catch(error) {
			dispatch({
				type: ERROR_ATTACHMENT_URL,
				libraryKey, itemKey, forceFresh, silent, error,
			});

			throw error;
		}
	}
}

const PAGE_SIZE = 100;
// Ranges larger than `maxItemsPageSize`, the API's maximum `limit`, are fetched as several
// requests in parallel.
const fetchSource = ({ startIndex, stopIndex, ...rest }) => {
	let start = startIndex;
	let limit = (stopIndex - startIndex) + 1;
	// when filling in holes, fetch a full page around it. Fixes rare
	// cases where our sorting doesn't match api sorting and we miss
	// the item that was just created.
	if(limit === 1) {
		start = Math.max(0, start - maxItemsPageSize / 2);
		limit = maxItemsPageSize;
	}

	return async (dispatch) => {
		const { collectionKey, isTrash, isMyPublications, itemsSource, libraryKey, search: q, qmode,
			tags: tag = [], sortBy, sortDirection } = rest;
		const direction = sortDirection.toLowerCase();
		const sort = (sortBy in columnProperties && columnProperties[sortBy].sortKey) || 'title';

		const fetchPage = ({ start, limit }) => {
			const sortAndDirection = { start, limit, sort, direction };
			switch(itemsSource) {
				case 'secondary':
					return dispatch(fetchItemsSecondary({ collectionKey, isMyPublications,
						isTrash, q, tag, qmode }, sortAndDirection, { current: { libraryKey } }));
				case 'query':
					return dispatch(fetchItemsQuery({ collectionKey, isMyPublications,
						isTrash, q, tag, qmode }, sortAndDirection, { current: { libraryKey }}));
				case 'top':
					return dispatch(fetchTopItems(sortAndDirection, { current: { libraryKey } }));
				case 'trash':
					return dispatch(fetchTrashItems(sortAndDirection, { current: { libraryKey } }));
				case 'publications':
					return dispatch(fetchPublicationsItems(sortAndDirection, { current: { libraryKey } }));
				case 'collection':
					return dispatch(fetchItemsInCollection(collectionKey, sortAndDirection, { current: { libraryKey } }));
			}
		};

		return await Promise.all(splitIntoPages(start, limit, maxItemsPageSize).map(fetchPage));
	}
}

//@TODO: improve redundancy to intermittent failure (see fetchAllItemsSince)
const fetchAllChildItems = (itemKey, libraryKey, queryOptions = {}) => {
	return async (dispatch, getState) => {
		let pointer = 0;
		const limit = PAGE_SIZE;
		const overrides = { current: { libraryKey } };

		await dispatch(fetchItems('CHILD_ITEMS', { itemKey }, { ...queryOptions, start: pointer, limit }, overrides));
		const totalResults = getState().libraries[libraryKey]?.itemsByParent[itemKey]?.totalResults ?? 0;
		const requests = [];
		pointer += limit;

		while (pointer < totalResults) {
			requests.push(
				dispatch(fetchItems(
					'CHILD_ITEMS', { itemKey }, { ...queryOptions, start: pointer, limit }, overrides)
				)
			);
			pointer += limit;
		}

		await Promise.all(requests);
	}
}

const fetchItemKeys = (type, libraryKey, queryConfig = {}, queryOptions = {}) => {
	return async (dispatch, getState) => {
		const config = getState().config;
		const api = getApiForItems({ config, libraryKey }, type, queryConfig);
		const response = await api.get({ ...escapeBooleanSearches(queryOptions, 'tag'), format: 'keys' });
		const keys = (await response.getData().text()).split("\n").filter(k => k !== "");
		return keys;
	}
}

const findRowIndexInSource = () => {
	return async (dispatch, getState) => {
		const state = getState();
		const itemKey = state.current.itemKeys?.[0];

		if(itemKey === null || typeof itemKey === 'undefined') {
			return 0;
		}

		const libraryKey = state.current.libraryKey;
		const { collectionKey, isTrash, isMyPublications, itemsSource, search: q, qmode,
			tags: tag = [] } = state.current;
		const { field: sortBy, sort: sortDirection } = state.preferences.columns.find(
			column => 'sort' in column) || { field: 'title', sort: 'asc' };

		const direction = sortDirection.toLowerCase();
		const sort = (sortBy in columnProperties && columnProperties[sortBy].sortKey) || 'title';
		const sortAndDirection = { sort, direction };

		let type = 'TOP_ITEMS';
		let queryConfig = {};
		let queryOptions = { ...sortAndDirection };
		let path = getItemKeysPath({ itemsSource, libraryKey, collectionKey });
		let keys = get(state, [...path, 'keys'], []);

		switch (itemsSource) {
			case 'query':
				type = 'ITEMS_BY_QUERY';
				queryConfig = { collectionKey, isMyPublications, isTrash, };
				queryOptions = { q, tag, qmode, ...sortAndDirection };
				break;
			case 'top':
				type = 'TOP_ITEMS';
				break;
			case 'trash':
				type = 'TRASH_ITEMS';
				break;
			case 'publications':
				type = 'PUBLICATIONS_ITEMS';
				break;
			case 'collection':
				type = 'ITEMS_IN_COLLECTION';
				queryConfig = { collectionKey };
				break;
		}

		let itemIndexLocal = keys.indexOf(itemKey);

		if (itemIndexLocal !== -1) {
			return itemIndexLocal;
		}

		try {
			keys = await dispatch(fetchItemKeys(type, libraryKey, queryConfig, queryOptions));
			if(keys.indexOf(itemKey) !== -1) {
				return keys.indexOf(itemKey);
			}
			return 0;
		} catch {
			return 0;
		}
	}
}


const querySecondary = ({ libraryKey, collectionKey, isTrash, isMyPublications, q, tag, qmode }) => {
	return {
		type: QUERY_SECONDARY,
		query: { libraryKey, collectionKey, isTrash, isMyPublications, q, tag, qmode },
	}
}

export {
	fetchAllChildItems,
	fetchAllItemsSince,
	fetchChildItems,
	fetchItemDetails,
	fetchItemKeys,
	fetchItemsByKeys,
	fetchItemsInCollection,
	fetchItemsQuery,
	fetchMissingSelectedItems,
	fetchPublicationsItems,
	fetchRelatedItems,
	fetchSource,
	fetchTopItems,
	fetchTrashItems,
	findRowIndexInSource,
	getAttachmentUrl,
	loadModalItems,
	loadSelectedItems,
	querySecondary,
	sortItems,
	sortItemsSecondary,
};
