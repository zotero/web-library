import { cleanItemURL, cleanLinkedURL, cleanURL } from '../src/js/utils';

const appURLs = [
	'zotero://select/library/items/ABCD1234',
	'obsidian://open?vault=my.vault',
	'com.example.app://foo',
	'onenote:https://d.docs.live.net/x',
];

const blockedURLs = [
	'javascript:alert(1)',
	'JavaScript:alert(1)',
	'\tjava\nscript:alert(1)',
	' \x01javascript:alert(1)',
	'data:text/html,<script>alert(1)</script>',
	'chrome://settings',
	'resource://gre/',
	'mailto:a@example.com',
];

describe('cleanURL', () => {
	test.each([
		['http://example.com/a b', 'http://example.com/a%20b'],
		['HTTPS://Example.COM', 'https://example.com/'],
		['  https://example.com  ', 'https://example.com/'],
	])('normalizes http(s) URL %p', (input, expected) => {
		expect(cleanURL(input)).toBe(expected);
	});

	test.each([
		['example.com', 'http://example.com/'],
		['www.example.com:8080/path', 'http://www.example.com:8080/path'],
		['example.com:8080', 'http://example.com:8080/'],
		['192.168.0.1:8080/x', 'http://192.168.0.1:8080/x'],
	])('adds missing "http://" to %p', (input, expected) => {
		expect(cleanURL(input, true)).toBe(expected);
	});

	test('adds missing "http://" only if asked to', () => {
		expect(cleanURL('example.com')).toBe(false);
	});

	test.each([
		'foo',
		'localhost:3000',
		'file:///tmp/a.pdf',
		...appURLs,
		...blockedURLs,
	])('rejects %p', input => {
		expect(cleanURL(input, true)).toBe(false);
	});
});

describe('cleanLinkedURL', () => {
	test('adds missing "http://"', () => {
		expect(cleanLinkedURL('example.com')).toBe('http://example.com/');
	});

	test.each(appURLs)('allows URL that opens another app %p', input => {
		expect(cleanLinkedURL(input)).toBe(input);
	});

	test.each(['foo', ...blockedURLs])('rejects %p', input => {
		expect(cleanLinkedURL(input)).toBe(false);
	});
});

describe('cleanItemURL', () => {
	test('allows URLs that open other apps only for linked URL attachments', () => {
		const url = 'zotero://select/library/items/ABCD1234';
		expect(cleanItemURL({ itemType: 'journalArticle', url })).toBe(false);
		expect(cleanItemURL({ itemType: 'attachment', linkMode: 'imported_url', url })).toBe(false);
		expect(cleanItemURL({ itemType: 'attachment', linkMode: 'linked_url', url })).toBe(url);
	});

	test('rejects blocked URLs for linked URL attachments', () => {
		expect(cleanItemURL({ itemType: 'attachment', linkMode: 'linked_url', url: 'javascript:alert(1)' })).toBe(false);
	});

	test('returns false for items without a URL', () => {
		expect(cleanItemURL(null)).toBe(false);
		expect(cleanItemURL({ itemType: 'journalArticle', url: '' })).toBe(false);
	});
});
