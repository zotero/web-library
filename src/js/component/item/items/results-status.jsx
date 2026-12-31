import { memo, useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import { pluralize } from '../../../common/format';
import { useSourcePath } from '../../../hooks';
import { get } from '../../../utils';

const ANNOUNCE_DELAY = 200;

const ResultsStatus = ({ sourceSignature }) => {
	const sourcePath = useSourcePath();
	const summary = useSelector(state => {
		const source = get(state, sourcePath);
		if (source?.isFetching || source?.isError || !Number.isFinite(source?.totalResults)) {
			return null;
		}

		// The trash can include collections as well as items.
		const count = source.totalCount ?? source.totalResults;
		const type = count === source.totalResults ? 'item' : 'object';
		return `${count === 0 ? 'No' : count} ${pluralize(type, count)}`;
	});
	const announcedSource = useRef(sourceSignature);
	const [message, setMessage] = useState('');

	useEffect(() => {
		// Skip initial load, scrolling, sorting and selection within the same result set.
		if (announcedSource.current === sourceSignature) {
			// Remove obsolete text after an edit without announcing the change.
			if (summary !== null) {
				setMessage(previous => previous === summary ? previous : '');
			}
			return;
		}

		// Two consecutive searches can return the same number of items.
		setMessage('');
		if (summary === null) {
			return;
		}
		const timeout = setTimeout(() => {
			announcedSource.current = sourceSignature;
			setMessage(summary);
		}, ANNOUNCE_DELAY);
		return () => clearTimeout(timeout);
	}, [summary, sourceSignature]);

	return <div className="offscreen" aria-live="polite" aria-atomic="true">{ message }</div>;
};

export default memo(ResultsStatus);
