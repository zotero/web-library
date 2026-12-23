import { Fragment, forwardRef, memo, useCallback, useState, useEffect, useImperativeHandle,
	useMemo, useRef, } from 'react';
import { flushSync } from 'react-dom';
import { useSelector, useDispatch } from 'react-redux';
import { Button, Dropdown, DropdownToggle, DropdownMenu, DropdownItem, Icon, Spinner } from 'web-common/components';
import { useFocusManager, usePrevious } from 'web-common/hooks';
import { noop, pick } from 'web-common/utils';

import CollectionTree from '../component/libraries/collection-tree';
import cx from 'classnames';
import Node from './libraries/node';
import { createAttachmentsFromDropped, createCollection, fetchAllCollections, fetchLibrarySettings, navigate } from '../actions';
import { get, stopPropagation, getUniqueId } from '../utils';
import { useLibraryDetailsLink } from '../hooks';
import { PICKS_SINGLE_COLLECTION, PICKS_MULTIPLE_COLLECTIONS } from '../constants/picker-modes';

const LibraryDotMenu = memo(({ detailsLink, focusBySelector, libraryKey, onNewCollection }) => {
	const [isOpen, setIsOpen] = useState(false);
	const toggleRef = useRef(null);

	const handleToggle = useCallback(() => {
		setIsOpen(isOpen => !isOpen);
	}, []);

	const handleNewCollectionClick = useCallback(ev => {
		// close the menu before the new collection's input takes focus, rather than after it
		ev.preventDefault();
		flushSync(() => {
			setIsOpen(false);
		});
		onNewCollection();
	}, [onNewCollection]);

	const handleDropdownMenuKeyDown = useCallback(ev => {
		if(ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
			ev.preventDefault();
			ev.stopPropagation();
			setIsOpen(false);
			focusBySelector(`[data-key="${libraryKey}"]`);
		}
	}, [focusBySelector, libraryKey]);

	// Stop blur propagation only when focus stays within the dropdown menu.
	const handleDropdownItemBlur = useCallback(ev => {
		const menu = ev.currentTarget.closest('[role="menu"]');
		if(menu?.contains(ev.relatedTarget)) {
			ev.stopPropagation();
		}
	}, []);

	// the menu is positioned once, so it closes rather than drifting away from the scrolled tree
	useEffect(() => {
		const scrollContainer = isOpen ? toggleRef.current?.closest('.collection-tree') : null;
		if(!scrollContainer) {
			return;
		}
		const handleScroll = () => setIsOpen(false);
		scrollContainer.addEventListener('scroll', handleScroll, { passive: true });
		return () => scrollContainer.removeEventListener('scroll', handleScroll);
	}, [isOpen]);

	return (
		<Dropdown
			isOpen={ isOpen }
			onToggle={ handleToggle }
			placement="bottom-end"
			strategy="fixed"
			portal={ true }
		>
			<DropdownToggle
				ref={ toggleRef }
				tabIndex={ -3 }
				className="btn-icon dropdown-toggle"
				title="More"
				onMouseDown={ stopPropagation }
			>
				<Icon type={ '16/options' } width="16" height="16" />
			</DropdownToggle>
			<DropdownMenu onKeyDown={ handleDropdownMenuKeyDown }>
				{ onNewCollection && (
					<Fragment>
						<DropdownItem
							onBlur={ handleDropdownItemBlur }
							onMouseDown={ stopPropagation }
							onClick={ handleNewCollectionClick }
						>
							New Collection
						</DropdownItem>
						<DropdownItem divider />
					</Fragment>
				) }
				<DropdownItem
					tag="a"
					href={ detailsLink.href }
					onBlur={ handleDropdownItemBlur }
					onMouseDown={ stopPropagation }
				>
					{ detailsLink.label }
				</DropdownItem>
			</DropdownMenu>
		</Dropdown>
	);
});

LibraryDotMenu.displayName = 'LibraryDotMenu';

const LibraryNode = props => {
	const { addVirtual, focusBySelector, isOpen, isFileUploadAllowed, isMyLibrary, isReadOnly, isSelected, libraryKey, name,
		pickerMode, pickerNavigate, pickerPick, pickerSkipLibraries = [], pickerRequireFileUpload, picked = [], pickerAllowRoot, onNodeSelected =
		noop, shouldBeTabbable, toggleOpen, virtual } = props;
	const dispatch = useDispatch();
	const isFetchingAll = useSelector(state => get(state, ['libraries', libraryKey, 'collections', 'isFetchingAll'], false));
	const totalResults = useSelector(state => get(state, ['libraries', libraryKey, 'collections', 'totalResults'], null));
	const isCurrent = useSelector(state => libraryKey === state.current.libraryKey);
	const isTouchOrSmall = useSelector(state => state.device.isTouchOrSmall);
	const isTrash = useSelector(state => state.current.isTrash);
	const isMyPublications = useSelector(state => state.current.isMyPublications);
	const detailsLink = useLibraryDetailsLink(libraryKey);
	const id = useRef(getUniqueId('library-'));
	const subtreeGroupId = useRef(getUniqueId('library-group-'));
	const hasChecked = totalResults !== null;
	const shouldShowSpinner = !isTouchOrSmall && isFetchingAll;
	const isPicked = picked.some(({ collectionKey: c, libraryKey: l }) => l === libraryKey && !c);
	const pickerPicksCollection = [PICKS_MULTIPLE_COLLECTIONS, PICKS_SINGLE_COLLECTION].includes(pickerMode);
	// libraries with a "More" menu offer adding a collection there instead of in a separate button
	const hasDotMenu = !isTouchOrSmall && !pickerMode && !!detailsLink;

	// no nodes inside if device is non-touch (no "All Items" node) and library is read-only (no
	// trash) and has no collections
	const isConfirmedEmpty = isReadOnly && !isTouchOrSmall && totalResults === 0;
	const shouldSkipDueToFileUploadRequirements = (pickerRequireFileUpload && !isFileUploadAllowed);
	const isPickerSkip = pickerMode && (isReadOnly || pickerSkipLibraries.includes(libraryKey) || shouldSkipDueToFileUploadRequirements);
	const shouldUseSubtree = !isConfirmedEmpty && !(pickerMode && shouldSkipDueToFileUploadRequirements);

	const handleSelect = useCallback(() => {
		const path = { library: libraryKey, view: 'library' };

		if (pickerPicksCollection && !isTouchOrSmall) {
			// on desktop, picking is selecting, so a library that can't be picked only opens
			if (!isPickerSkip) {
				pickerPick({ libraryKey });
			} else if (shouldUseSubtree) {
				toggleOpen(libraryKey, true);
			}
		} else if (pickerMode && !shouldSkipDueToFileUploadRequirements) {
			pickerNavigate(path);
		} else if(!pickerMode) {
			dispatch(navigate(path, true));
		}

		onNodeSelected(path);
	}, [libraryKey, pickerPicksCollection, isPickerSkip, isTouchOrSmall, pickerMode, shouldSkipDueToFileUploadRequirements, shouldUseSubtree, onNodeSelected, pickerPick, pickerNavigate, toggleOpen, dispatch]);

	const handlePickerPick = useCallback(() => {
		pickerPick({ libraryKey });
	}, [libraryKey, pickerPick]);

	const handleAddVirtualClick = useCallback(() => {
		addVirtual(libraryKey);
	}, [addVirtual, libraryKey]);

	const handleOpenToggle = useCallback((ev, shouldOpen = null) => {
		if(!isConfirmedEmpty) {
			toggleOpen(libraryKey, shouldOpen);
		}
	}, [isConfirmedEmpty, libraryKey, toggleOpen]);

	const handleFileDrop = useCallback(async droppedFiles => {
		await dispatch(createAttachmentsFromDropped(droppedFiles, { libraryKey: libraryKey }));
	}, [dispatch, libraryKey]);

	useEffect(() => {
		//@NOTE: this should only trigger when library is reset. Otherwise collections are fetched
		//		 by loader or when library is first opened. See #289
		if(isCurrent && !hasChecked && !isFetchingAll) {
			dispatch(fetchAllCollections(libraryKey));
		}
	}, [dispatch, isCurrent, hasChecked, libraryKey, isFetchingAll]);

	const getTreeProps = () => {
		const parentLibraryKey = libraryKey;
		const isVirtualInThisTree = virtual && virtual.libraryKey === libraryKey;

		return {
			...pick(props, ['addVirtual', 'cancelAdd', 'commitAdd', 'disabledCollections',
				'focusBySelector', 'onFocusNext', 'onFocusPrev', 'pickerSkipCollections', 'collectionKey', 'itemsSource', 'view']),
				pickerMode, onNodeSelected, parentLibraryKey, picked, pickerNavigate, pickerPick,
				virtual: isVirtualInThisTree ? virtual : null, isTrash, isMyPublications
		}
	}

	return (
		<Node
			className={ cx({
				'library-node': true, // using .library risks conflicting css rules
				'my-library': isMyLibrary,
				'open': isOpen && !shouldShowSpinner,
				'selected': isSelected,
				'picked': pickerMode && isPicked,
				'picker-skip': isPickerSkip,
				'busy': shouldShowSpinner
			}) }
			aria-labelledby={ id.current }
			aria-selected={ pickerPicksCollection ? isPicked : isSelected }
			aria-level={ 1 }
			aria-owns={ shouldUseSubtree && isOpen ? subtreeGroupId.current : undefined }
			tabIndex={ shouldBeTabbable ? "-2" : null }
			isFileUploadAllowed={ isFileUploadAllowed }
			isOpen={ isOpen && !shouldShowSpinner }
			isReadOnly={ isReadOnly }
			onOpen={ handleOpenToggle }
			onSelect={ handleSelect }
			onFileDrop={ isTouchOrSmall ? null : handleFileDrop }
			showTwisty={ shouldUseSubtree }
			subtree={ shouldUseSubtree ? isOpen ? <CollectionTree {...getTreeProps()} groupId={ subtreeGroupId.current } /> : null : null  }
			data-key={ libraryKey }
			dndData={isReadOnly ? {} : { 'targetType': 'library', libraryKey: libraryKey, isFileUploadAllowed } }
			{ ...pick(props, ['onFocusNext', 'onFocusPrev'])}
		>
			{pickerPicksCollection && pickerAllowRoot && !isPickerSkip && !isReadOnly && isTouchOrSmall ? (
				<input
					type="checkbox"
					checked={isPicked}
					onChange={handlePickerPick}
					onMouseDown={stopPropagation}
					onClick={stopPropagation}
				/>
			) : (pickerPicksCollection && pickerAllowRoot && isTouchOrSmall) ? <div className="picker-checkbox-placeholder" /> : null}
			{ isReadOnly ? (
				<Fragment>
					<Icon type="32/library-read-only" className="touch" width="32" height="32" />
					<Icon type="20/library-read-only" className="mouse" width="20" height="20" />
				</Fragment>
			) : (
				<Fragment>
					<Icon type="28/library" className="touch" width="28" height="28" />
					<Icon type="16/library" className="mouse" width="16" height="16" />
				</Fragment>
			) }
			<div className="truncate" id={ id.current } title={ name }>{ name }</div>
			{ shouldShowSpinner && <Spinner small className="mouse" /> }
			{
				!shouldShowSpinner && !isReadOnly && !pickerMode && !hasDotMenu && (
					<Button
						className="mouse btn-icon-plus"
						icon
						onMouseDown={ stopPropagation }
						onClick={ handleAddVirtualClick }
						tabIndex={ -3 }
						title="Add Collection"
					>
						<Icon type={ '16/plus' } width="16" height="16" />
					</Button>
				)
			}
			{ !shouldShowSpinner && hasDotMenu && (
				<LibraryDotMenu
					detailsLink={ detailsLink }
					focusBySelector={ focusBySelector }
					libraryKey={ libraryKey }
					onNewCollection={ isReadOnly ? null : handleAddVirtualClick }
				/>
			) }
		</Node>
	);
}

const initialFocusSelectors = ['.picked > .item-container', '.selected > .item-container'];

const Libraries = forwardRef((props, ref) => {
	const { excludeLibraries, includeLibraries, pickerMode, libraryKey,
		collectionKey, itemsSource, picked, view } = props;
	const dispatch = useDispatch();
	const libraries = useSelector(state => state.config.libraries);
	const isTouchOrSmall = useSelector(state => state.device.isTouchOrSmall);
	const treeRef = useRef();
	const mouseDownTracker = useRef(false);
	const prevLibraryKey = usePrevious(libraryKey);
	const { focusBySelector, focusNext, focusPrev, receiveBlur, receiveFocus, resetLastFocused } = useFocusManager(
		treeRef, { initialQuerySelector: initialFocusSelectors, isCarousel: false }
	);

	const filteredLibraries = useMemo(
		() => (includeLibraries || excludeLibraries) ?
			libraries.filter(l =>
				(!includeLibraries || includeLibraries.includes(l.key)) &&
				(!excludeLibraries || (excludeLibraries && !excludeLibraries.includes(l.key)))
			) : [ ...libraries ],
		[libraries, includeLibraries, excludeLibraries]
	);

	const myLibraries = useMemo(
		() => filteredLibraries.filter(l => l.isMyLibrary),
		[filteredLibraries]
	);
	const myGroupLibraries = useMemo(
		() => filteredLibraries.filter(l => l.isGroupLibrary && !l.isExternal),
		[filteredLibraries]
	);
	const otherGroupLibraries = useMemo(
		() => filteredLibraries.filter(l => l.isGroupLibrary && l.isExternal),
		[filteredLibraries]
	);
	const otherLibraries = useMemo(
		() => filteredLibraries.filter(l => !l.isMyLibrary && !l.isGroupLibrary),
		[filteredLibraries]
	);

	// a picker that mounts with a pick (e.g. a dialog showing it again after being busy) opens the path to it
	const [opened, setOpened] = useState(() => [
		...new Set((picked ?? []).filter(p => p.collectionKey).map(p => p.libraryKey))
	]);
	const [virtual, setVirtual] = useState(null);

	useImperativeHandle(ref, () => ({
		focus: () => {
			if(treeRef.current) {
				treeRef.current.focus();
			}
		}
	}));

	const isRootActive = view === 'libraries';

	const toggleOpen = useCallback((libraryKey, shouldOpen = null) => {
		const isOpened = opened.includes(libraryKey);

		if(shouldOpen !== null && shouldOpen === isOpened) {
			return;
		}
		isOpened ?
			setOpened(opened.filter(k => k !== libraryKey)) :
			setOpened([...opened, libraryKey ]);

		if(!isOpened) {
			dispatch(fetchAllCollections(libraryKey));
		}
	}, [dispatch, opened]);

	const cancelAdd = useCallback(() => {
		setVirtual(null);
	}, []);

	const commitAdd = useCallback(async (libraryKey, parentCollection, name) => {
		if(name === '') {
			setVirtual(null);
			return;
		}

		setVirtual({ ...virtual, isBusy: true });
		try {
			const collection = await dispatch(createCollection({ name, parentCollection }, libraryKey));
			return collection;
		} finally {
			setVirtual(null);
		}
	}, [dispatch, virtual]);

	const addVirtual = useCallback((libraryKey, collectionKey) => {
		if(!opened.includes(libraryKey)) {
			// toggle library open synchroneusly so that input field can be correctly scrolled into view
			flushSync(() => { toggleOpen(libraryKey) });
		}
		 setVirtual({ libraryKey, collectionKey });
	}, [opened, toggleOpen]);


	const handleFocus = useCallback(ev => {
		// fix #335: prevent scrollbar "jumping" to the top when using scrollbar handle to scroll
		let preventScroll = mouseDownTracker.current;
		receiveFocus(ev, { preventScroll });
	}, [receiveFocus]);

	const handleBlur = useCallback(ev => {
		receiveBlur(ev);
	}, [receiveBlur]);

	// a node clicked after keyboard navigation replaces the node remembered from it
	const handleMouseDown = useCallback(ev => {
		if(ev.target.closest('[role="treeitem"]')) {
			resetLastFocused();
		}
	}, [resetLastFocused]);

	const handleGlobalMouseDown = useCallback(() => {
		mouseDownTracker.current = true;
	}, []);

	const handleGlobalMouseUp = useCallback(() => {
		mouseDownTracker.current = false;
	}, []);

	useEffect(() => {
		if(libraryKey && libraryKey !== prevLibraryKey) {
			toggleOpen(libraryKey, true);
			if(typeof(prevLibraryKey) !== 'undefined') {
				//@TODO: Minor opitimisation: only fetch library settings if needed
				dispatch(fetchLibrarySettings(libraryKey, 'tagColors'));
			}
		}
	}, [dispatch, libraryKey, prevLibraryKey, toggleOpen]);



	useEffect(() => {
		document.addEventListener('mousedown', handleGlobalMouseDown);
		document.addEventListener('mouseup', handleGlobalMouseUp);

		return () => {
			document.removeEventListener('mousedown', handleGlobalMouseDown);
			document.removeEventListener('mouseup', handleGlobalMouseUp);
		}
	}, [handleGlobalMouseDown, handleGlobalMouseUp]);

	const getNodeProps = libraryData => {
		const { key, ...rest } = libraryData;
		const shouldBeTabbableOnTouch = view === 'libraries';
		const shouldBeTabbable = shouldBeTabbableOnTouch || !isTouchOrSmall;
		const isOpen = (!isTouchOrSmall && opened.includes(key)) ||
			(isTouchOrSmall && view !== 'libraries' && libraryKey == key);
		const isSelected = !isTouchOrSmall && libraryKey === key &&
			!collectionKey && ['top', 'query'].includes(itemsSource);

		return {
			libraryKey: key, shouldBeTabbableOnTouch, shouldBeTabbable, isOpen, isSelected,
			addVirtual, commitAdd, cancelAdd, toggleOpen, virtual,
			...rest,
			onFocusNext: focusNext,
			onFocusPrev: focusPrev,
			focusBySelector,
			...pick(props, ['disabledCollections', 'onNodeSelected', 'picked',
				'pickerAllowRoot', 'pickerMode', 'pickerNavigate', 'pickerPick', 'pickerRequireFileUpload',
				'pickerSkipCollections', 'pickerSkipLibraries', 'collectionKey', 'itemsSource', 'view'])
		}
	}

	return (
        <nav
			aria-label="Libraries and Collections"
			className={cx('collection-tree', { 'picker-mode': pickerMode }) }
			onFocus={ isTouchOrSmall ? noop : handleFocus }
			onBlur={ isTouchOrSmall ? noop : handleBlur }
			onMouseDown={ isTouchOrSmall ? noop : handleMouseDown }
			tabIndex={ 0 }
			ref={ treeRef }
		>
			<div className={ `level-root ${isRootActive ? 'active' : ''}` }>
				<div className="scroll-container-touch" role="tree" aria-label="Collections">
					<section role="presentation">
						{ myLibraries.length > 0 && (
							<div role="presentation" className={ cx('level', 'level-0') }>
								<ul className="nav" role="group" aria-label="My Library">
									{ myLibraries.map(lib =>
										<LibraryNode key={ lib.key } isMyLibrary={ true } { ...getNodeProps(lib) } />
									) }
								</ul>
							</div>
						)}
						{ myGroupLibraries.length > 0 && (
							<Fragment>
								<h4 role="presentation" aria-hidden="true">{ otherGroupLibraries.length > 0 ? 'My ' : '' }Group Libraries</h4>
								<div role="presentation" className={ cx('level', 'level-0') }>
									<ul className="nav" role="group" aria-label={ `${otherGroupLibraries.length > 0 ? 'My ' : ''}Group Libraries` }>
										{ myGroupLibraries.map(lib =>
											<LibraryNode key={ lib.key } { ...getNodeProps(lib) } />
										) }
									</ul>
								</div>
							</Fragment>
						)}
						{ otherGroupLibraries.length > 0 && (
							<Fragment>
								<h4 role="presentation" aria-hidden="true">Other Group Libraries</h4>
								<div role="presentation" className={cx('level', 'level-0')}>
									<ul className="nav" role="group" aria-label="Other Group Libraries">
										{otherGroupLibraries.map(lib =>
											<LibraryNode key={lib.key} {...getNodeProps(lib)} />
										)}
									</ul>
								</div>
							</Fragment>
						)}
						{ otherLibraries.length > 0 && (
							<Fragment>
								<h4 role="presentation" aria-hidden="true">Other Libraries</h4>
								<div role="presentation" className={ cx('level', 'level-0') }>
									<ul className="nav" role="group" aria-label="Other Libraries">
										{ otherLibraries.map(lib =>
											<LibraryNode key={ lib.key } { ...getNodeProps(lib) } />
										) }
									</ul>
								</div>
							</Fragment>
						)}
					</section>
				</div>
			</div>
		</nav>
    );
});

Libraries.displayName = 'Libraries';

export default memo(Libraries);
