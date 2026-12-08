import '@testing-library/jest-dom'
import { http, HttpResponse, delay } from 'msw'
import { setupServer } from 'msw/node'
import { screen, waitFor } from '@testing-library/react'

import { renderWithProviders } from './utils/render';
import { MainZotero } from '../src/js/component/main';
import { setupMSWLifecycle } from './utils/msw-lifecycle';
import { applyAdditionalJestTweaks } from './utils/common';
import minState from './fixtures/state/minimal.json';

applyAdditionalJestTweaks();

describe('Loading Screen', () => {
	let settingsRequested = false;
	let collectionsRequestCounter = 0;

	const handlers = [
		http.get('https://api.zotero.org/users/475425/settings/tagColors', () => {
			settingsRequested = true;
			return HttpResponse.json({});
		}),
		http.get('https://api.zotero.org/users/475425/collections', async ({ request }) => {
			// the first request (start is 0) is immediate, subsequent requests are delayed so we get a spinner
			await delay(Number(new URL(request.url).searchParams.get('start')) > 0 ? 100 : 0);
			collectionsRequestCounter++;
			return HttpResponse.json([], {
				headers: { 'Total-Results': '5142' },
			});
		}),
		http.get('https://api.zotero.org/users/475425/items/top', () => {
			return HttpResponse.json([], {
				headers: {
					'Total-Results': '0',
				},
			});
		}),
		http.get('https://api.zotero.org/users/475425/items/top/tags', () => {
			return HttpResponse.json([], {
				headers: {
					'Total-Results': '0',
				},
			});
		})
	];

	const server = setupServer(...handlers);
	setupMSWLifecycle(server);

	beforeEach(() => {
		delete window.location;
		window.jsdom.reconfigure({ url: 'http://localhost/testuser' });
		settingsRequested = false;
		collectionsRequestCounter = 0;
	});

	test('Shows Z while fetching data', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: minState });
		expect(screen.getByRole('img', { name: 'Loading' })).toBeInTheDocument();
		await waitFor(() => expect(settingsRequested).toBe(true));
	});

	test('Shows spinner if large number of collections is detected', async () => {
		renderWithProviders(<MainZotero />, { preloadedState: minState });
		expect(screen.getByRole('img', { name: 'Loading' })).toBeInTheDocument();
		await waitFor(() => expect(screen.getByRole('progressbar')).toBeInTheDocument());
		expect(screen.getByRole('progressbar')).toBeInTheDocument();
		// we report 5142 collections, that's 52 requests, 100 items per request.
		// Use >= because after the loading screen completes, the Library component mounts
		// and may trigger additional collection fetches (count mismatch: 0 actual vs 5142 reported).
		await waitFor(() => expect(collectionsRequestCounter).toBeGreaterThanOrEqual(52));
	});

	test('Progress reflects the number of collections received', async () => {
		const totalCollections = 1000;
		let releaseRemainingPages;
		const remainingPagesGate = new Promise(resolve => { releaseRemainingPages = resolve; });
		const makeCollection = index => {
			const key = `C${String(index).padStart(7, '0')}`;
			return {
				key, version: 1, meta: { numCollections: 0, numItems: 0 },
				data: { key, version: 1, name: `Collection ${index}`, parentCollection: false, relations: {} },
			};
		};
		server.use(
			http.get('https://api.zotero.org/users/475425/collections', async ({ request }) => {
				const searchParams = new URL(request.url).searchParams;
				const start = Number(searchParams.get('start'));
				const limit = Number(searchParams.get('limit'));
				if (start > 0) {
					await remainingPagesGate;
				}
				const collections = Array.from({ length: limit }, (_, i) => makeCollection(start + i));
				return HttpResponse.json(collections, { headers: { 'Total-Results': String(totalCollections) } });
			})
		);
		renderWithProviders(<MainZotero />, { preloadedState: minState });
		// only the first page of 100 has been received
		await waitFor(() => expect(screen.getByRole('progressbar')).toHaveValue(10));
		releaseRemainingPages();
		await waitFor(
			() => expect(screen.queryByRole('img', { name: 'Loading' })).not.toBeInTheDocument(),
			{ timeout: 5000 }
		);
	});

	test('Retries fetching tag colours until it succeeds', async () => {
		let settingsRequestCounter = 0;
		server.use(
			http.get('https://api.zotero.org/users/475425/settings/tagColors', () => {
				settingsRequestCounter++;
				// 404 is what a library without tag colours responds with
				return new HttpResponse(null, { status: settingsRequestCounter === 1 ? 400 : 404 });
			}),
			http.get('https://api.zotero.org/users/475425/collections', () => {
				return HttpResponse.json([], { headers: { 'Total-Results': '0' } });
			})
		);
		renderWithProviders(<MainZotero />, { preloadedState: minState });
		expect(screen.getByRole('img', { name: 'Loading' })).toBeInTheDocument();
		await waitFor(
			() => expect(screen.queryByRole('img', { name: 'Loading' })).not.toBeInTheDocument(),
			{ timeout: 5000 }
		);
		expect(settingsRequestCounter).toBe(2);
	});
});
