import memoize from 'memoize-one';

// TODO: localization
const locale = 'en-US';

// Properties the API includes in the data of every item, which the schema doesn't list as fields
const nonFieldProperties = new Set([
	'key', 'version', 'itemType', 'creators', 'tags', 'collections', 'relations', 'dateAdded', 'dateModified',
	'deleted', 'inPublications',
]);

// Notes, attachments and annotations have properties that the API defines rather than the schema,
// so only their item type is checked
const nonRegularItemTypes = new Set(['note', 'attachment', 'annotation']);

const getSchemaLookups = memoize(schema => ({
	fields: new Map(schema.itemTypes.map(({ itemType, fields }) =>
		[itemType, new Set(fields.map(({ field }) => field))]
	)),
	creatorTypes: new Map(schema.itemTypes.map(({ itemType, creatorTypes }) =>
		[itemType, new Set(creatorTypes.map(({ creatorType }) => creatorType))]
	)),
}));

// Memoised so that the meta and libraries reducers, which both use these on RECEIVE_SCHEMA, share one result
const getItemTypes = memoize(schema => schema.itemTypes.map(({ itemType }) => ({
	itemType, localized: schema.locales?.[locale]?.itemTypes?.[itemType] ?? itemType
})));

const getMappings = memoize(schema => schema.itemTypes.reduce((acc, data) => {
	const itemTypeMappings = data.fields.reduce((fieldsAcc, fieldData) => {
		if ('baseField' in fieldData) {
			fieldsAcc[fieldData.baseField] = fieldData.field;
		}
		return fieldsAcc;
	}, {});
	if (Object.keys(itemTypeMappings).length > 0) {
		acc[data.itemType] = itemTypeMappings
	}
	return acc;
}, {}));

// Whether the item has an item type, a field or a creator type that `schema` doesn't define for it
const isItemNewerThanSchema = (item, schema) => {
	const { fields, creatorTypes } = getSchemaLookups(schema);
	const itemTypeFields = fields.get(item.itemType);

	if (!itemTypeFields) {
		return true;
	}

	if (nonRegularItemTypes.has(item.itemType)) {
		return false;
	}

	if (Object.keys(item).some(property => !nonFieldProperties.has(property) && !itemTypeFields.has(property))) {
		return true;
	}

	const itemTypeCreatorTypes = creatorTypes.get(item.itemType);
	return (item.creators ?? []).some(({ creatorType }) => !itemTypeCreatorTypes.has(creatorType));
};

export { getItemTypes, getMappings, isItemNewerThanSchema, locale };
