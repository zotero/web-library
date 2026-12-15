import { compare, compareItem } from '../src/js/utils';

describe('compare', () => {
	test('orders numbers numerically', () => {
		expect([10, 2, 1].sort(compare)).toEqual([1, 2, 10]);
	});

	test('treats strings differing only in case as equal but not those differing in accents', () => {
		expect(compare('apple', 'Apple')).toBe(0);
		expect(compare('resume', 'résumé')).not.toBe(0);
	});

	test('places empty values after actual values', () => {
		expect(['b', null, 'a', undefined].sort(compare)).toEqual(['a', 'b', null, undefined]);
	});
});

describe('compareItem', () => {
	const compareByTitle = (a, b) => compareItem({}, a, b, 'title');

	test('orders titles like the API, without the first character if it is an opening bracket, quote, dash or space', () => {
		const titles = ['[Biochemical] x', 'Bacteria', '“Curly” quote', '"Academic" works', 'Abundance', '- Dashed', '(Abc)', '((Nested))'];
		const items = titles.map(title => ({ title }));
		expect(items.sort(compareByTitle).map(({ title }) => title)).toEqual([
			'- Dashed', '((Nested))', '(Abc)', 'Abundance', '"Academic" works', 'Bacteria', '[Biochemical] x', '“Curly” quote'
		]);
	});

	test('orders collection names the same way as item titles', () => {
		expect(compareByTitle({ name: 'Abyss' }, { title: '"Academic" works' })).toBeLessThan(0);
		expect(compareByTitle({ name: '"Abyss"' }, { title: 'Abundance' })).toBeGreaterThan(0);
	});
});
