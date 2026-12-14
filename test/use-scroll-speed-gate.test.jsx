import { renderHook } from '@testing-library/react';

import { useScrollSpeedGate } from '../src/js/hooks/use-scroll-speed-gate';
import { scrollSettleDelay } from '../src/js/constants/constants';

const FRAME = 16;

const renderGate = () => {
	const onRowsRendered = jest.fn();
	const hook = renderHook(({ handler }) => useScrollSpeedGate(handler), { initialProps: { handler: onRowsRendered } });
	const showRowsFrom = startIndex => hook.result.current({ startIndex, stopIndex: startIndex + 20 });
	// rows shown on load, followed by a pause before any scrolling
	showRowsFrom(0);
	jest.advanceTimersByTime(1000);
	return { hook, onRowsRendered, showRowsFrom };
};

// Moves `rowsPerFrame` rows every frame, starting from `startIndex`, and returns the last start index
const scroll = (showRowsFrom, { startIndex, rowsPerFrame, frames }) => {
	let index = startIndex;
	for(let i = 0; i < frames; i++) {
		jest.advanceTimersByTime(FRAME);
		index += rowsPerFrame;
		showRowsFrom(index);
	}
	return index;
};

describe('useScrollSpeedGate', () => {
	beforeEach(() => {
		jest.useFakeTimers();
	});

	afterEach(() => {
		jest.useRealTimers();
	});

	test('passes on every frame while scrolling slowly', () => {
		const { onRowsRendered, showRowsFrom } = renderGate();
		// 1 row per frame, about 60 rows per second
		scroll(showRowsFrom, { startIndex: 0, rowsPerFrame: 1, frames: 30 });
		expect(onRowsRendered).toHaveBeenCalledTimes(31);
		expect(onRowsRendered).toHaveBeenLastCalledWith({ startIndex: 30, stopIndex: 50 });
	});

	test('holds back rows while scrolling fast and passes on the latest once scrolling stops', () => {
		const { onRowsRendered, showRowsFrom } = renderGate();
		const lastIndex = scroll(showRowsFrom, { startIndex: 0, rowsPerFrame: 100, frames: 30 });

		// only the first movement, from rest, is passed on
		expect(onRowsRendered).toHaveBeenCalledTimes(2);
		expect(onRowsRendered).toHaveBeenLastCalledWith({ startIndex: 100, stopIndex: 120 });

		jest.advanceTimersByTime(scrollSettleDelay - 1);
		expect(onRowsRendered).toHaveBeenCalledTimes(2);
		jest.advanceTimersByTime(1);
		expect(onRowsRendered).toHaveBeenCalledTimes(3);
		expect(onRowsRendered).toHaveBeenLastCalledWith({ startIndex: lastIndex, stopIndex: lastIndex + 20 });
	});

	test('passes on every frame again once fast scrolling slows down', () => {
		const { onRowsRendered, showRowsFrom } = renderGate();
		let index = scroll(showRowsFrom, { startIndex: 0, rowsPerFrame: 100, frames: 20 });
		// keeps moving slowly without stopping, so the held back rows are never passed on by the timeout
		index = scroll(showRowsFrom, { startIndex: index, rowsPerFrame: 1, frames: 10 });
		const callsBefore = onRowsRendered.mock.calls.length;
		index = scroll(showRowsFrom, { startIndex: index, rowsPerFrame: 1, frames: 5 });

		expect(onRowsRendered).toHaveBeenCalledTimes(callsBefore + 5);
		expect(onRowsRendered).toHaveBeenLastCalledWith({ startIndex: index, stopIndex: index + 20 });
	});

	test('passes on a single jump straight away', () => {
		const { onRowsRendered, showRowsFrom } = renderGate();
		showRowsFrom(5000);
		expect(onRowsRendered).toHaveBeenCalledTimes(2);
		expect(onRowsRendered).toHaveBeenLastCalledWith({ startIndex: 5000, stopIndex: 5020 });
	});

	test('holds back the same rows shown again while scrolling fast, and passes them on otherwise', () => {
		const { onRowsRendered, showRowsFrom } = renderGate();
		showRowsFrom(0);
		expect(onRowsRendered).toHaveBeenCalledTimes(2);

		const lastIndex = scroll(showRowsFrom, { startIndex: 0, rowsPerFrame: 100, frames: 5 });
		const callsWhileFast = onRowsRendered.mock.calls.length;
		showRowsFrom(lastIndex);
		expect(onRowsRendered).toHaveBeenCalledTimes(callsWhileFast);

		jest.advanceTimersByTime(scrollSettleDelay);
		expect(onRowsRendered).toHaveBeenCalledTimes(callsWhileFast + 1);
		showRowsFrom(lastIndex);
		expect(onRowsRendered).toHaveBeenCalledTimes(callsWhileFast + 2);
	});

	test('passes held back rows on to the latest handler', () => {
		const { hook, onRowsRendered, showRowsFrom } = renderGate();
		const lastIndex = scroll(showRowsFrom, { startIndex: 0, rowsPerFrame: 100, frames: 5 });

		const latestHandler = jest.fn();
		hook.rerender({ handler: latestHandler });
		jest.advanceTimersByTime(scrollSettleDelay);

		expect(latestHandler).toHaveBeenCalledTimes(1);
		expect(latestHandler).toHaveBeenCalledWith({ startIndex: lastIndex, stopIndex: lastIndex + 20 });
		expect(onRowsRendered).toHaveBeenCalledTimes(2);
	});

	test('drops held back rows when unmounted', () => {
		const { hook, onRowsRendered, showRowsFrom } = renderGate();
		scroll(showRowsFrom, { startIndex: 0, rowsPerFrame: 100, frames: 5 });
		hook.unmount();
		jest.advanceTimersByTime(scrollSettleDelay);
		expect(onRowsRendered).toHaveBeenCalledTimes(2);
	});
});
