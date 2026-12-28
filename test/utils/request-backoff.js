import { generateTestItems, makePaginatedHandler } from './fixed-state-server.js';

const ITEMS_COUNT = 300;
export const TIME_WITH_FAILURES = 80;
// The delay before a retry grows with every failure: 2, 5, 10, 20, then 30 seconds. One request per
// delay makes 6 requests in `TIME_WITH_FAILURES` seconds.
export const MAX_REQUESTS_WITH_FAILURES = 6;
export const MIN_REQUESTS_WITH_FAILURES = 4;
// Longer than the delay reached after `TIME_WITH_FAILURES`
export const TIME_TO_RECOVER = 45;

// Answers every items request with a 400, which the API client doesn't retry on its own, until
// recover() is called. Serves 300 items titled "Backoff Item 000", "Backoff Item 001" etc. afterwards.
export function makeFailingItemsHandler(urlPath) {
	const items = generateTestItems(ITEMS_COUNT, { keyPrefix: 'BCKF', titlePrefix: 'Backoff Item' });
	const paginated = makePaginatedHandler(urlPath, items);
	let requestCount = 0;
	let isFailing = true;

	const handler = (req, resp) => {
		if(new URL(req.url, 'http://localhost').pathname !== urlPath) {
			return false;
		}
		if(req.method === 'OPTIONS') {
			return paginated(req, resp);
		}
		requestCount++;
		if(!isFailing) {
			return paginated(req, resp);
		}
		resp.statusCode = 400;
		resp.setHeader('Access-Control-Allow-Origin', '*');
		resp.setHeader('Access-Control-Expose-Headers', '*');
		resp.end('Test failure');
		return true;
	};
	handler.getRequestCount = () => requestCount;
	handler.recover = () => { isFailing = false; };
	return handler;
}

// Moves the page's clock forward one second at a time, so that requests sent on the way are answered
// before their next retry is due. Requires page.clock.install() before the page loads. The clock
// stays paused afterwards, call page.clock.resume() before checking what is rendered.
export async function passTime(page, seconds) {
	await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
	for(let second = 0; second < seconds; second++) {
		await page.clock.runFor(1000);
	}
}
