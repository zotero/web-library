import { useMemo } from 'react';
import { useSelector } from 'react-redux';

// Link to a group's page, or to the profile of the user who owns another user's library. None for My Library.
const useLibraryDetailsLink = libraryKey => {
	const library = useSelector(state => state.config.libraries.find(l => l.key === libraryKey));
	const websiteUrl = useSelector(state => state.config.websiteUrl);

	return useMemo(() => {
		if(!library || library.isMyLibrary) {
			return null;
		}
		if(library.isGroupLibrary) {
			return { label: 'Group Details', href: `${websiteUrl}groups/${library.id}` };
		}
		return { label: 'User Profile', href: `${websiteUrl}${library.slug}` };
	}, [library, websiteUrl]);
};

export { useLibraryDetailsLink };
