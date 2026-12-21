import { updateSchemaIfNewer } from '../actions/init';
import { isItemNewerThanSchema } from '../common/schema';

// Only items that the API returned for a read are checked. Items in other actions are partly local
// data: written items combine what was sent with the API's response, and an item stored before an
// item type change keeps the fields of its previous type.
const readResponseTypes = new Set(['MultiReadResponse', 'SingleReadResponse']);

const getReadItems = action => {
	if (!readResponseTypes.has(action.response?.getResponseType?.()) || !Array.isArray(action.items)) {
		return [];
	}
	return action.items;
};

// Fetches the API's schema, once per session, when the API returns an item that the schema in use
// doesn't fully describe -- e.g., the API has been updated to a newer schema since this release.
const schemaUpdateMiddleware = store => next => action => {
	const result = next(action);
	const items = getReadItems(action);

	if (items.length === 0) {
		return result;
	}

	const { meta } = store.getState();
	if (meta.hasRequestedSchemaUpdate || !meta.schema) {
		return result;
	}

	if (items.some(item => typeof item?.itemType === 'string' && isItemNewerThanSchema(item, meta.schema))) {
		store.dispatch(updateSchemaIfNewer());
	}

	return result;
};

export { schemaUpdateMiddleware };
