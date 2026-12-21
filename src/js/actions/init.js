import api from 'zotero-api-client';
import schema from 'zotero-schema/schema.json';
import { ERROR_SCHEMA_UPDATE, REQUEST_SCHEMA, REQUEST_SCHEMA_UPDATE, RECEIVE_SCHEMA, CONFIGURE } from '../constants/actions';
import { configureZotero } from '../utils';

const initialize = () => {
	configureZotero(schema);

	return async (dispatch) => {
		dispatch({ type: REQUEST_SCHEMA });
		dispatch({ type: RECEIVE_SCHEMA, schema, embedded: true });
	};
};

// Replaces the schema in use with the API's schema if the API's is newer
const updateSchemaIfNewer = () => {
	return async (dispatch, getState) => {
		const { config, meta } = getState();
		dispatch({ type: REQUEST_SCHEMA_UPDATE });

		try {
			// The API doesn't set Cache-Control for the schema, so a cached copy could otherwise be reused for weeks
			const response = await api(config.apiKey, config.apiConfig).schema().get({ cache: 'no-cache' });
			const latestSchema = response.getData();
			if (latestSchema.version > meta.schema.version) {
				configureZotero(latestSchema);
				dispatch({ type: RECEIVE_SCHEMA, schema: latestSchema });
			}
		} catch (error) {
			console.warn(`Failed to fetch the latest schema, continuing with schema version ${meta.schema.version}`, error);
			dispatch({ type: ERROR_SCHEMA_UPDATE, error, silent: true });
		}
	};
};

const configure = config => {
	return {
		...config,
		type: CONFIGURE,
	};
};

export { initialize, configure, updateSchemaIfNewer };
