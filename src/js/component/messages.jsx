import cx from 'classnames';
import { Fragment, useCallback } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Button, Icon } from 'web-common/components';

import { dismissError } from '../actions';

const Message = ({ type, id, message, cta, timesOccurred }) => {
	const dispatch = useDispatch();
	const handleClick = useCallback(() => dispatch(dismissError(id)), [dispatch, id]);

	return (
        <li
			className={ cx('message', { [type]: true }) }
			role={ type === 'error' ? 'alert' : 'status' }
		>
			<header>
				{ type.charAt(0).toUpperCase() + type.slice(1) }
			</header>
			{ message }
			{ timesOccurred > 1 && (
				<span className="offscreen">
					{ ` Occurred ${timesOccurred} times.` }
				</span>
			) }

			{ cta && (
				<Fragment>
				&nbsp;<a href={ cta.href }>{ cta.label }</a>
				</Fragment>
			)}
			<Button icon title="Dismiss" aria-label="Dismiss" onClick={ handleClick }>
				<Icon type={ '16/close' } width="16" height="16" />
			</Button>
		</li>
    );
}

const Messages = () => {
	const errors = useSelector(state => state.errors);
	return (
		<ul className="messages">
			{
				errors.filter(error => !error.isDismissed).map(error => (
					<Message
						key={ error.id }
						{ ...error }
					/>
				))
			}
		</ul>
	);
}

export default Messages;
