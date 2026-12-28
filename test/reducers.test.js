import { populateGroups, populateItemKeys, populateTags, updateFetchingState } from '../src/js/common/reducers';
import { ERROR_ITEMS_SECONDARY, QUERY_SECONDARY, REQUEST_ITEMS_SECONDARY } from '../src/js/constants/actions';
import secondary from '../src/js/reducers/secondary';

const receivePage = (start, limit, totalResults) => ({ queryOptions: { start, limit }, totalResults });

describe('populateTags', () => {
	test('lists a tag that is both manual and automatic once, counting the duplicate', () => {
		let state = populateTags({}, [{ tag: 'alpha', type: 0 }, { tag: 'beta', type: 0 }], receivePage(0, 2, 4));
		state = populateTags(state, [{ tag: 'beta', type: 1 }, { tag: 'gamma', type: 1 }], receivePage(2, 2, 4));

		expect(state.tags).toEqual(['alpha', 'beta', 'gamma']);
		expect(state.duplicatesCount).toBe(1);
		expect(state.rawTags).toHaveLength(4);
	});

	test('keeps placeholders for pages that have not arrived yet', () => {
		const state = populateTags({}, [{ tag: 'gamma', type: 0 }, { tag: 'delta', type: 0 }], receivePage(2, 2, 4));

		expect(state.tags).toHaveLength(4);
		expect(0 in state.tags).toBe(false);
		expect(1 in state.tags).toBe(false);
		expect(state.tags.slice(2)).toEqual(['gamma', 'delta']);
	});

	test('handles tens of thousands of tags arriving page by page quickly', () => {
		const totalResults = 20000;
		const limit = 100;
		let state = {};
		const startTime = performance.now();
		for (let start = 0; start < totalResults; start += limit) {
			const page = Array.from({ length: limit }, (_, i) => ({ tag: `tag-${start + i}`, type: 1 }));
			state = populateTags(state, page, receivePage(start, limit, totalResults));
		}

		expect(state.tags).toHaveLength(totalResults);
		expect(performance.now() - startTime).toBeLessThan(2000);
	});
});

describe('populateItemKeys', () => {
	test('keeps the later copy of a repeated key and leaves a gap where the earlier one was', () => {
		let state = populateItemKeys({}, ['AAAAAAAA', 'BBBBBBBB'], receivePage(0, 2, 4));
		state = populateItemKeys(state, ['AAAAAAAA', 'CCCCCCCC'], receivePage(2, 2, 4));

		expect(state.keys).toHaveLength(4);
		expect(0 in state.keys).toBe(false);
		expect(state.keys.slice(1)).toEqual(['BBBBBBBB', 'AAAAAAAA', 'CCCCCCCC']);
	});
});

describe('populateGroups', () => {
	test('compares groups by id', () => {
		let state = populateGroups({}, [{ id: 1, name: 'First' }, { id: 2, name: 'Second' }], receivePage(0, 2, 3));
		state = populateGroups(state, [{ id: 1, name: 'First, renamed' }], receivePage(2, 1, 3));

		expect(0 in state.groups).toBe(false);
		expect(state.groups.slice(1)).toEqual([{ id: 2, name: 'Second' }, { id: 1, name: 'First, renamed' }]);
	});
});

describe('updateFetchingState', () => {
	const queryOptions = { start: 0, limit: 50 };

	test('keeps fetching until every request for the same range has completed', () => {
		let state = updateFetchingState({}, { type: 'REQUEST_TOP_ITEMS', id: 1, queryOptions });
		state = updateFetchingState(state, { type: 'REQUEST_TOP_ITEMS', id: 2, queryOptions });

		state = updateFetchingState(state, { type: 'ERROR_TOP_ITEMS', id: 2, queryOptions });
		expect(state).toEqual({ requests: [[0, 50, 1]], isFetching: true });

		state = updateFetchingState(state, { type: 'RECEIVE_TOP_ITEMS', id: 1, queryOptions });
		expect(state).toEqual({ requests: [], isFetching: false });
	});

	test('ignores a completed request it does not know about, also when it is for the same range', () => {
		const state = updateFetchingState({ requests: [[0, 50, 2]] }, { type: 'RECEIVE_TOP_ITEMS', id: 1, queryOptions });

		expect(state).toEqual({ requests: [[0, 50, 2]], isFetching: true });
	});
});

describe('secondary', () => {
	const requestItems = id => ({ type: REQUEST_ITEMS_SECONDARY, id, queryOptions: { start: 0, limit: 50 } });

	test('forgets pending requests when the query changes', () => {
		let state = secondary(undefined, { type: QUERY_SECONDARY, query: { q: 'alpha' } });
		state = secondary(state, requestItems(1));
		state = secondary(state, { type: QUERY_SECONDARY, query: { q: 'beta' } });
		expect(state).toMatchObject({ requests: [], isFetching: false });

		state = secondary(state, requestItems(2));
		state = secondary(state, { ...requestItems(2), type: ERROR_ITEMS_SECONDARY });
		expect(state).toMatchObject({ requests: [], isFetching: false });
	});

	test('keeps pending requests when the query stays the same', () => {
		let state = secondary(undefined, { type: QUERY_SECONDARY, query: { q: 'alpha' } });
		state = secondary(state, requestItems(1));
		state = secondary(state, { type: QUERY_SECONDARY, query: { q: 'alpha' } });

		expect(state.requests).toEqual([[0, 50, 1]]);
	});
});
