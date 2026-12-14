import { MANAGE_TAGS } from '../constants/modals';
import { deduplicate } from '../utils';

const TOGGLE_TOGGLE = 0;
const TOGGLE_ADD = 1;
const TOGGLE_REMOVE = 2;

const getToggledTags = (existingTags, tagsToToggle, toggleAction) => {

	if(toggleAction === TOGGLE_ADD) {
		return deduplicate([...existingTags, ...tagsToToggle]);
	}

	if(toggleAction === TOGGLE_REMOVE) {
		return existingTags.filter(t => !tagsToToggle.includes(t));
	}

	let newTags = [...existingTags];

	tagsToToggle.forEach(tagToToggle => {
		if(newTags.includes(tagToToggle)) {
			newTags = newTags.filter(t => t !== tagToToggle);
		} else {
			newTags.push(tagToToggle);
		}
	});

	return deduplicate(newTags);
}

const getTagsSourceSignature = state => {
	const { libraryKey, itemsSource, collectionKey, tags, search, qmode, isTrash, isMyPublications } = state.current;
	const isManagingTags = state.modal.id === MANAGE_TAGS;
	return JSON.stringify([libraryKey, isManagingTags, itemsSource, collectionKey, tags, search, qmode, isTrash, isMyPublications]);
}

export {
	getTagsSourceSignature,
	getToggledTags,
	TOGGLE_ADD,
	TOGGLE_REMOVE,
	TOGGLE_TOGGLE,
};
