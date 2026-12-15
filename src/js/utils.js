import { configureZoteroShim, getZotero } from 'web-common/zotero';

import columnProperties from './constants/column-properties';

const splice = (array, at, count = 0, ...items) => {
	if (at == null) {
		at = array.length;
	}

	return [
		...array.slice(0, at),
		...items,
		...array.slice(at + count)
	];
};

//@TODO: deprecate this in favor of ?. syntax
const get = (src, path, fallback) => {
	if(typeof(src) === 'undefined' || src === null) {
		return fallback;
	}
	if(!path || !path.length) {
		return src;
	}

	const parts = Array.isArray(path) ? path : path.split('.');

	var obj = src;
	var i, ii;

	for(i = 0, ii = parts.length; i < ii; i++) {
		// eslint-disable-next-line no-prototype-builtins
		if(!obj.propertyIsEnumerable(parts[i])) {
			return fallback;
		}

		obj = obj[parts[i]];

		if(obj === null) {
			return (i !== ii - 1) ? fallback : obj;
		}
	}

	return obj;
};

const transform = (src, path, f, fallback = {}) => {
	return f(get(src, path) || fallback);
};

const reverseMap = map => {
	return Object.keys(map).reduce((acc, key) => {
		acc[map[key]] = key;
		return acc;
	}, {});
};

const deduplicate = array => [...(new Set(array))];

const deduplicateByKey = (array, key) => deduplicateByHash(array, item => item[key]);

const deduplicateByHash = (array, hasher) => {
	const seen = {};

	return array.filter(i => {
		if(hasher(i) in seen) {
			return false;
		} else {
			seen[hasher(i)] = true;
			return true;
		}
	});
};

const getItemCanonicalUrl = ({ libraryKey, itemKey }) =>
	`http://zotero.org/${libraryKey.startsWith('u') ? 'users' : 'groups'}/${libraryKey.slice(1)}/items/${itemKey}`;

const getItemFromCanonicalUrl = url => {
	const match = url.match('https?://zotero.org/(users|groups)/([0-9]+)/items/([A-Z0-9]{8})');
	if(match) {
		const [, libraryType, libraryID, itemKey] = match;
		const libraryKey = `${libraryType === 'users' ? 'u' : 'g'}${libraryID}`;
		return { libraryKey, itemKey };
	}
	return null;
}

const getItemFromApiUrl = url => {
	const matchResult = url.match(/\/items\/([A-Z0-9]{8})/);
	if (matchResult) {
		return matchResult[1];
	}
	return null;
}


/**
 * Merges new related item keys with existing relations and returns updated relations.
 *
 * @param {Object} relations - The current object of relations (i.e., key is relation type, value is a canonical URL (or an array of)).
 * @param {Array<string>} newRelatedItemsKeys - Array of new related item keys to add.
 * @param {string} libraryKey - The key identifying the library context.
 * @param {string} [relationType='dc:relation'] - The type of relation to use
 * @returns {Object} The updated relation object
 */
const mergeItemKeysRelations = (relations, newRelatedItemsKeys, libraryKey, relationType = 'dc:relation', shouldRemoveEmpty = true, allowCrossLibraryRelations = false) => {
	const oldRelatedItemKeys = mapRelationsToItemKeys(relations, libraryKey, relationType, shouldRemoveEmpty, allowCrossLibraryRelations);
	const mergedRelatedItemKeys = deduplicate([...oldRelatedItemKeys, ...newRelatedItemsKeys]);

	return {
		...relations,
		...mapItemKeysToRelations(mergedRelatedItemKeys, libraryKey, relationType)
	}
}

const mapItemKeysToRelations = (itemKeys, libraryKey, relationType='dc:relation') => {
	const relatedUrls = itemKeys.map(itemKey => getItemCanonicalUrl({ libraryKey, itemKey }));
	if(relatedUrls.length === 0) {
		return {};
	}
	return {
		[relationType]: relatedUrls.length > 1 ? relatedUrls : relatedUrls[0]
	};
}

const mapRelationsToItemKeys = (relations, libraryKey, relationType='dc:relation', shouldRemoveEmpty = true, allowCrossLibraryRelations = false) => {
	if (!(relationType in relations)) {
		return [];
	}
	var relatedUrls = Array.isArray(relations[relationType]) ? relations[relationType] : [relations[relationType]];

	const relatedItemKeys = relatedUrls.map(relatedUrl => {
		const itemData = getItemFromCanonicalUrl(relatedUrl)
		// cannot relate items in different libraries https://github.com/zotero/zotero/blob/f0a8c9ada38bae33593f331b36384d900e7f4d63/chrome/content/zotero/bindings/relatedbox.xml#L219-L225
		return itemData && (itemData.libraryKey === libraryKey || allowCrossLibraryRelations) ? itemData.itemKey : null;
	});

	return shouldRemoveEmpty ? relatedItemKeys.filter(Boolean) : relatedItemKeys;
};

const removeRelationByItemKey = (itemKey, relations, libraryKey, relationType='dc:relation') => {
	let relatedItemKeys = mapRelationsToItemKeys(relations, libraryKey, relationType, false);
	let index = relatedItemKeys.indexOf(itemKey);
	if(index === -1) {
		return relations;
	}
	let relatedUrls = Array.isArray(relations[relationType]) ? relations[relationType] : [relations[relationType]];
	relatedUrls.splice(index, 1);

	return {
		...relations,
		[relationType]: relatedUrls
	};
};

const isUndefinedOrNull = value =>
	typeof value === 'undefined' || value === null;

// API returns `name` as an empty string for users who haven't set one
const getUserDisplayName = user => user?.name || user?.username;

const getSortKeyForItemType = (mappings, sortKey, itemType) => {
	return itemType in mappings && sortKey in mappings[itemType] ?
		mappings[itemType][sortKey] : sortKey;
}

// Matches the API, which sorts titles without the first character if it is an opening bracket, quote,
// dash or space, and then also without any closing brackets, quotes, dashes and spaces at the end
const SORT_TITLE_PATTERN = /^[[({\-"'“‘ ](.*?)[\])}\-"'”’ ]*$/;
const getSortTitle = title => title?.replace(SORT_TITLE_PATTERN, '$1');

const getSortKeyValue = (mappings, item, sortBy = 'title') => {
	sortBy = columnProperties[sortBy].sortKey;

	if(!item) {
		return null;
	}

	if (!item.itemType && item.name && sortBy === 'title') {
		// must be a collection
		return getSortTitle(item.name);
	}

	if (item.itemType === 'note' && sortBy === 'title') {
		return getSortTitle(getZotero().Utilities.Item.noteToTitle(item.note || ''));
	}

	if(sortBy === 'creator') {
		return (item[Symbol.for('meta')] || {})['creatorSummary'];
	}
	if(sortBy === 'date') {
		return (item[Symbol.for('meta')] || {})['parsedDate'];
	}
	if(sortBy === 'addedBy') {
		// sorted by username rather than display name to match API `sort=addedBy`
		return item[Symbol.for('meta')]?.createdByUser?.username;
	}

	const value = item[getSortKeyForItemType(mappings, sortBy, item.itemType)];
	return sortBy === 'title' ? getSortTitle(value) : value;
}



const compareItem = (mappings, itemA, itemB, sortBy) => {
	var a = getSortKeyValue(mappings, itemA, sortBy);
	var b = getSortKeyValue(mappings, itemB, sortBy);

	// normalize nulls and empty values, if title, empty value is treated
	// as an empty string ("") and sorted first in ascending order
	// (e.g. before "a"), otherwise empty value is treated as null and sorted last
	if(sortBy === 'title') {
		if(isUndefinedOrNull(a)) {
			a = '';
		}
		if(isUndefinedOrNull(b)) {
			b = ''
		}
	} else {
		if(a == '') {
			a = null;
		}
		if(b == '') {
			b = null
		}
	}

	const compareResult = compare(a, b);

	// fallback for dateModified comparision
	if(compareResult === 0) {
		return compare(itemA?.dateModified, itemB?.dateModified);
	} else {
		return compareResult;
	}
}


//@NOTE: compare function treats empty strings, undefined and null values
//		 as equal to each other and indicates these should occur AFTER
//		 any actual values
const compare = (a, b) => {
	if(isUndefinedOrNull(a) && isUndefinedOrNull(b)) {
		return 0;
	}
	if(isUndefinedOrNull(a)) {
		return 1;
	}
	if(isUndefinedOrNull(b)) {
		return -1;
	}

	if(typeof(a) === 'number' && typeof(b) === 'number') {
		return a - b;
	}

	return a.localeCompare(b, undefined, { sensitivity: 'accent' });
}

const sortByKey = (items, key, direction = 'asc') => {
	items.sort((a, b) => {
		let aKeyValue = typeof(key) === 'function' ? key(a) : a[key];
		let bKeyValue = typeof(key) === 'function' ? key(b) : b[key];

		return direction === 'asc' ?
			compare(aKeyValue, bKeyValue) :
			compare(aKeyValue, bKeyValue) * -1;
	});
};

const sortItemsByKey = (mappings, items, key, direction = 'asc', getItem = item => item) => {
	items.sort((a, b) => direction === 'asc' ?
			compareItem(mappings, getItem(a), getItem(b), key) :
			compareItem(mappings, getItem(a), getItem(b), key) * -1
		);
}

const indexByGeneratedKey = (elements, keygenerator, processor = e => e) => {
	return elements.reduce((aggr, element) => {
		aggr[keygenerator(element)] = processor(element);
		return aggr;
	}, {});
}

const indexByKey = (elements, key = 'key', processor = e => e) => {
	return elements.reduce((aggr, element) => {
		aggr[element[key]] = processor(element);
		return aggr;
	}, {});
}

const enumerateObjects = (objects, key = 'id', start = 0) => {
	return objects.map((o, i) => ({ ...o, [key]: i + start }));
}

// TODO: move to common/event
const stopPropagation = ev => ev.stopPropagation();

const clamp = (number, min, max) => Math.max(min, Math.min(number, max));

// TODO: columns util, move elsewhere?
const resizeVisibleColumns = (visibleColumns, fractionBias, invert = false, isSecondIteration = false) => {
	const notLastColumn = cp => invert ? cp >= 0 : cp < visibleColumns.length;
	const adjustColumnuPointer = cp => invert ? cp - 1 : cp + 1;

	var columnPointer = invert ? visibleColumns.length -1 : 0;

	while (fractionBias !== 0 && notLastColumn(columnPointer)) {
		const minRemaningFractions = [...visibleColumns]
			.filter((_, index) => index !== columnPointer)
			.map(c => c.minFraction)
			.reduce((tmf, mf) => tmf + mf, 0);
		const maxFraction = 1 - minRemaningFractions;

		const newFraction = clamp(
			visibleColumns[columnPointer].fraction + fractionBias,
			visibleColumns[columnPointer].minFraction,
			maxFraction
		);

		const adjustedFraction = newFraction - visibleColumns[columnPointer].fraction;
		visibleColumns[columnPointer].fraction = newFraction;
		fractionBias -= adjustedFraction;
		columnPointer = adjustColumnuPointer(columnPointer);
	}

	const totalFraction = visibleColumns.reduce((acc, vc) => acc + vc.fraction, 0);
	const overflow = -(1 - totalFraction);

	if(!isSecondIteration && overflow > 0) {
		resizeVisibleColumns(visibleColumns, -overflow, !invert, true);
	}
}

const applyChangesToVisibleColumns = (visibleColumns, allColumns) => {
	visibleColumns.forEach(visibleColumn => {
		const targetColumnIndex = allColumns.findIndex(c => c.field == visibleColumn.field);
		if(targetColumnIndex > -1) {
			allColumns[targetColumnIndex] = visibleColumn;
		}
	});
	return allColumns;
}

const JSONTryParse = (json, fallback = {}) => {
	var output;
	try {
		output = JSON.parse(json);
	} catch {
		output = fallback
	}
	return output;
}

// Returns the input as is if it can't be decoded, e.g. because it contains a literal %
const safeDecodeURIComponent = str => {
	try {
		return decodeURIComponent(str);
	} catch {
		return str;
	}
}

// Whether a keydown belongs to an input method composition, e.g. the Enter that confirms a
// conversion. Safari reports that Enter with isComposing false, but keyCode 229
const isComposing = ev => !!(ev.nativeEvent ?? ev).isComposing || ev.keyCode === 229;

let lastId = 0;

const getUniqueId = (prefix = 'id') => {
    lastId++;
    return `${prefix}${lastId}`;
}

const isLikeURL = identifier => {
	// https://stackoverflow.com/a/3809435, modified to allow up to 9-char TLDs and IP addresses
	const urlRE = /^(https?:\/\/)?([-a-zA-Z0-9@:%._+~#=]{2,256}\.[a-z]{2,9}\b|((25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)(\.|\b)){4})(\S*)$/i;
	return !!identifier.match(urlRE);
}

const parseURL = url => {
	try {
		return new URL(url);
	} catch {
		return null;
	}
}

// URL parses "example.com:8080" as a URL with the scheme "example.com:"
const HOST_PORT_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+:\d/i;

// Returns a normalized http(s) URL or false. With `shouldTryHttp`, input without a scheme is
// assumed to be missing "http://"
const cleanURL = (url, shouldTryHttp = false) => {
	url = url.trim();
	const parsed = parseURL(url);

	if (parsed && ['http:', 'https:'].includes(parsed.protocol)) {
		return parsed.href;
	}

	const isSchemeless = !parsed || HOST_PORT_RE.test(url);
	if (shouldTryHttp && isSchemeless && /\w\.\w/.test(url)) {
		return parseURL('http://' + url)?.href ?? false;
	}

	return false;
}

// Desktop Zotero blocks these for linked URLs, see Zotero.Attachments.linkFromURL()
const LINKED_URL_BLOCKED_PROTOCOLS = ['javascript:', 'data:', 'chrome:', 'resource:', 'mailto:'];

// Linked URL attachments may point to other apps (e.g., zotero://, obsidian://), so any scheme
// is allowed unless blocked. Returns a normalized URL or false.
const cleanLinkedURL = url => {
	const httpURL = cleanURL(url, true);
	if (httpURL) {
		return httpURL;
	}

	const parsed = parseURL(url.trim());
	if (!parsed || LINKED_URL_BLOCKED_PROTOCOLS.includes(parsed.protocol)) {
		return false;
	}

	return parsed.href;
}

const cleanItemURL = item => {
	if (!item?.url) {
		return false;
	}

	return item.linkMode === 'linked_url' ? cleanLinkedURL(item.url) : cleanURL(item.url, true);
}

const getScrollContainerPageCount = (itemEl, containerEl) => {
	const containerHeight = containerEl.getBoundingClientRect().height;
	const itemHeight = itemEl.getBoundingClientRect().height;
	return Math.floor(containerHeight / itemHeight);
}

// Reads a px value, e.g. a custom property, from a CSSStyleDeclaration, 0 if it's missing
const readPx = (style, property) => parseFloat(style.getPropertyValue(property)) || 0;

// Natural width of an element's text, 0 if there is no element. scrollWidth is rounded, the extra
// pixel keeps text with a fractional width from being truncated.
const getTextWidth = element => element ? element.scrollWidth + 1 : 0;

// https://github.com/zotero/zotero/blob/5bb2486040fa1fc617c81b4aea756ba338584f6b/chrome/content/zotero/bindings/itembox.xml#L428-L440
const getDOIURL = doi => 'https://doi.org/'
									// Encode some characters that are technically valid in DOIs,
									// though generally not used. '/' doesn't need to be encoded.
									+  doi.replace(/#/g, '%23')
										.replace(/\?/g, '%3f')
										.replace(/%/g, '%25')
										.replace(/"/g, '%22');

const getLibraryKeyFromTopic = topic => {
	if(typeof topic !== 'string') {
		return null;
	}
	const matches = topic.match(/\/(users|groups)\/(\d+)/);
	if(matches) {
		return (matches[1] === 'groups' ? 'g' : 'u') + matches[2];
	}
	return null;
}

const getFieldNameFromSortKey = sortKey => {
	const matchingKeyValuePair = Object.entries(columnProperties)
		.find(([_, properties]) => properties.sortKey === sortKey); // eslint-disable-line no-unused-vars

	if(matchingKeyValuePair) {
		return matchingKeyValuePair[0];
	} else {
		console.warn(`Unrecognized sort key ${sortKey}. Using title instead.`);
		return 'title';
	}
}

const getAbortController = () => typeof(AbortController) === 'function' ? new AbortController() : null;

const getRequestTypeFromItemsSource = itemsSource => {
	switch(itemsSource) {
		case 'query': return 'ITEMS_BY_QUERY';
		case 'trash': return 'TRASH_ITEMS';
		case 'publications': return 'PUBLICATIONS_ITEMS';
		case 'collection': return 'ITEMS_IN_COLLECTION';
		default: case 'top': return 'TOP_ITEMS';
	}
}

const processIdentifierMultipleItems = (items, itemTypes, isUrl = false) => Object.entries(items).map(([key, value]) => ({
	key,
	source: isUrl ? 'url' : 'identifier',
	title: typeof value === 'string' ? value : value.title,
	description: value.description,
	itemType: value.itemType ? ((itemTypes.find(it => it.itemType == value.itemType) || {}).localized || value.itemType) : null
}));

const vec2dist = (a, b) => {
	if(Array.isArray(a) && a.length === 2 && Array.isArray(b) && b.length === 2) {
		const dx = a[0] - b[0], dy = a[1] - b[1];
		return Math.sqrt(dx * dx + dy * dy);
	}
}

const cede = (delay = 0) => new Promise(resolve => setTimeout(resolve, delay));

/* Enables opening a URL in a new tab circumventing popup blockers, including silent popup blocker
in Safari iOS (#452). Should only be called synchroneusly from trusted events (preferable click as
some events don't work in some browsers). New tab is opened immediately to avoid popup blocker,
then, once `getURLPromise` settles, correct URL is loaded into the new tab or, if `getURLPromise`
returns false or throws an error, new tab will be closed. */
const openDelayedURL = getURLPromise => {
	const windowReference = window.open();

	if(!windowReference) {
		throw new Error('Failed to open a window.');
	}

	getURLPromise.then(url => {
		if(url) {
			windowReference.location = url;
		} else {
			windowReference.close();
		}
	});

	getURLPromise.catch(() => windowReference.close());
}

const parseBase64File = encoded => {
	const parts = encoded.split(',');
	const mimeType = parts[0].match(/:(.*?);base64/)?.[1];
	const decodedData = atob(parts[1]);
	const bytes = new Uint8Array(decodedData.length);
	for (var i = 0; i < decodedData.length; i++) {
		bytes[i] = decodedData.charCodeAt(i);
	}
	return { mimeType, bytes };
}

const getNextSibling = (elem, selector) => {
	let sibling = elem.nextElementSibling;

	while (sibling) {
		if (sibling.matches(selector)) {
			return sibling;
		}
		sibling = sibling.nextElementSibling;
	}
};

const getPrevSibling = (elem, selector) => {
	let sibling = elem.previousElementSibling;

	while (sibling) {
		if (sibling.matches(selector)) {
			return sibling;
		}
		sibling = sibling.previousElementSibling;
	}
};

let emojiRegex;

// Symbols such as ★, ☼ or ♫ are no longer Extended_Pictographic as of Unicode 17, but remain
// Other_Symbol. That category has to be confined to the pictographic blocks, otherwise Braille
// patterns, Kangxi radicals and CJK compatibility symbols are matched as well.
const pictographicSymbols = String.raw`[\p{So}&&[☀-➿\u{1F000}-\u{1FAFF}]]`;

// Regional indicators are left out because country flags are matched as RGI_Emoji sequences
const nonEmojiSymbols = String.raw`[©®™\u{1F1E6}-\u{1F1FF}]`;

try {
	// Either match RGI_Emoji (which includes country flags) or any character followed by the Variation Selector-16
	// Requires "v" flag which is only available in modern browsers
	emojiRegex = new RegExp(String.raw`(?:(?:\p{RGI_Emoji}|[[\p{Extended_Pictographic}${pictographicSymbols}]--${nonEmojiSymbols}])(?!\uFE0F)|.\uFE0F)+`, "gv");
} catch {
	try {
		// Browsers without "v" flag support predate Unicode 17, where Extended_Pictographic still covers symbols
		emojiRegex = new RegExp(String.raw`(?:(?![©®™])\p{Extended_Pictographic}(?!\uFE0F)|.\uFE0F)+`, "gu");
		console.warn("Using legacy emoji regex. Some emoji may be missing in the items table.");
	} catch {
		emojiRegex = null;
		console.warn("Emoji extraction disabled.");
	}
}

// https://github.com/zotero/zotero/blob/d1d4065dae77786cf3312d88f86502182a63c3ee/chrome/content/zotero/xpcom/data/tags.js#L844
const extractEmoji = str => {
	if(!emojiRegex) {
		return '';
	}
	return str.match(emojiRegex)?.[0] ?? '';
};

const containsEmoji = str => {
	let emoji = extractEmoji(str);
	return emoji.length > 0;
}

const isReaderCompatibleBrowser = () => {
	if (typeof structuredClone !== "function") {
		return false;
	}

	// Exclude Safari 15, See #568
	if (!navigator.userAgent.match(/Chrome|Chromium|Edge?|Firefox/i) && navigator.userAgent.match(/Safari/i) && navigator.userAgent.match(/Version\/15\.[0-6]/)) {
		return false;
	}

	return true;
}

const makeRequestsUpTo = (start, max, pageSize = 100) => {
	let nextPointer = start;
	const pages = [];
	while (nextPointer < max) {
		pages.push({ start: nextPointer, stop: nextPointer + pageSize - 1 });
		nextPointer += pageSize;
	}
	return pages;
};

// Splits `count` rows from `start` into the fewest pages of at most `maxPageSize` rows, with page
// sizes differing by at most one so that the last page is not left with only a few rows.
const splitIntoPages = (start, count, maxPageSize) => {
	const pageCount = Math.max(1, Math.ceil(count / maxPageSize));
	const pages = [];
	let pageStart = start;
	for (let i = 0; i < pageCount; i++) {
		const limit = Math.floor(count / pageCount) + (i < count % pageCount ? 1 : 0);
		pages.push({ start: pageStart, limit });
		pageStart += limit;
	}
	return pages;
};

// Like `Promise.all(items.map(fn))`, but starts items in order with at most `concurrency` running
// at once. Items not started because `shouldContinue` returned false have no result.
const mapWithConcurrency = async (items, concurrency, fn, shouldContinue = () => true) => {
	const results = new Array(items.length);
	let nextIndex = 0;
	const runNext = async () => {
		while (nextIndex < items.length && shouldContinue()) {
			const index = nextIndex++;
			results[index] = await fn(items[index]);
		}
	};
	await Promise.all(Array.from({ length: concurrency }, runNext));
	return results;
};

function binarySearch(array, item, compareFn, sortDirection) {
	let low = 0;
	let high = array.length;

	while (low < high) {
		let mid = Math.floor((low + high) / 2);
		const compare = sortDirection === 'asc' ? compareFn(array[mid], item) : compareFn(item, array[mid]);

		if (compare < 0) {
			low = mid + 1;
		} else {
			high = mid;
		}
	}

	return low;
}

function maxByKey(arrOfObjects, key) {
	// pick item with the highest value of key from an array of objects
	return arrOfObjects.reduce((max, obj) => obj[key] > max[key] ? obj : max, arrOfObjects[0]);
}

const alwaysTrue = () => true;

const configureZotero = schema => {
	const mockIntl = { locale: navigator?.language || 'en-US', formatMessage: ({ id, defaultMessage }) => defaultMessage || id };
	configureZoteroShim(schema, mockIntl);
};

export {
	alwaysTrue,
	applyChangesToVisibleColumns,
	binarySearch,
	cede,
	clamp,
	cleanItemURL,
	cleanLinkedURL,
	cleanURL,
	compare,
	compareItem,
	configureZotero,
	containsEmoji,
	deduplicate,
	deduplicateByHash,
	deduplicateByKey,
	enumerateObjects,
	extractEmoji,
	get,
	getAbortController,
	getDOIURL,
	getFieldNameFromSortKey,
	getItemCanonicalUrl,
	getItemFromCanonicalUrl,
	getItemFromApiUrl,
	getLibraryKeyFromTopic,
	getNextSibling,
	getPrevSibling,
	getRequestTypeFromItemsSource,
	getScrollContainerPageCount,
	getSortKeyValue,
	getTextWidth,
	getUniqueId,
	getUserDisplayName,
	indexByGeneratedKey,
	indexByKey,
	isComposing,
	isLikeURL,
	isReaderCompatibleBrowser,
	JSONTryParse,
	makeRequestsUpTo,
	mapItemKeysToRelations,
	mapRelationsToItemKeys,
	mapWithConcurrency,
	mergeItemKeysRelations,
	maxByKey,
	openDelayedURL,
	parseBase64File,
	processIdentifierMultipleItems,
	readPx,
	removeRelationByItemKey,
	resizeVisibleColumns,
	reverseMap,
	safeDecodeURIComponent,
	sortByKey,
	sortItemsByKey,
	splice,
	splitIntoPages,
	stopPropagation,
	transform,
	vec2dist
};
