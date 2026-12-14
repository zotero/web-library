import { memo } from 'react';
import cx from 'classnames';
import { AutoSizer } from 'react-virtualized-auto-sizer';
import { useInfiniteLoader } from "react-window-infinite-loader";
import { noop } from 'web-common/utils';

import ReactWindowList from './react-window-list';
import ListRow from './list-row';
import { alwaysTrue } from '../../utils';
import { minItemsPageSize, SCROLL_BUFFER, LIST_ROW_HEIGHT } from '../../constants/constants';
import { useScrollSpeedGate } from '../../hooks';


const List = props => {
	const {
		ariaLabel = "items",
		children,
		containerClassName = null,
		extraItemData = {},
		getItemData,
		isReady = true,
		itemCount,
		listRef = null,
		listClassName = null,
		onDoubleClick = noop,
		isItemLoaded = alwaysTrue,
		onLoadMore = noop,
		onSelect = noop,
		role = 'list',
		listItemComponent = null,
		scrollToRow = 0,
		selectedIndexes = [],
		totalResults,
	} = props;

	const ListItemComponent = listItemComponent || ListRow;

	const itemData = {
		selectedIndexes,
		getItemData,
		onSelect,
		onDoubleClick,
		...extraItemData
	};

	const loadRowsInView = useInfiniteLoader({
		isRowLoaded: isItemLoaded,
		rowCount: itemCount,
		loadMoreRows: onLoadMore,
		minimumBatchSize: minItemsPageSize,
	});
	const onRowsRendered = useScrollSpeedGate(loadRowsInView);

	return (
		<div className={cx("items-list-wrap", containerClassName)}>
			{ isReady && (
				<AutoSizer renderProp={({ height, width }) => {
					if(typeof width === 'undefined' || typeof height === 'undefined') {
						return null;
					}
					return (
						<div
							aria-label={ariaLabel}
							className={cx('items-list', listClassName)}
							role={role}
							aria-rowcount={totalResults}
						>
							<ReactWindowList
								rowComponent={ListItemComponent}
								initialScrollToRow={Math.max(scrollToRow - SCROLL_BUFFER, 0)}
								rowCount={itemCount}
								rowProps={itemData}
								rowHeight={LIST_ROW_HEIGHT}
								onRowsRendered={onRowsRendered}
								listRef={listRef}
								style={{ width, height }}
							/>
						</div>
					)
				}} />
			)}
			{ children }
		</div>
	);
}

export default memo(List);
