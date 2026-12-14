/*
* @jest-environment ./test/utils/zotero-env.js
*/

import '@testing-library/jest-dom';
import { delay, http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { act, findAllByRole, findByRole, getByRole, screen, queryAllByRole, queryByRole, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from './utils/render';
import { getPatchedState, JSONtoState } from './utils/state';
import { MainZotero } from '../src/js/component/main';
import { setupStore } from '../src/js/store';
import { currentToggleTagByIndex } from '../src/js/actions/current';
import { toggleTagsOnItems } from '../src/js/actions/items-write';
import { PartialWriteError } from '../src/js/common/actions';
import { TOGGLE_ADD } from '../src/js/common/tags';
import { applyAdditionalJestTweaks, waitForPosition, getAccessibleLabel } from './utils/common';
import { setupMSWLifecycle } from './utils/msw-lifecycle';
import stateRaw from './fixtures/state/desktop-test-user-item-view.json';
import testUserTagsSuggestions from './fixtures/response/test-user-tags-suggestions.json';
import testUserTagsForItem from './fixtures/response/test-user-tags-for-item.json';
import testUserManageTags from './fixtures/response/test-user-manage-tags.json';
import testUserCollectionItemsTags from './fixtures/response/test-user-collection-items-tags.json';
import { maxColoredTags, maxConcurrentTagPages } from '../src/js/constants/constants';

const state = JSONtoState(stateRaw);

const makeTagNames = count => Array.from({ length: count }, (_, i) => `tag ${String(i).padStart(4, '0')}`);

const makeTagsResponse = (tagNames, request) => {
	const url = new URL(request.url);
	if(url.searchParams.has('tag')) {
		// colored tags check
		return HttpResponse.json([], { headers: { 'Total-Results': '0' } });
	}
	const start = parseInt(url.searchParams.get('start') ?? '0', 10);
	const limit = parseInt(url.searchParams.get('limit') ?? '25', 10);
	const page = tagNames.slice(start, start + limit).map(tag => ({ tag, links: {}, meta: { type: 0, numItems: 1 } }));
	return HttpResponse.json(page, { headers: { 'Total-Results': String(tagNames.length) } });
};

const makeTagPagesTracker = () => {
	const tracker = { starts: [], inFlight: 0, maxInFlight: 0 };
	tracker.track = async (request, holdResponse = () => delay(20)) => {
		const url = new URL(request.url);
		if(!url.searchParams.has('tag')) {
			tracker.starts.push(parseInt(url.searchParams.get('start') ?? '0', 10));
			tracker.inFlight++;
			tracker.maxInFlight = Math.max(tracker.maxInFlight, tracker.inFlight);
			await holdResponse(url);
			tracker.inFlight--;
		}
	};
	return tracker;
};

const allPageStarts = (count, pageSize = 100) => Array.from({ length: Math.ceil(count / pageSize) }, (_, i) => i * pageSize);

describe('Tags', () => {
	const handlers = [];
	const server = setupServer(...handlers)
	applyAdditionalJestTweaks();
	setupMSWLifecycle(server);

	beforeEach(() => {
		delete window.location;
		window.jsdom.reconfigure({ url: 'http://localhost/testuser/collections/WTTJ2J56/items/VR82JUX8/item-details' });;
	});

	test('Add a tag by picking a suggestion in side panel', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		const user = userEvent.setup();

		let libVersion = state.libraries.u1.sync.version;
		let postCounter = 0;
		server.use(
			http.get('https://api.zotero.org/users/1/items/VR82JUX8/children', () => {
				return HttpResponse.json([], {
					headers: { 'Total-Results': '0' }
				});
			}),
			http.get('https://api.zotero.org/users/1/tags', ({request}) => {
				const url = new URL(request.url);
				expect(url.searchParams.get('qmode')).toEqual('startswith');
				expect(url.searchParams.get('q')).toEqual('t');
				expect(url.searchParams.get('direction')).toEqual('asc');

				return HttpResponse.json(testUserTagsSuggestions, {
					headers: { 'Total-Results': '2' }
				});
			}),
			http.patch('https://api.zotero.org/users/1/items/VR82JUX8', async ({request}) => {
				const patch = await request.json();
				postCounter++;
				if(postCounter === 1) {
					expect(patch.tags).toEqual([{ tag: 'to read' }]);
				} else {
					expect(patch.tags).toContainEqual({ tag: 'to read' });
					expect(patch.tags).toContainEqual({ tag: 'today' });
				}
				return new HttpResponse(null, {
					status: 204,
					headers: { 'Last-Modified-Version': ++libVersion }
				});
			}),
			http.get('https://api.zotero.org/users/1/collections/WTTJ2J56/items/top/tags', () => {
				return HttpResponse.json(testUserTagsForItem, {
					headers: { 'Total-Results': '1' }
				});
			})
		);



		await user.click(screen.getByRole('tab', { name: 'Tags' }));
		await screen.findByRole('button', { name: 'Add Tag' });

		// item has no tags yet
		expect(screen.getByText('0 tags')).toBeInTheDocument();
		expect(screen.queryByRole('list', { name: 'Tags' })).not.toBeInTheDocument();

		await user.click(screen.getByRole('button', { name: 'Add Tag' }));
		await screen.findByRole('textbox', { name: 'Tag Name' });
		await user.type(screen.getByRole('textbox', { name: 'Tag Name' }), 't');
		const suggestions1 = await screen.findByRole('listbox', { name: 'Suggestions' });
		await findByRole(suggestions1, 'listitem', { name: 'to read' });
		expect(queryAllByRole(suggestions1, 'listitem')).toHaveLength(2);

		await user.click(getByRole(suggestions1, 'listitem', { name: 'to read' }));
		expect(postCounter).toBe(1);

		// item has one tag now
		const list1 = await screen.findByRole('list', { name: 'Tags' });
		const toReadTag = await findByRole(list1, 'listitem', { name: 'to read' });
		expect(toReadTag).toBeInTheDocument();
		expect(toReadTag.querySelector('svg.icon')).toHaveStyle({color:'rgb(255, 102, 102)'});

		expect(screen.getByText('1 tag')).toBeInTheDocument();

		// item has one tag (read-only textbox) + input field for another
		await waitFor(() => expect(screen.getAllByRole('textbox',
			{ name: 'Tag Name' })
		).toHaveLength(2));

		const tagInput = screen.getAllByRole('textbox',
			{ name: 'Tag Name' }
		).find(el => !el.getAttribute('aria-readonly'));

		expect(tagInput).toBeInTheDocument();
		expect(tagInput).toHaveFocus();

		await user.type(tagInput, 't');
		const suggestions2 = await screen.findByRole('listbox', { name: 'Suggestions' });
		await findByRole(suggestions2, 'listitem', { name: 'today' });

		// only one suggestion left (the other one is already added)
		expect(queryAllByRole(suggestions2, 'listitem')).toHaveLength(1);
		await user.keyboard('{arrowdown}{enter}');
		expect(postCounter).toBe(2);

		const list2 = await screen.findByRole('list', { name: 'Tags' });
		expect(await findByRole(list2, 'listitem', { name: 'to read' })).toBeInTheDocument();
		expect(await findByRole(list2, 'listitem', { name: 'today' })).toBeInTheDocument();
		expect(screen.getByText('2 tags')).toBeInTheDocument();
	});

	test('Pre-selected tag is shown first in the desktop tag selector and not duplicated', async () => {
		delete window.location;
		window.jsdom.reconfigure({ url: 'http://localhost/testuser/collections/WTTJ2J56/tags/Philosophy%20of%20Music/item-list' });

		server.use(
			http.get('https://api.zotero.org/users/1/collections/WTTJ2J56/items/top/tags', () => {
				return HttpResponse.json(testUserCollectionItemsTags, {
					headers: { 'Total-Results': String(testUserCollectionItemsTags.length) }
				});
			}),
			http.get('https://api.zotero.org/users/1/collections/WTTJ2J56/items/top', () => {
				return HttpResponse.json([], { headers: { 'Total-Results': '0' } });
			})
		);

		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();

		// Wait for the filtered tag list to load, then grab the two lists in the selector
		await screen.findByRole('button', { name: 'Political Theory' });
		const selectedList = document.querySelector('.tag-selector-list.selected-tags');
		const mainList = document.querySelector('.tag-selector-container .tag-selector-list:not(.selected-tags)');

		// The selected tag appears in a dedicated row at the top of the selector ...
		expect(getByRole(selectedList, 'button', { name: 'Philosophy of Music' })).toBeInTheDocument();

		// ... and is not duplicated among the remaining tags.
		expect(getByRole(mainList, 'button', { name: 'Political Theory' })).toBeInTheDocument();
		expect(queryByRole(mainList, 'button', { name: 'Philosophy of Music' })).not.toBeInTheDocument();
	});

	test('Add a color to a tag', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		const user = userEvent.setup();
		let hasBeenPosted = false;
		server.use(
			http.get('https://api.zotero.org/users/1/tags', () => {
				return HttpResponse.json(testUserManageTags, {
					headers: { 'Total-Results': '8' }
				});
			}),
			http.put('https://api.zotero.org/users/1/settings/tagColors', async ({request}) => {
				const tagColors = await request.json();
				expect(tagColors.value).toHaveLength(5);
				expect(tagColors.value).toContainEqual({
					'name': 'pathfinding',
					'color': '#A28AE5'
				});
				hasBeenPosted = true;
				return new HttpResponse(null, { status: 204 });
			})
		);

		await user.click(screen.getByRole('button', { name: 'Tag Selector Options' }));
		const manageTagsOpt = await screen.findByRole('menuitem', { name: 'Manage Tags' });
		await user.click(manageTagsOpt);
		const manageTagsModal = await screen.findByRole('dialog', { name: 'Manage Tags' });
		const list = await findByRole(manageTagsModal, 'list', { name: 'Tags' });
		const tagItem = await findByRole(list, 'listitem', { name: 'pathfinding' });
		const moreButton = getByRole(tagItem, 'button', { name: 'More' });
		await user.click(moreButton);
		const assignColorOpt = await screen.findByRole('menuitem', { name: 'Assign Color' });
		await user.click(assignColorOpt);
		const colorComboBox = screen.getByRole('combobox', { name: 'Color' });
		await user.click(getByRole(colorComboBox, 'option', { name: 'violet' }));
		expect(screen.getByRole('combobox', { name: 'Position' })).toHaveTextContent('5');
		await userEvent.click(screen.getByRole('button', { name: 'Set Color' }));
		expect(hasBeenPosted).toBe(true);
	});

	test('Remove a color from a tag', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		const user = userEvent.setup();
		let hasBeenPosted = false;

		server.use(
			http.get('https://api.zotero.org/users/1/tags', () => {
				return HttpResponse.json(testUserManageTags, {
					headers: { 'Total-Results': '8' }
				});
			}),
			http.put('https://api.zotero.org/users/1/settings/tagColors', async ({request}) => {
				const tagColors = await request.json();
				expect(tagColors.value).toHaveLength(3);
				expect(tagColors.value).not.toContainEqual({
					'name': 'to read',
					'color': '#FF6666'
				});
				hasBeenPosted = true;
				return new HttpResponse(null, { status: 204 });
			})
		);

		await user.click(screen.getByRole('button', { name: 'Tag Selector Options' }));
		const manageTagsOpt = await screen.findByRole('menuitem', { name: 'Manage Tags' });
		await user.click(manageTagsOpt);
		const manageTagsModal = await screen.findByRole('dialog', { name: 'Manage Tags' });
		const list = await findByRole(manageTagsModal, 'list', { name: 'Tags' });
		const tagItem = await findByRole(list, 'listitem', { name: 'to read' });
		const moreButton = getByRole(tagItem, 'button', { name: 'More' });
		await user.click(moreButton);
		await user.click(await screen.findByRole('menuitem', { name: 'Remove Color' }));
		expect(hasBeenPosted).toBe(true);
	});


	test('Filter tags in tag manager', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		const user = userEvent.setup();
		server.use(
			http.get('https://api.zotero.org/users/1/tags', () => {
				return HttpResponse.json(testUserManageTags, {
					headers: { 'Total-Results': '8' }
				});
			}),
		);

		await user.click(screen.getByRole('button', { name: 'Tag Selector Options' }));
		const manageTagsOpt = await screen.findByRole('menuitem', { name: 'Manage Tags' });
		await user.click(manageTagsOpt);
		const manageTagsModal = await screen.findByRole('dialog', { name: 'Manage Tags' });
		const list = await findByRole(manageTagsModal, 'list', { name: 'Tags' });
		expect(await findAllByRole(list, 'listitem')).toHaveLength(8);

		await user.type(screen.getByRole('searchbox', { name: 'Filter Tags' }), 'read');
		expect(await findAllByRole(list, 'listitem')).toHaveLength(1);
	});

	test('Filtering in the tag selector fetches the remaining pages with limited concurrency', async () => {
		const tagNames = makeTagNames(1234);
		const tracker = makeTagPagesTracker();
		server.use(
			http.get('https://api.zotero.org/users/1/collections/WTTJ2J56/items/top/tags', async ({ request }) => {
				await tracker.track(request);
				return makeTagsResponse(tagNames, request);
			}),
		);

		renderWithProviders(<MainZotero />, {
			preloadedState: getPatchedState(state, 'libraries.u1', { tagsByCollection: {} })
		});
		await waitForPosition();
		const user = userEvent.setup();

		await screen.findByRole('button', { name: 'tag 0000' });
		await user.type(screen.getByRole('searchbox', { name: 'Filter Tags' }), '1233');

		expect(await screen.findByRole('button', { name: 'tag 1233' })).toBeInTheDocument();
		expect(tracker.maxInFlight).toBe(maxConcurrentTagPages);
		expect(tracker.starts.toSorted((a, b) => a - b)).toEqual(allPageStarts(tagNames.length));
	});

	test('Filtering in tag manager fetches the remaining pages once, with limited concurrency', async () => {
		const tagNames = makeTagNames(1234);
		const tracker = makeTagPagesTracker();
		server.use(
			http.get('https://api.zotero.org/users/1/tags', async ({ request }) => {
				await tracker.track(request);
				return makeTagsResponse(tagNames, request);
			}),
		);

		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		const user = userEvent.setup();

		await user.click(screen.getByRole('button', { name: 'Tag Selector Options' }));
		await user.click(await screen.findByRole('menuitem', { name: 'Manage Tags' }));
		const manageTagsModal = await screen.findByRole('dialog', { name: 'Manage Tags' });
		await findByRole(manageTagsModal, 'listitem', { name: 'tag 0000' });

		await user.type(getByRole(manageTagsModal, 'searchbox', { name: 'Filter Tags' }), '1233');

		// the list is replaced by a spinner while the remaining pages load, so query the modal again
		expect(await findByRole(manageTagsModal, 'listitem', { name: 'tag 1233' })).toBeInTheDocument();
		expect(tracker.maxInFlight).toBe(maxConcurrentTagPages);
		expect(tracker.starts.toSorted((a, b) => a - b)).toEqual(allPageStarts(tagNames.length));
	});

	test('Remaining tag pages are not fetched for a different source after navigating away', async () => {
		const tagNames = makeTagNames(1234);
		const otherTagNames = makeTagNames(50);
		const tracker = makeTagPagesTracker();
		const otherTracker = makeTagPagesTracker();
		let releasePages;
		const pagesReleased = new Promise(resolve => { releasePages = resolve; });

		server.use(
			http.get('https://api.zotero.org/users/1/collections/WTTJ2J56/items/top/tags', async ({ request }) => {
				await tracker.track(request, url => url.searchParams.get('start') !== '0' && pagesReleased);
				return makeTagsResponse(tagNames, request);
			}),
			http.get('https://api.zotero.org/users/1/collections/I6WUED2Y/items/top/tags', async ({ request }) => {
				await otherTracker.track(request);
				return makeTagsResponse(otherTagNames, request);
			}),
			http.get('https://api.zotero.org/users/1/collections/I6WUED2Y/items/top', () => {
				return HttpResponse.json([], { headers: { 'Total-Results': '0' } });
			}),
		);

		renderWithProviders(<MainZotero />, {
			preloadedState: getPatchedState(state, 'libraries.u1', { tagsByCollection: {} })
		});
		await waitForPosition();
		const user = userEvent.setup();

		await screen.findByRole('button', { name: 'tag 0000' });
		await user.type(screen.getByRole('searchbox', { name: 'Filter Tags' }), '1233');
		await waitFor(() => expect(tracker.inFlight).toBe(maxConcurrentTagPages));

		await user.click(screen.getByRole('treeitem', { name: 'AI' }));
		await waitFor(() => expect(otherTracker.starts).toContain(0));

		releasePages();
		await waitFor(() => expect(tracker.inFlight).toBe(0));
		await act(() => new Promise(resolve => setTimeout(resolve, 100)));

		expect(tracker.starts.toSorted((a, b) => a - b)).toEqual(allPageStarts(100 * (maxConcurrentTagPages + 1)));
		expect(otherTracker.starts).toEqual([0]);
	});

	test('Remaining tag pages are fetched after returning to the source', async () => {
		const tagNames = makeTagNames(1234);
		const tracker = makeTagPagesTracker();
		const otherTracker = makeTagPagesTracker();
		let releasePages;
		const pagesReleased = new Promise(resolve => { releasePages = resolve; });

		server.use(
			http.get('https://api.zotero.org/users/1/collections/WTTJ2J56/items/top/tags', async ({ request }) => {
				await tracker.track(request, url => url.searchParams.get('start') !== '0' && pagesReleased);
				return makeTagsResponse(tagNames, request);
			}),
			http.get('https://api.zotero.org/users/1/collections/I6WUED2Y/items/top/tags', async ({ request }) => {
				await otherTracker.track(request);
				return makeTagsResponse(makeTagNames(50), request);
			}),
			http.get('https://api.zotero.org/users/1/collections/:collectionKey/items/top', () => {
				return HttpResponse.json([], { headers: { 'Total-Results': '0' } });
			}),
		);

		renderWithProviders(<MainZotero />, {
			preloadedState: getPatchedState(state, 'libraries.u1', { tagsByCollection: {} })
		});
		await waitForPosition();
		const user = userEvent.setup();

		await screen.findByRole('button', { name: 'tag 0000' });
		await user.type(screen.getByRole('searchbox', { name: 'Filter Tags' }), '1233');
		await waitFor(() => expect(tracker.inFlight).toBe(maxConcurrentTagPages));

		await user.click(screen.getByRole('treeitem', { name: 'AI' }));
		await waitFor(() => expect(otherTracker.starts).toContain(0));
		releasePages();
		await waitFor(() => expect(tracker.inFlight).toBe(0));

		await user.click(screen.getByRole('treeitem', { name: 'Dogs' }));

		expect(await screen.findByRole('button', { name: 'tag 1233' })).toBeInTheDocument();
		expect(tracker.starts.toSorted((a, b) => a - b)).toEqual(allPageStarts(tagNames.length));
	});

	test('Returning to the source while its tag pages are loading does not fetch them again', async () => {
		const tagNames = makeTagNames(1234);
		const tracker = makeTagPagesTracker();
		const otherTracker = makeTagPagesTracker();
		let releasePages;
		const pagesReleased = new Promise(resolve => { releasePages = resolve; });

		server.use(
			http.get('https://api.zotero.org/users/1/collections/WTTJ2J56/items/top/tags', async ({ request }) => {
				await tracker.track(request, url => url.searchParams.get('start') !== '0' && pagesReleased);
				return makeTagsResponse(tagNames, request);
			}),
			http.get('https://api.zotero.org/users/1/collections/I6WUED2Y/items/top/tags', async ({ request }) => {
				await otherTracker.track(request);
				return makeTagsResponse(makeTagNames(50), request);
			}),
			http.get('https://api.zotero.org/users/1/collections/:collectionKey/items/top', () => {
				return HttpResponse.json([], { headers: { 'Total-Results': '0' } });
			}),
		);

		renderWithProviders(<MainZotero />, {
			preloadedState: getPatchedState(state, 'libraries.u1', { tagsByCollection: {} })
		});
		await waitForPosition();
		const user = userEvent.setup();

		await screen.findByRole('button', { name: 'tag 0000' });
		await user.type(screen.getByRole('searchbox', { name: 'Filter Tags' }), '1233');
		await waitFor(() => expect(tracker.inFlight).toBe(maxConcurrentTagPages));

		await user.click(screen.getByRole('treeitem', { name: 'AI' }));
		await waitFor(() => expect(otherTracker.starts).toContain(0));
		await user.click(screen.getByRole('treeitem', { name: 'Dogs' }));
		releasePages();

		expect(await screen.findByRole('button', { name: 'tag 1233' })).toBeInTheDocument();
		expect(tracker.maxInFlight).toBe(maxConcurrentTagPages);
		expect(tracker.starts.toSorted((a, b) => a - b)).toEqual(allPageStarts(tagNames.length));
	});

	test('Returning to the source after its tag prefetch stopped resumes it at full concurrency', async () => {
		const tagNames = makeTagNames(3000);
		const tracker = makeTagPagesTracker();
		const otherTracker = makeTagPagesTracker();
		const lastStartBeforeLeaving = 100 * maxConcurrentTagPages;
		let releaseEarlierPages, releaseLastPage;
		const earlierPagesReleased = new Promise(resolve => { releaseEarlierPages = resolve; });
		const lastPageReleased = new Promise(resolve => { releaseLastPage = resolve; });
		const holdPage = url => {
			const start = parseInt(url.searchParams.get('start'), 10);
			if(start > 0 && start < lastStartBeforeLeaving) {
				return earlierPagesReleased;
			}
			if(start === lastStartBeforeLeaving) {
				return lastPageReleased;
			}
			return delay(20);
		};

		server.use(
			http.get('https://api.zotero.org/users/1/collections/WTTJ2J56/items/top/tags', async ({ request }) => {
				await tracker.track(request, holdPage);
				return makeTagsResponse(tagNames, request);
			}),
			http.get('https://api.zotero.org/users/1/collections/I6WUED2Y/items/top/tags', async ({ request }) => {
				await otherTracker.track(request);
				return makeTagsResponse(makeTagNames(50), request);
			}),
			http.get('https://api.zotero.org/users/1/collections/:collectionKey/items/top', () => {
				return HttpResponse.json([], { headers: { 'Total-Results': '0' } });
			}),
		);

		renderWithProviders(<MainZotero />, {
			preloadedState: getPatchedState(state, 'libraries.u1', { tagsByCollection: {} })
		});
		await waitForPosition();
		const user = userEvent.setup();

		await screen.findByRole('button', { name: 'tag 0000' });
		await user.type(screen.getByRole('searchbox', { name: 'Filter Tags' }), '2999');
		await waitFor(() => expect(tracker.inFlight).toBe(maxConcurrentTagPages));

		await user.click(screen.getByRole('treeitem', { name: 'AI' }));
		await waitFor(() => expect(otherTracker.starts).toContain(0));
		// all but one of the pages in flight finish while away, which stops the prefetch
		releaseEarlierPages();
		await waitFor(() => expect(tracker.inFlight).toBe(1));
		tracker.maxInFlight = 0;

		await user.click(screen.getByRole('treeitem', { name: 'Dogs' }));
		await waitFor(() => expect(tracker.maxInFlight).toBeGreaterThanOrEqual(maxConcurrentTagPages));
		releaseLastPage();

		expect(await screen.findByRole('button', { name: 'tag 2999' })).toBeInTheDocument();
		expect(new Set(tracker.starts)).toEqual(new Set(allPageStarts(tagNames.length)));
	});

	test('Navigating with a tag filter on fetches every tag page of the new source', async () => {
		const otherTagNames = makeTagNames(250).map(name => name.replace('tag', 'other'));
		const otherTracker = makeTagPagesTracker();

		server.use(
			http.get('https://api.zotero.org/users/1/collections/WTTJ2J56/items/top/tags', ({ request }) => {
				return makeTagsResponse(makeTagNames(50), request);
			}),
			http.get('https://api.zotero.org/users/1/collections/I6WUED2Y/items/top/tags', async ({ request }) => {
				await otherTracker.track(request);
				return makeTagsResponse(otherTagNames, request);
			}),
			http.get('https://api.zotero.org/users/1/collections/:collectionKey/items/top', () => {
				return HttpResponse.json([], { headers: { 'Total-Results': '0' } });
			}),
		);

		renderWithProviders(<MainZotero />, {
			preloadedState: getPatchedState(state, 'libraries.u1', { tagsByCollection: {} })
		});
		await waitForPosition();
		const user = userEvent.setup();

		await screen.findByRole('button', { name: 'tag 0000' });
		await user.type(screen.getByRole('searchbox', { name: 'Filter Tags' }), '49');
		expect(await screen.findByRole('button', { name: 'tag 0049' })).toBeInTheDocument();

		await user.click(screen.getByRole('treeitem', { name: 'AI' }));

		expect(await screen.findByRole('button', { name: 'other 0249' })).toBeInTheDocument();
		expect(otherTracker.starts.toSorted((a, b) => a - b)).toEqual(allPageStarts(otherTagNames.length));
	});

	test('Assign color should be disabled if at max tag colors', async () => {
		renderWithProviders(<MainZotero />,
			{ preloadedState: getPatchedState(
				state,
				'libraries.u1.tagColors', { value: Array(maxColoredTags).fill(0).map((n, i) => ({ tag: `Tag ${i}`, color: `#00000${i}` })) }
			)}
		);
		await waitForPosition();
		const user = userEvent.setup();

		server.use(
			http.get('https://api.zotero.org/users/1/tags', () => {
				return HttpResponse.json(testUserManageTags, {
					headers: { 'Total-Results': '8' }
				});
			}),
		);

		await user.click(screen.getByRole('button', { name: 'Tag Selector Options' }));
		const manageTagsOpt = await screen.findByRole('menuitem', { name: 'Manage Tags' });
		await user.click(manageTagsOpt);
		const manageTagsModal = await screen.findByRole('dialog', { name: 'Manage Tags' });
		const list = await findByRole(manageTagsModal, 'list', { name: 'Tags' });
		const tagItem = await findByRole(list, 'listitem', { name: 'pathfinding' });
		const moreButton = getByRole(tagItem, 'button', { name: 'More' });
		await user.click(moreButton);
		expect(await screen.findByRole('menuitem', { name: 'Assign Color' })).toBeDisabled();
	});

	test('Delete a tag from the dot menu', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		const user = userEvent.setup();
		let hasBeenDeleted = false;
		let libVersion = state.libraries.u1.sync.version;

		server.use(
			http.get('https://api.zotero.org/users/1/tags', () => {
				return HttpResponse.json(testUserManageTags, {
					headers: { 'Total-Results': '8' }
				});
			}),
			http.delete('https://api.zotero.org/users/1/tags', ({request}) => {
				const url = new URL(request.url);
				expect(url.searchParams.get('tag')).toEqual('pathfinding');
				expect(request.headers.get('If-Unmodified-Since-Version')).toEqual(String(libVersion));
				hasBeenDeleted = true;
				return new HttpResponse(null, {
					status: 204,
					headers: { 'Last-Modified-Version': String(++libVersion) }
				});
			})
		);

		await user.click(screen.getByRole('button', { name: 'Tag Selector Options' }));
		const manageTagsOpt = await screen.findByRole('menuitem', { name: 'Manage Tags' });
		await user.click(manageTagsOpt);
		const manageTagsModal = await screen.findByRole('dialog', { name: 'Manage Tags' });
		const list = await findByRole(manageTagsModal, 'list', { name: 'Tags' });
		const tagItem = await findByRole(list, 'listitem', { name: 'pathfinding' });
		const moreButton = getByRole(tagItem, 'button', { name: 'More' });
		await user.click(moreButton);
		const deleteTagOpt = await screen.findByRole('menuitem', { name: 'Delete Tag' });
		await user.click(deleteTagOpt);
		expect(hasBeenDeleted).toBe(true);
	});

	test('Duplicate tags are omitted in the tag manager', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		const user = userEvent.setup();
		const tagsWithDuplicates = [
			...testUserManageTags,
			{ ...testUserManageTags.find(t => t.tag === 'coding') }
		];
		server.use(
			http.get('https://api.zotero.org/users/1/tags', () => {
				return HttpResponse.json(tagsWithDuplicates, {
					headers: { 'Total-Results': '9' }
				});
			}),
		);

		await user.click(screen.getByRole('button', { name: 'Tag Selector Options' }));
		const manageTagsOpt = await screen.findByRole('menuitem', { name: 'Manage Tags' });
		await user.click(manageTagsOpt);
		const manageTagsModal = await screen.findByRole('dialog', { name: 'Manage Tags' });
		const list = await findByRole(manageTagsModal, 'list', { name: 'Tags' });
		const allListItems = await findAllByRole(list, 'listitem');

		// Even though the response contains 9 tags, duplicates should be ignored, so there should be 8 rows in the list with no empty rows.
		expect(allListItems).toHaveLength(8);
		expect(allListItems.map(getAccessibleLabel).filter(label => label.length === 0)).toHaveLength(0);
	});
});

describe('Coloured tag keys', () => {
	const server = setupServer();
	setupMSWLifecycle(server);

	test('Do nothing while the tag colours are not loaded', async () => {
		const testState = JSONtoState(stateRaw);
		testState.libraries.u1.tagColors = {};
		const store = setupStore(testState);
		const onStateChange = jest.fn();
		store.subscribe(onStateChange);

		await expect(store.dispatch(currentToggleTagByIndex(0))).resolves.toBeUndefined();
		expect(onStateChange).not.toHaveBeenCalled();
	});
});

describe('Partial tag writes', () => {
	const server = setupServer();
	setupMSWLifecycle(server);

	test('Receive the items that were written when writing others fails', async () => {
		const store = setupStore(JSONtoState(stateRaw));
		server.use(
			http.post('https://api.zotero.org/users/1/items', async ({ request }) => {
				const [written, failed] = await request.json();
				return HttpResponse.json({
					successful: { 0: { key: written.key, version: 411, data: { ...written, version: 411 } } },
					success: { 0: written.key },
					unchanged: {},
					failed: { 1: { key: failed.key, code: 400, message: 'Test failure' } },
				}, { headers: { 'Last-Modified-Version': '411' } });
			}),
		);

		await expect(store.dispatch(toggleTagsOnItems(['VR82JUX8', 'HHVQTHFT'], 'u1', ['cute'], TOGGLE_ADD)))
			.rejects.toBeInstanceOf(PartialWriteError);
		const { libraries, errors } = store.getState();
		expect(libraries.u1.items.VR82JUX8.tags).toEqual([{ tag: 'cute' }]);
		expect(libraries.u1.items.HHVQTHFT.tags).toEqual([{ tag: '⭐️' }]);
		expect(errors[0].message).toBe('Some updates failed.');
	});
});
