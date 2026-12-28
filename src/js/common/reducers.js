import { omit } from 'web-common/utils';

import { sortItemsByKey, compareItem, binarySearch } from '../utils';
import { getFieldNameFromSortKey } from '../utils';


// using splice condenses the array, deleting leaves holes
const replaceDuplicates = (entries, { getKey = entry => entry, useSplice = false } = {}) => {
	const seen = new Set();
	const deleteFn = useSplice ? i => entries.splice(i, 1) : i => delete entries[i] ;

	let i = entries.length;

	while(i--) {
		if(!entries[i]) {
			continue;
		}
		const key = getKey(entries[i]);
		if(seen.has(key)) {
			deleteFn(i);
		} else {
			seen.add(key);
		}
	}
	return entries;
}

const injectExtraItemKeys = (mappings, state, newKeys, items) => {
	if(!Array.isArray(newKeys)) { newKeys = [newKeys]; }
	if(!('totalResults' in state && 'keys' in state)) {
		// we don't know enough about target collection to make changes
		// clear what we know and exit
		return {};
	}
	const keys = [...state.keys];
	var hasHoles = false;
	var injectIterationEnd = keys.length;

	for(let i = 0; i < keys.length; i++) {
		if(typeof(keys[i]) === 'undefined') {
			hasHoles = true;
			injectIterationEnd = i;
			break;
		}
	}


	const { sortBy, sortDirection} = state;

	newKeys.forEach(newKey => {
		let injected = false;
		if(keys.includes(newKey)) {
			return;
		}
		if (sortBy && sortDirection) {
			for(let i = 0; i < injectIterationEnd; i++) {

				if(process.env.NODE_ENV === 'development') {
					if(!items[keys[i]]) {
						console.warn(`Key ${keys[i]} encountered but no item by that key exists in registry. This is probably a race condition.`);
					}

					if(!items[newKey]) {
						console.warn(`Key ${keys[i]} encountered but no item by that key exists in registry. This is probably a race condition.`);
					}
				}

				var comparisionResult = compareItem(
					mappings,
					items[keys[i]] || {},
					items[newKey] || {},
					sortBy
				);

				if(sortDirection === 'desc') {
					comparisionResult = comparisionResult * -1;
				}

				if(comparisionResult >= 0) {
					keys.splice(i, 0, newKey);
					injected = true;
					break;
				}
			}
		}
		if(!injected) { keys.push(newKey); }
	});

	return {
		...state,
		keys,
		unconfirmedKeys: hasHoles ? [...newKeys] : [],
		totalResults: keys.length
	}
}

const filterItemKeys = (state, removedKeys) => {
	if(!Array.isArray(removedKeys)) { removedKeys = [removedKeys]; }
	const keys = [...(state.keys || [])];
	var isCompleteSet = 'totalResults' in state &&
		'keys' in state &&
		state.totalResults === state.keys.length;
	var counter = 0;

	for(let i = keys.length - 1; i >= 0 ; i--) {
		if(removedKeys.includes(keys[i])) {
			keys.splice(i, 1);
			counter++;
		}
	}

	if(counter === 0) {
		return state;
	}

	if(isCompleteSet) {
		return {
			...state,
			keys,
			totalResults: keys.length
		}
	} else {
		return {
			...omit(state, 'totalResults'),
			keys
		}
	}
}

const filterTags = (state, removedTags) => {
	if(!Array.isArray(removedTags)) {
		removedTags = [removedTags];
	}

	if(!('totalResults' in state)) {
		// panic, force refetch tags
		return omit(state, ['pointer', 'totalTags', 'rawTags', 'tags', 'duplicatesCount', 'tagTypeLookup']);
	}

	const newRawTags = state.rawTags.filter(rt => rt ? !removedTags.includes(rt.tag) : true);
	const removedCount = state.rawTags.length - newRawTags.length;
	const tags = replaceDuplicates(newRawTags.map(t => t.tag), { useSplice: true });

	return {
		...state,
		pointer: state.pointer - removedCount,
		totalResults: state.totalResults - removedCount,
		rawTags: newRawTags,
		tags,
		duplicatesCount: newRawTags.length - tags.length,
		tagTypeLookup: omit(state.tagTypeLookup, removedTags)
	}
}

const populate = (state, newItems, action, keyName, processor = items => replaceDuplicates(items)) => {
	const { [keyName]: prevItems = [] } = state;
	const { queryOptions, totalResults } = action;
	const { start, limit, sort, direction } = queryOptions;

	const items = prevItems.slice(); // copy sparse array preserving empty slots
	items.length = totalResults;

	for(let i = 0; i < newItems.length; i++) {
		items[start + i] = newItems[i];
	}

	return {
		...state,
		[keyName]: processor(items),
		totalResults,
		sortBy: sort ? getFieldNameFromSortKey(sort) : undefined,
		sortDirection: direction,
		isFetching: false,
		isError: false,
		pointer: start + limit,
	}
}

const populateItemKeys = (state, newKeys, action) => {
	return populate(state, newKeys, action, 'keys');
}

const populateGroups = (state, newGroups, action) => {
	return populate(state, newGroups, action, 'groups', items => replaceDuplicates(items, { getKey: group => group.id }));
}

const populateTags = (state, newTags, action) => {
	const data = populate(state, newTags, action, 'rawTags', items => items); // keep duplicate tags in `rawTags`
	const tags = replaceDuplicates(data.rawTags.map(t => t.tag), { useSplice: true });

	const duplicatesCount = data.rawTags.length - tags.length;
	const pointer =('start' in action.queryOptions && 'limit' in action.queryOptions && !('tag' in action.queryOptions)) ?
		data.pointer : state.pointer;
	const totalResults = action.queryOptions.tag ? state.totalResults : action.totalResults;

	const tagTypeLookup = newTags.reduce((acc, rawTag) => {
		acc[rawTag.tag] = rawTag.type;
		return acc;
	}, (state.tagTypeLookup || {}));

	return {
		...data,
		duplicatesCount,
		pointer: Math.max(pointer ?? 0, state.pointer ?? 0),
		tags,
		tagTypeLookup,
		totalResults,
	};
}

const updateFetchingState = ({ requests: prevRequests = [] } = {}, action) => {
	const start = 'queryOptions' in action ? action.queryOptions.start : null;
	const limit = 'queryOptions' in action ? action.queryOptions.limit : null;

	const end = start + limit;
	// the same range can be requested more than once at a time, so completed requests are matched by id
	const requests = action.type.startsWith('REQUEST') ?
		[...prevRequests, [start, end, action.id]] :
		prevRequests.filter(r => r[2] !== action.id);

	return {
		requests,
		isFetching: requests.length > 0
	};
}

// Tags are reset when e.g. a new search starts, a response to a request made before that is outdated
const receiveTags = (state = {}, action) => {
	if(!state.requests?.some(r => r[2] === action.id)) {
		return {};
	}
	return {
		...populateTags(state, action.tags, action),
		...updateFetchingState(state, action),
	};
}

// Only the latest request for colored tags counts, outcome of any earlier one is ignored
const updateColoredTags = (state = {}, action) => {
	if(action.type.startsWith('REQUEST')) {
		return { isFetchingColoredTags: true, coloredTagsRequestId: action.id };
	}
	if(state.coloredTagsRequestId !== action.id) {
		return {};
	}
	return {
		isFetchingColoredTags: false,
		...(action.type.startsWith('RECEIVE') ? { coloredTags: action.tags.map(t => t.tag) } : {}),
	};
}

const sortItemKeysOrClear = (mappings, state, items, sortBy, sortDirection) => {
	var isCompleteSet = 'totalResults' in state &&
		'keys' in state &&
		state.totalResults === state.keys.length;
	var keys = [];

	if('keys' in state) {
		for(let i = 0; i < state.keys.length; i++) {
			if(typeof(state.keys[i]) === 'undefined') {
				isCompleteSet = false;
				break;
			}
		}
	}

	if(isCompleteSet) {
		keys = [...state.keys];
		sortItemsByKey(
			mappings,
			keys,
			sortBy,
			sortDirection,
			itemKey => items[itemKey]
		);
	} else if('totalResults' in state) {
		keys = new Array(state.totalResults);
	}

	return { ...state, keys, sortBy, sortDirection };
}

const detectItemsChanged = ({ items, libraryKey }, allItems = {}, check = () => true) => {
	if(!items || !libraryKey) {
		return false;
	}
	return items.filter(newItem => check(newItem, allItems[newItem.key]));
}

const detectIfItemsChanged = ({ items, libraryKey }, allItems = {}, check = () => true) => {
	if(!items || !libraryKey) {
		return [];
	}
	return items.some(newItem => check(newItem, allItems[newItem.key]));
}

const injectTrashedCollections = (itemsState, collectionsState, dataObjectsState, meta) => {
	let trashedCollections = collectionsState.keys
		.map(key => dataObjectsState[key])
		.filter(collection => {
			if(!collection.deleted) {
				return false;
			}
			// if itemsState is queryState, execute query on collections locally
			if (itemsState?.current?.q.length) {
				if (!collection.name.toLowerCase().includes(itemsState.current.q.toLowerCase())) {
					return false;
				}
			}
			return true;
	});

	// Skip collections that are children of other trashed collections
	const trashedCollectionKeys = new Set(trashedCollections.map(collection => collection.key));
	trashedCollections = trashedCollections.filter(collection => !trashedCollectionKeys.has(collection.parentCollection));

	if (!('keys' in itemsState) || itemsState.keys.length === 0) {
		return { ...itemsState, keys: trashedCollections.map(collection => collection.key), injectPoints: trashedCollections.map((_, i) => i), totalCount: trashedCollections.length };
	}

	const compareFn = (keyA, keyB) => {
		return compareItem(meta.mappings, dataObjectsState[keyA], dataObjectsState[keyB], itemsState.sortBy);
	};
	const compareInSortOrder = (keyA, keyB) => {
		return itemsState.sortDirection === 'asc' ? compareFn(keyA, keyB) : compareFn(keyB, keyA);
	};

	// Items not fetched yet cannot be compared, so a collection is placed among the fetched items
	// only: right before the first fetched item that sorts after it, or at the end.
	const fetchedIndices = [];
	const fetchedKeys = [];
	itemsState.keys.forEach((key, index) => {
		if (key) {
			fetchedIndices.push(index);
			fetchedKeys.push(key);
		}
	});

	const placements = trashedCollections.map(collection => {
		const position = binarySearch(fetchedKeys, collection.key, compareFn, itemsState.sortDirection);
		const itemIndex = position < fetchedIndices.length ? fetchedIndices[position] : itemsState.keys.length;
		return { key: collection.key, itemIndex };
	});
	placements.sort((a, b) => (a.itemIndex - b.itemIndex) || compareInSortOrder(a.key, b.key));

	const keysTrash = [...itemsState.keys];
	for (let i = placements.length - 1; i >= 0; i--) {
		keysTrash.splice(placements[i].itemIndex, 0, placements[i].key);
	}
	const indices = placements.map(({ itemIndex }, i) => itemIndex + i);

	return { ...itemsState, keys: keysTrash, injectPoints: indices, totalCount: itemsState.totalResults + trashedCollections.length };
}

export {
	detectIfItemsChanged,
	detectItemsChanged,
	filterItemKeys,
	filterTags,
	injectExtraItemKeys,
	injectTrashedCollections,
	populateGroups,
	populateItemKeys,
	populateTags,
	receiveTags,
	sortItemKeysOrClear,
	updateColoredTags,
	updateFetchingState,
};
