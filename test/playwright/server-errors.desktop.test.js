import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { test, expect } from "../utils/playwright-fixtures.js";
import { closeServer, loadFixtureState, makeCustomHandler } from "../utils/fixed-state-server.js";
import { passTime } from "../utils/request-backoff.js";
import searchByIdentifier from '../fixtures/response/search-by-identifier.json' with { type: 'json' };

const isItemsWrite = url => new URL(url).pathname === '/api/users/1/items';
const PDF_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'modules/pdf-worker/test/fixtures/pdf/full/1.pdf');
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test.describe('API server errors', () => {
	let server;

	test.afterEach(async () => {
		await closeServer(server);
	});

	const cases = [
		{
			status: 500,
			body: 'An error occurred',
			message: 'The Zotero server is temporarily unable to process this request. Please try again later.',
		},
		{
			status: 502,
			body: '<html><head><title>502 Bad Gateway</title></head><body>502 Bad Gateway</body></html>',
			message: 'The Zotero server is temporarily unable to process this request. Please try again later.',
		},
		{
			status: 503,
			body: 'Server updates in progress. Please try again in a few minutes.',
			message: 'Server updates in progress. Please try again in a few minutes.',
		},
	];

	for (const { status, body, message } of cases) {
		test(`Show a message when saving an item found by identifier keeps failing with ${status}`, async ({ page, serverPort }) => {
			const handlers = [
				makeCustomHandler('/_translate/search', searchByIdentifier),
			];
			server = await loadFixtureState('desktop-test-user-library-view', serverPort, page, handlers);

			let createAttempts = 0;
			await page.route(isItemsWrite, route => {
				if (route.request().method() !== 'POST') {
					return route.fallback();
				}
				createAttempts++;
				return route.fulfill({
					status,
					contentType: 'text/plain',
					body,
					headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': '*' },
				});
			});

			await page.getByRole('button', { name: 'Add By Identifier' }).click();
			const dialog = page.getByRole('dialog', { name: 'Add By Identifier' });
			await dialog.getByRole('textbox', { name: /Enter a URL/ }).fill('0312558066');
			await page.keyboard.press('Enter');

			// api client retries 5xx twice, with backoff, before giving up
			await expect(page.locator('.messages .message'))
				.toHaveText(new RegExp(`^Error\\s*${escapeRegExp(message)}$`), { timeout: 10000 });
			expect(createAttempts).toBe(3);
		});
	}

	const fileUrlCases = [
		{ status: 404, body: 'Not found', message: 'Requested file is not available. It might not have been synced yet.' },
		{ status: 403, body: 'Forbidden', message: 'Received error from Zotero server: Forbidden.' },
	];

	for (const { status, body, message } of fileUrlCases) {
		test(`Show a message when requesting an attachment's file fails with ${status}`, async ({ page, serverPort }) => {
			// the attachment details pane requests the file url as soon as the attachment is shown
			await page.route(url => url.pathname === '/api/users/1/items/UMPPCXU4/file/view/url', route => route.fulfill({
				status,
				contentType: 'text/plain',
				body,
				headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': '*' },
			}));
			const handlers = [
				makeCustomHandler('/api/users/1/collections/CSB4KZUU/items/top/tags', [], { totalResults: 0 }),
			];
			server = await loadFixtureState('desktop-test-user-top-level-attachment-view', serverPort, page, handlers);

			await expect(page.locator('.messages .message'))
				.toHaveText(new RegExp(`^Error\\s*${escapeRegExp(message)}$`));
		});
	}

	test(`Attachment details don't request a file url again after it fails`, async ({ page, serverPort }) => {
		let requestCount = 0;
		await page.route(url => url.pathname === '/api/users/1/items/UMPPCXU4/file/view/url', route => {
			requestCount++;
			return route.fulfill({
				status: 403,
				contentType: 'text/plain',
				body: 'Forbidden',
				headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': '*' },
			});
		});
		const handlers = [
			makeCustomHandler('/api/users/1/collections/CSB4KZUU/items/top/tags', [], { totalResults: 0 }),
		];
		server = await loadFixtureState('desktop-test-user-top-level-attachment-view', serverPort, page, handlers);

		await expect(page.locator('.messages .message')).toHaveCount(1);
		expect(requestCount).toBe(1);
	});

	test.describe('Reader', () => {
		const FILE_PATH = '/_pdf/document.pdf';
		// an initial request followed by three retries, which wait 1, 2 and 5 seconds
		const EXPECTED_ATTEMPTS = 4;
		const RETRIES_DURATION = 8;
		const corsHeaders = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': '*' };
		const failure = { status: 400, contentType: 'text/plain', body: 'Test failure', headers: corsHeaders };
		const handlers = [
			makeCustomHandler('/api/users/1/settings', { value: null, version: 0 }),
			makeCustomHandler('/api/', [], { totalResults: 0 }),
		];
		const patchState = state => {
			state.libraries.u1.attachmentsUrl = {};
			// annotations in the fixture belong to a different document than the one served here
			state.libraries.u1.itemsByParent.N2PJUHD6 = { keys: [], totalResults: 0, pointer: 100 };
			return state;
		};

		// `isUrlFailing` and `isFileFailing` are called with the number of the request, starting from 1
		const routeFile = async (page, serverPort, { isUrlFailing = () => false, isFileFailing = () => false }) => {
			const requests = { url: 0, file: 0 };
			await page.route(url => url.pathname === '/api/users/1/items/N2PJUHD6/file/view/url', route =>
				route.fulfill(isUrlFailing(++requests.url) ? failure : {
					contentType: 'text/plain',
					body: `http://localhost:${serverPort}${FILE_PATH}`,
					headers: corsHeaders,
				})
			);
			await page.route(url => url.pathname === FILE_PATH, route =>
				route.fulfill(isFileFailing(++requests.file) ? failure : { path: PDF_PATH, contentType: 'application/pdf' })
			);
			return requests;
		};

		const getReader = page => page.frameLocator('.reader-wrapper iframe');
		const getFirstPage = page => getReader(page).frameLocator('iframe').first()
			.locator('.page[data-page-number="1"] canvas').first();

		const recoverCases = [
			{ name: 'requesting a file url', options: { isUrlFailing: count => count === 1 }, expected: { url: 2, file: 1 } },
			{ name: 'downloading a file', options: { isFileFailing: count => count === 1 }, expected: { url: 2, file: 2 } },
		];

		for (const { name, options, expected } of recoverCases) {
			test(`Reader opens the document if ${name} fails once`, async ({ page, serverPort }) => {
				const requests = await routeFile(page, serverPort, options);
				server = await loadFixtureState('desktop-test-user-reader-view', serverPort, page, handlers, { patchState });

				await expect(getFirstPage(page)).toBeVisible();
				await expect(page.locator('.messages .message')).toHaveCount(0);
				expect(requests).toEqual(expected);
			});
		}

		const giveUpCases = [
			{
				name: 'requesting a file url',
				options: { isUrlFailing: () => true },
				expected: { url: EXPECTED_ATTEMPTS, file: 0 },
				message: 'Received error from Zotero server: Test failure.',
			},
			{
				name: 'downloading a file',
				options: { isFileFailing: () => true },
				expected: { url: EXPECTED_ATTEMPTS, file: EXPECTED_ATTEMPTS },
				message: 'Unexpected error: File download failed with status 400',
			},
		];

		for (const { name, options, expected, message } of giveUpCases) {
			test(`Reader gives up and shows a message if ${name} keeps failing`, async ({ page, serverPort }) => {
				const requests = await routeFile(page, serverPort, options);
				await page.clock.install();
				server = await loadFixtureState('desktop-test-user-reader-view', serverPort, page, handlers, { patchState });

				const spinner = page.locator('.reader-wrapper .spinner-wrapper');
				await expect(spinner).toBeVisible();
				await expect(page.locator('.messages .message')).toHaveCount(0);

				await passTime(page, RETRIES_DURATION);
				// time passed faster than requests were answered, so some of the last delay might be left
				await page.clock.resume();
				await expect(page.locator('.messages .message'))
					.toHaveText(new RegExp(`^Error\\s*${escapeRegExp(message)}$`), { timeout: 10000 });
				await expect(spinner).toBeHidden();
				expect(requests).toEqual(expected);

				await passTime(page, 60);
				expect(requests).toEqual(expected);
			});
		}

		test(`Reader doesn't request a file url again once the document is open`, async ({ page, serverPort }) => {
			const requests = await routeFile(page, serverPort, { isUrlFailing: count => count > 1 });
			await page.clock.install();
			server = await loadFixtureState('desktop-test-user-reader-view', serverPort, page, handlers, { patchState });
			await expect(getFirstPage(page)).toBeVisible();

			// file url expires after a minute
			await page.clock.fastForward(61000);
			// saving the new reading position re-renders the reader
			const positionSaved = page.waitForRequest(request => request.method() === 'PUT' && request.url().includes('/settings/lastPageIndex_u_N2PJUHD6'));
			await getReader(page).getByRole('button', { name: 'Next Page' }).click();
			await positionSaved;

			expect(requests).toEqual({ url: 1, file: 1 });
			await expect(page.locator('.messages .message')).toHaveCount(0);
		});
	});
});
