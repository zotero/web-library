import api from 'zotero-api-client';

import {
    BEGIN_FETCH_ALL_COLLECTIONS,
    COMPLETE_FETCH_ALL_COLLECTIONS,
    ERROR_CREATE_COLLECTIONS,
    ERROR_DELETE_COLLECTION,
    ERROR_UPDATE_COLLECTION,
    PRE_UPDATE_COLLECTION,
    RECEIVE_CREATE_COLLECTIONS,
    RECEIVE_DELETE_COLLECTION,
    RECEIVE_UPDATE_COLLECTION,
    REQUEST_COLLECTIONS_IN_LIBRARY,
    REQUEST_CREATE_COLLECTIONS,
    REQUEST_DELETE_COLLECTION,
    REQUEST_UPDATE_COLLECTION,
    BEGIN_FETCH_COLLECTIONS_SINCE,
	COMPLETE_FETCH_COLLECTIONS_SINCE,
	PRE_UPDATE_COLLECTIONS_TRASH,
	REQUEST_UPDATE_COLLECTIONS_TRASH,
	RECEIVE_UPDATE_COLLECTIONS_TRASH,
	ERROR_UPDATE_COLLECTIONS_TRASH,
	PRE_DELETE_COLLECTIONS,
	REQUEST_DELETE_COLLECTIONS,
	RECEIVE_DELETE_COLLECTIONS,
	ERROR_DELETE_COLLECTIONS,
} from '../constants/actions';

import { requestTracker, requestWithBackoff } from '.';
import { maxConcurrentCollectionPages } from '../constants/constants';
import { cede, get, mapWithConcurrency } from '../utils';
import { chunkedAction, PartialWriteError } from '../common/actions';
import { makeChildMap, getDescendants } from '../common/collection';

// Waits only for this library's own requests, so fetching another library's collections doesn't
// hold it up. A failed request resolves with `undefined` (see requestWithBackoff) and is requested
// again, following the request schedule, until it succeeds.
const doResilientParallelisedCollectionsFetching = async (dispatch, libraryKey, args) => {
	const limit = 100; // collections fetched per page
	const fetchPage = start => dispatch(fetchCollections(libraryKey, { start, limit, ...args }));

	let firstPage = await fetchPage(0);
	while(!firstPage) {
		await cede(1000);
		firstPage = await fetchPage(0);
	}

	let starts = [];
	for(let start = limit; start < firstPage.totalResults; start += limit) {
		starts.push(start);
	}

	while(starts.length > 0) {
		const outcomes = await mapWithConcurrency(starts, maxConcurrentCollectionPages, fetchPage);
		starts = starts.filter((_, index) => !outcomes[index]);
	}
}

const fetchCollections = (libraryKey, { start = 0, limit = 50, sort = 'dateModified', direction = "desc", ...rest } = {}, requestId = null) => {
	return async (dispatch, getState) => {
		const type = 'COLLECTIONS_IN_LIBRARY';
		const id = requestId || requestTracker.id++;
		const { config } = getState();

		dispatch({
			id,
			type: REQUEST_COLLECTIONS_IN_LIBRARY,
			libraryKey,
			start,
			limit,
			sort,
			direction,
			...rest
		});

		const makeRequest = async () => {
			const response = await api(config.apiKey, config.apiConfig)
				.library(libraryKey)
				.collections()
				.get({ start, limit, sort, direction, ...rest });
			const collections = response.getData();
			const totalResults = parseInt(response.response.headers.get('Total-Results'), 10);
			return { collections, response, totalResults };
		}

		const payload = {
			libraryKey, start, limit, sort, direction, ...rest
		};
		return dispatch(requestWithBackoff(makeRequest, { id, type, payload }));
	};
};

const fetchAllCollections = (libraryKey, { sort = 'dateModified', direction = "desc", shouldAlwaysFetch = false } = {}) => {
	return async (dispatch, getState) => {
		const state = getState();
		const expectedCount = get(state, ['libraries', libraryKey, 'collections', 'totalResults'], null);
		const isKnown = expectedCount !== null;
		const collectionKeys = state.libraries[libraryKey]?.collections?.keys ?? [];
		const isFetchingAll = get(state, ['libraries', libraryKey, 'collections', 'isFetchingAll'], null);
		const actualCount = Object.keys(collectionKeys).length;
		const isCountCorrect = expectedCount === actualCount

		if(isFetchingAll) {
			// skip fetching if already in progress
			return;
		}

		if(!shouldAlwaysFetch && isKnown && isCountCorrect) {
			// skip fetching if we already know these libraries
			return;
		}

		dispatch({
			type: BEGIN_FETCH_ALL_COLLECTIONS,
			libraryKey
		});

		await doResilientParallelisedCollectionsFetching(dispatch, libraryKey, { sort, direction });

		dispatch({
			type: COMPLETE_FETCH_ALL_COLLECTIONS,
			libraryKey
		});
	}
}

const fetchAllCollectionsSince = (version, libraryKey) => {
	return async dispatch => {

		dispatch({
			type: BEGIN_FETCH_COLLECTIONS_SINCE,
			libraryKey, since: version
		});

		await doResilientParallelisedCollectionsFetching(dispatch, libraryKey, { since: version });

		dispatch({
			type: COMPLETE_FETCH_COLLECTIONS_SINCE,
			libraryKey, since: version
		});
	}
}

const createCollection = (properties, libraryKey) => {
	return async dispatch => {
		const collections = await dispatch(
			createCollections([properties], libraryKey)
		);
		return collections[0];
	}
}

const createCollections = (localCollections, libraryKey) => {
	return async (dispatch, getState) => {
		const state = getState();
		const config = state.config;

		dispatch({
			type: REQUEST_CREATE_COLLECTIONS,
			libraryKey,
			collections: localCollections
		});

		try {
			const response = await api(config.apiKey, config.apiConfig)
				.library(libraryKey)
				.collections()
				.post(localCollections);

			if(!response.isSuccess()) {
				throw response.getErrors();
			}

			const remoteCollections = response.getData();

			dispatch({
				type: RECEIVE_CREATE_COLLECTIONS,
				libraryKey,
				collections: remoteCollections,
				response
			});
			return remoteCollections;
		} catch(error) {
			dispatch({
					type: ERROR_CREATE_COLLECTIONS,
					error,
					libraryKey,
					collections: localCollections,
				});
			throw error;
		}
	};
}

const updateCollection = (collectionKey, patch, libraryKey) => {
	return async dispatch => {
		const id = requestTracker.id++;

		dispatch({
			type: PRE_UPDATE_COLLECTION,
			collectionKey,
			libraryKey,
			patch,
			id
		});

		return new Promise((resolve, reject) => {
			dispatch(
				queueUpdateCollection(collectionKey, patch, libraryKey, id, resolve, reject)
			);
		});
	};
}

const queueUpdateCollection = (collectionKey, patch, libraryKey, id, resolve, reject) => {
	return {
		queue: libraryKey,
		callback: async (next, dispatch, getState) => {
			const state = getState();
			const config = state.config;

			dispatch({
				type: REQUEST_UPDATE_COLLECTION,
				collectionKey,
				libraryKey,
				patch,
				id
			});

			try {
				const collection = state.libraries[libraryKey]?.dataObjects[collectionKey];
				if (!collection) {
					throw new Error(`Collection ${collectionKey} not found in library ${libraryKey}`);
				}
				const version = collection.version;
				const response = await api(config.apiKey, config.apiConfig)
					.library(libraryKey)
					.collections(collectionKey)
					.version(version)
					.patch(patch);

				const updatedCollection = {
					...collection,
					...response.getData()
				};

				dispatch({
					type: RECEIVE_UPDATE_COLLECTION,
					collection: updatedCollection,
					collectionKey,
					libraryKey,
					patch,
					id,
					response
				});

				resolve(updatedCollection);
			} catch(error) {
				dispatch({
					type: ERROR_UPDATE_COLLECTION,
					error,
					collectionKey,
					libraryKey,
					patch,
					id
				});
				reject(error);
				throw error;
			} finally {
				next();
			}
		}
	};
}

const deleteCollection = (collection, libraryKey) => {
	return async (dispatch, getState) => {
		const config = getState().config;

		dispatch({
			type: REQUEST_DELETE_COLLECTION,
			libraryKey,
			collection
		});

		try {
			let response = await api(config.apiKey, config.apiConfig)
				.library(libraryKey)
				.collections(collection.key)
				.version(collection.version)
				.delete();

			dispatch({
				type: RECEIVE_DELETE_COLLECTION,
				libraryKey,
				collection,
				response
			});
		} catch(error) {
			dispatch({
					type: ERROR_DELETE_COLLECTION,
					error,
					libraryKey,
					collection,
				});
			throw error;
		}
	};
}

// Deletes exactly the collections passed; callers must expand the selection to
// include descendants beforehand (see chunkedDeleteCollections);
const deleteCollections = (collectionKeys, libraryKey) => {
	return async (dispatch) => {
		const id = requestTracker.id++;

		dispatch({
			type: PRE_DELETE_COLLECTIONS,
			collectionKeys,
			libraryKey,
			id
		});

		const promise = new Promise((resolve, reject) => {
			dispatch(
				queueDeleteCollections(collectionKeys, libraryKey, id, resolve, reject)
			);
		});
		return promise;
	};
}

// Expands a list of collection keys to include all their descendants
const expandWithDescendants = (state, libraryKey, collectionKeys) => {
	const collections = state.libraries[libraryKey].collections.keys.map(key => state.libraries[libraryKey].dataObjects[key]);
	const childMap = makeChildMap(collections);
	const allKeys = [...collectionKeys];
	for (const key of collectionKeys) {
		allKeys.push(...getDescendants(key, childMap));
	}
	return [...new Set(allKeys)];
}

const chunkedDeleteCollections = (collectionKeys, libraryKey) => {
	return async (dispatch, getState) => {
		const uniqueKeys = expandWithDescendants(getState(), libraryKey, collectionKeys);
		return await dispatch(chunkedAction(deleteCollections, uniqueKeys, libraryKey));
	};
}

const queueDeleteCollections = (collectionKeys, libraryKey, id, resolve, reject) => {
	return {
		queue: libraryKey,
		callback: async (next, dispatch, getState) => {
			const config = getState().config;

			dispatch({
				type: REQUEST_DELETE_COLLECTIONS,
				libraryKey,
				collectionKeys,
				id
			});

			try {
				let response = await api(config.apiKey, config.apiConfig)
					.library(libraryKey)
					.collections()
					.delete(collectionKeys);

				dispatch({
					type: RECEIVE_DELETE_COLLECTIONS,
					libraryKey,
					collectionKeys,
					response,
					id
				});
				resolve(response);
			} catch(error) {
				dispatch({
						type: ERROR_DELETE_COLLECTIONS,
						error,
						libraryKey,
						collectionKeys,
						id
					});
				reject(error);
			} finally {
				next();
			}
		}
	};
}

// Sets the trashed flag on exactly the collections passed in; callers
// must expand the selection to include descendants beforehand (see
// chunkedUpdateCollectionsTrash);
const updateCollectionsTrash = (collectionKeys, libraryKey, deleted) => {
	return async (dispatch) => {
		const id = requestTracker.id++;

		if (deleted !== 0 && deleted !== 1) {
			throw new Error('deleted must be 0 or 1');
		}

		dispatch({
			type: PRE_UPDATE_COLLECTIONS_TRASH,
			collectionKeys,
			libraryKey,
			deleted,
			id
		});

		const promise = new Promise((resolve, reject) => {
			dispatch(
				queueUpdateCollectionsTrash(collectionKeys, libraryKey, deleted, id, resolve, reject)
			);
		});
		return promise;
	};
}

const chunkedUpdateCollectionsTrash = (collectionKeys, libraryKey, deleted) => {
	return async (dispatch, getState) => {
		const uniqueKeys = expandWithDescendants(getState(), libraryKey, collectionKeys);
		return await dispatch(chunkedAction(updateCollectionsTrash, uniqueKeys, libraryKey, deleted));
	};
}

const queueUpdateCollectionsTrash = (collectionKeys, libraryKey, deleted, id, resolve, reject) => {
	return {
		queue: libraryKey,
		callback: async (next, dispatch, getState) => {
			const state = getState();
			const config = state.config;
			const version = state.libraries[libraryKey].sync.version;

			dispatch({
				type: REQUEST_UPDATE_COLLECTIONS_TRASH,
				libraryKey,
				collectionKeys,
				deleted,
				id
			});

			try {
				let response = await api(config.apiKey, config.apiConfig)
					.library(libraryKey)
					.version(version)
					.collections()
					.post(collectionKeys.map(key => ({ key, deleted })));

				const updatedCollectionsKeys = [];
				const collections = [];

				collectionKeys.forEach((_, index) => {
					if(index in response.raw.failed) {
						return;
					}
					const updatedCollection = response.getEntityByIndex(index);
					collections.push(updatedCollection);
					updatedCollectionsKeys.push(updatedCollection.key);
				});
				const partialError = response.isSuccess() ? null : new PartialWriteError(response.getErrors(), response);

				if(partialError && updatedCollectionsKeys.length === 0) {
					throw partialError;
				}
				// if some collections failed to write, RECEIVE_ also carries the partial error
				dispatch({
					type: RECEIVE_UPDATE_COLLECTIONS_TRASH,
					libraryKey,
					collections,
					collectionKeys: updatedCollectionsKeys,
					deleted,
					response,
					partialError,
					id
				});
				if(partialError) {
					reject(partialError);
				} else {
					resolve(response);
				}
			} catch(error) {
				dispatch({
						type: ERROR_UPDATE_COLLECTIONS_TRASH,
						error,
						libraryKey,
						collectionKeys,
						deleted,
						id
					});
				reject(error);
			} finally {
				next();
			}
		}
	}
}

export {
	chunkedUpdateCollectionsTrash,
	createCollection,
	createCollections,
	deleteCollection,
	deleteCollections,
	fetchAllCollections,
	fetchAllCollectionsSince,
	fetchCollections,
	queueUpdateCollection,
	updateCollection,
	updateCollectionsTrash,
	chunkedDeleteCollections
};
