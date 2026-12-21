import {
	INVALIDATE_META_CACHE,
	RECEIVE_SCHEMA,
	RECEIVE_ITEM_TEMPLATE,
	REQUEST_SCHEMA_UPDATE,
} from '../constants/actions.js';
import { ignoredItemTypes } from '../constants/item-types.js';
import { getItemTypes, getMappings, locale } from '../common/schema.js';
import { sortByKey } from '../utils.js';

const itemTemplates = (state = {}, action) => {
	switch (action.type) {
		case RECEIVE_ITEM_TEMPLATE:
			return {
				...state,
				[action.itemType]: action.template
			};
		default:
			return state;
	}
};

const defaultState = {
	itemTypes: [],
	itemFields: [],
	itemTypeCreatorTypes: {},
	itemTypeFields: {},
	itemTemplates: {},
	invalidated: false,
	isUsingEmbeddedSchema: null,
	hasRequestedSchemaUpdate: false,
}

const getSortedByLabel = (entries) => { sortByKey(entries, 'label'); return entries; }

const meta = (state = { ...defaultState }, action) => {
	switch (action.type) {
		case RECEIVE_SCHEMA:
			return {
				...state,
				schema: action.schema,
				isUsingEmbeddedSchema: !!action?.embedded,
				itemTypes: getItemTypes(action.schema),
				itemTypeOptions: getSortedByLabel(
					action.schema.itemTypes
						.filter(({ itemType }) => !ignoredItemTypes.includes(itemType))
						.map(({ itemType }) => ({
							value: itemType, label: action.schema.locales?.[locale]?.itemTypes?.[itemType] ?? itemType
						}))
				),
				itemTypeFields: action.schema.itemTypes.reduce((acc, { itemType, fields }) => {
					acc[itemType] = fields.map(({ field }) => ({
						field, localized: action.schema.locales?.[locale]?.fields?.[field] ?? field
					}));
					return acc;
				}, {}),
				itemTypeCreatorTypes: action.schema.itemTypes.reduce((acc, { itemType, creatorTypes }) => {
					acc[itemType] = creatorTypes.map(({ creatorType, primary }) => ({
						creatorType, localized: action.schema.locales?.[locale]?.creatorTypes?.[creatorType] ?? creatorType, primary
					}));
					return acc;
				}, {}),
				itemTypeCreatorTypeOptions: action.schema.itemTypes.reduce((acc, { itemType, creatorTypes }) => {
					acc[itemType] = creatorTypes.map(({ creatorType }) => ({
						value: creatorType, label: action.schema.locales?.[locale]?.creatorTypes?.[creatorType] ?? creatorType
					}));
					return acc;
				}, {}),
				itemFields: action.schema.locales?.[locale]?.fields ?
					Object.entries(action.schema.locales[locale].fields).map(([field, localized]) => ({ field, localized })) :
					[],
				mappings: getMappings(action.schema),
			}
		case RECEIVE_ITEM_TEMPLATE:
			return {
				...state,
				itemTemplates: itemTemplates(state.itemTemplates, action)
			}
		case REQUEST_SCHEMA_UPDATE:
			return {
				...state,
				hasRequestedSchemaUpdate: true
			}
		case INVALIDATE_META_CACHE:
			return {
				...defaultState,
				invalidated: true
			}
	}

	return state;
};

export default meta;
