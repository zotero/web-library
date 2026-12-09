/*
* @jest-environment ./test/utils/zotero-env.js
*/

import '@testing-library/jest-dom';
import { http, HttpResponse, delay } from 'msw'
import { setupServer } from 'msw/node';
import { getByRole, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event'
import { PDFWorker } from '../src/js/common/pdf-worker.js';

import { navigate, retrieveMetadata } from '../src/js/actions';
import { setupStore } from '../src/js/store';
import { renderWithProviders } from './utils/render';
import { JSONtoState, getPachtedStateMultiple } from './utils/state';
import { setupMSWLifecycle } from './utils/msw-lifecycle';
import { MainZotero } from '../src/js/component/main';
import { applyAdditionalJestTweaks, waitForPosition } from './utils/common';
import stateRaw from './fixtures/state/desktop-test-user-top-level-attachment-view.json';
import bitcoinStateRaw from './fixtures/state/desktop-test-user-top-level-attachment-view-2.json';
import recognizerResponseAttention from './fixtures/response/recognizer-response-attention.json';
import searchByIdentifier from './fixtures/response/search-by-identifier-recognize.json';
import responseAddByIdentifier from './fixtures/response/test-user-add-by-identifier-recognize.json';
import bitcoinResponseAddByIdentifier from './fixtures/response/test-user-add-by-identifier-recognize-2.json';

const mockedGetRecognizerData = jest.fn().mockReturnValue({
	filename: 'attention-is-all-you-need.pdf',
	metadata: {},
	// must pretend to have at least one word on page, otherwise pdf worker will skip recognition
	pages: [[612, 792, [[[[[0, 0, 0, 0, [[[[124.666, 74.1802, 167.6569, 84.5453, 11.9552, 1, 81.963, 0, 0, 0, 0, 0, 0, "Provided"]]]]]]]]]]],
	totalPages: 15
});

const mockedBitcoinGetRecognizerData = jest.fn().mockReturnValue({
	filename: 'bitcoin.pdf',
	metadata: {},
	// must pretend to have at least one word on page, otherwise pdf worker will skip recognition
	pages: [[612, 792, [[[[0, 0, 0, 0, [[[[134.3, 93.7982, 187.472, 110.6283, 14, 0, 107.6, 0, 0, 0, 0, 0, 0, "Bitcoin"]]]]]]]]]],
	totalPages: 9
});

jest.mock('../src/js/common/pdf-worker.js');


const state = JSONtoState(stateRaw);
const bitcoinState = JSONtoState(bitcoinStateRaw);

// State fixtures are generated from a live library that has no top-level attachment with a link mode
// other than imported_file, so these are derived from the imported_file fixture instead.
const getStateWithLinkMode = linkMode => getPachtedStateMultiple(state, [
	['libraries.u1.dataObjects.UMPPCXU4', { linkMode, url: 'https://example.com/attention-is-all-you-need.pdf' }],
	['libraries.u1.items.UMPPCXU4', { linkMode, url: 'https://example.com/attention-is-all-you-need.pdf' }],
]);

describe('Metadata Retrieval', () => {
	const handlers = [
		http.get('https://api.zotero.org/users/1/items/UMPPCXU4/file/view/url', () => {
			return HttpResponse.text('https://files.zotero.net/attention-is-all-you-need.pdf');
		}),
		http.get('https://files.zotero.net/attention-is-all-you-need.pdf', () => {
			return HttpResponse.text('');
		}),
		http.get('https://api.zotero.org/users/1/items/ZKT5WURW/file/view/url', () => {
			return HttpResponse.text('https://files.zotero.net/bitcoin.pdf');
		}),
		http.get('https://files.zotero.net/bitcoin.pdf', () => {
			return HttpResponse.text('');
		}),
		http.get('https://api.zotero.org/users/1/collections/CSB4KZUU/items/top/tags', () => {
			return HttpResponse.json([], { headers: { 'Total-Results': '0' } });
		}),
	];
	const server = setupServer(...handlers)
	applyAdditionalJestTweaks();
	setupMSWLifecycle(server);

	test('Recognize and Unrecognize PDF with an identifier', async () => {
		window.jsdom.reconfigure({ url: 'http://localhost/testuser/collections/CSB4KZUU/items/UMPPCXU4' });
		renderWithProviders(<MainZotero />, { preloadedState: state });
		await waitForPosition();
		const user = userEvent.setup();
		let hasPostedToRecognizeService = false;
		let hasBeenSearched = false;
		let hasCreatedParentItem = false;
		let hasPatchedAttachmentItem = false;
		let hasDeleted = false;
		let patchCounter = 0;
		let renameCounter = 0;
		let version = state.libraries.u1.sync.version;

		server.use(
			http.post('https://localhost/recognize/recognize', async ({ request }) => {
				const inputData = await request.json();
				expect(inputData.fileName).toBe('attention-is-all-you-need.pdf');
				expect(inputData.totalPages).toBe(15);
				hasPostedToRecognizeService = true;
				await delay(100);
				return HttpResponse.json(recognizerResponseAttention);
			}),
			http.post('https://localhost/translate/search', async ({ request }) => {
				const identifier = await request.text();
				expect(identifier).toMatch(/arxiv:\s+1706.03762/i);
				hasBeenSearched = true;
				await delay(100);
				return HttpResponse.json(searchByIdentifier);
			}),
			http.post('https://api.zotero.org/users/1/items', async ({ request }) => {
				const items = await request.json();
				expect(items[0].itemType).toBe('preprint');
				expect(items[0].DOI).toBe('10.48550/arXiv.1706.03762');
				expect(items[0].title).toEqual('Attention Is All You Need');
				expect(items[0].collections).toEqual(["CSB4KZUU"]);
				hasCreatedParentItem = true;
				version++;
				await delay(100);
				return HttpResponse.json(responseAddByIdentifier, { headers: { 'Last-Modified-Version': version } });
			}),
			http.patch('https://api.zotero.org/users/1/items/UMPPCXU4', async ({ request }) => {
				const item = await request.json();
				if (patchCounter === 0) {
					expect(item.parentItem).toBe('S8CIV6VJ');
					expect(item.title).toBe('PDF');
					expect(item.collections).toEqual([]);
				} else {
					expect(item.parentItem).toBe(false);
					expect(item.title).toBe('attention-is-all-you-need.pdf');
					expect(item.collections).toEqual(['CSB4KZUU']);
				}
				hasPatchedAttachmentItem = true;
				version++;
				patchCounter++;
				await delay(100);
				return new HttpResponse(null, { status: 204, headers: { 'Last-Modified-Version': version } });
			}),
			// rename attachment file
			http.post('https://api.zotero.org/users/1/items/UMPPCXU4/file', async ({ request }) => {
				const bodyParams = (await request.text()).split('&');
				if(renameCounter === 0) {
					expect(bodyParams).toContain('filename=Vaswani%20et%20al.%20-%202023%20-%20Attention%20Is%20All%20You%20Need.pdf');
					expect(bodyParams).toContain('md5=18e1b007a1dab45b30cc861ba2dfda25');
				} else {
					expect(bodyParams).toContain('filename=attention-is-all-you-need.pdf');
					expect(bodyParams).toContain('md5=18e1b007a1dab45b30cc861ba2dfda25');
				}
				renameCounter++;
				return HttpResponse.json({ 'exists': 1 });
			}),
			http.delete('https://api.zotero.org/users/1/items/S8CIV6VJ', async () => {
				hasDeleted = true;
				version++;
				await delay(100);
				return new HttpResponse(null, { status: 204, headers: { 'Last-Modified-Version': version } });
			})
		);

		PDFWorker.mockImplementation(() => {
			return { getRecognizerData: mockedGetRecognizerData };
		});

		expect(screen.getByRole('row', { name: 'attention-is-all-you-need.pdf' })).toHaveAttribute('aria-selected', 'true');
		const recognizeBtn = screen.getByRole('button',
			{ name: 'Retrieve Metadata' }
		);
		await user.click(recognizeBtn);
		const dialog = screen.getByRole('dialog', { name: 'Metadata Retrieval' });
		const recognizerDialogRow = screen.getByRole('row', { name: 'attention-is-all-you-need.pdf' });
		getByRole(recognizerDialogRow, 'status', { name: 'Processing' });

		expect(
			getByRole(dialog, 'progressbar', { name: 'Metadata retrieval progress' })
		).toHaveValue(0);

		// Progress is 25% after PDFWorker.getRecognizerData returns data extracted from the PDF
		await waitFor(() => {
			expect(
				getByRole(dialog, 'progressbar', { name: 'Metadata retrieval progress' })
			).toHaveValue(0.25);
		});
		expect(mockedGetRecognizerData).toHaveBeenCalledTimes(1);

		// Progress is 50% after the recognizer server returns data
		await waitFor(() => {
			expect(
				getByRole(dialog, 'progressbar', { name: 'Metadata retrieval progress' })
			).toHaveValue(0.5);
		});
		expect(hasPostedToRecognizeService).toBe(true);

		// Progress is 75% after the translation server returns an item for the identifier
		await waitFor(() => {
			expect(
				getByRole(dialog, 'progressbar', { name: 'Metadata retrieval progress' })
			).toHaveValue(0.75);
		});
		expect(hasBeenSearched).toBe(true);

		// Progress is 100% after the item is created
		await waitFor(() => {
			expect(
				getByRole(dialog, 'progressbar', { name: 'Metadata retrieval progress' })
			).toHaveValue(1);
		});
		getByRole(recognizerDialogRow, 'status', { name: 'Completed' });
		expect(hasCreatedParentItem).toBe(true);
		expect(hasPatchedAttachmentItem).toBe(true);

		await user.click(screen.getByRole('button', { name: 'Close Dialog' }));
		expect(await screen.findByRole('row', { name: 'Attention Is All You Need' })).toBeInTheDocument();
		expect(screen.queryByRole('row', { name: 'attention-is-all-you-need.pdf' })).not.toBeInTheDocument();

		const createdItemRow = screen.getByRole('row', { name: 'Attention Is All You Need' });
		expect(getByRole(createdItemRow, 'gridcell', { name: 'Has PDF Attachment' })).toBeInTheDocument();

		await user.click(screen.getByRole('row', { name: 'Attention Is All You Need' }));
		expect(patchCounter).toBe(1);
		expect(renameCounter).toBe(1);

		// unregonize
		const toolbar = screen.getByRole('toolbar', { name: 'items toolbar' });
		await user.click(getByRole(toolbar, 'button', { name: 'More' }));
		await waitForPosition();
		await user.click(screen.getByRole('menuitem', { name: 'Undo Retrieve Metadata' }));

		await waitFor(() => {
			expect(screen.getByRole('row', { name: 'attention-is-all-you-need.pdf' })).toBeInTheDocument();
		});
		await waitFor(() => {
			expect(screen.queryByRole('row', { name: 'Attention Is All You Need' })).not.toBeInTheDocument();
		});

		const unrecognizedItemRow = screen.getByRole('row', { name: 'attention-is-all-you-need.pdf' });
		expect(getByRole(unrecognizedItemRow, 'gridcell', { name: 'Has PDF Attachment' })).toBeInTheDocument();

		expect(patchCounter).toBe(2);
		expect(renameCounter).toBe(2);
		expect(hasDeleted).toBe(true);
	});

	test('Recognize PDF without an identifier', async () => {
		window.jsdom.reconfigure({ url: 'http://localhost/testuser/collections/CSB4KZUU/items/ZKT5WURW' });
		renderWithProviders(<MainZotero />, { preloadedState: bitcoinState });
		await waitForPosition();
		const user = userEvent.setup();
		let hasPostedToRecognizeService = false;
		let hasCreatedParentItem = false;
		let hasPatchedAttachmentItem = false;
		let hasRenamed = false;
		let version = state.libraries.u1.sync.version;

		server.use(
			http.post('https://localhost/recognize/recognize', async ({ request }) => {
				const inputData = await request.json();
				expect(inputData.fileName).toBe('bitcoin.pdf');
				expect(inputData.totalPages).toBe(9);
				hasPostedToRecognizeService = true;
				await delay(100);
				return HttpResponse.json({
					"type": "journal-article",
					"title": "Bitcoin: A Peer-to-Peer Electronic Cash System",
					"authors": [
						{
							"firstName": "Satoshi",
							"lastName": "Nakamoto"
						}
					],
				});
			}),
			http.post('https://api.zotero.org/users/1/items', async ({ request }) => {
				const items = await request.json();
				expect(items[0].itemType).toBe('journalArticle');
				expect(items[0].title).toEqual('Bitcoin: A Peer-to-Peer Electronic Cash System');
				expect(items[0].collections).toEqual(["CSB4KZUU"]);
				hasCreatedParentItem = true;
				version++;
				await delay(100);
				return HttpResponse.json(bitcoinResponseAddByIdentifier, { headers: { 'Last-Modified-Version': version } });
			}),
			// patch attachment to point to new parent
			http.patch('https://api.zotero.org/users/1/items/ZKT5WURW', async ({ request }) => {
				const item = await request.json();
				expect(item.parentItem).toBe('9X9T5K4Z');
				expect(item.title).toBe('PDF');
				expect(item.collections).toEqual([]);
				hasPatchedAttachmentItem = true;
				version++;
				await delay(100);
				return new HttpResponse(null, { status: 204, headers: { 'Last-Modified-Version': version } });
			}),
			// rename attachment file
			http.post('https://api.zotero.org/users/1/items/ZKT5WURW/file', async ({ request }) => {
				const bodyParams = (await request.text()).split('&');
				expect(bodyParams).toContain('filename=Nakamoto%20-%20Bitcoin%20A%20Peer-to-Peer%20Electronic%20Cash%20System.pdf');
				expect(bodyParams).toContain('md5=d56d71ecadf2137be09d8b1d35c6c042');
				hasRenamed = true;
				return HttpResponse.json({ 'exists': 1 });
			}),
		);

		PDFWorker.mockImplementation(() => {
			return { getRecognizerData: mockedBitcoinGetRecognizerData };
		});

		expect(screen.getByRole('row', { name: 'bitcoin.pdf' })).toHaveAttribute('aria-selected', 'true');
		const recognizeBtn = screen.getByRole('button',
			{ name: 'Retrieve Metadata' }
		);
		await user.click(recognizeBtn);
		const dialog = screen.getByRole('dialog', { name: 'Metadata Retrieval' });
		const row = screen.getByRole('row', { name: 'bitcoin.pdf' });
		getByRole(row, 'status', { name: 'Processing' });

		expect(
			getByRole(dialog, 'progressbar', { name: 'Metadata retrieval progress' })
		).toHaveValue(0);

		// Progress is 25% after PDFWorker.getRecognizerData returns data extracted from the PDF
		await waitFor(() => {
			expect(
				getByRole(dialog, 'progressbar', { name: 'Metadata retrieval progress' })
			).toHaveValue(0.25);
		});
		expect(mockedBitcoinGetRecognizerData).toHaveBeenCalledTimes(1);

		// Progress is 50% after the recognizer server returns data
		await waitFor(() => {
			expect(
				getByRole(dialog, 'progressbar', { name: 'Metadata retrieval progress' })
			).toHaveValue(0.5);
		});
		expect(hasPostedToRecognizeService).toBe(true);

		// Progress is 100% after the item is created
		await waitFor(() => {
			expect(
				getByRole(dialog, 'progressbar', { name: 'Metadata retrieval progress' })
			).toHaveValue(1);
		});
		getByRole(row, 'status', { name: 'Completed' });
		expect(hasCreatedParentItem).toBe(true);
		expect(hasPatchedAttachmentItem).toBe(true);
		expect(hasRenamed).toBe(true);

		await user.click(screen.getByRole('button', { name: 'Close Dialog' }));
		expect(await screen.findByRole('row', { name: 'Bitcoin: A Peer-to-Peer Electronic Cash System' })).toBeInTheDocument();
		expect(screen.queryByRole('row', { name: 'bitcoin.pdf' })).not.toBeInTheDocument();
	});

	test('Offer Retrieve Metadata for a PDF stored from a URL', async () => {
		window.jsdom.reconfigure({ url: 'http://localhost/testuser/collections/CSB4KZUU/items/UMPPCXU4' });
		renderWithProviders(<MainZotero />, { preloadedState: getStateWithLinkMode('imported_url') });
		await waitForPosition();

		expect(screen.getByRole('row', { name: 'attention-is-all-you-need.pdf' })).toHaveAttribute('aria-selected', 'true');
		expect(screen.getByRole('button', { name: 'Retrieve Metadata' })).toBeEnabled();
	});

	test('Do not offer Retrieve Metadata for a linked PDF', async () => {
		window.jsdom.reconfigure({ url: 'http://localhost/testuser/collections/CSB4KZUU/items/UMPPCXU4' });
		renderWithProviders(<MainZotero />, { preloadedState: getStateWithLinkMode('linked_file') });
		await waitForPosition();

		expect(screen.getByRole('row', { name: 'attention-is-all-you-need.pdf' })).toHaveAttribute('aria-selected', 'true');
		expect(screen.getByRole('button', { name: 'Retrieve Metadata' })).toBeDisabled();
	});

	test('Gets a fresh file URL from the original library when the file URL expired after switching library', async () => {
		const store = setupStore(state);
		const fileURLRequestedFrom = [];
		server.use(
			http.get('https://api.zotero.org/:libraryType/:libraryID/items/UMPPCXU4/file/view/url', ({ params }) => {
				fileURLRequestedFrom.push(`${params.libraryType}/${params.libraryID}`);
				return HttpResponse.text(fileURLRequestedFrom.length === 1 ?
					'https://files.zotero.net/expired.pdf' : 'https://files.zotero.net/attention-is-all-you-need.pdf'
				);
			}),
			http.get('https://files.zotero.net/expired.pdf', async () => {
				await store.dispatch(navigate({ library: 'g5119976' }, true));
				return new HttpResponse(null, { status: 410 });
			}),
			http.post('https://localhost/recognize/recognize', () => new HttpResponse(null, { status: 400 })),
		);
		PDFWorker.mockImplementation(() => {
			return { getRecognizerData: mockedGetRecognizerData };
		});

		await store.dispatch(retrieveMetadata('UMPPCXU4', 'u1', 'test-task'));

		expect(fileURLRequestedFrom).toEqual(['users/1', 'users/1']);
	});

});
