import api from 'zotero-api-client';
import { omit, pick } from 'web-common/utils';
import { getZotero } from 'web-common/zotero';

import { extractItems, chunkedAction, PartialWriteError } from '../common/actions';
import { fetchItemsByKeys, fetchAllChildItems, fetchItemTemplate, loadSelectedItems } from '.';
import { fetchLibrarySettings, requestTracker } from '.';
import { get, getItemCanonicalUrl, getUniqueId, mapItemKeysToRelations, mergeItemKeysRelations, removeRelationByItemKey, reverseMap } from '../utils';
import { getFilesData } from '../common/event';
import { getToggledTags, TOGGLE_TOGGLE } from '../common/tags';
import { parseDescriptiveString } from '../common/format';
import { sniffForMIMEType } from '../common/mime';
import { READER_CONTENT_TYPES } from '../constants/reader';

import {
	BEGIN_ONGOING,
	COMPLETE_ONGOING,
	CLEAR_ONGOING,
	ERROR_ADD_ITEMS_TO_COLLECTION,
	ERROR_ADD_TAGS_TO_ITEMS,
	ERROR_CREATE_ITEM,
	ERROR_CREATE_ITEMS,
	ERROR_DELETE_ITEM,
	ERROR_DELETE_ITEMS,
	ERROR_MIGRATE_ATTACHMENT_NOTE,
	ERROR_MOVE_ITEMS_TRASH,
	ERROR_PATCH_ATTACHMENT,
	ERROR_RECOVER_ITEMS_TRASH,
	ERROR_REGISTER_FILE_ATTACHMENTS,
	ERROR_REMOVE_ITEMS_FROM_COLLECTION,
	ERROR_STORE_RELATIONS_IN_SOURCE,
	ERROR_UPDATE_ITEM,
	ERROR_UPDATE_MULTIPLE_ITEMS,
	ERROR_UPLOAD_ATTACHMENT,
	PRE_ADD_ITEMS_TO_COLLECTION,
	PRE_ADD_TAGS_TO_ITEMS,
	PRE_CREATE_ITEMS,
	PRE_DELETE_ITEMS,
	PRE_MOVE_ITEMS_TRASH,
	PRE_PATCH_ATTACHMENT,
	PRE_RECOVER_ITEMS_TRASH,
	PRE_REMOVE_ITEMS_FROM_COLLECTION,
	PRE_STORE_RELATIONS_IN_SOURCE,
	PRE_UPDATE_ITEM,
	PRE_UPDATE_MULTIPLE_ITEMS,
	PRE_UPLOAD_ATTACHMENT,
	RECEIVE_ADD_ITEMS_TO_COLLECTION,
	RECEIVE_ADD_TAGS_TO_ITEMS,
	RECEIVE_CREATE_ITEM,
	RECEIVE_CREATE_ITEMS,
	RECEIVE_DELETE_ITEM,
	RECEIVE_DELETE_ITEMS,
	RECEIVE_MIGRATE_ATTACHMENT_NOTE,
	RECEIVE_MOVE_ITEMS_TRASH,
	RECEIVE_PATCH_ATTACHMENT,
	RECEIVE_RECOVER_ITEMS_TRASH,
	RECEIVE_REGISTER_FILE_ATTACHMENTS,
	RECEIVE_REMOVE_ITEMS_FROM_COLLECTION,
	RECEIVE_STORE_RELATIONS_IN_SOURCE,
	RECEIVE_UPDATE_ITEM,
	RECEIVE_UPDATE_MULTIPLE_ITEMS,
	RECEIVE_UPLOAD_ATTACHMENT,
	REQUEST_ADD_ITEMS_TO_COLLECTION,
	REQUEST_ADD_TAGS_TO_ITEMS,
	REQUEST_CREATE_ITEM,
	REQUEST_CREATE_ITEMS,
	REQUEST_DELETE_ITEM,
	REQUEST_DELETE_ITEMS,
	REQUEST_MIGRATE_ATTACHMENT_NOTE,
	REQUEST_MOVE_ITEMS_TRASH,
	REQUEST_PATCH_ATTACHMENT,
	REQUEST_RECOVER_ITEMS_TRASH,
	REQUEST_REGISTER_FILE_ATTACHMENTS,
	REQUEST_REMOVE_ITEMS_FROM_COLLECTION,
	REQUEST_STORE_RELATIONS_IN_SOURCE,
	REQUEST_UPDATE_ITEM,
	REQUEST_UPDATE_MULTIPLE_ITEMS,
	REQUEST_UPLOAD_ATTACHMENT,
	PRE_RENAME_ATTACHMENT,
	REQUEST_RENAME_ATTACHMENT,
	RECEIVE_RENAME_ATTACHMENT,
	ERROR_RENAME_ATTACHMENT,
} from '../constants/actions';


const postItemsMultiPatch = async (getState, multiPatch, libraryKey) => {
	const state = getState();
	const config = state.config;
	const version = state.libraries[libraryKey].sync.version;
	const response = await api(config.apiKey, config.apiConfig)
		.library(libraryKey)
		.version(version)
		.items()
		.post(multiPatch);

	const items = [];
	const itemKeys = [];
		const stateItems = getState().libraries[libraryKey]?.items ?? {};

	multiPatch.forEach((_, index) => {
		try {
			const updatedItem = response.getEntityByIndex(index);
			const localItem = stateItems[updatedItem.key];
			itemKeys.push(updatedItem.key);
			items.push(localItem ? { ...localItem, ...updatedItem } : updatedItem);
		} catch {
			// ignore single-item failure as we're dispatching aggregated ERROR
			// containing all keys that failed to update
		}
	});

	return {
		response,
		items,
		itemKeys,
	};
}

// Selected keys may point at items that were never fetched (e.g. beyond the loaded range). Inside a queued
// callback no other write to the library is in flight, so the fetched copy is current.
const getOrFetchItems = async (dispatch, getState, libraryKey, itemKeys) => {
	const isMissing = key => !getState().libraries[libraryKey]?.items?.[key];
	const missingKeys = itemKeys.filter(isMissing);

	if(missingKeys.length > 0) {
		await dispatch(fetchItemsByKeys(missingKeys, { includeTrashed: 1 }, { current: { libraryKey } }));
	}

	const stillMissingKeys = itemKeys.filter(isMissing);
	if(stillMissingKeys.length > 0) {
		throw new Error(`Items not found: ${stillMissingKeys.join(', ')}`);
	}

	return getState().libraries[libraryKey].items;
}

const createItems = (items, libraryKey = null) => {
	return async (dispatch, getState) => {
		libraryKey = libraryKey ?? getState().current.libraryKey;
		const chunkSize = 50;
		const allResults = [];

		for (let i = 0; i < items.length; i += chunkSize) {
			const chunk = items.slice(i, i + chunkSize);
			const id = requestTracker.id++;

			dispatch({
				type: PRE_CREATE_ITEMS,
				libraryKey,
				items: chunk,
				id
			});

			const chunkResult = await new Promise((resolve, reject) => {
				dispatch(
					queueCreateItems(chunk, libraryKey, id, resolve, reject)
				);
			});
			allResults.push(...chunkResult);
		}
		return allResults;
	};
}

const queueCreateItems = (items, libraryKey, id, resolve, reject) => {
	return {
		queue: libraryKey,
		callback: async (next, dispatch, getState) => {
			const state = getState();
			const config = state.config;

			dispatch({
				type: REQUEST_CREATE_ITEMS,
				libraryKey,
				items,
				id
			});

			try {
				let response = await api(config.apiKey, config.apiConfig)
					.library(libraryKey)
					.items()
					.post(items);

				const createdItems = extractItems(response, state).filter((_, index) => !(index in response.raw.failed));
				const partialError = response.isSuccess() ? null : new PartialWriteError(JSON.stringify(response.getErrors()), response);

				if(partialError && createdItems.length === 0) {
					throw partialError;
				}
				// if some items failed to write, RECEIVE_ also carries the partial error
				dispatch({
					type: RECEIVE_CREATE_ITEMS,
					libraryKey,
					items: createdItems,
					response,
					partialError,
					id
				});

				if(partialError) {
					reject(partialError);
				} else {
					resolve(response.getData());
				}
			} catch(error) {
				dispatch({
						type: ERROR_CREATE_ITEMS,
						error,
						libraryKey,
						items,
						id,
					});
				reject(error);
				throw error;
			} finally {
				next();
			}
		}
	}
}

// TODO: migrate to use per-library queue, but refactor code that depends on result of the action
const createItem = (properties, libraryKey) => {
	return async (dispatch, getState) => {
		const state = getState();
		const config = state.config;

		dispatch({
			type: REQUEST_CREATE_ITEM,
			libraryKey,
			properties
		});

		try {
			let response = await api(config.apiKey, config.apiConfig)
				.library(libraryKey)
				.items()
				.post([properties]);

			if(!response.isSuccess()) {
				throw new PartialWriteError(response.getErrors()[0], response);
			}

			const item = {
				...response.getEntityByIndex(0),
				[Symbol.for('meta')]: response.getMeta()[0] || {},
				[Symbol.for('links')]: response.getLinks()[0] || {}
			};

			dispatch({
				type: RECEIVE_CREATE_ITEM,
				libraryKey,
				item,
				response
			});
			return item;
		} catch(error) {
			dispatch({
					type: ERROR_CREATE_ITEM,
					error,
					libraryKey,
					properties,
				});
			throw error;
		}
	};
}

const deleteItem = (item, libraryKey = null) => {
	return async (dispatch, getState) => {
		libraryKey = libraryKey ?? getState().current.libraryKey;
		const config = getState().config;

		dispatch({
			type: REQUEST_DELETE_ITEM,
			libraryKey,
			item
		});

		try {
			let response = await api(config.apiKey, config.apiConfig)
				.library(libraryKey)
				.items(item.key)
				.version(item.version)
				.delete();

			dispatch({
				type: RECEIVE_DELETE_ITEM,
				libraryKey,
				item,
				response
			});
		} catch(error) {
			dispatch({
					type: ERROR_DELETE_ITEM,
					error,
					libraryKey,
					item,
				});
			throw error;
		}
	};
}

const deleteItems = (itemKeys, libraryKey = null) => {
	return async (dispatch, getState) => {
		libraryKey = libraryKey ?? getState().current.libraryKey;
		const id = requestTracker.id++;

		dispatch({
			type: PRE_DELETE_ITEMS,
			libraryKey,
			itemKeys,
			id
		});

		const promise = new Promise((resolve, reject) => {
			dispatch(
				queueDeleteItems(itemKeys, libraryKey, id, resolve, reject)
			);
		});
		return promise;
	};
}

const queueDeleteItems = (itemKeys, libraryKey, id, resolve, reject) => {
	return {
		queue: libraryKey,
		callback: async (next, dispatch, getState) => {
			const state = getState();
			const { config } = state;
			const items = itemKeys.map(ik => state.libraries[libraryKey].items[ik]);

			dispatch({
				type: REQUEST_DELETE_ITEMS,
				libraryKey,
				itemKeys,
				items,
				id
			});

			try {
				const response = await api(config.apiKey, config.apiConfig)
					.library(libraryKey)
					.items()
					.delete(itemKeys);

				dispatch({
					type: RECEIVE_DELETE_ITEMS,
					itemKeys,
					items,
					libraryKey,
					response,
					id
				});
				resolve(response.items);
			} catch(error) {
				dispatch({
						type: ERROR_DELETE_ITEMS,
						error,
						libraryKey,
						itemKeys,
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

const updateItem = (itemKey, patch, libraryKey) => {
	return async (dispatch, getState) => {
		if (libraryKey === undefined) {
			libraryKey = getState().current.libraryKey;
		}
		const id = requestTracker.id++;

		return new Promise((resolve, reject) => {
			dispatch({
				type: PRE_UPDATE_ITEM,
				itemKey,
				libraryKey,
				patch,
				id
			});

			dispatch(
				queueUpdateItem(itemKey, patch, libraryKey, { resolve, reject, id })
			);
		});
	};
}

const queueUpdateItem = (itemKey, patch, libraryKey, { resolve, reject, id }) => {
	return {
		queue: libraryKey,
		callback: async (next, dispatch, getState) => {
			const state = getState();
			const config = state.config;
			const libraryVersion = state.libraries[libraryKey].sync.version;

			dispatch({
				type: REQUEST_UPDATE_ITEM,
				itemKey,
				libraryKey,
				patch,
				id
			});

			try {
				const item = get(state, ['libraries', libraryKey, 'items', itemKey]);
				const itemVersion = item.version;
				var updatedItem, response;

				//@NOTE: When updating 'creators' or 'date' we send update using
				//		 multi POST in order to get update meta data. Otherwise
				//		 we use simple PATCH.
				if('creators' in patch || 'date' in patch) {
					response = await api(config.apiKey, config.apiConfig)
					.library(libraryKey)
					.version(libraryVersion)
					.items()
					.post([{
						key: itemKey,
						...patch
					}]);

					updatedItem = {
						...item,
						...response.getEntityByIndex(0),
						[Symbol.for('meta')]: response.getMeta()[0]
					};
				} else {
					response = await api(config.apiKey, config.apiConfig)
						.library(libraryKey)
						.items(itemKey)
						.version(itemVersion)
						.patch({
							dateModified: new Date().toISOString().slice(0, -5) + "Z",
							...patch
						});
					updatedItem = {
						...item,
						...response.getData()
					}
				}

				dispatch({
					type: RECEIVE_UPDATE_ITEM,
					item: updatedItem,
					itemKey,
					libraryKey,
					patch,
					id,
					response,
				});

				resolve(updatedItem);
			} catch(error) {
				dispatch({
					type: ERROR_UPDATE_ITEM,
					error,
					itemKey,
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

const updateMultipleItems = (multiPatch, libraryKey = null) => {
	return async (dispatch, getState) => {
		libraryKey = libraryKey ?? getState().current.libraryKey;
		const chunkSize = 50;
		const allItems = [];
		const allItemKeys = [];

		for (let i = 0; i < multiPatch.length; i += chunkSize) {
			const chunk = multiPatch.slice(i, i + chunkSize);
			const id = requestTracker.id++;

			dispatch({
				type: PRE_UPDATE_MULTIPLE_ITEMS,
				libraryKey,
				multiPatch: chunk,
				id
			});

			const result = await new Promise((resolve, reject) => {
				dispatch(
					queueUpdateMultipleItems(chunk, libraryKey, id, resolve, reject)
				);
			});
			allItems.push(...result.items);
			allItemKeys.push(...result.itemKeys);
		}

		return { items: allItems, itemKeys: allItemKeys };
	};
}

const queueUpdateMultipleItems = (multiPatch, libraryKey, id, resolve, reject) => {
	return {
		queue: libraryKey,
		callback: async (next, dispatch, getState) => {
			try {
				dispatch({
					type: REQUEST_UPDATE_MULTIPLE_ITEMS,
					libraryKey,
					multiPatch,
					id
				});
				const result = await postItemsMultiPatch(getState, multiPatch, libraryKey);
				const { response } = result;
				const writtenPatch = multiPatch.filter((_, index) => !(index in response.raw.failed));
				const partialError = response.isSuccess() ? null : new PartialWriteError(response.getErrors(), response);

				if(partialError && result.itemKeys.length === 0) {
					throw partialError;
				}
				// if some items failed to write, RECEIVE_ also carries the partial error
				dispatch({
					type: RECEIVE_UPDATE_MULTIPLE_ITEMS,
					...result,
					libraryKey,
					multiPatch: writtenPatch,
					partialError,
					id
				});
				if(partialError) {
					reject(partialError);
				} else {
					resolve(result);
				}
			} catch (error) {
				dispatch({
					type: ERROR_UPDATE_MULTIPLE_ITEMS,
					error,
					libraryKey,
					multiPatch,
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

const uploadAttachment = (itemKey, fileData, libraryKey = null) => {
	return async (dispatch, getState) => {
		libraryKey = libraryKey ?? getState().current.libraryKey;
		const id = requestTracker.id++;

		return new Promise((resolve, reject) => {
			dispatch({
				type: PRE_UPLOAD_ATTACHMENT,
				itemKey,
				fileData,
				libraryKey
			});

			dispatch(
				queueUploadAttachment(itemKey, fileData, libraryKey, { resolve, reject, id })
			);
		});
	};
}

const queueUploadAttachment = (itemKey, fileData, libraryKey, { resolve, reject, id }) => {
	return {
		queue: libraryKey,
		callback: async (next, dispatch, getState) => {
			const state = getState();
			const { md5, filename: fileName } = state.libraries[libraryKey]?.items[itemKey] ?? {};
			const config = state.config;
			dispatch({
				type: REQUEST_UPLOAD_ATTACHMENT,
				libraryKey,
				itemKey,
				fileData,
				id
			});

			try {
				let response = await api(config.apiKey, config.apiConfig)
					.library(libraryKey)
					.items(itemKey)
					.attachment(fileData.fileName ?? fileName, fileData.file, null, md5)
					.post();


				dispatch({
					type: RECEIVE_UPLOAD_ATTACHMENT,
					libraryKey,
					itemKey,
					fileData,
					response,
				});
				resolve();
			} catch(error) {
				dispatch({
					type: ERROR_UPLOAD_ATTACHMENT,
					libraryKey,
					itemKey,
					fileData,
					error,
				});
				reject(error);
			} finally {
				next();
			}
		}
	}
}

const patchAttachment = (itemKey, newFileBuf, patchBuf, libraryKey = null) => {
	return async (dispatch, getState) => {
		libraryKey = libraryKey ?? getState().current.libraryKey;
		const id = requestTracker.id++;

		return new Promise((resolve, reject) => {
			dispatch({
				type: PRE_PATCH_ATTACHMENT,
				itemKey,
				newFileBuf,
				patchBuf,
				libraryKey
			});

			dispatch(
				queuePatchAttachment(itemKey, newFileBuf, patchBuf, libraryKey, { resolve, reject, id })
			);
		});
	};
}

const queuePatchAttachment = (itemKey, newFileBuf, patchBuf, libraryKey, { resolve, reject, id }) => {
	return {
		queue: libraryKey,
		callback: async (next, dispatch, getState) => {
			const state = getState();
			const { md5, filename: fileName } = state.libraries[libraryKey]?.items[itemKey] ?? {};
			const config = state.config;
			dispatch({
				type: REQUEST_PATCH_ATTACHMENT,
				libraryKey,
				itemKey,
				md5,
				fileName,
				patchBuf,
				id
			});

			try {
				let response = await api(config.apiKey, config.apiConfig)
					.library(libraryKey)
					.items(itemKey)
					.attachment(fileName, newFileBuf, null, md5, patchBuf, 'xdelta')
					.patch();

				dispatch({
					type: RECEIVE_PATCH_ATTACHMENT,
					libraryKey,
					itemKey,
					response,
					md5,
					fileName,
					patchBuf,
					id
				});
				resolve();
			} catch (error) {
				dispatch({
					type: ERROR_PATCH_ATTACHMENT,
					libraryKey,
					itemKey,
					error,
					md5,
					fileName,
					patchBuf,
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

const renameAttachment = (itemKey, filename, libraryKey) => {
	return async (dispatch, getState) => {
		libraryKey = libraryKey ?? getState().current.libraryKey;
		const id = requestTracker.id++;

		return new Promise((resolve, reject) => {
			dispatch({
				type: PRE_RENAME_ATTACHMENT,
				itemKey,
				filename,
				libraryKey,
				id
			});

			dispatch(
				queueRenameAttachment(itemKey, filename, libraryKey, { resolve, reject, id })
			);
		});

	};
}

const queueRenameAttachment = (itemKey, filename, libraryKey, { resolve, reject, id }) => {
	return {
		queue: libraryKey,
		callback: async (next, dispatch, getState) => {
			const state = getState();
			const item = state.libraries[libraryKey]?.items[itemKey];
			const md5 = item?.md5;
			const fileSize = item?.[Symbol.for('links')]?.enclosure?.length;
			const mtime = Date.now();
			const config = state.config;
			dispatch({
				type: REQUEST_RENAME_ATTACHMENT,
				libraryKey,
				itemKey,
				md5,
				filename,
				id
			});

			try {
				let response = await api(config.apiKey, config.apiConfig)
					.library(libraryKey)
					.items(itemKey)
					.registerAttachment(filename, fileSize, mtime, md5)
					.post();

				dispatch({
					type: RECEIVE_RENAME_ATTACHMENT,
					libraryKey,
					itemKey,
					response,
					md5,
					filename,
					id
				});
				resolve();
			} catch (error) {
				dispatch({
					type: ERROR_RENAME_ATTACHMENT,
					libraryKey,
					itemKey,
					error,
					md5,
					filename,
					id
				});
				reject(error);
			} finally {
				next();
			}
		}
	};
}


// TODO: Merge `moveItemsToTrash` and `recoverItemsFromTrash` into `updateItemsTrash` (+ matching queue fn). See `updateCollectionsTrash` for reference.
const moveItemsToTrash = (itemKeys, libraryKey = null) => {
	return async (dispatch, getState) => {
		libraryKey = libraryKey ?? getState().current.libraryKey;
		const id = requestTracker.id++;

		dispatch({
			type: PRE_MOVE_ITEMS_TRASH,
			itemKeys,
			libraryKey,
			id
		});

		return new Promise((resolve, reject) => {
			dispatch(
				queueMoveItemsToTrash(itemKeys, libraryKey, id, resolve, reject)
			);
		});
	};
}

const queueMoveItemsToTrash = (itemKeys, libraryKey, id, resolve, reject) => {
	return {
		queue: libraryKey,
		callback: async (next, dispatch, getState) => {
			const state = getState();
			const multiPatch = itemKeys.map(key => ({ key, deleted: 1 }));

			dispatch({
				type: REQUEST_MOVE_ITEMS_TRASH,
				itemKeys,
				libraryKey,
				id
			});

			try {
				const { response, itemKeys, ...itemsData } = await postItemsMultiPatch(getState, multiPatch, libraryKey);

				const affectedParentItemKeys = itemKeys
					.map(ik => get(state, ['libraries', libraryKey, 'items', ik, 'parentItem']))
					.filter(Boolean);
				const partialError = response.isSuccess() ? null : new PartialWriteError(response.getErrors(), response);

				if(partialError && itemKeys.length === 0) {
					throw partialError;
				}
				// if some items failed to write, RECEIVE_ also carries the partial error
				dispatch({
					type: RECEIVE_MOVE_ITEMS_TRASH,
					libraryKey,
					response,
					partialError,
					id,
					itemKeys,
					...itemsData,
				});

				if(affectedParentItemKeys.length > 0) {
					dispatch(fetchItemsByKeys(affectedParentItemKeys, {}, { current: { libraryKey } }));
				}
				if(partialError) {
					reject(partialError);
				} else {
					resolve();
				}
			} catch(error) {
				dispatch({
					type: ERROR_MOVE_ITEMS_TRASH,
					error,
					itemKeys,
					libraryKey,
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

const recoverItemsFromTrash = (itemKeys, libraryKey = null) => {
	return async (dispatch, getState) => {
		libraryKey = libraryKey ?? getState().current.libraryKey;
		const id = requestTracker.id++;

		dispatch({
			type: PRE_RECOVER_ITEMS_TRASH,
			itemKeys,
			libraryKey,
			id
		});

		return new Promise((resolve, reject) => {
			dispatch(
				queueRecoverItemsFromTrash(itemKeys, libraryKey, id, resolve, reject)
			);
		});
	};
}

const queueRecoverItemsFromTrash = (itemKeys, libraryKey, id, resolve, reject) => {
	return {
		queue: libraryKey,
		callback: async (next, dispatch, getState) => {
			const state = getState();
			const multiPatch = itemKeys.map(key => ({ key, deleted: 0 }));

			dispatch({
				type: REQUEST_RECOVER_ITEMS_TRASH,
				itemKeys,
				libraryKey,
				id
			});

			try {
				const { response, itemKeys, ...itemsData } = await postItemsMultiPatch(getState, multiPatch, libraryKey);

				const affectedParentItemKeys = itemKeys
					.map(ik => get(state, ['libraries', libraryKey, 'items', ik, 'parentItem']))
					.filter(Boolean);
				const partialError = response.isSuccess() ? null : new PartialWriteError(response.getErrors(), response);

				if(partialError && itemKeys.length === 0) {
					throw partialError;
				}
				// if some items failed to write, RECEIVE_ also carries the partial error
				dispatch({
					type: RECEIVE_RECOVER_ITEMS_TRASH,
					libraryKey,
					response,
					partialError,
					id,
					itemKeys,
					...itemsData,
				});
				if(affectedParentItemKeys.length > 0) {
					dispatch(fetchItemsByKeys(affectedParentItemKeys, {}, { current: { libraryKey } }));
				}
				if(partialError) {
					reject(partialError);
				} else {
					resolve();
				}
			} catch(error) {
				dispatch({
					type: ERROR_RECOVER_ITEMS_TRASH,
					error,
					itemKeys,
					libraryKey,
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

const toggleTagsOnItems = (itemKeys, libraryKey, tagsToToggle, toggleAction = TOGGLE_TOGGLE) => {
	return async dispatch => {
		const id = requestTracker.id++;

		dispatch({
			type: PRE_ADD_TAGS_TO_ITEMS,
			itemKeys,
			libraryKey,
			tagsToToggle,
			toggleAction,
			id
		});

		return new Promise((resolve, reject) => {
			dispatch(
				queueToggleTagOnItems(itemKeys, libraryKey, tagsToToggle, toggleAction, id, resolve, reject)
			);
		});
	};
}

const queueToggleTagOnItems = (itemKeys, libraryKey, tagsToToggle, toggleAction, id, resolve, reject) => {
	return {
		queue: libraryKey,
		callback: async (next, dispatch, getState) => {
			try {
				dispatch({
					type: REQUEST_ADD_TAGS_TO_ITEMS,
					itemKeys,
					tagsToToggle,
					libraryKey,
					id
				});

				// A function decides the action once this write's turn in the queue has come
				const resolvedToggleAction = typeof toggleAction === 'function' ? await toggleAction() : toggleAction;
				const stateItems = await getOrFetchItems(dispatch, getState, libraryKey, itemKeys);
				const multiPatch = itemKeys.map(key => ({
					key,
					tags: getToggledTags(stateItems[key].tags.map(t => t.tag), tagsToToggle, resolvedToggleAction)
						.map(tag => ({ tag }))
				}));

				const { response, itemKeys: updatedItemKeys, items } = await postItemsMultiPatch(getState, multiPatch, libraryKey);
				const itemKeysChanged = Object.values(response.raw.success);
				const partialError = response.isSuccess() ? null : new PartialWriteError(response.getErrors(), response);

				if(partialError && updatedItemKeys.length === 0) {
					throw partialError;
				}
				// if some items failed to write, RECEIVE_ also carries the partial error
				dispatch({
					type: RECEIVE_ADD_TAGS_TO_ITEMS,
					libraryKey,
					itemKeys: updatedItemKeys,
					itemKeysChanged,
					tagsToToggle,
					items,
					response,
					partialError,
					id,
				});
				if(partialError) {
					reject(partialError);
				} else {
					resolve();
				}
			} catch(error) {
				dispatch({
					type: ERROR_ADD_TAGS_TO_ITEMS,
					error,
					itemKeys,
					libraryKey,
					tagsToToggle,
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

const addToCollection = (itemKeys, collectionKey, libraryKey = null) => {
	return async (dispatch, getState) => {
		libraryKey = libraryKey ?? getState().current.libraryKey;
		const id = requestTracker.id++;

		dispatch({
			type: PRE_ADD_ITEMS_TO_COLLECTION,
			itemKeys,
			collectionKey,
			libraryKey,
			id
		});

		return new Promise((resolve, reject) => {
			dispatch(
				queueAddToCollection(itemKeys, collectionKey, libraryKey, id, resolve, reject)
			);
		});
	};
}

const queueAddToCollection = (itemKeys, collectionKey, libraryKey, id, resolve, reject) => {
	return {
		queue: libraryKey,
		callback: async (next, dispatch, getState) => {
			try {
				dispatch({
					type: REQUEST_ADD_ITEMS_TO_COLLECTION,
					itemKeys,
					collectionKey,
					libraryKey,
					id
				});

				const stateItems = await getOrFetchItems(dispatch, getState, libraryKey, itemKeys);
				const multiPatch = itemKeys.map(key => ({
					key,
					collections: [
						...(new Set([
							...(stateItems[key].collections || []),
							collectionKey
						]))
					]
				}));

				const { response, itemKeys: updatedItemKeys, items } = await postItemsMultiPatch(getState, multiPatch, libraryKey);
				const itemKeysChanged = Object.values(response.raw.success);
				const partialError = response.isSuccess() ? null : new PartialWriteError(response.getErrors(), response);

				if(partialError && updatedItemKeys.length === 0) {
					throw partialError;
				}
				// if some items failed to write, RECEIVE_ also carries the partial error
				dispatch({
					type: RECEIVE_ADD_ITEMS_TO_COLLECTION,
					libraryKey,
					itemKeys: updatedItemKeys,
					itemKeysChanged,
					collectionKey,
					items,
					response,
					partialError,
					id,
				});
				if(partialError) {
					reject(partialError);
				} else {
					resolve();
				}
			} catch(error) {
				dispatch({
					type: ERROR_ADD_ITEMS_TO_COLLECTION,
					error,
					itemKeys,
					libraryKey,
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

const copyToLibrary = (itemKeys, sourceLibraryKey, targetLibraryKey, targetCollectionKeys = [], extraProperties = {}, depth = 0, aggrMultiPatch = null) => {
	if(!Array.isArray(targetCollectionKeys)) {
		if(targetCollectionKeys === null) {
			targetCollectionKeys = [];
		} else {
			targetCollectionKeys = [targetCollectionKeys];
		}
	}

	return async (dispatch, getState) => {
		const state = getState();
		const config = state.config;
		const { libraries } = state.config;

		const sourceLibrary = libraries.find(l => l.key === sourceLibraryKey);
		const targetLibrary = libraries.find(l => l.key === targetLibraryKey);


		// If one of the libraries is a personal library, store the relation with that item, whether
		// source or target, pointing to the URI of the other item. If both are groups, store the
		// relation on the new, copied item, since that's what the user definitely has access to.
		var shouldStoreRelationInSource;

		if(!sourceLibrary.isMyLibrary && !targetLibrary.isMyLibrary) {
			shouldStoreRelationInSource = false;
		} else {
			if(sourceLibrary.isMyLibrary) {
				shouldStoreRelationInSource = true;
			} else {
				shouldStoreRelationInSource = false;
			}
		}

		// ensure we have config of the target library. See #441
		if(get(state, ['libraries', targetLibraryKey, 'tagColors', 'lookup'], null) === null) {
			await dispatch(fetchLibrarySettings(targetLibraryKey, 'tagColors'));
		}

		itemKeys = itemKeys.filter(ik => {
			const sourceItem = state.libraries[sourceLibraryKey].items[ik];
			if (!sourceItem) {
				return false;
			}
			if (targetLibrary.isGroupLibrary && sourceItem.itemType === 'attachment' && sourceItem.linkMode === 'linked_file') {
				return false;
			}
			return true;
		});

		const newItems = await dispatch(
			createItems(
				itemKeys.map(ik => {
					const sourceItem = state.libraries[sourceLibraryKey].items[ik];
					// add 'owl:sameAs' relation for items and notes but not attachments or annotations (based on https://github.com/zotero/zotero/blob/c5a769285b31bde5e78ff51349adc5be8d23871f/chrome/content/zotero/collectionTree.jsx#L1636-L1661)
					const newRelations = (['attachment', 'annotation'].includes(sourceItem.itemType) || shouldStoreRelationInSource) ? sourceItem.relations : {
							...sourceItem.relations,
							'owl:sameAs': getItemCanonicalUrl({ libraryKey: sourceLibraryKey, itemKey: sourceItem.key })
						};
					return {
						...omit(sourceItem, ['key', 'version', 'collections', 'deleted', 'dateAdded', 'dateModified']),
						...extraProperties,
						collections: targetCollectionKeys,
						relations: newRelations
					};
				}), targetLibraryKey
			)
		);

		if(shouldStoreRelationInSource) {
			// newItems are in the same order as itemKeys
			const linkedItems = newItems
				.map((newItem, index) => ({ sourceItemKey: itemKeys[index], targetItemKey: newItem.key, itemType: newItem.itemType }))
				.filter(({ itemType }) => !['attachment', 'annotation'].includes(itemType));
			if (linkedItems.length) {
				// a failure is already shown as an error and must not stop the copy
				await dispatch(storeRelationInSource(
					linkedItems.map(li => li.sourceItemKey), linkedItems.map(li => li.targetItemKey), sourceLibraryKey, targetLibraryKey
				)).catch(() => {});
			}
		}

		const oldItems = newItems.map(
			(_newItem, index) => state.libraries[sourceLibraryKey].items[itemKeys[index]]
		);

		const registerUploadsPromises = newItems.map(async (newItem, index) => {
			if(newItem.itemType !== 'attachment') {
				return Promise.resolve();
			}
			const oldItem = oldItems[index];

			const { mtime, md5, filename } = oldItem;
			const fileSize = oldItem?.[Symbol.for('links')]?.enclosure?.length;

			if(!mtime || !md5 || !filename || !fileSize) {
				return Promise.resolve();
			}

			return await api(config.apiKey, config.apiConfig)
				.library(targetLibraryKey)
				.items(newItem.key)
				.registerAttachment(filename, fileSize, mtime, md5)
				.post();
		}).filter(Boolean);

		dispatch({
			type: REQUEST_REGISTER_FILE_ATTACHMENTS,
			libraryKey: targetLibraryKey,
		});

		try {
			const responses = (await Promise.all(registerUploadsPromises)).filter(Boolean);
			responses.sort((a, b) => a.getVersion() - b.getVersion());

			dispatch({
				type: RECEIVE_REGISTER_FILE_ATTACHMENTS,
				libraryKey: targetLibraryKey,
				responses
			});
		} catch(error) {
			dispatch({
				type: ERROR_REGISTER_FILE_ATTACHMENTS,
				libraryKey: targetLibraryKey,
				error
			});
			throw error;
		}

		const noteImagesMap = new Map();
		const newNotes = newItems.filter(ni => ni.itemType === 'note');
		for(const newNote of newNotes) {
			const imageAttachmentKeys = Array.from(
				newNote.note.matchAll(/data-attachment-key=(?:"|')([A-Z0-9]{8})(?:"|')/ig)
			).map(m => m[1]);
			noteImagesMap.set(newNote.key, imageAttachmentKeys);
		}

		if(depth === 0) {
			aggrMultiPatch = [];
		}

		const childItemsCopyPromises = itemKeys.map(async (ik, index) => {
				const newItem = newItems[index];
				// numChildren is left out where the API doesn't count children, e.g. annotations of EPUBs and snapshots
				const skipChildItems = newItem.itemType === 'annotation'
					|| newItem.linkMode === 'embedded_image'
					|| newItem.linkMode === 'linked_url'
					|| (newItem.itemType === 'attachment' && !Object.keys(READER_CONTENT_TYPES).includes(newItem.contentType))
					|| state.libraries[sourceLibraryKey].items[ik][Symbol.for('meta')]?.numChildren === 0;

				if (skipChildItems) {
					return;
				}

				await dispatch(fetchAllChildItems(ik, null, { current: { libraryKey: sourceLibraryKey }}));
				const childItemsKeys = get(getState(), ['libraries', sourceLibraryKey, 'itemsByParent', ik, 'keys'], []);
				if(childItemsKeys && childItemsKeys.length) {
					const newChildItemsChunked = await dispatch(chunkedAction(copyToLibrary, childItemsKeys, sourceLibraryKey, targetLibraryKey, [], { parentItem: newItem.key }, depth + 1, aggrMultiPatch));
					for (const { newItems: newChildItems, oldItems: oldChildItems } of newChildItemsChunked) {
						oldChildItems.forEach((oldChildItem, index) => {
							const newChildItem = newChildItems[index];
							if (noteImagesMap.get(newChildItem.parentItem)?.includes(oldChildItem.key)) {
								// Prep a patch that replaces oldChildItem.key with newChildItem.key in newParentItem.note
								const newParentItem = newItems.find(ni => ni.key === newChildItem.parentItem);
								let patch = aggrMultiPatch.find(p => p.key === newParentItem.key);
								if(!patch) {
									patch = pick(newParentItem, ['key', 'note']);
									aggrMultiPatch.push(patch);
								}
								patch.note = patch.note.replace(
									new RegExp(`data-attachment-key=(?:"|')${oldChildItem.key}(?:"|')`),
									`data-attachment-key="${newChildItem.key}"`
								);
							}
						});
					}
				}
		});

		await Promise.all(childItemsCopyPromises);

		if (depth === 0 && aggrMultiPatch.length) {
			// all note updates aggregated throughout recursive process as a single, multi-item POST update
			await dispatch(updateMultipleItems(aggrMultiPatch, targetLibraryKey));
		}

		return {
			newItems,
			oldItems
		};
	};
}

const storeRelationInSource = (itemKeys, targetItemKeys, sourceLibraryKey, targetLibraryKey) => {
	return async dispatch => {
		const id = requestTracker.id++;

		dispatch({
			type: PRE_STORE_RELATIONS_IN_SOURCE,
			itemKeys,
			libraryKey: sourceLibraryKey,
			targetLibraryKey,
			id,
		});

		return new Promise((resolve, reject) => {
			dispatch(
				queueStoreRelationInSource(itemKeys, targetItemKeys, sourceLibraryKey, targetLibraryKey, id, resolve, reject)
			);
		});
	}
}

const queueStoreRelationInSource = (itemKeys, targetItemKeys, sourceLibraryKey, targetLibraryKey, id, resolve, reject) => {
	return {
		queue: sourceLibraryKey,
		callback: async (next, dispatch, getState) => {
			try {
				dispatch({
					type: REQUEST_STORE_RELATIONS_IN_SOURCE,
					itemKeys,
					libraryKey: sourceLibraryKey,
					targetLibraryKey,
					id,
				});

				const stateItems = await getOrFetchItems(dispatch, getState, sourceLibraryKey, itemKeys);
				const multiPatch = itemKeys.map((ik, index) => {
					const sourceItem = stateItems[ik];
					const newItemKey = targetItemKeys[index];
					return {
						key: sourceItem.key,
						version: sourceItem.version,
						relations: {
							...sourceItem.relations,
							'owl:sameAs': getItemCanonicalUrl({ libraryKey: targetLibraryKey, itemKey: newItemKey })
						}
					}
				});

				const { response, itemKeys: updatedItemKeys } = await postItemsMultiPatch(getState, multiPatch, sourceLibraryKey);
				const partialError = response.isSuccess() ? null : new PartialWriteError(response.getErrors(), response);

				if(partialError && updatedItemKeys.length === 0) {
					throw partialError;
				}
				// if some items failed to write, RECEIVE_ also carries the partial error
				dispatch({
					itemKeys: updatedItemKeys,
					libraryKey: sourceLibraryKey,
					response,
					partialError,
					targetLibraryKey,
					type: RECEIVE_STORE_RELATIONS_IN_SOURCE,
					id,
				});
				if(partialError) {
					reject(partialError);
				} else {
					resolve();
				}
			} catch(error) {
				dispatch({
					error,
					libraryKey: sourceLibraryKey,
					targetLibraryKey,
					type: ERROR_STORE_RELATIONS_IN_SOURCE,
					id,
				});
				reject(error);
				throw error;
			} finally {
				next();
			}
		}
	};
}

const removeFromCollection = (itemKeys, collectionKey, libraryKey = null) => {
	return async (dispatch, getState) => {
		libraryKey = libraryKey ?? getState().current.libraryKey;
		const id = requestTracker.id++;

		dispatch({
				type: PRE_REMOVE_ITEMS_FROM_COLLECTION,
				itemKeys,
				collectionKey,
				libraryKey,
				id
			});

		return new Promise((resolve, reject) => {
			dispatch(
				queueRemoveFromCollection(itemKeys, collectionKey, libraryKey, id, resolve, reject)
			);
		});
	};
}

const queueRemoveFromCollection = (itemKeys, collectionKey, libraryKey, id, resolve, reject) => {
	return {
		queue: libraryKey,
		callback: async (next, dispatch, getState) => {
			try {
				dispatch({
					type: REQUEST_REMOVE_ITEMS_FROM_COLLECTION,
					itemKeys,
					collectionKey,
					libraryKey,
					id
				});

				const stateItems = await getOrFetchItems(dispatch, getState, libraryKey, itemKeys);
				const multiPatch = itemKeys.map(key => ({
					key,
					collections: stateItems[key].collections.filter(cKey => cKey !== collectionKey),
				}));

				const { response, itemKeys: updatedItemKeys, items } = await postItemsMultiPatch(getState, multiPatch, libraryKey);
				const itemKeysChanged = Object.values(response.raw.success);
				const partialError = response.isSuccess() ? null : new PartialWriteError(response.getErrors(), response);

				if(partialError && updatedItemKeys.length === 0) {
					throw partialError;
				}
				// if some items failed to write, RECEIVE_ also carries the partial error
				dispatch({
					type: RECEIVE_REMOVE_ITEMS_FROM_COLLECTION,
					libraryKey,
					itemKeys: updatedItemKeys,
					itemKeysChanged,
					collectionKey,
					items,
					response,
					partialError,
					id,
				});
				if(partialError) {
					reject(partialError);
				} else {
					resolve();
				}
			} catch(error) {
				dispatch({
					type: ERROR_REMOVE_ITEMS_FROM_COLLECTION,
					error,
					itemKeys,
					libraryKey,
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

// TODO: Migrate to `updateMultipleItems` to avoid multiple requests
const removeRelatedItem = (itemKey, relatedItemKey) => {
	return async (dispatch, getState) => {
		const state = getState();
		const { libraryKey } = state.current;
		const item = get(state, ['libraries', libraryKey, 'items', itemKey], null);
		const relatedItem = get(state, ['libraries', libraryKey, 'items', relatedItemKey], null);

		if(!item) {
			dispatch({
				type: 'ERROR_REMOVE_RELATED_ITEMS',
				error: `Item ${itemKey} is not found in local state`,
			});
			throw new Error(`Item ${itemKey} is not found in local state`);
		}

		if(!relatedItem) {
			dispatch({
				type: 'ERROR_REMOVE_RELATED_ITEMS',
				error: `Item ${relatedItemKey} is not found in local state`,
			});
			throw new Error(`Item ${relatedItemKey} is not found in local state`);
		}

		const patch1 = {
			relations: removeRelationByItemKey(
				relatedItemKey,
				item.relations,
				libraryKey
			)
		};

		const patch2 = {
			relations: removeRelationByItemKey(
				itemKey,
				relatedItem.relations,
				libraryKey
			)
		};

		await Promise.all([
			dispatch(updateItem(itemKey, patch1)),
			dispatch(updateItem(relatedItemKey, patch2)),
		]);
	};
}

const addRelatedItems = (itemKey, relatedItemKeys) => {
	return async (dispatch, getState) => {
		const { libraryKey } = getState().current;
		const items = await getOrFetchItems(dispatch, getState, libraryKey, [itemKey, ...relatedItemKeys]);
		const newRelations = mergeItemKeysRelations(items[itemKey].relations, relatedItemKeys, libraryKey, 'dc:relation');
		const relatedItemsPatches = relatedItemKeys.map(relatedItemKey => ({
			key: relatedItemKey,
			relations: mergeItemKeysRelations(items[relatedItemKey].relations, [itemKey], libraryKey, 'dc:relation')
		}));

		const multiItemPatch = [
			...relatedItemsPatches,
			{ key: itemKey, relations: newRelations },
		];

		return await dispatch(updateMultipleItems(multiItemPatch, libraryKey));
	};
}

const changeParentItem = (itemKeys, newParentItem, libraryKey = null) => {
	return async (dispatch, getState) => {
		const state = getState();
		libraryKey = libraryKey ?? state.current.libraryKey;
		const multiPatch = itemKeys.map(key => {
			const patch = { key, parentItem: newParentItem };
			if (newParentItem === false) {
				const item = state.libraries[libraryKey].items?.[key];
				const parentItem = state.libraries[libraryKey].items?.[item?.parentItem];
				// When clearing the parentItem, assign the attachment to the same collections as the previous parent item
				patch.collections = parentItem?.collections ?? [];
			} else {
				// If the new parent item is set, ensure the collections are cleared
				patch.collections = [];
			}
			return patch;
		});

		return await dispatch(updateMultipleItems(multiPatch, libraryKey));
	}
}

const migrateAttachmentNote = (attachmentKey, libraryKey) => {
	return async (dispatch, getState) => {
		const state = getState();
		if (libraryKey === undefined) {
			libraryKey = state.current.libraryKey;
		}
		const attachment = get(state, ['libraries', libraryKey, 'items', attachmentKey]);

		// Nothing to migrate, or a migration for this attachment is already in flight
		if (!attachment || !attachment.note
			|| get(state, ['libraries', libraryKey, 'attachmentsMigrateNote', attachmentKey, 'isMigrating'], false)) {
			return;
		}

		const id = getUniqueId();
		dispatch({
			id,
			data: { count: 1 },
			kind: 'migrate-attachment-note',
			libraryKey,
			type: BEGIN_ONGOING,
		});
		dispatch({
			type: REQUEST_MIGRATE_ATTACHMENT_NOTE,
			attachmentKey,
			libraryKey,
		});

		try {
			const noteTemplate = await dispatch(fetchItemTemplate('note'));
			const newNote = {
				...noteTemplate,
				note: attachment.note,
				// a child note cannot belong to collections, mirroring the invariant enforced in changeParentItem
				collections: attachment.parentItem ? [] : [...(attachment.collections ?? [])],
				relations: mapItemKeysToRelations([attachmentKey], libraryKey),
				...(attachment.parentItem ? { parentItem: attachment.parentItem } : {}),
			};
			const createdNote = await dispatch(createItem(newNote, libraryKey));
			await dispatch(updateItem(attachmentKey, {
				note: '',
				relations: mergeItemKeysRelations(attachment.relations ?? {}, [createdNote.key], libraryKey),
			}, libraryKey));

			dispatch({
				type: RECEIVE_MIGRATE_ATTACHMENT_NOTE,
				attachmentKey,
				libraryKey,
				note: createdNote,
			});
			return createdNote;
		} catch (error) {
			dispatch({
				type: ERROR_MIGRATE_ATTACHMENT_NOTE,
				attachmentKey,
				libraryKey,
				error,
				silent: true,
			});
		} finally {
			dispatch({ id, type: CLEAR_ONGOING }); // auto-dismiss
		}
	}
}

const chunkedAddToCollection = (itemKeys, ...args) => chunkedAction(addToCollection, itemKeys, ...args);

const chunkedToggleTagsOnItems = (itemKeys, ...args) => chunkedAction(toggleTagsOnItems, itemKeys, ...args);

const chunkedDeleteItems = (itemKeys, ...args) => chunkedAction(deleteItems, itemKeys, ...args);

const chunkedMoveItemsToTrash = (itemKeys, ...args) => chunkedAction(moveItemsToTrash, itemKeys, ...args);

const chunkedRecoverItemsFromTrash = (itemKeys, ...args) => chunkedAction(recoverItemsFromTrash, itemKeys, ...args);

const chunkedRemoveFromCollection = (itemKeys, ...args) => chunkedAction(removeFromCollection, itemKeys, ...args);

const chunkedChangeParentItem = (itemKeys, ...args) => chunkedAction(changeParentItem, itemKeys, ...args);

const chunkedCopyToLibrary = (itemKeys, sourceLibraryKey, ...args) => {
	return async dispatch => {
		// nothing is copied unless every item can be loaded
		if(!await dispatch(loadSelectedItems(itemKeys, sourceLibraryKey))) {
			return;
		}
		const id = getUniqueId();

		dispatch({
			id,
			data: {
				count: itemKeys.length,
			},
			kind: 'cross-library-copy-items',
			libraryKey: sourceLibraryKey,
			type: BEGIN_ONGOING,
		});

		try {
			await dispatch(chunkedAction(copyToLibrary, itemKeys, sourceLibraryKey, ...args));
		} catch(e) {
			console.error(e);
		} finally {
			dispatch({
				id,
				kind: 'cross-library-copy-items',
				libraryKey: sourceLibraryKey,
				type: COMPLETE_ONGOING,
			});
		}
	}
}

// EDTF dates (e.g. ranges, circa or BCE dates) and quoted literal dates are stored as typed, the
// same as in the desktop client, because strToISO() would reduce them to a plain year or date
const isDateKeptAsTyped = value => {
	const Zotero = getZotero();
	return /^["“].+["”]$/.test(value.trim())
		|| !!Zotero.Date.parseEDTF(value)
		|| Zotero.Date.looksLikeEDTF(value);
};

const updateItemWithMapping = (item, fieldKey, newValue) => {
	var patch = {
		[fieldKey]: newValue
	};

	return async (dispatch, getState) => {
		const { itemTypeFields, itemTypeCreatorTypes, mappings } = getState().meta;
		// when changing itemType, map fields from old type-specific to base types and then back to new item-specific types
		if(fieldKey === 'itemType') {
			const targetTypeFields = itemTypeFields[newValue];
			const targetTypeCreatorTypes = itemTypeCreatorTypes[newValue];

			const baseValues = {};
			if (item.itemType in mappings) {
				const namedToBaseMap = reverseMap(mappings[item.itemType]);
				Object.keys(item).forEach(fieldName => {
					if(fieldName in namedToBaseMap) {
						if(item[fieldName].toString().length > 0) {
							baseValues[namedToBaseMap[fieldName]] = item[fieldName];
						}
					}
				});
			}

			patch = { ...patch, ...baseValues };

			if (newValue in mappings) {
				const namedToBaseMap = mappings[newValue];
				const itemWithBaseValues = { ...item, ...baseValues };
				Object.keys(itemWithBaseValues).forEach(fieldName => {
					if(fieldName in namedToBaseMap) {
						patch[namedToBaseMap[fieldName]] = itemWithBaseValues[fieldName];
						patch[fieldName] = '';
					}
				});
			}

			// patch may now contain base-type keys mapped from old-item type-specific fields
			// but not present and not mapped to the target item type
			// these keys need to be removed in order to avoid triggering error 400
			const allowedFields = ['itemType', ...targetTypeFields.map(fieldDetails => fieldDetails.field)];
			Object.keys(patch).forEach(patchedKey => {
				if(!allowedFields.includes(patchedKey)) {
					delete patch[patchedKey];
				}
			});

			//if creator is invalid in target item type, pick first valid creator type
			if(item.creators && Array.isArray(item.creators)) {
				patch.creators = item.creators.map(creator => {
					if(typeof targetTypeCreatorTypes.find(c => c.creatorType === creator.creatorType) === 'undefined') {
						creator.creatorType = targetTypeCreatorTypes[0].creatorType;
					}
					return creator;
				});
			}
		}

		else if(fieldKey === 'accessDate' || fieldKey === 'date'||
			(item.itemType in mappings && 'date' in mappings[item.itemType] && fieldKey === mappings[item.itemType]['date'])
		) {
			if (fieldKey === 'accessDate' || !isDateKeptAsTyped(patch[fieldKey])) {
				const isoDate = getZotero().Date.strToISO(patch[fieldKey]);
				// strToISO() leaves an era marker in the year (e.g. "20BC-01" for "January 20BC"), which
				// isn't ISO and is misread when citing, so such dates are stored as typed
				if (isoDate && /^[0-9]{4}(-[0-9]{2}(-[0-9]{2})?)?$/.test(isoDate)) {
					patch[fieldKey] = isoDate;
				} else {
					// if parsing fails, try check for descriptive string e.g. "today"
					patch[fieldKey] = parseDescriptiveString(patch[fieldKey]);
				}
			}

			if(fieldKey === 'accessDate' && patch[fieldKey].match(/^([0-9]{4})-(1[0-2]|0[1-9])-(3[01]|0[1-9]|[12][0-9]) (2[0-3]|[01][0-9]):([0-5][0-9])$/)) {
				// If date follows ISO format but seconds are missing we silently append 00. See #464
				patch[fieldKey] += ':00';
			}
		}

		dispatch(updateItem(item.key, patch));
	}
}

const createAttachments = (filesData, { linkMode = 'imported_file', collection = null, libraryKey = null, parentItem = null } = {}) => {
	return async (dispatch, getState) => {
		const state = getState();
		const id = getUniqueId();

		if (libraryKey === null) {
			libraryKey = state.current.libraryKey;
		}
		const data = {
			count: filesData.length,
			collectionKey: collection,
			parentItemKey: parentItem,
			libraryKey
		};

		dispatch({
			id,
			data,
			kind: 'upload',
			libraryKey,
			type: BEGIN_ONGOING,
		});

		let createdItems;

		try {
			const attachmentTemplate = await dispatch(
				fetchItemTemplate('attachment', linkMode)
			);
			const attachmentItems = filesData.map(fd => ({
				...attachmentTemplate,
				collections: collection ? [collection] : [],
				contentType: sniffForMIMEType(fd.file) || fd.contentType,
				filename: fd.fileName,
				parentItem: parentItem || false,
				title: fd.fileName,
			}));

			createdItems = await dispatch(
				createItems(attachmentItems, libraryKey)
			);

			const uploadPromises = createdItems.map(async (item, index) => {
				const fd = filesData[index];
				await dispatch(uploadAttachment(item.key, fd, libraryKey));
			});

			await Promise.all(uploadPromises);

			const affectedParentItemKeys = createdItems.map(i => i.parentItem).filter(Boolean);

			if(affectedParentItemKeys.length > 0) {
				dispatch(fetchItemsByKeys(affectedParentItemKeys, {}, { current: { libraryKey }}));
			}

			return createdItems;
		} finally {
			dispatch({
				id,
				data: {
					...data,
					createdItemsKeys: createdItems?.length ? createdItems.map(i => i.key) : []
				},
				kind: 'upload',
				libraryKey,
				type: COMPLETE_ONGOING,
			});
		}
	}
}

const createAttachmentsFromDropped = (droppedFiles, options = {}) => {
	return async (dispatch, getState) => {
		const libraryKey = options.libraryKey ?? getState().current.libraryKey;
		const filesData = await getFilesData(droppedFiles);
		return await dispatch(createAttachments(filesData, { ...options, libraryKey }));
	}
}

const createLinkedUrlAttachments = (linkedUrlItems, { collection = null, parentItem = null } = {}) => {
	return async (dispatch, getState) => {
		const state = getState();
		const { libraryKey } = state.current;

		if(linkedUrlItems && !Array.isArray(linkedUrlItems)) {
			linkedUrlItems = [linkedUrlItems];
		}

		const attachmentTemplate = await dispatch(
			fetchItemTemplate('attachment', 'linked_url')
		);
		const attachmentItems = linkedUrlItems.map(({ url, title = '' }) => ({
			...attachmentTemplate,
			collections: collection ? [collection] : [],
			parentItem: parentItem || false,
			url, title
		}));

		const createdItems = await dispatch(
			createItems(attachmentItems, libraryKey)
		);

		return createdItems;
	}
}

// uploads new file and updates the attachment item with the new file's metadata
const updateAttachment = (attachmentKey, fd, libraryKey) => {
	return async (dispatch) => {
		const patch = {
			contentType: sniffForMIMEType(fd.file) || fd.contentType,
			filename: fd.fileName,
			title: fd.fileName,
		};

		const id = getUniqueId();
		dispatch({
			id,
			data: { count: 1 },
			kind: 'upload-new',
			libraryKey,
			type: BEGIN_ONGOING,
		});

		const updatePromise = dispatch(updateItem(attachmentKey, patch, libraryKey));
		const uploadPromise = dispatch(uploadAttachment(attachmentKey, fd, libraryKey));
		await Promise.allSettled([updatePromise, uploadPromise]);

		dispatch({
			id,
			data: { count: 1 },
			kind: 'upload-new',
			libraryKey,
			type: CLEAR_ONGOING, // auto-clear ongoing
		});
	}
}

const createItemOfType = (itemType, { collection = null } = {}) => {
	return async (dispatch, getState) => {
		const state = getState();
		const { libraryKey } = state.current;
		const template = await dispatch(fetchItemTemplate(itemType));
		const newItem = {
			...template,
			collections: collection ? [collection] : [],
		};
		return await dispatch(createItem(newItem, libraryKey));
	}
}

export {
    addToCollection,
	addRelatedItems,
    chunkedAddToCollection,
    chunkedCopyToLibrary,
    chunkedDeleteItems,
    chunkedMoveItemsToTrash,
    chunkedRecoverItemsFromTrash,
    chunkedRemoveFromCollection,
    chunkedToggleTagsOnItems,
	chunkedChangeParentItem,
	changeParentItem,
    copyToLibrary,
    createAttachments,
    createAttachmentsFromDropped,
    createItem,
    createItemOfType,
    createItems,
    createLinkedUrlAttachments,
    deleteItem,
    deleteItems,
    migrateAttachmentNote,
    moveItemsToTrash,
    patchAttachment,
    recoverItemsFromTrash,
    removeFromCollection,
    removeRelatedItem,
    renameAttachment,
    toggleTagsOnItems,
    updateItem,
    updateItemWithMapping,
    updateMultipleItems,
    uploadAttachment,
	updateAttachment,
};
