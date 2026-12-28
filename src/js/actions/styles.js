'use strict';

import { REQUEST_FETCH_STYLES, RECEIVE_FETCH_STYLES, ERROR_FETCH_STYLES } from '../constants/actions';
import { runWithRetries } from './request';

const requestStyles = async (stylesSourceUrl, options) => {
	const response = await fetch(stylesSourceUrl, options);
	if (!response.ok) {
		throw new Error(`Style list download failed with status ${response.status}`);
	}
	return await response.json();
};

const fetchStyles = () => {
	return async (dispatch, getState) => {
		const { stylesSourceUrl } = getState().config;

		dispatch({
			type: REQUEST_FETCH_STYLES,
			stylesSourceUrl
		});

		try {
			const { isFromCacheFallback, stylesData } = await runWithRetries(async attempt => {
				try {
					return { isFromCacheFallback: false, stylesData: await requestStyles(stylesSourceUrl) };
				} catch (error) {
					if (attempt > 0) {
						throw error;
					}
					// try to fall back for a cached version
					return { isFromCacheFallback: true, stylesData: await requestStyles(stylesSourceUrl, { cache: 'force-cache' }) };
				}
			});

			dispatch({
				type: RECEIVE_FETCH_STYLES,
				isFromCacheFallback,
				stylesSourceUrl,
				stylesData,
			});
			return stylesData;
		} catch (error) {
			console.error(error);
			dispatch({
				type: ERROR_FETCH_STYLES,
				stylesSourceUrl,
				error: 'List of citation styles could not be downloaded.',
			});
		}
	}
}

export { fetchStyles };
