import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

import { maxScrollSpeedToLoadRows, scrollSettleDelay } from '../constants/constants';

// Wraps an `onRowsRendered` handler so that it is not called while rows scroll past faster than
// `maxScrollSpeedToLoadRows`, e.g. while dragging the scrollbar. The latest rows are passed on
// once scrolling slows down, or once it has stopped for `scrollSettleDelay`. The first movement
// after scrolling has stopped, e.g. a single jump, is passed on straight away. Scroll speed is
// measured over the last `scrollSettleDelay`.
export const useScrollSpeedGate = onRowsRendered => {
	const onRowsRenderedRef = useRef(onRowsRendered);
	const samples = useRef([]);
	const pendingArgs = useRef(null);
	const timeout = useRef(null);

	useLayoutEffect(() => {
		onRowsRenderedRef.current = onRowsRendered;
	}, [onRowsRendered]);

	useEffect(() => () => clearTimeout(timeout.current), []);

	// Identity follows `onRowsRendered`, so that react-window calls it again when the rows
	// considered loaded change.
	return useCallback(args => {
		const passOn = () => {
			clearTimeout(timeout.current);
			timeout.current = null;
			pendingArgs.current = null;
			onRowsRendered(args);
		};

		const now = performance.now();
		const lastSample = samples.current[samples.current.length - 1];

		if(lastSample && lastSample.startIndex === args.startIndex) {
			// Same rows as before, e.g. called again because more rows have loaded
			if(timeout.current) {
				pendingArgs.current = args;
			} else {
				passOn();
			}
			return;
		}

		samples.current = samples.current.filter(sample => now - sample.time <= scrollSettleDelay);
		const oldestSample = samples.current[0];
		samples.current.push({ startIndex: args.startIndex, time: now });

		if(!oldestSample) {
			passOn();
			return;
		}

		const rowsPerSecond = Math.abs(args.startIndex - oldestSample.startIndex) / (now - oldestSample.time) * 1000;
		if(rowsPerSecond <= maxScrollSpeedToLoadRows) {
			passOn();
			return;
		}

		pendingArgs.current = args;
		clearTimeout(timeout.current);
		timeout.current = setTimeout(() => {
			const latestArgs = pendingArgs.current;
			timeout.current = null;
			pendingArgs.current = null;
			onRowsRenderedRef.current(latestArgs);
		}, scrollSettleDelay);
	}, [onRowsRendered]);
};
