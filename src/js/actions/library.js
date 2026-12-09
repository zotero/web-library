import api from 'zotero-api-client';

import { requestTracker, requestWithBackoff } from '.';
import { cede } from '../utils';
import {
	REQUEST_LIBRARY_SETTINGS, RESET_LIBRARY,
	REQUEST_UPDATE_LIBRARY_SETTINGS, RECEIVE_UPDATE_LIBRARY_SETTINGS, ERROR_UPDATE_LIBRARY_SETTINGS,
	REQUEST_DELETE_LIBRARY_SETTINGS, RECEIVE_DELETE_LIBRARY_SETTINGS, ERROR_DELETE_LIBRARY_SETTINGS,
	PRE_UPDATE_LIBRARY_SETTINGS, CANCEL_UPDATE_LIBRARY_SETTINGS
} from '../constants/actions';

// Retries until the request succeeds, waiting between attempts as per the request schedule (see request.js)
const fetchLibrarySettings = (libraryKey, settingsKey) => {
	return async (dispatch, getState) => {
		const type = 'LIBRARY_SETTINGS';
		const payload = { libraryKey, settingsKey };
		const { config } = getState();

		const makeRequest = async () => {
			try {
				const response = await api(config.apiKey, config.apiConfig)
					.library(libraryKey)
					.settings(settingsKey)
					.get();
				const { value, version } = response.getData();
				return { value, version, response };
			} catch (error) {
				// 404 is a valid response for a library that has no settingsKey
				if (error?.response?.status === 404) {
					return { value: null, version: 0, response: error.response };
				}
				throw error;
			}
		};

		while(true) {
			const id = requestTracker.id++;
			dispatch({ type: REQUEST_LIBRARY_SETTINGS, id, ...payload });
			const outcome = await dispatch(requestWithBackoff(makeRequest, { id, type, payload }));
			if(outcome) {
				return outcome.value;
			}
			await cede(1000);
		}
	};
}


const updateLibrarySettings = (settingsKey, value, libraryKey = null, options = {}) => {
	return async (dispatch, getState) => {
		libraryKey = libraryKey ?? getState().current.libraryKey;
		const id = requestTracker.id++;

		return new Promise((resolve, reject) => {
			dispatch({
				type: PRE_UPDATE_LIBRARY_SETTINGS,
				settingsKey,
				value,
				libraryKey
			});

			dispatch(
				queueUpdateLibrarySettings(settingsKey, value, libraryKey, options, { resolve, reject, id })
			);
		});
	};
}

const queueUpdateLibrarySettings = (settingsKey, value, libraryKey, options, { resolve, reject, id }) => {
	return {
		queue: `${libraryKey}:${settingsKey}`, // independent queue for each library/settingsKey pair, does not block libraryKey queue
		callback: async (next, dispatch, getState) => {
			const state = getState();
			const config = state.config;
			const oldValue = state.libraries?.[libraryKey].settings?.entries?.[settingsKey];
			const version = options.version ?? oldValue?.version ?? 0;

			if (oldValue?.value === value) {
				dispatch({
					type: CANCEL_UPDATE_LIBRARY_SETTINGS,
					reason: 'no-change',
					settingsKey,
					value,
					libraryKey,
					id
				});
				resolve();
				next();
				return;
			}

			dispatch({
				type: REQUEST_UPDATE_LIBRARY_SETTINGS,
				settingsKey,
				value,
				libraryKey,
				id
			});
			try {
				const response = await api(config.apiKey, config.apiConfig)
					.library(libraryKey)
					.version(version)
					.settings(settingsKey)
					.put({ value });


				dispatch({
					type: RECEIVE_UPDATE_LIBRARY_SETTINGS,
					settingsKey,
					value,
					version: response.getVersion(),
					libraryKey,
					response,
					id
				});
				resolve();
			} catch (error) {
				if (error?.response?.status === 412 && (options.force || options.ignore)) {
					// remote version is newer, but we've been asked to force or ignore conflict
					let serverVersion = error.getVersion();
					dispatch({
						type: CANCEL_UPDATE_LIBRARY_SETTINGS,
						reason: options.force ? 'conflict-force' : 'conflict-ignore',
						localVersion: version,
						serverVersion,
						settingsKey,
						value,
						libraryKey,
						id
					});
					if (options.ignore) {
						dispatch(fetchLibrarySettings(libraryKey, settingsKey));
					} else if (options.force) {
						dispatch(updateLibrarySettings(settingsKey, value, libraryKey, { version: serverVersion }));
					}
					resolve();
				} else {
					dispatch({
						type: ERROR_UPDATE_LIBRARY_SETTINGS,
						settingsKey,
						value,
						libraryKey,
						error
					});
					reject(error);
					throw error;
				}
			} finally {
				next();
			}
		}
	}
}

const deleteLibrarySettings = (settingsKey, libraryKey) => {
	return async (dispatch, getState) => {
		const state = getState();
		const config = state.config;

		dispatch({
			type: REQUEST_DELETE_LIBRARY_SETTINGS,
			settingsKey,
			libraryKey
		});
		try {
			const response = await api(config.apiKey, config.apiConfig)
				.library(libraryKey)
				.settings(settingsKey)
				.delete();

			dispatch({
				type: RECEIVE_DELETE_LIBRARY_SETTINGS,
				settingsKey,
				libraryKey,
				response
			});
		} catch (error) {
			dispatch({
				type: ERROR_DELETE_LIBRARY_SETTINGS,
				settingsKey,
				libraryKey,
				error
			});
			throw error;
		}
	};
}

const resetLibrary = libraryKey => {
	return async dispatch => {
		dispatch({
			type: RESET_LIBRARY,
			libraryKey
		});
	};
}

export { deleteLibrarySettings, fetchLibrarySettings, resetLibrary, updateLibrarySettings };
