import '@testing-library/jest-dom';
import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import Messages from '../src/js/component/messages';
import { renderWithProviders } from './utils/render';

const makeMessage = (overrides = {}) => ({
	id: 1,
	type: 'error',
	message: 'Something went wrong.',
	isDismissed: false,
	timesOccurred: 1,
	...overrides,
});

describe('Messages', () => {
	test('error message is exposed as an alert with a named dismiss button', async () => {
		const user = userEvent.setup();
		renderWithProviders(<Messages />, {
			preloadedState: { errors: [makeMessage()] },
		});

		const alert = screen.getByRole('alert');
		expect(alert).toHaveTextContent('Error');
		expect(alert).toHaveTextContent('Something went wrong.');

		await user.click(screen.getByRole('button', { name: 'Dismiss' }));
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
	});

	test('info and warning messages are exposed as status', () => {
		renderWithProviders(<Messages />, {
			preloadedState: {
				errors: [
					makeMessage({ id: 1, type: 'info', message: 'For your information.' }),
					makeMessage({ id: 2, type: 'warning', message: 'Connectivity issues.' }),
				],
			},
		});

		const statuses = screen.getAllByRole('status');
		expect(statuses).toHaveLength(2);
		expect(statuses[0]).toHaveTextContent('For your information.');
		expect(statuses[1]).toHaveTextContent('Connectivity issues.');
		expect(screen.getAllByRole('button', { name: 'Dismiss' })).toHaveLength(2);
	});

	test('repeated identical message changes live-region content so it is re-announced', () => {
		const { store } = renderWithProviders(<Messages />, {
			preloadedState: { errors: [] },
		});
		const action = { type: 'ERROR_TEST', error: 'Retry failed.' };

		act(() => store.dispatch(action));
		expect(screen.getByRole('alert')).toHaveTextContent('Retry failed.');
		expect(screen.getByRole('alert')).not.toHaveTextContent('Occurred 2 times.');

		act(() => store.dispatch(action));
		// Still a single toast, but its text changed, so the alert re-announces
		expect(screen.getAllByRole('alert')).toHaveLength(1);
		expect(screen.getByRole('alert')).toHaveTextContent('Occurred 2 times.');
	});
});
