import { memo, useCallback } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import cx from 'classnames';

import AttachmentDetails from 'component/item-details/attachment-details';
import RichEditor from 'component/rich-editor';
import { get } from 'utils';
import { updateItem } from 'actions';
import { useEditMode } from 'hooks';

const TouchDrilldown = memo(() => {
	const dispatch = useDispatch();
	const attachmentKey = useSelector(state => state.current.attachmentKey);
	const libraryKey = useSelector(state => state.current.libraryKey);
	const note = useSelector(state => get(state, [
		'libraries', state.current.libraryKey, 'items', state.current.noteKey
	], null));
	const [isEditing, ] = useEditMode();

	const handleNoteChange = useCallback((content, key, noteLibraryKey) => {
		dispatch(updateItem(key, { note: content }, noteLibraryKey));
	}, [dispatch]);

	const className = cx({
		'editing': isEditing,
		'hidden-mouse': true,
		'touch-attachment': attachmentKey !== null,
		'touch-note': note !== null,
		'touch-details-drilldown': true,
	});

	return (
		<section className={ className }>
			{ attachmentKey ? (
				<AttachmentDetails
					isReadOnly={ !isEditing }
					attachmentKey={ attachmentKey }
				/>
			) : note && (
				<RichEditor
					id={ note.key }
					isReadOnly={ !isEditing }
					libraryKey={ libraryKey }
					onChange={ handleNoteChange }
					value={ note.note }
				/>
			) }
		</section>
	);
});

TouchDrilldown.displayName = 'TouchDrilldown';

export default TouchDrilldown;
