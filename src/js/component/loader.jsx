import { useEffect, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Icon } from 'web-common/components';

import EmbedLibrary from 'component/embedded-library';
import Library from 'component/library';
import { fetchLibrarySettings, fetchAllCollections, fetchAllGroups, initialize,
	redirectIfCollectionNotFound, preferencesLoad, toggleTransitions,
	triggerResizeViewport } from 'actions';
import { get } from 'utils';

// progress is shown only for libraries with this many collections or more
const MIN_COLLECTIONS_FOR_PROGRESS = 500;

const LoadingCover = () => {
	const libraryKey = useSelector(state => state.current.libraryKey);
	const totalCollections = useSelector(state => state.libraries[libraryKey]?.collections?.totalResults ?? 0);
	const receivedCollections = useSelector(state => state.libraries[libraryKey]?.collections?.keys?.length ?? 0);
	const progress = totalCollections > 0 ?
		Math.round(Math.min(receivedCollections / totalCollections, 1) * 100) :
		0;

	return (
		<div className="loading-cover">
			<Icon type="32/z" width="32" height="32" label="Loading" />
			{ totalCollections >= MIN_COLLECTIONS_FOR_PROGRESS && (
				<div
					role="progressbar"
					aria-valuenow={ progress }
					className="circular-progress-bar"
				>
					<svg viewBox="0 0 200 200">
						<circle className="back" cx="100" cy="100" r="95" />
						<circle
							className="front"
							strokeDasharray="600"
							strokeDashoffset={ 600 - (600 * (progress/100)) }
							cx="100"
							cy="100"
							r="95"
						/>
					</svg>
				</div>
			) }
		</div>
	);
};

const Loader = () => {
	const dispatch = useDispatch();

	const isEmbedded = useSelector(state => state.config.isEmbedded);
	const libraryKey = useSelector(state => state.current.libraryKey);
	const view = useSelector(state => state.current.view);
	const userLibraryKey = useSelector(state => state.current.userLibraryKey);
	const config = useSelector(state => state.config);
	// a boolean rather than the schema data, so that a newer schema replacing it doesn't re-run the readiness check
	const hasSchema = useSelector(state => !!(state.meta.itemTypes?.length && state.meta.itemFields?.length));

	const tagColors = useSelector(state => get(state, ['libraries', libraryKey, 'tagColors', 'lookup'], null));
	const isFetchingGroups = useSelector(state => state.fetching.allGroups);
	const isFetchingAllCollections = useSelector(
		state => get(state, ['libraries', libraryKey, 'collections', 'isFetchingAll'], null)
	);
	const hasCheckedCollections = useSelector(
		state => get(state, ['libraries', libraryKey, 'collections', 'totalResults'], null) !== null
	);

	const isReader = view === 'reader';
	const isWaitingForCollections = !isReader && (!hasCheckedCollections || isFetchingAllCollections);

	const [isReady, setIsReady] = useState(false);

	useEffect(() => {
		if (isReader && tagColors && !isFetchingGroups) {
			setIsReady(true);
		} else if (hasSchema && tagColors && !isWaitingForCollections && !isFetchingGroups) {
			dispatch(redirectIfCollectionNotFound());
			setIsReady(true);
		}
	}, [hasSchema, tagColors, isWaitingForCollections, isFetchingGroups, isReader, dispatch]);

	useEffect(() => {
		dispatch(preferencesLoad());

		if (!hasSchema) {
			dispatch(initialize());
		}
		if (!tagColors) {
			dispatch(fetchLibrarySettings(libraryKey, 'tagColors'));
		}

		dispatch(triggerResizeViewport(window.innerWidth, window.innerHeight));
		dispatch(toggleTransitions(true));

		if (isReader && config.includeUserGroups && userLibraryKey && libraryKey !== userLibraryKey) {
			// we're in reader mode, but in a group so we still need to fetch groups data
			dispatch(fetchAllGroups(userLibraryKey));
		}

		if(!isReader) {
			dispatch(fetchAllCollections(libraryKey));

			if (userLibraryKey && config.includeUserGroups) {
				dispatch(fetchAllGroups(userLibraryKey));
			}
		}
	}, []); // eslint-disable-line react-hooks/exhaustive-deps

	return isReady ? isEmbedded ? <EmbedLibrary /> : <Library /> : isReader ? null : <LoadingCover />;
}

export default Loader;
